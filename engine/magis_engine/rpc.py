"""JSON-RPC 2.0 server for the desktop app.

Default transport is newline-delimited JSON over stdio: the Tauri shell starts
this process as a sidecar. ``--http PORT`` serves the same methods over HTTP
(POST /rpc, GET /events) for running the UI in a plain browser during development.
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import re
import shutil
import sys
import threading
import time
import traceback
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from . import __version__, assistant, catalog_ops as cops, data_access as da, grass, maps, project, registry, runner
from .registry import TOOLS, ToolError, load_all
from .workspace import Layer, Workspace, jsonable, now_iso, slug

WS = Workspace(os.environ.get("MAGIS_HOME") or Path.cwd())
da.CONNECTIONS = lambda: WS.connections
METHODS: dict = {}


def method(name):
    def deco(fn):
        METHODS[name] = fn
        return fn
    return deco


def state():
    return WS.state()


# ------------------------------------------------------------------ engine
@method("engine.info")
def engine_info():
    from osgeo import gdal
    import geopandas, rasterio, shapely
    return {"version": __version__, "gdal": gdal.__version__, "geopandas": geopandas.__version__,
            "rasterio": rasterio.__version__, "shapely": shapely.__version__, "python": sys.version.split()[0],
            "tools": len(TOOLS), "pid": os.getpid()}


# ----------------------------------------------------------------- project
@method("project.state")
def project_state():
    return state()


@method("project.new")
def project_new(name="Untitled project", folder=None):
    global WS
    from . import teams
    teams.release_quietly(WS)
    notify = WS.notify
    # every project gets a folder of its own, named after it, inside the folder you chose
    path = Path(project.container_path(str(Path(folder or Path.home() / "GIS Projects") / project.safe_name(name))))
    if path.exists():
        raise ToolError(f"There's already a project called {path.stem} there. Open it, or choose another name.")
    path.parent.mkdir(parents=True, exist_ok=True)
    WS = Workspace(path.parent)
    WS.name = name
    WS.notify = notify
    WS.container = True
    project.save(WS, str(path))
    return state()


@method("project.collect")
def project_collect():
    """Copy data the project uses from outside its folder into its data folder, so the folder holds everything."""
    r = project.collect(WS)
    project.audit("project.collect", {"project": WS.name, "files": r["files"]})
    return {**r, "state": state()}


@method("project.open")
def project_open(path):
    from . import teams
    teams.release_quietly(WS)
    if project.is_package(path):
        folder = str(Path(path).with_suffix(""))
        path = project.unpack(path, folder)
    project.open_project(WS, path)
    from . import pipelines
    pipelines.run_on_open(WS)
    return state()


# ------------------------------------------------------------------ pipelines
@method("pipelines.list")
def pipelines_list():
    from . import pipelines
    return [pipelines.public(p) for p in WS.pipelines]


@method("pipelines.save")
def pipelines_save(pipeline, who="You"):
    from . import pipelines
    p = pipelines.save(WS, pipeline, who)
    project.audit("pipeline.save", {"pipeline": p["name"], "steps": [s["tool"] for s in p["steps"]], "schedule": p["schedule"], "by": who})
    return p


@method("pipelines.delete")
def pipelines_delete(id):
    from . import pipelines
    pipelines.delete(WS, id)
    return True


@method("pipelines.run")
def pipelines_run(id):
    from . import pipelines
    r = pipelines.run(WS, id, "You", "manual")
    return {**r, "state": state()}


@method("pipelines.command")
def pipelines_command(id):
    """The command that runs a pipeline without the app, for Windows Task Scheduler or cron."""
    from . import pipelines
    p = pipelines.find(WS, id)
    if not WS.project_path:
        raise ToolError("Save the project first: the command runs the saved project")
    return {"command": f'"{sys.executable}" -m magis_engine.pipelines --project "{WS.project_path}" --run "{p["name"]}"'}


@method("project.save")
def project_save(path=None, name=None):
    if name:
        WS.name = name
    if WS.team and path and Path(path).resolve() != Path(WS.project_path or path).resolve():
        from . import teams
        teams.release_quietly(WS)
        WS.team = None  # Save as: a project of your own
    elif WS.team and WS.team.get("editing") and (WS.dirty or name):
        WS.team["unshared"] = True  # saved here, not yet shared with the team
    if path and (not WS.project_path or Path(path).resolve() != Path(WS.project_path).resolve()):
        project.save_as(WS, path)  # a folder of its own, bringing the old folder's files along
    else:
        project.save(WS, path)
    return state()


def _set_world(world):
    from .crs_catalog import BODIES, body_of_crs
    if world not in BODIES:
        raise ToolError(f"Magis doesn't have maps of {world}")
    if world == WS.world:
        return
    if WS.world == "Earth":  # come back to the same system and basemap later
        WS.earth = {"crs": WS.crs, "basemap": WS.basemap}
    WS.world = world
    back = (getattr(WS, "earth", None) or {}) if world == "Earth" else {}
    # measurements and new layers use a system on the right body
    try:
        if body_of_crs(WS.crs) != world:
            WS.crs = BODIES[world]["geographic"] if world != "Earth" else back.get("crs", "EPSG:3857")
    except Exception:  # noqa: BLE001
        WS.crs = BODIES[world]["geographic"]
    from . import planets
    WS.basemap = planets.default_for(world) if world != "Earth" else back.get("basemap", "auto")


@method("project.set")
def project_set(**patch):
    if "world" in patch:
        _set_world(patch.pop("world"))
    for k in ("name", "crs", "view", "basemap", "layout", "bookmarks"):
        if k in patch:
            setattr(WS, k, patch[k])
    if set(patch) - {"view"}:
        WS.dirty = True
    return state()


@method("project.recent")
def project_recent():
    return project.recent()


@method("project.package")
def project_package(path=None):
    out = path or str(Path(WS.project_path or WS.home).with_suffix(".magisx"))
    return project.package(WS, out)


@method("project.template")
def project_template(path):
    project.save(WS)
    tmp = Workspace(WS.home)
    import copy as _copy
    for k in ("name", "crs", "bookmarks", "groups", "layout", "basemap", "world", "folders", "connections",
              "maps", "map_id", "map_store", "layouts", "layout_id", "layout_store"):
        setattr(tmp, k, _copy.deepcopy(getattr(WS, k)))
    tmp.layers = list(WS.layers)
    p = project.save(tmp, path)
    return {"path": p}


# -------------------------------------------------------- maps and layouts
# A project holds several maps and layouts; one of each is open (see maps.py).
@method("map.new")
def map_new(name="Map", copy=None):
    with WS.lock:
        m = maps.new_map(WS, name, copy)
    return {**state(), "map": m}


@method("map.open")
def map_open(id):
    with WS.lock:
        maps.open_map(WS, id)
    return state()


@method("map.rename")
def map_rename(id, name):
    with WS.lock:
        maps.rename_map(WS, id, name)
    return state()


@method("map.remove")
def map_remove(id):
    with WS.lock:
        maps.remove_map(WS, id)
    return state()


@method("map.move")
def map_move(id, to):
    with WS.lock:
        maps.move_map(WS, id, to)
    return state()


@method("layout.new")
def layout_new(name="Layout", copy=None, map=None):
    with WS.lock:
        lay = maps.new_layout(WS, name, copy, map)
    return {**state(), "layout_item": lay}


@method("layout.open")
def layout_open(id):
    with WS.lock:
        maps.open_layout(WS, id)
    return state()


@method("layout.update")
def layout_update(id, name=None, map=None):
    with WS.lock:
        maps.update_layout(WS, id, name, map)
    return state()


@method("layout.remove")
def layout_remove(id):
    with WS.lock:
        maps.remove_layout(WS, id)
    return state()


# ------------------------------------------------------------------ layers
@method("layer.add")
def layer_add(path, layer=None, name=None):
    with WS.lock:
        added = WS.add_data(path, layer, name)
        ids = [l.id for l in added]

        def undo():
            for i in ids:
                try:
                    WS.remove(i)
                except ToolError:
                    pass

        def redo():
            for l in reversed(added):
                WS.insert(l)
        WS.push_undo(f"Add {', '.join(l.name for l in added)}", undo, redo)
    return {"added": [l.to_dict() for l in added], "state": state()}


def _with_undo(added, label):
    ids = [l.id for l in added]

    def undo():
        for i in ids:
            try:
                WS.remove(i)
            except ToolError:
                pass

    def redo():
        for l in reversed(added):
            WS.insert(l)
    WS.push_undo(label, undo, redo)
    return {"added": [l.to_dict() for l in added], "state": state()}


# ----------------------------------------------------------------- web data
@method("web.catalogs")
def web_catalogs():
    from . import webdata
    return {"stac": [{"id": k, "name": v["name"], "by": v["by"]} for k, v in webdata.CATALOGS.items()],
            "osm": [{"id": k, "label": v["label"]} for k, v in webdata.OSM_PRESETS.items()],
            "overture": list(webdata.OVERTURE_THEMES)}


@method("web.stac_collections")
def web_stac_collections(catalog):
    from . import webdata
    return webdata.stac_collections(catalog)


@method("web.stac_search")
def web_stac_search(catalog, collection, bbox, start="", end="", cloud=None, limit=30):
    from . import webdata
    return webdata.stac_search(catalog, collection, bbox, start, end, cloud, limit)


@method("web.stac_add")
def web_stac_add(catalog, collection, item, asset="", name=""):
    from . import webdata
    with WS.lock:
        added = webdata.stac_add(WS, catalog, collection, item, asset, name)
        return _with_undo(added, f"Add {added[0].name}")


@method("web.add_url")
def web_add_url(url, name=""):
    from . import webdata
    with WS.lock:
        added = webdata.add_url(WS, url, name)
        return _with_undo(added, f"Add {', '.join(l.name for l in added)}")


def _fetch(fn, *a, **kw):
    with WS.lock:
        r = fn(WS, *a, **kw)
        out = _with_undo([r["layer"]], f"Add {r['layer'].name}")
        out["summary"] = r["summary"]
        return out


@method("web.osm")
def web_osm(bbox, preset="buildings", tag="", name=""):
    from . import webdata
    return _fetch(webdata.osm_fetch, bbox, preset, tag, name)


@method("web.boundaries")
def web_boundaries(iso3, level=0):
    from . import webdata
    return _fetch(webdata.boundaries, iso3, int(level))


@method("web.elevation")
def web_elevation(bbox):
    from . import webdata
    return _fetch(webdata.elevation, bbox)


@method("web.overture")
def web_overture(bbox, theme="buildings"):
    from . import webdata
    return _fetch(webdata.overture_fetch, bbox, theme)


@method("layer.remove")
def layer_remove(id):
    with WS.lock:
        l, i = WS.remove(id)
        WS.push_undo(f"Remove {l.name}", lambda: WS.insert(l, i), lambda: WS.remove(l.id))
    return state()


@method("layer.update")
def layer_update(id, **patch):
    with WS.lock:
        l = WS.get(id)
        before = {k: getattr(l, k) for k in patch if hasattr(l, k)}
        for k, v in patch.items():
            if k in ("visible", "opacity", "style", "name", "definition", "georef"):
                setattr(l, k, v)
        WS.dirty = True
        quiet = set(patch) <= {"visible", "opacity", "georef"}
        if not quiet:
            def undo():
                for k, v in before.items():
                    setattr(l, k, v)

            def redo():
                for k, v in patch.items():
                    setattr(l, k, v)
            WS.push_undo(f"Change {l.name}", undo, redo)
    return l.to_dict()


def _snapshot():
    return [l.id for l in WS.layers], {l.id: l.group for l in WS.layers}, [dict(g) for g in WS.groups]


def _restore(snap):
    order, member, groups = snap
    by = {l.id: l for l in WS.layers}
    for i, g in member.items():
        if i in by:
            by[i].group = g
    WS.groups = [dict(g) for g in groups]
    WS.layers = [by[i] for i in order if i in by] + [l for l in WS.layers if l.id not in order]


def _changed(label, before):
    after = _snapshot()
    WS.dirty = True
    WS.push_undo(label, lambda: _restore(before), lambda: _restore(after))


@method("layer.reorder")
def layer_reorder(ids, groups=None):
    """New drawing order (top first). groups: {layer id: group id or None} moves layers into or out of groups."""
    with WS.lock:
        before = _snapshot()
        by = {l.id: l for l in WS.layers}
        WS.layers = [by[i] for i in ids if i in by] + [l for l in WS.layers if l.id not in ids]
        known = {g["id"] for g in WS.groups}
        for i, g in (groups or {}).items():
            if i in by:
                by[i].group = g if g in known else None
        WS.tidy_groups()
        _changed("Reorder layers", before)
    return state()


@method("group.create")
def group_create(ids, name=None):
    """Put layers in a new group layer, where the topmost of them was."""
    with WS.lock:
        members = [l for l in WS.layers if l.id in set(ids)]
        if not members:
            raise ToolError("Pick the layers to group")
        before = _snapshot()
        gid = "g" + uuid.uuid4().hex[:8]
        n = len(WS.groups) + 1
        WS.groups.append({"id": gid, "name": (name or "").strip() or f"Group {n}", "visible": True, "open": True})
        top = WS.layers.index(members[0])
        rest = [l for l in WS.layers if l not in members]
        at = len([l for l in WS.layers[:top] if l not in members])
        for l in members:
            l.group = gid
        WS.layers = rest[:at] + members + rest[at:]
        WS.tidy_groups()
        _changed("Group layers", before)
    return {**state(), "group": gid}


@method("group.update")
def group_update(id, **patch):
    """Rename a group, turn it on or off, or expand or collapse it in Contents."""
    with WS.lock:
        g = next((g for g in WS.groups if g["id"] == id), None)
        if not g:
            raise ToolError("That group isn't in the map")
        before = _snapshot()
        for k in ("name", "visible", "open"):
            if k in patch:
                g[k] = (str(patch[k]).strip() or g["name"]) if k == "name" else bool(patch[k])
        if "name" in patch:
            _changed(f"Rename group {g['name']}", before)
        else:
            WS.dirty = True
    return state()


@method("group.ungroup")
def group_ungroup(id):
    """Take the layers out of the group; they keep their place in the drawing order."""
    with WS.lock:
        before = _snapshot()
        for l in WS.layers:
            if l.group == id:
                l.group = None
        WS.groups = [g for g in WS.groups if g["id"] != id]
        _changed("Ungroup layers", before)
    return state()


@method("group.remove")
def group_remove(id):
    """Remove the group and its layers from the map."""
    with WS.lock:
        before = _snapshot()
        gone = [l for l in WS.layers if l.group == id]
        WS.layers = [l for l in WS.layers if l.group != id]
        WS.groups = [g for g in WS.groups if g["id"] != id]
        after = _snapshot()

        def undo():
            WS.layers = WS.layers + [l for l in gone if l not in WS.layers]
            _restore(before)
        WS.dirty = True
        WS.push_undo("Remove group", undo, lambda: (_restore(after), setattr(WS, "layers", [l for l in WS.layers if l not in gone])))
    return state()


@method("layer.geojson")
def layer_geojson(id):
    l = WS.get(id)
    if not l.geometry:
        return {"type": "FeatureCollection", "features": []}
    return da.to_geojson(WS.read(l))


@method("rest.describe")
def rest_describe(url):
    from . import rest
    return rest.describe(url)


@method("rest.add")
def rest_add(url, mode="features", name=None, layers=None, extent=None):
    """Add from an ArcGIS REST service: features (download), image (live map image) or tiles (cache)."""
    from . import rest
    note = None
    with WS.lock:
        if mode == "features":
            gdf, info, truncated = rest.download_layer(url)
            l = WS.write_vector(gdf, name or info["name"])
            l.is_new = True
            if truncated:
                note = f"Added the first {rest.MAX_FEATURES:,} features; the layer has more."
        else:
            src = rest._clean(url)
            if mode == "tiles":
                src = f"{src}/tile/{{z}}/{{y}}/{{x}}"
            else:
                src = rest.image_url(src, layers)
            l = Layer(WS.new_id(name or "service"), name or "Map service", "tiles", src,
                      crs="EPSG:3857", style={"type": "tiles", "extent": extent, "service": rest._clean(url)}, is_new=True)
            WS.insert(l)
        lid = l.id

        def undo():
            try:
                WS.remove(lid)
            except ToolError:
                pass
        WS.push_undo(f"Add {l.name}", undo, lambda: WS.insert(l))
    return {"added": [l.to_dict()], "note": note, "state": state()}


@method("layer.extent")
def layer_extent(id):
    l = WS.get(id)
    if l.kind == "tiles":
        return (l.style or {}).get("extent")
    if l.kind == "vector":
        g = WS.read(l)
        if g.crs is None or not len(g):
            return None
        b = da.to_display(g).total_bounds
    else:
        info = da.raster_info(l.source)
        if not info.get("crs"):
            return None
        b = da.display_bounds(info["crs"], info["bounds"])
    return [float(x) for x in b]


@method("layer.fields")
def layer_fields(id):
    l = WS.get(id)
    g = WS.read(l)
    out = []
    for c in g.columns:
        if c == g.geometry.name:
            continue
        dt = str(g[c].dtype)
        kind = "number" if dt.startswith(("int", "float", "Int", "Float")) else "date" if "date" in dt else "text"
        out.append({"name": c, "type": kind, "dtype": dt})
    return out


@method("layer.table")
def layer_table(id, offset=0, limit=200, filter="", sort=None, desc=False, selected_only=False, where=None):
    from .tools import query
    l = WS.get(id)
    g = WS.read(l)
    df = g.drop(columns=[g.geometry.name])
    if where:
        df = query(df, where)
    if selected_only:
        sel = WS.selection.get(id, set())
        df = df[df.index.isin(sel)]
    if filter:
        f = filter.lower()
        mask = df.astype(str).apply(lambda col: col.str.lower().str.contains(f, regex=False)).any(axis=1)
        df = df[mask]
    if sort and sort in df.columns:
        df = df.sort_values(sort, ascending=not desc, kind="stable")
    total = len(df)
    page = df.iloc[int(offset):int(offset) + int(limit)]
    rows = [[int(fid)] + [jsonable(v) for v in r] for fid, r in zip(page.index, page.itertuples(index=False))]
    return {"columns": list(df.columns), "rows": rows, "total": total, "count": len(g),
            "selected": sorted(WS.selection.get(id, set()))}


@method("layer.feature")
def layer_feature(id, fid):
    l = WS.get(id)
    g = WS.read(l)
    if int(fid) not in g.index:
        raise ToolError("That feature no longer exists")
    row = g.loc[int(fid)]
    geom = row[g.geometry.name]
    props = {k: jsonable(v) for k, v in row.items() if k != g.geometry.name}
    measures = {}
    if geom is not None:
        from .workspace import area_unit, projected, to_unit
        gp = projected(g.loc[[int(fid)]], WS)
        gg = gp.geometry.iloc[0]
        unit = project.org_settings().get("units", "feet")
        if gg.geom_type.endswith("Polygon"):
            measures["Area"] = f"{area_unit(gg.area, gp.crs, 'acres'):,.2f} acres"
            measures["Perimeter"] = f"{to_unit(gg.length, gp.crs, unit):,.0f} {unit}"
        elif "Line" in gg.geom_type:
            measures["Length"] = f"{to_unit(gg.length, gp.crs, unit):,.0f} {unit}"
        else:
            measures["X, Y"] = f"{gg.x:,.0f}, {gg.y:,.0f}"
        # distance to other line layers (e.g. a creek) is a common question
        for other in WS.layers:
            if other.id != id and other.geometry == "line" and other.visible and other.count and other.count < 50:
                try:
                    o = projected(WS.read(other), WS).to_crs(gp.crs)
                    d = o.distance(gg).min()
                    measures[f"Distance to {other.name}"] = f"{to_unit(d, gp.crs, unit):,.0f} {unit}"
                except Exception:  # noqa: BLE001
                    pass
                break
    return {"layer": l.to_dict(), "fid": int(fid), "properties": props, "measures": measures,
            "geometry": da.to_geojson(g.loc[[int(fid)]])["features"][0]["geometry"] if geom is not None else None}


@method("layer.categories")
def layer_categories(id, field):
    g = WS.read(WS.get(id))
    vc = g[field].astype(str).value_counts().head(64)
    return [{"value": k, "count": int(v)} for k, v in vc.items()]


@method("layer.field_stats")
def layer_field_stats(id, field, method="quantile", classes=5):
    import pandas as pd
    g = WS.read(WS.get(id))
    v = pd.to_numeric(g[field], errors="coerce").dropna()
    if not len(v):
        return None
    return {"min": float(v.min()), "max": float(v.max()), "mean": float(v.mean()), "std": float(v.std() or 0),
            "count": int(len(v)), "method": method, "breaks": da.class_breaks(v.to_numpy(dtype="float64"), method, int(classes))}


# ------------------------------------------------------------------ raster
@method("raster.tile")
def raster_tile(id, z, x, y):
    l = WS.get(id)
    return base64.b64encode(da.render_tile(l.source, l.style, int(z), int(x), int(y))).decode()


@method("raster.terrain")
def raster_terrain(id, z, x, y):
    relative = id.endswith("~rel")  # a 3D surface: heights above the raster's lowest value, 0 around it
    l = WS.get(id[:-4] if relative else id)
    zf = float(l.style.get("z_to_m", 0.3048006096 if "ft" in str(l.crs).lower() or "2277" in str(l.crs) else 1.0))
    low = da.raster_min(l.source) * zf if relative else None
    return base64.b64encode(da.terrain_tile(l.source, int(z), int(x), int(y), zf, low)).decode()


@method("raster.info")
def raster_info(id):
    return da.raster_info(WS.get(id).source)


@method("raster.class_breaks")
def raster_class_breaks(id, method="equal", classes=5, band=1):
    import numpy as np
    import rasterio
    with rasterio.open(WS.get(id).source) as src:
        step = max(1, int(max(src.width, src.height) / 1024))
        a = src.read(int(band), out_shape=(max(1, src.height // step), max(1, src.width // step)), masked=True).compressed().astype("float64")
    a = a[np.isfinite(a)]
    if not a.size:
        return None
    return {"breaks": da.class_breaks(a, method, int(classes)), "min": float(a.min()), "max": float(a.max())}


@method("raster.preview")
def raster_preview(id):
    png, w, h = da.image_preview(WS.get(id).source)
    return {"png": base64.b64encode(png).decode(), "width": w, "height": h}


@method("crs.info")
def crs_info(crs=None):
    """proj4 definition and linear unit of a CRS (the project's by default), for client-side coordinates."""
    from pyproj import CRS
    c = CRS.from_user_input(crs or WS.crs)
    unit = c.axis_info[0].unit_name if c.axis_info else "degree"
    from .crs_catalog import BODIES
    body = WS.world if WS.world in BODIES else "Earth"
    r = BODIES[body]["radius"] if body != "Earth" else None
    return {"crs": crs or WS.crs, "name": c.name, "proj4": c.to_proj4(), "unit": unit, "geographic": c.is_geographic,
            "world": body, "radius": r, "lonlat": f"+proj=longlat +R={r} +no_defs" if r else "EPSG:4326"}


@method("crs.search")
def crs_search(q="", kind="", body=None, bbox=None, limit=200):
    from . import crs_catalog
    return crs_catalog.search(q, kind, body or WS.world, bbox, limit)


@method("crs.details")
def crs_details(code):
    from . import crs_catalog
    return crs_catalog.info(code)


@method("crs.transformations")
def crs_transformations(source, target, bbox=None):
    from . import crs_catalog
    crs_grid_download()
    return crs_catalog.transformations(source, target, bbox)


@method("crs.compound")
def crs_compound(horizontal, vertical):
    from . import crs_catalog
    return crs_catalog.compound(horizontal, vertical)


@method("crs.grid_download")
def crs_grid_download(on=None):
    """Turn PROJ's download of datum grids (cdn.proj.org) on or off; remembered in the user's settings."""
    from . import crs_catalog
    if on is None:
        on = bool(project.org_settings().get("crs", {}).get("grid_download"))
    else:
        project.save_org_settings({"crs": {"grid_download": bool(on)}})
    return crs_catalog.set_grid_download(on)


@method("crs.lists")
def crs_lists():
    c = project.org_settings().get("crs", {})
    return {"favorites": c.get("favorites", []), "recent": c.get("recent", []), "grid_download": bool(c.get("grid_download"))}


@method("crs.remember")
def crs_remember(code, name="", favorite=None):
    """Add a system to recently used (ten kept), and star or unstar it."""
    c = project.org_settings().get("crs", {})
    item = {"code": code, "name": name or code}
    recent = [item] + [x for x in c.get("recent", []) if x.get("code") != code]
    fav = list(c.get("favorites", []))
    if favorite is True and not any(x.get("code") == code for x in fav):
        fav.append(item)
    elif favorite is False:
        fav = [x for x in fav if x.get("code") != code]
    project.save_org_settings({"crs": {"recent": recent[:10], "favorites": fav}})
    return crs_lists()


@method("world.list")
def world_list():
    from .crs_catalog import BODIES
    from . import planets
    return {"world": WS.world, "bodies": [{"name": k, "radius": v["radius"], "geographic": v["geographic"]} for k, v in BODIES.items()],
            "basemaps": planets.listing()}


@method("world.tile")
def world_tile(source, z, x, y):
    from . import planets
    return planets.tile(source, int(z), int(x), int(y))


@method("georef.load_points")
def georef_load_points(id):
    """Control points saved next to a scan as <name>.gcps.json (scan x, scan y, map X, map Y)."""
    l = WS.get(id)
    p = Path(l.source).with_suffix(".gcps.json")
    if not p.exists():
        raise ToolError(f"No control point file next to {Path(l.source).name} ({p.name})")
    data = json.loads(p.read_text())
    return data.get("gcps", data) if isinstance(data, dict) else data


@method("georef.fit")
def georef_fit(gcps, transform="1st order polynomial"):
    from .tools.raster import fit_gcps
    return fit_gcps(gcps, transform)


# --------------------------------------------------------------- selection
@method("select.set")
def select_set(layer, fids, mode="new"):
    with WS.lock:
        cur = set(WS.selection.get(layer, set()))
        f = set(int(x) for x in fids)
        new = f if mode == "new" else cur | f if mode == "add" else cur - f if mode == "remove" else cur ^ f
        WS.selection[layer] = new
        return {"layer": layer, "fids": sorted(new)}


@method("select.all")
def select_all(layer):
    """Select every feature in the layer (that its definition query shows)."""
    with WS.lock:
        WS.selection[layer] = set(int(i) for i in WS.read(layer).index)
        return {"layer": layer, "fids": len(WS.selection[layer])}


@method("select.switch")
def select_switch(layer):
    """Select what isn't selected and unselect what is."""
    with WS.lock:
        cur = WS.selection.get(layer, set())
        WS.selection[layer] = set(int(i) for i in WS.read(layer).index) - cur
        return {"layer": layer, "fids": len(WS.selection[layer])}


@method("select.export")
def select_export(layer, driver, out, name=None, add=True, selected_only=True):
    """Write the selected features of a map layer (or all of it) to a new dataset in any GDAL vector format."""
    import tempfile
    from . import data_access as da2
    l = WS.resolve(layer)
    gdf = WS.read(l)
    if selected_only:
        fids = WS.selection.get(l.id, set())
        if not fids:
            raise ToolError(f"Nothing is selected in {l.name}")
        gdf = gdf.loc[gdf.index.isin(list(fids))]
    if not len(gdf):
        raise ToolError("No features to export")
    tmp = Path(tempfile.mkdtemp(prefix="magis_sel_")) / "selection.gpkg"
    try:
        da2.write_vector(gdf, str(tmp), "selection")
        return catalog_export(f"{tmp}|selection", driver, out, name or slug(l.name), "vector", add)
    finally:
        import shutil
        shutil.rmtree(tmp.parent, ignore_errors=True)


@method("project.set_default_gdb")
def project_set_default_gdb(path=None):
    """Make a GeoPackage or file geodatabase the place tool results and new layers go (None: back to results.gpkg)."""
    with WS.lock:
        if path:
            p = Path(WS.abspath(path))
            if p.suffix.lower() not in (".gpkg", ".gdb"):
                raise ToolError("Pick a GeoPackage (.gpkg) or a file geodatabase (.gdb)")
            if p.suffix.lower() == ".gdb" and not p.is_dir():
                cops.create_item("gdb", str(p.parent), p.name)
            elif p.suffix.lower() == ".gpkg" and not p.exists():
                cops.create_item("gpkg", str(p.parent), p.name)
            WS.default_gdb = str(p)
        else:
            WS.default_gdb = None
        WS.dirty = True
    return state()


@method("catalog.file_types")
def catalog_file_types():
    """Every file extension the bundled GDAL can read, for the Add data dialog."""
    return cops.file_types()


@method("select.extent")
def select_extent(layer=None):
    """Longitude/latitude bounds of the selected features, in one layer or every layer."""
    bs = []
    for lid, fids in list(WS.selection.items()):
        if not fids or (layer and lid != layer):
            continue
        try:
            g = WS.read(lid)
        except Exception:  # noqa: BLE001
            continue
        g = g.loc[g.index.isin(list(fids))]
        if g.crs is None or not len(g):
            continue
        bs.append(da.to_display(g).total_bounds)
    if not bs:
        return None
    return [float(min(b[0] for b in bs)), float(min(b[1] for b in bs)), float(max(b[2] for b in bs)), float(max(b[3] for b in bs))]


@method("select.clear")
def select_clear(layer=None):
    with WS.lock:
        if layer:
            WS.selection.pop(layer, None)
        else:
            WS.selection.clear()
    return True


# ----------------------------------------------------------------- editing
def _layer_tf(lyr, inverse=False):
    """lon/lat <-> the layer's coordinate system (None when the layer has none)."""
    srs = lyr.GetSpatialRef()
    if srs is None:
        return None
    from pyproj import CRS, Transformer
    crs = CRS.from_wkt(srs.ExportToWkt())
    d = da.display_crs(crs)
    return (Transformer.from_crs(crs, d, always_xy=True) if inverse else Transformer.from_crs(d, crs, always_xy=True)).transform


def _fit(lyr, g):
    """An OGR geometry of the layer's type: single/multi parts and Z made to match."""
    from osgeo import ogr
    gt = lyr.GetGeomType()
    flat = ogr.GT_Flatten(gt)
    if flat == ogr.wkbMultiPolygon:
        g = ogr.ForceToMultiPolygon(g)
    elif flat == ogr.wkbMultiLineString:
        g = ogr.ForceToMultiLineString(g)
    elif flat == ogr.wkbMultiPoint:
        g = ogr.ForceToMultiPoint(g)
    elif flat in (ogr.wkbPolygon, ogr.wkbLineString, ogr.wkbPoint) and g.GetGeometryCount() >= 1 and ogr.GT_Flatten(g.GetGeometryType()) != flat:
        if g.GetGeometryCount() > 1:
            raise ToolError("This layer holds single-part features: the result has several parts. Explode it, or save to a multipart layer.")
        g = g.GetGeometryRef(0).Clone()
    if ogr.GT_HasZ(gt):
        g.Set3D(True)
    else:
        g.FlattenTo2D()
    return g


def _ogr_from_lonlat(lyr, geometry: dict):
    """A GeoJSON geometry in lon/lat to an OGR geometry in the layer's coordinate system and type."""
    from osgeo import ogr
    from shapely.geometry import shape
    from shapely import transform as _shp_tf

    def transform(tf, g):
        return _shp_tf(g, tf, interleaved=False)
    g = shape(geometry)
    if g.is_empty:
        raise ToolError("The shape is empty")
    if g.geom_type in ("Polygon", "MultiPolygon") and not g.is_valid:
        g = g.buffer(0)
    tf = _layer_tf(lyr)
    if tf:
        g = transform(tf, g)
    return _fit(lyr, ogr.CreateGeometryFromWkb(g.wkb))


def _shp(f):
    from shapely import wkb
    g = f.GetGeometryRef()
    return wkb.loads(bytes(g.ExportToWkb())) if g is not None else None


def _copy_feature(lyr, src, geom):
    """A new feature with src's attributes and the given OGR geometry. Returns its fid."""
    from osgeo import ogr
    nf = ogr.Feature(lyr.GetLayerDefn())
    nf.SetFrom(src)
    nf.SetFID(-1)
    nf.SetGeometry(_fit(lyr, geom))
    lyr.CreateFeature(nf)
    return int(nf.GetFID())


def _edit(l: Layer, label: str, fids: list[int], change):
    """Snapshot features, apply change(ogr_layer), push undo that restores snapshots."""
    ds, lyr = da.ogr_layer(l.source, l.layer)
    before = {f: da.feature_snapshot(lyr, f) for f in fids}
    result = change(lyr)
    lyr.SyncToDisk()
    ds = None
    after_ids = result if isinstance(result, list) else fids
    ds, lyr = da.ogr_layer(l.source, l.layer, update=False)
    after = {f: da.feature_snapshot(lyr, f) for f in after_ids}
    ds = None
    WS.invalidate(l)
    l.count = len(WS.read(l, use_definition=False))

    def undo():
        for f in set(after) | set(before):
            da.apply_snapshot(l.source, l.layer, f, before.get(f))
        WS.invalidate(l)
        l.count = len(WS.read(l, use_definition=False))

    def redo():
        for f in set(after) | set(before):
            da.apply_snapshot(l.source, l.layer, f, after.get(f))
        WS.invalidate(l)
        l.count = len(WS.read(l, use_definition=False))
    WS.push_undo(label, undo, redo)
    WS.history.append({"id": f"e{len(WS.history)}", "tool": "edit", "title": label, "who": "You", "time": now_iso(),
                       "params": {"layer": l.id, "fids": list(after_ids)}, "outputs": [],
                       "python": f"# {label} on {WS.rel(l.source)}|{l.layer} (interactive edit, fids {list(after_ids)[:10]})",
                       "summary": label})
    return after_ids


@method("edit.attributes")
def edit_attributes(layer, fid, values):
    l = WS.get(layer)

    def ch(lyr):
        f = lyr.GetFeature(int(fid))
        for k, v in values.items():
            i = f.GetFieldIndex(k)
            if i < 0:
                continue
            if v is None or v == "":
                f.SetFieldNull(i)
            else:
                t = f.GetFieldDefnRef(i).GetType()
                from osgeo import ogr
                if t in (ogr.OFTInteger, ogr.OFTInteger64):
                    v = int(float(v))
                elif t == ogr.OFTReal:
                    v = float(v)
                f.SetField(i, v)
        lyr.SetFeature(f)
    with WS.lock:
        _edit(l, f"Edit attributes of {l.name} {fid}", [int(fid)], ch)
    return layer_feature(layer, fid)


@method("edit.geometry")
def edit_geometry(layer, fid, geometry):
    from osgeo import ogr
    l = WS.get(layer)

    def ch(lyr):
        f = lyr.GetFeature(int(fid))
        f.SetGeometry(_ogr_from_lonlat(lyr, geometry))
        lyr.SetFeature(f)
    with WS.lock:
        _edit(l, f"Reshape {l.name} {fid}", [int(fid)], ch)
    return True


@method("edit.add")
def edit_add(layer, geometry, values=None):
    from osgeo import ogr
    l = WS.get(layer)

    def ch(lyr):
        f = ogr.Feature(lyr.GetLayerDefn())
        f.SetGeometry(_ogr_from_lonlat(lyr, geometry))
        for k, v in (values or {}).items():
            i = f.GetFieldIndex(k)
            if i < 0 or v in (None, ""):
                continue
            t = f.GetFieldDefnRef(i).GetType()
            try:
                if t in (ogr.OFTInteger, ogr.OFTInteger64):
                    v = int(float(v))
                elif t == ogr.OFTReal:
                    v = float(v)
            except (TypeError, ValueError):
                raise ToolError(f"{k} needs a number")
            f.SetField(k, v)
        lyr.CreateFeature(f)
        return [int(f.GetFID())]
    with WS.lock:
        ids = _edit(l, f"Add feature to {l.name}", [], ch)
    return {"fid": ids[0]}


@method("edit.delete")
def edit_delete(layer, fids):
    l = WS.get(layer)

    def ch(lyr):
        for f in fids:
            lyr.DeleteFeature(int(f))
        return [int(f) for f in fids]
    with WS.lock:
        _edit(l, f"Delete {len(fids)} feature(s) from {l.name}", [int(f) for f in fids], ch)
        WS.selection[layer] = WS.selection.get(layer, set()) - set(int(f) for f in fids)
    return True


@method("edit.transform")
def edit_transform(layer, fids, op, params):
    """Move, rotate or scale features in the layer's own coordinates: one undo step.

    move: {"from": [lon, lat], "to": [lon, lat]} or {"dx", "dy"} in map units; rotate: {"angle"} degrees clockwise;
    scale: {"factor"}. Rotate and scale turn about "origin" ([lon, lat]) if given, else the centre of the features together.
    """
    from osgeo import ogr
    from shapely import affinity
    from shapely.ops import unary_union
    l = WS.get(layer)
    fids = [int(f) for f in fids]
    if not fids:
        raise ToolError("Select features first")

    def ch(lyr):
        feats = [lyr.GetFeature(f) for f in fids]
        shapes = [_shp(f) for f in feats]
        if op == "move":
            if "from" in params:
                tf = _layer_tf(lyr)
                a = tf(*params["from"]) if tf else params["from"]
                b = tf(*params["to"]) if tf else params["to"]
                dx, dy = b[0] - a[0], b[1] - a[1]
            else:
                dx, dy = float(params.get("dx") or 0), float(params.get("dy") or 0)
            new = [affinity.translate(g, dx, dy) for g in shapes]
        else:
            c = unary_union([g for g in shapes if g is not None]).centroid
            if params.get("origin"):  # the pivot the app showed while dragging, as lon, lat
                from shapely.geometry import Point
                tf = _layer_tf(lyr)
                o = params["origin"]
                c = Point(*(tf(*o) if tf else o))
            if op == "rotate":
                new = [affinity.rotate(g, -float(params.get("angle") or 0), origin=c) for g in shapes]
            elif op == "scale":
                k = float(params.get("factor") or 1)
                if k <= 0:
                    raise ToolError("The scale factor must be above zero")
                new = [affinity.scale(g, k, k, origin=c) for g in shapes]
            else:
                raise ToolError(f"Unknown operation {op}")
        for f, g in zip(feats, new):
            if g is None:
                continue
            f.SetGeometry(_fit(lyr, ogr.CreateGeometryFromWkb(g.wkb)))
            lyr.SetFeature(f)
        return fids
    with WS.lock:
        _edit(l, f"{op.capitalize()} {len(fids)} feature{'s' if len(fids) > 1 else ''} of {l.name}", fids, ch)
    return True


@method("edit.copy")
def edit_copy(layer, fids):
    """Duplicate features with their attributes."""
    l = WS.get(layer)

    def ch(lyr):
        return [_copy_feature(lyr, f, f.GetGeometryRef().Clone()) for f in (lyr.GetFeature(int(x)) for x in fids) if f and f.GetGeometryRef()]
    with WS.lock:
        ids = _edit(l, f"Duplicate {len(fids)} feature(s) of {l.name}", [], ch)
    return {"fids": ids}


@method("edit.merge")
def edit_merge(layer, fids, keep=None):
    """Merge features into one; the kept feature's attributes stay (the first selected, unless keep is given)."""
    from osgeo import ogr
    from shapely.ops import unary_union
    l = WS.get(layer)
    fids = [int(f) for f in fids]
    if len(fids) < 2:
        raise ToolError("Select two or more features of the same layer to merge")
    keep = int(keep) if keep is not None else fids[0]

    def ch(lyr):
        shapes = [_shp(lyr.GetFeature(f)) for f in fids]
        u = unary_union([g for g in shapes if g is not None])
        if u.geom_type in ("MultiLineString", "LineString"):
            from shapely.ops import linemerge
            u = linemerge(u) if u.geom_type == "MultiLineString" else u
        f = lyr.GetFeature(keep)
        f.SetGeometry(_fit(lyr, ogr.CreateGeometryFromWkb(u.wkb)))
        lyr.SetFeature(f)
        for x in fids:
            if x != keep:
                lyr.DeleteFeature(x)
        return fids
    with WS.lock:
        _edit(l, f"Merge {len(fids)} features of {l.name}", fids, ch)
        WS.selection[layer] = {keep}
    return {"fid": keep}


@method("edit.explode")
def edit_explode(layer, fids):
    """Make each part of a multipart feature its own feature (same attributes)."""
    from osgeo import ogr
    l = WS.get(layer)
    fids = [int(f) for f in fids]

    def ch(lyr):
        out = list(fids)
        for fid in fids:
            f = lyr.GetFeature(fid)
            g = f.GetGeometryRef() if f else None
            if g is None or g.GetGeometryCount() < 2 or ogr.GT_Flatten(g.GetGeometryType()) in (ogr.wkbPolygon, ogr.wkbLineString):
                continue
            parts = [g.GetGeometryRef(i).Clone() for i in range(g.GetGeometryCount())]
            f.SetGeometry(_fit(lyr, parts[0]))
            lyr.SetFeature(f)
            out += [_copy_feature(lyr, f, p) for p in parts[1:]]
        if len(out) == len(fids):
            raise ToolError("None of the selected features has more than one part")
        return out
    with WS.lock:
        ids = _edit(l, f"Explode features of {l.name}", fids, ch)
        WS.selection[layer] = set(ids)
    return {"fids": ids}


@method("edit.split")
def edit_split(layer, fids, line):
    """Split lines or polygons where a drawn line (lon/lat) crosses them. Each piece keeps the attributes."""
    from osgeo import ogr
    from shapely.geometry import LineString
    from shapely import transform as _shp_tf
    from shapely.ops import split

    def transform(tf, g):
        return _shp_tf(g, tf, interleaved=False)
    l = WS.get(layer)
    fids = [int(f) for f in fids]
    if len(line) < 2:
        raise ToolError("Draw a line across the features to split them")

    def ch(lyr):
        tf = _layer_tf(lyr)
        cutter = LineString(line)
        if tf:
            cutter = transform(tf, cutter)
        out = list(fids)
        for fid in fids:
            f = lyr.GetFeature(fid)
            g = _shp(f) if f else None
            if g is None or g.geom_type.endswith("Point"):
                continue
            pieces = list(split(g, cutter).geoms)
            if len(pieces) < 2:
                continue
            f.SetGeometry(_fit(lyr, ogr.CreateGeometryFromWkb(pieces[0].wkb)))
            lyr.SetFeature(f)
            out += [_copy_feature(lyr, f, ogr.CreateGeometryFromWkb(p.wkb)) for p in pieces[1:]]
        if len(out) == len(fids):
            raise ToolError("The line doesn't cross the selected features")
        return out
    with WS.lock:
        ids = _edit(l, f"Split features of {l.name}", fids, ch)
        WS.selection[layer] = set(ids)
    return {"fids": ids}


# The attribute fields COGO lines carry, one feature per course (the names survey software uses; Side is R or L for curves).
COGO_FIELDS = [("Direction", "text"), ("Distance", "real"), ("Radius", "real"), ("ArcLength", "real"), ("Delta", "text"), ("Side", "text"), ("Course", "int")]


@method("cogo.ensure_fields")
def cogo_ensure_fields(layer):
    """Add any COGO fields the layer lacks (names matched without regard to case). Returns the ones added."""
    from osgeo import ogr
    l = WS.get(layer)
    types = {"text": ogr.OFTString, "real": ogr.OFTReal, "int": ogr.OFTInteger}
    added = []
    with WS.lock:
        ds, lyr = da.ogr_layer(l.source, l.layer)
        defn = lyr.GetLayerDefn()
        have = {defn.GetFieldDefn(i).GetName().lower() for i in range(defn.GetFieldCount())}
        for name, t in COGO_FIELDS:
            if name.lower() in have:
                continue
            fd = ogr.FieldDefn(name, types[t])
            if t == "text":
                fd.SetWidth(40)
            if lyr.CreateField(fd) != 0:
                raise ToolError(f"Couldn't add the field {name} to {l.name}")
            added.append(name)
        lyr.SyncToDisk()
        ds = None
        if added:
            WS.invalidate(l)
            WS.dirty = True
    return {"added": added, "fields": [n for n, _ in COGO_FIELDS], "state": state()}


@method("edit.capabilities")
def edit_capabilities(layer):
    """Whether a layer can be edited here, and why not."""
    l = WS.get(layer)
    if l.kind != "vector" or not l.geometry:
        return {"editable": False, "why": "Only feature layers with shapes can be edited"}
    try:
        ds, lyr = da.ogr_layer(l.source, l.layer)
        from osgeo import ogr
        ok = lyr.TestCapability(ogr.OLCSequentialWrite) and lyr.TestCapability(ogr.OLCRandomWrite)
        gt = ogr.GeometryTypeToName(lyr.GetGeomType())
        ds = None
    except Exception as e:  # noqa: BLE001
        return {"editable": False, "why": str(e)}
    return {"editable": bool(ok), "why": "" if ok else f"{da._safe(l.source)} is read-only here. Export it to a GeoPackage to edit it.",
            "geometry_type": gt}


# ------------------------------------------------------------------- tools
@method("tools.list")
def tools_list():
    return registry.by_category()


@method("tools.run")
def tools_run(name, params=None, who="You", background=None):
    load_all()
    t = TOOLS.get(name)
    if t is None:
        raise ToolError(f"No tool named {name}")
    if background or (background is None and t.background):
        return {"job": runner.start_job(WS, name, params or {}, who)}
    job = {"id": f"j{int(time.time() * 1000) % 10**8}", "tool": name, "label": t.label, "who": who, "status": "running",
           "progress": 0, "message": "", "started": now_iso(), "cancel": False}
    WS.jobs[job["id"]] = job
    try:
        res = runner.run_tool(WS, name, params or {}, who, None)
        job.update(status="done", progress=100, message=res["summary"], finished=now_iso())
        res["state"] = state()
        return res
    except Exception as e:
        job.update(status="failed", error=str(e), message=str(e), finished=now_iso())
        raise


@method("jobs.list")
def jobs_list():
    return [runner.public_job(j) for j in sorted(WS.jobs.values(), key=lambda j: j["started"], reverse=True)]


@method("jobs.cancel")
def jobs_cancel(id):
    j = WS.jobs.get(id)
    if j and j["status"] == "running":
        j["cancel"] = True
    return True


@method("history.list")
def history_list():
    return WS.history


@method("history.python")
def history_python():
    return runner.session_python(WS)


@method("history.save")
def history_save(path=None):
    """Write the session's History as a Python script (default: the project's scripts folder)."""
    if not path:
        d = Path(WS.home) / "scripts"
        d.mkdir(parents=True, exist_ok=True)
        path = str(d / (re.sub(r"[^\w\- ]", "", WS.name).strip().replace(" ", "_").lower() + "_session.py"))
    Path(path).write_text(runner.session_python(WS), encoding="utf-8")
    return {"path": path}


@method("undo")
def undo():
    with WS.lock:
        label = WS.undo()
    return {"undone": label, "state": state()}


@method("redo")
def redo():
    with WS.lock:
        label = WS.redo()
    return {"redone": label, "state": state()}


# ----------------------------------------------------------------- catalog
@method("catalog.roots")
def catalog_roots():
    from . import pipelines
    def title(n):  # folder names show capitalized (samples -> Samples), the path stays as it is
        return n[:1].upper() + n[1:]
    folders = [{"id": f, "name": title(Path(f).name or f), "type": "folder", "children": True, "root": "folder",
                "info": f"Project folder · {f}" if f == WS.home else f} for f in WS.folders]
    # every folder connection under one heading, the project folder first
    folders.sort(key=lambda r: r["id"] != WS.home)
    ms = maps.state(WS)
    roots = [
        {"id": "project:maps", "name": "Maps", "type": "folder", "children": True, "root": "maps",
         "kids": [{"id": "map:" + m["id"], "name": m["name"], "type": "map", "open": m["open"],
                   "info": ("Open · " if m["open"] else "") + f"{m['layers']} layer{'s' if m['layers'] != 1 else ''}"} for m in ms["maps"]]},
        {"id": "project:layouts", "name": "Layouts", "type": "folder", "children": True, "root": "layouts",
         "kids": [{"id": "layout:" + l["id"], "name": l["name"], "type": "layout", "open": l["open"],
                   "info": ("Open · " if l["open"] else "") + (f"Shows {l['map_name']}" if l["map_name"] else "")} for l in ms["layouts"]]},
        {"id": "project:pipelines", "name": "Pipelines", "type": "folder", "children": True, "root": "pipelines",
         "kids": [{"id": "pipeline:" + p["id"], "name": p["name"], "type": "pipe",
                   "info": f"{len(p.get('steps') or [])} steps · " + pipelines.describe_schedule(p.get("schedule") or {}) + (" · by the agent" if p.get("created_by") == "Agent" else "")}
                  for p in WS.pipelines]},
        {"id": "connections:folders", "name": "Folders", "type": "folder", "children": True, "root": "folders", "kids": folders},
    ]
    roots.append({"id": "connections:databases", "name": "Databases", "type": "folder", "children": True, "root": "databases"})
    roots.append({"id": "connections:servers", "name": "Servers", "type": "folder", "children": True, "root": "servers"})
    for name, sub, typ in (("Toolboxes", "toolboxes", "tbx"), ("Styles", "styles", "style"), ("Locators", "locators", "loc")):
        roots.append({"id": str(Path(WS.home) / sub), "name": name, "type": "folder", "children": True, "root": sub})
    return roots


@method("catalog.children")
def catalog_children(path):
    if path in ("connections:folders", "project:maps", "project:layouts", "project:pipelines"):
        return next(r["kids"] for r in catalog_roots() if r["id"] == path)
    if path == "connections:databases":
        return _file_databases() + [{"id": c["connection"], "name": c["name"], "type": "db", "children": True, "info": c.get("info", "")}
                                    for c in WS.connections if c.get("kind") == "database"]
    if path == "connections:servers":
        return [{"id": c["url"], "name": c["name"], "type": "srv", "info": c.get("info", ""), "service": c.get("service")}
                for c in WS.connections if c.get("kind") == "server"]
    if path.startswith(("PG:", "MSSQL:")) or path.upper().startswith(("WFS:", "OAPIF:")):
        return [{"id": f"{path}|{n}", "name": n, "type": k or "table"} for n, k in da.vector_layers_typed(path)]
    p = Path(path)
    if not p.exists():
        return []
    return da.catalog_children(path)


FILE_DB_TYPES = {".gpkg": "gpkg", ".gdb": "gdb", ".sqlite": "sqlite", ".db": "sqlite"}


def _file_databases() -> list[dict]:
    """The project's file databases for the Catalog's Databases: where results go, then the ones added or made."""
    out, seen = [], set()

    def add(path: str, info: str, listed: bool):
        p = Path(WS.abspath(path))
        key = str(p).lower()
        if key in seen:
            return
        seen.add(key)
        there = p.is_dir() if p.suffix.lower() == ".gdb" else p.is_file()
        out.append({"id": str(p), "name": p.name, "type": FILE_DB_TYPES.get(p.suffix.lower(), "gpkg"), "children": there,
                    "info": info if there else "Not found: it was moved or deleted", "listed": listed})
    res = WS.results_gpkg
    if WS.default_gdb or Path(res).exists():
        add(res, "Tool results and new layers go here", any(c.get("kind") == "filedb" and Path(WS.abspath(c["path"])) == Path(res)
                                                            for c in WS.connections))
    for c in WS.connections:
        if c.get("kind") == "filedb":
            add(c["path"], "", True)
    return out


def _list_file_db(path: str) -> None:
    p = Path(WS.abspath(path))
    if p.suffix.lower() not in FILE_DB_TYPES:
        raise ToolError("Pick a GeoPackage (.gpkg), file geodatabase (.gdb) or SpatiaLite/SQLite database")
    if not any(c.get("kind") == "filedb" and Path(WS.abspath(c["path"])) == p for c in WS.connections):
        WS.connections.append({"kind": "filedb", "name": p.name, "path": WS.rel(str(p))})
        WS.dirty = True


@method("catalog.add_file_database")
def catalog_add_file_database(path):
    """List an existing GeoPackage, file geodatabase or SpatiaLite database under Databases."""
    p = Path(WS.abspath(path))
    if not (p.is_dir() if p.suffix.lower() == ".gdb" else p.is_file()):
        raise ToolError(f"{p.name} was not found")
    _list_file_db(str(p))
    return catalog_roots()


@method("catalog.describe")
def catalog_describe(ref):
    return da.describe(ref)


@method("catalog.add_folder")
def catalog_add_folder(path):
    p = str(Path(path).resolve())
    if not Path(p).is_dir():
        raise ToolError(f"{path} is not a folder")
    if p not in WS.folders:
        WS.folders.append(p)
        WS.dirty = True
    return catalog_roots()


@method("catalog.add_connection")
def catalog_add_connection(kind, name, connection=None, url=None, service=None, engine=None, params=None, password_env=None):
    """Add a database or a server. A database is a GDAL connection string, or built from the form (engine + params).
    The password is never stored: password_env names the environment variable that holds it."""
    if kind == "database":
        if engine:
            connection = cops.connection_string(engine, params or {})
        if re.search(r"password\s*=|PWD=", connection or "", re.I):
            raise ToolError("Leave the password out: name an environment variable that holds it instead")
        if password_env and not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", password_env):
            raise ToolError("The password variable should be a name such as PGPASSWORD_GIS")
        t = cops.test_connection(cops.with_password(connection, password_env))
        if any(c.get("connection") == connection for c in WS.connections):
            raise ToolError(f"{name} is already in the Catalog")
        WS.connections.append({"kind": "database", "name": name, "connection": connection, "info": f"{t['tables']} tables",
                               "engine": engine or ("postgis" if connection.startswith("PG:") else "mssql" if connection.startswith("MSSQL:") else "other"),
                               **({"password_env": password_env} if password_env else {})})
    else:
        WS.connections.append({"kind": "server", "name": name, "url": url, "service": service or "xyz", "info": service or ""})
    WS.dirty = True
    return catalog_roots()


@method("catalog.drivers")
def catalog_drivers():
    return cops.drivers()


@method("catalog.create")
def catalog_create(kind, parent, name):
    """New folder, file geodatabase, GeoPackage or SpatiaLite database. A new database is listed under Databases too."""
    out = cops.create_item(kind, WS.abspath(parent), name)
    if kind != "folder":
        _list_file_db(out["path"])
    return out


@method("catalog.new_feature_class")
def catalog_new_feature_class(workspace, name, geometry, crs=None, fields=None, driver=None, has_z=False,
                              feature_dataset=None, add=True):
    ws = workspace if workspace.startswith(("PG:", "MSSQL:")) else WS.abspath(workspace)
    with WS.lock:
        r = cops.new_feature_class(ws, name, geometry, crs or WS.crs, fields, driver, has_z, feature_dataset)
        if add and geometry != "table":
            added = WS.add_data(r["path"], r["layer"], name=name.strip())
            WS.dirty = True
            r["layer_id"] = added[0].id if isinstance(added, list) and added else WS.layers[0].id
    return {**r, "state": state()}


@method("catalog.new_feature_dataset")
def catalog_new_feature_dataset(gdb, name, crs=None, first=None, add=True):
    with WS.lock:
        r = cops.new_feature_dataset(WS.abspath(gdb), name, crs or WS.crs, first or {})
        if add:
            WS.add_data(r["path"], r["layer"])
            WS.dirty = True
            r["layer_id"] = WS.layers[0].id
    return {**r, "state": state()}


def _uses(path, layer=None):
    return [l for l in WS.layers if l.source == path and (layer is None or (l.layer or None) == layer)] + \
           [l for l in WS.layers if layer is None and l.source.startswith(path.rstrip("\\/") + os.sep)]


@method("catalog.rename")
def catalog_rename(ref, name):
    path, _, layer = ref.partition("|")
    with WS.lock:
        r = cops.rename(ref, name)
        for l in _uses(path, layer or None):
            if layer:
                l.layer = r["layer"]
            else:
                l.source = r["path"] + l.source[len(path):] if l.source != path else r["path"]
            WS.invalidate(l)
            WS.dirty = True
    return {**r, "state": state()}


@method("catalog.delete")
def catalog_delete(ref):
    path, _, layer = ref.partition("|")
    used = _uses(path, layer or None)
    if used:
        raise ToolError(f"{used[0].name} is on the map. Remove it from the map first.")
    if not layer and path in WS.folders:
        raise ToolError("This is a folder connection: remove the connection instead")
    return cops.delete(ref)


@method("catalog.reveal")
def catalog_reveal(path):
    return cops.reveal(path)


@method("app.about")
def app_about():
    """Version and license files. Installed, they sit beside engine/ in the app folder; in the repository, at its root."""
    from . import __version__
    here = Path(__file__).resolve().parent
    files = {}
    for name in ("LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md"):
        for d in (here.parent.parent, here.parent):
            if (d / name).exists():
                files[name] = str(d / name)
                break
    import osgeo
    return {"version": __version__, "license": "Apache-2.0", "files": files, "gdal": osgeo.__version__}


@method("catalog.export")
def catalog_export(ref, driver, out, name=None, kind="vector", add=False):
    o = out if out.startswith(("PG:", "MSSQL:")) else WS.abspath(out)
    r = cops.export(ref, driver, o, name, kind)
    if add:
        with WS.lock:
            WS.add_data(r["path"], r.get("layer"))
            WS.dirty = True
        r["state"] = state()
    return r


@method("catalog.import")
def catalog_import(workspace, refs):
    ws = workspace if workspace.startswith(("PG:", "MSSQL:")) else WS.abspath(workspace)
    return cops.import_into(ws, [r if r.startswith(("PG:", "MSSQL:")) else WS.abspath(r.split("|")[0]) + (("|" + r.split("|", 1)[1]) if "|" in r else "") for r in refs])


@method("catalog.remove_connection")
def catalog_remove_connection(id):
    """Remove a folder, database or server connection from the project (the data itself is untouched)."""
    if id in WS.folders:
        if id == WS.home:
            raise ToolError("The project folder can't be removed")
        WS.folders.remove(id)
    else:
        before = len(WS.connections)
        gone = lambda c: (c.get("connection") == id or c.get("url") == id  # noqa: E731
                          or (c.get("kind") == "filedb" and Path(WS.abspath(c["path"])) == Path(WS.abspath(id))))
        WS.connections[:] = [c for c in WS.connections if not gone(c)]
        if len(WS.connections) == before:
            raise ToolError("That connection was not found")
    WS.dirty = True
    return catalog_roots()


@method("catalog.test_connection")
def catalog_test_connection(engine, params, password_env=None):
    conn = cops.connection_string(engine, params)
    return {"connection": conn, **cops.test_connection(cops.with_password(conn, password_env))}


@method("grass.status")
def grass_status():
    return grass.status()


@method("catalog.new_item")
def catalog_new_item(kind, path):
    tool = {"gpkg": "create_geopackage", "gdb": "create_file_geodatabase"}[kind]
    return runner.run_tool(WS, tool, {"path": path}, "You")


# --------------------------------------------------------------- assistant
@method("assistant.plan")
def assistant_plan(question="", conversation=0, followup=False, failed=None):
    """failed: {"step": n, "error": text} when a step of the last plan failed and the agent should fix it."""
    return assistant.plan(WS, question, conversation, followup, failed)


@method("assistant.run")
def assistant_run(steps, conversation=0):
    from . import mcp_client
    outputs: list[list[str]] = []
    results, notes = [], []
    for i, s in enumerate(steps):
        WS.notify("plan.step", {"index": i, "status": "running"})
        try:
            params = assistant.resolve_refs(s.get("params", {}), outputs)
            if s["tool"].startswith("mcp__"):
                r = _run_mcp_step(mcp_client, s, params)
            else:
                r = runner.run_tool(WS, s["tool"], params, "Agent")
        except Exception as e:  # noqa: BLE001
            WS.notify("plan.step", {"index": i, "status": "failed", "error": str(e)})
            assistant.record_results(conversation, notes + [f"step {i + 1} failed: {e}"])
            return {"results": results, "failed": i, "error": str(e), "state": state()}
        outputs.append([o["id"] for o in r.get("outputs") or []])
        results.append(r)
        notes.append(f"step {i + 1}: {r.get('summary', '')}" + "".join(f" ({assistant.describe_output(WS, o)})" for o in outputs[-1][:3]))
        WS.notify("plan.step", {"index": i, "status": "done", "summary": r.get("summary", "")})
    assistant.record_results(conversation, notes)
    return {"results": results, "state": state()}


def _run_mcp_step(mcp_client, s, params):
    res = mcp_client.run(s["tool"], params)
    text = res["text"] or (json.dumps(res["structured"]) if res["structured"] is not None else "")
    out = {"tool": s["tool"], "label": s.get("label") or res["tool"], "summary": "", "outputs": [], "messages": [],
           "external": True, "text": text[:20000]}
    gj = res["structured"] if isinstance(res["structured"], dict) else None
    if gj is None:
        try:
            gj = json.loads(text)
        except ValueError:
            gj = None
    if isinstance(gj, dict) and gj.get("type") in ("FeatureCollection", "Feature"):
        folder = Path(WS.home) / "results"
        folder.mkdir(parents=True, exist_ok=True)
        name = re.sub(r"[^\w-]+", "_", res["tool"])[:40]
        n = 1
        while (folder / f"{name}_{n}.geojson").exists():
            n += 1
        path = folder / f"{name}_{n}.geojson"
        path.write_text(json.dumps(gj if gj["type"] == "FeatureCollection" else {"type": "FeatureCollection", "features": [gj]}))
        added = layer_add(str(path), name=f"{res['server']} · {res['tool']}")["added"]
        out["outputs"] = [{"id": a["id"], "name": a["name"]} if isinstance(a, dict) else {"id": a, "name": a} for a in added]
        out["summary"] = f"{res['server']} returned {len(gj.get('features', [gj]))} features as a new layer"
    else:
        first = text.strip().splitlines()[0] if text.strip() else "done"
        out["summary"] = f"{res['server']}: {first[:200]}"
    return out


@method("agent.models")
def agent_models(provider, config=None):
    return assistant.list_models(provider, config or project.org_settings()["ai"].get(provider) or {})


def _probe(url: str, timeout=0.6) -> dict | None:
    import urllib.request
    try:
        with urllib.request.urlopen(url, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8", "replace"))
    except Exception:  # noqa: BLE001
        return None


@method("agent.detect")
def agent_detect():
    """What's already on this computer: saved or environment keys, a Claude sign-in, local model servers."""
    from . import providers, secrets_store
    keys = {}
    for pid in providers.PASTE_KEY:
        src = secrets_store.source(pid, providers.key_env(pid))
        if src:
            keys[pid] = src
    if "anthropic" not in keys and assistant.claude_ready():
        keys["anthropic"] = "signin"
    local = {}
    o = _probe("http://localhost:11434/api/tags")
    if o is not None:
        local["ollama"] = sorted(m.get("name", "") for m in o.get("models", []) if m.get("name"))
    for pid, url in (("lmstudio", "http://localhost:1234/v1/models"), ("llamacpp", "http://localhost:8080/v1/models")):
        o = _probe(url)
        if o is not None:
            local[pid] = sorted(m.get("id", "") for m in (o.get("data") or []) if m.get("id"))
    return {"keys": keys, "local": local, "can_remember": secrets_store.can_remember(), "store": secrets_store.store_name()}


@method("agent.connect")
def agent_connect(provider, key="", remember=False, model="", config=None):
    """Connect a model in one step: keep the pasted key, check it by listing models, and make it the agent's model."""
    from . import providers, secrets_store
    if provider not in providers.PRESETS:
        raise ToolError("Unknown model provider")
    remembered = False
    old = secrets_store._SESSION.get(provider)
    if key.strip():
        if provider not in providers.PASTE_KEY:
            raise ToolError("This connection doesn't use a pasted key")
        secrets_store._SESSION[provider] = key.strip()
    pol = project.org_settings()["ai"]
    cfg = {**(pol.get(provider) or {}), **(config or {})}
    try:
        models = assistant.list_models(provider, cfg) if providers.kind_of(provider) != "rules" else []
    except ToolError:
        if key.strip():  # a bad key isn't kept
            if old is None:
                secrets_store._SESSION.pop(provider, None)
            else:
                secrets_store._SESSION[provider] = old
        raise
    if key.strip() and remember:
        remembered = secrets_store.set_key(provider, key, remember=True)
    pick = model or cfg.get("model") or ""
    if models and pick not in models:
        prefer = {"anthropic": ["claude-opus-5-5", "claude-sonnet-5-5"], "openai_platform": ["gpt-5", "gpt-4.1"],
                  "gemini": ["gemini-2.5-pro", "gemini-2.5-flash"]}.get(provider, [])
        pick = next((m for p in prefer for m in models if m == p or m.endswith("/" + p)), "") or (pick if not models else models[0])
    ai = dict(pol)
    ai["provider"] = provider
    ai[provider] = {**cfg, **({"model": pick} if pick else {})}
    ai[provider].pop("api_key", None)
    org = project.save_org_settings({"ai": ai})
    project.audit("agent.connect", {"provider": provider, "model": pick, "remembered": remembered})
    return {"models": models, "model": pick, "remembered": remembered, "org": org}


@method("agent.forget_key")
def agent_forget_key(provider):
    from . import secrets_store
    secrets_store.forget(provider)
    return True


# Place search through OpenStreetMap's Nominatim, under its usage policy: the app names itself, asks at
# most once a second, only when the user presses Enter (never as they type), and repeats no question it
# has just asked. The search box shows "Search by OpenStreetMap Nominatim".
NOMINATIM = "https://nominatim.openstreetmap.org/search"
_PLACES: dict = {}
_PLACES_LOCK = threading.Lock()
_PLACES_LAST = [0.0]


@method("places.search")
def places_search(q, limit=8):
    """Look up a place name or address; the answers are Nominatim's own (jsonv2 with outlines)."""
    import urllib.parse
    import urllib.request
    q = " ".join(str(q or "").split())[:200]
    if not q:
        return []
    key = (q.lower(), int(limit))
    if key in _PLACES:
        return _PLACES[key]
    params = {"format": "jsonv2", "addressdetails": 1, "polygon_geojson": 1, "polygon_threshold": 0.01,
              "limit": max(1, min(int(limit), 10)), "q": q}
    req = urllib.request.Request(NOMINATIM + "?" + urllib.parse.urlencode(params), headers={
        "User-Agent": f"Magis-Desktop/{__version__}", "Accept": "application/json"})
    with _PLACES_LOCK:  # one request a second at most
        wait = _PLACES_LAST[0] + 1.05 - time.monotonic()
        if wait > 0:
            time.sleep(wait)
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                out = json.loads(r.read().decode("utf-8", "replace"))
        except OSError as e:
            raise ToolError("Can't reach the place search. Check the internet connection.") from e
        finally:
            _PLACES_LAST[0] = time.monotonic()
    if len(_PLACES) > 200:
        _PLACES.clear()
    _PLACES[key] = out
    return out


@method("agent.mcp_test")
def agent_mcp_test(server):
    from . import mcp_client
    return mcp_client.test(server)


@method("agent.providers")
def agent_providers():
    from . import providers
    from .registry import TOOLS, load_all
    load_all()
    cats = sorted({t.category for t in TOOLS.values()})
    return {"providers": assistant.PROVIDERS, "presets": providers.public_presets(), "claude_ready": assistant.claude_ready(),
            "tool_categories": [{"name": c, "count": sum(1 for t in TOOLS.values() if t.category == c),
                                 "writes": sum(1 for t in TOOLS.values() if t.category == c and t.writes)} for c in cats]}


@method("assistant.reset")
def assistant_reset(conversation=0):
    assistant.CONVERSATIONS.pop(conversation, None)
    return True


# ----------------------------------------------------------------- layout
@method("layout.export")
def layout_export(image, format="PDF", dpi=300, path=None, title="Layout"):
    """Write a rendered layout image (PNG base64 from the app) as PDF, PNG, SVG, TIFF or JPEG."""
    import io
    from PIL import Image
    raw = base64.b64decode(image.split(",", 1)[-1])
    img = Image.open(io.BytesIO(raw)).convert("RGB")
    fmt = format.upper()
    ext = {"PDF": ".pdf", "PNG": ".png", "SVG": ".svg", "TIFF": ".tif", "JPEG": ".jpg"}[fmt]
    if not path:
        d = Path(WS.home) / "layouts"
        d.mkdir(parents=True, exist_ok=True)
        path = str(d / (title.replace("/", "-")[:60] + ext))
    path = str(Path(path).with_suffix(ext))
    if fmt == "PDF":
        img.save(path, "PDF", resolution=float(dpi))
    elif fmt == "SVG":
        w, h = img.size
        b64 = base64.b64encode(raw).decode()
        Path(path).write_text(f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" '
                              f'width="{w * 72 / dpi:.1f}pt" height="{h * 72 / dpi:.1f}pt" viewBox="0 0 {w} {h}">'
                              f'<title>{title}</title><image width="{w}" height="{h}" xlink:href="data:image/png;base64,{b64}"/></svg>')
    elif fmt == "TIFF":
        img.save(path, "TIFF", dpi=(dpi, dpi), compression="tiff_deflate")
    elif fmt == "JPEG":
        img.save(path, "JPEG", dpi=(dpi, dpi), quality=92)
    else:
        img.save(path, "PNG", dpi=(dpi, dpi))
    return {"path": path, "size_kb": round(os.path.getsize(path) / 1024, 1)}


# ---------------------------------------------------------- settings and sharing
@method("org.get")
def org_get():
    o = project.org_settings()
    o["claude_ready"] = assistant.claude_ready()
    o["audit_entries"] = 0
    f = project.CONFIG_DIR / "audit.log"
    if f.exists():
        with open(f, encoding="utf-8") as fh:
            o["audit_entries"] = sum(1 for _ in fh)
    return o


@method("org.set")
def org_set(patch):
    return project.save_org_settings(patch)


@method("org.audit")
def org_audit(limit=50):
    f = project.CONFIG_DIR / "audit.log"
    if not f.exists():
        return []
    lines = f.read_text(encoding="utf-8").splitlines()[-limit:]
    return [json.loads(x) for x in reversed(lines)]


# ---------------------------------------------------------- Magis Enterprise
@method("portal.status")
def portal_status():
    from . import portal
    return portal.status()


@method("portal.sign_in")
def portal_sign_in(url, username, password):
    from . import portal
    return portal.sign_in(url, username, password)


@method("portal.github_connect")
def portal_github_connect(repo, token="", token_env=""):
    from . import portal
    return portal.connect_github(repo, token, token_env)


@method("portal.github_setup")
def portal_github_setup(org_name=""):
    from . import portal
    return portal.setup_site(org_name)


@method("portal.sign_out")
def portal_sign_out():
    from . import portal
    return portal.sign_out()


@method("portal.items")
def portal_items(type=None, q=None, mine=False):
    from . import portal
    return portal.items(type, q, mine)


@method("portal.publish_layer")
def portal_publish_layer(id, title=None, access="private", summary="", tags=None):
    from . import portal
    return portal.publish_layer(WS, id, title, access, summary, tags)


@method("portal.publish_map")
def portal_publish_map(title, access="private", summary="", tags=None, layers=None, view=None, map_item=None):
    from . import portal
    with WS.lock:
        if view:
            WS.view = view
    return portal.publish_map(WS, title, access, summary, tags, layers, view, map_item)


@method("portal.open")
def portal_open(link):
    """Open a portal page in the default browser: only pages of the portal you're signed in to."""
    import webbrowser
    from . import portal
    st = portal.status()
    base = (st.get("pages") or "").rstrip("/") if st.get("kind") == "github" else st["url"]
    if not base or not str(link).startswith(base + "/"):
        raise ToolError("Only links to your Magis Enterprise portal open from here.")
    webbrowser.open(str(link))
    return {"ok": True}


@method("portal.add")
def portal_add(item):
    from . import portal
    with WS.lock:
        r = portal.add_item(WS, item)
        ids = [l["id"] for l in r["added"]]
        if ids:
            def undo():
                for i in ids:
                    try:
                        WS.remove(i)
                    except ToolError:
                        pass
            WS.push_undo(f"Add {r['title']} from the portal", undo)
    return {**r, "state": state()}


# ---------------------------------------------------------- teams
@method("team.spaces")
def team_spaces():
    from . import teams
    return teams.spaces()


@method("team.add_folder")
def team_add_folder(path, name=""):
    from . import teams
    return teams.add_folder(path, name)


@method("team.remove_folder")
def team_remove_folder(path):
    from . import teams
    teams.remove_folder(path)
    return teams.spaces()


@method("team.projects")
def team_projects(kind, id=None, team=None):
    from . import teams
    s = teams.space(kind, id)
    return s.projects(team) if kind == "enterprise" else s.projects()


@method("team.versions")
def team_versions(kind, id=None, project_id=None):
    from . import teams
    return teams.space(kind, id).versions(project_id)


@method("team.activity")
def team_activity(kind, id=None):
    from . import teams
    return teams.space(kind, id).activity()


@method("team.teams")
def team_teams():
    from . import teams
    return teams.EnterpriseSpace().teams()


@method("team.users")
def team_users():
    from . import teams
    return teams.EnterpriseSpace().users()


@method("team.create_team")
def team_create_team(name, members=None):
    from . import teams
    return teams.EnterpriseSpace().create_team(name, members or [])


@method("team.share")
def team_share(kind, id=None, title="", note="", teams_=None, access="private", **kw):
    from . import teams
    with WS.lock:
        p = teams.share(WS, kind, id, title, note, kw.get("teams", teams_), access)
    return {"project": p, "state": state()}


@method("team.open")
def team_open(kind, id=None, project_id=None, edit=False, version=None, take_over=False):
    """Open a team project. Returns busy (who is editing) instead of failing when someone else is."""
    from . import teams
    with WS.lock:
        teams.release_quietly(WS)
        try:
            r = teams.open_project(WS, kind, id, project_id, bool(edit), version, bool(take_over))
        except teams.Busy as e:
            return {"busy": e.editing, "message": str(e)}
    return {**r, "state": state()}


@method("team.share_changes")
def team_share_changes(note=""):
    from . import teams
    with WS.lock:
        p = teams.share_changes(WS, note)
    return {"project": p, "state": state()}


@method("team.status")
def team_status():
    from . import teams
    if not WS.team:
        return {"team": None}
    return teams.status(WS)


@method("team.done")
def team_done():
    from . import teams
    with WS.lock:
        teams.done(WS)
    return state()


@method("team.remove")
def team_remove(kind, id=None, project_id=None):
    from . import teams
    teams.space(kind, id).remove(project_id)
    project.audit("teams.remove", {"project": project_id})
    return {"ok": True}


@method("share.publish")
def share_publish(audience="organization"):
    """Package the project into the organization's portal folder."""
    folder = project.org_settings()["portal"].get("folder")
    if not folder:
        raise ToolError("Choose a portal folder in the organization settings, or share the project with a team from Share with team.")
    Path(folder).mkdir(parents=True, exist_ok=True)
    pkg = project.package(WS, str(Path(folder) / (WS.name + ".magisx")))
    meta = {"name": WS.name, "audience": audience, "shared": now_iso(), "layers": [l.name for l in WS.layers]}
    Path(pkg["path"] + ".json").write_text(json.dumps(meta, indent=1))
    project.audit("share.publish", {"project": WS.name, "audience": audience, "path": pkg["path"]})
    return pkg


@method("portal.list")
def portal_list():
    folder = project.org_settings()["portal"].get("folder")
    if not folder or not Path(folder).exists():
        return []
    out = []
    for f in sorted(f for f in Path(folder).iterdir() if project.is_package(f)):
        m = Path(str(f) + ".json")
        meta = json.loads(m.read_text()) if m.exists() else {"name": f.stem}
        out.append({**meta, "path": str(f), "size_mb": round(f.stat().st_size / 1e6, 2)})
    return out


@method("fs.list")
def fs_list(path=None):
    """Simple folder listing for the app's own file picker in browser mode."""
    p = Path(path or WS.home)
    items = []
    for c in sorted(p.iterdir(), key=lambda q: (not q.is_dir(), q.name.lower())):
        if c.name.startswith("."):
            continue
        items.append({"name": c.name, "path": str(c), "dir": c.is_dir() and c.suffix.lower() != ".gdb"})
    return {"path": str(p), "parent": str(p.parent), "items": items}


@method("app.open_url")
def app_open_url(url):
    """Open a web page in the default browser (https only)."""
    import webbrowser
    if not str(url).startswith("https://"):
        raise ToolError("Only https links open from Magis")
    webbrowser.open(url)
    return True


@method("extensions.list")
def extensions_list():
    from . import extensions
    return extensions.listing()


@method("extensions.set")
def extensions_set(id, enabled):
    from . import extensions
    r = extensions.set_enabled(id, bool(enabled))
    project.audit("extension", {"id": id, "enabled": bool(enabled)})
    return {**r, "tools": registry.by_category()}


@method("extensions.inspect")
def extensions_inspect(path):
    from . import extensions
    return extensions.inspect(path)


@method("extensions.install")
def extensions_install(path, trust=False):
    from . import extensions
    r = extensions.install(path, bool(trust))
    project.audit("extension", {"installed": Path(path).name})
    return {**r, "tools": registry.by_category()}


@method("extensions.remove")
def extensions_remove(id):
    from . import extensions
    r = extensions.remove(id)
    project.audit("extension", {"removed": id})
    return {**r, "tools": registry.by_category()}


@method("extensions.create")
def extensions_create(name, description=""):
    from . import extensions
    return {**extensions.create(name, description), "tools": registry.by_category()}


@method("toolbox.load")
def toolbox_load(path):
    """Load a Python toolbox the user picked. Runs the file: only load toolboxes you trust."""
    p = Path(WS.abspath(path))
    before = set(TOOLS)
    registry.load_plugins(p.parent) if p.is_file() is False else _load_one(p)
    err = registry.PLUGIN_ERRORS.get(str(p))
    if err:
        raise ToolError(f"Could not load {p.name}: {err}")
    return {"added": sorted(set(TOOLS) - before), "tools": registry.by_category()}


def _load_one(p: Path):
    import importlib.util
    try:
        spec = importlib.util.spec_from_file_location(f"magis_plugin_{p.stem}", p)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        registry.PLUGIN_ERRORS.pop(str(p), None)
    except Exception as e:  # noqa: BLE001
        registry.PLUGIN_ERRORS[str(p)] = f"{type(e).__name__}: {e}"


# ------------------------------------------------------------- dispatcher
def call(name: str, params):
    fn = METHODS.get(name)
    if fn is None:
        raise KeyError(name)
    if isinstance(params, list):
        return fn(*params)
    return fn(**(params or {}))


def handle(msg: dict) -> dict | None:
    mid = msg.get("id")
    try:
        res = call(msg.get("method", ""), msg.get("params"))
        return {"jsonrpc": "2.0", "id": mid, "result": res}
    except KeyError as e:
        return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"Unknown method {e}"}}
    except ToolError as e:
        return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32000, "message": str(e)}}
    except TypeError as e:
        traceback.print_exc(file=sys.stderr)
        return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32602, "message": f"Invalid parameters: {e}"}}
    except Exception as e:  # noqa: BLE001
        traceback.print_exc(file=sys.stderr)
        return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32603, "message": f"{type(e).__name__}: {e}"}}


