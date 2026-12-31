"""magis: Magis in Python (projects, tools, desktop actions, teams, CRS and Magis Enterprise)."""
from __future__ import annotations

import inspect
import os
import shutil
import socket
import subprocess
import sys
from pathlib import Path

import pytest

import magis as gp
from magis_engine import project as engine_project
from magis_engine.registry import TOOLS, load_all
from magis_engine.sample_data import build

ROOT = Path(__file__).resolve().parents[2]
NODE = shutil.which("node") or (r"C:\Program Files\nodejs\node.exe" if Path(r"C:\Program Files\nodejs\node.exe").exists() else None)
PW = "magis-test-pass"


@pytest.fixture(autouse=True)
def scratch_settings(tmp_path, monkeypatch):
    """Recent projects, team folders and the audit log go to a temporary folder, never ~/.magis."""
    monkeypatch.setenv("MAGIS_CONFIG", str(tmp_path / "cfg"))
    monkeypatch.setattr(engine_project, "CONFIG_DIR", tmp_path / "cfg")
    (tmp_path / "cfg").mkdir(exist_ok=True)


@pytest.fixture()
def proj(tmp_path):
    return gp.open_project(build(tmp_path / "Cedar Creek"))


def test_every_tool_is_a_function_with_a_real_signature():
    load_all()
    names = {t["name"] for t in gp.tools()}
    assert names == {n for n, t in TOOLS.items() if not t.ui_only}
    for n in names:
        f = getattr(gp, n)
        sig = inspect.signature(f)
        assert [p.name for p in sig.parameters.values()][:-1] == [p.name for p in sorted(TOOLS[n].params, key=lambda p: not p.required)]
        assert "Parameters" in f.__doc__ and TOOLS[n].label in f.__doc__
    assert "buffer" in dir(gp) and "slope" in dir(gp.raster) and gp.analysis.buffer is gp.buffer
    assert {t["namespace"] for t in gp.tools()} <= set(gp.CATEGORIES.values())
    assert all(t["category"] == "Raster" for t in gp.tools("raster"))
    with pytest.raises(AttributeError, match="no tool"):
        gp.not_a_tool
    with pytest.raises(TypeError):
        gp.buffer(distance=5)  # input is required
    assert "distance" in gp.tool_help("buffer")


def test_project_layers_tools_and_results(proj, tmp_path):
    assert proj is gp.current()
    names = [l.name for l in proj.layers]
    assert "Parcels" in names and "Cedar Creek" in proj
    parcels = proj["Parcels"]
    assert parcels.kind == "vector" and len(parcels.read()) == parcels.count
    r = gp.buffer("Cedar Creek", distance=200, unit="feet")
    assert r.output and r.output.name in [l.name for l in proj.layers] and "200 feet" in r.summary
    clip = gp.clip(parcels, r.output)                    # Layer objects work as parameters
    inside = clip.read()
    assert 0 < len(inside) < parcels.count
    assert gp.read(clip.output).shape == inside.shape
    # a GeoDataFrame straight into a tool
    pts = inside.copy()
    pts["geometry"] = pts.geometry.centroid
    b = gp.buffer(pts, 25, dissolve=False)
    assert len(b.read()) == len(pts)
    # a table result
    st = gp.summary_statistics(parcels, field=parcels.read().select_dtypes("number").columns[0])
    assert st.table is not None and len(st.table)
    # history -> script, undo, save and reopen
    assert proj.history[-1]["tool"] == "summary_statistics"
    sc = proj.script()
    assert sc.startswith("import magis as gp") and "gp.buffer(" in sc and "gp.clip(" in sc
    before = len(proj.layers)
    assert proj.undo() and len(proj.layers) == before - 1
    out = proj.save(tmp_path / "copy.magis")
    again = gp.Project.open(out)
    assert [l.name for l in again.layers] == [l.name for l in proj.layers]
    with pytest.raises(gp.GproError, match="no parameter"):
        proj.run("buffer", input="Parcels", wrong=1)
    with pytest.raises(gp.GproError):
        proj.layer("No such layer")
    # a raster tool by category
    dem = next(l for l in proj.layers if l.kind == "raster")
    sl = gp.raster.slope(dem)
    assert sl.output.kind == "raster" and os.path.exists(sl.output.path)


def test_new_project_and_package(tmp_path):
    p = gp.new_project("Scratch", tmp_path / "scratch", crs="EPSG:3857")
    src = build(tmp_path / "src")
    added = p.add(src.parent / "data" / "cedar_creek.gpkg", layer="parcels", name="Parcels")
    assert added.name == "Parcels" and p.crs == "EPSG:3857"
    path = p.save()
    assert path.endswith("Scratch.magis") and Path(path).exists()
    pk = p.package(tmp_path / "scratch.magisx")
    assert Path(tmp_path / "scratch.magisx").exists() and pk


def test_desktop_actions(proj):
    d = proj.desktop
    assert "layer" in dir(d) and "table" in dir(d.layer) and len(gp.desktop.methods()) > 100
    parcels = proj["Parcels"]
    fields = d.layer.fields(id=parcels.id)
    assert fields
    t = d.layer.table(id=parcels.id, limit=5)
    assert len(t["rows"]) == 5
    d.select.set(layer=parcels.id, fids=[0, 1, 2])
    assert len(proj.ws.selection[parcels.id]) == 3
    d.select.clear()
    assert not any(proj.ws.selection.values())
    gp.buffer("Cedar Creek", 50)
    n = len(proj.layers)
    d.undo()
    assert len(proj.layers) == n - 1
    with pytest.raises(AttributeError, match="no 'nope'"):
        d.nope
    # the rpc module's own workspace is left as it was
    from magis_engine import rpc
    assert rpc.WS is not proj.ws


