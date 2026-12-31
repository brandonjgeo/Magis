"""Raster tools: terrain, map algebra, hydrology, conversion and georeferencing."""
from __future__ import annotations

import ast
import heapq
import math
import operator
import re

import numpy as np

from ..registry import P, ToolError, tool

RESAMPLING = ["nearest", "bilinear", "cubic", "average", "mode"]


# ----------------------------------------------------------------- helpers
def read(ctx, ref, band: int = 1):
    import rasterio
    path = ctx.ws.raster_path(ref)
    with rasterio.open(path) as src:
        a = src.read(band, masked=True).astype("float64")
        prof = src.profile.copy()
        prof["crs"] = src.crs
        prof["transform"] = src.transform
    return a.filled(np.nan), prof


def write(ctx, arr, prof, name: str, style: dict | None = None, dtype: str = "float32", nodata=-9999.0, count=None):
    import rasterio
    path = ctx.ws.raster_out(name)
    a = np.asarray(arr)
    bands = a if a.ndim == 3 else a[None, ...]
    p = {"driver": "GTiff", "height": bands.shape[1], "width": bands.shape[2], "count": count or bands.shape[0],
         "dtype": dtype, "crs": prof["crs"], "transform": prof["transform"], "nodata": nodata,
         "tiled": True, "blockxsize": 256, "blockysize": 256, "compress": "deflate", "BIGTIFF": "IF_SAFER"}
    if dtype == "uint8" and nodata == -9999.0:
        p["nodata"] = 0 if style and style.get("type") == "rgb" else 255
    with rasterio.open(path, "w", **p) as dst:
        out = bands.copy()
        if np.issubdtype(np.dtype(dtype), np.floating):
            out = np.where(np.isfinite(out), out, p["nodata"])
        dst.write(out.astype(dtype))
        factors = [f for f in (2, 4, 8, 16, 32) if max(p["width"], p["height"]) / f >= 128]
        if factors:
            dst.build_overviews(factors, rasterio.enums.Resampling.average)
    return ctx.ws.add_raster_output(path, name, style, ctx)


def cellsize(prof) -> float:
    t = prof["transform"]
    return float(abs(t.a))


def zunits_to_xy(ctx, prof) -> float:
    return 1.0  # elevations are stored in the same unit as the grid (ftUS in the sample project)


def _gdal():
    from osgeo import gdal
    gdal.UseExceptions()
    return gdal


def stretch_style(a, ramp="terrain", hillshade=False):
    v = a[np.isfinite(a)]
    if v.size == 0:
        return {"type": "stretch", "band": 1, "min": 0, "max": 1, "ramp": ramp}
    return {"type": "stretch", "band": 1, "min": float(np.percentile(v, 2)), "max": float(np.percentile(v, 98)),
            "ramp": ramp, "hillshade": hillshade}


# ------------------------------------------------------------------ georef
TRANSFORMS = ["1st order polynomial", "2nd order polynomial", "3rd order polynomial", "Spline"]
MIN_POINTS = {"1st order polynomial": 3, "2nd order polynomial": 6, "3rd order polynomial": 10, "Spline": 3}


def _poly_terms(x, y, order):
    cols = [np.ones_like(x)]
    for d in range(1, order + 1):
        for i in range(d + 1):
            cols.append(x ** (d - i) * y ** i)
    return np.column_stack(cols)


def fit_gcps(gcps: list, transform: str) -> dict:
    """Least-squares fit from scan pixels to map coordinates, with residuals and RMS."""
    n = len(gcps)
    need = MIN_POINTS.get(transform, 3)
    if n < need:
        return {"ok": False, "need": need, "residuals": [None] * n, "rms": None}
    g = np.array([[float(v) for v in p[:4]] for p in gcps])
    px, py, mx, my = g.T
    if transform == "Spline":
        return {"ok": True, "need": need, "residuals": [0.0] * n, "rms": 0.0, "coef": None}
    order = {"1st order polynomial": 1, "2nd order polynomial": 2, "3rd order polynomial": 3}[transform]
    # normalise pixel coordinates for numerical stability
    sx, sy = max(px.std(), 1), max(py.std(), 1)
    A = _poly_terms((px - px.mean()) / sx, (py - py.mean()) / sy, order)
    cx, *_ = np.linalg.lstsq(A, mx, rcond=None)
    cy, *_ = np.linalg.lstsq(A, my, rcond=None)
    rx, ry = A @ cx - mx, A @ cy - my
    res = np.hypot(rx, ry)
    out = {"ok": True, "need": need, "residuals": [round(float(r), 3) for r in res],
           "rms": round(float(np.sqrt((res ** 2).mean())), 3)}
    if order == 1:
        # affine pixel -> map, for previewing the scan in place
        a1, a2, a3 = cx[0] - cx[1] * px.mean() / sx - cx[2] * py.mean() / sy, cx[1] / sx, cx[2] / sy
        b1, b2, b3 = cy[0] - cy[1] * px.mean() / sx - cy[2] * py.mean() / sy, cy[1] / sx, cy[2] / sy
        out["affine"] = [a1, a2, a3, b1, b2, b3]
    return out


@tool("georeference", "Georeference", "Raster",
      "Place a scanned map or image on the map with control points, then rectify it to a GeoTIFF.",
      [P("input", "layer", "Raster to georeference"),
       P("gcps", "points", "Control points [scan x, scan y, map x, map y] in the project coordinate system"),
       P("transform", "enum", "Transformation", "1st order polynomial", options=TRANSFORMS),
       P("resampling", "enum", "Resampling", "bilinear", options=["nearest", "bilinear", "cubic"]),
       P("output", "output", "Output name", "Georeferenced")], ui_only=True)
