"""Analysis tools: overlay, proximity, selection and hot spots."""
from __future__ import annotations

import numpy as np
import pandas as pd

from ..registry import P, ToolError, tool
from ..workspace import distance_in_crs, projected, to_unit
from . import UNITS, query


def _pair(ctx, a, b):
    ga = projected(ctx.ws.read(a), ctx.ws)
    gb = ctx.ws.read(b)
    gb = gb.to_crs(ga.crs) if gb.crs != ga.crs else gb
    return ga, gb


def _clean(gdf):
    gdf = gdf[~gdf.geometry.is_empty & gdf.geometry.notna()].copy()
    gdf.geometry = gdf.geometry.make_valid()
    return gdf


@tool("buffer", "Buffer", "Analysis",
      "Create polygons around features at a set distance.",
      [P("input", "vector", "Input features"), P("distance", "number", "Distance", 500),
       P("unit", "enum", "Unit", "feet", options=UNITS),
       P("dissolve", "bool", "Dissolve into one feature", True),
       P("output", "output", "Output name", "Buffer")])
def buffer(ctx, input, distance, unit, dissolve, output):
    g = projected(ctx.ws.read(input), ctx.ws)
    d = distance_in_crs(distance, unit, g.crs)
    ctx.progress(30, "Buffering")
    out = g.copy()
    out.geometry = g.geometry.buffer(d, resolution=16)
    if dissolve:
        import geopandas as gpd
        out = gpd.GeoDataFrame({"distance": [float(distance)], "unit": [unit]}, geometry=[out.union_all()], crs=g.crs)
    else:
        out["buffer_dist"] = float(distance)
    name = output if output != "Buffer" else f"{ctx.ws.resolve(input).name} buffer {distance:g} {unit}"
    l = ctx.ws.write_vector(out, name, {"type": "single", "fill": "#ff9f0a", "stroke": "#f56300", "width": 1.5, "fill_opacity": 0.18}, ctx)
    return {"summary": f"Buffered {len(g)} features by {distance:g} {unit} into {l.name}"}


@tool("clip", "Clip", "Analysis", "Cut input features to the shape of clip polygons.",
      [P("input", "vector", "Input features"), P("clip_features", "vector", "Clip polygons", geom=["polygon"]),
       P("output", "output", "Output name", "Clip")])
def clip(ctx, input, clip_features, output):
    import geopandas as gpd
    a, b = _pair(ctx, input, clip_features)
    out = gpd.clip(_clean(a), _clean(b).union_all())
    l = ctx.ws.write_vector(out, output if output != "Clip" else f"{ctx.ws.resolve(input).name} clipped", ctx=ctx)
    return {"summary": f"{len(out)} of {len(a)} features remain inside the clip area"}


def _overlay(ctx, input, other, how, output, default):
    import geopandas as gpd
    a, b = _pair(ctx, input, other)
    ctx.progress(20, "Overlaying")
    out = gpd.overlay(_clean(a).reset_index(drop=True), _clean(b).reset_index(drop=True), how=how, keep_geom_type=True)
    name = output if output != default else f"{ctx.ws.resolve(input).name} {how} {ctx.ws.resolve(other).name}"
    ctx.ws.write_vector(out, name, ctx=ctx)
    return {"summary": f"{default}: {len(out)} features"}


@tool("intersect", "Intersect", "Analysis", "Keep the parts where both layers overlap, with attributes from both.",
      [P("input", "vector", "Input features"), P("overlay", "vector", "Overlay features"),
       P("output", "output", "Output name", "Intersect")])
def intersect(ctx, input, overlay, output):
    return _overlay(ctx, input, overlay, "intersection", output, "Intersect")


@tool("union", "Union", "Analysis", "Combine two polygon layers, splitting where they overlap.",
      [P("input", "vector", "Input polygons", geom=["polygon"]), P("overlay", "vector", "Overlay polygons", geom=["polygon"]),
       P("output", "output", "Output name", "Union")])
def union(ctx, input, overlay, output):
    return _overlay(ctx, input, overlay, "union", output, "Union")


