"""GIS Pro Enterprise administration and management.

Connect to a portal and manage it: the organization, members and roles, teams, content, layers,
team projects, activity and the public GitHub Pages site.

    ent = gp.Enterprise("http://localhost:8790", "admin")      # asks for the password
    ent.users.create("ana", name="Ana Ruiz", role="creator", password="...")
    team = ent.teams.create("Floodplain mapping", members=["ana", "ben"])
    ent.items.search(type="webmap", team=team["id"])
    ent.layers.publish(gdf, "Parcels 2026", access="org", teams=[team["id"]])

Run a portal on this computer (the same one the "GIS Pro Enterprise" shortcut starts):

    with gp.enterprise.serve(data="C:/portal-data") as portal:
        ent = gp.Enterprise(portal.url)
        ent.setup("admin", password="...", name="Admin", org_name="My organization")

Passwords are sent to the portal once to sign in and are never stored. A token can be passed
instead (``token=`` or the ``GPROPY_TOKEN`` environment variable).
"""
from __future__ import annotations

import getpass
import json
import os
import shutil
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Iterable

from ._core import GproError

__all__ = ["Enterprise", "EnterpriseError", "serve", "LocalPortal", "ROLES", "ITEM_TYPES", "ACCESS"]

ROLES = ("viewer", "creator", "admin")
ITEM_TYPES = ("webmap", "story", "dashboard", "portfolio", "layer", "project")
ACCESS = ("private", "org", "public")


class EnterpriseError(GproError):
    """The portal said no. ``status`` is the HTTP status (401 not signed in, 403 not allowed, 404 not found...)."""

    def __init__(self, message: str, status: int = 0):
        super().__init__(message)
        self.status = status


def _ref(x) -> str:
    return x["id"] if isinstance(x, dict) else str(x)


