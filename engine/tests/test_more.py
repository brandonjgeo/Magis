"""Tests of the newer analysis tools, coordinate system catalog, other worlds and agent key handling."""
from __future__ import annotations

import os
from pathlib import Path

import pytest

from gispro_engine import crs_catalog, data_access as da, project, rpc, runner, secrets_store
from gispro_engine.registry import TOOLS, ToolError, load_all
from gispro_engine.sample_data import build
from gispro_engine.workspace import Workspace


@pytest.fixture(scope="module")
def sample(tmp_path_factory):
    os.environ["GISPRO_CONFIG"] = str(tmp_path_factory.mktemp("cfg"))
    project.CONFIG_DIR = Path(os.environ["GISPRO_CONFIG"])
    return build(tmp_path_factory.mktemp("Cedar Creek"))


@pytest.fixture()
def ws(sample):
    w = Workspace(sample.parent)
    project.open_project(w, str(sample))
    load_all()
    return w


def L(ws, name):
    return ws.find(name).id


def run(ws, name, **p):
    return runner.run_tool(ws, name, p, "You")


def last(ws):
    return ws.layers[0]


def test_overlay_and_conversions(ws):
    parcels, flood, creek = L(ws, "Parcels"), L(ws, "Floodplain, 100-year"), L(ws, "Cedar Creek")
    for name, p in [("symmetrical_difference", {"input": parcels, "overlay": flood}),
                    ("identity", {"input": parcels, "overlay": flood}),
                    ("multi_ring_buffer", {"input": creek, "distances": "100, 300", "unit": "feet"}),
                    ("feature_to_point", {"input": parcels, "inside": True}),
                    ("feature_vertices_to_points", {"input": creek, "which": "both ends"}),
                    ("points_along_lines", {"input": creek, "distance": 200, "unit": "feet", "include_ends": True}),
                    ("polygon_to_line", {"input": flood}),
                    ("multipart_to_singlepart", {"input": parcels}),
                    ("minimum_bounding_geometry", {"input": parcels, "shape": "rotated rectangle", "group": "each group", "group_field": "zoning"}),
                    ("repair_geometry", {"input": parcels, "drop_empty": True}),
                    ("generate_tessellation", {"extent": parcels, "shape": "hexagon", "size": 5, "unit": "acres", "clip": True})]:
        r = run(ws, name, **p)
        assert r["summary"], name
        assert len(ws.read(last(ws).id)) > 0, name
    assert "valid" in run(ws, "check_geometry", input=parcels)["summary"]


def test_surfaces_and_stats(ws):
    pts = run(ws, "feature_to_point", input=L(ws, "Parcels"), inside=True)
    pid = last(ws).id
    assert "Density" in run(ws, "kernel_density", input=pid, weight="acres", radius=800, cell_size=40, unit="feet")["summary"]
    assert last(ws).kind == "raster"
    assert "IDW" in run(ws, "idw", input=pid, field="acres", power=2, neighbors=8, cell_size=60, unit="feet")["summary"]
    assert "Kriged" in run(ws, "kriging", input=pid, field="acres", cell_size=120, unit="feet", error_surface=True)["summary"]
    run(ws, "thiessen_polygons", input=pid)
    assert ws.layers[0].geometry == "polygon"
    assert "ratio" in run(ws, "average_nearest_neighbor", input=pid)["summary"]
    run(ws, "mean_center", input=pid, weight="acres", group_field="zoning")
    run(ws, "standard_ellipse", input=pid, deviations="1")
    t = run(ws, "pivot_table", input=L(ws, "Parcels"), rows="zoning", columns="zoning", statistic="count")
    assert t["table"]["rows"]
    t = run(ws, "tabulate_intersection", zones=L(ws, "Parcels"), zone_field="zoning", classes=L(ws, "Floodplain, 100-year"), unit="acres")
    assert "percent" in t["table"]["columns"]


def test_trend_and_xy(ws, tmp_path):
    import pandas as pd
    rows = [{"site": s, "year": y, "x": -97.8 + i * 0.01, "y": 30.27, "v": (y - 2000) * (1 if s == "A" else -1) + (y % 3)}
            for i, s in enumerate("AB") for y in range(2000, 2015)]
    csv = tmp_path / "obs.csv"
    pd.DataFrame(rows).to_csv(csv, index=False)
    ws.add_data(str(csv))
    tid = last(ws).id
    r = run(ws, "trend_test", input=tid, time_field="year", value_field="v", group_field="site")
    assert "1 rising, 1 falling" in r["summary"]
    run(ws, "xy_table_to_point", input=tid, x_field="x", y_field="y", crs="EPSG:4326")
    assert last(ws).geometry == "point" and last(ws).count == 30


def test_crs_catalog():
    r = crs_catalog.search("texas central", kind="projected")
    assert any(x["code"] == "EPSG:2277" for x in r["results"])
    assert crs_catalog.search("2277")["results"][0]["code"] == "EPSG:2277"
    v = crs_catalog.search("navd88", kind="vertical")["results"]
    assert any(x["code"] == "EPSG:5703" for x in v)
    i = crs_catalog.info("EPSG:2277")
    assert i["datum"].startswith("North American Datum 1983") and "foot" in " ".join(i["units"]).lower()
    c = crs_catalog.compound("EPSG:2277", "EPSG:5703")
    assert c["code"] == "EPSG:2277+5703"
    t = crs_catalog.transformations("EPSG:4267", "EPSG:4269", [-98, 30, -97, 31])
    assert t["operations"] and t["operations"][0]["pipeline"]
    mars = crs_catalog.search("mars", body="Mars")["results"]
    assert mars and all(x["body"] == "Mars" for x in mars)


