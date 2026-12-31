"""The first scripting API, kept so older scripts still run. New scripts: ``import gpropy as gp``.

Scripting API: rerun History steps outside the app.

    import gispro_engine.api as gp
    gp.open_project("C:/GIS Projects/Cedar Creek")
    gp.buffer(input="data/cedar_creek.gpkg|river_centerline", distance=500, unit="feet", output="River buffer")

Every registered tool is available as gp.<tool name>(**params). Layer parameters
take "path|layer" (relative to the project folder) or the name of a layer added
in this session. Results go to the project's results.gpkg, as in the app.
"""
from __future__ import annotations

import os

from . import project as _project
from .registry import TOOLS, load_all
from .runner import run_tool
from .workspace import Workspace

_WS = Workspace(os.getcwd())


def open_project(path: str) -> Workspace:
    """Open a .gispro file, or use a folder as the project home."""
    global _WS
    _WS = Workspace(path if os.path.isdir(path) else os.path.dirname(os.path.abspath(path)))
    if path.endswith(".gispro"):
        _project.open_project(_WS, path)
    else:
        hits = [f for f in os.listdir(path) if f.endswith(".gispro")]
        if hits:
            _project.open_project(_WS, os.path.join(path, hits[0]))
    return _WS


def workspace() -> Workspace:
    return _WS


def read(ref: str):
    """Read a layer as a GeoDataFrame."""
    return _WS.read(ref)


def tools() -> list[str]:
    load_all()
    return sorted(TOOLS)


def __getattr__(name: str):
    load_all()
    if name not in TOOLS:
        raise AttributeError(f"gispro_engine.api has no tool '{name}'")

    def run(**params):
        r = run_tool(_WS, name, params, who="Script")
        print(r["summary"])
        return r
    run.__name__ = name
    run.__doc__ = TOOLS[name].description
    return run
