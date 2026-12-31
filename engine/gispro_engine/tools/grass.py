"""GRASS GIS tools: terrain, hydrology, visibility and vector cleanup run by GRASS modules.

Each tool is one GRASS session (see gispro_engine.grass). GRASS is optional: until it is installed the
tools explain how to get it, and "Install GRASS GIS" sets it up in the engine's pixi environment.
"""
from __future__ import annotations

import re
import shlex
import tempfile
from pathlib import Path

import numpy as np

from .. import data_access as da
from .. import grass
from ..registry import P, ToolError, tool

CAT = "GRASS"


def _raster_in(ctx, ref):
    l = ctx.ws.resolve(ref)
    if l.kind != "raster":
        raise ToolError(f"{l.name} is not a raster layer")
    return l, {"kind": "raster", "path": l.source}


def _vector_in(ctx, ref):
    """Vector input as a GeoPackage GRASS can read: honours definition queries and works for any source."""
    l = ctx.ws.resolve(ref)
    if l.kind != "vector":
        raise ToolError(f"{l.name} is not a vector layer")
    gdf = ctx.ws.read(l)
    if gdf is None or not len(gdf):
        raise ToolError(f"{l.name} has no features")
    p = Path(tempfile.mkdtemp(prefix="gispro-grass-in-")) / "input.gpkg"
    da.write_vector(gdf, str(p), "input")
    ctx._grass_tmp = getattr(ctx, "_grass_tmp", []) + [p.parent]
    return l, {"kind": "vector", "path": str(p), "layer": "input"}


def _add_raster(ctx, path_tmp, name, style=None):
    out = ctx.ws.raster_out(name)
    Path(path_tmp).replace(out)
    if style is None:
        import rasterio
        with rasterio.open(out) as s:
            a = s.read(1, masked=True).astype(float).filled(np.nan)
        v = a[np.isfinite(a)]
        style = {"type": "stretch", "band": 1, "min": float(np.percentile(v, 2)) if v.size else 0,
                 "max": float(np.percentile(v, 98)) if v.size else 1, "ramp": "viridis"}
    return ctx.ws.add_raster_output(out, name, style, ctx)


def _add_vector(ctx, path, layer, name):
    gdf = da.read_vector(path, layer)
    return ctx.ws.write_vector(gdf, name, ctx=ctx)


def _done(ctx, summary):
    grass.cleanup(ctx)
    return {"summary": summary}


@tool("grass_install", "Install GRASS GIS", CAT,
      "Download GRASS GIS into GIS Pro's engine environment so the GRASS tools can run. Takes a few minutes, once.",
      [], background=True)
def grass_install(ctx):
    st = grass.status()
    if st.get("installed"):
        return {"summary": f"{st['version']} is already installed ({st['source']})"}
    ver = grass.install(ctx)
    return {"summary": f"Installed {ver}. The GRASS tools are ready."}


@tool("grass_slope_aspect", "Slope and aspect (GRASS)", CAT, "Slope and aspect of an elevation surface with r.slope.aspect.",
      [P("input", "raster", "Elevation raster"), P("format", "enum", "Slope in", "degrees", options=["degrees", "percent"]),
       P("output", "output", "Output name", "GRASS slope")], background=True)
def grass_slope_aspect(ctx, input, format, output):
    l, inp = _raster_in(ctx, input)
    r = grass.run(ctx, l.source, {"dem": inp}, [{"module": "r.slope.aspect", "params": {"elevation": "dem", "slope": "slope", "aspect": "aspect", "format": format}}],
                  {"slope": {"kind": "raster"}, "aspect": {"kind": "raster"}}, region="dem", title="r.slope.aspect")
    _add_raster(ctx, r["slope"], output)
    _add_raster(ctx, r["aspect"], f"{output} aspect", {"type": "stretch", "band": 1, "min": 0, "max": 360, "ramp": "aspect"})
    return _done(ctx, f"Slope ({format}) and aspect of {l.name}")


