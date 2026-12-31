"""Statistics: summaries, regression and spatial autocorrelation."""
from __future__ import annotations

import numpy as np
import pandas as pd

from ..registry import P, ToolError, tool
from ..workspace import distance_in_crs, projected
from . import UNITS
from .vector import distance_weights

STATS = ["sum", "mean", "min", "max", "count", "std", "median", "range"]


def _num(g, f):
    if f not in g.columns:
        raise ToolError(f"No field {f}")
    return pd.to_numeric(g[f], errors="coerce")


@tool("summary_statistics", "Summary statistics", "Statistics",
      "Summarize a field, optionally by groups of another field, into a table.",
      [P("input", "vector", "Input table"), P("field", "field", "Statistic field", of="input"),
       P("statistic", "enum", "Statistic", "sum", options=STATS),
       P("group_by", "field", "Case field (group by)", required=False, of="input"),
       P("output", "output", "Output name", "Summary")])
def summary_statistics(ctx, input, field, statistic, group_by, output):
    g = ctx.ws.read(input)
    v = _num(g, field)
    df = pd.DataFrame({field: v})
    if group_by:
        df[group_by] = g[group_by].astype(str)
        grp = df.groupby(group_by)[field]
        res = grp.agg(lambda s: s.max() - s.min()) if statistic == "range" else grp.agg(statistic)
        cnt = grp.count()
        tab = pd.DataFrame({group_by: res.index, f"{statistic}_{field}": res.values.round(3), "count": cnt.values})
        tab = tab.sort_values(f"{statistic}_{field}", ascending=False)
    else:
        val = (v.max() - v.min()) if statistic == "range" else getattr(v, statistic)()
        tab = pd.DataFrame({f"{statistic}_{field}": [round(float(val), 3)], "count": [int(v.count())]})
    ctx.ws.write_table(tab, output if output != "Summary" else f"{ctx.ws.resolve(input).name} {statistic} of {field}", ctx)
    ctx.table = {"columns": list(tab.columns), "rows": tab.values.tolist(), "chart": {"label": 0, "value": 1} if group_by else None}
    total = float(v.sum()) if statistic == "sum" else None
    s = f"{statistic.capitalize()} of {field}" + (f" by {group_by} for {len(tab)} groups" if group_by else f": {tab.iloc[0, 0]:,}")
    if total is not None and group_by:
        s += f" (total {total:,.1f})"
    return {"summary": s}


@tool("regression", "Regression", "Statistics", "Ordinary least squares regression of one field on others.",
      [P("input", "vector", "Input features"), P("dependent", "field", "Dependent variable", of="input"),
       P("explanatory", "string", "Explanatory fields, comma separated"), P("output", "output", "Output name", "Regression")])
def regression(ctx, input, dependent, explanatory, output):
    g = ctx.ws.read(input)
    xs = [x.strip() for x in explanatory.split(",") if x.strip()]
    y = _num(g, dependent)
    X = pd.concat([_num(g, x) for x in xs], axis=1)
    ok = y.notna() & X.notna().all(axis=1)
    if ok.sum() < len(xs) + 3:
        raise ToolError("Not enough complete rows for regression")
    A = np.column_stack([np.ones(ok.sum()), X[ok].to_numpy(float)])
    b, *_ = np.linalg.lstsq(A, y[ok].to_numpy(float), rcond=None)
    pred = A @ b
    resid = y[ok].to_numpy(float) - pred
    n, k = A.shape
    sse = float((resid ** 2).sum())
    sst = float(((y[ok] - y[ok].mean()) ** 2).sum())
    r2 = 1 - sse / sst if sst else 0
    adj = 1 - (1 - r2) * (n - 1) / max(n - k, 1)
    se = np.sqrt(np.diag(sse / max(n - k, 1) * np.linalg.pinv(A.T @ A)))
    from scipy.stats import t as tdist
    tv = b / np.where(se == 0, 1, se)
    pv = 2 * (1 - tdist.cdf(np.abs(tv), max(n - k, 1)))
    out = g.copy()
    out["predicted"] = np.nan
    out["residual"] = np.nan
    out.loc[ok, "predicted"] = pred
    out.loc[ok, "residual"] = resid
    out["std_resid"] = out["residual"] / (np.std(resid) or 1)
    ctx.ws.write_vector(out, output, {"type": "graduated", "field": "std_resid", "ramp": "red-green", "stroke": "#ffffff", "width": 1, "fill_opacity": 0.8, "radius": 6}, ctx)
    names = ["Intercept"] + xs
    rows = [[nm, round(float(c), 5), round(float(s), 5), round(float(t), 3), round(float(p), 4)] for nm, c, s, t, p in zip(names, b, se, tv, pv)]
    ctx.table = {"columns": ["Variable", "Coefficient", "Std error", "t", "p"], "rows": rows}
    return {"summary": f"R² {r2:.3f} (adjusted {adj:.3f}) on {n} features"}


