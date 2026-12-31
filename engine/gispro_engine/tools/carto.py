"""Cartography tools."""
from __future__ import annotations

import numpy as np

from ..registry import P, ToolError, tool
from ..workspace import distance_in_crs, projected
from . import UNITS


@tool("generalize", "Generalize", "Cartography", "Simplify lines and polygons for smaller scales (Douglas-Peucker).",
      [P("input", "vector", "Input features"), P("tolerance", "number", "Tolerance", 10), P("unit", "enum", "Unit", "feet", options=UNITS),
       P("output", "output", "Output name", "Generalized")])
def generalize(ctx, input, tolerance, unit, output):
    g = projected(ctx.ws.read(input), ctx.ws)
    out = g.copy()
    out.geometry = g.geometry.simplify(distance_in_crs(tolerance, unit, g.crs), preserve_topology=True)
    before = int(g.geometry.count_coordinates().sum())
    after = int(out.geometry.count_coordinates().sum())
    l = ctx.ws.resolve(input)
    ctx.ws.write_vector(out, output if output != "Generalized" else f"{l.name} generalized", dict(l.style) if l.id != "adhoc" else None, ctx)
    return {"summary": f"Vertices reduced from {before:,} to {after:,}"}


def chaikin(coords, n=3, closed=False):
    pts = np.asarray(coords, dtype=float)
    for _ in range(n):
        if closed:
            p = np.vstack([pts, pts[:1]])
        else:
            p = pts
        q = 0.75 * p[:-1] + 0.25 * p[1:]
        r = 0.25 * p[:-1] + 0.75 * p[1:]
        mid = np.empty((len(q) * 2, p.shape[1]))
        mid[0::2], mid[1::2] = q, r
        pts = mid if closed else np.vstack([pts[:1], mid, pts[-1:]])
    if closed:
        pts = np.vstack([pts, pts[:1]])
    return pts


@tool("smooth_line", "Smooth line", "Cartography", "Smooth sharp angles in lines and polygon outlines (Chaikin).",
      [P("input", "vector", "Input lines or polygons"), P("iterations", "integer", "Smoothing passes", 3), P("output", "output", "Output name", "Smoothed")])
def smooth_line(ctx, input, iterations, output):
    from shapely.geometry import LineString, MultiLineString, MultiPolygon, Polygon
    g = ctx.ws.read(input)

    def sm(geom):
        if geom is None:
            return None
        t = geom.geom_type
        if t == "LineString":
            return LineString(chaikin(geom.coords, iterations))
        if t == "MultiLineString":
            return MultiLineString([sm(x) for x in geom.geoms])
        if t == "Polygon":
            return Polygon(chaikin(geom.exterior.coords[:-1], iterations, True), [chaikin(i.coords[:-1], iterations, True) for i in geom.interiors])
        if t == "MultiPolygon":
            return MultiPolygon([sm(x) for x in geom.geoms])
        return geom
    out = g.copy()
    out.geometry = g.geometry.map(sm)
    l = ctx.ws.resolve(input)
    ctx.ws.write_vector(out, output if output != "Smoothed" else f"{l.name} smoothed", dict(l.style) if l.id != "adhoc" else None, ctx)
    return {"summary": f"Smoothed {len(out)} features with {iterations} passes"}


@tool("label_placement", "Label placement", "Cartography",
      "Turn on labels for a layer from a field, with optional font size and halo.",
      [P("input", "vector", "Layer"), P("field", "field", "Label field", of="input"), P("size", "number", "Text size", 12),
       P("halo", "bool", "White halo", True)])
def label_placement(ctx, input, field, size, halo):
    l = ctx.ws.resolve(input)
    if l.id == "adhoc":
        raise ToolError("Add the layer to the map first")
    old = dict(l.style)
    l.style = {**l.style, "label": {"field": field, "on": True, "size": size, "halo": halo}}

    def undo():
        l.style = old
    ctx.extra_undo.append(undo)
    return {"summary": f"Labels on {l.name} from {field}"}


@tool("create_map_series", "Create map series", "Cartography",
      "Make the layout a map series with one page per value of a field (or per feature).",
      [P("index_layer", "vector", "Index layer"), P("page_field", "field", "Page name field", of="index_layer"),
       P("group", "bool", "One page per value (not per feature)", True)])