def georeference(ctx, input, gcps, transform, resampling, output):
    gdal = _gdal()
    from osgeo import osr
    l = ctx.ws.resolve(input)
    fit = fit_gcps(gcps, transform)
    if not fit["ok"]:
        raise ToolError(f"{transform} needs at least {fit['need']} control points")
    srs = osr.SpatialReference()
    srs.SetFromUserInput(ctx.ws.crs)
    src = gdal.Open(l.source)
    tmp = gdal.Translate("/vsimem/georef_src.tif", src,
                         GCPs=[gdal.GCP(float(p[2]), float(p[3]), 0, float(p[0]), float(p[1])) for p in gcps],
                         outputSRS=srs.ExportToWkt())
    name = output if output != "Georeferenced" else l.name.rsplit(".", 1)[0] + "_georef"
    path = ctx.ws.raster_out(name)
    opts = dict(dstSRS=srs.ExportToWkt(), resampleAlg=resampling, format="GTiff",
                creationOptions=["TILED=YES", "COMPRESS=DEFLATE"], dstAlpha=True)
    if transform == "Spline":
        opts["tps"] = True
    else:
        opts["polynomialOrder"] = {"1st order polynomial": 1, "2nd order polynomial": 2, "3rd order polynomial": 3}[transform]
    gdal.Warp(path, tmp, **opts)
    gdal.Unlink("/vsimem/georef_src.tif")
    ds = gdal.Open(path, 1)
    ds.BuildOverviews("AVERAGE", [2, 4, 8])
    ds = None
    nl = ctx.ws.add_raster_output(path, name, {"type": "rgb", "bands": [1, 2, 3]}, ctx)
    nl.opacity = 0.8
    return {"summary": f"Rectified {l.name} with {len(gcps)} points, RMS {fit['rms']}", "data": fit}


# ---------------------------------------------------------- extract/convert
@tool("clip_raster", "Clip raster", "Raster", "Cut a raster to the outline of polygons.",
      [P("input", "raster", "Input raster"), P("clip_features", "vector", "Clip polygons", geom=["polygon"]),
       P("output", "output", "Output name", "Clipped raster")])
def clip_raster(ctx, input, clip_features, output):
    return _mask(ctx, input, clip_features, output, crop=True)


@tool("extract_by_mask", "Extract by mask", "Raster", "Keep raster cells inside polygons and set the rest to NoData.",
      [P("input", "raster", "Input raster"), P("mask", "vector", "Mask polygons", geom=["polygon"]),
       P("output", "output", "Output name", "Extracted")])
def extract_by_mask(ctx, input, mask, output):
    return _mask(ctx, input, mask, output, crop=False)


def _mask(ctx, input, polys, output, crop):
    import rasterio
    from rasterio.mask import mask as rmask
    path = ctx.ws.raster_path(input)
    g = ctx.ws.read(polys)
    with rasterio.open(path) as src:
        g = g.to_crs(src.crs)
        nod = src.nodata if src.nodata is not None else (0 if src.dtypes[0] == "uint8" else -9999)
        arr, tr = rmask(src, [geom.__geo_interface__ for geom in g.geometry if geom is not None], crop=crop, nodata=nod)
        prof = {"crs": src.crs, "transform": tr}
        dtype = src.dtypes[0]
        lay = ctx.ws.resolve(input)
    if np.issubdtype(np.dtype(dtype), np.floating):
        arr = np.where(arr == nod, np.nan, arr)
        write(ctx, arr, prof, output, dict(lay.style), dtype=dtype)
    else:
        write(ctx, arr, prof, output, dict(lay.style), dtype=dtype, nodata=nod)
    return {"summary": f"{output}: {arr.shape[2]} × {arr.shape[1]} cells"}


@tool("mosaic", "Mosaic to new raster", "Raster", "Combine rasters into one.",
      [P("inputs", "layers", "Input rasters"), P("output", "output", "Output name", "Mosaic")])
def mosaic(ctx, inputs, output):
    import rasterio
    from rasterio.merge import merge
    if not inputs or len(inputs) < 2:
        raise ToolError("Pick two or more rasters")
    srcs = [rasterio.open(ctx.ws.raster_path(r)) for r in inputs]
    try:
        arr, tr = merge(srcs)
        dtype, crs, nod = srcs[0].dtypes[0], srcs[0].crs, srcs[0].nodata
    finally:
        for s in srcs:
            s.close()
    st = dict(ctx.ws.resolve(inputs[0]).style)
    write(ctx, arr, {"crs": crs, "transform": tr}, output, st, dtype=dtype, nodata=nod if nod is not None else -9999.0)
    return {"summary": f"Mosaicked {len(inputs)} rasters"}


@tool("resample", "Resample", "Raster", "Change the cell size of a raster.",
      [P("input", "raster", "Input raster"), P("cell_size", "number", "Output cell size (map units)"),
       P("method", "enum", "Resampling", "bilinear", options=RESAMPLING), P("output", "output", "Output name", "Resampled")])
def resample(ctx, input, cell_size, method, output):
    gdal = _gdal()
    l = ctx.ws.resolve(input)
    path = ctx.ws.raster_out(output)
    gdal.Warp(path, l.source, xRes=cell_size, yRes=cell_size, resampleAlg=method, creationOptions=["TILED=YES", "COMPRESS=DEFLATE"])
    ctx.ws.add_raster_output(path, output, dict(l.style), ctx)
    return {"summary": f"Resampled {l.name} to {cell_size:g} unit cells"}


