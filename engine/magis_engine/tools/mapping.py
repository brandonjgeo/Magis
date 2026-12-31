"""Map making: symbology, labels, drawing order, basemap and print layouts.

These change how the map looks, never the data, and each one can be undone. The agent uses them to finish a job
("show it by population, label the parcels and make a layout"), and they work in the Tools pane and in pipelines too.
The style keys match what the Symbology dialog writes (app/src/symbols.ts), so the dialog opens on the agent's style.
"""
from __future__ import annotations

import copy

from ..registry import P, ToolError, tool

# the same ramps and palettes as the app (app/src/symbols.ts)
RAMPS = {
    "Yellow to red": ["#ffffb2", "#fecc5c", "#fd8d3c", "#f03b20", "#bd0026"],
    "Greens": ["#edf8e9", "#bae4b3", "#74c476", "#31a354", "#006d2c"],
    "Blues": ["#eff3ff", "#bdd7e7", "#6baed6", "#3182bd", "#08519c"],
    "Purples": ["#f2f0f7", "#cbc9e2", "#9e9ac8", "#756bb1", "#54278f"],
    "Oranges": ["#feedde", "#fdbe85", "#fd8d3c", "#e6550d", "#a63603"],
    "Grays": ["#f7f7f7", "#cccccc", "#969696", "#636363", "#252525"],
    "Viridis": ["#440154", "#3b528b", "#21918c", "#5ec962", "#fde725"],
    "Magma": ["#000004", "#51127c", "#b73779", "#fc8961", "#fcfdbf"],
    "Red to blue": ["#d7191c", "#fdae61", "#ffffbf", "#abd9e9", "#2c7bb6"],
    "Red to green": ["#d7191c", "#fdae61", "#ffffbf", "#a6d96a", "#1a9641"],
    "Spectral": ["#9e0142", "#f46d43", "#fee08b", "#abdda4", "#3288bd"],
    "Heat": ["#ffffcc", "#ffeda0", "#feb24c", "#f03b20", "#800026"],
    "Cividis": ["#00224e", "#434e6c", "#7d7c78", "#bcaf6f", "#fee838"],
    "Plasma": ["#0d0887", "#7e03a8", "#cc4778", "#f89540", "#f0f921"],
    "Ocean": ["#f7fbff", "#c6dbef", "#6baed6", "#2171b5", "#08306b"],
    "Terrain": ["#1a9850", "#91cf60", "#d9ef8b", "#c8a165", "#8c6d31"],
}
PALETTES = {
    "Pastel": ["#ffd08a", "#9fd0f5", "#ffb3c7", "#cfeaa8", "#c7d7f5", "#ffe7a8", "#d7c3f5", "#f7c59f", "#a8e6cf", "#f5b7b1", "#bcd4e6", "#e6d3a3"],
    "Bold": ["#e41a1c", "#377eb8", "#4daf4a", "#984ea3", "#ff7f00", "#ffd92f", "#a65628", "#f781bf", "#1b9e77", "#666666", "#66a61e", "#e6ab02"],
    "Earth": ["#8c510a", "#bf812d", "#dfc27d", "#80cdc1", "#35978f", "#01665e", "#c7a76c", "#7f6a4b", "#a6bddb", "#5a7d5a", "#d9b38c", "#6b8e23"],
    "Colorblind safe": ["#0072b2", "#e69f00", "#009e73", "#cc79a7", "#56b4e9", "#d55e00", "#f0e442", "#000000", "#999999", "#882255", "#44aa99", "#117733"],
    "Tableau": ["#4e79a7", "#f28e2b", "#e15759", "#76b7b2", "#59a14f", "#edc948", "#b07aa1", "#ff9da7", "#9c755f", "#bab0ac", "#86bcb6", "#d37295"],
    "Land use": ["#ffff73", "#ff7f7f", "#a87000", "#e600a9", "#bee8ff", "#38a800", "#cccccc", "#ffaa00", "#73b2ff", "#d7c29e", "#89cd66", "#828282"],
}
RASTER_RAMPS = ["terrain", "hypsometric", "gray", "viridis", "magma", "inferno", "plasma", "cividis", "turbo", "spectral",
                "blues", "greens", "red-green", "slope", "aspect", "bathymetry", "ice", "brown-teal", "purple-orange"]
