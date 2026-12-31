# SPDX-License-Identifier: Apache-2.0
"""Teams: work on Magis projects together.

A team works in a *space*: a shared folder (OneDrive, SharePoint, Dropbox, a network drive) or
Magis Enterprise. Either way the rules are the same:

* one person edits a project at a time; everyone else can open it read-only,
* sharing changes makes a new version (a .magisx package with a short note), and older
  versions stay so anyone can look at or restore one,
* an edit lock nobody has touched for 15 minutes can be taken over, and the person who lost
  it can't overwrite the newer work.

Everyone edits a local working copy, never the shared file itself: GeoPackages are SQLite
databases, and SQLite files must not be written over a network share or by a sync client.
"""
from __future__ import annotations

import hashlib
import json
import os
import platform
import shutil
import tempfile
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

from . import project
from .registry import ToolError

STALE = 15 * 60  # seconds without a heartbeat before an edit lock can be taken over
KEEP = 30  # versions kept in a shared folder
TEAM_FILE = "Magis team.json"


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _age(iso: str) -> float:
    try:
        return time.time() - datetime.fromisoformat(iso).timestamp()
    except (TypeError, ValueError):
        return 1e9


def me() -> dict:
    """Who is working: the profile name (or the Windows user) on this computer."""
    org = project.org_settings()
    u = org.get("user") or {}
    uid = u.get("id")
    if not uid:
        uid = uuid.uuid4().hex[:16]
        project.save_org_settings({"user": {"id": uid}})
    name = (u.get("name") or "").strip() or os.environ.get("USERNAME") or os.environ.get("USER") or "Someone"
    return {"id": uid, "name": name, "machine": platform.node() or "this computer"}


def _write_json(p: Path, value) -> None:
    tmp = p.with_name(p.name + f".{uuid.uuid4().hex[:6]}.tmp")
    tmp.write_text(json.dumps(value, indent=1), encoding="utf-8")
    os.replace(tmp, p)


def _read_json(p: Path, fallback=None):
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return fallback


def work_root() -> Path:
    return project.CONFIG_DIR / "teams"


class Busy(ToolError):
    """Someone else is editing."""

    def __init__(self, msg: str, editing: dict):
        super().__init__(msg)
        self.editing = editing


def _busy_msg(e: dict) -> str:
    if e.get("stale"):
        return f"{e['name']} was editing this project but hasn't been active for a while. You can take over."
    return f"{e['name']} is editing this project now. You can open it read-only."


