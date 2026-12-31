# SPDX-License-Identifier: Apache-2.0
"""Analytics pipelines: a saved chain of tool steps, run on demand or on a schedule.

A pipeline is part of the project (saved in the .gispro file). Each step is one GIS Pro tool call; a step can use
an earlier step's output layer as "$step1", "$step2"... Pipelines come from the Pipelines pane or from the agent
(it proposes one; you save it). A run keeps a log, and by default replaces the layers its previous run made, so a
scheduled pipeline doesn't pile up copies.

Schedules run while GIS Pro has the project open. To run one when GIS Pro is closed, have the operating system's
scheduler (Windows Task Scheduler, cron) start:
    python -m gispro_engine.pipelines --project <file.gispro> --run <pipeline name or id>   (or --due)
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import threading
import time
import uuid
from datetime import datetime, timedelta

from .registry import TOOLS, ToolError, load_all

SCHEDULES = ("off", "interval", "daily", "weekly", "on_open")
DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]


def _now() -> datetime:
    return datetime.now().replace(microsecond=0)


def _iso(d: datetime | None) -> str | None:
    return d.isoformat() if d else None


def _parse(s: str | None) -> datetime | None:
    try:
        return datetime.fromisoformat(s) if s else None
    except ValueError:
        return None


def clean_schedule(s: dict | None) -> dict:
    s = dict(s or {})
    kind = s.get("kind") if s.get("kind") in SCHEDULES else "off"
    out = {"kind": kind}
    if kind == "interval":
        out["minutes"] = max(5, min(60 * 24 * 7, int(s.get("minutes") or 60)))
    if kind in ("daily", "weekly"):
        at = str(s.get("at") or "06:00")
        out["at"] = at if re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", at) else "06:00"
    if kind == "weekly":
        days = [int(d) for d in (s.get("days") or [0]) if str(d).isdigit() and 0 <= int(d) <= 6]
        out["days"] = sorted(set(days)) or [0]
    return out


def describe_schedule(s: dict) -> str:
    k = s.get("kind", "off")
    if k == "interval":
        m = s.get("minutes", 60)
        return f"Every {m // 60} hours" if m % 60 == 0 and m >= 120 else "Every hour" if m == 60 else f"Every {m} minutes"
    if k == "daily":
        return f"Every day at {s.get('at', '06:00')}"
    if k == "weekly":
        return f"{', '.join(DAYS[d] for d in s.get('days', [0]))} at {s.get('at', '06:00')}"
    if k == "on_open":
        return "When the project opens"
    return "Not scheduled"


def next_run(p: dict, now: datetime | None = None) -> datetime | None:
    """When the schedule next fires, after the last run (or now)."""
    s = p.get("schedule") or {}
    k = s.get("kind", "off")
    if not p.get("enabled", True) or k in ("off", "on_open"):
        return None
    now = now or _now()
    last = _parse((p.get("last_run") or {}).get("at"))
    if k == "interval":
        return (last + timedelta(minutes=s.get("minutes", 60))) if last else now
    hh, mm = map(int, s.get("at", "06:00").split(":"))
    start = last or (now - timedelta(minutes=1))
    d = start.replace(hour=hh, minute=mm, second=0)
    if d <= start:
        d += timedelta(days=1)
    if k == "weekly":
        days = s.get("days", [0])
        for _ in range(8):
            if d.weekday() in days:
                break
            d += timedelta(days=1)
    return d


def is_due(p: dict, now: datetime | None = None) -> bool:
    n = next_run(p, now)
    return bool(n and n <= (now or _now()))


# --------------------------------------------------------------------------------------- storing
def public(p: dict) -> dict:
    n = next_run(p)
    return {**p, "schedule_text": describe_schedule(p.get("schedule") or {}), "next_run": _iso(n), "runs": (p.get("runs") or [])[-10:]}


def find(ws, ref: str) -> dict:
    for p in ws.pipelines:
        if p["id"] == ref or p["name"].lower() == str(ref).lower():
            return p
    raise ToolError(f"No pipeline named {ref}")


def save(ws, data: dict, who: str = "You") -> dict:
    """Make or update a pipeline. Steps are checked against the tools; a missing tool is refused."""
    load_all()
    name = str(data.get("name") or "").strip()
    if not name:
        raise ToolError("Give the pipeline a name")
    steps = []
    for i, s in enumerate(data.get("steps") or []):
        t = TOOLS.get(s.get("tool", ""))
        if not t:
            raise ToolError(f"Step {i + 1}: no tool named {s.get('tool')}")
        params = s.get("params")
        if params is None:
            try:
                params = json.loads(s.get("params_json") or "{}")
            except ValueError:
                raise ToolError(f"Step {i + 1}: the parameters are not valid JSON")
        steps.append({"title": s.get("title") or t.label, "tool": t.name, "label": t.label, "params": params, "writes": t.writes})
    if not steps:
        raise ToolError("A pipeline needs at least one step")
    old = next((p for p in ws.pipelines if p["id"] == data.get("id")), None)
    if any(p["name"].lower() == name.lower() and p is not old for p in ws.pipelines):
        raise ToolError(f"There's already a pipeline called {name}")
    p = old or {"id": "pl" + uuid.uuid4().hex[:8], "created": _iso(_now()), "created_by": who, "runs": [], "outputs": []}
    p.update(name=name, description=str(data.get("description") or ""), steps=steps,
             schedule=clean_schedule(data.get("schedule")), enabled=bool(data.get("enabled", True)),
             replace=bool(data.get("replace", True)), modified=_iso(_now()))
    if not old:
        ws.pipelines.append(p)
    ws.dirty = True
    return public(p)


def delete(ws, ref: str) -> None:
    p = find(ws, ref)
    ws.pipelines.remove(p)
    ws.dirty = True


# ------------------------------------------------------------------------------------------ running
_running: set[str] = set()


def run(ws, ref: str, who: str = "Pipeline", trigger: str = "manual") -> dict:
    """Run every step in order. Stops at the first failure; the log says which step and why."""
    from . import assistant, runner
    p = find(ws, ref)
    if p["id"] in _running:
        raise ToolError(f"{p['name']} is already running")
    _running.add(p["id"])
    t0 = time.time()
    log = {"at": _iso(_now()), "trigger": trigger, "ok": True, "steps": [], "outputs": []}
    outputs: list[list[str]] = []
    try:
        ws.notify("pipeline.run", {"id": p["id"], "status": "running", "name": p["name"]})
        for i, s in enumerate(p["steps"]):
            try:
                params = assistant.resolve_refs(s.get("params", {}), outputs)
                r = runner.run_tool(ws, s["tool"], params, f"{who}: {p['name']}")
            except Exception as e:  # noqa: BLE001
                log["ok"] = False
                log["steps"].append({"title": s["title"], "error": str(e)})
                log["error"] = f"Step {i + 1} ({s['title']}) failed: {e}"
                break
            outs = [o["id"] for o in r.get("outputs") or []]
            outputs.append(outs)
            log["steps"].append({"title": s["title"], "summary": r.get("summary", ""), "outputs": outs})
            log["outputs"] += outs
        # the previous run's layers make way for this run's (only when this run worked)
        if log["ok"] and p.get("replace", True):
            for lid in p.get("outputs") or []:
                if lid not in log["outputs"] and ws.find(lid):
                    try:
                        ws.remove(lid)
                    except Exception:  # noqa: BLE001
                        pass
            p["outputs"] = log["outputs"]
        elif log["ok"]:
            p["outputs"] = (p.get("outputs") or []) + log["outputs"]
    finally:
        _running.discard(p["id"])
        log["seconds"] = round(time.time() - t0, 1)
        p["last_run"] = log
        p["runs"] = ((p.get("runs") or []) + [log])[-20:]
        ws.dirty = True
        from . import project
        project.audit("pipeline.run", {"pipeline": p["name"], "trigger": trigger, "ok": log["ok"], "seconds": log["seconds"]})
        ws.notify("pipeline.run", {"id": p["id"], "status": "done" if log["ok"] else "failed", "name": p["name"], "error": log.get("error")})
    return {"pipeline": public(p), "log": log}


def run_on_open(ws) -> None:
    for p in list(ws.pipelines):
        if p.get("enabled", True) and (p.get("schedule") or {}).get("kind") == "on_open":
            threading.Thread(target=_safe_run, args=(lambda: ws, p["id"], "open"), daemon=True).start()


def _safe_run(get_ws, pid, trigger):
    try:
        run(get_ws(), pid, "Schedule", trigger)
    except Exception:  # noqa: BLE001 -- the run log already says what went wrong
        pass


def start_scheduler(get_ws, every: float = 30.0) -> threading.Thread:
    """Checks for due pipelines while the engine runs. get_ws returns the open workspace (it changes on open/new)."""
    def loop():
        while True:
            time.sleep(every)
            try:
                ws = get_ws()
                for p in list(getattr(ws, "pipelines", [])):
                    if p["id"] not in _running and is_due(p):
                        _safe_run(get_ws, p["id"], "schedule")
            except Exception:  # noqa: BLE001
                pass
    t = threading.Thread(target=loop, name="gispro-pipelines", daemon=True)
    t.start()
    return t


# -------------------------------------------------------------------------------------- headless
def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="python -m gispro_engine.pipelines", description="Run a GIS Pro project's pipelines without the app")
    ap.add_argument("--project", required=True, help="the .gispro project file")
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--run", help="a pipeline's name or id")
    g.add_argument("--due", action="store_true", help="run every pipeline whose schedule is due")
    g.add_argument("--list", action="store_true", help="list the pipelines")
    a = ap.parse_args(argv)
    from . import project
    from .workspace import Workspace
    ws = Workspace(".")
    project.open_project(ws, a.project)
    if a.list:
        for p in ws.pipelines:
            print(f"{p['name']}\t{describe_schedule(p.get('schedule') or {})}\t{len(p['steps'])} steps")
        return 0
    refs = [a.run] if a.run else [p["id"] for p in ws.pipelines if is_due(p)]
    ok = True
    for ref in refs:
        r = run(ws, ref, "Schedule", "command line")
        print(f"{r['pipeline']['name']}: {'done' if r['log']['ok'] else r['log'].get('error')} ({r['log']['seconds']} s)")
        ok = ok and r["log"]["ok"]
    if refs:
        project.save(ws)
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
