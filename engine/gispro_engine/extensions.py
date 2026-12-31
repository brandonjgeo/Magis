# SPDX-License-Identifier: Apache-2.0
"""Extensions: turn parts of GIS Pro on and off, and add toolboxes other people wrote.

Built-in extensions ship with GIS Pro and can be switched off to keep the app simple.
User extensions live in ~/.gispro/extensions/<id>/ with an extension.json:

    {"name": "Forestry tools", "version": "1.0", "description": "...", "author": "...",
     "tools": "tools.py", "permissions": ["network", "files"], "homepage": "https://..."}

An extension's tools.py is Python that runs with the same rights as GIS Pro, so installing one asks
the user to trust it first. Nothing is loaded until the extension is turned on.
"""
from __future__ import annotations

import json
import re
import shutil
import zipfile
from pathlib import Path

from .registry import ToolError

BUILTIN = [
    {"id": "imagery", "name": "Imagery", "description": "NDVI, pixel classification, change detection, pan-sharpening, image mosaics.",
     "categories": ["Imagery"], "icon": "imagery"},
    {"id": "lidar", "name": "3D and lidar", "description": "Point clouds, ground classification, DEMs from lidar, extrusion, line of sight.",
     "categories": ["3D and lidar"], "icon": "cube"},
    {"id": "network", "name": "Network analysis", "description": "Routes, service areas, closest facility, OD cost matrix, location-allocation.",
     "categories": ["Network"], "icon": "route"},
    {"id": "grass", "name": "GRASS GIS", "description": "Runs GRASS modules when GRASS is installed on this computer.",
     "categories": ["GRASS"], "icon": "grass"},
    {"id": "worlds", "name": "Other worlds", "description": "Map the Moon, Mars and other bodies with their own coordinate systems and basemaps.",
     "categories": [], "icon": "planet"},
    {"id": "webdata", "name": "Web data", "description": "Search STAC imagery, OpenStreetMap, Overture, boundaries and elevation from the Add data pane.",
     "categories": [], "icon": "globe"},
    {"id": "agent", "name": "Agent", "description": "The AI assistant pane. Turn off to hide it entirely.",
     "categories": [], "icon": "sparkle"},
]
PERMISSIONS = {"network": "Use the internet", "files": "Read and write files outside the project",
               "processes": "Run other programs", "settings": "Change GIS Pro settings"}


def folder() -> Path:
    from . import project
    return project.CONFIG_DIR / "extensions"


def _settings() -> dict:
    from . import project
    return project.org_settings().get("extensions", {}) or {}


def _save(patch: dict) -> None:
    from . import project
    project.save_org_settings({"extensions": {**_settings(), **patch}})


def _manifest(d: Path) -> dict | None:
    f = d / "extension.json"
    if not f.is_file():
        return None
    try:
        m = json.loads(f.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"id": d.name, "name": d.name, "error": "extension.json can't be read"}
    m["id"] = d.name
    m.setdefault("name", d.name)
    m["permissions"] = [p for p in m.get("permissions") or [] if p in PERMISSIONS]
    return m


def user_extensions() -> list[dict]:
    d = folder()
    if not d.is_dir():
        return []
    return [m for m in (_manifest(x) for x in sorted(d.iterdir()) if x.is_dir()) if m]


def disabled() -> set[str]:
    return set(_settings().get("disabled") or [])


def enabled_user() -> set[str]:
    return set(_settings().get("enabled") or [])


def hidden_categories() -> set[str]:
    off = disabled()
    return {c for b in BUILTIN if b["id"] in off for c in b["categories"]}


def listing() -> dict:
    from . import registry
    off, on = disabled(), enabled_user()
    users = []
    for m in user_extensions():
        tools = m.get("_tools", [])
        users.append({**{k: v for k, v in m.items() if not k.startswith("_")}, "enabled": m["id"] in on,
                      "permission_labels": [PERMISSIONS[p] for p in m["permissions"]],
                      "error": m.get("error") or registry.PLUGIN_ERRORS.get(str(folder() / m["id"] / (m.get("tools") or "tools.py")))})
    return {"builtin": [{**b, "enabled": b["id"] not in off} for b in BUILTIN], "user": users, "folder": str(folder())}


def set_enabled(id: str, on: bool) -> dict:
    if any(b["id"] == id for b in BUILTIN):
        off = disabled()
        off.discard(id) if on else off.add(id)
        _save({"disabled": sorted(off)})
    else:
        if not (folder() / id / "extension.json").is_file():
            raise ToolError(f"No extension named {id}")
        en = enabled_user()
        en.add(id) if on else en.discard(id)
        _save({"enabled": sorted(en)})
        if on:
            load(id)
    return listing()


