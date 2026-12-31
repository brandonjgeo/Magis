# SPDX-License-Identifier: Apache-2.0
"""More analysis: overlay, geometry conversions, surfaces, tessellations, tables and spatial statistics."""
from __future__ import annotations

import math

import numpy as np
import pandas as pd

from ..registry import P, ToolError, tool
from ..workspace import distance_in_crs, projected, to_unit, area_unit
from . import UNITS

AREA_UNITS = ["acres", "square feet", "square meters", "hectares", "square miles", "square kilometers"]


def _gpd():
    import geopandas as gpd
    return gpd


def _read(ctx, ref):
    return projected(ctx.ws.read(ref), ctx.ws)


def _name(ctx, ref, output, default, suffix):
    return output if output != default else f"{ctx.ws.resolve(ref).name} {suffix}"


def _clean(g):
    g = g[g.geometry.notna() & ~g.geometry.is_empty].copy()
    g.geometry = g.geometry.make_valid()
    return g


def _pts_xy(g):
    pts = g.geometry.representative_point() if not (g.geom_type == "Point").all() else g.geometry
    return np.column_stack([pts.x.to_numpy(), pts.y.to_numpy()])


def _grid(ctx, g, cell, unit, pad=0.0):
    """Cell size in CRS units and a grid covering g's extent."""
    c = distance_in_crs(cell, unit, g.crs)
    if c <= 0:
        raise ToolError("The cell size must be more than zero")
    minx, miny, maxx, maxy = g.total_bounds
    minx -= pad; miny -= pad; maxx += pad; maxy += pad
    nx, ny = int(math.ceil((maxx - minx) / c)), int(math.ceil((maxy - miny) / c))
    if nx * ny > 25_000_000:
        raise ToolError(f"That cell size makes a {nx} × {ny} grid. Use a larger cell size.")
    return c, minx, maxy, max(nx, 1), max(ny, 1)


def _write_surface(ctx, a, crs, minx, maxy, c, name, ramp="viridis"):
    import rasterio
    from rasterio.transform import from_origin
    from .raster import stretch_style
    path = ctx.ws.raster_out(name)
    prof = {"driver": "GTiff", "height": a.shape[0], "width": a.shape[1], "count": 1, "dtype": "float32",
            "crs": crs, "transform": from_origin(minx, maxy, c, c), "nodata": np.nan,
            "compress": "deflate", "tiled": a.shape[0] >= 256 and a.shape[1] >= 256}
    with rasterio.open(path, "w", **prof) as d:
        d.write(a.astype("float32"), 1)
    ctx.ws.add_raster_output(path, name, stretch_style(a, ramp) if np.isfinite(a).any() else None, ctx)
    return path


# ------------------------------------------------------------------ overlay
@tool("symmetrical_difference", "Symmetrical difference", "Analysis",
      "Keep the parts of both layers that don't overlap each other.",
      [P("input", "vector", "Input features", geom=["polygon"]), P("overlay", "vector", "Overlay features", geom=["polygon"]),
       P("output", "output", "Output name", "Symmetrical difference")])
def symmetrical_difference(ctx, input, overlay, output):
    gpd = _gpd()
    a = _clean(_read(ctx, input)); b = _clean(ctx.ws.read(overlay).to_crs(a.crs))
    out = gpd.overlay(a.reset_index(drop=True), b.reset_index(drop=True), how="symmetric_difference", keep_geom_type=True)
    ctx.ws.write_vector(out, _name(ctx, input, output, "Symmetrical difference", "sym diff"), ctx=ctx)
    return {"summary": f"{len(out)} features outside the overlap"}


@tool("identity", "Identity", "Analysis",
      "Split input features where they cross the overlay and add the overlay's attributes to the parts inside it.",
      [P("input", "vector", "Input features"), P("overlay", "vector", "Identity polygons", geom=["polygon"]),
       P("output", "output", "Output name", "Identity")])
def identity(ctx, input, overlay, output):
    gpd = _gpd()
    a = _clean(_read(ctx, input)); b = _clean(ctx.ws.read(overlay).to_crs(a.crs))
    out = gpd.overlay(a.reset_index(drop=True), b.reset_index(drop=True), how="identity", keep_geom_type=True)
    ctx.ws.write_vector(out, _name(ctx, input, output, "Identity", "identity"), ctx=ctx)
    return {"summary": f"Identity: {len(out)} features"}


@tool("multi_ring_buffer", "Multiple ring buffer", "Analysis",
      "Rings around features at several distances, for example 100, 250 and 500.",
      [P("input", "vector", "Input features"), P("distances", "string", "Distances", "100, 250, 500"),
       P("unit", "enum", "Unit", "feet", options=UNITS), P("output", "output", "Output name", "Rings")])
