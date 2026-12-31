"""3D and lidar tools."""
from __future__ import annotations

import math
from pathlib import Path

import numpy as np

from ..registry import P, ToolError, tool
from .raster import stretch_style, write


def _las(ctx, path):
    import laspy
    p = ctx.ws.abspath(path)
    if not Path(p).exists():
        raise ToolError(f"Cannot find {path}")
    return laspy.read(p), p


def _crs_of(las, ctx):
    try:
        c = las.header.parse_crs()
        if c is not None:
            return c.to_wkt()
    except Exception:  # noqa: BLE001
        pass
    return ctx.ws.crs


@tool("classify_ground", "Classify ground", "3D and lidar",
      "Mark ground returns in a point cloud with a progressive grid-minimum filter (class 2).",
      [P("input", "path", "Lidar file (.las or .laz)", "rasters/lidar_tile.las"), P("cell_size", "number", "Cell size", 10),
       P("max_height", "number", "Height above local ground still counted as ground", 1.5),
       P("output", "string", "Output file", "results/lidar_ground.las")], background=True)
def classify_ground(ctx, input, cell_size, max_height, output):
    import laspy
    las, p = _las(ctx, input)
    x, y, z = np.asarray(las.x), np.asarray(las.y), np.asarray(las.z)
    ctx.progress(10, "Gridding")
    cls = np.ones(len(x), dtype="uint8")
    for cs in (cell_size * 4, cell_size * 2, cell_size):
        ix = ((x - x.min()) // cs).astype(int)
        iy = ((y - y.min()) // cs).astype(int)
        key = ix * 100000 + iy
        order = np.lexsort((z, key))
        k_sorted = key[order]
        first = np.r_[True, k_sorted[1:] != k_sorted[:-1]]
        mins = dict(zip(k_sorted[first], z[order][first]))
        ground_z = np.array([mins[k] for k in key])
        cls = np.where(z - ground_z <= max_height, 2, 1).astype("uint8")
    las.classification = cls
    op = ctx.ws.abspath(output)
    Path(op).parent.mkdir(parents=True, exist_ok=True)
    las.write(op)
    ctx.created.append(("file", op, None))
    return {"summary": f"{int((cls == 2).sum()):,} of {len(cls):,} points classified as ground; wrote {Path(op).name}"}


@tool("las_to_dem", "LAS to DEM", "3D and lidar", "Grid lidar points into an elevation raster (ground returns if classified).",
      [P("input", "path", "Lidar file (.las or .laz)", "rasters/lidar_tile.las"), P("cell_size", "number", "Cell size", 3.28),
       P("method", "enum", "Cell value", "mean", options=["mean", "min", "max"]),
       P("ground_only", "bool", "Ground returns only (class 2)", True), P("output", "output", "Output name", "Lidar DEM")])
def las_to_dem(ctx, input, cell_size, method, ground_only, output):
    from rasterio.transform import from_origin
    from scipy import ndimage as nd
    las, _ = _las(ctx, input)
    x, y, z = np.asarray(las.x), np.asarray(las.y), np.asarray(las.z)
    if ground_only and (np.asarray(las.classification) == 2).any():
        m = np.asarray(las.classification) == 2
        x, y, z = x[m], y[m], z[m]
    x0, y1 = x.min(), y.max()
    w = int(math.ceil((x.max() - x0) / cell_size)) + 1
    h = int(math.ceil((y1 - y.min()) / cell_size)) + 1
    ci = ((x - x0) / cell_size).astype(int)
    ri = ((y1 - y) / cell_size).astype(int)
    idx = ri * w + ci
    if method == "mean":
        s = np.bincount(idx, weights=z, minlength=w * h)
        c = np.bincount(idx, minlength=w * h)
        with np.errstate(all="ignore"):
            g = s / c
        g[c == 0] = np.nan
    else:
        g = np.full(w * h, np.inf if method == "min" else -np.inf)
        (np.fmin if method == "min" else np.fmax).at(g, idx, z)
        g[~np.isfinite(g)] = np.nan
    g = g.reshape(h, w)
    # fill small holes from neighbors
    holes = ~np.isfinite(g)
    if holes.any():
        ind = nd.distance_transform_edt(holes, return_distances=False, return_indices=True)
        g = g[tuple(ind)]
    from pyproj import CRS
    prof = {"crs": CRS.from_user_input(_crs_of(las, ctx)).to_wkt(), "transform": from_origin(x0, y1, cell_size, cell_size)}
    write(ctx, g, prof, output, stretch_style(g, "terrain", hillshade=True))
    return {"summary": f"{w} × {h} DEM from {len(z):,} points"}


@tool("extrude_features", "Extrude features", "3D and lidar", "Show polygons as 3D blocks using a height field in the 3D view.",
      [P("input", "vector", "Polygons", geom=["polygon"]), P("height_field", "field", "Height field", of="input"),
       P("scale", "number", "Height multiplier", 1)])
def extrude_features(ctx, input, height_field, scale):
    l = ctx.ws.resolve(input)
    if l.id == "adhoc":
        raise ToolError("Add the layer to the map first")
    old = dict(l.style)
    l.style = {**l.style, "extrude": {"field": height_field, "scale": scale, "on": True}}

    def undo():
        l.style = old
    ctx.extra_undo.append(undo)
    return {"summary": f"{l.name} extrudes by {height_field} × {scale:g} in 3D"}


@tool("line_of_sight", "Line of sight", "3D and lidar", "Which parts of a sight line are visible from the observer over a surface.",
      [P("surface", "raster", "Elevation raster"), P("observer", "point", "Observer"), P("target", "point", "Target"),
       P("observer_height", "number", "Observer height", 6), P("target_height", "number", "Target height", 0),
       P("output", "output", "Output name", "Line of sight")])
def line_of_sight(ctx, surface, observer, target, observer_height, target_height, output):
    import geopandas as gpd
    import rasterio
    from pyproj import Transformer
    from shapely.geometry import LineString
    path = ctx.ws.raster_path(surface)
    with rasterio.open(path) as s:
        tr = Transformer.from_crs("EPSG:4326", s.crs, always_xy=True)
        (ax, ay), (bx, by) = tr.transform(*observer), tr.transform(*target)
        n = max(2, int(math.hypot(bx - ax, by - ay) / abs(s.transform.a)))
        xs, ys = np.linspace(ax, bx, n), np.linspace(ay, by, n)
        z = np.array([v[0] for v in s.sample(zip(xs, ys))], dtype=float)
        crs = s.crs
    z0 = z[0] + observer_height
    d = np.hypot(xs - ax, ys - ay)
    vis = np.ones(n, dtype=bool)
    maxang = -np.inf
    for i in range(1, n):
        zz = z[i] + (target_height if i == n - 1 else 0)
        ang = (zz - z0) / d[i]
        vis[i] = ang >= maxang
        maxang = max(maxang, (z[i] - z0) / d[i])
    segs, flags = [], []
    start = 0
    for i in range(1, n):
        if vis[i] != vis[start] or i == n - 1:
            segs.append(LineString(list(zip(xs[start:i + 1], ys[start:i + 1]))))
            flags.append("Visible" if vis[start] else "Hidden")
            start = i
    gdf = gpd.GeoDataFrame({"visibility": flags}, geometry=segs, crs=crs)
    ctx.ws.write_vector(gdf, output, {"type": "categorized", "field": "visibility", "colors": {"Visible": "#30d158", "Hidden": "#ff375f"}, "width": 4}, ctx)
    return {"summary": "The target is " + ("visible" if vis[-1] else "hidden") + f"; {vis.mean() * 100:.0f}% of the line is in view"}
