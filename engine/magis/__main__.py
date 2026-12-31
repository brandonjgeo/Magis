"""The magis command line.

    magis tools [CATEGORY]                       list tools
    magis help TOOL                              a tool's parameters
    magis run TOOL --project P.magis k=v ...    run a tool and save the project
    magis script P.magis                        the project's history as a Python script
    magis crs TEXT                               find coordinate systems
    magis enterprise URL USER WHAT               users | teams | items | stats | activity | health
    magis serve [--port 8790] [--data DIR]       run Magis Enterprise on this computer
"""
from __future__ import annotations

import argparse
import json
import sys


def _value(s: str):
    try:
        return json.loads(s)
    except ValueError:
        return s


def main(argv=None) -> int:
    import magis as gp

    ap = argparse.ArgumentParser(prog="magis", description="Magis in Python: tools, projects and Magis Enterprise.")
    ap.add_argument("--version", action="version", version=f"magis {gp.__version__} (Magis engine {gp.engine_version})")
    sub = ap.add_subparsers(dest="cmd")
    t = sub.add_parser("tools", help="list the geoprocessing tools")
    t.add_argument("category", nargs="?")
    h = sub.add_parser("help", help="a tool's parameters")
    h.add_argument("tool")
    r = sub.add_parser("run", help="run a tool: magis run buffer --project P.magis input=Roads distance=100")
    r.add_argument("tool")
    r.add_argument("params", nargs="*", help="name=value; values are JSON when they parse as JSON")
    r.add_argument("--project", help="the .magis to run in (it is saved afterwards)")
    s = sub.add_parser("script", help="a project's history as a Python script")
    s.add_argument("project")
    c = sub.add_parser("crs", help="find coordinate systems")
    c.add_argument("text", nargs="+")
    e = sub.add_parser("enterprise", help="look at a Magis Enterprise portal")
    e.add_argument("url")
    e.add_argument("user")
    e.add_argument("what", choices=["health", "users", "teams", "items", "projects", "stats", "activity"])
    v = sub.add_parser("serve", help="run Magis Enterprise on this computer until Ctrl+C")
    v.add_argument("--port", type=int, default=8790)
    v.add_argument("--data")
    v.add_argument("--host", default="127.0.0.1")
    a = ap.parse_args(argv)

    try:
        if a.cmd == "tools":
            for x in gp.tools(a.category):
                print(f"{x['namespace'] + '.' + x['name']:<34} {x['label']}: {x['description']}")
        elif a.cmd == "help":
            print(gp.tool_help(a.tool))
        elif a.cmd == "run":
            p = gp.open_project(a.project) if a.project else gp.current()
            kw = {}
            for x in a.params:
                k, sep, val = x.partition("=")
                if not sep:
                    ap.error(f"'{x}' isn't name=value")
                kw[k] = _value(val)
            res = p.run(a.tool, **kw)
            print(res.summary)
            for o in res.outputs:
                print(f"  -> {o.name} ({o.ref})")
            if a.project:
                p.save()
        elif a.cmd == "script":
            print(gp.Project.open(a.project).script(), end="")
        elif a.cmd == "crs":
            for x in gp.crs.search(" ".join(a.text), limit=25):
                print(f"{x.get('code', ''):<14} {x.get('name', '')}  [{x.get('kind', '')}]")
        elif a.cmd == "enterprise":
            ent = gp.Enterprise(a.url, a.user)
            out = {"health": ent.health, "users": ent.users.list, "teams": ent.teams.list, "items": ent.items.search,
                   "projects": ent.projects.list, "stats": ent.stats, "activity": ent.activity}[a.what]()
            print(json.dumps(out, indent=2, default=str))
        elif a.cmd == "serve":
            import time
            portal = gp.enterprise.serve(a.port, a.data, a.host)
            print(f"Magis Enterprise is running at {portal.url}  (data: {portal.data}). Ctrl+C stops it.")
            try:
                while portal.proc is None or portal.proc.poll() is None:
                    time.sleep(1)
            except KeyboardInterrupt:
                portal.stop()
        else:
            ap.print_help()
    except gp.GproError as err:
        print(f"magis: {err}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