def multi_ring_buffer(ctx, input, distances, unit, output):
    gpd = _gpd()
    try:
        ds = sorted({float(x) for x in str(distances).replace(";", ",").split(",") if x.strip()})
    except ValueError:
        raise ToolError("Distances must be numbers separated by commas")
    if not ds:
        raise ToolError("Enter at least one distance")
    g = _clean(_read(ctx, input))
    base = g.union_all()
    rows, geoms, inner = [], [], None
    for d in ds:
        ring = base.buffer(distance_in_crs(d, unit, g.crs), quad_segs=16)
        geoms.append(ring.difference(inner) if inner is not None else ring.difference(base) if base.geom_type.endswith("Polygon") else ring)
        rows.append({"distance": d, "unit": unit})
        inner = ring
    out = gpd.GeoDataFrame(rows, geometry=geoms, crs=g.crs)
    ctx.ws.write_vector(out, _name(ctx, input, output, "Rings", "rings"),
                        {"type": "graduated", "field": "distance", "breaks": ds, "colors": _ramp(len(ds)), "stroke": "#ffffff", "width": 1, "fill_opacity": 0.45}, ctx)
    return {"summary": f"{len(ds)} rings out to {ds[-1]:g} {unit}"}


def _ramp(n):
    base = ["#fde725", "#7ad151", "#22a884", "#2a788e", "#414487", "#440154"]
    return [base[min(len(base) - 1, round(i * (len(base) - 1) / max(1, n - 1)))] for i in range(n)]


# ------------------------------------------------------------------ geometry conversions
@tool("feature_to_point", "Feature to point", "Data",
      "A point at the center of each feature (inside it, for polygons and lines, if you ask).",
      [P("input", "vector", "Input features"), P("inside", "bool", "Keep points inside the feature", True),
       P("output", "output", "Output name", "Points")], also=["Analysis"])
def feature_to_point(ctx, input, inside, output):
    g = ctx.ws.read(input).copy()
    g.geometry = g.geometry.representative_point() if inside else g.geometry.centroid
    ctx.ws.write_vector(g, _name(ctx, input, output, "Points", "points"), ctx=ctx)
    return {"summary": f"{len(g)} points"}


@tool("feature_vertices_to_points", "Feature vertices to points", "Data",
      "A point at every vertex, or just the start, end or midpoint of each line.",
      [P("input", "vector", "Input features", geom=["line", "polygon"]),
       P("which", "enum", "Which vertices", "all", options=["all", "start", "end", "both ends", "midpoint"]),
       P("output", "output", "Output name", "Vertices")])
def feature_vertices_to_points(ctx, input, which, output):
    import shapely
    gpd = _gpd()
    g = ctx.ws.read(input)
    rows, geoms = [], []
    for fid, r in g.iterrows():
        geom = r.geometry
        if geom is None or geom.is_empty:
            continue
        parts = list(geom.geoms) if hasattr(geom, "geoms") else [geom]
        for part in parts:
            line = part.exterior if part.geom_type == "Polygon" else part
            cs = list(line.coords)
            if which == "all":
                pick = cs[:-1] if part.geom_type == "Polygon" else cs
            elif which == "start":
                pick = [cs[0]]
            elif which == "end":
                pick = [cs[-1]]
            elif which == "both ends":
                pick = [cs[0], cs[-1]]
            else:
                p = line.interpolate(0.5, normalized=True)
                pick = [(p.x, p.y)]
            for c in pick:
                rows.append({"orig_fid": int(fid), **{k: v for k, v in r.items() if k != g.geometry.name}})
                geoms.append(shapely.Point(c[:2]))
    if not geoms:
        raise ToolError("No vertices found")
    out = gpd.GeoDataFrame(rows, geometry=geoms, crs=g.crs)
    ctx.ws.write_vector(out, _name(ctx, input, output, "Vertices", "vertices"), ctx=ctx)
    return {"summary": f"{len(out)} points"}


@tool("points_along_lines", "Points along lines", "Data",
      "Points spaced at a set distance along each line.",
      [P("input", "vector", "Input lines", geom=["line", "polygon"]), P("distance", "number", "Spacing", 100),
       P("unit", "enum", "Unit", "feet", options=UNITS), P("include_ends", "bool", "Include the end points", True),
       P("output", "output", "Output name", "Points along lines")])
def points_along_lines(ctx, input, distance, unit, include_ends, output):
    import shapely
    gpd = _gpd()
    g = _read(ctx, input)
    d = distance_in_crs(distance, unit, g.crs)
    if d <= 0:
        raise ToolError("The spacing must be more than zero")
    rows, geoms = [], []
    for fid, r in g.iterrows():
        line = r.geometry.boundary if r.geometry.geom_type.endswith("Polygon") else r.geometry
        L = line.length
        if L / d > 200000:
            raise ToolError("That spacing makes too many points. Use a larger spacing.")
        ds = list(np.arange(0 if include_ends else d, L, d))
        if include_ends and (not ds or ds[-1] < L):
            ds.append(L)
        for k in ds:
            geoms.append(line.interpolate(k))
            rows.append({"orig_fid": int(fid), "distance": float(to_unit(k, g.crs, unit))})
    out = gpd.GeoDataFrame(rows, geometry=geoms, crs=g.crs)
    ctx.ws.write_vector(out, _name(ctx, input, output, "Points along lines", "points"), ctx=ctx)
    return {"summary": f"{len(out)} points every {distance:g} {unit}"}