@tool("project_raster", "Reproject raster", "Raster", "Reproject a raster to another coordinate reference system (CRS).",
      [P("input", "raster", "Input raster"), P("crs", "crs", "Output coordinate system", "EPSG:4326"),
       P("method", "enum", "Resampling", "bilinear", options=RESAMPLING), P("output", "output", "Output name", "Projected raster")])
def project_raster(ctx, input, crs, method, output):
    gdal = _gdal()
    l = ctx.ws.resolve(input)
    path = ctx.ws.raster_out(output)
    gdal.Warp(path, l.source, dstSRS=crs, resampleAlg=method, creationOptions=["TILED=YES", "COMPRESS=DEFLATE"])
    ctx.ws.add_raster_output(path, output, dict(l.style), ctx)
    return {"summary": f"Projected {l.name} to {crs}"}


# ------------------------------------------------------------- map algebra
_OPS = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul, ast.Div: operator.truediv,
        ast.Pow: operator.pow, ast.Mod: operator.mod, ast.FloorDiv: operator.floordiv,
        ast.BitAnd: np.logical_and, ast.BitOr: np.logical_or, ast.Gt: operator.gt, ast.Lt: operator.lt,
        ast.GtE: operator.ge, ast.LtE: operator.le, ast.Eq: operator.eq, ast.NotEq: operator.ne}
_FUNCS = {"sqrt": np.sqrt, "log": np.log, "log10": np.log10, "exp": np.exp, "abs": np.abs, "sin": np.sin,
          "cos": np.cos, "tan": np.tan, "where": np.where, "con": np.where, "minimum": np.minimum,
          "maximum": np.maximum, "floor": np.floor, "ceil": np.ceil, "round": np.round, "isnull": np.isnan,
          "setnull": lambda c, a: np.where(c, np.nan, a)}


def safe_eval(expr: str, env: dict):
    tree = ast.parse(expr, mode="eval")

    def ev(n):
        if isinstance(n, ast.Expression):
            return ev(n.body)
        if isinstance(n, ast.Constant) and isinstance(n.value, (int, float)):
            return n.value
        if isinstance(n, ast.Name):
            if n.id in env:
                return env[n.id]
            raise ToolError(f"Unknown name '{n.id}' in the expression")
        if isinstance(n, ast.BinOp) and type(n.op) in _OPS:
            return _OPS[type(n.op)](ev(n.left), ev(n.right))
        if isinstance(n, ast.UnaryOp):
            v = ev(n.operand)
            if isinstance(n.op, ast.USub):
                return -v
            if isinstance(n.op, (ast.Invert, ast.Not)):
                return np.logical_not(v)
            return v
        if isinstance(n, ast.Compare) and len(n.ops) == 1 and type(n.ops[0]) in _OPS:
            return _OPS[type(n.ops[0])](ev(n.left), ev(n.comparators[0]))
        if isinstance(n, ast.BoolOp):
            vals = [ev(v) for v in n.values]
            f = np.logical_and if isinstance(n.op, ast.And) else np.logical_or
            out = vals[0]
            for v in vals[1:]:
                out = f(out, v)
            return out
        if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id.lower() in _FUNCS:
            return _FUNCS[n.func.id.lower()](*[ev(a) for a in n.args])
        raise ToolError("Only arithmetic, comparisons and functions like Con, SetNull, sqrt, log, abs are allowed")

    return ev(tree)


def align_to(ctx, ref_path: str, other_path: str):
    import rasterio
    from rasterio.warp import Resampling, reproject
    with rasterio.open(ref_path) as r, rasterio.open(other_path) as o:
        dst = np.full((r.height, r.width), np.nan, dtype="float64")
        reproject(rasterio.band(o, 1), dst, dst_transform=r.transform, dst_crs=r.crs, src_nodata=o.nodata,
                  dst_nodata=np.nan, resampling=Resampling.bilinear)
    return dst


@tool("raster_calculator", "Raster calculator", "Raster",
      'Map algebra on rasters. Put layer names in quotes or brackets, for example ("dem" - 500) * 0.3048 or Con("slope" > 15, 1, 0).',
      [P("expression", "expression", "Expression"), P("output", "output", "Output name", "Calculated")])
def raster_calculator(ctx, expression, output):
    import rasterio
    names = re.findall(r'"([^"]+)"|\[([^\]]+)\]', expression)
    refs = [a or b for a, b in names]
    if not refs:
        raise ToolError('Name at least one raster in quotes, like "dem"')
    env, expr = {}, expression
    first = None
    for i, r in enumerate(dict.fromkeys(refs)):
        path = ctx.ws.raster_path(r)
        if first is None:
            first = path
            with rasterio.open(path) as src:
                prof = {"crs": src.crs, "transform": src.transform}
                arr = src.read(1, masked=True).astype("float64").filled(np.nan)
        else:
            arr = align_to(ctx, first, path)
        env[f"r{i}"] = arr
        expr = expr.replace(f'"{r}"', f"r{i}").replace(f"[{r}]", f"r{i}")
    with np.errstate(all="ignore"):
        res = safe_eval(expr, env)
    res = np.asarray(res, dtype="float64")
    if res.ndim == 0:
        raise ToolError("The expression must use at least one raster")
    write(ctx, res, prof, output, stretch_style(res, "viridis"))
    v = res[np.isfinite(res)]
    return {"summary": f"{output}: values {v.min():,.2f} to {v.max():,.2f}" if v.size else f"{output}: all NoData"}


@tool("reclassify", "Reclassify", "Raster",
      "Replace ranges of values with new values. Write ranges as from-to:new separated by semicolons, for example 0-500:1; 500-520:2; 520-9999:3.",
      [P("input", "raster", "Input raster"), P("remap", "string", "Remap table"),
       P("output", "output", "Output name", "Reclassified")])