@tool("grass_fill_sinks", "Fill sinks (GRASS)", CAT, "Fill depressions in an elevation surface so water can flow out (r.fill.dir).",
      [P("input", "raster", "Elevation raster"), P("output", "output", "Output name", "Filled DEM")], background=True)
def grass_fill_sinks(ctx, input, output):
    l, inp = _raster_in(ctx, input)
    r = grass.run(ctx, l.source, {"dem": inp}, [{"module": "r.fill.dir", "params": {"input": "dem", "output": "filled", "direction": "dir"}}],
                  {"filled": {"kind": "raster"}}, region="dem", title="r.fill.dir")
    _add_raster(ctx, r["filled"], output)
    return _done(ctx, f"Filled the sinks in {l.name}")


@tool("grass_watershed", "Watershed (GRASS)", CAT,
      "Flow accumulation, drainage direction and watershed basins from an elevation surface (r.watershed).",
      [P("input", "raster", "Elevation raster"), P("threshold", "integer", "Minimum basin size (cells)", 1000),
       P("output", "output", "Output name", "Watersheds")], background=True)
def grass_watershed(ctx, input, threshold, output):
    l, inp = _raster_in(ctx, input)
    r = grass.run(ctx, l.source, {"dem": inp},
                  [{"module": "r.watershed", "params": {"elevation": "dem", "threshold": int(threshold), "accumulation": "acc",
                                                        "drainage": "dir", "basin": "basins", "flags": "a"}},
                   {"module": "r.to.vect", "params": {"input": "basins", "output": "basins_v", "type": "area", "flags": "s"}}],
                  {"acc": {"kind": "raster"}, "basins_v": {"kind": "vector", "type": "area"}}, region="dem", title="r.watershed")
    _add_raster(ctx, r["acc"], f"{output} accumulation", None)
    v = _add_vector(ctx, r["basins_v"], "basins_v", output)
    return _done(ctx, f"{v.count} basins of at least {int(threshold):,} cells, and flow accumulation")


@tool("grass_streams", "Extract streams (GRASS)", CAT, "Stream network lines from an elevation surface (r.stream.extract).",
      [P("input", "raster", "Elevation raster"), P("threshold", "number", "Flow accumulation threshold (cells)", 500),
       P("output", "output", "Output name", "Streams")], background=True)
def grass_streams(ctx, input, threshold, output):
    l, inp = _raster_in(ctx, input)
    r = grass.run(ctx, l.source, {"dem": inp},
                  [{"module": "r.stream.extract", "params": {"elevation": "dem", "threshold": float(threshold), "stream_vector": "streams"}}],
                  {"streams": {"kind": "vector", "type": "line"}}, region="dem", title="r.stream.extract")
    v = _add_vector(ctx, r["streams"], "streams", output)
    return _done(ctx, f"{v.count} stream segments")


@tool("grass_viewshed", "Viewshed (GRASS)", CAT, "What can be seen from a point on an elevation surface (r.viewshed).",
      [P("input", "raster", "Elevation raster"), P("observer", "point", "Observer location"),
       P("observer_height", "number", "Observer height above ground (map units)", 1.75),
       P("max_distance", "number", "Maximum distance (map units, -1 for no limit)", -1),
       P("output", "output", "Output name", "Viewshed")], background=True)
def grass_viewshed(ctx, input, observer, observer_height, max_distance, output):
    l, inp = _raster_in(ctx, input)
    import rasterio
    from pyproj import Transformer
    with rasterio.open(l.source) as s:
        crs = s.crs
    x, y = Transformer.from_crs(4326, crs, always_xy=True).transform(float(observer[0]), float(observer[1]))
    r = grass.run(ctx, l.source, {"dem": inp},
                  [{"module": "r.viewshed", "params": {"input": "dem", "output": "vis", "coordinates": f"{x},{y}",
                                                       "observer_elevation": float(observer_height), "max_distance": float(max_distance), "flags": "b"}}],
                  {"vis": {"kind": "raster"}}, region="dem", title="r.viewshed")
    out = _add_raster(ctx, r["vis"], output, {"type": "stretch", "band": 1, "min": 0, "max": 1, "ramp": "gray"})
    import rasterio as rio
    with rio.open(out.source) as s:
        a = s.read(1, masked=True)
    share = float((a == 1).sum()) / max(1, int(a.count()))
    return _done(ctx, f"{share:.0%} of the surface is visible from the observer")


