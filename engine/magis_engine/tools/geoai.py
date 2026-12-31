"""GeoAI: machine learning on imagery and features, with scikit-learn.

Rasters: supervised classification from training polygons or points, segmentation, principal components
and accuracy assessment (unsupervised classification is classify_pixels, in imagery.py).
Features: forest-based classification and regression, multivariate clustering, density-based
clustering and outlier detection.
"""
from __future__ import annotations

import warnings

import numpy as np
import pandas as pd

from ..registry import P, ToolError, tool
from ..workspace import distance_in_crs, projected
from . import UNITS
from .imagery import _bands
from .raster import write

CAT = "GeoAI"
# scikit-learn's note about k-means and Intel MKL threads on Windows is not something people can act on
warnings.filterwarnings("ignore", message="KMeans is known to have a memory leak")
CLASSIFIERS = ["random forest", "gradient boosting", "support vector machine", "maximum likelihood", "k-nearest neighbors"]
PALETTE = ["#1f77b4", "#ff7f0e", "#2ca02c", "#d62728", "#9467bd", "#8c564b", "#e377c2", "#7f7f7f", "#bcbd22", "#17becf",
           "#aec7e8", "#ffbb78", "#98df8a", "#ff9896", "#c5b0d5", "#c49c94", "#f7b6d2", "#c7c7c7", "#dbdb8d", "#9edae5"]


def _fields(v) -> list[str]:
    """A fields parameter: a list, or names separated by commas."""
    if not v:
        return []
    if isinstance(v, str):
        v = v.split(",")
    return [str(x).strip() for x in v if str(x).strip()]


def _classifier(method: str, n: int):
    from sklearn.ensemble import HistGradientBoostingClassifier, RandomForestClassifier
    from sklearn.pipeline import make_pipeline
    from sklearn.preprocessing import StandardScaler
    if method == "random forest":
        return RandomForestClassifier(n_estimators=150, n_jobs=-1, random_state=0, class_weight="balanced")
    if method == "gradient boosting":
        return HistGradientBoostingClassifier(random_state=0)
    if method == "support vector machine":
        from sklearn.svm import SVC
        return make_pipeline(StandardScaler(), SVC(kernel="rbf", C=10, gamma="scale"))
    if method == "maximum likelihood":
        # the classic remote-sensing classifier: one Gaussian per class, full covariance
        from sklearn.discriminant_analysis import QuadraticDiscriminantAnalysis
        return QuadraticDiscriminantAnalysis(reg_param=0.05)
    if method == "k-nearest neighbors":
        from sklearn.neighbors import KNeighborsClassifier
        return make_pipeline(StandardScaler(), KNeighborsClassifier(n_neighbors=min(7, max(1, n - 1))))
    raise ToolError(f"Unknown method '{method}'. Use one of: {', '.join(CLASSIFIERS)}")


def _balanced(X, y, per_class: int, seed=0):
    """At most per_class samples of each class, so big classes don't drown small ones (and SVMs stay fast)."""
    rng = np.random.default_rng(seed)
    keep = []
    for c in np.unique(y):
        idx = np.flatnonzero(y == c)
        keep.append(idx if len(idx) <= per_class else rng.choice(idx, per_class, replace=False))
    k = np.concatenate(keep)
    return X[k], y[k]


def _assess(model, X, y, names: dict):
    """Hold out 30% (by class) to measure accuracy, then refit on everything."""
    from sklearn.metrics import cohen_kappa_score, confusion_matrix
    from sklearn.model_selection import train_test_split
    counts = pd.Series(y).value_counts()
    acc = kappa = None
    table = None
    if len(counts) > 1 and counts.min() >= 3:
        Xa, Xb, ya, yb = train_test_split(X, y, test_size=0.3, random_state=0, stratify=y)
        model.fit(Xa, ya)
        p = model.predict(Xb)
        acc, kappa = float((p == yb).mean()), float(cohen_kappa_score(yb, p))
        labels = sorted(np.unique(y))
        cm = confusion_matrix(yb, p, labels=labels)
        table = {"columns": ["Reference \\ Predicted"] + [names[l] for l in labels] + ["Recall"],
                 "rows": [[names[l]] + [int(v) for v in row] + [round(row[i] / max(1, row.sum()), 3)] for i, (l, row) in enumerate(zip(labels, cm))]}
    model.fit(X, y)
    return acc, kappa, table


