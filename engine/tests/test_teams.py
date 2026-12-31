"""Working on projects together in a shared team folder: one editor, versions, read-only for the rest."""
from __future__ import annotations

import json
import os
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from gispro_engine import project, teams
from gispro_engine.registry import ToolError
from gispro_engine.sample_data import build
from gispro_engine.workspace import Workspace


@pytest.fixture(scope="module")
def sample(tmp_path_factory):
    os.environ["GISPRO_CONFIG"] = str(tmp_path_factory.mktemp("cfg"))
    project.CONFIG_DIR = Path(os.environ["GISPRO_CONFIG"])
    return build(tmp_path_factory.mktemp("Cedar Creek"))


def be(name):
    """Switch who is working (each person has their own GIS Pro profile)."""
    project.save_org_settings({"user": {"id": name.lower(), "name": name}})


def test_team_folder_round_trip(sample, tmp_path):
    folder = tmp_path / "OneDrive - County" / "GIS team"
    folder.mkdir(parents=True)
    info = teams.add_folder(str(folder), "Flood team")
    assert info["name"] == "Flood team" and (folder / teams.TEAM_FILE).exists()
    assert teams.spaces()["folders"][0]["name"] == "Flood team"

    # Ana shares her project and keeps editing it
    be("Ana")
    ana = Workspace(sample.parent)
    project.open_project(ana, str(sample))
    p = teams.share(ana, "folder", str(folder), "Cedar Creek", "First version")
    assert p["version"] == 1 and ana.team["editing"] and ana.state()["team"]["id"] == p["id"]
    pid = p["id"]
    with pytest.raises(ToolError):
        teams.share(ana, "folder", str(folder), "again")

    # Ben can only look while Ana edits
    be("Ben")
    ben = Workspace(sample.parent)
    with pytest.raises(teams.Busy) as busy:
        teams.open_project(ben, "folder", str(folder), pid, edit=True)
    assert busy.value.editing["name"] == "Ana" and not busy.value.editing["stale"]
    teams.open_project(ben, "folder", str(folder), pid, edit=False)
    assert not ben.team["editing"] and len(ben.layers) == len(ana.layers)
    assert Path(ben.project_path).is_relative_to(project.CONFIG_DIR / "teams"), "Ben works on his own copy"
    with pytest.raises(ToolError):
        teams.share_changes(ben, "sneaky")

    # Ana shares a change; Ben sees there's a newer version
    be("Ana")
    ana.bookmarks.append({"name": "Bridge", "bounds": [-97.75, 30.26, -97.74, 30.27]})
    project.save(ana)
    v2 = teams.share_changes(ana, "Added a bookmark at the bridge")
    assert v2["version"] == 2 and not ana.team["unshared"]
    be("Ben")
    st = teams.status(ben)
    assert st["newer"] and st["project"]["note"] == "Added a bookmark at the bridge" and st["project"]["saved_by"] == "Ana"

    # Ana is done; Ben edits the new version
    be("Ana")
    teams.done(ana)
    be("Ben")
    teams.open_project(ben, "folder", str(folder), pid, edit=True)
    assert ben.team["editing"] and ben.team["version"] == 2
    assert any(b["name"] == "Bridge" for b in ben.bookmarks)

    # Ben goes quiet for 20 minutes: Ana may take over, and Ben can't overwrite her work
    lock = folder / "projects" / pid / "editing.json"
    e = json.loads(lock.read_text())
    e["heartbeat"] = (datetime.now(timezone.utc) - timedelta(minutes=20)).isoformat()
    lock.write_text(json.dumps(e))
    be("Ana")
    with pytest.raises(teams.Busy) as busy:
        teams.open_project(ana, "folder", str(folder), pid, edit=True)
    assert busy.value.editing["stale"]
    teams.open_project(ana, "folder", str(folder), pid, edit=True, take_over=True)
    assert ana.team["editing"]
    be("Ben")
    assert teams.status(ben)["lost"] and not ben.team["editing"]
    with pytest.raises(ToolError):
        teams.share_changes(ben)

    # versions: Ana restores version 1 and shares it as version 3
    be("Ana")
    vs = teams.space("folder", str(folder)).versions(pid)
    assert [v["v"] for v in vs] == [2, 1] and vs[0]["by_name"] == "Ana"
    teams.open_project(ana, "folder", str(folder), pid, edit=True, version=1)
    assert ana.team["unshared"] and not any(b["name"] == "Bridge" for b in ana.bookmarks)
    v3 = teams.share_changes(ana)
    assert v3["version"] == 3 and v3["note"] == "Restored version 1"

    # the activity feed tells the story
    acts = [a["action"] for a in teams.space("folder", str(folder)).activity()]
    for a in ("shared", "started editing", "shared version", "done editing", "took over"):
        assert a in acts

    # reopening the working copy from Recent doesn't claim the lock
    path = ana.project_path
    teams.done(ana)
    again = Workspace(sample.parent)
    project.open_project(again, path)
    assert again.team["id"] == pid and not again.team["editing"]


def test_package_carries_outside_data(sample, tmp_path):
    outside = tmp_path / "elsewhere"
    outside.mkdir()
    src = outside / "wells.geojson"
    src.write_text(json.dumps({"type": "FeatureCollection", "features": [
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-97.745, 30.265]}, "properties": {"n": 1}}]}))
    ws = Workspace(sample.parent)
    project.open_project(ws, str(sample))
    ws.add_data(str(src))
    project.save(ws)
    out = tmp_path / "pkg.gisprox"
    project.package(ws, str(out))
    with zipfile.ZipFile(out) as z:
        assert "external/elsewhere/wells.geojson" in z.namelist()
    # the project on disk still points at the original file
    assert Path(ws.find("wells").source) == src
    dest = tmp_path / "unpacked"
    w2 = Workspace(dest)
    project.open_project(w2, project.unpack(str(out), str(dest)))
    l = w2.find("wells")
    assert Path(l.source) == (dest / "external" / "elsewhere" / "wells.geojson").resolve() and Path(l.source).exists()