@tool("polygon_to_line", "Polygon to line", "Data", "The outlines of polygons as lines.",
      [P("input", "vector", "Input polygons", geom=["polygon"]), P("output", "output", "Output name", "Outlines")])
def polygon_to_line(ctx, input, output):
    g = ctx.ws.read(input).copy()
    g.geometry = g.geometry.boundary
    ctx.ws.write_vector(g, _name(ctx, input, output, "Outlines", "outlines"), {"type": "single", "stroke": "#5856d6", "width": 1.5}, ctx)
    return {"summary": f"{len(g)} outlines"}


@tool("multipart_to_singlepart", "Multipart to singlepart", "Data", "Split multipart features into one feature per part.",
      [P("input", "vector", "Input features"), P("output", "output", "Output name", "Single parts")])
def multipart_to_singlepart(ctx, input, output):
    g = ctx.ws.read(input)
    out = g.explode(index_parts=False).reset_index(names="orig_fid")
    ctx.ws.write_vector(out, _name(ctx, input, output, "Single parts", "single parts"), ctx=ctx)
    return {"summary": f"{len(g)} features became {len(out)} parts"}


@tool("minimum_bounding_geometry", "Minimum bounding geometry", "Analysis",
      "The smallest rectangle, rotated rectangle, convex hull or circle around each feature, each group, or all of them.",
      [P("input", "vector", "Input features"),
       P("shape", "enum", "Shape", "convex hull", options=["convex hull", "envelope", "rotated rectangle", "circle"]),
       P("group", "enum", "Around", "each feature", options=["each feature", "all features", "each group"]),
       P("group_field", "field", "Group by", "", of="input", required=False),
       P("output", "output", "Output name", "Bounding geometry")])
def minimum_bounding_geometry(ctx, input, shape, group, group_field, output):
    import shapely
    gpd = _gpd()
    g = _read(ctx, input)
    fn = {"convex hull": lambda x: x.convex_hull, "envelope": lambda x: x.envelope,
          "rotated rectangle": lambda x: x.minimum_rotated_rectangle,
          "circle": lambda x: shapely.minimum_bounding_circle(x)}[shape]
    if group == "each feature":
        out = g.copy(); out.geometry = [fn(x) for x in g.geometry]
    elif group == "all features":
        out = gpd.GeoDataFrame({"count": [len(g)]}, geometry=[fn(g.union_all())], crs=g.crs)
    else:
        if not group_field:
            raise ToolError("Choose the field to group by")
        parts = [{group_field: k, "count": len(v), "geometry": fn(v.union_all())} for k, v in g.groupby(group_field)]
        out = gpd.GeoDataFrame(parts, geometry="geometry", crs=g.crs)
    out["area"] = out.geometry.area
    ctx.ws.write_vector(out, _name(ctx, input, output, "Bounding geometry", shape),
                        {"type": "single", "fill": "#5e5ce6", "stroke": "#5e5ce6", "width": 1.5, "fill_opacity": 0.12}, ctx)
    return {"summary": f"{len(out)} {shape} shape{'s' if len(out) != 1 else ''}"}


@tool("check_geometry", "Check geometry", "Data",
      "Find invalid, empty or self-intersecting geometry. Lists each problem in a table.",
      [P("input", "vector", "Input features"), P("output", "output", "Output name", "Geometry problems")])
def check_geometry(ctx, input, output):
    import shapely
    g = ctx.ws.read(input)
    rows = []
    for fid, geom in g.geometry.items():
        if geom is None:
            rows.append({"fid": int(fid), "problem": "No geometry"})
        elif geom.is_empty:
            rows.append({"fid": int(fid), "problem": "Empty geometry"})
        elif not geom.is_valid:
            rows.append({"fid": int(fid), "problem": shapely.is_valid_reason(geom)})
    if not rows:
        return {"summary": f"All {len(g)} features have valid geometry"}
    ctx.ws.write_table(pd.DataFrame(rows), _name(ctx, input, output, "Geometry problems", "geometry problems"), ctx)
    return {"summary": f"{len(rows)} of {len(g)} features have geometry problems. Repair geometry fixes most of them."}


@tool("repair_geometry", "Repair geometry", "Data",
      "Fix invalid geometry (self-intersections, bad rings) and drop empty features. Writes a repaired copy.",
      [P("input", "vector", "Input features"), P("drop_empty", "bool", "Remove features with no geometry", True),
       P("output", "output", "Output name", "Repaired")])