# ------------------------------------------------------------------------------------------- rasters
def _training_pixels(ctx, a, prof, training, field):
    from rasterio import features
    g = ctx.ws.read(training)
    if field not in g.columns:
        raise ToolError(f"The training features have no field '{field}'")
    g = g[g[field].notna() & g.geometry.notna() & ~g.geometry.is_empty]
    if g.crs is None:
        raise ToolError("The training features have no coordinate system")
    g = g.to_crs(prof["crs"])
    names = sorted(g[field].astype(str).unique())
    if len(names) < 2:
        raise ToolError("Training needs at least two classes in the class field")
    if len(names) > 250:
        raise ToolError(f"'{field}' has {len(names)} different values; pick a field of class names")
    code = {v: i + 1 for i, v in enumerate(names)}
    points = g.geom_type.isin(["Point", "MultiPoint", "LineString", "MultiLineString"]).any()
    h, w = a.shape[1:]
    lab = features.rasterize(((geom, code[str(v)]) for geom, v in zip(g.geometry, g[field])), out_shape=(h, w),
                             transform=prof["transform"], fill=0, dtype="uint16", all_touched=bool(points))
    m = (lab > 0) & np.isfinite(a).all(0)
    if not m.any():
        raise ToolError("The training features don't cover any pixels of the image")
    return a[:, m].T, lab[m].astype(int), {i + 1: n for i, n in enumerate(names)}


def _predict_image(model, a, ctx, chunk=250_000):
    b, h, w = a.shape
    X = a.reshape(b, -1).T
    ok = np.isfinite(X).all(1)
    out = np.zeros(len(X), dtype="uint8")
    idx = np.flatnonzero(ok)
    for s in range(0, len(idx), chunk):
        part = idx[s:s + chunk]
        out[part] = model.predict(X[part])
        ctx.progress(40 + int(50 * min(1, (s + chunk) / max(1, len(idx)))), "Classifying pixels")
    return out.reshape(h, w)


@tool("supervised_classification", "Supervised classification", CAT,
      "Classify an image from training polygons or points that name the class of what they cover "
      "(random forest, gradient boosting, support vector machine, maximum likelihood or nearest neighbors). "
      "Reports accuracy on a 30% hold-out of the training pixels.",
      [P("input", "raster", "Image"), P("training", "vector", "Training features"),
       P("class_field", "field", "Class field", of="training"),
       P("method", "enum", "Classifier", "random forest", options=CLASSIFIERS),
       P("samples_per_class", "integer", "Training pixels per class, at most", 5000),
       P("output", "output", "Output name", "Supervised classification")], also=["Imagery"])
def supervised_classification(ctx, input, training, class_field, method, samples_per_class, output):
    a, prof, _ = _bands(ctx, input)
    ctx.progress(10, "Reading training pixels")
    X, y, names = _training_pixels(ctx, a, prof, training, class_field)
    cap = int(samples_per_class or 5000)
    if method == "support vector machine":
        cap = min(cap, 1500)
    X, y = _balanced(X, y, cap)
    ctx.progress(25, f"Training a {method} classifier on {len(y):,} pixels")
    model = _classifier(method, len(y))
    acc, kappa, table = _assess(model, X, y, names)
    lab = _predict_image(model, a, ctx)
    style = {"type": "unique", "band": 1, "colors": {str(k): PALETTE[(k - 1) % len(PALETTE)] for k in names},
             "labels": {str(k): v for k, v in names.items()}}
    write(ctx, lab, prof, output, style, dtype="uint8", nodata=0)
    counts = np.bincount(lab.ravel(), minlength=len(names) + 1)[1:]
    total = max(1, counts.sum())
    cover = {"columns": ["Class", "Code", "Cells", "Percent"],
             "rows": [[names[i + 1], i + 1, int(c), round(c / total * 100, 1)] for i, c in enumerate(counts)]}
    s = f"{len(names)} classes with {method}"
    if acc is not None:
        s += f": {acc * 100:.1f}% accurate on held-out training pixels (kappa {kappa:.2f})"
    return {"summary": s, "table": table or cover, "tables": [t for t in (table, cover) if t]}


