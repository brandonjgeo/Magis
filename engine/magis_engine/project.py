"""The .magis project file: a GeoPackage holding layers, styles, layouts and history.

Any GIS can open the file; the project lives in three attribute tables
(gispro_project, gispro_layers, gispro_history) registered in gpkg_contents.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import sqlite3
import tempfile
import time
import zipfile
from pathlib import Path

from . import maps
from .registry import ToolError
from .workspace import Layer, Workspace

def _config_dir() -> Path:
    """~/.magis, or ~/.gispro where an earlier version (called GIS Pro) already keeps its settings."""
    own = os.environ.get("MAGIS_CONFIG") or os.environ.get("GISPRO_CONFIG")
    if own:
        return Path(own)
    new, old = Path.home() / ".magis", Path.home() / ".gispro"
    return old if old.is_dir() and not new.exists() else new


CONFIG_DIR = _config_dir()
# project files: .magis (and .gispro, from versions called GIS Pro); packages: .magisx (and .gisprox)
PROJECT_EXTS = (".magis", ".gispro")
PACKAGE_EXTS = (".magisx", ".gisprox")


def is_project(path) -> bool:
    return str(path).lower().endswith(PROJECT_EXTS)


def is_package(path) -> bool:
    return str(path).lower().endswith(PACKAGE_EXTS)
FORMAT_VERSION = 1


def _ensure_gpkg(path: str) -> None:
    if os.path.exists(path):
        return
    from osgeo import ogr
    from osgeo import gdal
    ogr.UseExceptions()
    gdal.PushErrorHandler("CPLQuietErrorHandler")  # .magis is a GeoPackage with its own extension
    try:
        ds = ogr.GetDriverByName("GPKG").CreateDataSource(path)
        ds = None
    finally:
        gdal.PopErrorHandler()


def save(ws: Workspace, path: str | None = None) -> str:
    path = path or ws.project_path
    if not path:
        raise ToolError("Choose where to save the project")
    path = path if is_project(path) else str(Path(path).with_suffix(".magis"))
    path = os.path.abspath(path)
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    _ensure_gpkg(path)
    base = Path(path).parent
    con = sqlite3.connect(path)
    try:
        cur = con.cursor()
        cur.executescript("""
        CREATE TABLE IF NOT EXISTS gispro_project (key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE IF NOT EXISTS gispro_layers (fid INTEGER PRIMARY KEY, ord INTEGER, layer_id TEXT, json TEXT);
        CREATE TABLE IF NOT EXISTS gispro_history (fid INTEGER PRIMARY KEY, ord INTEGER, json TEXT);
        """)
        for t, d in (("gispro_project", "Magis project settings"), ("gispro_layers", "Magis map layers"),
                     ("gispro_history", "Magis history as Python")):
            cur.execute("INSERT OR IGNORE INTO gpkg_contents (table_name, data_type, identifier, description, last_change) "
                        "VALUES (?, 'attributes', ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))", (t, t, d))
        meta = {
            "format_version": FORMAT_VERSION, "name": ws.name, "crs": ws.crs, "bookmarks": ws.bookmarks, "groups": ws.groups,
            "view": ws.view, "layout": ws.layout, "basemap": ws.basemap, "basemap_chosen": True, "world": ws.world, "team": ws.team,
            "container": bool(ws.container),
            "folders": [_rel(f, base) for f in ws.folders], "connections": ws.connections, "pipelines": ws.pipelines,
            "default_gdb": _rel(ws.default_gdb, base) if ws.default_gdb else None,
            "saved": time.strftime("%Y-%m-%dT%H:%M:%S"),
            **maps.to_meta(ws, lambda p: _rel(p, base)),
        }
        cur.execute("DELETE FROM gispro_project")
        cur.executemany("INSERT INTO gispro_project VALUES (?, ?)", [(k, json.dumps(v)) for k, v in meta.items()])
        cur.execute("DELETE FROM gispro_layers")
        for i, l in enumerate(ws.layers):
            d = l.to_dict()
            d["source"] = _rel(l.source, base)
            d["is_new"] = False
            cur.execute("INSERT INTO gispro_layers (ord, layer_id, json) VALUES (?, ?, ?)", (i, l.id, json.dumps(d)))
        cur.execute("DELETE FROM gispro_history")
        for i, h in enumerate(ws.history):
            cur.execute("INSERT INTO gispro_history (ord, json) VALUES (?, ?)", (i, json.dumps(h, default=str)))
        con.commit()
    finally:
        con.close()
    ws.project_path = path
    ws.set_home(Path(path).parent)
    ws.dirty = False
    for l in ws.layers:
        l.is_new = False
    add_recent(path, ws.name)
    return path


def _rel(p: str, base: Path) -> str:
    if ":" in p[2:] or p.startswith(("http", "PG:")):
        return p
    try:
        return os.path.relpath(p, base).replace("\\", "/")
    except ValueError:
        return p


def open_project(ws: Workspace, path: str) -> None:
    path = os.path.abspath(path)
    if not os.path.exists(path):
        raise ToolError(f"No project at {path}")
    base = Path(path).parent
    con = sqlite3.connect(path)
    try:
        meta = {k: json.loads(v) for k, v in con.execute("SELECT key, value FROM gispro_project")}
        layers = [json.loads(r[0]) for r in con.execute("SELECT json FROM gispro_layers ORDER BY ord")]
        hist = [json.loads(r[0]) for r in con.execute("SELECT json FROM gispro_history ORDER BY ord")]
    except sqlite3.Error as e:
        raise ToolError(f"{Path(path).name} is not a Magis project: {e}")
    finally:
        con.close()
    ws.layers.clear()
    ws.selection.clear()
    ws.undo_stack.clear()
    ws.redo_stack.clear()
    ws.cache.clear()
    ws.project_path = path
    ws.folders = []
    ws.set_home(base)
    ws.name = meta.get("name", Path(path).stem)
    ws.crs = meta.get("crs", ws.crs)
    ws.bookmarks = meta.get("bookmarks", [])
    ws.groups = meta.get("groups", [])
    ws.view = meta.get("view", {})
    ws.layout = meta.get("layout", {})
    ws.basemap = meta.get("basemap", "auto")
    if ws.basemap == "light" and not meta.get("basemap_chosen"):
        ws.basemap = "auto"  # saved before "Match the theme": "light" was the default, shown dark in dark mode
    ws.world = meta.get("world", "Earth")
    # saved before containers: a project alone in a folder of its own name counts as one
    ws.container = bool(meta.get("container", base.name.casefold() == Path(path).stem.casefold()))
    t = meta.get("team")
    ws.team = {**t, "editing": False} if t else None  # editing starts again only by taking the lock
    ws.connections = meta.get("connections", [])
    ws.pipelines = meta.get("pipelines", [])
    g = meta.get("default_gdb")
    ws.default_gdb = (str((base / g).resolve()) if not os.path.isabs(g) else g) if g else None
    for f in meta.get("folders", []):
        fp = str((base / f).resolve()) if not os.path.isabs(f) else f
        if fp not in ws.folders:
            ws.folders.append(fp)
    fields = set(Layer.__dataclass_fields__)
    for d in layers:
        d = {k: v for k, v in d.items() if k in fields}
        src = d["source"]
        if not (os.path.isabs(src) or ":" in src[2:] or src.startswith(("http", "PG:"))):
            d["source"] = str((base / src).resolve())
        ws.layers.append(Layer(**d))
    ws.tidy_groups()

    def resolve(src):
        return src if (os.path.isabs(src) or ":" in src[2:] or src.startswith(("http", "PG:"))) else str((base / src).resolve())
    maps.from_meta(ws, meta, resolve)
    ws.history = hist
    ws.dirty = False
    add_recent(path, ws.name)


def recent() -> list[dict]:
    f = CONFIG_DIR / "recent.json"
    if not f.exists():
        return []
    try:
        items = json.loads(f.read_text())
    except (OSError, ValueError):
        return []
    return [r for r in items if os.path.exists(r["path"])][:10]


def add_recent(path: str, name: str) -> None:
    CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    items = [r for r in recent() if r["path"] != path]
    items.insert(0, {"path": path, "name": name, "opened": time.strftime("%Y-%m-%dT%H:%M:%S")})
    (CONFIG_DIR / "recent.json").write_text(json.dumps(items[:10], indent=1))


# ------------------------------------------------------------------ project folders
# A project lives in a folder of its own, named after it: the .magis file, its results.gpkg and any
# data and documents that belong to it. Packages (and so team and portal shares) carry the whole folder.
_SKIP_FILES = {"thumbs.db", ".ds_store", "desktop.ini"}


def safe_name(name: str) -> str:
    """A project name made safe for a folder or file name on every system."""
    s = re.sub(r'[<>:"/\\|?*\x00-\x1f]', " ", name or "")
    s = re.sub(r"\s+", " ", s).strip().rstrip(". ")
    if s.upper().split(".")[0] in {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}:
        s = "_" + s
    return s[:120] or "Untitled project"


def container_path(path: str) -> str:
    """Where a project saved as `path` goes: in a folder of its own name (path itself when it is already in one)."""
    p = Path(os.path.abspath(path))
    if not is_project(p):
        p = p.with_name(p.name + ".magis")
    stem = safe_name(p.stem)
    if p.parent.name.casefold() == stem.casefold():
        return str(p.parent / (stem + ".magis"))
    return str(p.parent / stem / (stem + ".magis"))


def container_files(base: Path) -> list[Path]:
    """Every file of a project folder that belongs in its package: not packages, temporary files or hidden folders."""
    out = []
    for root, dirs, names in os.walk(base):
        dirs[:] = [d for d in dirs if not d.startswith(".") and d != "__pycache__"]
        for n in names:
            low = n.lower()
            if (low in _SKIP_FILES or low.endswith((".magisx", ".magisx.json", ".gisprox", ".gisprox.json", "-journal", ".tmp", ".lock")) or n.startswith(("~$", "."))):
                continue
            out.append(Path(root) / n)
    return out


def _non_file(src: str) -> bool:
    return not src or ":" in src[2:] or src.startswith(("http", "PG:", "/vsi"))


def _relocate(ws: Workspace, mapping) -> int:
    """Point every layer (all maps) and the default geodatabase through mapping(path) -> new path or None."""
    n = 0
    for l in ws.layers:
        new = None if _non_file(l.source) else mapping(l.source)
        if new:
            l.source, n = new, n + 1
    for s in ws.map_store.values():
        for d in s.get("layers", []):
            new = None if _non_file(d.get("source", "")) else mapping(d["source"])
            if new:
                d["source"], n = new, n + 1
    if ws.default_gdb and not _non_file(ws.default_gdb):
        ws.default_gdb = mapping(ws.default_gdb) or ws.default_gdb
    return n


def save_as(ws: Workspace, path: str) -> str:
    """Save the project in a folder of its own. A project that already has one brings everything in it along."""
    new = Path(container_path(path))
    old = Path(ws.project_path).parent.resolve() if ws.project_path else None
    nb = new.parent.resolve()
    if new.exists() and (not ws.project_path or new.resolve() != Path(ws.project_path).resolve()):
        raise ToolError(f"There's already a project called {new.stem} in {new.parent.parent.name or new.parent}. Choose another name.")
    nb.mkdir(parents=True, exist_ok=True)
    if old and ws.container and old != nb and nb not in old.parents:
        proj = Path(ws.project_path).resolve()
        for f in container_files(old):
            if f.resolve() == proj or is_project(f) and f.parent.resolve() == old:
                continue
            dest = nb / f.resolve().relative_to(old)
            if not dest.exists():
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(f, dest)

        def move(src: str):
            p = Path(src).resolve()
            if p == old or old in p.parents:
                return str(nb / p.relative_to(old))
            return None
        _relocate(ws, move)
        ws.folders = [str(nb / Path(f).resolve().relative_to(old)) if old in Path(f).resolve().parents or Path(f).resolve() == old else f for f in ws.folders]
    if old and old != nb:  # the catalog shows the new project folder, not the old one
        ws.folders = [f for f in ws.folders if Path(f).resolve() != old]
    ws.container = True
    return save(ws, str(new))


def collect(ws: Workspace) -> dict:
    """Copy data the project uses from outside its folder into <project folder>/data, and point the layers there."""
    if not ws.project_path:
        raise ToolError("Save the project first")
    base = Path(ws.project_path).parent.resolve()
    data = base / "data"
    done: dict[Path, str] = {}
    copied = {"files": 0, "bytes": 0}
    missing: list[str] = []

    def free(name: str) -> Path:
        p = data / name
        stem, suf, i = Path(name).stem, Path(name).suffix, 2
        while p.exists():
            p = data / f"{stem} ({i}){suf}"
            i += 1
        return p

    def copy(f: Path, dest: Path) -> None:
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(f, dest)
        copied["files"] += 1
        copied["bytes"] += f.stat().st_size

    def bring(src: str):
        p = Path(src)
        if not p.exists():
            missing.append(src)
            return None
        p = p.resolve()
        if p == base or base in p.parents:
            return None
        if p in done:
            return done[p]
        if p.is_dir():  # a file geodatabase or another folder source
            dest = free(p.name)
            for f in p.rglob("*"):
                if f.is_file():
                    copy(f, dest / f.relative_to(p))
        else:
            dest = free(p.name)
            sides = list(p.parent.glob(p.stem + ".*")) if p.suffix.lower() == ".shp" else \
                [q for q in (p.with_suffix(p.suffix + ".aux.xml"), p.with_suffix(p.suffix + ".ovr")) if q.exists()]
            copy(p, dest)
            for q in sides:
                if q != p:
                    copy(q, dest.with_name(dest.stem + q.name[len(p.stem):]))
        done[p] = str(dest)
        return str(dest)

    n = _relocate(ws, bring)
    ws.container = True
    save(ws)
    return {"layers": n, "files": copied["files"], "size_mb": round(copied["bytes"] / 1e6, 2), "folder": str(data),
            "missing": sorted(set(missing))}


def package(ws: Workspace, out: str) -> dict:
    """The project and its data in one .magisx zip: its whole folder, plus any local data it uses from elsewhere."""
    if not ws.project_path:
        raise ToolError("Save the project before packaging it")
    save(ws)
    base = Path(ws.project_path).resolve().parent
    files: set[Path] = {Path(ws.project_path).resolve()}
    if ws.container:
        files.update(f.resolve() for f in container_files(base))
    sources = [d["source"] for d in maps.all_layer_dicts(ws)]
    for src in sources:
        p = Path(src)
        if not p.exists():
            continue
        p = p.resolve()
        if p.is_dir():
            files.update(f.resolve() for f in p.rglob("*") if f.is_file())
        elif p.suffix.lower() == ".shp":
            files.update(q.resolve() for q in p.parent.glob(p.stem + ".*"))
        else:
            files.add(p)
            for side in (p.with_suffix(p.suffix + ".aux.xml"), p.with_suffix(p.suffix + ".ovr")):
                if side.exists():
                    files.add(side.resolve())
    out = os.path.abspath(out)
    Path(out).parent.mkdir(parents=True, exist_ok=True)
    n = 0
    # data outside the project folder goes under external/<folder>/, and the packaged project points there
    arcs: dict[Path, str] = {}
    moved: dict[Path, str] = {}
    for f in sorted(files):
        try:
            arcs[f] = f.relative_to(base).as_posix()
        except ValueError:
            arcs[f] = f"external/{f.parent.name or 'data'}/{f.name}"
            moved[f.resolve()] = arcs[f]
    proj = Path(ws.project_path).resolve()
    tmp_proj = None
    if moved:
        tmp_proj = Path(tempfile.mkdtemp(prefix="magis-pkg-")) / proj.name
        shutil.copyfile(proj, tmp_proj)
        con = sqlite3.connect(tmp_proj)
        try:
            for fid, js in con.execute("SELECT fid, json FROM gispro_layers").fetchall():
                d = json.loads(js)
                src = Path(d.get("source", ""))
                full = (src if src.is_absolute() else base / src).resolve()
                hit = moved.get(full)
                if hit is None and full.is_dir():  # a folder source such as a file geodatabase
                    inner = next((a for k, a in moved.items() if full in k.parents), None)
                    if inner:
                        hit = f"external/{full.parent.name or 'data'}/{full.name}"
                if hit is None and full.suffix.lower() == ".shp":
                    hit = moved.get(full.with_suffix(".shp"))
                if hit:
                    d["source"] = hit
                    con.execute("UPDATE gispro_layers SET json = ? WHERE fid = ?", (json.dumps(d), fid))
            # the other maps' layers point into external/ too
            row = con.execute("SELECT value FROM gispro_project WHERE key = 'map_store'").fetchone()
            if row:
                store = json.loads(row[0])
                for s in store.values():
                    for d in s.get("layers", []):
                        src = Path(d.get("source", ""))
                        full = (src if src.is_absolute() else base / src).resolve()
                        hit = moved.get(full) or (moved.get(full.with_suffix(".shp")) if full.suffix.lower() == ".shp" else None)
                        if hit:
                            d["source"] = hit
                con.execute("UPDATE gispro_project SET value = ? WHERE key = 'map_store'", (json.dumps(store),))
            con.commit()
        finally:
            con.close()
    for f in list(arcs):  # a folder source keeps its inside structure under external/
        if f.resolve() in moved:
            for src in sources:
                p = Path(src).resolve()
                if p.is_dir() and p in f.resolve().parents:
                    arcs[f] = f"external/{p.parent.name or 'data'}/{p.name}/" + f.resolve().relative_to(p).as_posix()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for f in sorted(files):
            z.write(tmp_proj if (tmp_proj and f == proj) else f, arcs[f])
            n += 1
    if tmp_proj:
        shutil.rmtree(tmp_proj.parent, ignore_errors=True)
    return {"path": out, "files": n, "size_mb": round(os.path.getsize(out) / 1e6, 2)}


def unpack(path: str, folder: str) -> str:
    with zipfile.ZipFile(path) as z:
        z.extractall(folder)
    hits = [f for f in Path(folder).iterdir() if is_project(f)]
    if not hits:
        raise ToolError("The package has no .magis project")
    return str(hits[0])


# --------------------------------------------------------- org settings
DEFAULT_ORG = {
    "settings_version": 2,
    "user": {"name": "", "initials": "", "title": "", "avatar": ""},
    # Nothing here is licensed or sold. Teams keep their shared folders here; Magis Enterprise its address.
    "portal": {"folder": "", "url": ""},
    "teams": {"folders": []},
    "ai": {
        "provider": "",  # none chosen; a preset id from providers.PRESETS (anthropic, azure, gemini, vertex, bedrock, lmstudio, rules...)
        "anthropic": {"model": "claude-opus-5-5", "effort": "medium"},
        "openai": {"base_url": "http://localhost:1234/v1", "model": "", "api_key_env": ""},
        "ollama": {"endpoint": "http://localhost:11434", "model": ""},
        "tools": {"mode": "all", "categories": [], "blocked": [], "ask_writes": True},
        "auto_run": False,
        "share_names": True, "share_fields": True, "share_rows": False, "share_selection": True,
        "audit_log": True,
        "mcp_servers": [],
    },
    "units": "feet",
}


def _merge(base: dict, extra: dict) -> None:
    for k, v in extra.items():
        if isinstance(v, dict) and isinstance(base.get(k), dict):
            _merge(base[k], v)
        else:
            base[k] = v


def org_settings() -> dict:
    f = CONFIG_DIR / "org.json"
    data = json.loads(json.dumps(DEFAULT_ORG))
    if f.exists():
        try:
            saved = json.loads(f.read_text())
            if saved.get("settings_version", 1) < 2:  # older settings: keep the user and units, reset the rest
                saved = {"units": saved.get("units", "feet"), "portal": saved.get("portal", {}),
                         "user": {k: v for k, v in (saved.get("user") or {}).items() if k in ("name", "initials", "title")}}
            _merge(data, saved)
        except (OSError, ValueError):
            pass
    return data


def save_org_settings(patch: dict) -> dict:
    data = org_settings()
    _merge(data, patch or {})
    CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    (CONFIG_DIR / "org.json").write_text(json.dumps(data, indent=1))
    return data


def audit(event: str, detail: dict) -> None:
    if not org_settings()["ai"].get("audit_log", True):
        return
    CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    with open(CONFIG_DIR / "audit.log", "a", encoding="utf-8") as f:
        f.write(json.dumps({"time": time.strftime("%Y-%m-%dT%H:%M:%S"), "event": event, **detail}, default=str) + "\n")