BASEMAPS = ["auto", "light", "dark", "streets", "terrain", "imagery", "hybrid", "none"]
METHODS = ["natural", "quantile", "equal", "stddev", "pretty"]
SIZES = ["Letter", "Legal", "Tabloid", "A4", "A3", "A2", "A1", "A0"]
COLORS = sorted(RAMPS) + sorted(PALETTES)


def ramp(name: str, n: int, invert: bool = False) -> list[str]:
    """n colors spread along a 5-color ramp, like rampN in the app."""
    stops = [tuple(int(c[i:i + 2], 16) for i in (1, 3, 5)) for c in RAMPS.get(name, RAMPS["Yellow to red"])]
    out = []
    for k in range(n):
        t = 0.5 if n == 1 else k / (n - 1)
        x = t * (len(stops) - 1)
        i = min(len(stops) - 2, int(x))
        f = x - i
        a, b = stops[i], stops[i + 1]
        out.append("#" + "".join(f"{round(a[j] + (b[j] - a[j]) * f):02x}" for j in range(3)))
    return out[::-1] if invert else out


def _hex(c: str | None, what="color") -> str | None:
    if c in (None, ""):
        return None
    import re
    named = {"red": "#e5484d", "orange": "#f76b15", "yellow": "#ffc53d", "green": "#30a46c", "blue": "#0090ff", "purple": "#8e4ec6",
             "pink": "#e93d82", "brown": "#a07553", "gray": "#8b8d98", "grey": "#8b8d98", "black": "#1d1d1f", "white": "#ffffff", "teal": "#12a594"}
    c = named.get(str(c).strip().lower(), str(c).strip())
    if not re.fullmatch(r"#[0-9a-fA-F]{6}", c):
        raise ToolError(f"The {what} should be a color like #3182bd or a name like blue")
    return c


def _restyle(ctx, l, new_style: dict, label: str):
    old = copy.deepcopy(l.style)
    l.style = new_style
    ctx.ws.dirty = True
    ctx.extra_undo.append(lambda: setattr(l, "style", old))
    return {"summary": label}


def _vector(ctx, ref):
    l = ctx.ws.resolve(ref)
    if l.id == "adhoc":
        raise ToolError("Choose a layer in the map")
    return l


def _numbers(ctx, l, field):
    import pandas as pd
    g = ctx.ws.read(l)
    if field not in g.columns:
        raise ToolError(f"{l.name} has no field named {field}. Its fields: {', '.join(c for c in g.columns if c != 'geometry')[:300]}")
    v = pd.to_numeric(g[field], errors="coerce").dropna()
    if not len(v):
        raise ToolError(f"{field} has no numbers in {l.name}; use unique values for text fields")
    return g, v.to_numpy(dtype="float64")


@tool("symbolize", "Symbolize layer", "Cartography",
      "Set how a layer draws: one color, unique values of a field, graduated colors or proportional sizes by a number field, "
      "a heat map of points, or a color ramp for a raster. Changes the map only, not the data.",
      [P("input", "layer", "Layer"),
       P("method", "enum", "Draw as", "single", options=["single", "unique", "graduated", "proportional", "heatmap", "raster_ramp"]),
       P("field", "field", "Field", required=False, of="input", help="the field for unique, graduated, proportional or heat map weights"),
       P("colors", "string", "Color ramp or palette", required=False, help=f"a ramp ({', '.join(sorted(RAMPS))}) for graduated and heat maps, a palette ({', '.join(PALETTES)}) for unique values, or a raster ramp ({', '.join(RASTER_RAMPS)})"),
       P("classes", "integer", "Classes", 5, help="number of classes for graduated colors (2 to 12)"),
       P("classify", "enum", "Class method", "natural", options=METHODS),
       P("reverse", "bool", "Reverse the colors", False),
       P("color", "string", "Color", required=False, help="the color for one color (single), like #3182bd or blue"),
       P("outline", "string", "Outline color", required=False),
       P("opacity", "number", "Fill opacity", required=False, help="0 to 1"),
       P("size", "number", "Size", required=False, help="point radius or line width in pixels; for proportional the largest size")])