@tool("segment_image", "Segment image", CAT,
      "Group neighboring pixels with similar color into segments (objects), the first step of object-based "
      "image analysis. Each segment gets its own number.",
      [P("input", "raster", "Image"), P("spectral_classes", "integer", "Spectral detail (classes)", 12),
       P("smoothing", "integer", "Smoothing, in pixels", 3), P("min_size", "integer", "Smallest segment, in pixels", 20),
       P("output", "output", "Output name", "Segments")], also=["Imagery"])
def segment_image(ctx, input, spectral_classes, smoothing, min_size, output):
    from scipy import ndimage
    from sklearn.cluster import MiniBatchKMeans
    a, prof, _ = _bands(ctx, input)
    b, h, w = a.shape
    X = a.reshape(b, -1).T
    ok = np.isfinite(X).all(1)
    mu, sd = X[ok].mean(0), X[ok].std(0) + 1e-9
    Z = (X[ok] - mu) / sd
    rng = np.random.default_rng(0)
    km = MiniBatchKMeans(n_clusters=max(2, int(spectral_classes)), random_state=0, n_init=3, batch_size=4096)
    km.fit(Z[rng.choice(len(Z), min(50_000, len(Z)), replace=False)])
    q = np.zeros(len(X), dtype="int32")
    q[ok] = km.predict(Z) + 1
    q = q.reshape(h, w)
    ctx.progress(50, "Smoothing")
    if smoothing and smoothing > 1:
        q = ndimage.median_filter(q, size=int(smoothing))
    seg = np.zeros((h, w), dtype="int64")
    n = 0
    for c in range(1, q.max() + 1):
        lab, k = ndimage.label(q == c)
        seg[lab > 0] = lab[lab > 0] + n
        n += k
    ctx.progress(75, "Merging small segments")
    if min_size and min_size > 1 and n:
        sizes = np.bincount(seg.ravel())
        small = sizes < int(min_size)
        small[0] = False
        if small.any():
            # grow the big segments into the small ones' pixels
            mask = small[seg]
            keep = np.where(mask, 0, seg)
            _, (iy, ix) = ndimage.distance_transform_edt(keep == 0, return_indices=True)
            seg = np.where(mask, keep[iy, ix], seg)
        uniq, seg = np.unique(seg, return_inverse=True)
        seg = seg.reshape(h, w)
        if uniq[0] != 0:
            seg = seg + 1
        n = int(seg.max())
    seg[~ok.reshape(h, w)] = 0
    write(ctx, seg.astype("uint32"), prof, output, {"type": "unique", "band": 1, "ramp": "categorical"}, dtype="uint32", nodata=0)
    return {"summary": f"{n:,} segments"}


@tool("principal_components", "Principal components", CAT,
      "Compress an image's bands into a few uncorrelated components that keep most of the variation.",
      [P("input", "raster", "Multiband image"), P("components", "integer", "Components", 3),
       P("output", "output", "Output name", "Principal components")], also=["Imagery"])