# ------------------------------------------------------------------ shared folder
class FolderSpace:
    kind = "folder"

    def __init__(self, path: str):
        self.root = Path(path)
        if not self.root.is_dir():
            raise ToolError(f"Can't open the team folder {path}. Check that it's synced or the drive is connected.")

    @property
    def key(self) -> str:
        return "folder-" + hashlib.sha1(str(self.root.resolve()).lower().encode()).hexdigest()[:10]

    @property
    def info(self) -> dict:
        t = _read_json(self.root / TEAM_FILE, {}) or {}
        return {"kind": "folder", "id": str(self.root), "name": t.get("name") or self.root.name, "path": str(self.root)}

    def setup(self, name: str = "") -> dict:
        f = self.root / TEAM_FILE
        if not f.exists():
            _write_json(f, {"name": name or self.root.name, "created": now(), "app": "Magis"})
        (self.root / "projects").mkdir(exist_ok=True)
        return self.info

    def _dir(self, pid: str) -> Path:
        if not pid or any(c in pid for c in "\\/:.") or len(pid) > 40:
            raise ToolError("That isn't a team project.")
        d = self.root / "projects" / pid
        if not (d / "project.json").exists():
            raise ToolError("That project isn't in the team folder any more.")
        return d

    def _log(self, action: str, **detail) -> None:
        line = json.dumps({"at": now(), "by": me()["name"], "action": action, **detail})
        try:
            with open(self.root / "activity.jsonl", "a", encoding="utf-8") as f:
                f.write(line + "\n")
        except OSError:
            pass

    def activity(self, limit: int = 40) -> list[dict]:
        try:
            lines = (self.root / "activity.jsonl").read_text(encoding="utf-8").splitlines()[-limit:]
        except OSError:
            return []
        out = []
        for x in reversed(lines):
            try:
                out.append(json.loads(x))
            except ValueError:
                pass
        return out

    def _editing(self, d: Path) -> dict | None:
        e = _read_json(d / "editing.json")
        if not e:
            return None
        return {**e, "stale": _age(e.get("heartbeat")) > STALE, "you": e.get("uid") == me()["id"]}

    def _summary(self, d: Path) -> dict:
        p = _read_json(d / "project.json", {}) or {}
        v = p.get("versions") or []
        last = v[-1] if v else {}
        return {"id": d.name, "title": p.get("title") or d.name, "version": last.get("v", 0), "saved_by": last.get("by_name"),
                "saved": last.get("at"), "note": last.get("note", ""), "size": last.get("size", 0), "layers": p.get("layers"),
                "editing": self._editing(d), "can_edit": True, "can_remove": True, "created_by": p.get("created_by")}

    def projects(self) -> list[dict]:
        root = self.root / "projects"
        if not root.is_dir():
            return []
        out = [self._summary(d) for d in root.iterdir() if (d / "project.json").exists()]
        return sorted(out, key=lambda x: x.get("saved") or "", reverse=True)

    def project(self, pid: str) -> dict:
        return self._summary(self._dir(pid))

    def versions(self, pid: str) -> list[dict]:
        return list(reversed((_read_json(self._dir(pid) / "project.json", {}) or {}).get("versions") or []))

    def create(self, title: str, pkg: Path, note: str, meta: dict) -> dict:
        self.setup()
        pid = uuid.uuid4().hex[:12]
        d = self.root / "projects" / pid
        d.mkdir(parents=True)
        u = me()
        _write_json(d / "project.json", {"id": pid, "title": title, "created": now(), "created_by": u["name"], "versions": [], **meta})
        self.lock(pid)
        self.push(pid, pkg, note or "Shared with the team", meta)
        self._log("shared", project=title)
        return self.project(pid)

    def lock(self, pid: str, take_over: bool = False) -> dict:
        d = self._dir(pid)
        u = me()
        f = d / "editing.json"
        mine = {"uid": u["id"], "name": u["name"], "machine": u["machine"], "since": now(), "heartbeat": now()}
        for _ in range(2):
            try:
                fd = os.open(f, os.O_CREAT | os.O_EXCL | os.O_WRONLY)  # only one of two people starting at once wins
            except FileExistsError:
                e = self._editing(d)
                if e is None:
                    continue  # it was released while we looked
                if e["you"]:
                    _write_json(f, {**{k: v for k, v in e.items() if k not in ("stale", "you")}, "heartbeat": now()})
                    return self._editing(d)
                if e["stale"] and take_over:
                    _write_json(f, {**mine, "took_over": e["name"]})
                    self._log("took over", project=self._summary(d)["title"], **{"from": e["name"]})
                    return self._editing(d)
                raise Busy(_busy_msg(e), e)
            with os.fdopen(fd, "w", encoding="utf-8") as h:
                json.dump(mine, h)
            self._log("started editing", project=self._summary(d)["title"])
            return self._editing(d)
        raise ToolError("Couldn't start editing. Try again.")

    def heartbeat(self, pid: str) -> bool:
        d = self._dir(pid)
        e = self._editing(d)
        if not e or not e["you"]:
            return False
        _write_json(d / "editing.json", {**{k: v for k, v in e.items() if k not in ("stale", "you")}, "heartbeat": now()})
        return True

    def release(self, pid: str) -> None:
        d = self._dir(pid)
        e = self._editing(d)
        if e and e["you"]:
            (d / "editing.json").unlink(missing_ok=True)
            self._log("done editing", project=self._summary(d)["title"])

    def push(self, pid: str, pkg: Path, note: str, meta: dict) -> dict:
        d = self._dir(pid)
        e = self._editing(d)
        if not e or not e["you"]:
            who = e["name"] if e else "No one"
            raise ToolError(f"{who} is editing this project now, so your changes can't be shared to it. Share them as a new project instead.")
        p = _read_json(d / "project.json", {}) or {}
        v = p.setdefault("versions", [])
        n = (v[-1]["v"] if v else 0) + 1
        dest = d / f"v{n}.magisx"
        tmp = d / f".v{n}.{uuid.uuid4().hex[:6]}.part"
        shutil.copyfile(pkg, tmp)
        os.replace(tmp, dest)
        u = me()
        v.append({"v": n, "file": dest.name, "by": u["id"], "by_name": u["name"], "at": now(), "note": (note or "")[:500], "size": dest.stat().st_size})
        while len(v) > KEEP:
            old = v.pop(0)
            (d / old.get("file", f"v{old['v']}.magisx")).unlink(missing_ok=True)
        p.update({k: meta[k] for k in ("layers", "crs", "world") if k in meta})
        _write_json(d / "project.json", p)
        self.heartbeat(pid)
        if n > 1:
            self._log("shared version", project=p.get("title"), version=n, note=note or "")
        return self.project(pid)

    def fetch(self, pid: str, v: int, out: Path) -> Path:
        d = self._dir(pid)
        hit = next((x for x in self.versions(pid) if x["v"] == v), None)
        if not hit:
            raise ToolError(f"Version {v} isn't in the team folder.")
        shutil.copyfile(d / hit.get("file", f"v{v}.magisx"), out)
        return out

    def remove(self, pid: str) -> None:
        d = self._dir(pid)
        e = self._editing(d)
        if e and not e["you"] and not e["stale"]:
            raise ToolError(f"{e['name']} is editing this project. Remove it once they're done.")
        title = self._summary(d)["title"]
        shutil.rmtree(d)
        self._log("removed", project=title)