def reclassify(ctx, input, remap, output):
    a, prof = read(ctx, input)
    out = np.full(a.shape, np.nan)
    rules = [r.strip() for r in remap.replace("\n", ";").split(";") if r.strip()]
    for r in rules:
        m = re.match(r"^\s*(-?[\d.]+)\s*(?:-|to)\s*(-?[\d.]+)\s*:\s*(-?[\d.]+|nodata)\s*$", r, re.I)
        m2 = re.match(r"^\s*(-?[\d.]+)\s*:\s*(-?[\d.]+|nodata)\s*$", r, re.I)
        if m:
            lo, hi, new = float(m.group(1)), float(m.group(2)), m.group(3)
            sel = (a >= lo) & (a < hi)
        elif m2:
            lo, new = float(m2.group(1)), m2.group(2)
            sel = a == lo
        else:
            raise ToolError(f"Cannot read the rule '{r}'. Use from-to:new, like 0-500:1")
        out[sel] = np.nan if new.lower() == "nodata" else float(new)
    write(ctx, out, prof, output, {"type": "unique", "band": 1, "ramp": "categorical"})
    return {"summary": f"Reclassified into {len(np.unique(out[np.isfinite(out)]))} classes"}


@tool("focal_statistics", "Focal statistics", "Raster", "Compute a statistic over a moving window around each cell.",
      [P("input", "raster", "Input raster"), P("statistic", "enum", "Statistic", "mean", options=["mean", "minimum", "maximum", "range", "std", "sum", "median"]),
       P("size", "integer", "Window size (cells)", 3), P("output", "output", "Output name", "Focal statistics")])
def focal_statistics(ctx, input, statistic, size, output):
    from scipy import ndimage as nd
    a, prof = read(ctx, input)
    size = max(3, int(size) | 1)
    valid = np.isfinite(a)
    z = np.where(valid, a, 0.0)
    if statistic in ("mean", "sum"):
        s = nd.uniform_filter(z, size) * size * size
        c = nd.uniform_filter(valid.astype(float), size) * size * size
        res = s if statistic == "sum" else s / np.maximum(c, 1e-9)
    elif statistic == "minimum":
        res = nd.minimum_filter(np.where(valid, a, np.inf), size)
    elif statistic == "maximum":
        res = nd.maximum_filter(np.where(valid, a, -np.inf), size)
    elif statistic == "range":
        res = nd.maximum_filter(np.where(valid, a, -np.inf), size) - nd.minimum_filter(np.where(valid, a, np.inf), size)
    elif statistic == "median":
        res = nd.median_filter(z, size)
    else:
        m = nd.uniform_filter(z, size)
        m2 = nd.uniform_filter(z * z, size)
        res = np.sqrt(np.maximum(m2 - m * m, 0))
    res = np.where(valid, res, np.nan)
    write(ctx, res, prof, output, stretch_style(res, "viridis"))
    return {"summary": f"Focal {statistic} over {size} × {size} cells"}


@tool("zonal_statistics", "Zonal statistics", "Raster",
      "Summarize raster values inside each zone polygon. Adds a layer with the statistics.",
      [P("zones", "vector", "Zone polygons", geom=["polygon"]), P("raster", "raster", "Value raster"),
       P("statistic", "enum", "Statistic for the map", "mean", options=["mean", "min", "max", "sum", "std", "count", "range"]),
       P("output", "output", "Output name", "Zonal statistics")])
def zonal_statistics(ctx, zones, raster, statistic, output):
    import rasterio
    from rasterio.features import rasterize
    g = ctx.ws.read(zones)
    path = ctx.ws.raster_path(raster)
    with rasterio.open(path) as src:
        a = src.read(1, masked=True).astype("float64").filled(np.nan)
        gg = g.to_crs(src.crs)
        ids = np.arange(1, len(gg) + 1)
        z = rasterize(((geom, i) for geom, i in zip(gg.geometry, ids) if geom is not None), out_shape=a.shape,
                      transform=src.transform, fill=0, dtype="int32", all_touched=False)
    valid = np.isfinite(a) & (z > 0)
    zi, av = z[valid], a[valid]
    n = len(gg) + 1
    cnt = np.bincount(zi, minlength=n).astype(float)
    sm = np.bincount(zi, weights=av, minlength=n)
    sq = np.bincount(zi, weights=av * av, minlength=n)
    mn = np.full(n, np.nan)
    mx = np.full(n, np.nan)
    np.fmin.at(mn, zi, av)
    np.fmax.at(mx, zi, av)
    with np.errstate(all="ignore"):
        mean = sm / cnt
        std = np.sqrt(np.maximum(sq / cnt - mean ** 2, 0))
    out = g.copy()
    out["zs_count"] = cnt[1:].astype(int)
    out["zs_mean"] = np.round(mean[1:], 3)
    out["zs_min"] = np.round(mn[1:], 3)
    out["zs_max"] = np.round(mx[1:], 3)
    out["zs_range"] = np.round(mx[1:] - mn[1:], 3)
    out["zs_sum"] = np.round(sm[1:], 3)
    out["zs_std"] = np.round(std[1:], 3)
    field = "zs_" + statistic
    ctx.ws.write_vector(out, output, {"type": "graduated", "field": field, "ramp": "viridis", "stroke": "#ffffff", "width": 1, "fill_opacity": 0.8}, ctx)
    return {"summary": f"Statistics for {len(out)} zones; mapped by {statistic}"}


