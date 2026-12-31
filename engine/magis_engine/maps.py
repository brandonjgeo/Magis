# SPDX-License-Identifier: Apache-2.0
"""Several maps and layouts in one project.

A project holds a list of maps (a utility map, a planning map, a web map...) and a list of layouts. One map is open at a
time: its layers, groups, view, basemap and bookmarks live on the Workspace as before, so every tool works on it. The other
maps wait in ``ws.map_store`` as plain dicts and are swapped in when opened. Each layout belongs to a map, and opening a
layout opens its map. The data itself is shared: two maps can show the same feature class, and an edit shows in both.
"""
from __future__ import annotations

import uuid

from .registry import ToolError

MAP_KEYS = ("groups", "view", "basemap", "bookmarks")


def _id(prefix: str) -> str:
    return prefix + uuid.uuid4().hex[:8]


def ensure(ws) -> None:
    """Give a workspace (an old project, a new one) its first map and layout."""
    if not getattr(ws, "maps", None):
        ws.maps = [{"id": "m1", "name": "Map"}]
        ws.map_id = "m1"
    if not hasattr(ws, "map_store"):
        ws.map_store = {}
    if not getattr(ws, "layouts", None):
        ws.layouts = [{"id": "lay1", "name": "Layout", "map": ws.map_id}]
        ws.layout_id = "lay1"
    if not hasattr(ws, "layout_store"):
        ws.layout_store = {}


def snapshot(ws) -> dict:
    """The open map, as a dict that can be stored or saved."""
    return {"layers": [l.to_dict() for l in ws.layers], **{k: getattr(ws, k) for k in MAP_KEYS}}


def _load(ws, snap: dict) -> None:
    from .workspace import Layer
    fields = set(Layer.__dataclass_fields__)
    ws.layers = [Layer(**{k: v for k, v in d.items() if k in fields}) for d in snap.get("layers", [])]
    ws.groups = list(snap.get("groups", []))
    ws.view = dict(snap.get("view") or {})
    ws.basemap = snap.get("basemap") or "light"
    ws.bookmarks = list(snap.get("bookmarks") or [])
    ws.selection.clear()
    ws.tidy_groups()


def _forget_undo(ws) -> None:
    # undo steps hold the layers of the map they were made in
    ws.undo_stack.clear()
    ws.redo_stack.clear()


def _find(items: list[dict], id: str, what: str) -> dict:
    for x in items:
        if x["id"] == id:
            return x
    raise ToolError(f"No {what} {id} in this project")


def _unique(items: list[dict], name: str) -> str:
    names = {x["name"] for x in items}
    if name not in names:
        return name
    n = 2
    while f"{name} {n}" in names:
        n += 1
    return f"{name} {n}"


# ------------------------------------------------------------------------- maps
def open_map(ws, id: str) -> None:
    ensure(ws)
    if id == ws.map_id:
        return
    _find(ws.maps, id, "map")
    ws.map_store[ws.map_id] = snapshot(ws)
    _load(ws, ws.map_store.pop(id))
    ws.map_id = id
    _forget_undo(ws)
    ws.dirty = True


def new_map(ws, name: str = "Map", copy: str | None = None, open: bool = True) -> dict:
    """A new empty map (or a copy of another), opened unless open=False."""
    ensure(ws)
    m = {"id": _id("m"), "name": _unique(ws.maps, (name or "Map").strip() or "Map")}
    if copy:
        src = snapshot(ws) if copy == ws.map_id else ws.map_store.get(copy)
        if src is None:
            raise ToolError(f"No map {copy} in this project")
        snap = {**src, "layers": [dict(d) for d in src["layers"]], "groups": [dict(g) for g in src.get("groups", [])]}
    else:
        snap = {"layers": [], "groups": [], "view": dict(ws.view), "basemap": ws.basemap, "bookmarks": []}
    i = next((k for k, x in enumerate(ws.maps) if x["id"] == (copy or ws.map_id)), len(ws.maps) - 1)
    ws.maps.insert(i + 1, m)
    ws.map_store[m["id"]] = snap
    ws.dirty = True
    if open:
        open_map(ws, m["id"])
    return m


def rename_map(ws, id: str, name: str) -> None:
    ensure(ws)
    name = (name or "").strip()
    if not name:
        raise ToolError("Give the map a name")
    m = _find(ws.maps, id, "map")
    m["name"] = name if name == m["name"] else _unique(ws.maps, name)
    ws.dirty = True


def remove_map(ws, id: str) -> None:
    ensure(ws)
    if len(ws.maps) == 1:
        raise ToolError("A project needs at least one map")
    _find(ws.maps, id, "map")
    if id == ws.map_id:
        other = next(x["id"] for x in ws.maps if x["id"] != id)
        open_map(ws, other)
    ws.maps = [x for x in ws.maps if x["id"] != id]
    ws.map_store.pop(id, None)
    # its layouts now show the open map
    for lay in ws.layouts:
        if lay.get("map") == id:
            lay["map"] = ws.map_id
    ws.dirty = True