def symbolize(ctx, input, method, field, colors, classes, classify, reverse, color, outline, opacity, size):
    l = _vector(ctx, input)
    st = copy.deepcopy(l.style or {})
    if l.kind == "raster" or method == "raster_ramp":
        if l.kind != "raster":
            raise ToolError("A raster ramp is for raster layers; use graduated colors for features")
        r = (colors or "terrain").lower().replace(" ", "-")
        if r not in RASTER_RAMPS:
            raise ToolError(f"Choose a raster ramp: {', '.join(RASTER_RAMPS)}")
        if st.get("type") == "rgb":
            st = {"type": "stretch", "band": 1, "min": 0, "max": 255, "hillshade": False}
        st.update({"type": "stretch" if st.get("type") not in ("stretch", "classified", "unique") else st["type"], "ramp": r, "invert": bool(reverse)})
        return _restyle(ctx, l, st, f"{l.name} drawn with the {r} ramp")
    if l.kind != "vector" or not l.geometry:
        raise ToolError(f"{l.name} can't be symbolized here")
    geom = l.geometry
    if outline:
        st["stroke"] = _hex(outline, "outline color")
    if opacity is not None:
        st["fill_opacity" if geom == "polygon" else "opacity"] = max(0.0, min(1.0, float(opacity)))
    if method == "single":
        st["type"] = "single"
        if color:
            st["fill" if geom != "line" else "stroke"] = _hex(color)
            if geom == "line":
                st["fill"] = st["stroke"]
        if size:
            st["width" if geom == "line" else "radius"] = float(size)
        return _restyle(ctx, l, st, f"{l.name} drawn with one symbol")
    if not field:
        raise ToolError(f"Choose a field of {l.name} to draw it by")
    if method == "unique":
        g = ctx.ws.read(l)
        if field not in g.columns:
            raise ToolError(f"{l.name} has no field named {field}")
        vc = g[field].astype(str).value_counts().head(40)
        if colors in RAMPS:
            cs = ramp(colors, max(2, len(vc)), reverse)
        else:
            pal = PALETTES.get(colors or "Pastel")
            if pal is None:
                raise ToolError(f"Choose a palette: {', '.join(PALETTES)}, or a ramp")
            cs = [pal[i % len(pal)] for i in range(len(vc))]
        st.update({"type": "categorized", "field": field, "colors": {k: cs[i] for i, k in enumerate(vc.index)}, "labels": {},
                   "other": st.get("other") or "#9aa0a6", "palette": None if colors in RAMPS else (colors or "Pastel"),
                   "cat_ramp": colors if colors in RAMPS else None})
        more = g[field].nunique() - len(vc)
        return _restyle(ctx, l, st, f"{l.name} drawn by {field}: {len(vc)} values" + (f" (the other {more} in one gray class)" if more > 0 else ""))
    if method == "heatmap":
        if geom != "point":
            raise ToolError("A heat map is for points")
        st.update({"type": "heatmap", "ramp": colors if colors in RAMPS else "Heat"})
        if field:
            _, v = _numbers(ctx, l, field)
            st.update({"field": field, "min": float(v.min()), "max": float(v.max())})
        return _restyle(ctx, l, st, f"{l.name} drawn as a heat map")
    from ..data_access import class_breaks
    _, v = _numbers(ctx, l, field)
    if method == "proportional":
        big = float(size or (8 if geom == "line" else 16))
        st.update({"type": "proportional", "field": field, "min": float(v.min()), "max": float(v.max()),
                   "sizes": [max(1.0, big / 5) if geom == "line" else 3.0, big]})
        if color:
            st["fill" if geom != "line" else "stroke"] = _hex(color)
        return _restyle(ctx, l, st, f"{l.name} sized by {field} ({v.min():,.4g} to {v.max():,.4g})")
    k = max(2, min(12, int(classes or 5)))
    breaks = class_breaks(v, classify, k)
    r = colors if colors in RAMPS else "Yellow to red"
    if colors and colors not in RAMPS:
        raise ToolError(f"Choose a color ramp: {', '.join(sorted(RAMPS))}")
    st.update({"type": "graduated", "field": field, "method": classify, "classes": k, "breaks": breaks,
               "colors": ramp(r, max(1, len(breaks) - 1), reverse), "ramp": r, "invert": bool(reverse), "labels": {},
               "min": float(v.min()), "max": float(v.max())})
    return _restyle(ctx, l, st, f"{l.name} drawn by {field} in {len(breaks) - 1} classes ({classify}, {r})")


