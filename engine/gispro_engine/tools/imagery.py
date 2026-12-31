"""Imagery tools: band indices, classification, change detection, mosaic, pan-sharpen."""
from __future__ import annotations

import numpy as np

from ..registry import P, ToolError, tool
from .raster import align_to, mosaic as _mosaic, stretch_style, write


def _bands(ctx, ref):
    import rasterio
    path = ctx.ws.raster_path(ref)
    with rasterio.open(path) as s:
        a = s.read(masked=True).astype("float64").filled(np.nan)
        prof = {"crs": s.crs, "transform": s.transform}
        if s.nodata is None and s.dtypes[0] == "uint8":
            pass
    return a, prof, path


@tool("ndvi", "NDVI", "Imagery", "Normalized difference vegetation index from red and near-infrared bands.",
      [P("input", "raster", "Multiband image"), P("red_band", "integer", "Red band", 1), P("nir_band", "integer", "Near-infrared band", 4),
       P("output", "output", "Output name", "NDVI")])
def ndvi(ctx, input, red_band, nir_band, output):
    a, prof, _ = _bands(ctx, input)
    if a.shape[0] < max(red_band, nir_band):
        raise ToolError(f"The image has {a.shape[0]} bands")
    r, n = a[red_band - 1], a[nir_band - 1]
    with np.errstate(all="ignore"):
        v = (n - r) / (n + r)
    write(ctx, v, prof, output, {"type": "stretch", "band": 1, "min": -0.2, "max": 0.8, "ramp": "red-green"})
    vv = v[np.isfinite(v)]
    return {"summary": f"NDVI mean {vv.mean():.2f}; {(vv > 0.3).mean() * 100:.0f}% of cells look vegetated (> 0.3)"}


def kmeans(X, k, iters=20, seed=0):
    rng = np.random.default_rng(seed)
    C = X[rng.choice(len(X), k, replace=False)]
    for _ in range(iters):
        d = ((X[:, None, :] - C[None]) ** 2).sum(-1)
        lab = d.argmin(1)
        newC = np.array([X[lab == j].mean(0) if (lab == j).any() else C[j] for j in range(k)])
        if np.allclose(newC, C):
            break
        C = newC
    return C


@tool("classify_pixels", "Unsupervised classification", "GeoAI",
      "Group an image's pixels into land cover classes by their band values alone, with no training data: "
      "k-means, ISO cluster (k-means that splits and merges classes) or a Gaussian mixture.",
      [P("input", "raster", "Image"), P("classes", "integer", "Number of classes", 5),
       P("method", "enum", "Method", "k-means", options=["k-means", "ISO cluster", "Gaussian mixture"]),
       P("output", "output", "Output name", "Classified")], also=["Imagery"])
def classify_pixels(ctx, input, classes, output, method="k-means"):
    a, prof, _ = _bands(ctx, input)
    b, h, w = a.shape
    X = a.reshape(b, -1).T
    ok = np.isfinite(X).all(1)
    Xs = X[ok]
    mu, sd = Xs.mean(0), Xs.std(0) + 1e-9
    samp = Xs[np.random.default_rng(1).choice(len(Xs), min(20000, len(Xs)), replace=False)]
    k = int(classes)
    if method == "Gaussian mixture":
        from sklearn.mixture import GaussianMixture
        model = GaussianMixture(n_components=k, covariance_type="full", random_state=0).fit((samp - mu) / sd)
        C = None
    else:
        C = kmeans((samp - mu) / sd, k)
        if method == "ISO cluster":
            C = _iso_cluster((samp - mu) / sd, C, k)
        model = None
    classes = len(C) if C is not None else k
    lab = np.zeros(len(X), dtype="uint8")
    Z = (Xs - mu) / sd
    out_lab = np.empty(len(Z), dtype="uint8")
    for s in range(0, len(Z), 200000):
        if model is not None:
            out_lab[s:s + 200000] = model.predict(Z[s:s + 200000]) + 1
            continue
        d = ((Z[s:s + 200000, None, :] - C[None]) ** 2).sum(-1)
        out_lab[s:s + 200000] = d.argmin(1) + 1
    lab[ok] = out_lab
    ctx.progress(80, "Writing")
    write(ctx, lab.reshape(h, w), prof, output, {"type": "unique", "band": 1, "ramp": "categorical"}, dtype="uint8", nodata=0)
    counts = np.bincount(out_lab, minlength=int(classes) + 1)[1:]
    return {"summary": f"{classes} classes", "table": {"columns": ["Class", "Cells", "Percent"],
            "rows": [[i + 1, int(c), round(c / counts.sum() * 100, 1)] for i, c in enumerate(counts)]}}


