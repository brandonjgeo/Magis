"""Tool registry.

Every geoprocessing tool is a plain Python function registered with ``@tool``.
The same definition drives the tool dialog in the app, the assistant's plan
validation, the MCP server and the Python written to History.
"""
from __future__ import annotations

import inspect
from dataclasses import dataclass, field
from typing import Any, Callable

# Parameter types understood by the app's generated dialogs.
#   vector, raster, layer  -> a layer id in the project, or "path|layername"
#   field                  -> a field of the layer named in `of`
#   number, integer, string, bool, enum, expression, output, path, crs
#   point                  -> [lon, lat] picked on the map
#   points                 -> [[lon, lat], ...]
#   layers                 -> list of layer refs
LAYER_TYPES = {"vector", "raster", "layer"}


@dataclass
class Param:
    name: str
    type: str
    label: str = ""
    default: Any = None
    required: bool = True
    options: list[str] | None = None
    of: str | None = None          # for field params: which layer param
    geom: list[str] | None = None  # allowed geometry kinds for vector params
    help: str = ""

    def schema(self) -> dict:
        t = self.type
        if t in ("number",):
            s: dict = {"type": "number"}
        elif t == "integer":
            s = {"type": "integer"}
        elif t == "bool":
            s = {"type": "boolean"}
        elif t == "enum":
            s = {"type": "string", "enum": list(self.options or [])}
        elif t == "point":
            s = {"type": "array", "items": {"type": "number"}, "minItems": 2, "maxItems": 2}
        elif t == "points":
            s = {"type": "array", "items": {"type": "array", "items": {"type": "number"}}}
        elif t in ("layers", "fields"):
            s = {"type": "array", "items": {"type": "string"}}
        else:
            s = {"type": "string"}
        desc = self.label or self.name
        if self.help:
            desc += ". " + self.help
        if t in LAYER_TYPES:
            desc += " (layer id or 'path|layer')"
        if t in ("field", "fields") and self.of:
            desc += f" (a field of '{self.of}')"
        s["description"] = desc
        if self.default is not None:
            s["default"] = self.default
        return s

    def ui(self) -> dict:
        return {k: v for k, v in self.__dict__.items() if v is not None}


@dataclass
class Tool:
    name: str
    label: str
    category: str
    description: str
    params: list[Param]
    fn: Callable
    writes: bool = False      # changes or deletes existing data (needs consent)
    background: bool = False  # runs as a job by default
    ui_only: bool = False     # opens a dedicated pane in the app (e.g. georeference)
    also: list = field(default_factory=list)  # other categories that list this tool

    def schema(self) -> dict:
        return {
            "type": "object",
            "properties": {p.name: p.schema() for p in self.params},
            "required": [p.name for p in self.params if p.required and p.default is None],
            "additionalProperties": False,
        }

    def describe(self) -> dict:
        return {
            "name": self.name,
            "label": self.label,
            "category": self.category,
            "description": self.description,
            "params": [p.ui() for p in self.params],
            "writes": self.writes,
            "background": self.background,
            "ui_only": self.ui_only,
        }


TOOLS: dict[str, Tool] = {}

CATEGORY_ORDER = [
    "Analysis", "Raster", "Network", "3D and lidar", "Imagery", "GeoAI",
    "Data", "Cartography", "Statistics", "GRASS",
]


def P(name: str, type: str, label: str = "", default: Any = None, **kw) -> Param:
    required = kw.pop("required", default is None)
    return Param(name, type, label or name.replace("_", " ").capitalize(), default, required, **kw)


def tool(name: str, label: str, category: str, description: str, params: list[Param],
         writes: bool = False, background: bool = False, ui_only: bool = False, also: list | None = None):
    def deco(fn: Callable):
        TOOLS[name] = Tool(name, label, category, description, params, fn, writes, background, ui_only, list(also or []))
        return fn
    return deco


class ToolError(Exception):
    """A user-facing error raised by a tool (bad input, empty result, ...)."""


def validate(t: Tool, params: dict) -> dict:
    """Fill defaults and check required params and basic types."""
    out: dict = {}
    known = {p.name for p in t.params}
    params = {k: v for k, v in params.items() if not str(k).startswith("_")}  # "_..." keys are for the dialog only
    for k in params:
        if k not in known:
            raise ToolError(f"{t.label} has no parameter '{k}'")
    for p in t.params:
        v = params.get(p.name, None)
        if v is None or v == "":
            if p.default is not None:
                v = p.default
            elif p.required:
                raise ToolError(f"{t.label}: '{p.label}' is required")
            else:
                out[p.name] = None
                continue
        try:
            if p.type == "number":
                v = float(v)
            elif p.type == "integer":
                v = int(float(v))
            elif p.type == "bool":
                v = v if isinstance(v, bool) else str(v).lower() in ("1", "true", "yes", "on")
            elif p.type == "enum" and p.options and v not in p.options:
                raise ToolError(f"{t.label}: '{p.label}' must be one of {', '.join(p.options)}")
        except (TypeError, ValueError):
            raise ToolError(f"{t.label}: '{p.label}' must be a {p.type}")
        out[p.name] = v
    return out


def load_all() -> None:
    """Import every tool module so the registry is filled."""
    from .tools import vector, raster, network, data, stats, carto, mapping, datamgmt, imagery, lidar, grass, more, geoai  # noqa: F401


def by_category() -> list[dict]:
    load_all()
    from . import extensions
    hidden = extensions.hidden_categories()
    cats: dict[str, list] = {}
    for t in TOOLS.values():
        if t.category in hidden:
            continue
        for c in [t.category, *t.also]:
            if c in hidden:
                continue
            cats.setdefault(c, []).append(t.describe())
    order = CATEGORY_ORDER + sorted(c for c in cats if c not in CATEGORY_ORDER)
    return [{"name": c, "tools": cats[c]} for c in order if c in cats]


PLUGIN_ERRORS: dict[str, str] = {}


def load_plugins(folder) -> list[str]:
    """Load Python toolboxes (*.py with @tool functions) from a project's toolboxes folder."""
    import importlib.util
    from pathlib import Path
    loaded = []
    d = Path(folder)
    if not d.is_dir():
        return loaded
    for f in sorted(d.glob("*.py")):
        try:
            spec = importlib.util.spec_from_file_location(f"magis_plugin_{f.stem}", f)
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            loaded.append(f.name)
            PLUGIN_ERRORS.pop(str(f), None)
        except Exception as e:  # noqa: BLE001
            PLUGIN_ERRORS[str(f)] = f"{type(e).__name__}: {e}"
    return loaded


def fn_params(fn: Callable) -> list[str]:
    return list(inspect.signature(fn).parameters)[1:]
