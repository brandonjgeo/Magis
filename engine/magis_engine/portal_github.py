# SPDX-License-Identifier: Apache-2.0
"""Publish from Magis desktop to a Magis site in a GitHub repository, served by GitHub Pages.

Writes the same files as the portal's static export and the web app's GitHub mode
(see enterprise/shared/site.mjs): site/site.json, site/items/<id>.json, site/layers/<id>.geojson
and site/files/<name>. Each publish is one commit through the Git Data API.

The token lives only in this engine process's memory (or comes from an environment variable the
user names); it is never written to disk, to the project, or to the repository.
"""
from __future__ import annotations

import base64
import json
import os
import re
import secrets
import string
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from .registry import ToolError

API = os.environ.get("MAGIS_GITHUB_API", "https://api.github.com").rstrip("/")
TIMEOUT = 180
ALNUM = string.ascii_letters + string.digits
IMAGE_EXT = {"image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp"}


def new_id(n: int = 14) -> str:
    return "".join(secrets.choice(ALNUM) for _ in range(n))


def now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())


def parse_repo(s: str) -> str:
    t = re.sub(r"(\.git)?/*$", "", str(s or "").strip())
    m = re.match(r"^(?:https?://)?(?:www\.)?github\.com/([\w.-]+)/([\w.-]+)", t, re.I)
    if m:
        return f"{m[1]}/{m[2]}"
    m = re.match(r"^(?:https?://)?([\w-]+)\.github\.io(?:/([\w.-]+))?", t, re.I)
    if m:
        return f"{m[1]}/{m[2] or m[1] + '.github.io'}"
    m = re.match(r"^([\w.-]+)/([\w.-]+)$", t)
    if m:
        return f"{m[1]}/{m[2]}"
    raise ToolError("Enter the repository as owner/name, for example my-org/gis.")


def describe_features(fc: dict) -> dict:
    """Geometry type, count, bounds and field types, as the web app computes them."""
    minx = miny = float("inf")
    maxx = maxy = float("-inf")
    kinds, fields = set(), {}

    def walk(c):
        nonlocal minx, miny, maxx, maxy
        if c and isinstance(c[0], (int, float)):
            minx, maxx, miny, maxy = min(minx, c[0]), max(maxx, c[0]), min(miny, c[1]), max(maxy, c[1])
        else:
            for x in c:
                walk(x)

    for f in fc.get("features", []):
        g = f.get("geometry") or {}
        if g.get("coordinates"):
            walk(g["coordinates"])
            t = g.get("type", "")
            kinds.add("polygon" if "Polygon" in t else "line" if "LineString" in t else "point")
        for k, v in (f.get("properties") or {}).items():
            if k.startswith("__"):
                continue
            t = None if v is None else "boolean" if isinstance(v, bool) else "number" if isinstance(v, (int, float)) else \
                "date" if re.match(r"^\d{4}-\d\d-\d\d", str(v)) else "string"
            prev = fields.get(k)
            if prev is None:
                fields[k] = t
            elif t and prev != t:
                fields[k] = "string"
    return {"geometry": next(iter(kinds)) if len(kinds) == 1 else ("mixed" if kinds else None), "count": len(fc.get("features", [])),
            "bounds": [minx, miny, maxx, maxy] if minx != float("inf") else None,
            "fields": [{"name": k, "type": t or "string"} for k, t in fields.items()]}


def summarize(it: dict) -> dict:
    s = {k: v for k, v in it.items() if k != "data"}
    s.setdefault("owner_name", it.get("owner"))
    s.setdefault("owner_username", it.get("owner"))
    d = it.get("data") or {}
    if it.get("type") == "webmap":
        s["layers"] = len(d.get("layers") or [])
    if it.get("type") == "layer":
        s["layer"] = {"kind": d.get("kind"), "geometry": d.get("geometry"), "count": d.get("count"), "bounds": d.get("bounds")}
    return s


def mark_static(html: str) -> str:
    return html if 'name="magis-mode"' in html else html.replace("<head>", '<head>\n    <meta name="magis-mode" content="static" />', 1)


DEFAULT_ORG = {
    "name": "Magis Enterprise", "tagline": "Maps, stories and dashboards from our GIS team", "logo": "",
    "theme": {"preset": "harbor", "brand": "#0a6cff", "accent": "#00a37a", "header": "#0f1b2d", "header_text": "#ffffff", "bg": "#f5f6f8",
              "surface": "#ffffff", "text": "#1c1f24", "radius": 12, "font": "system", "mode": "light"},
    "home": {"title": "", "subtitle": "", "banner": "", "featured": [], "show_recent": True, "show_public_gallery": True},
    "settings": {"anonymous_access": True, "default_access": "org", "allow_public": True},
}


def site_app_dir() -> Path | None:
    """The built Magis web app: bundled next to the engine, or enterprise/dist in a source checkout."""
    here = Path(__file__).resolve().parents[1]
    for d in (os.environ.get("MAGIS_SITE_APP"), here.parent / "site-app", here.parent / "enterprise" / "dist"):
        if d and (Path(d) / "index.html").exists():
            return Path(d)
    return None


