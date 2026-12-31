"""MCP server: the same GIS Pro tools for Claude Desktop, Claude Code or any MCP client.

Run:  pixi run mcp            (stdio transport)
      gispro-mcp --project "C:/GIS Projects/Cedar Creek/Cedar Creek floodplain.gispro"

Claude Code:  claude mcp add gispro -- pixi run --manifest-path <engine>/pixi.toml mcp
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import traceback

from . import __version__, data_access as da, project, runner
from .registry import TOOLS, ToolError, load_all
from .workspace import Workspace, jsonable

SUPPORTED = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]


class Server:
    def __init__(self, ws: Workspace):
        self.ws = ws

    # extra tools that are not geoprocessing
    def session_tools(self) -> list[dict]:
        L = {"type": "string", "description": "Layer id from list_layers, or 'path|layer'"}
        return [
            {"name": "list_layers", "description": "List the layers in the open GIS Pro project with fields, geometry type, coordinate system and counts.",
             "inputSchema": {"type": "object", "properties": {}}, "annotations": {"readOnlyHint": True}},
            {"name": "add_data", "description": "Add a file (GeoPackage, shapefile, file geodatabase, GeoTIFF, CSV, GeoJSON, ...) or one layer of it to the project.",
             "inputSchema": {"type": "object", "properties": {"path": {"type": "string"}, "layer": {"type": "string"}}, "required": ["path"]}},
            {"name": "browse", "description": "List data in a folder, GeoPackage or file geodatabase.",
             "inputSchema": {"type": "object", "properties": {"path": {"type": "string"}}}, "annotations": {"readOnlyHint": True}},
            {"name": "describe_data", "description": "Properties of a dataset: fields, count, extent, coordinate system, raster bands.",
             "inputSchema": {"type": "object", "properties": {"ref": {"type": "string"}}, "required": ["ref"]}, "annotations": {"readOnlyHint": True}},
            {"name": "read_features", "description": "Read attribute rows from a layer (no geometry), optionally filtered with an SQL WHERE clause.",
             "inputSchema": {"type": "object", "properties": {"layer": L, "where": {"type": "string"}, "limit": {"type": "integer", "default": 50}}, "required": ["layer"]},
             "annotations": {"readOnlyHint": True}},
            {"name": "open_project", "description": "Open a .gispro project file.",
             "inputSchema": {"type": "object", "properties": {"path": {"type": "string"}}, "required": ["path"]}},
            {"name": "save_project", "description": "Save the project (to a new path if given).",
             "inputSchema": {"type": "object", "properties": {"path": {"type": "string"}}}},
            {"name": "history_python", "description": "The session so far as a Python script that reruns every step.",
             "inputSchema": {"type": "object", "properties": {}}, "annotations": {"readOnlyHint": True}},
            {"name": "undo", "description": "Undo the last step.", "inputSchema": {"type": "object", "properties": {}}},
        ]

    def tools_list(self) -> list[dict]:
        load_all()
        out = self.session_tools()
        for t in TOOLS.values():
            desc = f"[{t.category}] {t.description}"
            if t.writes:
                desc += " This changes existing data; ask the user before calling it."
            out.append({"name": t.name, "title": t.label, "description": desc, "inputSchema": t.schema(),
                        "annotations": {"readOnlyHint": False, "destructiveHint": t.writes, "title": t.label}})
        return out

    def call_tool(self, name: str, args: dict):
        ws = self.ws
        if name == "list_layers":
            return ws.context()
        if name == "add_data":
            added = ws.add_data(args["path"], args.get("layer"))
            return {"added": [l.to_dict() for l in added]}
        if name == "browse":
            return da.catalog_children(ws.abspath(args.get("path") or ws.home))
        if name == "describe_data":
            return da.describe(ws.abspath(args["ref"].split("|")[0]) + ("|" + args["ref"].split("|", 1)[1] if "|" in args["ref"] else ""))
        if name == "read_features":
            from .tools import query
            g = ws.read(args["layer"])
            df = g.drop(columns=[g.geometry.name])
            if args.get("where"):
                df = query(df, args["where"])
            n = int(args.get("limit", 50))
            return {"total": len(df), "rows": json.loads(df.head(n).reset_index().to_json(orient="records", default_handler=str))}
        if name == "open_project":
            project.open_project(ws, args["path"])
            return ws.context()
        if name == "save_project":
            return {"saved": project.save(ws, args.get("path"))}
        if name == "history_python":
            return runner.session_python(ws)
        if name == "undo":
            return {"undone": ws.undo()}
        r = runner.run_tool(ws, name, args, who="MCP client")
        return {"summary": r["summary"], "outputs": [{"id": o["id"], "name": o["name"], "source": o["source"], "layer": o["layer"]} for o in r["outputs"]],
                "table": r["table"], "python": r["history"]["python"]}

    def handle(self, msg: dict):
        m, mid, p = msg.get("method"), msg.get("id"), msg.get("params") or {}
        if m == "initialize":
            v = p.get("protocolVersion")
            return {"protocolVersion": v if v in SUPPORTED else SUPPORTED[0],
                    "capabilities": {"tools": {"listChanged": False}},
                    "serverInfo": {"name": "gispro", "title": "GIS Pro", "version": __version__},
                    "instructions": "GIS Pro geoprocessing on the user's own files. Call list_layers first. "
                                    "Results are written as new layers to the project's results.gpkg. "
                                    "Tools marked as changing data need the user's approval."}
        if m == "ping":
            return {}
        if m == "tools/list":
            return {"tools": self.tools_list()}
        if m == "tools/call":
            try:
                res = self.call_tool(p["name"], p.get("arguments") or {})
                text = res if isinstance(res, str) else json.dumps(res, default=lambda v: jsonable(v) if jsonable(v) is not v else str(v), indent=1)
                return {"content": [{"type": "text", "text": text}], "isError": False}
            except ToolError as e:
                return {"content": [{"type": "text", "text": str(e)}], "isError": True}
            except Exception as e:  # noqa: BLE001
                traceback.print_exc(file=sys.stderr)
                return {"content": [{"type": "text", "text": f"{type(e).__name__}: {e}"}], "isError": True}
        if mid is None:
            return None  # notification
        raise KeyError(m)


def main(argv=None) -> None:
    ap = argparse.ArgumentParser(prog="gispro-mcp")
    ap.add_argument("--project", help=".gispro project to open")
    ap.add_argument("--home", help="project folder (default: current folder)")
    a = ap.parse_args(argv)
    ws = Workspace(a.home or os.environ.get("GISPRO_HOME") or os.getcwd())
    proj = a.project or os.environ.get("GISPRO_PROJECT")
    if proj:
        project.open_project(ws, proj)
    srv = Server(ws)
    out = sys.stdout
    sys.stdout = sys.stderr
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            continue
        try:
            res = srv.handle(msg)
            if msg.get("id") is None:
                continue
            reply = {"jsonrpc": "2.0", "id": msg["id"], "result": res}
        except KeyError as e:
            reply = {"jsonrpc": "2.0", "id": msg.get("id"), "error": {"code": -32601, "message": f"Method not found: {e}"}}
        out.write(json.dumps(reply) + "\n")
        out.flush()


if __name__ == "__main__":
    main()