def test_crs():
    hits = gp.crs.search("texas central", limit=5)
    assert any("Texas Central" in h["name"] for h in hits)
    assert "Texas" in gp.crs.info("EPSG:2277")["name"]
    assert gp.crs.transformations("EPSG:4267", "EPSG:4269")


def test_folder_team(tmp_path, proj):
    (tmp_path / "OneDrive" / "GIS team").mkdir(parents=True)
    team = gp.teams.folder(tmp_path / "OneDrive" / "GIS team", "GIS team")
    proj.save()
    sh = team.share(proj, "Cedar Creek", note="First version")
    pid = sh.get("id") or sh.get("project", {}).get("id") or team.projects()[0]["id"]
    assert team.projects()[0]["version"] == 1
    gp.buffer("Cedar Creek", 100)
    proj.save()
    team.share_changes(proj, "Added a buffer")
    assert [v["v"] for v in team.versions(pid)] == [2, 1]  # newest first
    team.done(proj)
    ro = team.open(pid)
    assert any("buffer" in l.name for l in ro.layers)
    out = team.download(pid, str(tmp_path / "exports"), version=1)
    assert Path(out).exists() and out.endswith("v1.magisx")
    assert team.activity()


@pytest.mark.skipif(not NODE or not (ROOT / "enterprise" / "server" / "server.mjs").exists(), reason="needs Node.js and the enterprise folder")
def test_enterprise_administration(tmp_path, monkeypatch):
    monkeypatch.setenv("MAGIS_NODE", NODE)
    s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
    with gp.enterprise.serve(port, data=str(tmp_path / "portal")) as portal:
        assert portal.running and gp.enterprise.serve(port, data=str(tmp_path / "portal")).proc is None  # reused
        ent = gp.Enterprise(portal.url)
        assert ent.health()["product"] == "Magis Enterprise"
        admin = ent.setup("admin", PW, "Admin", "Example GIS")
        assert admin["role"] == "admin" and ent.org["name"] == "Example GIS"
        ent.update_org(name="Example GIS Office")
        assert ent.org["name"] == "Example GIS Office"
        ent.users.create("ana", PW, "Ana", role="creator", must_change_password=False)
        ent.users.create("ben", PW, "Ben", role="viewer", must_change_password=False)
        assert {u["username"] for u in ent.users.list()} == {"admin", "ana", "ben"}
        ent.users.set_role("ben", "creator")
        assert ent.users.get("ben")["role"] == "creator"
        with pytest.raises(gp.EnterpriseError, match="role"):
            ent.users.create("cy", PW, role="boss")
        # a creator makes a team and publishes a layer to it
        ana = gp.Enterprise(portal.url, "ana", PW)
        team = ana.teams.create("Floodplain mapping", members=["ben"])
        assert {m["username"] for m in ana.teams.get("Floodplain mapping")["members"]} >= {"ana", "ben"}
        import geopandas as gpd
        from shapely.geometry import Point
        gdf = gpd.GeoDataFrame({"name": ["gauge"]}, geometry=[Point(-97.7, 30.3)], crs=4326)
        lyr = ana.layers.publish(gdf, "Gauges", teams=[team["id"]])
        assert len(ana.layers.read(lyr)) == 1
        ben = gp.Enterprise(portal.url, "ben", PW)
        assert [i["title"] for i in ben.teams.content(team)] == ["Gauges"]
        # only the owner (or an administrator) can change who sees it or delete it
        with pytest.raises(gp.EnterpriseError) as e:
            ben.items.share(lyr, access="public")
        assert e.value.status == 403
        ana.items.share(lyr, access="org")
        assert ent.items.get(lyr)["access"] == "org"
        wm = ana.items.create("webmap", "Floodplain", data={"layers": [{"item": lyr["id"]}]}, teams=[team["id"]])
        assert ana.items.search(type="webmap", team=team)[0]["id"] == wm["id"]
        ana.teams.remove_members(team, "ben")
        with pytest.raises(gp.EnterpriseError):
            ben.teams.get("Floodplain mapping")
        # administration
        st = ent.stats()
        assert st and ent.activity(20)
        ent.users.disable("ben")
        with pytest.raises(gp.EnterpriseError, match="match"):
            gp.Enterprise(portal.url, "ben", PW)
        ent.users.delete("ana", transfer_to="admin")
        assert ent.items.get(wm)["owner"] == admin["id"]
        tok = ent.token
        ent.sign_out()
        with pytest.raises(gp.EnterpriseError) as e:
            gp.Enterprise(portal.url, token=tok)
        assert e.value.status == 401
    assert not portal.running


def test_command_line(tmp_path):
    src = build(tmp_path / "Cedar Creek")
    run = lambda *a: subprocess.run([sys.executable, "-m", "magis", *a], capture_output=True, text=True, cwd=str(tmp_path))
    r = run("tools", "raster")
    assert r.returncode == 0 and "raster.slope" in r.stdout
    r = run("run", "buffer", "--project", str(src), "input=Cedar Creek", "distance=150")
    assert r.returncode == 0 and "150" in r.stdout, r.stderr
    r = run("script", str(src))
    assert "gp.buffer(" in r.stdout
    r = run("run", "nope", "--project", str(src))
    assert r.returncode == 1 and "no tool" in r.stderr
