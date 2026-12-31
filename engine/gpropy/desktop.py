"""Everything GIS Pro desktop can do, from Python.

GIS Pro desktop's interface talks to its engine through a set of actions: add data, symbolize a
layer, select by attribute, edit features, build a layout, manage the catalog, publish, share with
a team, and so on. This module gives you each of those actions as a Python function, on a project:

    p = gp.open_project("Cedar Creek floodplain.gispro")
    parcels = p["Parcels"]
    p.desktop.layer.fields(id=parcels.id)              # field names and types
    p.desktop.layer.table(id=parcels.id, limit=20)     # rows, as the attribute table shows them
    p.desktop.select.set(layer=parcels.id, fids=[1, 2, 3])
    p.desktop.select.export(layer=parcels.id, driver="GPKG", out="chosen.gpkg")
    p.desktop.undo()
    p.desktop.methods()                                 # every action, by area

They are the same functions the app calls, so they behave exactly as the app does.
"""
from __future__ import annotations

import inspect
import threading
from typing import Any

__all__ = ["Desktop", "methods"]

_LOCK = threading.RLock()


def _rpc():
    from gispro_engine import rpc
    return rpc


def methods(area: str | None = None) -> list[str]:
    """Every desktop action as ``area.name`` (``layer.add``, ``select.set``...)."""
    names = sorted(_rpc().METHODS)
    return [n for n in names if not area or n.split(".")[0] == area]


def _pyname(n: str) -> str:
    return n.replace("-", "_")


class Desktop:
    """The desktop actions for one project, grouped by area: ``p.desktop.layer``, ``p.desktop.select``..."""

    def __init__(self, project):
        self._p = project

    def call(self, method: str, **params) -> Any:
        """Run one desktop action by its full name, such as ``"layer.add"``."""
        rpc = _rpc()
        fn = rpc.METHODS.get(method)
        if fn is None:
            raise AttributeError(f"GIS Pro desktop has no action '{method}'. Desktop.methods() lists them.")
        from ._core import GproError
        from gispro_engine.registry import ToolError
        with _LOCK:
            prev = rpc.WS
            rpc.WS = self._p.ws
            try:
                return fn(**params)
            except ToolError as e:
                raise GproError(str(e)) from None
            finally:
                self._p.ws = rpc.WS  # project.new and project.open start a new workspace
                rpc.WS = prev

    def methods(self, area: str | None = None) -> list[str]:
        return methods(area)

    def __getattr__(self, area: str):
        if area.startswith("_"):
            raise AttributeError(area)
        if area in _rpc().METHODS:  # actions without an area: undo, redo
            return _action(self, area, area)
        if not methods(area):
            raise AttributeError(f"GIS Pro desktop has no '{area}' actions. Areas: {', '.join(sorted({m.split('.')[0] for m in methods()}))}.")
        return _Area(self, area)

    def __dir__(self):
        return sorted({m.split(".")[0] for m in methods()}) + ["call", "methods"]

    def __repr__(self) -> str:
        return f"<GIS Pro desktop actions for {self._p.name!r}: {', '.join(self.__dir__()[:-2])}>"


class _Area:
    def __init__(self, d: Desktop, area: str):
        self._d, self._area = d, area

    def _names(self) -> dict[str, str]:
        return {_pyname(m.split(".", 1)[1]): m for m in methods(self._area) if "." in m}

    def __getattr__(self, name: str):
        if name.startswith("_"):
            raise AttributeError(name)
        full = self._names().get(name)
        if not full:
            raise AttributeError(f"'{self._area}' has no action '{name}'. It has: {', '.join(self._names())}.")
        return _action(self._d, full, name)

    def __dir__(self):
        return sorted(self._names())

    def __repr__(self) -> str:
        return f"<GIS Pro desktop '{self._area}' actions: {', '.join(sorted(self._names()))}>"


def _action(d: Desktop, full: str, name: str):
    fn = _rpc().METHODS[full]

    def action(*args, **kwargs):
        if args:
            kwargs = dict(inspect.signature(fn).bind(*args, **kwargs).arguments)
        return d.call(full, **kwargs)

    action.__name__ = name
    action.__qualname__ = full
    try:
        action.__signature__ = inspect.signature(fn)
    except (TypeError, ValueError):
        pass
    action.__doc__ = (fn.__doc__ or "").strip() or f"The GIS Pro desktop action '{full}'."
    return action