def principal_components(ctx, input, components, output):
    from sklearn.decomposition import PCA
    a, prof, _ = _bands(ctx, input)
    b, h, w = a.shape
    if b < 2:
        raise ToolError("Principal components needs an image with two or more bands")
    k = max(1, min(int(components), b))
    X = a.reshape(b, -1).T
    ok = np.isfinite(X).all(1)
    mu, sd = X[ok].mean(0), X[ok].std(0) + 1e-9
    pca = PCA(n_components=k, random_state=0).fit(((X[ok] - mu) / sd)[np.random.default_rng(0).choice(ok.sum(), min(100_000, int(ok.sum())), replace=False)])
    out = np.full((len(X), k), np.nan, dtype="float32")
    out[ok] = pca.transform((X[ok] - mu) / sd)
    write(ctx, out.T.reshape(k, h, w), prof, output, None, count=k)
    ev = pca.explained_variance_ratio_
    return {"summary": f"{k} components keep {ev.sum() * 100:.1f}% of the variation",
            "table": {"columns": ["Component", "Variation explained %"] + [f"Band {i + 1} loading" for i in range(b)],
                      "rows": [[i + 1, round(float(ev[i]) * 100, 2)] + [round(float(v), 3) for v in pca.components_[i]] for i in range(k)]}}


@tool("accuracy_assessment", "Accuracy assessment", CAT,
      "Compare a classified raster with reference points or polygons of known classes: confusion matrix, "
      "overall accuracy, kappa, and each class's user's and producer's accuracy.",
      [P("classified", "raster", "Classified raster"), P("reference", "vector", "Reference features"),
       P("class_field", "field", "Reference class field", of="reference")])
def accuracy_assessment(ctx, classified, reference, class_field):
    import rasterio
    from rasterio import features
    from sklearn.metrics import cohen_kappa_score, confusion_matrix
    lyr = ctx.ws.resolve(classified)
    path = ctx.ws.raster_path(classified)
    names = {str(k): str(v) for k, v in ((lyr.style or {}).get("labels") or {}).items()}
    with rasterio.open(path) as s:
        img = s.read(1)
        nod = s.nodata
        g = ctx.ws.read(reference)
        if class_field not in g.columns:
            raise ToolError(f"The reference features have no field '{class_field}'")
        g = g[g[class_field].notna()].to_crs(s.crs)
        ref_names = sorted(g[class_field].astype(str).unique())
        code = {v: i + 1 for i, v in enumerate(ref_names)}
        pts = g.geom_type.isin(["Point", "MultiPoint"]).any()
        lab = features.rasterize(((geom, code[str(v)]) for geom, v in zip(g.geometry, g[class_field])), out_shape=img.shape,
                                 transform=s.transform, fill=0, dtype="uint16", all_touched=bool(pts))
    m = (lab > 0) & (img != (nod if nod is not None else -1e30))
    if not m.any():
        raise ToolError("The reference features don't overlap the classified raster")
    inv = {v: k for k, v in code.items()}
    truth = np.array([inv[v] for v in lab[m]])
    # the raster stores codes; match them to the reference's class names by label, else by the value itself
    pred = np.array([names.get(str(int(v)), str(int(v))) for v in img[m]])
    labels = sorted(set(truth) | set(pred))
    cm = confusion_matrix(truth, pred, labels=labels)
    acc = float(np.trace(cm) / max(1, cm.sum()))
    kappa = float(cohen_kappa_score(truth, pred, labels=labels))
    rows = []
    for i, l in enumerate(labels):
        prod = cm[i, i] / max(1, cm[i].sum())
        user = cm[i, i] / max(1, cm[:, i].sum())
        rows.append([l] + [int(v) for v in cm[i]] + [round(float(prod), 3), round(float(user), 3)])
    return {"summary": f"Overall accuracy {acc * 100:.1f}%, kappa {kappa:.2f}, from {int(m.sum()):,} reference cells",
            "table": {"columns": ["Reference \\ Classified"] + labels + ["Producer's accuracy", "User's accuracy"], "rows": rows}}


# ------------------------------------------------------------------------------------------ features
def _design(g, fields: list[str], coords: bool):
    """Numeric explanatory variables: numbers as they are, text as one column per value."""
    if not fields:
        fields = [c for c in g.columns if c != g.geometry.name and pd.api.types.is_numeric_dtype(g[c]) and not c.startswith("__")]
    missing = [f for f in fields if f not in g.columns]
    if missing:
        raise ToolError(f"No field named {', '.join(missing)}")
    parts = []
    for f in fields:
        col = g[f]
        if pd.api.types.is_numeric_dtype(col):
            parts.append(pd.to_numeric(col, errors="coerce").rename(f))
        else:
            if col.nunique() > 50:
                raise ToolError(f"'{f}' has too many different values to use as a category")
            parts.append(pd.get_dummies(col.astype(str), prefix=f, dtype=float))
    if coords:
        c = g.geometry.representative_point()
        parts += [pd.Series(c.x.values, index=g.index, name="x"), pd.Series(c.y.values, index=g.index, name="y")]
    if not parts:
        raise ToolError("Pick one or more explanatory fields")
    X = pd.concat(parts, axis=1)
    return X, fields