def _iso_cluster(X, C, k, rounds=6):
    """ISODATA-style refinement: split spread-out classes, merge classes whose centers are close."""
    for _ in range(rounds):
        d = ((X[:, None, :] - C[None]) ** 2).sum(-1)
        lab = d.argmin(1)
        keep = [C[j] for j in range(len(C)) if (lab == j).sum() >= max(5, len(X) // (50 * k))]
        C = np.array(keep) if keep else C
        lab = ((X[:, None, :] - C[None]) ** 2).sum(-1).argmin(1)
        sds = np.array([X[lab == j].std(0).max() if (lab == j).any() else 0 for j in range(len(C))])
        if len(C) < k and sds.max() > 1.0:  # split the widest class along its widest band
            j = int(sds.argmax())
            band = int(X[lab == j].std(0).argmax())
            step = np.zeros(X.shape[1]); step[band] = sds[j] / 2
            C = np.vstack([C[:j], C[j] - step, C[j] + step, C[j + 1:]])
        if len(C) > 2:
            dc = ((C[:, None] - C[None]) ** 2).sum(-1) ** 0.5
            np.fill_diagonal(dc, np.inf)
            i, j = np.unravel_index(dc.argmin(), dc.shape)
            if dc[i, j] < 0.35:  # merge the two closest classes
                C = np.vstack([np.delete(C, [i, j], 0), (C[i] + C[j]) / 2])
        lab = ((X[:, None, :] - C[None]) ** 2).sum(-1).argmin(1)
        C = C.copy()
        for j in range(len(C)):  # one k-means step
            if (lab == j).any():
                C[j] = X[lab == j].mean(0)
    return C


@tool("change_detection", "Change detection", "Imagery", "Difference two images or rasters and flag significant change.",
      [P("before", "raster", "Before"), P("after", "raster", "After"), P("band", "integer", "Band", 1),
       P("threshold", "number", "Change threshold in standard deviations", 2), P("output", "output", "Output name", "Change")])
def change_detection(ctx, before, after, band, threshold, output):
    import rasterio
    p1 = ctx.ws.raster_path(before)
    with rasterio.open(p1) as s:
        a = s.read(band, masked=True).astype(float).filled(np.nan)
        prof = {"crs": s.crs, "transform": s.transform}
    b = align_to(ctx, p1, ctx.ws.raster_path(after))
    d = b - a
    m, sd = np.nanmean(d), np.nanstd(d) or 1
    cls = np.where(~np.isfinite(d), 0, np.where(d > m + threshold * sd, 3, np.where(d < m - threshold * sd, 1, 2))).astype("uint8")
    write(ctx, cls, prof, output, {"type": "unique", "band": 1, "colors": {"1": "#ff375f", "2": "#e5e5ea", "3": "#30d158"}}, dtype="uint8", nodata=0)
    inc, dec = float((cls == 3).mean() * 100), float((cls == 1).mean() * 100)
    return {"summary": f"{inc:.1f}% increased and {dec:.1f}% decreased beyond {threshold:g} σ"}


@tool("mosaic_images", "Mosaic", "Imagery", "Combine overlapping images into one.",
      [P("inputs", "layers", "Images"), P("output", "output", "Output name", "Image mosaic")])
def mosaic_images(ctx, inputs, output):
    return _mosaic(ctx, inputs, output)


@tool("pan_sharpen", "Pan-sharpen", "Imagery", "Sharpen a multiband image with a higher-resolution panchromatic band (Brovey).",
      [P("input", "raster", "Multiband image"), P("pan", "raster", "Panchromatic raster"), P("output", "output", "Output name", "Pan-sharpened")])
def pan_sharpen(ctx, input, pan, output):
    import rasterio
    from rasterio.warp import Resampling, reproject
    pp = ctx.ws.raster_path(pan)
    ip = ctx.ws.raster_path(input)
    with rasterio.open(pp) as ps:
        P_ = ps.read(1).astype(float)
        prof = {"crs": ps.crs, "transform": ps.transform}
        with rasterio.open(ip) as ms:
            n = min(ms.count, 3)
            bands = []
            for b in range(1, n + 1):
                dst = np.zeros_like(P_)
                reproject(rasterio.band(ms, b), dst, dst_transform=ps.transform, dst_crs=ps.crs, resampling=Resampling.bilinear)
                bands.append(dst)
    S = np.sum(bands, axis=0) / n
    with np.errstate(all="ignore"):
        out = np.stack([np.clip(b * P_ / np.where(S == 0, 1, S), 0, 255) for b in bands])
    write(ctx, out, prof, output, {"type": "rgb", "bands": [1, 2, 3]}, dtype="uint8")
    return {"summary": f"Pan-sharpened {n} bands to {abs(prof['transform'].a):g} unit cells"}
