"""Workspace: the open project, its layers, selection, history and undo stack.

The engine holds exactly one workspace per process. Layers point at data on
disk (GeoPackage, file geodatabase, shapefile, GeoTIFF, ...). Tool results are
written to the project's results GeoPackage and added as new layers; they
never overwrite the user's inputs.
"""
from __future__ import annotations

import json
import math
import os
import re
import shutil
import threading
import time
import uuid
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

import numpy as np

from .registry import ToolError

VECTOR_EXT = {".gpkg", ".shp", ".geojson", ".json", ".gdb", ".fgb", ".parquet", ".geoparquet",
              ".kml", ".gml", ".csv", ".sqlite", ".tab", ".mif", ".gpx", ".zip"}
RASTER_EXT = {".tif", ".tiff", ".vrt", ".img", ".jp2", ".png", ".jpg", ".jpeg", ".asc", ".nc", ".dem"}

PALETTE = ["#0a84ff", "#ff9f0a", "#30d158", "#bf5af2", "#ff375f", "#64d2ff", "#ffd60a", "#ac8e68"]


def slug(s: str) -> str:
    s = re.sub(r"[^0-9a-zA-Z]+", "_", s.strip().lower()).strip("_")
    return (s or "layer")[:60]


def now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S")


@dataclass
class Layer:
    id: str
    name: str
    kind: str                 # vector | raster | image | tiles
    source: str               # absolute path or URL
    layer: str | None = None  # layer name inside the data source
    geometry: str | None = None  # point | line | polygon (vector)
    visible: bool = True
    opacity: float = 1.0
    style: dict = field(default_factory=dict)
    crs: str | None = None
    count: int | None = None
    is_new: bool = False
    georef: dict | None = None    # for unreferenced scans: display corners and GCPs
    definition: str | None = None  # attribute filter (definition query)
    group: str | None = None  # the id of the group layer it's in (see Workspace.groups)
    attribution: str | None = None  # the data credit its source requires, shown on the map, in layouts and when published

    def ref(self) -> str:
        return f"{self.source}|{self.layer}" if self.layer else self.source

    def to_dict(self) -> dict:
        return asdict(self)


