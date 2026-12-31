"""Runs registered tools: validation, jobs, History as Python, and undo."""
from __future__ import annotations

import threading
import time
import traceback
import uuid

from . import data_access as da
from .registry import LAYER_TYPES, TOOLS, ToolError, load_all, validate
from .workspace import Workspace, now_iso


class Cancelled(Exception):
    pass


class Context:
    def __init__(self, ws: Workspace, job: dict | None = None):
        self.ws = ws
        self.job = job
        self.outputs: list[str] = []        # layer ids added
        self.created: list[tuple] = []      # ("gpkg", path, layer) / ("file", path, None)
        self.selection_changes: list[tuple] = []
        self.messages: list[str] = []
        self.table: dict | None = None       # tabular result to show in the app
        self.extra_undo: list = []

    def progress(self, pct: float, msg: str = "") -> None:
        if self.job is not None:
            if self.job.get("cancel"):
                raise Cancelled()
            self.job["progress"] = round(float(pct), 1)
            if msg:
                self.job["message"] = msg
            self.ws.notify("job.progress", {k: self.job[k] for k in ("id", "tool", "progress", "message")})

    def msg(self, m: str) -> None:
        self.messages.append(m)

    def select(self, layer_id: str, fids) -> None:
        old = set(self.ws.selection.get(layer_id, set()))
        self.ws.selection[layer_id] = set(int(f) for f in fids)
        self.selection_changes.append((layer_id, old))


def py_value(v) -> str:
    if isinstance(v, str):
        return repr(v)
    if isinstance(v, bool):
        return "True" if v else "False"
    return repr(v)


def python_for(ws: Workspace, tool_name: str, params: dict) -> str:
    """The step as Python that reruns outside the app with gpropy (``import gpropy as gp``)."""
    t = TOOLS[tool_name]
    parts = []
    for p in t.params:
        v = params.get(p.name)
        if v is None:
            continue
        if p.type in LAYER_TYPES:
            l = ws.find(v) if isinstance(v, str) else None
            v = (ws.rel(l.source) + (f"|{l.layer}" if l.layer else "")) if l else v
        elif p.type == "layers" and isinstance(v, list):
            vv = []
            for x in v:
                l = ws.find(x)
                vv.append((ws.rel(l.source) + (f"|{l.layer}" if l.layer else "")) if l else x)
            v = vv
        parts.append(f"{p.name}={py_value(v)}")
    return f"gp.{tool_name}({', '.join(parts)})"


def _undo_for(ws: Workspace, ctx: Context, hist: dict):
    layers_snapshot: list = []

    def undo():
        for lid in ctx.outputs:
            try:
                l, i = ws.remove(lid)
                layers_snapshot.append((l, i))
            except ToolError:
                pass
        for kind, path, lyr in ctx.created:
            try:
                if kind == "gpkg":
                    da.delete_gpkg_layer(path, lyr)
                elif kind == "file":
                    import os
                    for ext in ("", ".aux.xml", ".ovr"):
                        if os.path.exists(path + ext):
                            os.remove(path + ext)
            except Exception:  # noqa: BLE001
                pass
        for lid, old in reversed(ctx.selection_changes):
            ws.selection[lid] = old
        for f in reversed(ctx.extra_undo):
            f()
        if hist in ws.history:
            hist["undone"] = True
            ws.history.remove(hist)

    return undo


def _inherit_credits(ws: Workspace, t, vals: dict, outputs: list[str]) -> None:
    """Results made from credited data (OpenStreetMap, Copernicus and the like) carry the same credits."""
    credits: list[str] = []
    for p in t.params:
        v = vals.get(p.name)
        for x in (v if isinstance(v, list) else [v]) if (p.type in LAYER_TYPES or p.type == "layers") else []:
            l = ws.find(x) if isinstance(x, str) else None
            for c in ((l.attribution or "").split(" · ") if l else []):
                if c and c not in credits:
                    credits.append(c)
    if credits:
        for o in outputs:
            l = ws.find(o)
            if l and not l.attribution:
                l.attribution = " · ".join(credits)


def run_tool(ws: Workspace, name: str, params: dict, who: str = "You", job: dict | None = None) -> dict:
    load_all()
    if name not in TOOLS:
        raise ToolError(f"No tool named '{name}'")
    t = TOOLS[name]
    vals = validate(t, params or {})
    ctx = Context(ws, job)
    t0 = time.time()
    with ws.lock if job is None else _nolock():
        result = t.fn(ctx, **vals) or {}
    took = time.time() - t0
    _inherit_credits(ws, t, vals, ctx.outputs)
    hist = {
        "id": uuid.uuid4().hex[:8], "tool": name, "title": t.label, "who": who, "time": now_iso(),
        "params": vals, "python": python_for(ws, name, vals), "outputs": list(ctx.outputs),
        "seconds": round(took, 2), "summary": result.get("summary", ""),
    }
    with ws.lock:
        ws.history.append(hist)
        ws.push_undo(f"{t.label}", _undo_for(ws, ctx, hist))
    return {
        "tool": name, "label": t.label, "summary": result.get("summary") or f"{t.label} finished",
        "outputs": [ws.get(o).to_dict() for o in ctx.outputs if ws.find(o)],
        "table": ctx.table or result.get("table"), "messages": ctx.messages, "history": hist,
        "data": result.get("data"), "select": result.get("select"),
    }


class _nolock:
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def start_job(ws: Workspace, name: str, params: dict, who: str = "You") -> dict:
    job = {"id": uuid.uuid4().hex[:8], "tool": name, "label": TOOLS[name].label if name in TOOLS else name,
           "who": who, "status": "running", "progress": 0, "message": "Starting", "started": now_iso(),
           "result": None, "error": None, "cancel": False}
    ws.jobs[job["id"]] = job

    def work():
        try:
            res = run_tool(ws, name, params, who, job)
            job.update(status="done", progress=100, message=res["summary"], result=res, finished=now_iso())
        except Cancelled:
            job.update(status="cancelled", message="Cancelled", finished=now_iso())
        except ToolError as e:
            job.update(status="failed", error=str(e), message=str(e), finished=now_iso())
        except Exception as e:  # noqa: BLE001
            job.update(status="failed", error=f"{type(e).__name__}: {e}", message=str(e),
                       trace=traceback.format_exc(), finished=now_iso())
        ws.notify("job.done", public_job(job))

    threading.Thread(target=work, daemon=True).start()
    return public_job(job)


def public_job(j: dict) -> dict:
    return {k: v for k, v in j.items() if k not in ("cancel", "trace")}


def session_python(ws: Workspace) -> str:
    lines = [
        "# GIS Pro session, exported from History",
        f"# Project: {ws.name}",
        "# Runs with gpropy, GIS Pro in Python: pixi run python this_script.py (from GIS Pro's engine folder)",
        "import gpropy as gp",
        "",
        f"gp.open_project({(ws.project_path or ws.home).replace(chr(92), '/')!r})",
        "",
    ]
    for h in ws.history:
        lines.append(f"# {h['title']} · {h['who']} · {h['time']}")
        lines.append(h["python"])
        lines.append("")
    return "\n".join(lines)