def repair_geometry(ctx, input, drop_empty, output):
    g = ctx.ws.read(input).copy()
    bad = int((~g.geometry.is_valid).sum())
    g.geometry = g.geometry.make_valid()
    n0 = len(g)
    if drop_empty:
        g = g[g.geometry.notna() & ~g.geometry.is_empty]
    # keep the original geometry kind: make_valid can return collections
    kind = ctx.ws.resolve(input).geometry
    if kind in ("polygon", "line", "point"):
        import shapely
        want = {"polygon": ("Polygon", "MultiPolygon"), "line": ("LineString", "MultiLineString"), "point": ("Point", "MultiPoint")}[kind]

        def keep(x):
            if x.geom_type in want:
                return x
            if x.geom_type == "GeometryCollection":
                parts = [p for p in x.geoms if p.geom_type in want]
                return shapely.union_all(parts) if parts else None
            return None
        g.geometry = g.geometry.map(keep)
        g = g[g.geometry.notna()]
    ctx.ws.write_vector(g, _name(ctx, input, output, "Repaired", "repaired"), ctx=ctx)
    return {"summary": f"Repaired {bad} invalid features; {n0 - len(g)} empty removed"}


@tool("xy_table_to_point", "XY table to point", "Data",
      "Points from x and y (or longitude and latitude) columns in a table.",
      [P("input", "vector", "Table"), P("x_field", "field", "X or longitude field", of="input"),
       P("y_field", "field", "Y or latitude field", of="input"), P("crs", "crs", "Coordinate system of the values", "EPSG:4326"),
       P("output", "output", "Output name", "Points")])
def xy_table_to_point(ctx, input, x_field, y_field, crs, output):
    gpd = _gpd()
    df = ctx.ws.read(input)
    x = pd.to_numeric(df[x_field], errors="coerce"); y = pd.to_numeric(df[y_field], errors="coerce")
    ok = x.notna() & y.notna()
    d = pd.DataFrame(df.loc[ok]).drop(columns=["geometry"], errors="ignore")
    out = gpd.GeoDataFrame(d, geometry=gpd.points_from_xy(x[ok], y[ok]), crs=crs)
    ctx.ws.write_vector(out, _name(ctx, input, output, "Points", "points"), ctx=ctx)
    return {"summary": f"{len(out)} points; {int((~ok).sum())} rows had no coordinates"}


# ------------------------------------------------------------------ tessellation and proximity
@tool("generate_tessellation", "Generate tessellation", "Analysis",
      "A grid of hexagons, squares or triangles covering a layer's extent, for binning and summaries.",
      [P("extent", "vector", "Cover the extent of"), P("shape", "enum", "Shape", "hexagon", options=["hexagon", "square", "triangle"]),
       P("size", "number", "Cell area", 10), P("unit", "enum", "Area unit", "acres", options=AREA_UNITS),
       P("clip", "bool", "Only cells that touch the features", True), P("output", "output", "Output name", "Tessellation")])
def generate_tessellation(ctx, extent, shape, size, unit, clip, output):
    import shapely
    gpd = _gpd()
    g = _read(ctx, extent)
    area_crs = size / area_unit(1.0, g.crs, unit)  # cell area in CRS units squared
    if area_crs <= 0:
        raise ToolError("The cell area must be more than zero")
    minx, miny, maxx, maxy = g.total_bounds
    cells = []
    if shape == "square":
        s = math.sqrt(area_crs)
        xs, ys = np.arange(minx, maxx + s, s), np.arange(miny, maxy + s, s)
        if len(xs) * len(ys) > 500000:
            raise ToolError("That makes too many cells. Use a larger cell area.")
        cells = [shapely.box(x, y, x + s, y + s) for x in xs[:-1] for y in ys[:-1]]
    elif shape == "hexagon":
        s = math.sqrt(2 * area_crs / (3 * math.sqrt(3)))  # side length
        w, h = 2 * s, math.sqrt(3) * s
        cols, rows = int((maxx - minx) / (1.5 * s)) + 2, int((maxy - miny) / h) + 2
        if cols * rows > 500000:
            raise ToolError("That makes too many cells. Use a larger cell area.")
        ang = [math.radians(60 * k) for k in range(6)]
        for c in range(cols):
            for r in range(rows):
                cx = minx + c * 1.5 * s
                cy = miny + r * h + (h / 2 if c % 2 else 0)
                cells.append(shapely.Polygon([(cx + s * math.cos(a), cy + s * math.sin(a)) for a in ang]))
    else:
        s = math.sqrt(4 * area_crs / math.sqrt(3))
        h = s * math.sqrt(3) / 2
        cols, rows = int((maxx - minx) / (s / 2)) + 2, int((maxy - miny) / h) + 2
        if cols * rows > 500000:
            raise ToolError("That makes too many cells. Use a larger cell area.")
        for r in range(rows):
            for c in range(cols):
                x0, y0 = minx + c * s / 2 - s / 2, miny + r * h
                up = (c + r) % 2 == 0
                cells.append(shapely.Polygon([(x0, y0), (x0 + s, y0), (x0 + s / 2, y0 + h)] if up else [(x0, y0 + h), (x0 + s, y0 + h), (x0 + s / 2, y0)]))
    out = gpd.GeoDataFrame({"cell_id": np.arange(1, len(cells) + 1)}, geometry=cells, crs=g.crs)
    if clip:
        hit = gpd.sjoin(out, g[[g.geometry.name]], predicate="intersects", how="inner").index.unique()
        out = out.loc[hit].reset_index(drop=True)
        out["cell_id"] = np.arange(1, len(out) + 1)
    ctx.ws.write_vector(out, output if output != "Tessellation" else f"{shape.capitalize()} grid {size:g} {unit}",
                        {"type": "single", "fill": "#64d2ff", "stroke": "#0a84ff", "width": 0.6, "fill_opacity": 0.08}, ctx)
    return {"summary": f"{len(out)} {shape} cells of {size:g} {unit}"}