def _with_unique(field: str, values) -> dict:
    vals = [str(v) for v in pd.unique(pd.Series(values).dropna())][:20]
    return {"type": "unique", "field": field, "colors": {v: PALETTE[i % len(PALETTE)] for i, v in enumerate(sorted(vals))},
            "stroke": "#ffffff", "width": 1, "fill_opacity": 0.75}


@tool("classify_features", "Forest-based classification and regression", CAT,
      "Train a model on features where a field is known and predict it where it isn't (or for new features). "
      "Text fields are classified; number fields are predicted (regression). Reports accuracy and which "
      "explanatory fields matter most.",
      [P("input", "vector", "Input features"), P("to_predict", "field", "Field to predict", of="input"),
       P("explanatory", "fields", "Explanatory fields", of="input", required=False, help="blank uses every number field"),
       P("method", "enum", "Model", "random forest", options=["random forest", "gradient boosting"]),
       P("use_location", "bool", "Use location as an explanatory variable", False),
       P("output", "output", "Output name", "Predicted")], also=["Statistics"])
def classify_features(ctx, input, to_predict, explanatory, method, use_location, output):
    from sklearn.ensemble import (HistGradientBoostingClassifier, HistGradientBoostingRegressor,
                                  RandomForestClassifier, RandomForestRegressor)
    from sklearn.inspection import permutation_importance
    from sklearn.model_selection import train_test_split
    g = projected(ctx.ws.read(input), ctx.ws)
    if to_predict not in g.columns:
        raise ToolError(f"No field named '{to_predict}'")
    X, used = _design(g, [f for f in _fields(explanatory) if f != to_predict], bool(use_location))
    X = X.drop(columns=[c for c in X.columns if c == to_predict], errors="ignore").astype(float)
    y = g[to_predict]
    known = y.notna() & X.notna().all(axis=1)
    if known.sum() < 10:
        raise ToolError(f"Only {int(known.sum())} features have '{to_predict}' and every explanatory field; at least 10 are needed")
    regression = pd.api.types.is_numeric_dtype(y) and y[known].nunique() > 10
    if regression:
        model = RandomForestRegressor(n_estimators=200, n_jobs=-1, random_state=0) if method == "random forest" else HistGradientBoostingRegressor(random_state=0)
        yk = y[known].astype(float)
    else:
        model = (RandomForestClassifier(n_estimators=200, n_jobs=-1, random_state=0, class_weight="balanced") if method == "random forest"
                 else HistGradientBoostingClassifier(random_state=0))
        yk = y[known].astype(str)
    Xk = X[known]
    strat = None if regression or yk.value_counts().min() < 2 else yk
    Xa, Xb, ya, yb = train_test_split(Xk, yk, test_size=0.25, random_state=0, stratify=strat)
    model.fit(Xa, ya)
    score = float(model.score(Xb, yb))
    imp = permutation_importance(model, Xb, yb, n_repeats=5, random_state=0)
    model.fit(Xk, yk)
    ok = X.notna().all(axis=1)
    out = g.copy()
    pred = pd.Series([None] * len(g), index=g.index, dtype=object)
    pred[ok] = model.predict(X[ok])
    out[f"{to_predict}_predicted"] = pd.to_numeric(pred, errors="coerce") if regression else pred
    out["was_known"] = known.astype(int)
    if not regression and hasattr(model, "predict_proba"):
        out["probability"] = np.nan
        out.loc[ok, "probability"] = model.predict_proba(X[ok]).max(1).round(3)
    style = (_with_unique(f"{to_predict}_predicted", out[f"{to_predict}_predicted"]) if not regression else
             {"type": "graduated", "field": f"{to_predict}_predicted", "ramp": "viridis", "stroke": "#ffffff", "width": 1, "fill_opacity": 0.8})
    ctx.ws.write_vector(out, output if output != "Predicted" else f"{ctx.ws.resolve(input).name} predicted", style, ctx)
    order = np.argsort(-imp.importances_mean)
    filled = int((~known & ok).sum())
    what = f"R² {score:.2f}" if regression else f"{score * 100:.1f}% accurate"
    return {"summary": f"{'Regression' if regression else 'Classification'} of {to_predict}: {what} on held-out features; predicted {filled} unknown",
            "table": {"columns": ["Explanatory variable", "Importance"],
                      "rows": [[X.columns[i], round(float(imp.importances_mean[i]), 4)] for i in order[:25]]}}