# ------------------------------------------------------------------ Magis Enterprise
class EnterpriseSpace:
    kind = "enterprise"

    def __init__(self):
        from . import portal
        st = portal.status()
        if not st["signed_in"]:
            raise ToolError("Sign in to Magis Enterprise first.")
        if st["kind"] == "github":
            raise ToolError("A GitHub Pages site can't hold team projects: it's a public, read-only site. Use a Magis Enterprise portal server or a shared folder.")
        self.portal = portal
        self.st = st

    def _req(self, *a, **k):
        return self.portal._request(*a, **k)

    @property
    def key(self) -> str:
        return "ent-" + hashlib.sha1(self.st["url"].encode()).hexdigest()[:10]

    @property
    def info(self) -> dict:
        return {"kind": "enterprise", "id": self.st["url"], "name": self.st.get("org") or "Magis Enterprise", "url": self.st["url"],
                "user": self.st.get("user")}

    def teams(self) -> list[dict]:
        return self._req("GET", "teams") or []

    def create_team(self, name: str, members: list[str]) -> dict:
        return self._req("POST", "teams", {"name": name, "members": members})

    def users(self) -> list[dict]:
        return [{"id": u["id"], "name": u["name"], "username": u["username"], "role": u.get("role")} for u in self._req("GET", "users") or []]

    def _summary(self, it: dict) -> dict:
        p = it.get("project") or {}
        e = p.get("editing")
        uid = (self.st.get("user") or {}).get("id")
        if e:
            e = {**e, "you": e.get("uid") == uid}
        return {"id": it["id"], "title": it["title"], "version": p.get("version", 0), "saved_by": p.get("saved_by"), "saved": p.get("saved"),
                "note": p.get("note", ""), "size": p.get("size", 0), "layers": p.get("layers"), "editing": e,
                "can_edit": bool(it.get("can_edit", self.st["user"].get("role") in ("creator", "admin"))), "teams": it.get("team_names", []),
                "owner": it.get("owner_name"),
                "can_remove": self.st["user"].get("role") == "admin" or it.get("owner") == uid}

    def projects(self, team: str | None = None) -> list[dict]:
        q = "items?type=project" + (f"&team={team}" if team else "")
        return [self._summary(it) for it in self._req("GET", q) or []]

    def project(self, pid: str) -> dict:
        return self._summary(self._req("GET", f"items/{pid}"))

    def versions(self, pid: str) -> list[dict]:
        it = self._req("GET", f"items/{pid}")
        return list(reversed((it.get("data") or {}).get("versions") or []))

    def create(self, title: str, pkg: Path, note: str, meta: dict, teams: list[str] | None = None, access: str = "private") -> dict:
        it = self._req("POST", "items", {"type": "project", "title": title, "access": access, "teams": teams or [],
                                         "summary": note or "", "data": meta, "source": {"app": "Magis desktop"}})
        self.push(it["id"], pkg, note or "Shared with the team", meta)
        self.lock(it["id"])
        return self.project(it["id"])

    def lock(self, pid: str, take_over: bool = False) -> dict:
        try:
            it = self._req("POST", f"items/{pid}/edit", {"take_over": take_over, "client": f"Magis desktop on {platform.node()}"})
        except ToolError as e:
            if "editing" in str(e) or "taken" in str(e) or "take over" in str(e):
                cur = self.project(pid)
                if cur.get("editing") and not cur["editing"].get("you"):
                    raise Busy(_busy_msg(cur["editing"]), cur["editing"]) from None
            raise
        return self._summary(it).get("editing")

    def heartbeat(self, pid: str) -> bool:
        return bool((self._req("POST", f"items/{pid}/heartbeat") or {}).get("editing"))

    def release(self, pid: str) -> None:
        self._req("POST", f"items/{pid}/release")

    def push(self, pid: str, pkg: Path, note: str, meta: dict) -> dict:
        import urllib.parse
        q = urllib.parse.urlencode({"note": note or "", "meta": json.dumps(meta)})
        it = self._req("PUT", f"items/{pid}/package?{q}", raw=pkg.read_bytes(), content_type="application/zip")
        return self._summary(it)

    def fetch(self, pid: str, v: int, out: Path) -> Path:
        out.write_bytes(self._req("GET", f"items/{pid}/package?v={int(v)}", want="bytes"))
        return out

    def remove(self, pid: str) -> None:
        self._req("DELETE", f"items/{pid}")

    def activity(self, limit: int = 40) -> list[dict]:
        out = []
        for p in self.projects()[:15]:
            for v in self.versions(p["id"])[:5]:
                out.append({"at": v["at"], "by": v.get("by_name"), "action": "shared version" if v["v"] > 1 else "shared", "project": p["title"],
                            "version": v["v"], "note": v.get("note", "")})
        return sorted(out, key=lambda x: x["at"], reverse=True)[:limit]