class Workspace:
    def __init__(self, home: str | os.PathLike | None = None):
        self.lock = threading.RLock()
        self.layers: list[Layer] = []
        self.selection: dict[str, set[int]] = {}
        self.history: list[dict] = []
        self.undo_stack: list[dict] = []
        self.redo_stack: list[dict] = []
        self.jobs: dict[str, dict] = {}
        self.cache: dict[str, tuple[float, Any]] = {}
        self.project_path: str | None = None
        self.name = "Untitled project"
        self.crs = "EPSG:2277"
        self.bookmarks: list[dict] = []
        # group layers: {"id", "name", "visible", "open"}. Members are the layers whose .group is the id;
        # they sit next to each other in the drawing order (see tidy_groups).
        self.groups: list[dict] = []
        self.view: dict = {}
        self.layout: dict = {}
        self.basemap = "auto"  # follows the light or dark theme
        self.world = "Earth"  # the body this map is on: Earth, Moon, Mars...
        self.container = False  # the project owns its folder: packages and portal shares carry all of it
        self.team = None  # a team project: where it's shared, its version, and whether you're editing it
        self.folders: list[str] = []
        self.default_gdb: str | None = None  # where tool results go; the project's results.gpkg when unset
        self.connections: list[dict] = []
        self.pipelines: list[dict] = []  # analytics pipelines (see pipelines.py)
        self.dirty = False
        self.notify = lambda method, params: None  # set by the RPC server
        # several maps and layouts in one project (see maps.py): the open ones live on the workspace
        from . import maps as _maps
        _maps.ensure(self)
        self.set_home(home or Path.cwd())

    # ------------------------------------------------------------------ paths
    def set_home(self, home) -> None:
        self.home = str(Path(home).resolve())
        if self.home not in self.folders:
            self.folders.insert(0, self.home)

    @property
    def results_gpkg(self) -> str:
        """The default geodatabase: tool results and new layers go here (a GeoPackage or file geodatabase)."""
        d = self.default_gdb
        if d and (d.lower().endswith(".gpkg") and Path(d).parent.is_dir() or d.lower().endswith(".gdb") and Path(d).is_dir()):
            return d
        return str(Path(self.home) / "results.gpkg")

    @property
    def results_dir(self) -> str:
        d = Path(self.home) / "results"
        d.mkdir(parents=True, exist_ok=True)
        return str(d)

    def rel(self, path: str) -> str:
        try:
            return os.path.relpath(path, self.home).replace("\\", "/")
        except ValueError:
            return path.replace("\\", "/")

    def abspath(self, p: str) -> str:
        if p.startswith("/vsi") or p.upper().startswith(("ZARR:", "PARQUET:")):
            return p  # GDAL virtual paths: URLs, cloud buckets, zips
        if re.match(r"^[a-zA-Z]+:", p) and not re.match(r"^[a-zA-Z]:[\\/]", p):
            return p  # PG:, WFS:, https: and similar
        return str((Path(self.home) / p).resolve()) if not os.path.isabs(p) else p

    # ----------------------------------------------------------------- layers
    def tidy_groups(self) -> None:
        """Keep each group's layers together (at its topmost layer) and forget groups with no layers."""
        known = {g["id"] for g in self.groups}
        for l in self.layers:
            if l.group and l.group not in known:
                l.group = None
        out: list[Layer] = []
        placed: set[str] = set()
        for l in self.layers:
            if not l.group:
                out.append(l)
            elif l.group not in placed:
                placed.add(l.group)
                out.extend(x for x in self.layers if x.group == l.group)
        self.layers = out
        self.groups = [g for g in self.groups if g["id"] in placed]

    def get(self, layer_id: str) -> Layer:
        for l in self.layers:
            if l.id == layer_id:
                return l
        raise ToolError(f"No layer '{layer_id}' in the project")

    def find(self, ref: str) -> Layer | None:
        for l in self.layers:
            if ref in (l.id, l.name, l.ref()):
                return l
        low = str(ref).lower()
        for l in self.layers:
            if l.name.lower() == low or (l.layer and l.layer.lower() == low):
                return l
        return None

    def resolve(self, ref: str) -> Layer:
        """A layer id, a layer name, or 'path|layer' for data not on the map."""
        if ref is None:
            raise ToolError("A layer is required")
        l = self.find(ref)
        if l:
            return l
        path, _, lyr = str(ref).partition("|")
        path = self.abspath(path)
        if not (os.path.exists(path) or ":" in path[2:]):
            raise ToolError(f"Cannot find layer or file '{ref}'")
        kind = "raster" if Path(path).suffix.lower() in RASTER_EXT else "vector"
        return Layer(id="adhoc", name=lyr or Path(path).stem, kind=kind, source=path, layer=lyr or None)

    def new_id(self, base: str) -> str:
        base = slug(base)
        ids = {l.id for l in self.layers}
        i, cand = 1, base
        while cand in ids:
            i += 1
            cand = f"{base}_{i}"
        return cand

    def insert(self, layer: Layer, index: int = 0) -> Layer:
        self.layers.insert(index, layer)
        self.dirty = True
        return layer

    def remove(self, layer_id: str) -> tuple[Layer, int]:
        l = self.get(layer_id)
        i = self.layers.index(l)
        self.layers.remove(l)
        self.selection.pop(layer_id, None)
        self.dirty = True
        return l, i

    def add_data(self, path: str, layer: str | None = None, name: str | None = None) -> list[Layer]:
        """Add a file (or one layer inside it) to the map."""
        from . import data_access as da
        if str(path).startswith(("http://", "https://")) and "{z}" in str(path):
            l = Layer(self.new_id(name or "tiles"), name or "Tile layer", "tiles", str(path),
                      crs="EPSG:3857", style={"type": "tiles"}, is_new=True)
            return [self.insert(l)]
        path = self.abspath(path)
        ext = Path(path).suffix.lower()
        added: list[Layer] = []
        if ext == ".pdf":
            return [self.insert(self.pdf_page_layer(path, layer, name))]
        from .catalog_ops import raster_only_ext
        if (ext in RASTER_EXT or ext in raster_only_ext()) and not layer:
            info = da.raster_info(path)
            kind = "raster" if info.get("crs") else "image"
            l = Layer(self.new_id(name or Path(path).stem), name or Path(path).name, kind, path,
                      crs=info.get("crs"), style=da.default_raster_style(info), is_new=True)
            if kind == "image":
                l.georef = {"gcps": [], "transform": "1st order polynomial", "corners": None,
                            "width": info["width"], "height": info["height"]}
            added.append(self.insert(l))
            return added
        names = [layer] if layer else da.vector_layers(path)
        for i, lyr in enumerate(names):
            meta = da.vector_meta(path, lyr)
            nm = name if (name and len(names) == 1) else (lyr if lyr else Path(path).stem)
            l = Layer(self.new_id(nm), nm, "vector", path, lyr, meta["geometry"], crs=meta["crs"],
                      count=meta["count"], is_new=True,
                      style=da.default_vector_style(meta["geometry"], len(self.layers) + i))
            added.append(self.insert(l))
        return added

    def pdf_page_layer(self, path: str, page=None, name: str | None = None) -> Layer:
        """A page of a PDF (a scanned or exported map) as an image to georeference.

        The page is drawn to a PNG in the project's results at about 200 dpi (at most 8000 pixels across),
        then georeferenced like any scanned image. page counts from 1; it can also be "page 3".
        """
        import re as _re
        from . import data_access as da
        try:
            import pypdfium2 as pdfium
        except ImportError as e:  # pragma: no cover - installed with the engine
            raise ToolError("Reading PDFs needs pypdfium2: run pixi install in the engine folder") from e
        n = int(_re.sub(r"\D", "", str(page)) or 1) if page else 1
        try:
            doc = pdfium.PdfDocument(path)
        except Exception as e:  # noqa: BLE001
            raise ToolError(f"Could not open the PDF: {e}") from e
        try:
            pages = len(doc)
            if not 1 <= n <= pages:
                raise ToolError(f"The PDF has {pages} page{'s' if pages != 1 else ''}; there is no page {n}")
            pg = doc[n - 1]
            w_pt, h_pt = pg.get_size()
            scale = min(200 / 72, 8000 / max(w_pt, h_pt, 1))
            img = pg.render(scale=scale).to_pil().convert("RGB")
        finally:
            doc.close()
        stem = Path(path).stem
        out = Path(self.results_dir) / f"{slug(stem)}_page{n}.png"
        out.parent.mkdir(parents=True, exist_ok=True)
        img.save(out)
        info = da.raster_info(str(out))
        label = name or (f"{stem} (page {n} of {pages})" if pages > 1 else stem)
        l = Layer(self.new_id(label), label, "image", str(out), crs=None, style=da.default_raster_style(info), is_new=True)
        l.georef = {"gcps": [], "transform": "1st order polynomial", "corners": None, "width": info["width"], "height": info["height"],
                    "pdf": {"path": str(path), "page": n, "pages": pages}}
        return l

    # ------------------------------------------------------------ data access
    def _mtime(self, path: str) -> float:
        try:
            p = Path(path)
            if p.is_dir():
                return max((f.stat().st_mtime for f in p.iterdir()), default=0)
            return p.stat().st_mtime
        except OSError:
            return 0.0

    def read(self, ref, use_definition: bool = True):
        """Read a vector layer as a GeoDataFrame indexed by feature id."""
        from . import data_access as da
        l = ref if isinstance(ref, Layer) else self.resolve(ref)
        if l.kind != "vector":
            raise ToolError(f"{l.name} is not a vector layer")
        key = l.ref()
        mt = self._mtime(l.source)
        hit = self.cache.get(key)
        if hit and hit[0] == mt:
            gdf = hit[1]
        else:
            gdf = da.read_vector(l.source, l.layer)
            self.cache[key] = (mt, gdf)
        if use_definition and l.definition:
            try:
                gdf = gdf.query(l.definition, engine="python")
            except Exception as e:  # noqa: BLE001
                raise ToolError(f"Definition query on {l.name} failed: {e}")
        return gdf

    def invalidate(self, l: Layer) -> None:
        self.cache.pop(l.ref(), None)

    def raster_path(self, ref) -> str:
        l = ref if isinstance(ref, Layer) else self.resolve(ref)
        if l.kind not in ("raster", "image"):
            raise ToolError(f"{l.name} is not a raster layer")
        return l.source

    def project_crs(self):
        from pyproj import CRS
        return CRS.from_user_input(self.crs)

    # ---------------------------------------------------------------- outputs
    def write_vector(self, gdf, name: str, style: dict | None = None, ctx=None) -> Layer:
        from . import data_access as da
        if gdf is None or len(gdf) == 0:
            raise ToolError(f"{name}: the result has no features")
        lyr = self._unique_gpkg_layer(slug(name))
        da.write_vector(gdf, self.results_gpkg, lyr)
        meta = da.vector_meta(self.results_gpkg, lyr)
        l = Layer(self.new_id(name), name, "vector", self.results_gpkg, lyr, meta["geometry"],
                  crs=meta["crs"], count=meta["count"], is_new=True,
                  style=style or da.default_vector_style(meta["geometry"], len(self.layers)))
        self.insert(l)
        if ctx is not None:
            ctx.outputs.append(l.id)
            ctx.created.append(("gpkg", self.results_gpkg, lyr))
        return l

    def write_table(self, df, name: str, ctx=None) -> Layer:
        """Write a non-spatial table to the results GeoPackage and add it."""
        import geopandas as gpd
        from . import data_access as da
        lyr = self._unique_gpkg_layer(slug(name))
        da.write_table(df, self.results_gpkg, lyr)
        l = Layer(self.new_id(name), name, "vector", self.results_gpkg, lyr, None, count=len(df), is_new=True,
                  style={"type": "table"})
        self.insert(l)
        if ctx is not None:
            ctx.outputs.append(l.id)
            ctx.created.append(("gpkg", self.results_gpkg, lyr))
        return l

    def raster_out(self, name: str) -> str:
        base = Path(self.results_dir) / (slug(name) + ".tif")
        i = 1
        while base.exists():
            i += 1
            base = Path(self.results_dir) / f"{slug(name)}_{i}.tif"
        return str(base)

    def add_raster_output(self, path: str, name: str, style: dict | None = None, ctx=None) -> Layer:
        from . import data_access as da
        info = da.raster_info(path)
        l = Layer(self.new_id(name), name, "raster", path, crs=info.get("crs"), is_new=True,
                  style=style or da.default_raster_style(info))
        self.insert(l)
        if ctx is not None:
            ctx.outputs.append(l.id)
            ctx.created.append(("file", path, None))
        return l

    def _unique_gpkg_layer(self, base: str) -> str:
        from . import data_access as da
        existing = set(da.vector_layers(self.results_gpkg)) if os.path.exists(self.results_gpkg) else set()
        cand, i = base, 1
        while cand in existing:
            i += 1
            cand = f"{base}_{i}"
        return cand

    # ---------------------------------------------------------------- summary
    def context(self, include_rows: bool = False, max_rows: int = 5) -> dict:
        """What the agent is allowed to see: names, fields, CRS, selection."""
        out = []
        for l in self.layers:
            d: dict = {"id": l.id, "name": l.name, "kind": l.kind, "geometry": l.geometry, "crs": l.crs,
                       "visible": l.visible, "count": l.count}
            if l.kind == "vector":
                try:
                    gdf = self.read(l)
                    d["fields"] = {c: str(gdf[c].dtype) for c in gdf.columns if c != "geometry"}
                    if include_rows:
                        d["sample_rows"] = json.loads(gdf.drop(columns="geometry", errors="ignore")
                                                      .head(max_rows).to_json(orient="records", default_handler=str))
                except Exception:  # noqa: BLE001
                    d["fields"] = {}
            sel = self.selection.get(l.id)
            if sel:
                d["selected"] = len(sel)
            out.append(d)
        return {"project": self.name, "crs": self.crs, "layers": out}

    def state(self) -> dict:
        return {
            "name": self.name,
            "path": self.project_path,
            "home": self.home,
            "container": bool(self.container),
            "crs": self.crs,
            "dirty": self.dirty,
            "layers": [l.to_dict() for l in self.layers],
            "selection": {k: sorted(v) for k, v in self.selection.items() if v},
            "bookmarks": self.bookmarks,
            "pipelines": [{"id": p["id"], "name": p["name"], "steps": len(p.get("steps") or []), "schedule": (p.get("schedule") or {}).get("kind", "off"),
                           "enabled": p.get("enabled", True), "ok": (p.get("last_run") or {}).get("ok"), "created_by": p.get("created_by", "You")}
                          for p in self.pipelines],
            "groups": [g for g in self.groups if any(l.group == g["id"] for l in self.layers)],
            "view": self.view,
            "layout": self.layout,
            "basemap": self.basemap,
            "world": self.world,
            "team": self.team,
            "can_undo": bool(self.undo_stack),
            "can_redo": bool(self.redo_stack),
            "undo_label": self.undo_stack[-1]["label"] if self.undo_stack else None,
            "folders": self.folders,
            "connections": self.connections,
            "default_gdb": self.results_gpkg,
            **self._maps_state(),
        }

    def _maps_state(self) -> dict:
        from . import maps as _maps
        return _maps.state(self)

    # ------------------------------------------------------------------- undo
    def push_undo(self, label: str, undo, redo=None) -> None:
        self.undo_stack.append({"label": label, "undo": undo, "redo": redo})
        self.redo_stack.clear()
        self.dirty = True

    def undo(self) -> str | None:
        if not self.undo_stack:
            return None
        e = self.undo_stack.pop()
        e["undo"]()
        if e.get("redo"):
            self.redo_stack.append(e)
        self.dirty = True
        return e["label"]

    def redo(self) -> str | None:
        if not self.redo_stack:
            return None
        e = self.redo_stack.pop()
        e["redo"]()
        self.undo_stack.append(e)
        self.dirty = True
        return e["label"]