def _default(v):
    if isinstance(v, set):
        return sorted(v)
    if isinstance(v, Path):
        return str(v)
    r = jsonable(v)
    if r is v:
        return str(v)
    return r


def _clean_nans(o):
    import math
    if isinstance(o, float) and (math.isnan(o) or math.isinf(o)):
        return None
    if isinstance(o, dict):
        return {k: _clean_nans(v) for k, v in o.items()}
    if isinstance(o, list):
        return [_clean_nans(v) for v in o]
    return o


def serve_stdio() -> None:
    out = sys.stdout
    sys.stdout = sys.stderr  # keep library prints off the protocol stream
    lock = threading.Lock()

    def send(obj):
        line = json.dumps(_clean_nans(obj), default=_default)
        with lock:
            out.write(line + "\n")
            out.flush()

    WS.notify = lambda m, p: send({"jsonrpc": "2.0", "method": m, "params": p})
    pool = ThreadPoolExecutor(max_workers=8)
    send({"jsonrpc": "2.0", "method": "engine.ready", "params": {"pid": os.getpid()}})
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            send({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}})
            continue
        pool.submit(lambda m=msg: (r := handle(m)) and m.get("id") is not None and send(r))


def serve_http(port: int) -> None:
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    events: list = []
    cond = threading.Condition()

    def notify(m, p):
        with cond:
            events.append({"seq": len(events) + 1, "method": m, "params": _clean_nans(p)})
            del events[:-500]
            cond.notify_all()
    WS.notify = notify

    import re as _re
    # Only pages on this computer may use the engine: the app's dev server, or tools with no Origin at all
    # (curl, tests). Any other website open in a browser is refused, and so is a request whose Host isn't
    # this computer (DNS rebinding).
    local = _re.compile(r"^(https?://(localhost|127\.0\.0\.1|\[::1\])(:\d+)?|tauri://localhost|https?://tauri\.localhost)$")
    hosts = {f"127.0.0.1:{port}", f"localhost:{port}", f"[::1]:{port}"}

    class H(BaseHTTPRequestHandler):
        def _allowed(self) -> bool:
            origin = self.headers.get("Origin")
            if self.headers.get("Host", "") not in hosts or (origin is not None and not local.match(origin)):
                self.send_response(403)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return False
            return True

        def _cors(self):
            origin = self.headers.get("Origin")
            if origin:
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Allow-Methods", "POST, GET, OPTIONS")

        def log_message(self, *a):
            pass

        def do_OPTIONS(self):
            if not self._allowed():
                return
            self.send_response(204)
            self._cors()
            self.end_headers()

        def do_GET(self):
            if not self._allowed():
                return
            if self.path.startswith("/events"):
                since = int(self.path.split("since=")[-1]) if "since=" in self.path else 0
                with cond:
                    if not any(e["seq"] > since for e in events):
                        cond.wait(timeout=20)
                    out = [e for e in events if e["seq"] > since]
                self._json(out)
                return
            self.send_response(404)
            self.end_headers()

        def do_POST(self):
            if not self._allowed():
                return
            # JSON only: a browser can't send that cross-site without asking first, and the answer is no
            if not self.headers.get("Content-Type", "").lower().startswith("application/json"):
                self.send_response(415)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            n = int(self.headers.get("Content-Length", 0))
            try:
                msg = json.loads(self.rfile.read(n) or b"{}")
            except ValueError:
                self.send_response(400)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            self._json(handle(msg))

        def _json(self, obj):
            body = json.dumps(_clean_nans(obj), default=_default).encode()
            self.send_response(200)
            self._cors()
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    srv = ThreadingHTTPServer(("127.0.0.1", port), H)
    print(f"Magis engine on http://127.0.0.1:{port}/rpc", file=sys.stderr, flush=True)
    srv.serve_forever()


