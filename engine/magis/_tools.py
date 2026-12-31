"""Every Magis geoprocessing tool as a Python function.

The functions are made from the same definitions that build the tool dialogs in Magis desktop,
so they always match the app: the same names, parameters, defaults and choices. Each one has a
real signature and a docstring, so ``help(gp.buffer)`` and tab completion work.

    gp.buffer("Cedar Creek", distance=500, unit="feet")
    gp.analysis.buffer(...)      # the same tool, by its Toolbox category
    gp.raster.slope(dem="Lidar DEM, 1 m")
"""
from __future__ import annotations

import inspect
import re
from typing import Any, Callable

from magis_engine.registry import TOOLS, Tool, load_all

from ._core import Result, current

__all__ = ["tools", "tool_help", "function", "ToolGroup", "CATEGORIES"]

_TYPES: dict[str, Any] = {
    "number": float, "integer": int, "bool": bool, "string": str, "enum": str, "expression": str,
    "output": str, "path": str, "crs": str, "field": str, "transformation": str,
    "vector": "Layer | str | GeoDataFrame", "layer": "Layer | str", "raster": "Layer | str",
    "layers": "list[Layer | str]", "fields": "list[str]", "point": "tuple[float, float]", "points": "list[tuple[float, float]]",
}

# Toolbox category -> namespace: gp.analysis, gp.raster, ...
CATEGORIES = {
    "Analysis": "analysis", "Raster": "raster", "Data": "data", "Statistics": "stats", "Network": "network",
    "Imagery": "imagery", "Cartography": "carto", "3D and lidar": "lidar", "GRASS": "grass",
    "GeoAI": "geoai",
}
_FUNCS: dict[str, Callable] = {}


def _slug(cat: str) -> str:
    return CATEGORIES.get(cat) or re.sub(r"[^a-z0-9]+", "_", cat.lower()).strip("_") or "other"


def _describe(p) -> str:
    t = {"vector": "vector layer", "raster": "raster layer", "layer": "layer", "layers": "list of layers",
         "field": f"field of {p.of}" if p.of else "field name",
         "fields": f"list of fields of {p.of}" if p.of else "list of field names", "enum": "one of " + ", ".join(repr(o) for o in (p.options or [])),
         "output": "name of the output layer", "point": "(x, y) in longitude and latitude", "points": "list of (x, y)",
         "crs": "coordinate system, such as 'EPSG:2277'"}.get(p.type, p.type)
    parts = [p.label or p.name]
    if p.help:
        parts.append(p.help)
    if p.geom:
        parts.append("Geometry: " + ", ".join(p.geom) + ".")
    text = ". ".join(x.rstrip(".") for x in parts) + "."
    if p.default is not None:
        text += f" Default {p.default!r}."
    return f"{p.name} : {t}{'' if p.required else ', optional'}\n    {text}"


def _doc(t: Tool) -> str:
    lines = [t.description.strip() or t.label, "", f"Magis Toolbox: {t.category} > {t.label}."]
    if t.writes:
        lines.append("This tool changes existing data.")
    lines += ["", "Parameters", "----------"]
    lines += [_describe(p) for p in t.params]
    lines += ["project : Project, optional", "    The project to run in. The current project by default.",
              "", "Returns", "-------", "Result", "    The summary, the layers the tool made (.outputs), and any table (.table)."]
    return "\n".join(lines)


def function(name: str) -> Callable[..., Result]:
    """The tool as a function (made once, then reused)."""
    if name in _FUNCS:
        return _FUNCS[name]
    load_all()
    if name not in TOOLS:
        raise AttributeError(f"Magis has no tool named '{name}'. magis.tools() lists them.")
    t = TOOLS[name]
    req = [p for p in t.params if p.required]
    opt = [p for p in t.params if not p.required]
    params = [inspect.Parameter(p.name, inspect.Parameter.POSITIONAL_OR_KEYWORD, annotation=_TYPES.get(p.type, Any)) for p in req]
    params += [inspect.Parameter(p.name, inspect.Parameter.POSITIONAL_OR_KEYWORD, default=p.default, annotation=_TYPES.get(p.type, Any)) for p in opt]
    params.append(inspect.Parameter("project", inspect.Parameter.KEYWORD_ONLY, default=None))
    sig = inspect.Signature(params, return_annotation=Result)

    def run(*args, **kwargs) -> Result:
        b = sig.bind(*args, **kwargs)
        proj = b.arguments.pop("project", None) or current()
        return proj.run(name, **b.arguments)

    run.__name__ = run.__qualname__ = name
    run.__signature__ = sig
    run.__doc__ = _doc(t)
    run.__module__ = "magis"
    _FUNCS[name] = run
    return run


class ToolGroup:
    """The tools of one Toolbox category, as functions: ``gp.raster.slope(...)``."""

    def __init__(self, category: str):
        self._category = category

    def _names(self) -> list[str]:
        load_all()
        return sorted(n for n, t in TOOLS.items() if not t.ui_only and (t.category == self._category or self._category in (t.also or [])))

    def __getattr__(self, name: str):
        if name.startswith("_"):
            raise AttributeError(name)
        if name not in self._names():
            raise AttributeError(f"The {self._category} tools have no '{name}'. dir() lists them.")
        return function(name)

    def __dir__(self):
        return self._names()

    def __repr__(self) -> str:
        return f"<Magis {self._category} tools: {', '.join(self._names())}>"


def tools(category: str | None = None) -> list[dict]:
    """Every tool: its name, Toolbox label, category and a one-line description.

    ``category`` filters by Toolbox category ("Raster") or namespace ("raster").
    """
    load_all()
    out = []
    for n, t in sorted(TOOLS.items()):
        if t.ui_only:
            continue
        if category and category.lower() not in (t.category.lower(), _slug(t.category)):
            continue
        out.append({"name": n, "label": t.label, "category": t.category, "namespace": _slug(t.category),
                    "description": (t.description or "").split(". ")[0].rstrip(".") + "."})
    return out


def tool_help(name: str) -> str:
    """A tool's full description and parameters."""
    f = function(name)
    return f"{name}{f.__signature__}\n\n{f.__doc__}"