class GitHub:
    def __init__(self, repo: str, token: str, branch: str = "", api: str | None = None):
        self.repo = parse_repo(repo)
        self.token = token
        self.branch = branch
        self.api = (api or API).rstrip("/")
        self.info_: dict | None = None

    def request(self, method: str, path: str, body=None, raw: bool = False):
        headers = {"Accept": "application/vnd.github.raw+json" if raw else "application/vnd.github+json",
                   "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "Magis desktop", "Authorization": f"Bearer {self.token}"}
        data = None
        if body is not None:
            data, headers["Content-Type"] = json.dumps(body).encode(), "application/json"
        req = urllib.request.Request(self.api + path, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
                payload = r.read()
        except urllib.error.HTTPError as e:
            try:
                msg = json.loads(e.read().decode("utf-8", "replace")).get("message")
            except Exception:  # noqa: BLE001
                msg = None
            err = ToolError(self._message(e.code, msg or f"GitHub answered {e.code}", method))
            err.status = e.code  # type: ignore[attr-defined]
            raise err from None
        except urllib.error.URLError as e:
            raise ToolError(f"Can't reach GitHub ({e.reason}). Check the internet connection.") from None
        if raw:
            return payload
        return json.loads(payload.decode("utf-8")) if payload else None

    def _message(self, code: int, msg: str, method: str) -> str:
        if code == 401:
            return "GitHub didn't accept the token. Check it hasn't expired, or make a new one."
        if code == 403 and "rate limit" in msg.lower():
            return "GitHub's rate limit was reached. Wait a few minutes and try again."
        if code == 403 or (code == 404 and method != "GET"):
            return f'The token can\'t write to {self.repo}. Give it "Contents: Read and write" access to this repository.'
        from .secrets_scan import redact
        return redact(msg, [self.token])  # GitHub's own message, never repeating a token

    def info(self) -> dict:
        try:
            r = self.request("GET", f"/repos/{self.repo}")
        except ToolError as e:
            if getattr(e, "status", 0) == 404:
                raise ToolError(f"No repository {self.repo}, or the token can't see it.") from None
            raise
        self.branch = self.branch or r.get("default_branch") or "main"
        p = r.get("permissions") or {}
        owner, name = r["owner"]["login"].lower(), r["name"]
        self.info_ = {"repo": r["full_name"], "private": bool(r.get("private")), "html_url": r["html_url"], "branch": self.branch,
                      "role": "admin" if p.get("admin") else "creator" if p.get("maintain") or p.get("push") else "viewer",
                      "pages": f"https://{owner}.github.io/{'' if name.lower() == owner + '.github.io' else name + '/'}"}
        return self.info_

    def user(self) -> dict:
        u = self.request("GET", "/user")
        return {"id": u["login"], "username": u["login"], "name": u.get("name") or u["login"], "avatar": u.get("avatar_url") or ""}

    def read(self, path: str) -> bytes | None:
        try:
            return self.request("GET", f"/repos/{self.repo}/contents/{urllib.parse.quote(path)}?ref={urllib.parse.quote(self.branch)}", raw=True)
        except ToolError as e:
            if getattr(e, "status", 0) == 404:
                return None
            raise

    def read_json(self, path: str):
        b = self.read(path)
        return None if b is None else json.loads(b.decode("utf-8"))

    def _head(self):
        try:
            ref = self.request("GET", f"/repos/{self.repo}/git/ref/heads/{urllib.parse.quote(self.branch)}")
            c = self.request("GET", f"/repos/{self.repo}/git/commits/{ref['object']['sha']}")
            return ref["object"]["sha"], c["tree"]["sha"]
        except ToolError as e:
            if getattr(e, "status", 0) in (404, 409):
                return None
            raise

    def commit(self, message: str, build, retries: int = 3) -> int:
        """One commit of build()'s files: [{"path", "content": bytes|str}] or [{"path", "delete": True}]."""
        for attempt in range(retries + 1):
            head = self._head()
            if not head:
                self.request("PUT", f"/repos/{self.repo}/contents/README.md", {
                    "message": "Start the Magis site", "branch": self.branch,
                    "content": base64.b64encode(b"# Magis site\n\nMaps, stories and dashboards published with Magis, served by GitHub Pages.\n").decode()})
                head = self._head()
            files = build()
            # nothing that holds a token or key goes into the repository: this token, or one inside a layer or map
            from .secrets_scan import assert_no_secrets
            assert_no_secrets(files, [self.token])
            if not files:
                return 0
            tree = []
            for f in files:
                if f.get("delete"):
                    tree.append({"path": f["path"], "mode": "100644", "type": "blob", "sha": None})
                    continue
                c = f["content"]
                c = c.encode("utf-8") if isinstance(c, str) else c
                b = self.request("POST", f"/repos/{self.repo}/git/blobs", {"content": base64.b64encode(c).decode(), "encoding": "base64"})
                tree.append({"path": f["path"], "mode": "100644", "type": "blob", "sha": b["sha"]})
            t = self.request("POST", f"/repos/{self.repo}/git/trees", {"base_tree": head[1], "tree": tree})
            c = self.request("POST", f"/repos/{self.repo}/git/commits", {"message": message, "tree": t["sha"], "parents": [head[0]]})
            try:
                self.request("PATCH", f"/repos/{self.repo}/git/refs/heads/{urllib.parse.quote(self.branch)}", {"sha": c["sha"], "force": False})
                return len(files)
            except ToolError as e:
                if getattr(e, "status", 0) == 422 and attempt < retries:
                    continue
                raise
        return 0

    def enable_pages(self) -> bool:
        try:
            self.request("POST", f"/repos/{self.repo}/pages", {"source": {"branch": self.branch, "path": "/"}})
            return True
        except ToolError as e:
            return getattr(e, "status", 0) == 409


class GitHubSite:
    """Edits a published site; each method is one commit, re-reading site.json inside it."""

    def __init__(self, gh: GitHub, user: dict):
        self.gh, self.user = gh, user

    def _empty(self) -> dict:
        return {"product": "Magis Enterprise", "format": 1, "mode": "static", "github": None, "generated": now_iso(),
                "org": json.loads(json.dumps(DEFAULT_ORG)), "people": [], "items": []}

    def _edit(self, message: str, change, files_fn):
        out = {}

        def build():
            site = self.gh.read_json("site/site.json") or self._empty()
            site["github"] = {"repo": self.gh.repo, "branch": self.gh.branch}
            files = files_fn(site) if callable(files_fn) else list(files_fn)
            out["r"] = change(site)
            site["generated"] = now_iso()
            return [*files, {"path": "site/site.json", "content": json.dumps(site)}]
        self.gh.commit(message, build)
        return out.get("r")

    def _person(self, site):
        u = self.user
        site["people"] = [p for p in site.get("people", []) if p.get("id") != u["id"]] + [
            {"id": u["id"], "username": u["username"], "name": u["name"], "avatar": u.get("avatar", ""), "bio": ""}]

    def save_item(self, item: dict, files=()) -> dict:
        verb = "Update" if item.get("created") else "Publish"
        it = dict(item)
        it["id"] = it.get("id") or new_id()
        it["access"] = "public"
        it["modified"] = now_iso()
        it.setdefault("created", it["modified"])
        it.setdefault("views", 0)
        it.setdefault("tags", [])
        for k in ("summary", "description", "thumbnail"):
            it[k] = it.get(k) or ""
        if not it.get("owner"):
            it.update(owner=self.user["id"], owner_name=self.user["name"], owner_username=self.user["username"])
        body = {**summarize(it), "data": it.get("data") or {}, "can_edit": False}

        def change(site):
            site["items"] = [summarize(it)] + [x for x in site.get("items", []) if x.get("id") != it["id"]]
            if it["owner"] == self.user["id"]:
                self._person(site)
        self._edit(f'{verb} {it["type"]} "{it["title"]}"', change, [{"path": f"site/items/{it['id']}.json", "content": json.dumps(body)}, *files])
        return it

    def save_layer(self, item: dict, fc: dict) -> dict:
        it = {**item, "type": "layer", "id": item.get("id") or new_id()}
        it["data"] = {**(it.get("data") or {}), "kind": "vector", **describe_features(fc)}
        return self.save_item(it, [{"path": f"site/layers/{it['id']}.geojson", "content": json.dumps(fc)}])

    def upload(self, data: bytes, content_type: str) -> str:
        ext = IMAGE_EXT.get(content_type)
        if not ext:
            raise ToolError("Upload a PNG, JPEG, GIF or WebP image.")
        name = f"{new_id(16)}.{ext}"
        self.gh.commit(f"Upload {name}", lambda: [{"path": f"site/files/{name}", "content": data}])
        return f"api/files/{name}"

    def install_app(self, app_dir: Path, org_name: str | None = None) -> int:
        """Commit the Magis web app to the repository root (site/ content is kept)."""
        files = []
        for p in sorted(app_dir.rglob("*")):
            rel = p.relative_to(app_dir).as_posix()
            if not p.is_file() or rel.startswith("site/") or rel in ("404.html", ".nojekyll"):
                continue
            if rel == "index.html":
                html = mark_static(p.read_text(encoding="utf-8"))
                files += [{"path": "index.html", "content": html}, {"path": "404.html", "content": html}]
            else:
                files.append({"path": rel, "content": p.read_bytes()})
        files.append({"path": ".nojekyll", "content": b""})

        def change(site):
            if org_name and not site.get("items"):
                site["org"]["name"] = org_name
        self._edit("Install the Magis site app", change, files)
        return len(files)