def main(argv=None) -> None:
    ap = argparse.ArgumentParser(prog="magis-engine")
    ap.add_argument("--http", type=int, help="serve JSON-RPC over HTTP on this port instead of stdio")
    ap.add_argument("--project", help="open this .magis project at start")
    ap.add_argument("--home", help="project home folder")
    a = ap.parse_args(argv)
    load_all()
    try:
        from . import extensions
        extensions.load_enabled()
        from . import crs_catalog
        crs_catalog.set_grid_download(bool(project.org_settings().get("crs", {}).get("grid_download")))
    except Exception:  # noqa: BLE001
        pass  # a broken extension must not stop the engine
    import atexit
    from . import teams
    atexit.register(lambda: teams.release_quietly(WS))  # closing Magis lets the team edit again
    if a.home:
        WS.set_home(a.home)
    if a.project:
        project.open_project(WS, a.project)
    elif os.environ.get("MAGIS_PROJECT") and os.path.exists(os.environ["MAGIS_PROJECT"]):
        project.open_project(WS, os.environ["MAGIS_PROJECT"])
    from . import pipelines
    pipelines.start_scheduler(lambda: WS)  # scheduled pipelines run while the engine does
    if WS.project_path:
        pipelines.run_on_open(WS)
    if a.http:
        serve_http(a.http)
    else:
        serve_stdio()


if __name__ == "__main__":
    main()
