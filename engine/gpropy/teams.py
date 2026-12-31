"""Teams and sharing: work on GIS Pro projects together.

A team lives in a shared folder (OneDrive, SharePoint, Dropbox, Google Drive or a network drive) or
on GIS Pro Enterprise. One person edits a project at a time; everyone else opens it read-only;
every share is a new version. This is the same system as Profile > Share with team in the app.

    team = gp.teams.folder("C:/Users/me/OneDrive - County/GIS team")
    team.projects()
    team.share(project, title="Cedar Creek", note="First version")   # you're now editing it
    team.share_changes(project, "Updated the floodplain")            # version 2
    team.done(project)                                                # others can edit again
    p = team.open(project_id)                                         # read-only copy of the newest version
    p = team.open(project_id, edit=True)                              # take the edit lock
    team.download(project_id, "C:/exports", version=1)                # a .gisprox package

For a team on GIS Pro Enterprise, use gp.teams.enterprise() after signing in to the portal in
GIS Pro desktop, or gp.Enterprise(...).projects to manage projects on the portal.
"""
from __future__ import annotations

import shutil
from pathlib import Path

from gispro_engine import teams as _t
from gispro_engine.registry import ToolError

from ._core import GproError, Project

__all__ = ["Team", "folder", "enterprise", "spaces", "Busy"]

Busy = _t.Busy  # raised when someone else is editing; .editing says who


class Team:
    """One team space: a shared folder, or GIS Pro Enterprise."""

    def __init__(self, kind: str, sid: str | None):
        self.kind, self.id = kind, sid
        self._s = _t.space(kind, sid)

    @property
    def name(self) -> str:
        return self._s.info.get("name", "") if hasattr(self._s, "info") else "GIS Pro Enterprise"

    def projects(self, team: str | None = None) -> list[dict]:
        """The team's projects: title, newest version, who shared it, and who is editing."""
        return self._s.projects(team) if self.kind == "enterprise" else self._s.projects()

    def versions(self, project_id: str) -> list[dict]:
        """Every version kept, newest first: ``v`` (the number), who shared it (``by_name``), ``at``, ``note``, ``size``."""
        return self._s.versions(project_id)

    def activity(self, limit: int = 40) -> list[dict]:
        """Who shared, edited, took over or finished what, newest first."""
        return self._s.activity(limit) if self.kind == "folder" else self._s.activity()

    def _call(self, fn, *a, **kw):
        try:
            return fn(*a, **kw)
        except Busy:
            raise
        except ToolError as e:
            raise GproError(str(e)) from None

    def share(self, project: Project, title: str | None = None, note: str = "", teams: list[str] | None = None,
              access: str = "private") -> dict:
        """Share a saved project with the team as version 1. You hold the edit lock afterwards."""
        if not project.path:
            raise GproError("Save the project first (project.save()), then share it.")
        return self._call(_t.share, project.ws, self.kind, self.id, title or project.name, note, teams or [], access)

    def open(self, project_id: str, edit: bool = False, version: int | None = None, take_over: bool = False) -> Project:
        """Open a team project: read-only (the newest version, or ``version``), or to edit (``edit=True``).

        Raises :class:`Busy` when someone else is editing; ``take_over=True`` takes a lock that has gone stale.
        """
        p = Project.new()
        r = self._call(_t.open_project, p.ws, self.kind, self.id, project_id, edit, version, take_over)
        if r.get("note"):
            print(r["note"])
        return p

    @staticmethod
    def share_changes(project: Project, note: str = "") -> dict:
        """Share your changes as a new version (you must be editing it)."""
        try:
            return _t.share_changes(project.ws, note)
        except ToolError as e:
            raise GproError(str(e)) from None

    @staticmethod
    def status(project: Project) -> dict:
        """The newest version, who is editing, and whether you still are."""
        return _t.status(project.ws)

    @staticmethod
    def done(project: Project) -> None:
        """Stop editing so others on the team can edit."""
        _t.done(project.ws)

    def download(self, project_id: str, to: str, version: int | None = None) -> str:
        """Save a version (the newest by default) as a ``.gisprox`` package."""
        v = version or self._s.project(project_id)["version"]
        out = Path(to)
        if out.is_dir() or not out.suffix:
            out.mkdir(parents=True, exist_ok=True)
            out = out / f"{self._s.project(project_id)['title']}-v{v}.gisprox"
        got = self._call(self._s.fetch, project_id, v, out)
        if Path(got) != out:
            shutil.copyfile(got, out)
        return str(out)

    def remove(self, project_id: str) -> None:
        """Remove a project and all its versions from the team."""
        self._call(self._s.remove, project_id)

    def __repr__(self) -> str:
        return f"<Team {self.name!r} ({self.kind})>"


def folder(path: str, name: str = "") -> Team:
    """A team in a shared folder. The folder is set up for GIS Pro the first time and remembered in Share with team."""
    try:
        s = _t.add_folder(str(path), name)
    except ToolError as e:
        raise GproError(str(e)) from None
    return Team("folder", s["id"])


def enterprise() -> Team:
    """The GIS Pro Enterprise portal you're signed in to in GIS Pro desktop."""
    s = _t.spaces().get("enterprise")
    if not s:
        raise GproError("Sign in to GIS Pro Enterprise first (GIS Pro desktop: Profile > Sign in to GIS Pro Enterprise).")
    return Team("enterprise", s["id"])


def spaces() -> dict:
    """The team folders and portal GIS Pro knows about, and who you are on them."""
    return _t.spaces()