def create_map_series(ctx, index_layer, page_field, group):
    l = ctx.ws.resolve(index_layer)
    g = ctx.ws.read(l).to_crs(4326)
    pages = []
    if group:
        for v, sub in g.groupby(g[page_field].astype(str)):
            b = sub.total_bounds
            pages.append({"name": v, "bounds": [float(x) for x in b], "count": len(sub)})
    else:
        for fid, row in g.iterrows():
            b = row.geometry.bounds
            pages.append({"name": str(row[page_field]), "bounds": [float(x) for x in b], "fid": int(fid)})
    old = dict(ctx.ws.layout)
    ctx.ws.layout = {**ctx.ws.layout, "series": {"layer": l.id, "field": page_field, "pages": pages, "page": 0, "enabled": True}}

    def undo():
        ctx.ws.layout = old
    ctx.extra_undo.append(undo)
    return {"summary": f"Map series with {len(pages)} pages by {page_field}", "data": {"pages": pages}}


def _letters(i: int) -> str:
    s = ""
    i += 1
    while i:
        i, r = divmod(i - 1, 26)
        s = chr(65 + r) + s
    return s


@tool("map_series_index", "Create map series index", "Cartography",
      "Map sheets for a map series: a strip of pages that follows a line (a road, pipeline or creek), or a grid of pages over "
      "lines or polygons, sized for a map frame at a scale. Page 0 is an overview or cover page showing every sheet. "
      "Each sheet keeps its scale and rotation, its neighbours for 'continued on' notes, and the layout's map series can use it directly.",
      [P("input", "vector", "Features to cover", geom=["line", "polygon"]),
       P("kind", "enum", "Index type", "auto", options=["auto", "strip", "grid"]),
       P("scale", "number", "Map scale 1:", 2400),
       P("frame_width", "number", "Map frame width (in)", 10), P("frame_height", "number", "Map frame height (in)", 7),
       P("overlap", "number", "Overlap between sheets (%)", 10),
       P("cover", "bool", "Add page 0, an overview of all sheets", True),
       P("cover_name", "string", "Page 0 name", "Overview"),
       P("north_up", "bool", "Strip: keep north toward the top of each page", True),
       P("use_in_layout", "bool", "Make it the layout's map series", True),
       P("output", "output", "Output name", "Map series index")])