# ----------------------------------------------------------------- terrain
def _dem_processing(ctx, input, mode, output, style, **kw):
    gdal = _gdal()
    l = ctx.ws.resolve(input)
    path = ctx.ws.raster_out(output)
    gdal.DEMProcessing(path, l.source, mode, computeEdges=True, creationOptions=["TILED=YES", "COMPRESS=DEFLATE"], **kw)
    ds = gdal.Open(path, 1)
    ds.BuildOverviews("AVERAGE", [2, 4, 8])
    ds = None
    import rasterio
    with rasterio.open(path) as s:
        a = s.read(1, masked=True).astype(float).filled(np.nan)
    if style is None:
        style = {"type": "stretch", "band": 1, "min": 0, "max": 255, "ramp": "gray"}
    elif style == "auto":
        style = stretch_style(a, "slope")
    ctx.ws.add_raster_output(path, output, style, ctx)
    return a


@tool("slope", "Slope", "Raster", "Steepness of each cell in degrees or percent rise.",
      [P("input", "raster", "Elevation raster"), P("measure", "enum", "Measure", "degrees", options=["degrees", "percent"]),
       P("output", "output", "Output name", "Slope")])
def slope(ctx, input, measure, output):
    a = _dem_processing(ctx, input, "slope", output, "auto", slopeFormat="percent" if measure == "percent" else "degree")
    v = a[np.isfinite(a) & (a >= 0)]
    return {"summary": f"Slope {measure}: mean {v.mean():.1f}, max {v.max():.1f}"}


@tool("aspect", "Aspect", "Raster", "Downslope direction of each cell in degrees from north.",
      [P("input", "raster", "Elevation raster"), P("output", "output", "Output name", "Aspect")])
def aspect(ctx, input, output):
    _dem_processing(ctx, input, "aspect", output, {"type": "stretch", "band": 1, "min": 0, "max": 360, "ramp": "aspect"})
    return {"summary": "Aspect computed"}


@tool("hillshade", "Hillshade", "Raster", "Shaded relief from a light source.",
      [P("input", "raster", "Elevation raster"), P("azimuth", "number", "Sun azimuth", 315), P("altitude", "number", "Sun altitude", 45),
       P("z_factor", "number", "Z factor", 1), P("output", "output", "Output name", "Hillshade")])
def hillshade(ctx, input, azimuth, altitude, z_factor, output):
    _dem_processing(ctx, input, "hillshade", output, None, azimuth=azimuth, altitude=altitude, zFactor=z_factor)
    return {"summary": f"Hillshade with sun at {azimuth:g}° and {altitude:g}°"}


@tool("contour", "Contour", "Raster", "Lines of equal elevation from a surface.",
      [P("input", "raster", "Elevation raster"), P("interval", "number", "Contour interval", 10),
       P("base", "number", "Base contour", 0), P("output", "output", "Output name", "Contours")])
def contour(ctx, input, interval, base, output):
    gdal = _gdal()
    from osgeo import ogr
    import geopandas as gpd
    l = ctx.ws.resolve(input)
    src = gdal.Open(l.source)
    band = src.GetRasterBand(1)
    drv = ogr.GetDriverByName("MEM") or ogr.GetDriverByName("Memory")  # "Memory" before GDAL 3.11
    mem = drv.CreateDataSource("c")
    srs = src.GetSpatialRef()
    lyr = mem.CreateLayer("contour", srs, ogr.wkbLineString)
    lyr.CreateField(ogr.FieldDefn("id", ogr.OFTInteger))
    lyr.CreateField(ogr.FieldDefn("elev", ogr.OFTReal))
    nod = band.GetNoDataValue()
    gdal.ContourGenerateEx(band, lyr, options=[f"LEVEL_INTERVAL={interval}", f"LEVEL_BASE={base}", "ID_FIELD=0", "ELEV_FIELD=1"]
                           + ([f"NODATA={nod}"] if nod is not None else []))
    feats = []
    for f in lyr:
        g = f.GetGeometryRef()
        feats.append({"elev": f.GetField("elev"), "wkt": g.ExportToWkt()})
    if not feats:
        raise ToolError("No contours at that interval")
    from shapely import wkt
    gdf = gpd.GeoDataFrame({"elev": [f["elev"] for f in feats]}, geometry=[wkt.loads(f["wkt"]) for f in feats], crs=srs.ExportToWkt())
    gdf["index"] = ((gdf.elev - base) / interval % 5 == 0).astype(int)
    ctx.ws.write_vector(gdf, output, {"type": "single", "stroke": "#a0896a", "width": 1, "label": {"field": "elev", "on": False}}, ctx)
    return {"summary": f"{len(gdf)} contour lines every {interval:g} units"}


@tool("viewshed", "Viewshed", "Raster", "Cells visible from an observer point.",
      [P("input", "raster", "Elevation raster"), P("observer", "point", "Observer location"),
       P("observer_height", "number", "Observer height", 6), P("target_height", "number", "Target height", 0),
       P("max_distance", "number", "Maximum distance (0 = no limit)", 0), P("output", "output", "Output name", "Viewshed")])
def viewshed(ctx, input, observer, observer_height, target_height, max_distance, output):
    gdal = _gdal()
    from pyproj import Transformer
    l = ctx.ws.resolve(input)
    src = gdal.Open(l.source)
    tr = Transformer.from_crs("EPSG:4326", src.GetSpatialRef().ExportToWkt(), always_xy=True)
    ox, oy = tr.transform(float(observer[0]), float(observer[1]))
    path = ctx.ws.raster_out(output)
    gdal.ViewshedGenerate(src.GetRasterBand(1), "GTiff", path, ["TILED=YES", "COMPRESS=DEFLATE"], ox, oy,
                          observer_height, target_height, 255, 0, 0, 0, 0, gdal.GVM_Edge, float(max_distance or 0))
    import rasterio
    with rasterio.open(path) as s:
        a = s.read(1)
    vis = float((a == 255).mean() * 100)
    ctx.ws.add_raster_output(path, output, {"type": "unique", "band": 1, "colors": {"255": "#30d158", "0": "#ff375f"}}, ctx)
    return {"summary": f"{vis:.1f}% of the surface is visible from the observer"}