@tool("label_features", "Label features", "Cartography", "Turn labels on or off for a layer, from one of its fields.",
      [P("input", "vector", "Layer"), P("field", "field", "Label field", required=False, of="input"),
       P("on", "bool", "Show labels", True), P("size", "number", "Text size", 11),
       P("color", "string", "Text color", required=False), P("halo", "bool", "Halo around the text", True),
       P("bold", "bool", "Bold", False), P("prefix", "string", "Text before", required=False),
       P("suffix", "string", "Text after", required=False), P("min_zoom", "number", "Show from zoom", required=False)])
def label_features(ctx, input, field, on, size, color, halo, bold, prefix, suffix, min_zoom):
    l = _vector(ctx, input)
    st = copy.deepcopy(l.style or {})
    lab = {"size": 11, "color": "#3a3a3c", "halo": True, **(st.get("label") or {})}
    if on:
        if not field:
            fields = [c for c in ctx.ws.read(l).columns if c != "geometry"]
            field = lab.get("field") or next((f for f in fields if any(w in f.lower() for w in ("name", "label", "id"))), fields[0] if fields else None)
        if not field:
            raise ToolError(f"{l.name} has no fields to label with")
        cols = ctx.ws.read(l).columns
        if field not in cols:
            raise ToolError(f"{l.name} has no field named {field}")
    lab.update({"on": bool(on), "size": float(size), "halo": bool(halo), "bold": bool(bold)})
    for k, v in (("field", field), ("prefix", prefix), ("suffix", suffix), ("min_zoom", min_zoom)):
        if v not in (None, ""):
            lab[k] = v
    if color:
        lab["color"] = _hex(color)
    st["label"] = lab
    return _restyle(ctx, l, st, f"{l.name} labeled with {field}" if on else f"Labels off for {l.name}")


@tool("layer_display", "Show, hide and order layers", "Cartography",
      "Show or hide a layer, set its transparency, rename it in the map, or move it in the drawing order.",
      [P("input", "layer", "Layer"), P("visible", "bool", "Visible", True),
       P("opacity", "number", "Layer opacity", required=False, help="0 to 1"),
       P("move", "enum", "Drawing order", "stay", options=["stay", "top", "bottom", "up", "down"]),
       P("name", "string", "New name", required=False)])