class Enterprise:
    """A GIS Pro Enterprise portal, signed in.

    ``username`` with ``password`` signs in (without a password you're asked for it). ``token`` uses an
    existing session. With neither, you're anonymous: you can read public content only.
    """

    def __init__(self, url: str, username: str | None = None, password: str | None = None, token: str | None = None,
                 timeout: float = 60):
        self.url = url.rstrip("/")
        if not self.url.startswith(("http://", "https://")):
            self.url = "https://" + self.url
        self.timeout = timeout
        self.token = token or os.environ.get("GPROPY_TOKEN") or None
        self.user: dict | None = None
        if username:
            self.sign_in(username, password)
        elif self.token:
            self.user = self.request("GET", "auth/me").get("user")
            if not self.user:
                self.token = None
                raise EnterpriseError("That token isn't signed in any more. Sign in again.", 401)
        self.users = _Users(self)
        self.teams = _Teams(self)
        self.items = _Items(self)
        self.layers = _Layers(self)
        self.projects = _Projects(self)

    # ------------------------------------------------------------- transport
    def request(self, method: str, path: str, body: Any = None, query: dict | None = None, raw: bytes | None = None,
                want_bytes: bool = False) -> Any:
        """One call to the portal's API (``/api/<path>``). Returns the parsed JSON."""
        q = {k: v for k, v in (query or {}).items() if v not in (None, "", False)}
        url = f"{self.url}/api/{path.lstrip('/')}" + (("?" + urllib.parse.urlencode(q)) if q else "")
        headers = {"Accept": "application/json", "User-Agent": "gpropy"}
        data = None
        if raw is not None:
            data, headers["Content-Type"] = raw, "application/octet-stream"
        elif body is not None:
            data, headers["Content-Type"] = json.dumps(body).encode(), "application/json"
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        req = urllib.request.Request(url, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:
                buf = r.read()
        except urllib.error.HTTPError as e:
            msg = ""
            try:
                msg = json.loads(e.read().decode() or "{}").get("error", "")
            except Exception:  # noqa: BLE001
                pass
            raise EnterpriseError(msg or f"The portal answered {e.code}.", e.code) from None
        except urllib.error.URLError as e:
            raise EnterpriseError(f"Couldn't reach {self.url}: {e.reason}") from None
        if want_bytes:
            return buf
        return json.loads(buf.decode()) if buf else None

    # ------------------------------------------------------------- signing in
    def health(self) -> dict:
        """Is the portal up? Its product, version, organization, and whether it still needs setting up."""
        return self.request("GET", "health")

    def setup(self, username: str, password: str, name: str = "", org_name: str = "") -> dict:
        """Create the first administrator on a new portal, and sign in as them."""
        r = self.request("POST", "setup", {"username": username, "password": password, "name": name or username, "org_name": org_name})
        self.token, self.user = r.get("token"), r.get("user")
        return self.user or {}

    def sign_in(self, username: str, password: str | None = None) -> dict:
        if password is None:
            password = os.environ.get("GPROPY_PASSWORD") or getpass.getpass(f"Password for {username} on {self.url}: ")
        r = self.request("POST", "auth/login", {"username": username, "password": password, "client": "gpropy"})
        self.token, self.user = r["token"], r["user"]
        return self.user

    def sign_out(self) -> None:
        """End this session on the portal."""
        if self.token:
            try:
                self.request("POST", "auth/logout")
            finally:
                self.token, self.user = None, None

    def change_password(self, current: str, new: str) -> None:
        r = self.request("POST", "auth/password", {"current": current, "password": new})
        self.token = r.get("token", self.token)

    @property
    def me(self) -> dict | None:
        """The signed-in member (name, username, role), or None."""
        return self.user

    # ------------------------------------------------------------- organization
    @property
    def org(self) -> dict:
        """The organization: name, branding, home page and settings."""
        return self.request("GET", "org")

    def update_org(self, **patch) -> dict:
        """Change the organization (administrators). Nested settings merge: ``update_org(settings={"allow_public": False})``."""
        return self.request("PUT", "org", patch)

    def stats(self) -> dict:
        """Members by role, items by type and sharing, total views (administrators)."""
        return self.request("GET", "stats")

    def activity(self, limit: int = 200) -> list[dict]:
        """The audit log: sign-ins, sharing, member changes... newest first (administrators)."""
        return self.request("GET", "activity", query={"limit": limit})

    def publish_github(self, repo: str, token: str, branch: str = "") -> dict:
        """Publish everything shared with Everyone to a GitHub Pages site. The token is used for this request only."""
        return self.request("POST", "publish-github", {"repo": repo, "token": token, "branch": branch})

    def export_pages(self, out: str) -> dict:
        """Write the public site as static files into a folder on the portal's computer (administrators)."""
        return self.request("POST", "export-pages", {"out": out})

    def __repr__(self) -> str:
        who = f" as {self.user['username']} ({self.user['role']})" if self.user else ""
        return f"<GIS Pro Enterprise {self.url}{who}>"


class _Part:
    def __init__(self, ent: Enterprise):
        self._e = ent


class _Users(_Part):
    """Members of the organization and their roles: Viewer, Creator or Administrator."""

    def list(self) -> list[dict]:
        return self._e.request("GET", "users")

    def get(self, user) -> dict:
        """A member by id or username."""
        if isinstance(user, dict):
            return user
        s = str(user).lower()
        for u in self.list():
            if u["id"] == user or u["username"].lower() == s:
                return u
        raise EnterpriseError(f"There's no member '{user}'.", 404)

    def id(self, user) -> str:
        return self.get(user)["id"]

    def create(self, username: str, password: str, name: str = "", role: str = "viewer", email: str = "",
               must_change_password: bool = True) -> dict:
        """Add a member (administrators). They change the password at their first sign-in unless ``must_change_password=False``."""
        if role not in ROLES:
            raise EnterpriseError(f"The role must be one of {', '.join(ROLES)}.", 400)
        return self._e.request("POST", "users", {"username": username, "password": password, "name": name or username, "role": role,
                                                 "email": email, "must_change_password": must_change_password})

    def update(self, user, **patch) -> dict:
        """Change a member: ``name``, ``email``, ``role``, ``disabled``."""
        return self._e.request("PATCH", f"users/{self.id(user)}", patch)

    def set_role(self, user, role: str) -> dict:
        return self.update(user, role=role)

    def disable(self, user) -> dict:
        """Stop a member from signing in, keeping their content."""
        return self.update(user, disabled=True)

    def enable(self, user) -> dict:
        return self.update(user, disabled=False)

    def reset_password(self, user, password: str) -> None:
        """Set a temporary password, which they must change at their next sign-in."""
        self._e.request("POST", f"users/{self.id(user)}/password", {"password": password})

    def delete(self, user, transfer_to=None) -> None:
        """Delete a member. Their content goes to ``transfer_to``, or is deleted with them."""
        self._e.request("DELETE", f"users/{self.id(user)}", query={"transfer": self.id(transfer_to) if transfer_to else None})


class _Teams(_Part):
    """Teams: members who share content and GIS Pro projects."""

    def list(self) -> list[dict]:
        """Your teams (administrators see every team)."""
        return self._e.request("GET", "teams")

    def get(self, team) -> dict:
        """A team by id or name."""
        if isinstance(team, dict):
            team = team["id"]
        for t in self.list():
            if t["id"] == team or t["name"].lower() == str(team).lower():
                return t
        raise EnterpriseError(f"There's no team '{team}' that you're in.", 404)

    def _ids(self, users: Iterable) -> list[str]:
        return [self._e.users.id(u) for u in users]

    def create(self, name: str, members: Iterable = (), description: str = "") -> dict:
        """Make a team (Creators and administrators). You're its owner and a member."""
        return self._e.request("POST", "teams", {"name": name, "description": description, "members": self._ids(members)})

    def update(self, team, **patch) -> dict:
        """Change a team: ``name``, ``description``, ``members`` (usernames or ids), ``owner``."""
        if "members" in patch:
            patch["members"] = self._ids(patch["members"])
        if "owner" in patch:
            patch["owner"] = self._e.users.id(patch["owner"])
        return self._e.request("PATCH", f"teams/{self.get(team)['id']}", patch)

    def add_members(self, team, *users) -> dict:
        t = self.get(team)
        return self.update(t, members=[m["id"] for m in t["members"]] + self._ids(users))

    def remove_members(self, team, *users) -> dict:
        t = self.get(team)
        gone = set(self._ids(users))
        return self.update(t, members=[m["id"] for m in t["members"] if m["id"] not in gone])

    def delete(self, team) -> None:
        """Delete a team. Its content stays, but is no longer shared with its members."""
        self._e.request("DELETE", f"teams/{self.get(team)['id']}")

    def content(self, team, type: str | None = None) -> list[dict]:
        """Everything shared with a team."""
        return self._e.items.search(type=type, team=self.get(team)["id"])


class _Items(_Part):
    """Content: web maps, stories, dashboards, portfolios, layers and GIS Pro projects."""

    def search(self, q: str = "", type: str | None = None, owner=None, mine: bool = False, access: str | None = None,
               team=None, sort: str | None = None) -> list[dict]:
        """Find content you can see. ``type`` is one of ITEM_TYPES; ``sort`` is ``modified``, ``title`` or ``views``."""
        query = {"q": q, "type": type, "mine": "1" if mine else None, "access": access, "sort": sort,
                 "owner": self._e.users.id(owner) if owner else None, "team": _ref(team) if team else None}
        return self._e.request("GET", "items", query=query)

    def get(self, item) -> dict:
        return self._e.request("GET", f"items/{_ref(item)}")

    def create(self, type: str, title: str, data: Any = None, access: str = "private", teams: Iterable = (),
               summary: str = "", description: str = "", tags: Iterable[str] = ()) -> dict:
        if type not in ITEM_TYPES:
            raise EnterpriseError(f"The type must be one of {', '.join(ITEM_TYPES)}.", 400)
        return self._e.request("POST", "items", {"type": type, "title": title, "data": data or {}, "access": access,
                                                 "teams": [_ref(t) for t in teams], "summary": summary,
                                                 "description": description, "tags": list(tags)})

    def update(self, item, **patch) -> dict:
        """Change an item: ``title``, ``summary``, ``description``, ``tags``, ``data``..."""
        return self._e.request("PUT", f"items/{_ref(item)}", patch)

    def share(self, item, access: str | None = None, teams: Iterable | None = None) -> dict:
        """Who can see it: ``access`` (private, org or public) and the teams it's shared with (owner and administrators)."""
        patch: dict = {}
        if access is not None:
            if access not in ACCESS:
                raise EnterpriseError(f"Access must be one of {', '.join(ACCESS)}.", 400)
            patch["access"] = access
        if teams is not None:
            patch["teams"] = [_ref(self._e.teams.get(t)) for t in teams]
        return self.update(item, **patch)

    def transfer(self, item, to) -> dict:
        """Give an item to another member (administrators)."""
        return self.update(item, owner=self._e.users.id(to))

    def copy(self, item) -> dict:
        return self._e.request("POST", f"items/{_ref(item)}/copy")

    def delete(self, item) -> None:
        """Delete an item (its owner and administrators)."""
        self._e.request("DELETE", f"items/{_ref(item)}")

    def dependents(self, item) -> list[dict]:
        """The maps, stories and dashboards that use this item."""
        return self._e.request("GET", f"items/{_ref(item)}/dependents")


class _Layers(_Part):
    """Hosted layers: features stored on the portal."""

    def publish(self, data, title: str, access: str = "private", teams: Iterable = (), summary: str = "", tags: Iterable[str] = ()) -> dict:
        """Publish a GeoDataFrame, a gpropy Layer, or a file as a hosted layer (in WGS 84)."""
        gj = _geojson(data)
        return self._e.request("POST", "items", {"type": "layer", "title": title, "geojson": gj, "access": access,
                                                 "teams": [_ref(t) for t in teams], "summary": summary, "tags": list(tags)})

    def read(self, item):
        """A hosted layer's features as a GeoDataFrame."""
        import geopandas as gpd
        gj = self._e.request("GET", f"items/{_ref(item)}/data")
        return gpd.GeoDataFrame.from_features(gj.get("features", []), crs="EPSG:4326")

    def replace(self, item, data) -> dict:
        """Replace a hosted layer's features."""
        return self._e.request("PUT", f"items/{_ref(item)}/data", _geojson(data))


def _geojson(data) -> dict:
    if isinstance(data, dict) and data.get("type") == "FeatureCollection":
        return data
    import geopandas as gpd
    if hasattr(data, "read") and hasattr(data, "kind"):  # a gpropy Layer
        gdf = data.read()
    elif isinstance(data, (str, Path)):
        gdf = gpd.read_file(str(data))
    else:
        gdf = data
    if gdf.crs is not None:
        gdf = gdf.to_crs(4326)
    return json.loads(gdf.to_json(drop_id=True))


class _Projects(_Part):
    """GIS Pro projects shared with teams: their versions and who is editing them.

    Open and edit them in GIS Pro desktop (Profile > Share with team); from here you can list,
    download any version, and (administrators) stop someone's editing.
    """

    def list(self, team=None) -> list[dict]:
        return self._e.items.search(type="project", team=team)

    def get(self, project) -> dict:
        return self._e.items.get(project)

    def versions(self, project) -> list[dict]:
        """Every version kept, newest first: ``v`` (the number), who shared it, when, the note and the size."""
        return list((self.get(project).get("data") or {}).get("versions", []))

    def editing(self, project) -> dict | None:
        """Who is editing it now, or None."""
        return (self.get(project).get("project") or {}).get("editing")

    def download(self, project, to: str, version: int | None = None) -> str:
        """Save a version (the newest by default) as a ``.gisprox`` package. Returns the file's path."""
        buf = self._e.request("GET", f"items/{_ref(project)}/package", query={"v": version}, want_bytes=True)
        out = Path(to)
        if out.is_dir() or not out.suffix:
            it = self.get(project)
            v = version or (it.get("project") or {}).get("version")
            out = out / f"{it['title']}-v{v}.gisprox"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(buf)
        return str(out)

    def stop_editing(self, project) -> dict:
        """End someone's editing so the team can edit again (the editor or administrators)."""
        return self._e.request("POST", f"items/{_ref(project)}/release")


# ----------------------------------------------------------------- a portal on this computer
def _enterprise_dir() -> Path:
    if os.environ.get("GISPRO_ENTERPRISE_DIR"):
        return Path(os.environ["GISPRO_ENTERPRISE_DIR"])
    # the source tree (engine/gpropy -> enterprise) and the installed app (engine/gpropy -> enterprise) look alike
    d = Path(__file__).resolve().parents[2] / "enterprise"
    if (d / "server" / "server.mjs").exists():
        return d
    raise GproError("GIS Pro Enterprise isn't installed here. Run GIS Pro setup and tick GIS Pro Enterprise, or set GISPRO_ENTERPRISE_DIR.")


def _node() -> list[str]:
    if os.environ.get("GISPRO_NODE"):
        return [os.environ["GISPRO_NODE"]]
    n = shutil.which("node")
    if n:
        return [n]
    pixi = shutil.which("pixi")
    manifest = Path(__file__).resolve().parents[1] / "pixi.toml"
    if pixi and manifest.exists():
        return [pixi, "run", "--manifest-path", str(manifest), "-e", "enterprise", "node"]
    raise GproError("GIS Pro Enterprise needs Node.js. Install it from https://nodejs.org, or install pixi.")


class LocalPortal:
    """A GIS Pro Enterprise portal running on this computer. Stop it with :meth:`stop` (or use ``with``)."""

    def __init__(self, proc: subprocess.Popen | None, url: str, data: str):
        self.proc, self.url, self.data = proc, url, data

    def connect(self, username: str | None = None, password: str | None = None) -> Enterprise:
        return Enterprise(self.url, username, password)

    @property
    def running(self) -> bool:
        try:
            return Enterprise(self.url, timeout=2).health().get("product") == "GIS Pro Enterprise"
        except EnterpriseError:
            return False

    def stop(self) -> None:
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(10)
            except subprocess.TimeoutExpired:
                self.proc.kill()

    def __enter__(self):
        return self

    def __exit__(self, *a):
        self.stop()

    def __repr__(self) -> str:
        return f"<GIS Pro Enterprise on this computer: {self.url}, data in {self.data}>"


def serve(port: int = 8790, data: str | None = None, host: str = "127.0.0.1", wait: float = 120) -> LocalPortal:
    """Start GIS Pro Enterprise on this computer (or use the one already running on ``port``).

    ``data`` is where accounts and content are kept (``~/.gispro/enterprise`` by default).
    ``host="0.0.0.0"`` lets other computers on your network reach it; put https in front for that.
    """
    url = f"http://{'127.0.0.1' if host in ('0.0.0.0', '::') else host}:{port}"
    data = str(data or Path(os.environ.get("GISPRO_CONFIG") or Path.home() / ".gispro") / "enterprise")
    existing = LocalPortal(None, url, data)
    if existing.running:
        return existing
    d = _enterprise_dir()
    dist = d / "dist" if (d / "dist" / "index.html").exists() else d.parent / "site-app"
    Path(data).mkdir(parents=True, exist_ok=True)
    cmd = _node() + [str(d / "server" / "server.mjs"), "--port", str(port), "--host", host, "--data", data, "--dist", str(dist)]
    proc = subprocess.Popen(cmd, cwd=str(d), stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    portal = LocalPortal(proc, url, data)
    t0 = time.time()
    while time.time() - t0 < wait:
        if proc.poll() is not None:
            err = (proc.stderr.read() or b"").decode(errors="replace").strip()
            raise GproError(f"GIS Pro Enterprise stopped while starting{': ' + err[-400:] if err else '.'}")
        if portal.running:
            return portal
        time.sleep(0.4)
    portal.stop()
    raise GproError(f"GIS Pro Enterprise didn't start within {wait:.0f} seconds.")
