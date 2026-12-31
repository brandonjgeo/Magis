"""A small MCP client so the agent can use tools from other MCP servers.

Two transports, as in the MCP specification:
  stdio  start a local command and speak newline-delimited JSON-RPC on its stdin/stdout
  http   Streamable HTTP: POST JSON-RPC to one URL, answers come back as JSON or as an SSE stream

Servers are configured in the agent settings (org settings "ai.mcp_servers"):
  {"id": "osm", "name": "OpenStreetMap", "transport": "stdio", "command": "npx", "args": "-y some-mcp-server",
   "env": {"KEY": "value"}, "enabled": true}
  {"id": "web", "name": "Web tools", "transport": "http", "url": "https://example.com/mcp",
   "token_env": "WEB_MCP_TOKEN", "enabled": true}
Secrets are never stored in the settings: an HTTP token is read from the environment variable named in token_env.
"""
from __future__ import annotations

import itertools
import json
import os
import queue
import re
import shlex
import shutil
import subprocess
import threading
import urllib.error
import urllib.request

from .registry import ToolError

PROTOCOL = "2025-06-18"
CLIENT_INFO = {"name": "gis-pro", "title": "GIS Pro", "version": "0.1.0"}
_ids = itertools.count(1)


def safe_id(s: str) -> str:
    return re.sub(r"[^a-zA-Z0-9_]", "_", s or "server").strip("_").lower() or "server"


class StdioClient:
    def __init__(self, cfg: dict):
        args = cfg.get("args") or []
        if isinstance(args, str):
            args = shlex.split(args, posix=os.name != "nt")
            args = [a[1:-1] if len(a) > 1 and a[0] == a[-1] and a[0] in "\"'" else a for a in args]
        exe = cfg.get("command") or ""
        if not exe:
            raise ToolError("This MCP connection has no command")
        exe = shutil.which(exe) or exe  # finds npx.cmd, uvx.exe and the like on Windows
        env = {**os.environ, **{k: str(v) for k, v in (cfg.get("env") or {}).items()}}
        flags = 0x08000000 if os.name == "nt" else 0  # CREATE_NO_WINDOW
        try:
            self.proc = subprocess.Popen([exe, *args], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                         stderr=subprocess.DEVNULL, env=env, cwd=cfg.get("cwd") or None,
                                         creationflags=flags, text=True, encoding="utf-8", bufsize=1)
        except OSError as e:
            raise ToolError(f"Could not start {exe}: {e}") from e
        self.pending: dict[int, queue.Queue] = {}
        self.lock = threading.Lock()
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        for line in self.proc.stdout:
            line = line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            q = self.pending.pop(msg.get("id"), None) if "id" in msg and ("result" in msg or "error" in msg) else None
            if q:
                q.put(msg)
            elif "id" in msg and "method" in msg:  # a request from the server (ping, roots...): answer politely
                self._write({"jsonrpc": "2.0", "id": msg["id"], "result": {}})
        for q in list(self.pending.values()):
            q.put({"error": {"message": "The MCP server stopped"}})

    def _write(self, msg):
        with self.lock:
            self.proc.stdin.write(json.dumps(msg) + "\n")
            self.proc.stdin.flush()

    def request(self, method, params=None, timeout=60):
        mid = next(_ids)
        q: queue.Queue = queue.Queue()
        self.pending[mid] = q
        try:
            self._write({"jsonrpc": "2.0", "id": mid, "method": method, "params": params or {}})
        except OSError as e:
            raise ToolError(f"The MCP server is not running: {e}") from e
        try:
            msg = q.get(timeout=timeout)
        except queue.Empty:
            self.pending.pop(mid, None)
            raise ToolError(f"The MCP server did not answer {method} in {timeout} s")
        if "error" in msg:
            raise ToolError(f"MCP {method}: {msg['error'].get('message')}")
        return msg.get("result") or {}

    def notify(self, method, params=None):
        self._write({"jsonrpc": "2.0", "method": method, "params": params or {}})

    def close(self):
        try:
            self.proc.kill()
        except OSError:
            pass


class HttpClient:
    def __init__(self, cfg: dict):
        self.url = cfg.get("url") or ""
        if not re.match(r"^https?://", self.url):
            raise ToolError("An HTTP MCP connection needs an http:// or https:// URL")
        self.headers = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream"}
        tok = os.environ.get(cfg.get("token_env") or "", "") if cfg.get("token_env") else ""
        if tok:
            self.headers["Authorization"] = f"Bearer {tok}"
        self.session = None
        self.version = None

    def _post(self, msg, timeout=60):
        h = dict(self.headers)
        if self.session:
            h["Mcp-Session-Id"] = self.session
        if self.version:
            h["MCP-Protocol-Version"] = self.version
        req = urllib.request.Request(self.url, json.dumps(msg).encode(), h, method="POST")
        try:
            r = urllib.request.urlopen(req, timeout=timeout)
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", "replace")[:300]
            raise ToolError(f"The MCP server answered {e.code}: {body or e.reason}") from e
        except OSError as e:
            raise ToolError(f"Cannot reach {self.url}: {e}") from e
        with r:
            self.session = r.headers.get("Mcp-Session-Id") or self.session
            if "id" not in msg:
                return None
            ctype = r.headers.get("Content-Type", "")
            if "text/event-stream" in ctype:
                data = []
                for raw in r:
                    line = raw.decode("utf-8", "replace").rstrip("\r\n")
                    if line.startswith("data:"):
                        data.append(line[5:].lstrip())
                    elif not line and data:
                        try:
                            ev = json.loads("\n".join(data))
                        except ValueError:
                            ev = None
                        data = []
                        if isinstance(ev, dict) and ev.get("id") == msg["id"] and ("result" in ev or "error" in ev):
                            return ev
                raise ToolError("The MCP server closed the stream without an answer")
            body = r.read()
            return json.loads(body) if body else {}

    def request(self, method, params=None, timeout=60):
        ans = self._post({"jsonrpc": "2.0", "id": next(_ids), "method": method, "params": params or {}}, timeout)
        if isinstance(ans, list):
            ans = ans[0] if ans else {}
        if "error" in (ans or {}):
            raise ToolError(f"MCP {method}: {ans['error'].get('message')}")
        return (ans or {}).get("result") or {}

    def notify(self, method, params=None):
        self._post({"jsonrpc": "2.0", "method": method, "params": params or {}})

    def close(self):
        pass