@tool("erase", "Erase", "Analysis", "Remove the parts of input features covered by erase polygons.",
      [P("input", "vector", "Input features"), P("erase_features", "vector", "Erase polygons", geom=["polygon"]),
       P("output", "output", "Output name", "Erase")])
def erase(ctx, input, erase_features, output):
    return _overlay(ctx, input, erase_features, "difference", output, "Erase")


@tool("spatial_join", "Spatial join", "Analysis", "Attach attributes from one layer to another by location.",
      [P("target", "vector", "Target features"), P("join", "vector", "Join features"),
       P("predicate", "enum", "Match option", "intersects", options=["intersects", "within", "contains", "touches", "crosses", "nearest"]),
       P("output", "output", "Output name", "Spatial join")])
def spatial_join(ctx, target, join, predicate, output):
    import geopandas as gpd
    a, b = _pair(ctx, target, join)
    if predicate == "nearest":
        out = gpd.sjoin_nearest(a, b, how="left", distance_col="join_dist")
    else:
        out = gpd.sjoin(a, b, how="left", predicate=predicate)
    out = out[~out.index.duplicated(keep="first")].drop(columns=["index_right"], errors="ignore")
    ctx.ws.write_vector(out, output if output != "Spatial join" else f"{ctx.ws.resolve(target).name} joined", ctx=ctx)
    matched = int(out.filter(regex="_right$|join_dist").notna().any(axis=1).sum()) if len(out.columns) else len(out)
    return {"summary": f"Joined {len(out)} target features ({matched} matched)"}


def _key(col):
    """Join keys as text, so 7, 7.0 and '7' all match."""
    def k(v):
        if v is None or (isinstance(v, float) and np.isnan(v)):
            return None
        if isinstance(v, float) and v.is_integer():
            v = int(v)
        return str(v).strip()
    return col.map(k)


@tool("join_field", "Join attributes", "Analysis",
      "Attach the fields of a table or layer to features that share a key value (an attribute join).",
      [P("target", "vector", "Target features or table"), P("target_field", "field", "Target key field", of="target"),
       P("join_table", "vector", "Join table or layer"), P("join_field", "field", "Join key field", of="join_table"),
       P("fields", "fields", "Fields to attach", of="join_table", required=False, help="blank attaches every field"),
       P("keep_all", "bool", "Keep target features with no match", True),
       P("output", "output", "Output name", "Joined")], also=["Data"])
def join_field(ctx, target, target_field, join_table, join_field, fields, keep_all, output):
    a = ctx.ws.read(target)
    b = ctx.ws.read(join_table)
    if target_field not in a.columns:
        raise ToolError(f"The target has no field '{target_field}'")
    if join_field not in b.columns:
        raise ToolError(f"The join table has no field '{join_field}'")
    geom_b = getattr(b, "_geometry_column_name", None)
    want = [f.strip() for f in (fields.split(",") if isinstance(fields, str) else fields or []) if str(f).strip()]
    cols = want or [c for c in b.columns if c not in (join_field, geom_b) and not str(c).startswith("__")]
    missing = [c for c in cols if c not in b.columns]
    if missing:
        raise ToolError(f"The join table has no field {', '.join(missing)}")
    t = pd.DataFrame({c: b[c].values for c in cols})
    t["__key"] = _key(b[join_field]).values
    dup = int(t["__key"].duplicated().sum())
    t = t.drop_duplicates("__key")
    clash = {c: f"{c}_join" for c in cols if c in a.columns}
    t = t.rename(columns=clash)
    left = a.copy()
    left["__key"] = _key(a[target_field]).values
    out = left.merge(t, on="__key", how="left" if keep_all else "inner").drop(columns="__key")
    if getattr(a, "_geometry_column_name", None) in out.columns:
        import geopandas as gpd
        out = gpd.GeoDataFrame(out, geometry=a.geometry.name, crs=a.crs)
    matched = int(left["__key"].isin(set(t["__key"].dropna())).sum())
    if not len(out):
        raise ToolError(f"No '{target_field}' value matches a '{join_field}' value")
    ctx.ws.write_vector(out, output if output != "Joined" else f"{ctx.ws.resolve(target).name} joined", ctx=ctx)
    s = f"Matched {matched} of {len(a)} features; attached {len(cols)} field{'s' if len(cols) != 1 else ''}"
    if dup:
        s += f" ({dup} repeated keys in the join table: the first was used)"
    return {"summary": s}