@tool("cut_fill", "Cut and fill", "Raster", "Volume change between two surfaces of the same area.",
      [P("before", "raster", "Before surface"), P("after", "raster", "After surface"), P("output", "output", "Output name", "Cut and fill")], also=["3D and lidar"])
def cut_fill(ctx, before, after, output):
    a, prof = read(ctx, before)
    b = align_to(ctx, ctx.ws.raster_path(before), ctx.ws.raster_path(after))
    d = b - a
    cell = cellsize(prof) ** 2
    fill = float(np.nansum(np.where(d > 0, d, 0)) * cell)
    cut = float(-np.nansum(np.where(d < 0, d, 0)) * cell)
    lim = float(np.nanpercentile(np.abs(d), 98)) if np.isfinite(d).any() else 1
    write(ctx, d, prof, output, {"type": "stretch", "band": 1, "min": -lim, "max": lim, "ramp": "red-green"})
    u = "cubic units"
    return {"summary": f"Cut {cut:,.0f} {u}, fill {fill:,.0f} {u}, net {fill - cut:,.0f} {u}",
            "table": {"columns": ["Measure", "Volume"], "rows": [["Cut", round(cut, 1)], ["Fill", round(fill, 1)], ["Net", round(fill - cut, 1)]]}}


# --------------------------------------------------------------- hydrology
D8 = [(0, 1, 1), (1, 1, 2), (1, 0, 4), (1, -1, 8), (0, -1, 16), (-1, -1, 32), (-1, 0, 64), (-1, 1, 128)]  # (dr, dc, code) ESRI


def priority_flood(a: np.ndarray, progress=None) -> np.ndarray:
    """Barnes et al. priority-flood with epsilon, so every cell drains to an edge."""
    h, w = a.shape
    z = a.copy()
    valid = np.isfinite(z)
    closed = ~valid
    pq: list = []
    edge = np.zeros_like(valid)
    edge[0, :] = edge[-1, :] = edge[:, 0] = edge[:, -1] = True
    # cells next to NoData are also outlets
    from scipy import ndimage as nd
    edge |= valid & nd.binary_dilation(~valid)
    edge &= valid
    for r, c in zip(*np.nonzero(edge)):
        heapq.heappush(pq, (z[r, c], int(r), int(c)))
        closed[r, c] = True
    n, total = 0, int(valid.sum())
    flat = z.ravel()
    cl = closed.ravel()
    push, pop = heapq.heappush, heapq.heappop
    nbr = [(-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1)]
    while pq:
        e, r, c = pop(pq)
        n += 1
        if progress and n % 100000 == 0:
            progress(10 + 80 * n / max(total, 1), "Filling sinks")
        for dr, dc in nbr:
            rr, cc = r + dr, c + dc
            if 0 <= rr < h and 0 <= cc < w:
                i = rr * w + cc
                if not cl[i]:
                    cl[i] = True
                    v = flat[i]
                    if v <= e:
                        v = np.nextafter(e, np.inf)
                        flat[i] = v
                    push(pq, (v, rr, cc))
    return z


@tool("fill_sinks", "Fill sinks", "Raster", "Fill depressions in an elevation raster so water can flow off the surface.",
      [P("input", "raster", "Elevation raster"), P("output", "output", "Output name", "Filled DEM")], background=True)
def fill_sinks(ctx, input, output):
    a, prof = read(ctx, input)
    ctx.progress(5, "Reading")
    f = priority_flood(a, ctx.progress)
    filled = float(np.nansum(f - a) * cellsize(prof) ** 2)
    changed = int(((f - a) > 1e-6).sum())
    write(ctx, f, prof, output, stretch_style(f, "terrain", hillshade=True), dtype="float64")
    return {"summary": f"Filled {changed:,} cells, {filled:,.0f} cubic units of storage"}


def d8_direction(z: np.ndarray, cell: float) -> np.ndarray:
    h, w = z.shape
    best = np.zeros((h, w))
    code = np.zeros((h, w), dtype="uint8")
    zp = np.pad(z, 1, constant_values=np.nan)
    for dr, dc, cd in D8:
        nbv = zp[1 + dr:1 + dr + h, 1 + dc:1 + dc + w]
        dist = cell * (math.sqrt(2) if dr and dc else 1)
        drop = (z - nbv) / dist
        drop = np.where(np.isfinite(drop), drop, -np.inf)
        upd = drop > best
        best = np.where(upd, drop, best)
        code = np.where(upd, cd, code)
    # edge cells with no lower neighbour flow off the grid
    edge_dirs = {(0,): 64, (h - 1,): 4}
    for r in range(h):
        for c in (0, w - 1):
            if code[r, c] == 0 and np.isfinite(z[r, c]):
                code[r, c] = 16 if c == 0 else 1
    for c in range(w):
        if code[0, c] == 0 and np.isfinite(z[0, c]):
            code[0, c] = 64
        if code[h - 1, c] == 0 and np.isfinite(z[h - 1, c]):
            code[h - 1, c] = 4
    code[~np.isfinite(z)] = 0
    return code