def test_other_world_display(ws):
    rpc.WS = ws
    rpc.project_set(world="Mars")
    assert ws.world == "Mars" and crs_catalog.body_of_crs(ws.crs) == "Mars"
    import geopandas as gpd
    from shapely.geometry import Point
    g = gpd.GeoDataFrame({"n": [1]}, geometry=[Point(137.4, -4.6)], crs=crs_catalog.BODIES["Mars"]["geographic"])
    # Gale crater shows at its own longitude and latitude on the Mars map
    d = da.to_display(g)
    assert abs(d.geometry.x[0] - 137.4) < 1e-6
    crs, k = da.web_crs(g.crs)
    assert k != 1 and "merc" in str(crs)
    with pytest.raises(ToolError):
        rpc.project_set(world="Krypton")
    rpc.project_set(world="Earth")
    assert ws.world == "Earth"


def test_crs_lists(ws):
    rpc.WS = ws
    rpc.crs_remember("EPSG:2277", "NAD83 / Texas Central (ftUS)", favorite=True)
    rpc.crs_remember("EPSG:4326", "WGS 84")
    l = rpc.crs_lists()
    assert l["recent"][0]["code"] == "EPSG:4326" and l["favorites"][0]["code"] == "EPSG:2277"
    l = rpc.crs_remember("EPSG:2277", favorite=False)
    assert not l["favorites"]


def test_agent_connect_keeps_key_out_of_settings(ws, monkeypatch):
    from gispro_engine import providers
    rpc.WS = ws
    seen = {}

    def fake_models(provider, cfg):
        seen["key"] = cfg.get("api_key")
        if cfg.get("api_key") != "sk-test-good":
            raise ToolError("401 invalid key")
        return ["gpt-test-mini", "gpt-test"]
    monkeypatch.setattr(providers, "list_models", fake_models)
    with pytest.raises(ToolError):
        rpc.agent_connect("openai_platform", "sk-test-bad", remember=False)
    assert secrets_store.source("openai_platform") in ("", "env")
    r = rpc.agent_connect("openai_platform", "sk-test-good", remember=False)
    assert r["model"] and seen["key"] == "sk-test-good"
    assert secrets_store.source("openai_platform") == "session"
    text = (project.CONFIG_DIR / "org.json").read_text() if (project.CONFIG_DIR / "org.json").exists() else ""
    text += (project.CONFIG_DIR / "settings.json").read_text() if (project.CONFIG_DIR / "settings.json").exists() else ""
    assert "sk-test-good" not in text
    rpc.agent_forget_key("openai_platform")
    assert secrets_store.source("openai_platform") in ("", "env")


def test_extensions(ws, tmp_path):
    import json
    import zipfile
    from gispro_engine import extensions, registry
    names = lambda: {c["name"] for c in registry.by_category()}
    assert "GRASS" in names()
    extensions.set_enabled("grass", False)
    assert "GRASS" not in names()
    extensions.set_enabled("grass", True)
    src = tmp_path / "ext"
    src.mkdir()
    (src / "extension.json").write_text(json.dumps({"name": "Sample tools", "version": "1.0", "permissions": ["network", "bogus"]}))
    (src / "tools.py").write_text('from gispro_engine.registry import P, tool\n\n@tool("sample_hello", "Hello", "Sample tools", "Says hello.", [P("input", "vector", "Input")])\ndef hello(ctx, input):\n    return {"summary": "hello"}\n')
    z = tmp_path / "sample.zip"
    with zipfile.ZipFile(z, "w") as f:
        for p in src.iterdir():
            f.write(p, f"sample/{p.name}")
    m = extensions.inspect(str(z))
    assert m["id"] == "sample-tools" and m["permissions"] == ["network"]
    with pytest.raises(ToolError):
        extensions.install(str(z))
    extensions.install(str(z), trust=True)
    assert "sample_hello" in registry.TOOLS and "Sample tools" in names()
    assert runner.run_tool(ws, "sample_hello", {"input": L(ws, "Parcels")}, "You")["summary"] == "hello"
    extensions.remove("sample-tools")
    assert "sample_hello" not in registry.TOOLS and not extensions.user_extensions()
    r = extensions.create("My tools")
    assert Path(r["path"]).is_file() and "my_tools_count" in registry.TOOLS
    extensions.remove("my-tools")


def test_world_round_trip_keeps_earth_crs():
    from gispro_engine import rpc
    from gispro_engine.rpc import WS
    old = (WS.world, WS.crs, WS.basemap)
    try:
        WS.world, WS.crs, WS.basemap = "Earth", "EPSG:2277", "imagery"
        rpc._set_world("Moon")
        assert WS.crs.startswith("IAU_2015:301") and WS.basemap.startswith("moon")
        rpc._set_world("Earth")
        assert (WS.crs, WS.basemap) == ("EPSG:2277", "imagery")
    finally:
        WS.world, WS.crs, WS.basemap = old