def unit_factor(unit: str) -> float:
    """Meters per unit."""
    u = (unit or "meters").lower()
    return {
        "meters": 1.0, "meter": 1.0, "m": 1.0,
        "kilometers": 1000.0, "km": 1000.0,
        "feet": 0.3048006096, "foot": 0.3048006096, "ft": 0.3048006096, "us survey feet": 0.3048006096,
        "international feet": 0.3048,
        "miles": 1609.347219, "mile": 1609.347219, "mi": 1609.347219,
        "yards": 0.9144,
    }.get(u, 1.0)


def crs_unit_factor(crs) -> float:
    try:
        return float(crs.axis_info[0].unit_conversion_factor)
    except Exception:  # noqa: BLE001
        return 1.0


def projected(gdf, ws: Workspace):
    """Return gdf in a projected CRS (the layer's own if projected, else the project's)."""
    if gdf.crs is None:
        raise ToolError("The layer has no coordinate system. Use Define projection first.")
    if gdf.crs.is_geographic:
        return gdf.to_crs(ws.project_crs())
    return gdf


def distance_in_crs(value: float, unit: str, crs) -> float:
    return float(value) * unit_factor(unit) / crs_unit_factor(crs)


def to_unit(value_crs_units: float, crs, unit: str) -> float:
    return value_crs_units * crs_unit_factor(crs) / unit_factor(unit)


def area_unit(value_crs_units2: float, crs, unit: str) -> float:
    f = crs_unit_factor(crs)
    m2 = value_crs_units2 * f * f
    return {"acres": m2 / 4046.8564224, "hectares": m2 / 10000, "square meters": m2,
            "square feet": m2 / 0.09290341161, "square miles": m2 / 2589988.110336,
            "square kilometers": m2 / 1e6}.get(unit, m2)


def jsonable(v):
    if isinstance(v, (np.integer,)):
        return int(v)
    if isinstance(v, (np.floating,)):
        f = float(v)
        return None if math.isnan(f) else f
    if isinstance(v, float) and math.isnan(v):
        return None
    if isinstance(v, (np.bool_,)):
        return bool(v)
    if hasattr(v, "isoformat"):
        return v.isoformat()
    return v