@tool("near", "Near", "Analysis", "Find the distance from each feature to the nearest feature in another layer.",
      [P("input", "vector", "Input features"), P("near_features", "vector", "Near features"),
       P("unit", "enum", "Unit", "feet", options=UNITS), P("output", "output", "Output name", "Near")])
def near(ctx, input, near_features, unit, output):
    import geopandas as gpd
    a, b = _pair(ctx, input, near_features)
    b2 = b[[b.geometry.name]].reset_index().rename(columns={"fid": "near_fid"})
    out = gpd.sjoin_nearest(a, b2, how="left", distance_col="near_dist")
    out = out[~out.index.duplicated(keep="first")].drop(columns=["index_right"], errors="ignore")
    out["near_dist"] = out["near_dist"].map(lambda v: round(to_unit(v, a.crs, unit), 2))
    out["near_unit"] = unit
    ctx.ws.write_vector(out, output if output != "Near" else f"{ctx.ws.resolve(input).name} near", ctx=ctx)
    return {"summary": f"Nearest distance ranges {out.near_dist.min():,.0f} to {out.near_dist.max():,.0f} {unit}"}


@tool("dissolve", "Dissolve", "Analysis", "Merge features that share a value into one feature.",
      [P("input", "vector", "Input features"), P("field", "field", "Dissolve field", required=False, of="input"),
       P("output", "output", "Output name", "Dissolve")])
def dissolve(ctx, input, field, output):
    g = _clean(projected(ctx.ws.read(input), ctx.ws))
    if field:
        if field not in g.columns:
            raise ToolError(f"No field {field}")
        out = g.dissolve(by=field, as_index=False, aggfunc="first")[[field, g.geometry.name]]
        out["count"] = g.groupby(field).size().reindex(out[field]).values
    else:
        import geopandas as gpd
        out = gpd.GeoDataFrame({"count": [len(g)]}, geometry=[g.union_all()], crs=g.crs)
    ctx.ws.write_vector(out, output if output != "Dissolve" else f"{ctx.ws.resolve(input).name} dissolved", ctx=ctx)
    return {"summary": f"Dissolved {len(g)} features into {len(out)}"}


RELATIONS = ["intersects", "within", "contains", "within distance", "completely within", "touches", "crosses", "have their center in"]


SELECTION_METHODS = ["new selection", "add to the current selection", "remove from the current selection",
                     "select subset of the current selection", "switch the current selection"]


def _apply_selection(ctx, lin, a, sel, method):
    """Combine the matching features with the layer's current selection, as ArcGIS Pro's selection types do."""
    cur = set(ctx.ws.selection.get(lin.id, set())) if lin.id != "adhoc" else set()
    hit = set(int(i) for i in sel.index)
    if method == "add to the current selection":
        new = cur | hit
    elif method == "remove from the current selection":
        new = cur - hit
    elif method == "select subset of the current selection":
        new = cur & hit
    elif method == "switch the current selection":
        new = set(int(i) for i in a.index) - cur
    else:
        new = hit
    if lin.id != "adhoc":
        ctx.select(lin.id, sorted(new))
    return a.loc[a.index.isin(list(new))]


SEL_STYLE = {"type": "single", "fill": "#ff9f0a", "stroke": "#f56300", "width": 2.5, "fill_opacity": 0.75}


@tool("select_by_location", "Select by location", "Analysis",
      "Select features by their location relative to features in another layer. The features are selected on the map; "
      "turn on Add the selection as a new layer to also copy them into a layer.",
      [P("input", "vector", "Input features"), P("relation", "enum", "Relationship", "intersects", options=RELATIONS),
       P("select_features", "vector", "Selecting features"),
       P("distance", "number", "Search distance", 0), P("unit", "enum", "Unit", "feet", options=UNITS),
       P("method", "enum", "Selection type", "new selection", options=SELECTION_METHODS, required=False),
       P("add_layer", "bool", "Add the selection as a new layer", False, required=False),
       P("output", "output", "New layer name", "Selection", required=False)])