# ------------------------------------------------------------------ spaces
def folders() -> list[str]:
    return list((project.org_settings().get("teams") or {}).get("folders") or [])


def space(kind: str, sid: str | None = None):
    if kind == "folder":
        if not sid:
            raise ToolError("Choose the team folder.")
        return FolderSpace(sid)
    if kind == "enterprise":
        return EnterpriseSpace()
    raise ToolError("Unknown team space.")


def spaces() -> dict:
    from . import portal
    out = []
    for f in folders():
        try:
            out.append({**FolderSpace(f).info, "ok": True})
        except ToolError as e:
            out.append({"kind": "folder", "id": f, "name": Path(f).name, "path": f, "ok": False, "error": str(e)})
    st = portal.status()
    ent = None
    if st["signed_in"] and st["kind"] != "github":
        ent = {"kind": "enterprise", "id": st["url"], "name": st.get("org") or "Magis Enterprise", "url": st["url"], "user": st.get("user"), "ok": True}
    return {"folders": out, "enterprise": ent, "portal": {"signed_in": st["signed_in"], "kind": st["kind"], "url": st["url"]}, "me": me()}


def add_folder(path: str, name: str = "") -> dict:
    s = FolderSpace(path)
    info = s.setup(name)
    fs = [f for f in folders() if Path(f).resolve() != Path(path).resolve()] + [str(Path(path))]
    project.save_org_settings({"teams": {"folders": fs}})
    project.audit("teams.add_folder", {"path": str(path)})
    return info


def remove_folder(path: str) -> None:
    project.save_org_settings({"teams": {"folders": [f for f in folders() if f != path]}})


# ------------------------------------------------------------------ the open project
def _meta(ws) -> dict:
    return {"layers": len(ws.layers), "crs": ws.crs, "world": ws.world}


def _package(ws) -> Path:
    tmp = Path(tempfile.mkdtemp(prefix="magis-team-"))
    out = tmp / ((ws.name or "project").replace("/", "_").replace("\\", "_") + ".magisx")
    project.package(ws, str(out))
    return out


def share(ws, kind: str, sid: str | None, title: str, note: str = "", teams: list[str] | None = None, access: str = "private") -> dict:
    """Share the open project with a team; you keep editing it."""
    if not ws.project_path:
        raise ToolError("Save the project first, then share it.")
    if ws.team:
        raise ToolError("This project is already a team project.")
    s = space(kind, sid)
    pkg = _package(ws)
    try:
        if kind == "enterprise":
            p = s.create(title or ws.name, pkg, note, _meta(ws), teams=teams, access=access)
        else:
            p = s.create(title or ws.name, pkg, note, _meta(ws))
    finally:
        shutil.rmtree(pkg.parent, ignore_errors=True)
    ws.team = {"kind": kind, "space": s.info["id"], "space_name": s.info["name"], "id": p["id"], "title": p["title"],
               "version": p["version"], "editing": True, "unshared": False}
    project.save(ws)
    project.audit("teams.share", {"project": p["title"], "space": s.info["name"]})
    return p