def _auto_k(Z, lo=2, hi=8):
    from sklearn.cluster import KMeans
    from sklearn.metrics import silhouette_score
    best, bk = -2, lo
    sample = Z if len(Z) <= 3000 else Z[np.random.default_rng(0).choice(len(Z), 3000, replace=False)]
    for k in range(lo, min(hi, len(sample) - 1) + 1):
        lab = KMeans(n_clusters=k, n_init=4, random_state=0).fit_predict(sample)
        s = silhouette_score(sample, lab)
        if s > best:
            best, bk = s, k
    return bk, best


@tool("cluster_features", "Multivariate clustering", CAT,
      "Group features into clusters of similar attribute values (unsupervised classification of features). "
      "Leave the number of clusters at 0 to pick the best by silhouette score.",
      [P("input", "vector", "Input features"), P("fields", "fields", "Analysis fields", of="input"),
       P("method", "enum", "Method", "k-means", options=["k-means", "Gaussian mixture", "hierarchical (Ward)"]),
       P("clusters", "integer", "Number of clusters (0 = best)", 0),
       P("use_location", "bool", "Keep clusters close together in space", False),
       P("output", "output", "Output name", "Clusters")], also=["Statistics"])
def cluster_features(ctx, input, fields, method, clusters, use_location, output):
    from sklearn.preprocessing import StandardScaler
    g = projected(ctx.ws.read(input), ctx.ws)
    X, _ = _design(g, _fields(fields), bool(use_location))
    ok = X.notna().all(axis=1)
    if ok.sum() < 4:
        raise ToolError("Clustering needs at least 4 features with every analysis field filled in")
    Z = StandardScaler().fit_transform(X[ok].astype(float))
    k = int(clusters or 0)
    sil = None
    if k <= 0:
        k, sil = _auto_k(Z)
    k = min(k, int(ok.sum()) - 1)
    if method == "Gaussian mixture":
        from sklearn.mixture import GaussianMixture
        lab = GaussianMixture(n_components=k, random_state=0).fit_predict(Z)
    elif method.startswith("hierarchical"):
        from sklearn.cluster import AgglomerativeClustering
        if len(Z) > 20000:
            raise ToolError("Hierarchical clustering works on up to 20,000 features; use k-means for more")
        lab = AgglomerativeClustering(n_clusters=k, linkage="ward").fit_predict(Z)
    else:
        from sklearn.cluster import KMeans
        lab = KMeans(n_clusters=k, n_init=10, random_state=0).fit_predict(Z)
    out = g.copy()
    out["cluster"] = pd.array([None] * len(g), dtype="Int64")
    out.loc[ok, "cluster"] = lab + 1
    ctx.ws.write_vector(out, output if output != "Clusters" else f"{ctx.ws.resolve(input).name} clusters", _with_unique("cluster", out["cluster"]), ctx)
    prof = X[ok].astype(float).assign(cluster=lab + 1).groupby("cluster").mean()
    return {"summary": f"{k} clusters with {method}" + (f" (silhouette {sil:.2f})" if sil is not None else ""),
            "table": {"columns": ["Cluster", "Features"] + [f"Mean {c}" for c in prof.columns],
                      "rows": [[int(c), int((lab + 1 == c).sum())] + [round(float(v), 3) for v in prof.loc[c]] for c in prof.index]}}