def layer_display(ctx, input, visible, opacity, move, name):
    ws = ctx.ws
    l = _vector(ctx, input)
    before = (l.visible, l.opacity, l.name, [x.id for x in ws.layers])
    l.visible = bool(visible)
    if opacity is not None:
        l.opacity = max(0.0, min(1.0, float(opacity)))
    if name:
        l.name = str(name).strip()[:120] or l.name
    if move != "stay":
        i = ws.layers.index(l)
        ws.layers.pop(i)
        j = {"top": 0, "bottom": len(ws.layers), "up": max(0, i - 1), "down": min(len(ws.layers), i + 1)}[move]
        ws.layers.insert(j, l)

    def undo():
        l.visible, l.opacity, l.name = before[0], before[1], before[2]
        by = {x.id: x for x in ws.layers}
        ws.layers[:] = [by[i] for i in before[3] if i in by] + [x for x in ws.layers if x.id not in before[3]]
    ctx.extra_undo.append(undo)
    ws.dirty = True
    bits = ["shown" if visible else "hidden"] + ([f"opacity {round(l.opacity * 100)}%"] if opacity is not None else []) + ([f"moved {move}"] if move != "stay" else [])
    return {"summary": f"{l.name}: {', '.join(bits)}"}


@tool("set_basemap", "Set the basemap", "Cartography", "Change the basemap under the map.",
      [P("basemap", "enum", "Basemap", "auto", options=BASEMAPS, help="auto follows the light or dark theme; hybrid is imagery with labels")])
def set_basemap(ctx, basemap):
    old = ctx.ws.basemap
    ctx.ws.basemap = basemap
    ctx.ws.dirty = True
    ctx.extra_undo.append(lambda: setattr(ctx.ws, "basemap", old))
    return {"summary": f"Basemap set to {basemap}"}


@tool("make_layout", "Make a print layout", "Cartography",
      "Make a new print layout of the current map with a title, legend, north arrow and scale bar, and open it. "
      "Open it with the app action open_layout, or export it with export_layout.",
      [P("title", "string", "Title"), P("notes", "string", "Notes under the map", required=False),
       P("name", "string", "Layout name", required=False), P("size", "enum", "Page size", "Letter", options=SIZES),
       P("orientation", "enum", "Orientation", "Landscape", options=["Landscape", "Portrait"]),
       P("extent", "layer", "Fit the map to this layer", required=False),
       P("legend", "bool", "Legend", True), P("north_arrow", "bool", "North arrow", True),
       P("scale_bar", "bool", "Scale bar", True), P("grid", "bool", "Coordinate grid", False)])
def make_layout(ctx, title, notes, name, size, orientation, extent, legend, north_arrow, scale_bar, grid):
    from .. import maps
    ws = ctx.ws
    from .. import data_access as da
    fit = None
    if extent:  # longitude and latitude bounds, as the app zooms to them
        l = ws.resolve(extent)
        if l.kind == "vector":
            g = ws.read(l)
            fit = [float(x) for x in da.to_display(g).total_bounds] if g.crs is not None and len(g) else None
        elif l.kind == "raster":
            info = da.raster_info(l.source)
            fit = [float(x) for x in da.display_bounds(info["crs"], info["bounds"])] if info.get("crs") else None
    maps.ensure(ws)
    before = (copy.deepcopy(ws.layouts), ws.layout_id, ws.layout)
    lay = maps.new_layout(ws, name or title[:60] or "Layout")
    ws.layout = {"title": title, "text": notes or "", "size": size, "orient": orientation,
                 "els": {"title": True, "frame": True, "legend": bool(legend), "north": bool(north_arrow), "scalebar": bool(scale_bar), "grid": bool(grid), "text": bool(notes)},
                 **({"fit": fit} if fit else {})}

    def undo():
        ws.layouts[:] = before[0]
        ws.layout_store.pop(lay["id"], None)
        ws.layout_store.pop(before[1], None)  # the layout that was open is open again
        ws.layout_id = before[1]
        ws.layout = before[2]
    ctx.extra_undo.append(undo)
    ws.dirty = True
    return {"summary": f"Layout \u201c{lay['name']}\u201d made ({size} {orientation.lower()})"}