@tool("thiessen_polygons", "Thiessen polygons", "Analysis",
      "Voronoi polygons: the area closer to each point than to any other.",
      [P("input", "vector", "Input points", geom=["point"]), P("output", "output", "Output name", "Thiessen polygons")])
def thiessen_polygons(ctx, input, output):
    import shapely
    gpd = _gpd()
    g = _read(ctx, input)
    if len(g) < 2:
        raise ToolError("Thiessen polygons need at least two points")
    pts = shapely.MultiPoint(list(g.geometry))
    minx, miny, maxx, maxy = g.total_bounds
    pad = max(maxx - minx, maxy - miny) * 0.1
    env = shapely.box(minx - pad, miny - pad, maxx + pad, maxy + pad)
    vor = shapely.voronoi_polygons(pts, extend_to=env)
    cells = [c.intersection(env) for c in vor.geoms]
    cg = gpd.GeoDataFrame(geometry=cells, crs=g.crs)
    j = gpd.sjoin(cg, g, predicate="contains", how="left")
    j = j[~j.index.duplicated()].drop(columns=["index_right"], errors="ignore")
    ctx.ws.write_vector(j, _name(ctx, input, output, "Thiessen polygons", "Thiessen"), ctx=ctx)
    return {"summary": f"{len(j)} Thiessen polygons"}


# ------------------------------------------------------------------ surfaces
@tool("kernel_density", "Kernel density", "Analysis",
      "A smooth density surface from points (or line vertices), optionally weighted by a field.",
      [P("input", "vector", "Input features", geom=["point", "line"]), P("weight", "field", "Weight field", "", of="input", required=False),
       P("radius", "number", "Search radius", 1000), P("cell_size", "number", "Cell size", 50),
       P("unit", "enum", "Unit", "feet", options=UNITS), P("output", "output", "Output name", "Kernel density")],
      also=["Raster", "Statistics"])
def kernel_density(ctx, input, weight, radius, cell_size, unit, output):
    g = _read(ctx, input)
    xy = _pts_xy(g)
    w = pd.to_numeric(g[weight], errors="coerce").fillna(0).to_numpy() if weight else np.ones(len(xy))
    r = distance_in_crs(radius, unit, g.crs)
    c, minx, maxy, nx, ny = _grid(ctx, g, cell_size, unit, pad=r)
    gx = minx + (np.arange(nx) + 0.5) * c
    gy = maxy - (np.arange(ny) + 0.5) * c
    out = np.zeros((ny, nx), dtype="float64")
    from scipy.spatial import cKDTree
    tree = cKDTree(xy)
    ctx.progress(30, "Computing density")
    XX, YY = np.meshgrid(gx, gy)
    cells = np.column_stack([XX.ravel(), YY.ravel()])
    nbrs = tree.query_ball_point(cells, r)
    flat = out.ravel()
    for i, idx in enumerate(nbrs):
        if not idx:
            continue
        d2 = ((xy[idx] - cells[i]) ** 2).sum(axis=1) / (r * r)
        k = (3 / math.pi) * w[idx] * (1 - d2) ** 2  # quartic kernel (Silverman), the usual choice for kernel density
        flat[i] = k.sum() / (r * r)
    out = flat.reshape(ny, nx)
    # density per square unit of the chosen unit
    per = 1.0 / (to_unit(1.0, g.crs, unit) ** 2)
    out = out * per
    out[out <= 0] = np.nan
    _write_surface(ctx, out, g.crs, minx, maxy, c, _name(ctx, input, output, "Kernel density", "density"), "magma")
    return {"summary": f"Density surface with a {radius:g} {unit} radius, {nx} × {ny} cells"}


@tool("idw", "IDW interpolation", "Analysis",
      "Interpolate a surface from points with inverse distance weighting.",
      [P("input", "vector", "Input points", geom=["point"]), P("field", "field", "Value field", of="input"),
       P("power", "number", "Power", 2), P("neighbors", "integer", "Nearest points to use", 12),
       P("cell_size", "number", "Cell size", 50), P("unit", "enum", "Unit", "feet", options=UNITS),
       P("output", "output", "Output name", "IDW")], also=["Raster"])
