"""Projects live in folders of their own; packages and shares carry the whole folder."""
from __future__ import annotations

import json
import sqlite3
import zipfile
from pathlib import Path

import geopandas as gpd
import pytest
from shapely.geometry import Point

from magis_engine import project, rpc
from magis_engine.registry import ToolError


@pytest.fixture(autouse=True)
def cfg(tmp_path, monkeypatch):
    monkeypatch.setenv("MAGIS_CONFIG", str(tmp_path / "cfg"))
    monkeypatch.setattr(project, "CONFIG_DIR", tmp_path / "cfg")


def _points(path: Path, layer="pts") -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    gpd.GeoDataFrame({"name": ["a", "b"]}, geometry=[Point(-121.49, 38.57), Point(-121.5, 38.58)], crs=4326).to_file(path, layer=layer, driver="GPKG")
    return path


def test_safe_name_and_container_path(tmp_path):
    assert project.safe_name('Sacramento, CA: "draft"?') == "Sacramento, CA draft"
    assert project.safe_name("CON") == "_CON"
    assert project.safe_name("  ") == "Untitled project"
    assert Path(project.container_path(str(tmp_path / "Flood study.magis"))) == tmp_path / "Flood study" / "Flood study.magis"
    # already in its own folder: no second one
    assert Path(project.container_path(str(tmp_path / "Flood study" / "Flood study.magis"))) == tmp_path / "Flood study" / "Flood study.magis"


def test_new_project_gets_its_own_folder(tmp_path):
    st = rpc.METHODS["project.new"](name="Sacramento, CA", folder=str(tmp_path))
    p = Path(st["path"])
    assert p == tmp_path / "Sacramento, CA" / "Sacramento, CA.magis" and p.exists()
    assert st["container"] and Path(st["home"]) == p.parent
    with pytest.raises(ToolError):
        rpc.METHODS["project.new"](name="Sacramento, CA", folder=str(tmp_path))


def test_collect_package_and_save_as(tmp_path):
    rpc.METHODS["project.new"](name="Downtown", folder=str(tmp_path / "projects"))
    ws = rpc.WS
    home = Path(ws.home)
    outside = _points(tmp_path / "elsewhere" / "landmarks.gpkg")
    ws.add_data(str(outside), "pts")
    (home / "notes.txt").write_text("field notes")
    (home / "docs").mkdir()
    (home / "docs" / "brief.pdf").write_bytes(b"%PDF-1.4 test")
    (home / ".cache").mkdir()
    (home / ".cache" / "x.bin").write_bytes(b"skip")
    rpc.METHODS["project.save"]()

    # the package has the whole folder plus the outside data
    out = home / "Downtown.magisx"
    r = project.package(ws, str(out))
    names = set(zipfile.ZipFile(out).namelist())
    assert {"Downtown.magis", "notes.txt", "docs/brief.pdf", "external/elsewhere/landmarks.gpkg"} <= names
    assert not any(n.startswith(".cache") or n.endswith(".magisx") for n in names)
    assert r["files"] == len(names)

    # collect brings outside data into data/ and points the layer there
    c = rpc.METHODS["project.collect"]()
    assert c["files"] == 1 and c["layers"] == 1
    assert Path(ws.layers[0].source) == home / "data" / "landmarks.gpkg"
    outside.unlink()
    rpc.METHODS["project.open"](path=str(home / "Downtown.magis"))
    assert len(rpc.WS.read(rpc.WS.layers[0].id)) == 2

    # save as: a new folder of its own, with everything in the old one
    st = rpc.METHODS["project.save"](path=str(tmp_path / "copies" / "Downtown v2.magis"))
    nb = tmp_path / "copies" / "Downtown v2"
    assert Path(st["path"]) == nb / "Downtown v2.magis"
    assert (nb / "notes.txt").exists() and (nb / "docs" / "brief.pdf").exists() and (nb / "data" / "landmarks.gpkg").exists()
    assert not (nb / "Downtown.magis").exists()
    assert Path(rpc.WS.layers[0].source) == nb / "data" / "landmarks.gpkg"
    assert Path(rpc.WS.folders[0]) == nb and home not in [Path(f) for f in rpc.WS.folders]
    con = sqlite3.connect(nb / "Downtown v2.magis")
    src = json.loads(con.execute("SELECT json FROM gispro_layers").fetchone()[0])["source"]
    con.close()
    assert src == "data/landmarks.gpkg"

    # a package opened elsewhere works offline
    pkg = project.package(rpc.WS, str(tmp_path / "share" / "Downtown v2.magisx"))
    st = rpc.METHODS["project.open"](path=pkg["path"])
    assert st["container"] and len(rpc.WS.read(rpc.WS.layers[0].id)) == 2
    assert (Path(st["home"]) / "docs" / "brief.pdf").exists()


def test_old_project_without_folder_packages_only_its_data(tmp_path):
    loose = tmp_path / "Downloads"
    _points(loose / "used.gpkg")
    (loose / "unrelated.zip").write_bytes(b"x" * 10)
    rpc.METHODS["project.new"](name="Tmp", folder=str(tmp_path / "x"))
    ws = rpc.WS
    ws.add_data(str(loose / "used.gpkg"), "pts")
    project.save(ws, str(loose / "Old.magis"))
    ws.container = False  # saved before project folders, beside other files
    project.save(ws)
    rpc.METHODS["project.open"](path=str(loose / "Old.magis"))
    assert not rpc.WS.container
    out = tmp_path / "old.magisx"
    project.package(rpc.WS, str(out))
    names = set(zipfile.ZipFile(out).namelist())
    assert "used.gpkg" in names and "unrelated.zip" not in names