def map_series_index(ctx, input, kind, scale, frame_width, frame_height, overlap, cover, cover_name, north_up, use_in_layout, output):
    import math as m
    import shapely
    from shapely.ops import linemerge, substring, unary_union
    import geopandas as gpd
    from ..workspace import distance_in_crs as dic
    g = projected(ctx.ws.read(input), ctx.ws)
    g = g[g.geometry.notna() & ~g.geometry.is_empty]
    if not len(g):
        raise ToolError("The layer has no features to cover")
    if scale <= 0 or frame_width <= 0 or frame_height <= 0:
        raise ToolError("The scale and the frame size must be more than zero")
    gt = set(g.geom_type)
    is_line = all("Line" in t for t in gt)
    if kind == "auto":
        kind = "strip" if is_line else "grid"
    if kind == "strip" and not is_line:
        raise ToolError("A strip index follows lines. Use a grid for polygons, or run Polygon to line first.")
    ov = min(max(float(overlap), 0.0), 90.0) / 100
    gw = dic(frame_width * scale * 0.0254, "meters", g.crs)
    gh = dic(frame_height * scale * 0.0254, "meters", g.crs)
    rows = []
    if kind == "strip":
        u = unary_union(list(g.geometry))
        merged = linemerge(u) if u.geom_type == "MultiLineString" else u
        parts = list(merged.geoms) if hasattr(merged, "geoms") else [merged]
        parts.sort(key=lambda p: -p.length)
        step = gw * (1 - ov)
        for part in parts:
            L, s = part.length, 0.0
            while True:
                e = min(s + gw, L)
                piece = substring(part, s, e)
                p0, p1 = part.interpolate(s), part.interpolate(e)
                th = m.atan2(p1.y - p0.y, p1.x - p0.x) if (p1.x, p1.y) != (p0.x, p0.y) else 0.0
                if north_up and abs(th) > m.pi / 2:
                    th += m.pi if th < 0 else -m.pi
                c, sn = m.cos(th), m.sin(th)
                xy = shapely.get_coordinates(piece)
                u, v = xy[:, 0] * c + xy[:, 1] * sn, -xy[:, 0] * sn + xy[:, 1] * c
                cu, cv = (u.min() + u.max()) / 2, (v.min() + v.max()) / 2
                corners = [(cu + a * gw / 2, cv + b * gh / 2) for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
                poly = shapely.Polygon([(a * c - b * sn, a * sn + b * c) for a, b in corners])
                rows.append({"geometry": poly, "angle": round(-m.degrees(th), 3)})
                if e >= L - 1e-9 or len(rows) > 5000:
                    break
                s += step
        if len(rows) > 5000:
            raise ToolError("That makes too many sheets. Use a smaller scale (a larger 1:N) or a bigger frame.")
        n = len(rows)
        for i, r in enumerate(rows):
            r.update(page_num=i + 1, page_name=f"Sheet {i + 1}", prev_page=str(i) if i else "", next_page=str(i + 2) if i < n - 1 else "")
    else:
        minx, miny, maxx, maxy = g.total_bounds
        sx, sy = gw * (1 - ov), gh * (1 - ov)
        nc = max(1, m.ceil(max(0.0, (maxx - minx) - gw) / sx) + 1)
        nr = max(1, m.ceil(max(0.0, (maxy - miny) - gh) / sy) + 1)
        if nc * nr > 20000:
            raise ToolError("That makes too many sheets. Use a smaller scale (a larger 1:N) or a bigger frame.")
        x0 = minx - (gw + (nc - 1) * sx - (maxx - minx)) / 2
        y0 = maxy + (gh + (nr - 1) * sy - (maxy - miny)) / 2
        from shapely.prepared import prep
        shape = prep(unary_union(list(g.geometry)))
        cells = {}
        for r in range(nr):
            for cc in range(nc):
                x, yt = x0 + cc * sx, y0 - r * sy
                b = shapely.box(x, yt - gh, x + gw, yt)
                if shape.intersects(b):
                    cells[(r, cc)] = b
        if len(cells) > 5000:
            raise ToolError("That makes too many sheets. Use a smaller scale (a larger 1:N) or a bigger frame.")
        name = {k: f"{_letters(k[0])}{k[1] + 1}" for k in cells}
        num = {k: i + 1 for i, k in enumerate(sorted(cells))}
        nb = lambda k: name.get(k, "")
        for k in sorted(cells):
            r, cc = k
            keys = sorted(cells)
            i = keys.index(k)
            rows.append({"geometry": cells[k], "angle": 0.0, "page_num": num[k], "page_name": name[k],
                         "prev_page": str(num[keys[i - 1]]) if i else "", "next_page": str(num[keys[i + 1]]) if i < len(keys) - 1 else "",
                         "adj_n": nb((r - 1, cc)), "adj_s": nb((r + 1, cc)), "adj_w": nb((r, cc - 1)), "adj_e": nb((r, cc + 1))})
    for r in rows:
        r.update(kind="sheet", map_scale=int(round(scale)))
    if cover:
        b = unary_union([r["geometry"] for r in rows]).bounds
        rows.insert(0, {"geometry": shapely.box(*b), "angle": 0.0, "page_num": 0, "page_name": cover_name or "Overview",
                        "prev_page": "", "next_page": "1", "kind": "overview", "map_scale": 0,
                        **({"adj_n": "", "adj_s": "", "adj_w": "", "adj_e": ""} if kind == "grid" else {})})
    out = gpd.GeoDataFrame(rows, geometry="geometry", crs=g.crs)
    src = ctx.ws.resolve(input)
    lyr = ctx.ws.write_vector(out, output if output != "Map series index" else f"{src.name} {kind} index",
                              {"type": "single", "fill": "#ff3b30", "fill_opacity": 0, "stroke": "#ff3b30", "width": 1.4}, ctx)
    if use_in_layout:
        old = dict(ctx.ws.layout or {})
        prev = old.get("series") or {}
        ctx.ws.layout = {**old, "series": {**{k: v for k, v in prev.items() if k in ("frame", "margin")}, "layer": lyr.id,
                                           "field": "page_name", "sort": "page_num", "desc": False, "extent": "index", "only": []}}

        def undo():
            ctx.ws.layout = old
        ctx.extra_undo.append(undo)
    sheets = len(rows) - (1 if cover else 0)
    return {"summary": f"{sheets} {kind} sheets at 1:{int(scale):,}" + (", plus page 0" if cover else ""),
            "data": {"layer": lyr.id, "sheets": sheets}}