def downstream_index(code: np.ndarray) -> np.ndarray:
    h, w = code.shape
    rr, cc = np.indices((h, w))
    down = np.full(h * w, -1, dtype="int64")
    for dr, dc, cd in D8:
        m = code == cd
        r2, c2 = rr[m] + dr, cc[m] + dc
        ok = (r2 >= 0) & (r2 < h) & (c2 >= 0) & (c2 < w)
        src = (rr[m] * w + cc[m])[ok]
        down[src] = (r2 * w + c2)[ok]
    return down


@tool("flow_direction", "Flow direction", "Raster", "D8 direction of steepest descent from each cell (fill sinks first).",
      [P("input", "raster", "Elevation raster (filled)"), P("output", "output", "Output name", "Flow direction")])
def flow_direction(ctx, input, output):
    a, prof = read(ctx, input)
    code = d8_direction(a, cellsize(prof))
    write(ctx, code, prof, output, {"type": "unique", "band": 1, "ramp": "categorical"}, dtype="uint8", nodata=0)
    return {"summary": "D8 flow direction computed (1 east … 128 northeast)"}


def accumulate(down: np.ndarray, valid: np.ndarray, progress=None) -> np.ndarray:
    n = down.size
    indeg = np.bincount(down[down >= 0], minlength=n)
    acc = np.where(valid.ravel(), 1.0, 0.0)
    stack = list(np.nonzero((indeg == 0) & valid.ravel())[0])
    done = 0
    while stack:
        i = stack.pop()
        d = down[i]
        done += 1
        if progress and done % 200000 == 0:
            progress(20 + 75 * done / n, "Accumulating")
        if d >= 0:
            acc[d] += acc[i]
            indeg[d] -= 1
            if indeg[d] == 0:
                stack.append(d)
    return acc


@tool("flow_accumulation", "Flow accumulation", "Raster", "Number of upstream cells that flow into each cell.",
      [P("input", "raster", "Flow direction raster"), P("output", "output", "Output name", "Flow accumulation")], background=True)
def flow_accumulation(ctx, input, output):
    code, prof = read(ctx, input)
    code = np.nan_to_num(code, nan=0).astype("uint8")
    down = downstream_index(code)
    acc = accumulate(down, code > 0, ctx.progress).reshape(code.shape)
    acc[code == 0] = np.nan
    lg = np.log10(np.maximum(acc, 1))
    write(ctx, acc, prof, output, {"type": "stretch", "band": 1, "min": 1, "max": float(np.nanpercentile(acc, 99.5)), "ramp": "blues"})
    return {"summary": f"Largest accumulation {np.nanmax(acc):,.0f} cells", "data": {"max_log": float(np.nanmax(lg))}}


@tool("watershed", "Watershed", "Raster", "Area that drains to pour points.",
      [P("flow_direction", "raster", "Flow direction raster"), P("pour_point", "point", "Pour point"),
       P("snap_cells", "integer", "Snap to highest accumulation within (cells)", 5),
       P("output", "output", "Output name", "Watershed")])
def watershed(ctx, flow_direction, pour_point, snap_cells, output):
    import rasterio
    from pyproj import Transformer
    code, prof = read(ctx, flow_direction)
    code = np.nan_to_num(code, nan=0).astype("uint8")
    h, w = code.shape
    tr = Transformer.from_crs("EPSG:4326", prof["crs"], always_xy=True)
    x, y = tr.transform(float(pour_point[0]), float(pour_point[1]))
    r, c = rasterio.transform.rowcol(prof["transform"], x, y)
    if not (0 <= r < h and 0 <= c < w):
        raise ToolError("The pour point is outside the raster")
    down = downstream_index(code)
    if snap_cells:
        acc = accumulate(down, code > 0).reshape(code.shape)
        k = int(snap_cells)
        win = acc[max(0, r - k):r + k + 1, max(0, c - k):c + k + 1]
        rr, cc = np.unravel_index(np.nanargmax(win), win.shape)
        r, c = max(0, r - k) + rr, max(0, c - k) + cc
    up: dict[int, list[int]] = {}
    src = np.nonzero(down >= 0)[0]
    order = np.argsort(down[src])
    ds, ss = down[src][order], src[order]
    starts = np.searchsorted(ds, np.arange(h * w))
    ends = np.searchsorted(ds, np.arange(h * w), side="right")
    basin = np.zeros(h * w, dtype="uint8")
    stack = [r * w + c]
    while stack:
        i = stack.pop()
        if basin[i]:
            continue
        basin[i] = 1
        stack.extend(ss[starts[i]:ends[i]].tolist())
    b = basin.reshape(h, w)
    cells = int(b.sum())
    write(ctx, b, prof, output + " raster", {"type": "unique", "band": 1, "colors": {"1": "#0a84ff"}}, dtype="uint8", nodata=0)
    from rasterio.features import shapes
    import geopandas as gpd
    from shapely.geometry import shape
    polys = [shape(g) for g, v in shapes(b, mask=b == 1, transform=prof["transform"]) if v == 1]
    gdf = gpd.GeoDataFrame({"cells": [cells]}, geometry=[gpd.GeoSeries(polys).union_all()], crs=prof["crs"])
    gdf["area"] = gdf.geometry.area
    ctx.ws.write_vector(gdf, output, {"type": "single", "fill": "#0a84ff", "stroke": "#0040dd", "width": 2, "fill_opacity": 0.2}, ctx)
    return {"summary": f"Watershed covers {cells:,} cells ({gdf.area.iloc[0]:,.0f} square map units)"}