@tool("density_clustering", "Density-based clustering", CAT,
      "Find clusters of points that are close together in space, and the noise around them (DBSCAN, HDBSCAN or OPTICS).",
      [P("input", "vector", "Input points", geom=["point"]),
       P("method", "enum", "Method", "HDBSCAN", options=["HDBSCAN", "DBSCAN", "OPTICS"]),
       P("min_features", "integer", "Minimum features per cluster", 5),
       P("distance", "number", "Search distance (DBSCAN)", 500), P("unit", "enum", "Unit", "feet", options=UNITS),
       P("output", "output", "Output name", "Density clusters")])
def density_clustering(ctx, input, method, min_features, distance, unit, output):
    g = projected(ctx.ws.read(input), ctx.ws)
    c = g.geometry.representative_point()
    XY = np.c_[c.x.values, c.y.values]
    m = max(2, int(min_features))
    if method == "DBSCAN":
        from sklearn.cluster import DBSCAN
        lab = DBSCAN(eps=distance_in_crs(float(distance), unit, g.crs), min_samples=m).fit_predict(XY)
    elif method == "OPTICS":
        from sklearn.cluster import OPTICS
        lab = OPTICS(min_samples=m).fit_predict(XY)
    else:
        from sklearn.cluster import HDBSCAN
        lab = HDBSCAN(min_cluster_size=m).fit_predict(XY)
    out = g.copy()
    out["cluster"] = np.where(lab < 0, 0, lab + 1)
    out["noise"] = (lab < 0).astype(int)
    st = _with_unique("cluster", out["cluster"])
    st["colors"]["0"] = "#9aa0a6"
    ctx.ws.write_vector(out, output if output != "Density clusters" else f"{ctx.ws.resolve(input).name} clusters", st, ctx)
    n = int(lab.max() + 1) if len(lab) else 0
    return {"summary": f"{n} clusters; {int((lab < 0).sum())} of {len(lab)} points are noise"}


@tool("detect_outliers", "Find outliers (isolation forest)", CAT,
      "Flag features whose combination of attribute values is unusual, with an isolation forest.",
      [P("input", "vector", "Input features"), P("fields", "fields", "Analysis fields", of="input", required=False,
       help="blank uses every number field"),
       P("share", "number", "Expected share of outliers (0 to 0.5)", 0.05),
       P("use_location", "bool", "Include location", False),
       P("output", "output", "Output name", "Outliers")], also=["Statistics"])
def detect_outliers(ctx, input, fields, share, use_location, output):
    from sklearn.ensemble import IsolationForest
    g = projected(ctx.ws.read(input), ctx.ws)
    X, _ = _design(g, _fields(fields), bool(use_location))
    ok = X.notna().all(axis=1)
    if ok.sum() < 10:
        raise ToolError("Outlier detection needs at least 10 features with every field filled in")
    f = IsolationForest(contamination=min(0.5, max(0.001, float(share))), random_state=0).fit(X[ok].astype(float))
    out = g.copy()
    out["outlier"] = 0
    out.loc[ok, "outlier"] = (f.predict(X[ok].astype(float)) < 0).astype(int)
    out["anomaly_score"] = np.nan
    out.loc[ok, "anomaly_score"] = (-f.score_samples(X[ok].astype(float))).round(4)
    st = {"type": "unique", "field": "outlier", "colors": {"0": "#9aa0a6", "1": "#ff375f"}, "labels": {"0": "Typical", "1": "Outlier"},
          "stroke": "#ffffff", "width": 1, "fill_opacity": 0.75}
    ctx.ws.write_vector(out, output if output != "Outliers" else f"{ctx.ws.resolve(input).name} outliers", st, ctx)
    return {"summary": f"{int(out['outlier'].sum())} of {int(ok.sum())} features are outliers"}