def idw(ctx, input, field, power, neighbors, cell_size, unit, output):
    from scipy.spatial import cKDTree
    g = _read(ctx, input)
    v = pd.to_numeric(g[field], errors="coerce")
    g, v = g[v.notna()], v[v.notna()].to_numpy(dtype=float)
    if len(v) < 3:
        raise ToolError("IDW needs at least three points with values")
    xy = _pts_xy(g)
    c, minx, maxy, nx, ny = _grid(ctx, g, cell_size, unit)
    XX, YY = np.meshgrid(minx + (np.arange(nx) + 0.5) * c, maxy - (np.arange(ny) + 0.5) * c)
    k = int(min(max(1, neighbors), len(v)))
    d, i = cKDTree(xy).query(np.column_stack([XX.ravel(), YY.ravel()]), k=k)
    d = d.reshape(-1, k) if k > 1 else d.reshape(-1, 1)
    i = i.reshape(-1, k) if k > 1 else i.reshape(-1, 1)
    with np.errstate(divide="ignore"):
        wts = 1.0 / np.power(d, power)
    exact = d[:, 0] == 0
    est = (wts * v[i]).sum(axis=1) / wts.sum(axis=1)
    est[exact] = v[i[exact, 0]]
    _write_surface(ctx, est.reshape(ny, nx), g.crs, minx, maxy, c, _name(ctx, input, output, "IDW", f"{field} IDW"))
    return {"summary": f"IDW surface of {field} from {len(v)} points, range {np.nanmin(est):.4g} to {np.nanmax(est):.4g}"}


@tool("kriging", "Kriging", "Analysis",
      "Interpolate a surface from points with Gaussian-process (ordinary) kriging, with a prediction error surface.",
      [P("input", "vector", "Input points", geom=["point"]), P("field", "field", "Value field", of="input"),
       P("cell_size", "number", "Cell size", 100), P("unit", "enum", "Unit", "feet", options=UNITS),
       P("error_surface", "bool", "Also make the standard error surface", True), P("output", "output", "Output name", "Kriging")],
      also=["Raster", "Statistics"])
def kriging(ctx, input, field, cell_size, unit, error_surface, output):
    from sklearn.gaussian_process import GaussianProcessRegressor
    from sklearn.gaussian_process.kernels import ConstantKernel, Matern, WhiteKernel
    g = _read(ctx, input)
    v = pd.to_numeric(g[field], errors="coerce")
    g, v = g[v.notna()], v[v.notna()].to_numpy(dtype=float)
    if len(v) < 5:
        raise ToolError("Kriging needs at least five points with values")
    if len(v) > 3000:
        idx = np.random.default_rng(0).choice(len(v), 3000, replace=False)
        g, v = g.iloc[idx], v[idx]
    xy = _pts_xy(g)
    span = float(max(np.ptp(xy[:, 0]), np.ptp(xy[:, 1]))) or 1.0
    mu, sd = v.mean(), v.std() or 1.0
    kern = ConstantKernel(1.0) * Matern(length_scale=span / 4, length_scale_bounds=(span / 1000, span * 10), nu=1.5) + WhiteKernel(0.05)
    ctx.progress(20, "Fitting the variogram")
    gp = GaussianProcessRegressor(kernel=kern, normalize_y=False, n_restarts_optimizer=2, random_state=0).fit(xy / span, (v - mu) / sd)
    c, minx, maxy, nx, ny = _grid(ctx, g, cell_size, unit)
    if nx * ny > 4_000_000:
        raise ToolError("That cell size makes too many cells for kriging. Use a larger cell size.")
    XX, YY = np.meshgrid(minx + (np.arange(nx) + 0.5) * c, maxy - (np.arange(ny) + 0.5) * c)
    ctx.progress(55, "Predicting")
    pred, std = gp.predict(np.column_stack([XX.ravel(), YY.ravel()]) / span, return_std=True)
    pred = pred * sd + mu
    name = _name(ctx, input, output, "Kriging", f"{field} kriging")
    _write_surface(ctx, pred.reshape(ny, nx), g.crs, minx, maxy, c, name)
    if error_surface:
        _write_surface(ctx, (std * sd).reshape(ny, nx), g.crs, minx, maxy, c, name + " error", "magma")
    return {"summary": f"Kriged {field} from {len(v)} points (model {gp.kernel_})"}


# ------------------------------------------------------------------ tables
@tool("pivot_table", "Pivot table", "Statistics",
      "Summarize a field into a table with one row per value of one field and a column per value of another.",
      [P("input", "vector", "Input table"), P("rows", "field", "Row field", of="input"), P("columns", "field", "Column field", of="input"),
       P("value", "field", "Value field", "", of="input", required=False),
       P("statistic", "enum", "Statistic", "count", options=["count", "sum", "mean", "min", "max"]),
       P("output", "output", "Output name", "Pivot")])
def pivot_table(ctx, input, rows, columns, value, statistic, output):
    df = pd.DataFrame(ctx.ws.read(input).drop(columns="geometry", errors="ignore"))
    if statistic != "count" and not value:
        raise ToolError("Choose a value field for that statistic")
    pv = pd.pivot_table(df, index=rows, columns=columns, values=value if value else rows if statistic != "count" else None,
                        aggfunc="size" if statistic == "count" else statistic, fill_value=0)
    pv.columns = [str(c) for c in pv.columns]
    pv = pv.reset_index()
    ctx.ws.write_table(pv, _name(ctx, input, output, "Pivot", f"pivot {rows} by {columns}"), ctx)
    return {"summary": f"Pivot table: {len(pv)} rows × {len(pv.columns) - 1} columns", "table": {"columns": list(pv.columns), "rows": pv.head(50).values.tolist()}}


