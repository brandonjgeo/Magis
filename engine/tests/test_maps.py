"""Several maps and layouts in one project."""
import pytest

from magis_engine import maps, project, rpc
from magis_engine.registry import ToolError
from magis_engine.workspace import Workspace


@pytest.fixture(autouse=True)
def scratch(tmp_path, monkeypatch):
    monkeypatch.setenv("MAGIS_CONFIG", str(tmp_path / "cfg"))
    monkeypatch.setattr(project, "CONFIG_DIR", tmp_path / "cfg", raising=False)
    ws = Workspace(tmp_path / "p")
    monkeypatch.setattr(rpc, "WS", ws)
    yield ws


def _add(ws, tmp_path, name):
    import geopandas as gpd, shapely
    g = gpd.GeoDataFrame({"n": [1]}, geometry=[shapely.Point(0, 0)], crs=4326)
    return ws.write_vector(g, name)


def test_maps_keep_their_own_layers_and_save(tmp_path, scratch):
    ws = scratch
    st = rpc.state()
    assert [m["name"] for m in st["maps"]] == ["Map"] and st["layouts"][0]["name"] == "Layout"
    _add(ws, tmp_path, "Water mains")
    ws.basemap = "streets"
    util = st["maps"][0]["id"]
    rpc.map_rename(util, "Utility map")
    st = rpc.map_new("Planning")
    plan = st["map"]["id"]
    assert st["map_id"] == plan and st["layers"] == [] and st["basemap"] == "streets"
    _add(ws, tmp_path, "Zoning")
    st = rpc.map_open(util)
    assert [l["name"] for l in st["layers"]] == ["Water mains"]
    assert {m["name"]: m["layers"] for m in st["maps"]} == {"Utility map": 1, "Planning": 1}
    # a copy has the same layers; a second layout belongs to the planning map
    st = rpc.map_new("Utility copy", copy=util)
    assert [l["name"] for l in st["layers"]] == ["Water mains"]
    rpc.map_open(util)
    st = rpc.layout_new("Planning sheet", map=plan)
    assert st["map_id"] == plan and st["layout"] == {}
    rpc.project_set(layout={"elements": [{"id": "t", "type": "text"}]})
    first = st["layouts"][0]["id"]
    st = rpc.layout_open(first)
    assert st["map_id"] == util and st["layout"] != {"elements": [{"id": "t", "type": "text"}]}
    path = project.save(ws, str(tmp_path / "p" / "two maps.magis"))
    ws2 = Workspace(tmp_path / "p")
    project.open_project(ws2, path)
    assert [m["name"] for m in ws2.maps] == ["Utility map", "Utility copy", "Planning"]
    assert [l.name for l in ws2.layers] == ["Water mains"]
    maps.open_layout(ws2, [l for l in ws2.layouts if l["name"] == "Planning sheet"][0]["id"])
    assert ws2.map_id == plan and [l.name for l in ws2.layers] == ["Zoning"]
    assert ws2.layout == {"elements": [{"id": "t", "type": "text"}]}
    assert ws2.basemap == "streets"


def test_remove_keeps_one_and_moves_layouts(scratch):
    ws = scratch
    first = ws.map_id
    with pytest.raises(ToolError):
        rpc.map_remove(first)
    other = rpc.map_new("Second")["map"]["id"]
    rpc.layout_new("Second layout", map=other)
    st = rpc.map_remove(other)
    assert st["map_id"] == first and len(st["maps"]) == 1
    assert all(l["map"] == first for l in st["layouts"])
    st = rpc.layout_remove(st["layouts"][1]["id"])
    with pytest.raises(ToolError):
        rpc.layout_remove(st["layouts"][0]["id"])  # a project keeps one layout


def test_old_projects_open_with_one_map(tmp_path, scratch):
    ws = scratch
    _add(ws, tmp_path, "Roads")
    path = project.save(ws, str(tmp_path / "p" / "old.magis"))
    import json, sqlite3
    con = sqlite3.connect(path)
    for k in ("maps", "map_id", "map_store", "layouts", "layout_id", "layout_store"):
        con.execute("DELETE FROM gispro_project WHERE key = ?", (k,))
    con.commit(); con.close()
    ws2 = Workspace(tmp_path / "p")
    project.open_project(ws2, path)
    assert len(ws2.maps) == 1 and len(ws2.layouts) == 1 and [l.name for l in ws2.layers] == ["Roads"]