class Connection:
    def __init__(self, cfg: dict):
        self.cfg = cfg
        self.client = StdioClient(cfg) if cfg.get("transport", "stdio") == "stdio" else HttpClient(cfg)
        init = self.client.request("initialize", {"protocolVersion": PROTOCOL, "capabilities": {}, "clientInfo": CLIENT_INFO}, timeout=90)
        if isinstance(self.client, HttpClient):
            self.client.version = init.get("protocolVersion") or PROTOCOL
        self.server_info = init.get("serverInfo") or {}
        self.instructions = init.get("instructions") or ""
        self.client.notify("notifications/initialized")
        self._tools = None

    def tools(self) -> list[dict]:
        if self._tools is None:
            out, cursor = [], None
            for _ in range(20):
                r = self.client.request("tools/list", {"cursor": cursor} if cursor else {})
                out += r.get("tools") or []
                cursor = r.get("nextCursor")
                if not cursor:
                    break
            self._tools = out
        return self._tools

    def call(self, name: str, arguments: dict, timeout=600) -> dict:
        return self.client.request("tools/call", {"name": name, "arguments": arguments or {}}, timeout=timeout)

    def close(self):
        self.client.close()


_conns: dict[str, Connection] = {}
_lock = threading.Lock()


def servers() -> list[dict]:
    from . import project
    return [s for s in (project.org_settings()["ai"].get("mcp_servers") or []) if s.get("enabled", True)]


def server(sid: str) -> dict:
    for s in servers():
        if safe_id(s.get("id") or s.get("name")) == sid:
            return s
    raise ToolError(f"No enabled MCP connection named {sid}")


def connect(cfg: dict, fresh: bool = False) -> Connection:
    sid = safe_id(cfg.get("id") or cfg.get("name"))
    key = sid + json.dumps(cfg, sort_keys=True)
    with _lock:
        c = _conns.get(key)
        if c and not fresh:
            return c
        if c:
            c.close()
        for k in [k for k in _conns if k.startswith(sid + "{")]:
            _conns.pop(k).close()
        c = Connection(cfg)
        _conns[key] = c
        return c


def test(cfg: dict) -> dict:
    c = connect(cfg, fresh=True)
    t = c.tools()
    return {"ok": True, "server": c.server_info, "tools": [{"name": x["name"], "description": (x.get("description") or "")[:200]} for x in t]}


def catalog(limit_per_server: int = 60) -> tuple[str, dict]:
    """Prompt lines for the tools of every enabled MCP connection, and a lookup by step tool name."""
    lines, lookup = [], {}
    for s in servers():
        sid = safe_id(s.get("id") or s.get("name"))
        try:
            tools = connect(s).tools()
        except ToolError as e:
            lines.append(f"# MCP connection {s.get('name')} is not available: {e}")
            continue
        for t in tools[:limit_per_server]:
            name = f"mcp__{sid}__{t['name']}"
            schema = t.get("inputSchema") or {}
            props = ", ".join(f"{k}:{(v or {}).get('type', 'any')}{'' if k in (schema.get('required') or []) else '?'}"
                              for k, v in (schema.get("properties") or {}).items())
            lines.append(f"- {name}({props}) [external, {s.get('name')}]: {(t.get('description') or '').strip()[:300]}")
            lookup[name] = {"server": s, "tool": t}
    return "\n".join(lines), lookup


def run(step_tool: str, arguments: dict) -> dict:
    m = re.fullmatch(r"mcp__([a-z0-9_]+?)__(.+)", step_tool)
    if not m:
        raise ToolError(f"{step_tool} is not an MCP tool")
    cfg = server(m.group(1))
    res = connect(cfg).call(m.group(2), arguments)
    texts = [c.get("text", "") for c in res.get("content") or [] if c.get("type") == "text"]
    if res.get("isError"):
        raise ToolError(f"{cfg.get('name')}: " + (" ".join(texts)[:400] or "the tool reported an error"))
    return {"text": "\n".join(texts), "structured": res.get("structuredContent"), "server": cfg.get("name"), "tool": m.group(2)}