@tool("tabulate_intersection", "Tabulate intersection", "Statistics",
      "For each zone, how much of each class of another layer falls inside it: area or length, and percent.",
      [P("zones", "vector", "Zones", geom=["polygon"]), P("zone_field", "field", "Zone field", of="zones"),
       P("classes", "vector", "Class features"), P("class_field", "field", "Class field", "", of="classes", required=False),
       P("unit", "enum", "Area unit", "acres", options=AREA_UNITS), P("output", "output", "Output name", "Tabulate intersection")])
def tabulate_intersection(ctx, zones, zone_field, classes, class_field, unit, output):
    gpd = _gpd()
    z = _clean(_read(ctx, zones))[[zone_field, "geometry"]]
    c = _clean(ctx.ws.read(classes).to_crs(z.crs))
    c = c[[class_field, "geometry"]] if class_field else c[["geometry"]]
    inter = gpd.overlay(z.reset_index(drop=True), c.reset_index(drop=True), how="intersection", keep_geom_type=False)
    kind = ctx.ws.resolve(classes).geometry
    if kind == "polygon":
        inter["amount"] = [area_unit(a, z.crs, unit) for a in inter.geometry.area]
        label = unit
    elif kind == "line":
        inter["amount"] = [to_unit(l, z.crs, "feet" if "feet" in unit or unit == "acres" else "meters") for l in inter.geometry.length]
        label = "feet" if "feet" in unit or unit == "acres" else "meters"
    else:
        inter["amount"] = 1
        label = "count"
    keys = [zone_field] + ([class_field] if class_field else [])
    t = inter.groupby(keys)["amount"].sum().reset_index()
    if kind == "polygon":
        za = {k: area_unit(a, z.crs, unit) for k, a in z.dissolve(zone_field).geometry.area.items()}
        t["percent"] = [100 * a / za[k] if za.get(k) else None for k, a in zip(t[zone_field], t["amount"])]
    t = t.rename(columns={"amount": label})
    ctx.ws.write_table(t, _name(ctx, zones, output, "Tabulate intersection", "tabulate"), ctx)
    return {"summary": f"{len(t)} zone and class combinations", "table": {"columns": list(t.columns), "rows": t.head(50).values.tolist()}}


# ------------------------------------------------------------------ spatial statistics
@tool("mean_center", "Mean center", "Statistics",
      "The average location of features, optionally weighted and by group.",
      [P("input", "vector", "Input features"), P("weight", "field", "Weight field", "", of="input", required=False),
       P("group_field", "field", "Group by", "", of="input", required=False), P("output", "output", "Output name", "Mean center")])
def mean_center(ctx, input, weight, group_field, output):
    import shapely
    gpd = _gpd()
    g = _read(ctx, input)
    groups = g.groupby(group_field) if group_field else [("all", g)]
    rows = []
    for k, v in groups:
        xy = _pts_xy(v)
        w = pd.to_numeric(v[weight], errors="coerce").fillna(0).to_numpy() if weight else np.ones(len(xy))
        if w.sum() == 0:
            continue
        cx, cy = (xy * w[:, None]).sum(0) / w.sum()
        rows.append({**({group_field: k} if group_field else {}), "count": len(v), "geometry": shapely.Point(cx, cy)})
    out = gpd.GeoDataFrame(rows, geometry="geometry", crs=g.crs)
    ctx.ws.write_vector(out, _name(ctx, input, output, "Mean center", "mean center"),
                        {"type": "single", "fill": "#ff375f", "stroke": "#ffffff", "width": 2, "radius": 8}, ctx)
    return {"summary": f"{len(out)} mean center{'s' if len(out) != 1 else ''}"}


@tool("standard_ellipse", "Directional distribution", "Statistics",
      "The standard deviational ellipse: the spread and direction of features.",
      [P("input", "vector", "Input features"), P("deviations", "enum", "Size", "1", options=["1", "2", "3"]),
       P("group_field", "field", "Group by", "", of="input", required=False), P("output", "output", "Output name", "Directional distribution")])
def standard_ellipse(ctx, input, deviations, group_field, output):
    import shapely
    from shapely import affinity
    gpd = _gpd()
    g = _read(ctx, input)
    k = float(deviations)
    rows = []
    for key, v in (g.groupby(group_field) if group_field else [("all", g)]):
        xy = _pts_xy(v)
        if len(xy) < 3:
            continue
        c = xy.mean(0)
        cov = np.cov((xy - c).T)
        vals, vecs = np.linalg.eigh(cov)
        order = vals.argsort()[::-1]
        vals, vecs = vals[order], vecs[:, order]
        a, b = k * math.sqrt(2 * vals[0]), k * math.sqrt(2 * vals[1])
        ang = math.degrees(math.atan2(vecs[1, 0], vecs[0, 0]))
        ell = affinity.rotate(affinity.scale(shapely.Point(c).buffer(1, 64), a, b), ang, origin=tuple(c))
        rows.append({**({group_field: key} if group_field else {}), "count": len(v), "rotation": (90 - ang) % 180,
                     "major": to_unit(a, g.crs, "feet"), "minor": to_unit(b, g.crs, "feet"), "geometry": ell})
    if not rows:
        raise ToolError("Directional distribution needs at least three features per group")
    out = gpd.GeoDataFrame(rows, geometry="geometry", crs=g.crs)
    ctx.ws.write_vector(out, _name(ctx, input, output, "Directional distribution", "ellipse"),
                        {"type": "single", "fill": "#bf5af2", "stroke": "#bf5af2", "width": 2, "fill_opacity": 0.1}, ctx)
    return {"summary": f"{len(out)} ellipse{'s' if len(out) != 1 else ''} at {deviations} standard deviation"}