def select_by_location(ctx, input, relation, select_features, distance, unit, output="Selection", method="new selection", add_layer=False):
    a, b = _pair(ctx, input, select_features)
    geom = _clean(b).union_all()
    if relation == "within distance" or (distance and relation == "intersects"):
        geom = geom.buffer(distance_in_crs(distance or 0, unit, a.crs))
        relation = "intersects"
    ag = a.geometry
    if relation == "intersects":
        m = ag.intersects(geom)
    elif relation in ("within", "completely within"):
        m = ag.within(geom)
    elif relation == "contains":
        m = ag.contains(geom)
    elif relation == "touches":
        m = ag.touches(geom)
    elif relation == "crosses":
        m = ag.crosses(geom)
    else:
        m = ag.centroid.within(geom)
    lin = ctx.ws.resolve(input)
    sel = _apply_selection(ctx, lin, a, a[m], method or "new selection")
    if (add_layer or lin.id == "adhoc") and len(sel):
        ctx.ws.write_vector(sel, output if output and output != "Selection" else f"{lin.name} selected", SEL_STYLE, ctx)
    return {"summary": f"{len(sel)} of {len(a)} {lin.name} features selected", "select": {"layer": lin.id, "fids": sel.index.tolist()}}


@tool("select_by_attribute", "Select by attribute", "Analysis",
      "Select features with an SQL expression such as zoning = 'R-1' AND acres > 2. The features are selected on the map; "
      "turn on Add the selection as a new layer to also copy them into a layer.",
      [P("input", "vector", "Input features"), P("where", "expression", "Expression"),
       P("method", "enum", "Selection type", "new selection", options=SELECTION_METHODS, required=False),
       P("add_layer", "bool", "Add the selection as a new layer", False, required=False),
       P("output", "output", "New layer name", "Selection", required=False)])
def select_by_attribute(ctx, input, where, output="Selection", method="new selection", add_layer=False):
    a = ctx.ws.read(input)
    lin = ctx.ws.resolve(input)
    sel = _apply_selection(ctx, lin, a, query(a, where), method or "new selection")
    if (add_layer or lin.id == "adhoc") and len(sel) and lin.geometry:
        ctx.ws.write_vector(sel, output if output and output != "Selection" else f"{lin.name} where {where}"[:60], SEL_STYLE, ctx)
    return {"summary": f"{len(sel)} of {len(a)} {lin.name} features selected", "select": {"layer": lin.id, "fids": sel.index.tolist()}}


@tool("summarize_within", "Summarize within", "Analysis",
      "Count points or lines inside each polygon, and sum a field if you choose one.",
      [P("polygons", "vector", "Polygons", geom=["polygon"]), P("features", "vector", "Features to summarize"),
       P("sum_field", "field", "Sum field", required=False, of="features"),
       P("output", "output", "Output name", "Summarize within")])
def summarize_within(ctx, polygons, features, sum_field, output):
    import geopandas as gpd
    a, b = _pair(ctx, polygons, features)
    bb = b.copy()
    if b.geometry.geom_type.isin(["Polygon", "MultiPolygon"]).any():
        bb.geometry = b.geometry.representative_point()
    zones = a[[a.geometry.name]].copy()
    zones["_zone"] = a.index
    j = gpd.sjoin(bb, zones, how="inner", predicate="within")
    out = a.copy()
    out["count"] = j.groupby("_zone").size().reindex(out.index).fillna(0).astype(int)
    if sum_field:
        out[f"sum_{sum_field}"] = j.groupby("_zone")[sum_field].sum().reindex(out.index).fillna(0)
    ctx.ws.write_vector(out, output if output != "Summarize within" else f"{ctx.ws.resolve(polygons).name} summary",
                        {"type": "graduated", "field": "count", "ramp": "blues", "stroke": "#ffffff", "width": 1, "fill_opacity": 0.75}, ctx)
    return {"summary": f"{int(out['count'].sum())} features summarized in {len(out)} polygons"}