def _weights(g, band, unit):
    c = g.geometry.representative_point()
    xy = np.column_stack([c.x, c.y])
    W = distance_weights(xy, distance_in_crs(band, unit, g.crs) if band else None).astype(float)
    rs = np.asarray(W.sum(axis=1)).ravel()
    rs[rs == 0] = 1
    from scipy import sparse
    return sparse.diags(1 / rs) @ W  # row-standardized


@tool("spatial_autocorrelation", "Spatial autocorrelation", "Statistics", "Global Moran's I: are values clustered, dispersed or random?",
      [P("input", "vector", "Input features"), P("field", "field", "Field", of="input"),
       P("distance_band", "number", "Distance band (0 = 8 nearest neighbors)", 0), P("unit", "enum", "Unit", "feet", options=UNITS)])
def spatial_autocorrelation(ctx, input, field, distance_band, unit):
    from scipy.stats import norm
    g = projected(ctx.ws.read(input), ctx.ws)
    x = _num(g, field).fillna(0).to_numpy(float)
    n = len(x)
    if n < 8:
        raise ToolError("Needs at least 8 features")
    W = _weights(g, distance_band, unit)
    z = x - x.mean()
    S0 = W.sum()
    I = n / S0 * float(z @ (W @ z)) / float(z @ z)
    rng = np.random.default_rng(0)
    sims = []
    for _ in range(499):
        zp = rng.permutation(z)
        sims.append(n / S0 * float(zp @ (W @ zp)) / float(zp @ zp))
    sims = np.array(sims)
    zs = (I - sims.mean()) / (sims.std() or 1)
    p = 2 * (1 - norm.cdf(abs(zs)))
    pattern = "clustered" if zs > 1.96 else "dispersed" if zs < -1.96 else "random"
    ctx.table = {"columns": ["Moran's I", "Expected I", "z-score", "p-value", "Pattern"],
                 "rows": [[round(I, 4), round(-1 / (n - 1), 4), round(zs, 3), round(p, 4), pattern]]}
    return {"summary": f"Moran's I {I:.3f}, z {zs:.2f}, p {p:.4f}: the pattern looks {pattern}"}


@tool("cluster_outlier", "Cluster and outlier", "Statistics", "Local Moran's I: high-high and low-low clusters and outliers.",
      [P("input", "vector", "Input features"), P("field", "field", "Field", of="input"),
       P("distance_band", "number", "Distance band (0 = 8 nearest neighbors)", 0), P("unit", "enum", "Unit", "feet", options=UNITS),
       P("output", "output", "Output name", "Clusters and outliers")])
def cluster_outlier(ctx, input, field, distance_band, unit, output):
    g = projected(ctx.ws.read(input), ctx.ws)
    x = _num(g, field).fillna(0).to_numpy(float)
    n = len(x)
    if n < 8:
        raise ToolError("Needs at least 8 features")
    W = _weights(g, distance_band, unit)
    z = (x - x.mean()) / (x.std() or 1)
    lag = W @ z
    Ii = z * lag
    rng = np.random.default_rng(0)
    perms = 199
    cnt = np.zeros(n)
    Wl = W.tolil()
    for i in range(n):
        nb = Wl.rows[i]
        if not nb:
            continue
        wv = np.array(Wl.data[i])
        others = np.delete(z, i)
        sims = np.array([z[i] * (wv @ rng.choice(others, len(nb), replace=False)) for _ in range(perms)])
        cnt[i] = (np.abs(sims) >= abs(Ii[i])).sum()
    p = (cnt + 1) / (perms + 1)
    cls = np.where(p >= 0.05, "Not significant",
                   np.where((z > 0) & (lag > 0), "High-high cluster",
                            np.where((z < 0) & (lag < 0), "Low-low cluster",
                                     np.where(z > 0, "High-low outlier", "Low-high outlier"))))
    out = g.copy()
    out["lmi_i"] = np.round(Ii, 4)
    out["lmi_p"] = np.round(p, 4)
    out["lmi_class"] = cls
    ctx.ws.write_vector(out, output, {"type": "categorized", "field": "lmi_class", "colors": {
        "High-high cluster": "#d7191c", "Low-low cluster": "#2c7bb6", "High-low outlier": "#fdae61",
        "Low-high outlier": "#abd9e9", "Not significant": "#eeeeee"}, "stroke": "#ffffff", "width": 1, "fill_opacity": 0.85, "radius": 6}, ctx)
    vc = pd.Series(cls).value_counts()
    return {"summary": ", ".join(f"{v} {k.lower()}" for k, v in vc.items())}