@tool("average_nearest_neighbor", "Average nearest neighbor", "Statistics",
      "Are features clustered, dispersed or random? Compares the mean distance to the nearest neighbor with a random pattern.",
      [P("input", "vector", "Input features")])
def average_nearest_neighbor(ctx, input):
    from scipy.spatial import cKDTree
    from scipy.stats import norm
    g = _read(ctx, input)
    xy = _pts_xy(g)
    n = len(xy)
    if n < 3:
        raise ToolError("Average nearest neighbor needs at least three features")
    d, _ = cKDTree(xy).query(xy, k=2)
    do = d[:, 1].mean()
    A = g.union_all().convex_hull.area or (np.ptp(xy[:, 0]) * np.ptp(xy[:, 1]))
    de = 0.5 / math.sqrt(n / A)
    se = 0.26136 / math.sqrt(n * n / A)
    z = (do - de) / se
    p = 2 * (1 - norm.cdf(abs(z)))
    ratio = do / de
    verdict = "clustered" if ratio < 1 and p < 0.05 else "dispersed" if ratio > 1 and p < 0.05 else "random"
    return {"summary": f"Nearest neighbor ratio {ratio:.3f} (z = {z:.2f}, p = {p:.4f}): the pattern looks {verdict}.",
            "table": {"columns": ["Measure", "Value"], "rows": [["Observed mean distance (ft)", round(to_unit(do, g.crs, "feet"), 2)],
                                                                 ["Expected mean distance (ft)", round(to_unit(de, g.crs, "feet"), 2)],
                                                                 ["Nearest neighbor ratio", round(ratio, 4)], ["z-score", round(z, 3)], ["p-value", round(p, 5)]]}}


@tool("trend_test", "Trend test (Mann-Kendall)", "Statistics",
      "Is a value rising or falling over time? Mann-Kendall test with Sen's slope, overall or per group.",
      [P("input", "vector", "Input table"), P("time_field", "field", "Time or date field", of="input"),
       P("value_field", "field", "Value field", of="input"), P("group_field", "field", "Group by", "", of="input", required=False),
       P("output", "output", "Output name", "Trend")])
def trend_test(ctx, input, time_field, value_field, group_field, output):
    from scipy.stats import norm
    df = pd.DataFrame(ctx.ws.read(input).drop(columns="geometry", errors="ignore"))
    t = pd.to_datetime(df[time_field], errors="coerce")
    tnum = t.map(lambda x: x.toordinal() / 365.25 if pd.notna(x) else np.nan) if t.notna().mean() > 0.5 else pd.to_numeric(df[time_field], errors="coerce")
    df = df.assign(_t=tnum, _v=pd.to_numeric(df[value_field], errors="coerce")).dropna(subset=["_t", "_v"])
    rows = []
    for key, v in (df.groupby(group_field) if group_field else [("all", df)]):
        v = v.sort_values("_t")
        x, y = v["_t"].to_numpy(), v["_v"].to_numpy()
        n = len(y)
        if n < 4:
            continue
        s = sum(np.sign(y[j] - y[i]) for i in range(n - 1) for j in range(i + 1, n))
        var = n * (n - 1) * (2 * n + 5) / 18
        z = (s - np.sign(s)) / math.sqrt(var) if s != 0 else 0.0
        p = 2 * (1 - norm.cdf(abs(z)))
        slopes = [(y[j] - y[i]) / (x[j] - x[i]) for i in range(n - 1) for j in range(i + 1, n) if x[j] != x[i]]
        sen = float(np.median(slopes)) if slopes else float("nan")
        rows.append({**({group_field: key} if group_field else {}), "n": n, "S": int(s), "z": round(z, 3), "p_value": round(p, 5),
                     "sens_slope_per_year": sen, "trend": "rising" if z > 0 and p < 0.05 else "falling" if z < 0 and p < 0.05 else "no trend"})
    if not rows:
        raise ToolError("The trend test needs at least four dated values per group")
    out = pd.DataFrame(rows)
    ctx.ws.write_table(out, _name(ctx, input, output, "Trend", f"{value_field} trend"), ctx)
    up = (out["trend"] == "rising").sum(); dn = (out["trend"] == "falling").sum()
    return {"summary": f"{up} rising, {dn} falling, {len(out) - up - dn} with no significant trend",
            "table": {"columns": list(out.columns), "rows": out.head(50).values.tolist()}}