def open_project(ws, kind: str, sid: str | None, pid: str, edit: bool, version: int | None = None, take_over: bool = False) -> dict:
    """Open a team project: a working copy on this computer, for editing or read-only."""
    s = space(kind, sid)
    info = s.project(pid)
    latest = info["version"]
    if not latest:
        raise ToolError("This project has no shared version yet.")
    v = int(version or latest)
    note = ""
    if edit:
        if not info.get("can_edit", True):
            raise ToolError("You can open this project read-only. Editing it needs a Creator account in one of its teams.")
        s.lock(pid, take_over)
    base = work_root() / s.key / pid
    folder = base / ("edit" if edit else f"view-v{v}")
    keep = False
    if edit and folder.exists():
        prev = _team_meta(folder)
        if prev and prev.get("unshared"):
            if prev.get("version") == latest and v == latest:
                keep = True  # carry on with your own unshared changes
            else:
                moved = base / f"edit-kept-{time.strftime('%Y%m%d-%H%M%S')}"
                shutil.move(str(folder), str(moved))
                note = f"Your earlier changes weren't shared before someone else shared version {latest}. They're kept in {moved}."
    if not keep:
        shutil.rmtree(folder, ignore_errors=True)
        folder.mkdir(parents=True)
        pkg = s.fetch(pid, v, folder.parent / f".v{v}.magisx")
        try:
            path = project.unpack(str(pkg), str(folder))
        finally:
            pkg.unlink(missing_ok=True)
    else:
        path = str(next(f for f in folder.iterdir() if project.is_project(f)))
    project.open_project(ws, path)
    ws.team = {"kind": kind, "space": s.info["id"], "space_name": s.info["name"], "id": pid, "title": info["title"],
               "version": v, "latest": latest, "editing": bool(edit), "unshared": keep or (edit and v != latest), "restored": v if v != latest else None}
    if edit:
        project.save(ws)
    return {"note": note, "version": v}


def _team_meta(folder: Path) -> dict | None:
    import sqlite3
    hit = next((f for f in folder.iterdir() if project.is_project(f)), None)
    if not hit:
        return None
    try:
        con = sqlite3.connect(hit)
        try:
            row = con.execute("SELECT value FROM gispro_project WHERE key = 'team'").fetchone()
        finally:
            con.close()
        return json.loads(row[0]) if row else None
    except Exception:  # noqa: BLE001
        return None


def _current(ws):
    if not ws.team:
        raise ToolError("This project isn't a team project.")
    t = ws.team
    return space(t["kind"], t["space"] if t["kind"] == "folder" else None), t


def share_changes(ws, note: str = "") -> dict:
    s, t = _current(ws)
    if not t.get("editing"):
        raise ToolError("You're viewing this project read-only. Start editing it to share changes.")
    pkg = _package(ws)
    try:
        p = s.push(t["id"], pkg, note or (f"Restored version {t['restored']}" if t.get("restored") else ""), _meta(ws))
    finally:
        shutil.rmtree(pkg.parent, ignore_errors=True)
    t.update(version=p["version"], latest=p["version"], unshared=False, restored=None)
    project.save(ws)
    project.audit("teams.share_changes", {"project": t["title"], "version": p["version"]})
    return p


def status(ws) -> dict:
    """For the open team project: the newest version, who is editing, and whether you still are."""
    s, t = _current(ws)
    p = s.project(t["id"])
    lost = False
    if t.get("editing"):
        alive = s.heartbeat(t["id"])
        if not alive:
            lost = True
            t["editing"] = False
    t["latest"] = p["version"]
    return {"project": p, "team": t, "newer": p["version"] > t["version"] and not t.get("editing"), "lost": lost}


def done(ws) -> None:
    s, t = _current(ws)
    if t.get("editing"):
        s.release(t["id"])
        t["editing"] = False
        project.save(ws)


def release_quietly(ws) -> None:
    """When Magis closes or opens something else: let others edit."""
    try:
        if ws.team and ws.team.get("editing"):
            s, t = _current(ws)
            s.release(t["id"])
            t["editing"] = False
    except Exception:  # noqa: BLE001
        pass