# -------------------------------------------------------------- conversion
@tool("raster_to_polygon", "Raster to polygon", "Raster", "Turn zones of equal value into polygons.",
      [P("input", "raster", "Input raster"), P("simplify", "bool", "Simplify edges", True), P("output", "output", "Output name", "Raster polygons")])
def raster_to_polygon(ctx, input, simplify, output):
    import rasterio
    import geopandas as gpd
    from rasterio.features import shapes
    from shapely.geometry import shape
    path = ctx.ws.raster_path(input)
    with rasterio.open(path) as src:
        a = src.read(1)
        m = src.read_masks(1) > 0
        if np.issubdtype(a.dtype, np.floating):
            raise ToolError("Raster to polygon needs an integer raster. Reclassify it first.")
        recs = [(shape(g), v) for g, v in shapes(a, mask=m, transform=src.transform)]
        crs = src.crs
    if len(recs) > 200000:
        raise ToolError("Too many zones to convert; reclassify into fewer classes first")
    gdf = gpd.GeoDataFrame({"value": [v for _, v in recs]}, geometry=[g for g, _ in recs], crs=crs)
    if simplify:
        gdf.geometry = gdf.geometry.simplify(abs(src.transform.a) * 0.75)
    ctx.ws.write_vector(gdf, output, {"type": "categorized", "field": "value", "stroke": "#ffffff", "width": 0.5, "fill_opacity": 0.7}, ctx)
    return {"summary": f"{len(gdf)} polygons from {gdf.value.nunique()} values"}


@tool("polygon_to_raster", "Polygon to raster", "Raster", "Burn polygon values into a raster.",
      [P("input", "vector", "Input polygons", geom=["polygon"]), P("field", "field", "Value field", of="input"),
       P("cell_size", "number", "Cell size (map units)", 10), P("output", "output", "Output name", "Polygon raster")])
def polygon_to_raster(ctx, input, field, cell_size, output):
    from rasterio.features import rasterize
    from rasterio.transform import from_origin
    import pandas as pd
    g = ctx.ws.read(input)
    vals = g[field]
    codes = None
    if not pd.api.types.is_numeric_dtype(vals):
        cats = sorted(vals.dropna().astype(str).unique())
        codes = {c: i + 1 for i, c in enumerate(cats)}
        vals = vals.astype(str).map(codes)
    b = g.total_bounds
    w, h = int(math.ceil((b[2] - b[0]) / cell_size)), int(math.ceil((b[3] - b[1]) / cell_size))
    if w * h > 60_000_000:
        raise ToolError("That cell size makes a very large raster; choose a bigger cell")
    t = from_origin(b[0], b[3], cell_size, cell_size)
    a = rasterize(((geom, float(v)) for geom, v in zip(g.geometry, vals) if geom is not None and pd.notna(v)),
                  out_shape=(h, w), transform=t, fill=np.nan, dtype="float64")
    write(ctx, a, {"crs": g.crs, "transform": t}, output,
          {"type": "unique", "band": 1, "ramp": "categorical"} if codes else stretch_style(a, "viridis"))
    return {"summary": f"{w} × {h} cells" + (f"; codes {codes}" if codes else "")}


@tool("composite_bands", "Composite bands", "Raster", "Stack single-band rasters into one multiband raster.",
      [P("inputs", "layers", "Input rasters"), P("output", "output", "Output name", "Composite")])
def composite_bands(ctx, inputs, output):
    import rasterio
    if not inputs:
        raise ToolError("Pick rasters to combine")
    first = ctx.ws.raster_path(inputs[0])
    with rasterio.open(first) as s:
        prof = {"crs": s.crs, "transform": s.transform}
        dtype = s.dtypes[0]
        bands = [s.read(1).astype("float64")]
    for r in inputs[1:]:
        bands.append(align_to(ctx, first, ctx.ws.raster_path(r)))
    arr = np.stack(bands)
    st = {"type": "rgb", "bands": [1, 2, 3]} if len(bands) >= 3 and dtype == "uint8" else stretch_style(arr[0], "gray")
    write(ctx, arr, prof, output, st, dtype=dtype if dtype == "uint8" else "float32")
    return {"summary": f"{len(bands)}-band composite"}


@tool("build_pyramids", "Build pyramids", "Raster", "Build overviews so a raster draws quickly at small scales.",
      [P("input", "raster", "Raster")])
def build_pyramids(ctx, input):
    gdal = _gdal()
    l = ctx.ws.resolve(input)
    ds = gdal.Open(l.source, gdal.GA_Update)
    levels = [f for f in (2, 4, 8, 16, 32, 64) if max(ds.RasterXSize, ds.RasterYSize) / f >= 64]
    ds.BuildOverviews("AVERAGE", levels)
    ds = None
    return {"summary": f"Built {len(levels)} pyramid levels for {l.name}"}


@tool("calculate_statistics", "Calculate statistics", "Raster", "Compute band statistics and a histogram.",
      [P("input", "raster", "Raster")])
def calculate_statistics(ctx, input):
    import rasterio
    l = ctx.ws.resolve(input)
    rows = []
    with rasterio.open(l.source) as s:
        for b in range(1, s.count + 1):
            a = s.read(b, masked=True).compressed().astype(float)
            rows.append([b, round(a.min(), 3), round(a.max(), 3), round(a.mean(), 3), round(a.std(), 3), int(a.size)])
    gdal = _gdal()
    ds = gdal.Open(l.source)
    for b in range(1, ds.RasterCount + 1):
        ds.GetRasterBand(b).ComputeStatistics(False)
    ds = None
    return {"summary": f"Statistics for {len(rows)} band(s) of {l.name}",
            "table": {"columns": ["Band", "Min", "Max", "Mean", "Std", "Cells"], "rows": rows}}