@tool("grass_geomorphon", "Landforms (GRASS)", CAT, "Classify the terrain into ten landforms: peak, ridge, valley, pit and more (r.geomorphon).",
      [P("input", "raster", "Elevation raster"), P("search", "integer", "Search distance (cells)", 15),
       P("output", "output", "Output name", "Landforms")], background=True)
def grass_geomorphon(ctx, input, search, output):
    l, inp = _raster_in(ctx, input)
    r = grass.run(ctx, l.source, {"dem": inp}, [{"module": "r.geomorphon", "params": {"elevation": "dem", "forms": "forms", "search": int(search)}}],
                  {"forms": {"kind": "raster"}}, region="dem", title="r.geomorphon")
    _add_raster(ctx, r["forms"], output, {"type": "stretch", "band": 1, "min": 1, "max": 10, "ramp": "spectral"})
    return _done(ctx, f"Landforms of {l.name}")


@tool("grass_neighbors", "Neighborhood statistics (GRASS)", CAT, "Moving-window statistics over a raster (r.neighbors).",
      [P("input", "raster", "Input raster"), P("method", "enum", "Statistic", "average",
                                               options=["average", "median", "mode", "minimum", "maximum", "range", "stddev", "sum", "variance", "diversity"]),
       P("size", "integer", "Window size (odd number of cells)", 3), P("output", "output", "Output name", "Neighborhood")], background=True)
def grass_neighbors(ctx, input, method, size, output):
    size = int(size) if int(size) % 2 else int(size) + 1
    l, inp = _raster_in(ctx, input)
    r = grass.run(ctx, l.source, {"src": inp}, [{"module": "r.neighbors", "params": {"input": "src", "output": "nb", "method": method, "size": size}}],
                  {"nb": {"kind": "raster"}}, region="src", title="r.neighbors")
    _add_raster(ctx, r["nb"], output)
    return _done(ctx, f"{method} over a {size}×{size} window")


@tool("grass_clean", "Clean topology (GRASS)", CAT,
      "Fix vector topology: break lines at crossings, remove duplicates and small slivers, snap nearby vertices (v.clean).",
      [P("input", "vector", "Input features"), P("tool", "enum", "Fix", "break,rmdupl",
                                                 options=["break,rmdupl", "snap,break,rmdupl", "rmarea", "rmdangle", "rmsa"]),
       P("threshold", "number", "Threshold (map units; area for rmarea)", 0, required=False),
       P("output", "output", "Output name", "Cleaned")], background=True)
def grass_clean(ctx, input, tool, threshold, output):
    l, inp = _vector_in(ctx, input)
    n = len(tool.split(","))
    th = ",".join([str(float(threshold or 0))] * n)
    r = grass.run(ctx, inp["path"], {"src": inp}, [{"module": "v.clean", "params": {"input": "src", "output": "clean", "tool": tool, "threshold": th}}],
                  {"clean": {"kind": "vector"}}, title="v.clean")
    v = _add_vector(ctx, r["clean"], "clean", output)
    return _done(ctx, f"{v.count} features after {tool.replace(',', ', ')}")


@tool("grass_generalize", "Generalize (GRASS)", CAT, "Simplify or smooth lines and polygon outlines (v.generalize).",
      [P("input", "vector", "Input features", geom=["line", "polygon"]),
       P("method", "enum", "Method", "douglas", options=["douglas", "reumann", "lang", "chaiken", "hermite", "snakes", "sliding_averaging"]),
       P("threshold", "number", "Tolerance (map units)", 5), P("output", "output", "Output name", "Generalized")], background=True)
