"""Projects, layers and tool results.

A :class:`Project` is the same thing GIS Pro desktop works on: a ``.gispro`` file (or a folder)
with layers, a coordinate system, a results geodatabase and a history. Tools write their results
to the project's results geodatabase and add them as layers, exactly as in the app, so a project
you change from Python opens in GIS Pro desktop with everything in place.
"""
from __future__ import annotations

import os
from pathlib import Path
from typing import Any, Iterable

from gispro_engine import project as _project
from gispro_engine.registry import TOOLS, ToolError, load_all
from gispro_engine.runner import run_tool
from gispro_engine.workspace import Layer as _EngineLayer
from gispro_engine.workspace import Workspace

__all__ = ["Project", "Layer", "Result", "GproError", "current", "open_project", "new_project", "set_current"]


class GproError(Exception):
    """Something gpropy or GIS Pro could not do. The message says why, in plain words."""


class Layer:
    """A layer in a project: a vector, raster, image or tile layer.

    Pass a Layer straight to a tool (``gp.buffer(roads, 100)``), or read it with :meth:`read`.
    """

    def __init__(self, project: "Project", layer: _EngineLayer):
        self._p = project
        self._l = layer

    # what the layer is
    id = property(lambda s: s._l.id, doc="The layer's id in the project.")
    name = property(lambda s: s._l.name, doc="The layer's name in the Contents pane.")
    kind = property(lambda s: s._l.kind, doc="vector, raster, image or tiles.")
    source = property(lambda s: s._l.source, doc="The data source: a file path or a URL.")
    sublayer = property(lambda s: s._l.layer, doc="The layer inside the data source (a GeoPackage table, for example).")
    geometry = property(lambda s: s._l.geometry, doc="point, line or polygon, for vector layers.")
    count = property(lambda s: s._l.count, doc="How many features (vector layers).")
    crs = property(lambda s: s._l.crs, doc="The layer's coordinate system.")

    @property
    def ref(self) -> str:
        """The layer as ``path|layer``, which tools also accept."""
        return self._l.ref()

    @property
    def visible(self) -> bool:
        return self._l.visible

    @visible.setter
    def visible(self, v: bool) -> None:
        self._l.visible = bool(v)
        self._p.ws.dirty = True

    @property
    def definition(self) -> str | None:
        """The layer's definition query (an attribute filter), or None."""
        return self._l.definition

    @definition.setter
    def definition(self, q: str | None) -> None:
        self._l.definition = q or None
        self._p.ws.invalidate(self._l)
        self._p.ws.dirty = True

    @property
    def style(self) -> dict:
        """The layer's symbology, as GIS Pro stores it."""
        return self._l.style

    def read(self, filtered: bool = True):
        """The layer's features as a GeoDataFrame (vector layers), honouring its definition query."""
        if self.kind != "vector":
            raise GproError(f"{self.name} is a {self.kind} layer. Use .path to open it with rasterio.")
        return self._p.ws.read(self.id, use_definition=filtered)

    @property
    def path(self) -> str:
        """A file path for the layer's data (rasters and images)."""
        return self._p.ws.raster_path(self.id) if self.kind in ("raster", "image") else self.source

    def to_dict(self) -> dict:
        return self._l.to_dict()

    def __str__(self) -> str:
        return self.ref

    def __repr__(self) -> str:
        extra = f", {self.count} features" if self.count is not None else ""
        return f"<Layer {self.name!r} ({self.kind}{', ' + self.geometry if self.geometry else ''}{extra})>"


class Result:
    """What a tool returns: a short summary, the layers it made, and any table or values."""

    def __init__(self, project: "Project", raw: dict):
        self._p = project
        self.raw = raw
        self.tool: str = raw.get("tool", "")
        self.summary: str = raw.get("summary", "")
        self.messages: list = raw.get("messages") or []
        self.data = raw.get("data")
        self.python: str = (raw.get("history") or {}).get("python", "")
        self.seconds: float = (raw.get("history") or {}).get("seconds", 0.0)
        self.outputs: list[Layer] = []
        for o in raw.get("outputs") or []:
            l = project.ws.find(o.get("id")) if isinstance(o, dict) else None
            if l:
                self.outputs.append(Layer(project, l))

    @property
    def output(self) -> Layer | None:
        """The first layer the tool made, if any."""
        return self.outputs[0] if self.outputs else None

    @property
    def table(self):
        """The tool's table (statistics, for example) as a pandas DataFrame, or None."""
        t = self.raw.get("table")
        if not t:
            return None
        import pandas as pd
        if isinstance(t, dict) and "rows" in t:
            cols = [c["name"] if isinstance(c, dict) else c for c in t.get("columns", [])] or None
            return pd.DataFrame(t["rows"], columns=cols)
        return pd.DataFrame(t)

    def read(self):
        """The first output as a GeoDataFrame."""
        if not self.output:
            raise GproError(f"{self.tool} made no layer.")
        return self.output.read()

    def __str__(self) -> str:
        return self.summary

    def __repr__(self) -> str:
        outs = ", ".join(o.name for o in self.outputs)
        return f"<Result {self.tool}: {self.summary!r}{' -> ' + outs if outs else ''}>"