def load(id: str) -> list[str]:
    """Run an enabled user extension's tools.py, registering its tools."""
    from . import registry
    m = _manifest(folder() / id)
    if not m or m.get("error"):
        return []
    f = (folder() / id / (m.get("tools") or "tools.py")).resolve()
    if folder().resolve() not in f.parents or not f.is_file():
        return []
    before = set(registry.TOOLS)
    import importlib.util
    try:
        spec = importlib.util.spec_from_file_location("gispro_ext_" + re.sub(r"\W", "_", id), f)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        registry.PLUGIN_ERRORS.pop(str(f), None)
    except Exception as e:  # noqa: BLE001
        registry.PLUGIN_ERRORS[str(f)] = f"{type(e).__name__}: {e}"
        return []
    added = sorted(set(registry.TOOLS) - before)
    for t in added:
        registry.TOOLS[t].extension = id
    return added


def load_enabled() -> None:
    for id in enabled_user():
        load(id)


def _safe_id(name: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    if not s:
        raise ToolError("The extension needs a name")
    return s[:60]


def inspect(path: str) -> dict:
    """Read an extension's manifest before installing it, so the user can see what it asks for."""
    p = Path(path)
    if p.is_dir():
        m = _manifest(p)
        if not m:
            raise ToolError("That folder has no extension.json")
        return {**m, "permission_labels": [PERMISSIONS[x] for x in m["permissions"]]}
    if p.suffix.lower() != ".zip" or not p.is_file():
        raise ToolError("Choose an extension .zip file or folder")
    with zipfile.ZipFile(p) as z:
        names = [n for n in z.namelist() if n.endswith("extension.json")]
        if not names:
            raise ToolError("That zip has no extension.json")
        m = json.loads(z.read(sorted(names, key=len)[0]).decode("utf-8"))
    m["permissions"] = [x for x in m.get("permissions") or [] if x in PERMISSIONS]
    return {**m, "id": _safe_id(m.get("name") or p.stem), "permission_labels": [PERMISSIONS[x] for x in m["permissions"]]}


def install(path: str, trust: bool = False) -> dict:
    if not trust:
        raise ToolError("Extensions run code on this computer. Confirm that you trust this one to install it.")
    p = Path(path)
    m = inspect(path)
    dest = folder() / m["id"]
    if dest.exists():
        shutil.rmtree(dest)
    dest.parent.mkdir(parents=True, exist_ok=True)
    if p.is_dir():
        shutil.copytree(p, dest)
    else:
        with zipfile.ZipFile(p) as z:
            root = sorted((n for n in z.namelist() if n.endswith("extension.json")), key=len)[0].rpartition("/")[0]
            for info in z.infolist():
                if info.is_dir() or not info.filename.startswith(root):
                    continue
                rel = info.filename[len(root):].lstrip("/")
                target = (dest / rel).resolve()
                if dest.resolve() not in target.parents:
                    raise ToolError("That zip has files outside the extension folder; not installing it")
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(z.read(info))
    set_enabled(m["id"], True)
    return listing()


def remove(id: str) -> dict:
    d = (folder() / id).resolve()
    if folder().resolve() not in d.parents or not d.is_dir():
        raise ToolError(f"No extension named {id}")
    from . import registry
    for name in [n for n, t in registry.TOOLS.items() if getattr(t, "extension", None) == id]:
        registry.TOOLS.pop(name, None)
    en = enabled_user()
    en.discard(id)
    _save({"enabled": sorted(en)})
    shutil.rmtree(d)
    return listing()


def create(name: str, description: str = "") -> dict:
    """Start a new extension from a template the user can edit."""
    id = _safe_id(name)
    d = folder() / id
    if d.exists():
        raise ToolError(f"An extension named {name} already exists")
    d.mkdir(parents=True)
    (d / "extension.json").write_text(json.dumps({"name": name, "version": "0.1", "description": description or "My tools",
                                                  "author": "", "tools": "tools.py", "permissions": []}, indent=2), encoding="utf-8")
    (d / "tools.py").write_text(f'''"""{name}: tools for GIS Pro. Edit this file, then turn the extension off and on to reload it."""
from gispro_engine.registry import P, tool
from gispro_engine.workspace import projected


@tool("{id.replace("-", "_")}_count", "Count features", "{name}", "Count the features in a layer.",
      [P("input", "vector", "Input features")])
def count(ctx, input):
    g = ctx.ws.read(input)
    return {{"summary": f"{{len(g)}} features"}}
''', encoding="utf-8")
    set_enabled(id, True)
    return {"path": str(d / "tools.py"), **listing()}