def grass_generalize(ctx, input, method, threshold, output):
    l, inp = _vector_in(ctx, input)
    r = grass.run(ctx, inp["path"], {"src": inp}, [{"module": "v.generalize", "params": {"input": "src", "output": "gen", "method": method, "threshold": float(threshold)}}],
                  {"gen": {"kind": "vector"}}, title="v.generalize")
    v = _add_vector(ctx, r["gen"], "gen", output)
    return _done(ctx, f"{v.count} features generalized with {method}")


@tool("grass_voronoi", "Voronoi polygons (GRASS)", CAT, "Polygons of the area closest to each point (v.voronoi).",
      [P("input", "vector", "Input points", geom=["point"]), P("output", "output", "Output name", "Voronoi")], background=True)
def grass_voronoi(ctx, input, output):
    l, inp = _vector_in(ctx, input)
    r = grass.run(ctx, inp["path"], {"src": inp}, [{"module": "v.voronoi", "params": {"input": "src", "output": "vor"}}],
                  {"vor": {"kind": "vector", "type": "area"}}, vregion="src", title="v.voronoi")
    v = _add_vector(ctx, r["vor"], "vor", output)
    return _done(ctx, f"{v.count} Voronoi polygons")


@tool("grass_module", "Run a GRASS module", CAT,
      "Run any GRASS module. Name the inputs in_raster and in_vector in the parameters, and list the maps to bring back. "
      "Example: module r.mapcalc, parameters expression=\"out=in_raster*0.3048\", raster outputs out.",
      [P("module", "string", "Module", "r.mapcalc"), P("parameters", "string", "Parameters", 'expression="out=in_raster*2"'),
       P("in_raster", "raster", "Raster input (in_raster)", required=False), P("in_vector", "vector", "Vector input (in_vector)", required=False),
       P("raster_outputs", "string", "Raster outputs to add (comma separated)", "out", required=False),
       P("vector_outputs", "string", "Vector outputs to add (comma separated)", required=False)], background=True)
def grass_module(ctx, module, parameters, in_raster, in_vector, raster_outputs, vector_outputs):
    if not re.fullmatch(r"[a-z0-9]+\.[a-z0-9_.]+", module or ""):
        raise ToolError("Give a GRASS module name such as r.mapcalc or v.buffer")
    params: dict = {}
    flags = ""
    for tok in shlex.split(parameters or "", posix=True):
        if tok.startswith("-") and "=" not in tok:
            flags += tok.lstrip("-")
        elif "=" in tok:
            k, v = tok.split("=", 1)
            params[k.strip()] = v
        else:
            raise ToolError(f"Parameters are key=value pairs and -flags: {tok}")
    if flags:
        params["flags"] = flags
    inputs, crs, region = {}, None, None
    if in_raster:
        l, inp = _raster_in(ctx, in_raster)
        inputs["in_raster"], crs, region = inp, l.source, "in_raster"
    if in_vector:
        l, inp = _vector_in(ctx, in_vector)
        inputs["in_vector"] = inp
        crs = crs or inp["path"]
    crs = crs or ctx.ws.crs
    outs = {n.strip(): {"kind": "raster"} for n in (raster_outputs or "").split(",") if n.strip()}
    outs |= {n.strip(): {"kind": "vector"} for n in (vector_outputs or "").split(",") if n.strip()}
    if not outs:
        raise ToolError("List at least one raster or vector output to bring back")
    r = grass.run(ctx, crs, inputs, [{"module": module, "params": params}], outs, region=region,
                  vregion="in_vector" if (in_vector and not region) else None, title=module)
    for n, o in outs.items():
        if o["kind"] == "raster":
            _add_raster(ctx, r[n], n)
        else:
            _add_vector(ctx, r[n], n, n)
    return _done(ctx, f"{module} made {', '.join(outs)}")