def distance_weights(xy: np.ndarray, band: float | None, k: int = 8):
    from scipy.spatial import cKDTree
    tree = cKDTree(xy)
    if band and band > 0:
        pairs = tree.query_ball_point(xy, r=band)
        rows, cols = [], []
        for i, nb in enumerate(pairs):
            for j in nb:
                if j != i:
                    rows.append(i)
                    cols.append(j)
    else:
        _, idx = tree.query(xy, k=min(k + 1, len(xy)))
        rows = np.repeat(np.arange(len(xy)), idx.shape[1] - 1).tolist()
        cols = idx[:, 1:].ravel().tolist()
    from scipy.sparse import csr_matrix
    return csr_matrix((np.ones(len(rows)), (rows, cols)), shape=(len(xy), len(xy)))


@tool("hot_spot", "Hot spot analysis", "Analysis",
      "Find statistically significant clusters of high and low values (Getis-Ord Gi*).",
      [P("input", "vector", "Input features"), P("field", "field", "Analysis field", of="input"),
       P("distance_band", "number", "Distance band (0 = 8 nearest neighbors)", 0),
       P("unit", "enum", "Unit", "feet", options=UNITS), P("output", "output", "Output name", "Hot spots")])
def hot_spot(ctx, input, field, distance_band, unit, output):
    from scipy.stats import norm
    g = projected(ctx.ws.read(input), ctx.ws)
    if field not in g.columns:
        raise ToolError(f"No field {field}")
    x = pd.to_numeric(g[field], errors="coerce").fillna(0).to_numpy(float)
    n = len(x)
    if n < 8:
        raise ToolError("Hot spot analysis needs at least 8 features")
    c = g.geometry.representative_point()
    xy = np.column_stack([c.x, c.y])
    W = distance_weights(xy, distance_in_crs(distance_band, unit, g.crs) if distance_band else None)
    from scipy import sparse
    W = W + sparse.identity(n)  # Gi* includes each feature itself
    xbar, s = x.mean(), x.std()
    wx = W @ x
    wsum = np.asarray(W.sum(axis=1)).ravel()
    w2 = np.asarray(W.multiply(W).sum(axis=1)).ravel()
    den = s * np.sqrt(np.maximum((n * w2 - wsum ** 2) / (n - 1), 1e-12))
    z = (wx - xbar * wsum) / np.where(den == 0, 1, den)
    p = 2 * (1 - norm.cdf(np.abs(z)))
    out = g.copy()
    out["gi_z"] = np.round(z, 3)
    out["gi_p"] = np.round(p, 4)
    conf = np.select([p < 0.01, p < 0.05, p < 0.1], [99, 95, 90], 0)
    out["gi_bin"] = np.sign(z).astype(int) * conf
    labels = {99: "Hot spot 99%", 95: "Hot spot 95%", 90: "Hot spot 90%", 0: "Not significant",
              -90: "Cold spot 90%", -95: "Cold spot 95%", -99: "Cold spot 99%"}
    out["gi_class"] = out["gi_bin"].map(labels)
    colors = {"Hot spot 99%": "#d7191c", "Hot spot 95%": "#f17c4a", "Hot spot 90%": "#fec980",
              "Not significant": "#f2f2f2", "Cold spot 90%": "#c7e6db", "Cold spot 95%": "#74b8d6", "Cold spot 99%": "#2c7bb6"}
    ctx.ws.write_vector(out, output, {"type": "categorized", "field": "gi_class", "colors": colors, "stroke": "#ffffff",
                                      "width": 1, "fill_opacity": 0.85, "radius": 6}, ctx)
    hot, cold = int((out.gi_bin > 0).sum()), int((out.gi_bin < 0).sum())
    return {"summary": f"{hot} hot spot and {cold} cold spot features at 90% confidence or better"}