def _to_param(project: "Project", name: str, ptype: str, v: Any) -> Any:
    """Turn what a script passes (a Layer, a GeoDataFrame, a Path) into what the tool expects."""
    if isinstance(v, Layer):
        return v.id if project.ws.find(v.id) else v.ref
    if isinstance(v, Path):
        return str(v)
    if ptype in ("vector", "layer") and _is_gdf(v):
        return project.write(v, f"{name} (from Python)").id
    if ptype == "layers" and isinstance(v, (list, tuple)):
        return [_to_param(project, name, "vector", x) for x in v]
    return v


def _is_gdf(v) -> bool:
    return type(v).__name__ == "GeoDataFrame"


class Project:
    """A GIS Pro project.

    >>> p = gpropy.Project.open("C:/GIS Projects/Cedar Creek/Cedar Creek floodplain.gispro")
    >>> p.layers
    >>> p.run("buffer", input="Cedar Creek", distance=500, unit="feet")
    >>> p.save()
    """

    def __init__(self, ws: Workspace):
        self.ws = ws

    # ------------------------------------------------------------- opening
    @classmethod
    def open(cls, path: str | os.PathLike) -> "Project":
        """Open a ``.gispro`` file, or a folder (its first ``.gispro``, or the folder as the project home)."""
        path = str(path)
        if not os.path.exists(path):
            raise GproError(f"There's no project at {path}.")
        if os.path.isdir(path):
            ws = Workspace(path)
            hits = sorted(f for f in os.listdir(path) if f.endswith(".gispro"))
            if hits:
                _project.open_project(ws, os.path.join(path, hits[0]))
        else:
            ws = Workspace(os.path.dirname(os.path.abspath(path)))
            _project.open_project(ws, path)
        return cls(ws)

    @classmethod
    def new(cls, name: str = "Untitled project", folder: str | os.PathLike | None = None, crs: str | None = None) -> "Project":
        """A new, empty project. Its results go to ``results.gpkg`` in ``folder`` (the current folder by default)."""
        folder = str(folder or os.getcwd())
        os.makedirs(folder, exist_ok=True)
        ws = Workspace(folder)
        ws.name = name
        if crs:
            ws.crs = crs
        return cls(ws)

    def save(self, path: str | os.PathLike | None = None) -> str:
        """Save the project (to ``path``, or where it was opened from). Returns the file's path."""
        if not path and not self.ws.project_path:
            path = os.path.join(self.ws.home, f"{self.name}.gispro")
        return _project.save(self.ws, str(path) if path else None)

    # ------------------------------------------------------------- what it holds
    name = property(lambda s: s.ws.name, lambda s, v: setattr(s.ws, "name", v), doc="The project's name.")
    path = property(lambda s: s.ws.project_path, doc="The .gispro file, once saved.")

    @property
    def crs(self) -> str:
        """The map's coordinate system, such as ``EPSG:2277``. Tools measure in it."""
        return self.ws.crs

    @crs.setter
    def crs(self, v: str) -> None:
        self.ws.crs = v
        self.ws.dirty = True

    @property
    def home(self) -> str:
        """The project folder: relative paths in tool parameters start here."""
        return self.ws.home

    @property
    def results(self) -> str:
        """Where tools write their results (the project's geodatabase)."""
        return self.ws.results_gpkg

    @property
    def layers(self) -> list[Layer]:
        """The layers, top of the Contents pane first."""
        return [Layer(self, l) for l in self.ws.layers]

    def layer(self, ref: str) -> Layer:
        """A layer by name, id or ``path|layer``."""
        try:
            return Layer(self, self.ws.resolve(ref))
        except ToolError as e:
            raise GproError(str(e)) from None

    def __getitem__(self, ref: str) -> Layer:
        return self.layer(ref)

    def __contains__(self, ref: str) -> bool:
        return self.ws.find(ref) is not None

    # ------------------------------------------------------------- data
    def add(self, path: str | os.PathLike, layer: str | None = None, name: str | None = None) -> Layer | list[Layer]:
        """Add data: any file GIS Pro reads (shapefile, GeoPackage, file geodatabase, GeoTIFF, CSV, KML…).

        A file with several layers adds them all and returns a list.
        """
        try:
            added = self.ws.add_data(str(path), layer, name)
        except ToolError as e:
            raise GproError(str(e)) from None
        self.ws.dirty = True
        out = [Layer(self, l) for l in added]
        return out[0] if len(out) == 1 else out

    def remove(self, layer: str | Layer) -> None:
        """Remove a layer from the project (its data stays on disk)."""
        lid = layer.id if isinstance(layer, Layer) else self.layer(layer).id
        self.ws.remove(lid)
        self.ws.dirty = True

    def read(self, layer: str | Layer, filtered: bool = True):
        """A vector layer's features as a GeoDataFrame."""
        return (layer if isinstance(layer, Layer) else self.layer(layer)).read(filtered)

    def write(self, gdf, name: str, style: dict | None = None) -> Layer:
        """Write a GeoDataFrame to the project's results and add it as a layer."""
        return Layer(self, self.ws.write_vector(gdf, name, style))

    # ------------------------------------------------------------- tools
    def run(self, tool: str, **params) -> Result:
        """Run a geoprocessing tool by name, as the Toolbox does. See :func:`gpropy.tools`."""
        load_all()
        if tool not in TOOLS:
            raise GproError(f"There's no tool named '{tool}'. gpropy.tools() lists them.")
        t = TOOLS[tool]
        types = {p.name: p.type for p in t.params}
        unknown = [k for k in params if k not in types]
        if unknown:
            raise GproError(f"{t.label} has no parameter {', '.join(unknown)}. It takes: {', '.join(types)}.")
        vals = {k: _to_param(self, k, types[k], v) for k, v in params.items() if v is not None}
        try:
            raw = run_tool(self.ws, tool, vals, who="Python")
        except ToolError as e:
            raise GproError(str(e)) from None
        self.ws.dirty = True
        return Result(self, raw)

    @property
    def history(self) -> list[dict]:
        """Every tool run in this project, oldest first (what the History pane shows)."""
        return list(self.ws.history)

    def script(self) -> str:
        """The project's history as a Python script that reruns it with gpropy."""
        lines = ["import gpropy as gp", "", f"gp.open_project({self.path or self.home!r})"]
        lines += [h["python"] for h in self.ws.history if h.get("python")]
        return "\n".join(lines) + "\n"

    def undo(self) -> str | None:
        """Undo the last change. Returns what was undone."""
        return self.ws.undo()

    def redo(self) -> str | None:
        return self.ws.redo()

    def package(self, out: str | os.PathLike) -> dict:
        """Package the project and all its data as one ``.gisprox`` file to share."""
        return _project.package(self.ws, str(out))

    # ------------------------------------------------------------- everything else in the app
    @property
    def desktop(self):
        """Every GIS Pro desktop action on this project, by area: ``p.desktop.layer.table(id=...)``."""
        from .desktop import Desktop
        return Desktop(self)

    def __repr__(self) -> str:
        return f"<Project {self.name!r}: {len(self.ws.layers)} layers, {self.crs}{', ' + self.path if self.path else ''}>"


_CURRENT: Project | None = None


def current() -> Project:
    """The project tools run in when you call them as ``gp.<tool>(...)``. A new project in the current folder by default."""
    global _CURRENT
    if _CURRENT is None:
        _CURRENT = Project.new()
    return _CURRENT


def set_current(p: Project) -> Project:
    global _CURRENT
    _CURRENT = p
    return p


def open_project(path: str | os.PathLike) -> Project:
    """Open a project and make it the current one."""
    return set_current(Project.open(path))


def new_project(name: str = "Untitled project", folder: str | os.PathLike | None = None, crs: str | None = None) -> Project:
    """Start a new project and make it the current one."""
    return set_current(Project.new(name, folder, crs))


def _iter_layers(xs: Iterable) -> list:
    return list(xs)