def move_map(ws, id: str, to: int) -> None:
    ensure(ws)
    m = _find(ws.maps, id, "map")
    ws.maps.remove(m)
    ws.maps.insert(max(0, min(int(to), len(ws.maps))), m)
    ws.dirty = True


# ---------------------------------------------------------------------- layouts
def open_layout(ws, id: str) -> None:
    ensure(ws)
    lay = _find(ws.layouts, id, "layout")
    if id != ws.layout_id:
        ws.layout_store[ws.layout_id] = ws.layout
        ws.layout = ws.layout_store.pop(id, {})
        ws.layout_id = id
        ws.dirty = True
    if lay.get("map") and lay["map"] != ws.map_id and any(m["id"] == lay["map"] for m in ws.maps):
        open_map(ws, lay["map"])


def new_layout(ws, name: str = "Layout", copy: str | None = None, map: str | None = None, open: bool = True) -> dict:
    ensure(ws)
    src = None
    if copy:
        _find(ws.layouts, copy, "layout")
        src = ws.layout if copy == ws.layout_id else ws.layout_store.get(copy, {})
    import copy as _copy
    lay = {"id": _id("lay"), "name": _unique(ws.layouts, (name or "Layout").strip() or "Layout"),
           "map": map or (next(x.get("map") for x in ws.layouts if x["id"] == copy) if copy else ws.map_id)}
    i = next((k for k, x in enumerate(ws.layouts) if x["id"] == (copy or ws.layout_id)), len(ws.layouts) - 1)
    ws.layouts.insert(i + 1, lay)
    ws.layout_store[lay["id"]] = _copy.deepcopy(src) if src else {}
    ws.dirty = True
    if open:
        open_layout(ws, lay["id"])
    return lay


def update_layout(ws, id: str, name: str | None = None, map: str | None = None) -> None:
    ensure(ws)
    lay = _find(ws.layouts, id, "layout")
    if name is not None:
        name = name.strip()
        if not name:
            raise ToolError("Give the layout a name")
        lay["name"] = name if name == lay["name"] else _unique(ws.layouts, name)
    if map is not None:
        _find(ws.maps, map, "map")
        lay["map"] = map
        if id == ws.layout_id:
            open_map(ws, map)
    ws.dirty = True


def remove_layout(ws, id: str) -> None:
    ensure(ws)
    if len(ws.layouts) == 1:
        raise ToolError("A project needs at least one layout")
    _find(ws.layouts, id, "layout")
    if id == ws.layout_id:
        open_layout(ws, next(x["id"] for x in ws.layouts if x["id"] != id))
    ws.layouts = [x for x in ws.layouts if x["id"] != id]
    ws.layout_store.pop(id, None)
    ws.dirty = True


# ------------------------------------------------------------------- state, save
def state(ws) -> dict:
    ensure(ws)
    counts = {mid: len(s.get("layers", [])) for mid, s in ws.map_store.items()}
    counts[ws.map_id] = len(ws.layers)
    names = {m["id"]: m["name"] for m in ws.maps}
    return {
        "maps": [{**m, "layers": counts.get(m["id"], 0), "open": m["id"] == ws.map_id} for m in ws.maps],
        "map_id": ws.map_id,
        "layouts": [{**l, "map_name": names.get(l.get("map"), ""), "open": l["id"] == ws.layout_id} for l in ws.layouts],
        "layout_id": ws.layout_id,
    }


def all_layer_dicts(ws) -> list[dict]:
    """Every layer of every map (for packaging and checks)."""
    ensure(ws)
    out = [l.to_dict() for l in ws.layers]
    for s in ws.map_store.values():
        out += s.get("layers", [])
    return out


def to_meta(ws, rel) -> dict:
    """What the project file keeps: the other maps (with relative sources) and layouts."""
    ensure(ws)
    store = {}
    for mid, s in ws.map_store.items():
        store[mid] = {**s, "layers": [{**d, "source": rel(d["source"]), "is_new": False} for d in s.get("layers", [])]}
    return {"maps": ws.maps, "map_id": ws.map_id, "map_store": store,
            "layouts": ws.layouts, "layout_id": ws.layout_id, "layout_store": ws.layout_store}


def from_meta(ws, meta: dict, resolve) -> None:
    ws.maps = meta.get("maps") or []
    ws.map_id = meta.get("map_id") or (ws.maps[0]["id"] if ws.maps else "m1")
    ws.map_store = {}
    for mid, s in (meta.get("map_store") or {}).items():
        ws.map_store[mid] = {**s, "layers": [{**d, "source": resolve(d["source"])} for d in s.get("layers", [])]}
    ws.layouts = meta.get("layouts") or []
    ws.layout_id = meta.get("layout_id") or (ws.layouts[0]["id"] if ws.layouts else "lay1")
    ws.layout_store = meta.get("layout_store") or {}
    ensure(ws)
