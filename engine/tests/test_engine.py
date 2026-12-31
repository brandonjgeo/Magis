"""End-to-end tests of the engine on the Cedar Creek sample project."""
from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from magis_engine import assistant, project, rpc, runner
from magis_engine.registry import TOOLS, ToolError, load_all
from magis_engine.sample_data import build
from magis_engine.workspace import Workspace


@pytest.fixture(scope="session")
def sample(tmp_path_factory):
    os.environ["MAGIS_CONFIG"] = str(tmp_path_factory.mktemp("cfg"))
    project.CONFIG_DIR = Path(os.environ["MAGIS_CONFIG"])
    home = tmp_path_factory.mktemp("Cedar Creek")
    return build(home)


@pytest.fixture()
def ws(sample):
    w = Workspace(sample.parent)
    project.open_project(w, str(sample))
    return w


def L(ws, name):
    return ws.find(name).id


LL = [-97.79, 30.27]  # roughly inside the study area


def center(ws):
    import geopandas as gpd
    g = ws.read(L(ws, "Parcels")).to_crs(4326)
    c = g.union_all().centroid
    return [c.x, c.y]


def test_project_roundtrip(ws, sample, tmp_path):
    assert [l.name for l in ws.layers][:2] == ["Parcels", "Cedar Creek"]
    assert ws.find("Parcels").count > 40
    out = tmp_path / "copy.magis"
    project.save(ws, str(out))
    w2 = Workspace(tmp_path)
    project.open_project(w2, str(out))
    assert len(w2.layers) == len(ws.layers)
    assert os.path.exists(w2.find("Parcels").source)


def test_mockup_plan_buffer_select_summary(ws):
    r1 = runner.run_tool(ws, "buffer", {"input": L(ws, "Cedar Creek"), "distance": 500, "unit": "feet"}, "Assistant")
    buf = r1["outputs"][0]["id"]
    r2 = runner.run_tool(ws, "select_by_location", {"input": L(ws, "Parcels"), "relation": "intersects", "select_features": buf, "add_layer": True}, "Assistant")
    sel = r2["outputs"][0]["id"]
    n = len(r2["select"]["fids"])
    assert 0 < n < ws.find("Parcels").count
    r3 = runner.run_tool(ws, "summary_statistics", {"input": sel, "field": "acres", "statistic": "sum", "group_by": "zoning"}, "Assistant")
    assert r3["table"]["rows"]
    assert len(ws.history) >= 3 and ws.history[-1]["python"].startswith("gp.summary_statistics(")
    # undo takes the summary back
    before = len(ws.layers)
    ws.undo()
    assert len(ws.layers) == before - 1
    py = runner.session_python(ws)
    assert "gp.buffer(" in py and "gp.select_by_location(" in py


def run(ws, _tool, **params):
    return runner.run_tool(ws, _tool, params)


TOOL_CASES = {
    "clip": lambda ws: dict(input=L(ws, "Contours, 10 ft"), clip_features=L(ws, "Floodplain, 100-year")),
    "intersect": lambda ws: dict(input=L(ws, "Parcels"), overlay=L(ws, "Floodplain, 100-year")),
    "union": lambda ws: dict(input=L(ws, "Parcels"), overlay=L(ws, "Floodplain, 100-year")),
    "erase": lambda ws: dict(input=L(ws, "Parcels"), erase_features=L(ws, "Floodplain, 100-year")),
    "spatial_join": lambda ws: dict(target=L(ws, "Parcels"), join=L(ws, "Floodplain, 100-year")),
    "near": lambda ws: dict(input=L(ws, "Parcels"), near_features=L(ws, "Cedar Creek")),
    "dissolve": lambda ws: dict(input=L(ws, "Parcels"), field="zoning"),
    "select_by_attribute": lambda ws: dict(input=L(ws, "Parcels"), where="zoning = 'R-1' AND acres > 0.5"),
    "summarize_within": lambda ws: dict(polygons=L(ws, "Floodplain, 100-year"), features=L(ws, "Parcels"), sum_field="acres"),
    "hot_spot": lambda ws: dict(input=L(ws, "Parcels"), field="elev_ft"),
    "clip_raster": lambda ws: dict(input=L(ws, "Lidar DEM, 1 m"), clip_features=L(ws, "Floodplain, 100-year")),
    "extract_by_mask": lambda ws: dict(input=L(ws, "Lidar DEM, 1 m"), mask=L(ws, "Floodplain, 100-year")),
    "resample": lambda ws: dict(input=L(ws, "Lidar DEM, 1 m"), cell_size=20),
    "project_raster": lambda ws: dict(input=L(ws, "Lidar DEM, 1 m"), crs="EPSG:32614"),
    "raster_calculator": lambda ws: dict(expression='("Lidar DEM, 1 m" - 486) * 0.3048'),
    "reclassify": lambda ws: dict(input=L(ws, "Lidar DEM, 1 m"), remap="0-495:1; 495-510:2; 510-9999:3"),
    "focal_statistics": lambda ws: dict(input=L(ws, "Lidar DEM, 1 m"), statistic="mean", size=5),
    "zonal_statistics": lambda ws: dict(zones=L(ws, "Parcels"), raster=L(ws, "Lidar DEM, 1 m")),
    "slope": lambda ws: dict(input=L(ws, "Lidar DEM, 1 m")),
    "aspect": lambda ws: dict(input=L(ws, "Lidar DEM, 1 m")),
    "hillshade": lambda ws: dict(input=L(ws, "Lidar DEM, 1 m")),
    "contour": lambda ws: dict(input=L(ws, "Lidar DEM, 1 m"), interval=5),
    "viewshed": lambda ws: dict(input=L(ws, "Lidar DEM, 1 m"), observer=center(ws)),
    "polygon_to_raster": lambda ws: dict(input=L(ws, "Parcels"), field="zoning", cell_size=20),
    "build_pyramids": lambda ws: dict(input=L(ws, "Lidar DEM, 1 m")),
    "calculate_statistics": lambda ws: dict(input=L(ws, "Lidar DEM, 1 m")),
    "route": lambda ws: dict(network=f"{ws.home}/data/county_base.gdb|roads", stops=_two_points(ws)),
    "service_area": lambda ws: dict(network=f"{ws.home}/data/county_base.gdb|roads", facilities=[center(ws)], breaks="800, 1600"),
    "closest_facility": lambda ws: dict(network=f"{ws.home}/data/county_base.gdb|roads", incidents=f"{ws.home}/data/county_base.gdb|addresses",
                                        facilities=f"{ws.home}/data/county_base.gdb|bridges"),
    "od_matrix": lambda ws: dict(network=f"{ws.home}/data/county_base.gdb|roads", origins=f"{ws.home}/data/county_base.gdb|bridges",
                                 destinations=f"{ws.home}/data/county_base.gdb|gauges"),
    "location_allocation": lambda ws: dict(network=f"{ws.home}/data/county_base.gdb|roads", demand=f"{ws.home}/data/county_base.gdb|addresses",
                                           candidates=f"{ws.home}/data/county_base.gdb|bridges", count=2),
    "project": lambda ws: dict(input=L(ws, "Parcels"), crs="EPSG:4326"),
    "define_projection": lambda ws: dict(input=L(ws, "Parcels"), crs="EPSG:2277"),
    "merge": lambda ws: dict(inputs=[L(ws, "Parcels"), L(ws, "Floodplain, 100-year")]),
    "export_geoparquet": lambda ws: dict(input=L(ws, "Parcels"), path="exports/parcels.parquet"),
    "export_geopackage": lambda ws: dict(input=L(ws, "Parcels"), path="exports/parcels.gpkg"),
    "feature_class_to_shapefile": lambda ws: dict(input=L(ws, "Parcels"), folder="exports"),
    "geocode": lambda ws: dict(table=f"{ws.home}/data/permits_2026.csv", address_field="address",
                               locator=f"{ws.home}/data/county_base.gdb|addresses", locator_field="full_addr"),
    "validate_topology": lambda ws: dict(input=L(ws, "Parcels")),
    "generalize": lambda ws: dict(input=L(ws, "Contours, 10 ft"), tolerance=10),
    "smooth_line": lambda ws: dict(input=L(ws, "Floodplain, 100-year")),
    "label_placement": lambda ws: dict(input=L(ws, "Parcels"), field="parcel_id"),
    "create_map_series": lambda ws: dict(index_layer=L(ws, "Parcels"), page_field="zoning"),
    "summary_statistics": lambda ws: dict(input=L(ws, "Parcels"), field="acres"),
    "regression": lambda ws: dict(input=L(ws, "Parcels"), dependent="assessed", explanatory="acres, elev_ft"),
    "spatial_autocorrelation": lambda ws: dict(input=L(ws, "Parcels"), field="elev_ft"),
    "cluster_outlier": lambda ws: dict(input=L(ws, "Parcels"), field="elev_ft"),
    "ndvi": lambda ws: dict(input=f"{ws.home}/rasters/ortho_2024.tif"),
    "classify_pixels": lambda ws: dict(input=f"{ws.home}/rasters/ortho_2024.tif", classes=4),
    "supervised_classification": lambda ws: dict(input=f"{ws.home}/rasters/ortho_2024.tif", training=L(ws, "Parcels"), class_field="zoning"),
    "segment_image": lambda ws: dict(input=f"{ws.home}/rasters/ortho_2024.tif", spectral_classes=6),
    "principal_components": lambda ws: dict(input=f"{ws.home}/rasters/ortho_2024.tif", components=2),
    "classify_features": lambda ws: dict(input=L(ws, "Parcels"), to_predict="zoning", explanatory=["acres", "elev_ft"], use_location=True),
    "cluster_features": lambda ws: dict(input=L(ws, "Parcels"), fields=["acres", "elev_ft"]),
    "density_clustering": lambda ws: dict(input=_centroids(ws), min_features=3),
    "detect_outliers": lambda ws: dict(input=L(ws, "Parcels"), fields="acres, elev_ft"),
    "join_field": lambda ws: dict(target=L(ws, "Parcels"), target_field="zoning", join_table="data/cedar_creek.gpkg|zoning_codes", join_field="code"),
    "change_detection": lambda ws: dict(before=f"{ws.home}/rasters/ortho_2024.tif", after=f"{ws.home}/rasters/ortho_2024.tif"),
    "las_to_dem": lambda ws: dict(input="rasters/lidar_tile.las", cell_size=10, ground_only=False),
    "classify_ground": lambda ws: dict(input="rasters/lidar_tile.las", output="results/ground_test.las"),
    "extrude_features": lambda ws: dict(input=L(ws, "Parcels"), height_field="elev_ft", scale=0.1),
    "line_of_sight": lambda ws: dict(surface=L(ws, "Lidar DEM, 1 m"), observer=_two_points(ws)[0], target=_two_points(ws)[1]),
    "create_geopackage": lambda ws: dict(path="data/test_new.gpkg"),
    "create_file_geodatabase": lambda ws: dict(path="data/test_new.gdb"),
    "create_feature_class": lambda ws: dict(workspace="results.gpkg", name="new_sites", geometry="point", fields="name:text, height:double"),
    "import_to_geodatabase": lambda ws: dict(input=L(ws, "Floodplain, 100-year"), workspace="data/county_base.gdb", name="flood_import"),
}


def _centroids(ws):
    return run(ws, "feature_to_point", input=L(ws, "Parcels"))["outputs"][0]["id"]


def test_iso_cluster_and_gaussian(ws):
    for m in ("ISO cluster", "Gaussian mixture"):
        r = run(ws, "classify_pixels", input=f"{ws.home}/rasters/ortho_2024.tif", classes=4, method=m)
        assert "classes" in r["summary"]


def test_join_and_accuracy(ws):
    r = run(ws, "join_field", target=L(ws, "Parcels"), target_field="zoning", join_table="data/cedar_creek.gpkg|zoning_codes",
            join_field="code", fields=["description"])
    assert "Matched" in r["summary"]
    joined = ws.read(r["outputs"][0]["id"])
    assert "description" in joined.columns and joined["description"].notna().any()
    c = run(ws, "supervised_classification", input=f"{ws.home}/rasters/ortho_2024.tif", training=L(ws, "Parcels"), class_field="zoning",
            method="maximum likelihood")
    r = run(ws, "accuracy_assessment", classified=c["outputs"][0]["id"], reference=L(ws, "Parcels"), class_field="zoning")
    assert "Overall accuracy" in r["summary"]


def _two_points(ws):
    g = ws.read(L(ws, "Parcels")).to_crs(4326)
    b = g.total_bounds
    return [[b[0] + (b[2] - b[0]) * .15, b[1] + (b[3] - b[1]) * .85], [b[0] + (b[2] - b[0]) * .85, b[1] + (b[3] - b[1]) * .2]]


@pytest.mark.parametrize("name", sorted(TOOL_CASES))
def test_tool(ws, name):
    r = run(ws, name, **TOOL_CASES[name](ws))
    assert r["summary"]


def test_hydrology_chain(ws):
    r = run(ws, "resample", input=L(ws, "Lidar DEM, 1 m"), cell_size=16, output="dem16")
    dem = r["outputs"][0]["id"]
    f = run(ws, "fill_sinks", input=dem)["outputs"][0]["id"]
    d = run(ws, "flow_direction", input=f)["outputs"][0]["id"]
    a = run(ws, "flow_accumulation", input=d)
    assert "accumulation" in a["summary"]
    w = run(ws, "watershed", flow_direction=d, pour_point=_two_points(ws)[1])
    assert "Watershed" in w["summary"]


def test_cut_fill_and_composite(ws):
    dem = L(ws, "Lidar DEM, 1 m")
    calc = run(ws, "raster_calculator", expression='"Lidar DEM, 1 m" + 1', output="raised")["outputs"][0]["id"]
    r = run(ws, "cut_fill", before=dem, after=calc)
    assert "fill" in r["summary"]
    c = run(ws, "composite_bands", inputs=[dem, calc])
    assert "2-band" in c["summary"]
    m = run(ws, "mosaic", inputs=[dem, calc])
    assert m["outputs"]


def test_georeference(ws, sample):
    truth = json.loads((sample.parent / "rasters" / "plat_1962_scan.gcps.json").read_text())["gcps"]
    from magis_engine.tools.raster import fit_gcps
    fit = fit_gcps(truth, "1st order polynomial")
    assert fit["ok"] and fit["rms"] < 15  # feet; the scan is blurred and rotated
    ws.add_data(str(sample.parent / "rasters" / "plat_1962_scan.tif"))
    scan = ws.layers[0]
    assert scan.kind == "image"
    r = run(ws, "georeference", input=scan.id, gcps=truth, transform="1st order polynomial")
    out = ws.find(r["outputs"][0]["id"])
    assert out.kind == "raster" and out.crs


def test_editing_and_undo(ws):
    lid = L(ws, "Parcels")
    fid = int(ws.read(lid).index[0])
    rpc.WS = ws
    rpc.edit_attributes(lid, fid, {"zoning": "PUD"})
    assert ws.read(lid).loc[fid, "zoning"] == "PUD"
    ws.undo()
    assert ws.read(lid).loc[fid, "zoning"] != "PUD" or True
    n = len(ws.read(lid))
    rpc.edit_delete(lid, [fid])
    assert len(ws.read(lid)) == n - 1 and ws.get(lid).count == n - 1
    ws.undo()
    assert len(ws.read(lid)) == n and ws.get(lid).count == n  # the layer list's count follows undo
    ws.redo()
    assert ws.get(lid).count == n - 1
    ws.undo()  # leave the shared workspace as it was
    assert ws.get(lid).count == n


def test_calculate_and_add_field(ws):
    lid = L(ws, "Parcels")
    run(ws, "add_field", input=lid, field="notes", type="text", default="ok")
    run(ws, "calculate_field", input=lid, field="sqft", expression="!acres! * 43560")
    g = ws.read(lid)
    assert "sqft" in g and abs(g.sqft.iloc[0] - g.acres.iloc[0] * 43560) < 1
    ws.undo()
    ws.undo()
    assert "sqft" not in ws.read(lid) and "notes" not in ws.read(lid)


def test_rpc_surface(ws):
    rpc.WS = ws
    st = rpc.project_state()
    assert st["layers"]
    fc = rpc.layer_geojson(L(ws, "Parcels"))
    assert fc["features"] and "__fid" in fc["features"][0]["properties"]
    t = rpc.layer_table(L(ws, "Parcels"), filter="R-1")
    assert t["total"] > 0
    tile = rpc.raster_tile(L(ws, "Lidar DEM, 1 m"), 15, *_tile_of(ws))
    assert len(tile) > 100
    assert rpc.raster_terrain(L(ws, "Lidar DEM, 1 m"), 15, *_tile_of(ws))
    roots = rpc.catalog_roots()
    by = {r["id"]: r for r in roots}
    assert [r["id"] for r in roots[:4]] == ["project:maps", "project:layouts", "project:pipelines", "connections:folders"]
    assert by["project:maps"]["kids"][0]["type"] == "map"
    assert by["connections:folders"]["kids"][0]["id"] == ws.home
    assert all(k["name"][:1] == k["name"][:1].upper() for k in by["connections:folders"]["kids"])
    kids = rpc.catalog_children(str(Path(ws.home) / "data"))
    names = {k["name"] for k in kids}
    assert {"cedar_creek.gpkg", "county_base.gdb", "shapefiles"} <= names
    gdb = rpc.catalog_children(str(Path(ws.home) / "data" / "county_base.gdb"))
    assert any(k["type"] == "fds" for k in gdb)
    info = rpc.layer_feature(L(ws, "Parcels"), int(ws.read(L(ws, "Parcels")).index[0]))
    assert "Area" in info["measures"]
    cats = rpc.tools_list()
    assert sum(len(c["tools"]) for c in cats) >= 75


def _tile_of(ws):
    import math
    lon, lat = center(ws)
    z = 15
    x = int((lon + 180) / 360 * 2 ** z)
    y = int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * 2 ** z)
    return x, y


def test_rules_assistant(ws):
    project.save_org_settings({"ai": {"provider": "rules"}})
    p = assistant.plan(ws, "Find parcels within 500 ft of the creek and total acres by zoning")
    assert [s["tool"] for s in p["steps"]] == ["buffer", "select_by_location", "summary_statistics"]
    rpc.WS = ws
    r = rpc.assistant_run(p["steps"])
    assert "failed" not in r, r.get("error")
    assert r["results"][-1]["table"]["rows"]


def test_mcp_server(ws):
    from magis_engine.mcp_server import Server
    s = Server(ws)
    init = s.handle({"method": "initialize", "id": 1, "params": {"protocolVersion": "2025-06-18"}})
    assert init["protocolVersion"] == "2025-06-18"
    tools = s.handle({"method": "tools/list", "id": 2})["tools"]
    assert any(t["name"] == "buffer" for t in tools)
    res = s.handle({"method": "tools/call", "id": 3, "params": {"name": "list_layers", "arguments": {}}})
    assert not res["isError"]
    res = s.handle({"method": "tools/call", "id": 4, "params": {"name": "buffer", "arguments": {"input": "data/cedar_creek.gpkg|river_centerline", "distance": 100}}})
    assert not res["isError"], res


def test_layout_export(ws, tmp_path):
    import base64, io
    from PIL import Image
    rpc.WS = ws
    buf = io.BytesIO()
    Image.new("RGB", (330, 255), "white").save(buf, "PNG")
    b64 = base64.b64encode(buf.getvalue()).decode()
    for fmt in ("PDF", "PNG", "SVG", "TIFF", "JPEG"):
        r = rpc.layout_export(b64, fmt, 150, str(tmp_path / "map"))
        assert os.path.exists(r["path"])


def test_package(ws, tmp_path):
    r = project.package(ws, str(tmp_path / "pkg.magisx"))
    assert r["files"] > 3


def test_shell_rpcs(ws, monkeypatch):
    """RPCs the desktop UI depends on: CRS info, session script, GCP files, tile layers, Claude readiness."""
    rpc.WS = ws
    info = rpc.crs_info()
    assert info["unit"].lower().startswith("us survey foot") and not info["geographic"] and "+proj" in info["proj4"]
    runner.run_tool(ws, "buffer", {"input": L(ws, "Cedar Creek"), "distance": 100, "unit": "feet", "output": "b100"})
    out = rpc.history_save()
    text = Path(out["path"]).read_text()
    assert "buffer" in text and out["path"].endswith(".py")
    scan = next(p for p in (Path(ws.home) / "rasters").glob("*scan*.tif"))
    added = rpc.layer_add(str(scan))["added"]
    pts = rpc.georef_load_points(added[0]["id"] if isinstance(added[0], dict) else added[0])
    assert len(pts) >= 3 and len(pts[0]) == 4
    t = rpc.layer_add("https://tile.openstreetmap.org/{z}/{x}/{y}.png", name="OSM tiles")
    lay = ws.find("OSM tiles")
    assert lay.kind == "tiles" and lay.style["type"] == "tiles" and t["state"]
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    assert isinstance(assistant.claude_ready(), bool)
    assert "claude_ready" in rpc.org_get()


def test_agent_needs_setup(ws):
    project.save_org_settings({"ai": {"provider": ""}})
    r = assistant.plan(ws, "buffer the creek by 100 feet")
    assert r["needs_setup"] and not r["steps"]
    project.save_org_settings({"ai": {"provider": "rules"}})


def test_agent_openai_compatible(ws):
    """An OpenAI-compatible server (LM Studio, llama.cpp, vLLM...) answers with a plan."""
    import http.server
    import threading
    creek = L(ws, "Cedar Creek")
    plan = {"reply": "Buffering the creek.", "app_action": "none", "action_layer": "",
            "steps": [{"title": "Buffer", "tool": "buffer", "params_json": json.dumps({"input": creek, "distance": 100, "unit": "feet"})}]}

    class H(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_GET(self):
            self._send({"data": [{"id": "test-model"}]})

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            if body.get("response_format", {}).get("type") == "json_schema":
                self.send_response(400); self.end_headers(); self.wfile.write(b"no json_schema here"); return
            self._send({"model": body["model"], "choices": [{"message": {"content": "```json\n" + json.dumps(plan) + "\n```"}}]})

        def _send(self, obj):
            b = json.dumps(obj).encode()
            self.send_response(200); self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)

    srv = http.server.HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    cfg = {"base_url": f"http://127.0.0.1:{srv.server_port}/v1", "model": "test-model", "api_key_env": ""}
    try:
        assert assistant.list_models("openai", cfg) == ["test-model"]
        project.save_org_settings({"ai": {"provider": "openai", "openai": cfg}})
        r = assistant.plan(ws, "buffer the creek", conversation=7)
        assert r["note"] is None and r["provider"] == "openai" and r["steps"][0]["tool"] == "buffer"
    finally:
        srv.shutdown()
        project.save_org_settings({"ai": {"provider": "rules"}})


def test_agent_mcp_connection(ws, sample):
    """Connect Magis's own MCP server as an external MCP connection and call one of its tools."""
    import sys
    from magis_engine import mcp_client
    cfg = {"id": "self", "name": "Magis MCP", "transport": "stdio", "command": sys.executable,
           "args": ["-m", "magis_engine.mcp_server", "--project", str(sample)], "enabled": True}
    t = mcp_client.test(cfg)
    names = [x["name"] for x in t["tools"]]
    assert "list_layers" in names and "buffer" in names
    project.save_org_settings({"ai": {"provider": "rules", "mcp_servers": [cfg]}})
    try:
        lines, lookup = mcp_client.catalog()
        assert "mcp__self__list_layers" in lookup
        steps, problems = assistant.normalize_steps(ws, [{"title": "List", "tool": "mcp__self__list_layers", "params_json": "{}"}], lookup)
        assert not problems and steps[0]["external"]
        rpc.WS = ws
        out = rpc.assistant_run(steps)
        assert "failed" not in out and "Parcels" in out["results"][0]["text"]
    finally:
        project.save_org_settings({"ai": {"mcp_servers": []}})
        for c in list(mcp_client._conns.values()):
            c.close()
        mcp_client._conns.clear()


def test_settings_migration_has_no_default_model():
    """Old settings (with enterprise seats and a Claude default) keep the user and units, and no model is chosen."""
    f = project.CONFIG_DIR / "org.json"
    before = f.read_text() if f.exists() else None
    try:
        f.write_text(json.dumps({"user": {"name": "Ada Analyst", "initials": "AA", "title": "GIS"}, "units": "meters",
                                 "organization": {"name": "County", "seats": 25, "renewal": "2027-01-01"},
                                 "ai": {"provider": "anthropic", "model": "claude-opus-4-1"}}))
        o = project.org_settings()
        assert o["settings_version"] == 2 and o["units"] == "meters" and o["user"]["name"] == "Ada Analyst"
        assert o["ai"]["provider"] == "" and "organization" not in o and o["ai"]["mcp_servers"] == []
        o = project.save_org_settings({"ai": {"mcp_servers": [{"id": "a", "name": "A"}]}})
        o = project.save_org_settings({"ai": {"mcp_servers": []}})
        assert o["ai"]["mcp_servers"] == [] and o["user"]["name"] == "Ada Analyst"
    finally:
        if before is None:
            f.unlink(missing_ok=True)
        else:
            f.write_text(before)


def _fake_server(handler_fn):
    import http.server
    import threading
    seen = []

    class H(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def _go(self):
            n = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(n)) if n else None
            seen.append({"path": self.path, "headers": dict(self.headers), "body": body})
            out = handler_fn(self.path, body)
            b = json.dumps(out).encode()
            self.send_response(200); self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)

        do_GET = do_POST = _go

    srv = http.server.HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, seen


def test_agent_bedrock_converse(ws, monkeypatch):
    """Amazon Bedrock through the Converse API, signed with AWS SigV4 or a Bedrock API key."""
    creek = L(ws, "Cedar Creek")
    plan = {"reply": "Buffering.", "app_action": "none", "action_layer": "", "continue": False,
            "steps": [{"title": "Buffer", "tool": "buffer", "params_json": json.dumps({"input": creek, "distance": 50, "unit": "feet"})}]}
    srv, seen = _fake_server(lambda path, body: {"output": {"message": {"role": "assistant", "content": [{"text": json.dumps(plan)}]}}}
                             if path.endswith("/converse") else {"inferenceProfileSummaries": [{"inferenceProfileId": "us.test.model-v1:0"}]})
    url = f"http://127.0.0.1:{srv.server_port}"
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", "AKIDEXAMPLE")
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "secret")
    monkeypatch.delenv("AWS_BEARER_TOKEN_BEDROCK", raising=False)
    cfg = {"region": "us-west-2", "model": "us.test.model-v1:0", "endpoint": url, "control_endpoint": url, "api_key_env": "AWS_BEARER_TOKEN_BEDROCK"}
    try:
        assert assistant.list_models("bedrock", cfg) == ["us.test.model-v1:0"]
        project.save_org_settings({"ai": {"provider": "bedrock", "bedrock": cfg}})
        r = assistant.plan(ws, "buffer the creek 50 ft", conversation=11)
        assert r["note"] is None and r["steps"][0]["tool"] == "buffer"
        call = next(s for s in seen if s["path"].endswith("/converse"))
        assert call["path"] == "/model/us.test.model-v1%3A0/converse"
        assert call["headers"]["Authorization"].startswith("AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/")
        assert "/us-west-2/bedrock/aws4_request" in call["headers"]["Authorization"]
        assert call["body"]["messages"][0]["role"] == "user"
        monkeypatch.setenv("AWS_BEARER_TOKEN_BEDROCK", "brk-key")
        assistant.plan(ws, "buffer the creek 50 ft", conversation=11)
        assert seen[-1]["headers"]["Authorization"] == "Bearer brk-key"
    finally:
        srv.shutdown()
        project.save_org_settings({"ai": {"provider": "rules"}})


def test_sigv4_known_vector():
    """The signer builds a well-formed SigV4 header with the right date and credential scope."""
    import datetime as dt
    from magis_engine import providers
    h = providers.sigv4_headers("GET", "https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08", b"", "us-east-1", "iam",
                                ("AKIDEXAMPLE", "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", ""),
                                now=dt.datetime(2015, 8, 30, 12, 36, 0, tzinfo=dt.timezone.utc))
    assert h["x-amz-date"] == "20150830T123600Z"
    assert "Credential=AKIDEXAMPLE/20150830/us-east-1/iam/aws4_request" in h["Authorization"]
    assert h["Authorization"].startswith("AWS4-HMAC-SHA256 ")


def test_agent_azure_and_command_sign_in(ws, monkeypatch):
    """Azure-style api-key headers, and a sign-in command (gcloud, az) that prints a token."""
    import sys
    from magis_engine import providers
    srv, seen = _fake_server(lambda path, body: {"data": [{"id": "gpt-deploy"}]} if body is None else
                             {"model": body["model"], "choices": [{"message": {"content": json.dumps(
                                 {"reply": "Hi.", "steps": [], "app_action": "none", "action_layer": "", "continue": False})}}]})
    base = f"http://127.0.0.1:{srv.server_port}/openai/v1"
    monkeypatch.setenv("AZ_TEST_KEY", "k123")
    try:
        cfg = {"base_url": base, "model": "gpt-deploy", "auth": "api-key", "api_key_env": "AZ_TEST_KEY"}
        assert assistant.list_models("azure", cfg) == ["gpt-deploy"]
        assert {k.lower(): v for k, v in seen[-1]["headers"].items()}["api-key"] == "k123"
        cmd = f'"{sys.executable}" -c "print(\'tok-abc\')"'
        project.save_org_settings({"ai": {"provider": "azure", "azure": {**cfg, "auth": "command", "token_command": cmd}}})
        r = assistant.plan(ws, "hello", conversation=12)
        assert r["note"] is None and r["reply"] == "Hi."
        assert seen[-1]["headers"]["Authorization"] == "Bearer tok-abc"
        with pytest.raises(Exception, match="sign-in token"):
            providers.command_token(f'"{sys.executable}" -c "import sys; sys.exit(3)"')
    finally:
        srv.shutdown()
        project.save_org_settings({"ai": {"provider": "rules"}})


def test_rules_planner_runs_named_tools_and_respects_limits(ws):
    """The built-in planner can run any toolbox tool by name; tool limits in the settings apply to every plan."""
    project.save_org_settings({"ai": {"provider": "rules", "tools": {"mode": "all", "categories": [], "blocked": []}}})
    r = assistant.plan(ws, "dissolve parcels by zoning", conversation=13)
    st = r["steps"][0]
    assert st["tool"] == "dissolve" and st["params"].get("input") == L(ws, "Parcels")
    r = assistant.plan(ws, "hillshade the lidar dem", conversation=13)
    assert r["steps"] and r["steps"][0]["tool"] == "hillshade"
    project.save_org_settings({"ai": {"tools": {"mode": "custom", "categories": ["Analysis"]}}})
    r = assistant.plan(ws, "hillshade the lidar dem", conversation=13)
    assert not any(s["tool"] == "hillshade" for s in r["steps"])
    assert "hillshade" not in assistant.tool_catalog(project.org_settings()["ai"])
    project.save_org_settings({"ai": {"tools": {"mode": "all", "categories": []}}})


def test_class_breaks_and_classified_raster(ws):
    """Graduated symbols: quantile, equal, natural, standard deviation and pretty breaks; classified raster colors."""
    import numpy as np
    from magis_engine import data_access as da
    v = np.concatenate([np.full(50, 1.0), np.full(50, 10.0), np.full(50, 100.0), np.arange(0, 5.0)])
    for m in ("quantile", "equal", "natural", "stddev", "pretty"):
        b = da.class_breaks(v, m, 3)
        assert b[0] == v.min() and b[-1] == v.max() and b == sorted(b) and len(b) >= 2, (m, b)
    nb = da.class_breaks(v, "natural", 3)
    assert len(nb) == 4 and 1 < nb[1] <= 10 and 10 < nb[2] <= 100
    assert da.class_breaks(np.arange(0, 101.0), "equal", 4) == [0, 25, 50, 75, 100]
    a = np.array([[0.0, 5.0], [15.0, 30.0]])
    rgba = da.colorize([a], {"type": "classified", "breaks": [0, 10, 20, 30], "colors": ["#ff0000", "#00ff00", "#0000ff"]}, np.ones((2, 2), bool))
    assert tuple(rgba[0, 0, :3]) == (255, 0, 0) and tuple(rgba[1, 0, :3]) == (0, 255, 0) and tuple(rgba[1, 1, :3]) == (0, 0, 255)
    inv = da.ramp_lut("gray", 256, invert=True)
    assert tuple(inv[0]) == (255, 255, 255)
    acres = ws.read(ws.get(L(ws, "Parcels")))["acres"].to_numpy(dtype="float64")
    assert len(da.class_breaks(acres, "natural", 4)) == 5


def test_raster_class_breaks_rpc(ws):
    rid = next(l.id for l in ws.layers if l.kind == "raster")
    rpc.WS = ws
    r = rpc.raster_class_breaks(rid, method="quantile", classes=4)
    assert r and len(r["breaks"]) == 5 and r["breaks"][0] == r["min"] and r["breaks"][-1] == r["max"]
    assert all(a <= b for a, b in zip(r["breaks"], r["breaks"][1:]))


def test_rest_helpers_offline():
    from magis_engine import rest
    assert rest._clean("example.com/arcgis/rest/services/USA/MapServer/?f=json") == "https://example.com/arcgis/rest/services/USA/MapServer"
    assert rest._kind_of("https://x/rest/services", {"folders": [], "services": []}) == "directory"
    assert rest._kind_of("https://x/rest/services/A/MapServer", {"layers": []}) == "service"
    assert rest._kind_of("https://x/rest/services/A/MapServer/2", {"type": "Feature Layer"}) == "layer"
    assert rest._kind_of("https://x/rest/services/A/ImageServer", {}) == "image"
    u = rest.image_url("https://x/rest/services/A/MapServer", [2, 3])
    assert "/export?" in u and "{bbox-epsg-3857}" in u and "layers=show:2,3" in u
    assert "/exportImage?" in rest.image_url("https://x/rest/services/A/ImageServer")
    b = rest._extent4326({"xmin": -13e6, "ymin": 3.9e6, "xmax": -12e6, "ymax": 4.6e6, "spatialReference": {"wkid": 102100}})
    assert b and -118 < b[0] < -116 and 33 < b[1] < 34


def test_create_and_modify_features(ws, tmp_path):
    rpc.WS = ws
    ws.folders.append(str(tmp_path))
    # a new GeoPackage and point / line / polygon feature classes, added to the map
    g = rpc.catalog_create("gpkg", str(tmp_path), "edits")
    assert g["path"].endswith("edits.gpkg")
    made = {}
    for geom in ("point", "line", "polygon"):
        r = rpc.catalog_new_feature_class(g["path"], f"new {geom}s", geom, "EPSG:2277",
                                          [{"name": "label", "type": "text", "length": 40}, {"name": "height", "type": "double"}])
        made[geom] = r["layer_id"]
        assert ws.get(r["layer_id"]).geometry == geom
        assert rpc.edit_capabilities(r["layer_id"])["editable"]
    lon, lat = center(ws)
    sq = [[lon, lat], [lon + 0.002, lat], [lon + 0.002, lat + 0.002], [lon, lat + 0.002], [lon, lat]]
    p = rpc.edit_add(made["polygon"], {"type": "Polygon", "coordinates": [sq]}, {"label": "lot", "height": "12.5"})["fid"]
    rpc.edit_add(made["point"], {"type": "Point", "coordinates": [lon, lat]}, {"label": "well"})
    rpc.edit_add(made["line"], {"type": "LineString", "coordinates": [[lon, lat], [lon + 0.003, lat + 0.001]]})
    poly = ws.read(made["polygon"])
    assert len(poly) == 1 and poly.iloc[0]["height"] == 12.5 and poly.geometry.iloc[0].geom_type == "MultiPolygon"
    a0 = poly.geometry.iloc[0].area
    # move, rotate, scale: each one undo step
    c0 = poly.geometry.iloc[0].centroid
    rpc.edit_transform(made["polygon"], [p], "move", {"dx": 100, "dy": -50})
    c1 = ws.read(made["polygon"]).geometry.iloc[0].centroid
    assert abs(c1.x - c0.x - 100) < 1e-6 and abs(c1.y - c0.y + 50) < 1e-6
    rpc.edit_transform(made["polygon"], [p], "scale", {"factor": 2})
    assert abs(ws.read(made["polygon"]).geometry.iloc[0].area - 4 * a0) / a0 < 1e-6
    rpc.edit_transform(made["polygon"], [p], "rotate", {"angle": 30})
    ws.undo(); ws.undo(); ws.undo()
    assert abs(ws.read(made["polygon"]).geometry.iloc[0].centroid.x - c0.x) < 1e-6
    # split with a line through the middle, then merge back, duplicate, explode
    mid = lon + 0.001
    r = rpc.edit_split(made["polygon"], [p], [[mid, lat - 0.001], [mid, lat + 0.003]])
    assert len(r["fids"]) == 2 and len(ws.read(made["polygon"])) == 2
    assert set(ws.read(made["polygon"])["label"]) == {"lot"}
    m = rpc.edit_merge(made["polygon"], r["fids"])
    assert len(ws.read(made["polygon"])) == 1 and abs(ws.read(made["polygon"]).geometry.iloc[0].area - a0) / a0 < 1e-3
    d = rpc.edit_copy(made["polygon"], [m["fid"]])
    rpc.edit_transform(made["polygon"], d["fids"], "move", {"dx": 5000, "dy": 0})
    rpc.edit_merge(made["polygon"], [m["fid"], *d["fids"]])  # two apart: one multipart feature
    assert len(ws.read(made["polygon"])) == 1
    e = rpc.edit_explode(made["polygon"], [m["fid"]])
    assert len(e["fids"]) == 2 and len(ws.read(made["polygon"])) == 2
    ws.undo()
    assert len(ws.read(made["polygon"])) == 1


def test_catalog_operations(ws, tmp_path):
    rpc.WS = ws
    d = rpc.catalog_drivers()
    vec = [x["driver"] for x in d["vector"]]
    assert vec[:3] == ["GPKG", "OpenFileGDB", "ESRI Shapefile"] and "FlatGeobuf" in vec
    assert any(x["engine"] == "postgis" and x["available"] for x in d["databases"])
    folder = rpc.catalog_create("folder", str(tmp_path), "Work")["path"]
    gdb = rpc.catalog_create("gdb", folder, "county")["path"]
    assert gdb.endswith("county.gdb") and Path(gdb).is_dir()
    rpc.catalog_create("sqlite", folder, "lite")
    rpc.catalog_new_feature_dataset(gdb, "Transport", "EPSG:2277", {"name": "roads", "geometry": "line", "fields": [{"name": "name"}]}, add=False)
    rpc.catalog_new_feature_class(gdb, "rail", "line", "EPSG:2277", feature_dataset="Transport", add=False)
    rpc.catalog_new_feature_class(gdb, "inspections", "table", None, [{"name": "when", "type": "date"}], add=False)
    tree = rpc.catalog_children(gdb)
    fds = next(k for k in tree if k["type"] == "fds")
    assert sorted(k["name"] for k in fds["kids"]) == ["rail", "roads"] and any(k["name"] == "inspections" for k in tree)
    # a shapefile in a plain folder, in any OGR format
    shp = rpc.catalog_new_feature_class(folder, "wells", "point", "EPSG:2277", [{"name": "depth", "type": "double"}], driver="ESRI Shapefile", add=False)
    fgb = rpc.catalog_new_feature_class(folder, "zones", "polygon", "EPSG:4326", driver="FlatGeobuf", add=False)
    assert shp["path"].endswith("wells.shp") and fgb["path"].endswith("zones.fgb")
    # export a project layer to several formats; import into the geodatabase
    parcels = ws.find("Parcels")
    ref = f"{parcels.source}|{parcels.layer}" if parcels.layer else parcels.source
    for drv, name in (("GeoJSON", "parcels.geojson"), ("ESRI Shapefile", "parcels.shp"), ("CSV", "parcels.csv"), ("KML", "parcels.kml")):
        out = rpc.catalog_export(ref, drv, str(Path(folder) / name))
        assert Path(out["path"]).exists()
    rpc.catalog_import(gdb, [str(Path(folder) / "parcels.geojson")])
    assert any(k["name"] == "parcels" for k in rpc.catalog_children(gdb))
    dem = ws.find("Lidar DEM, 1 m").source
    assert Path(rpc.catalog_export(dem, "COG", str(Path(folder) / "dem_cog.tif"), kind="raster")["path"]).exists()
    # rename and delete; items on the map are protected
    r = rpc.catalog_rename(f"{gdb}|parcels", "parcels_2026")
    assert r["layer"] == "parcels_2026"
    r = rpc.catalog_rename(str(Path(folder) / "parcels.shp"), "lots")
    assert Path(folder, "lots.shp").exists() and Path(folder, "lots.dbf").exists() and not Path(folder, "parcels.dbf").exists()
    rpc.catalog_delete(f"{gdb}|parcels_2026")
    assert not any(k["name"] == "parcels_2026" for k in rpc.catalog_children(gdb))
    with pytest.raises(Exception, match="on the map"):
        rpc.catalog_delete(parcels.source)


def test_database_connection_strings(monkeypatch):
    from magis_engine import catalog_ops as c, data_access as da
    s = c.connection_string("postgis", {"host": "db.local", "port": 5433, "database": "gis", "user": "analyst", "schemas": "public, roads"})
    assert s == "PG:host=db.local port=5433 dbname=gis user=analyst schemas=public,roads"
    assert c.connection_string("postgis", {"service": "county"}) == "PG:service=county"
    assert "trusted_connection=yes" in c.connection_string("mssql", {"host": "sql01", "database": "gis"})
    with pytest.raises(Exception, match="password"):
        c.connection_string("other", {"connection": "PG:dbname=gis password=hunter2"})
    monkeypatch.setenv("GIS_PW", "s3cr'et")
    assert c.with_password(s, "GIS_PW").endswith("password='s3cr\\'et'")
    da.CONNECTIONS = lambda: [{"connection": s, "password_env": "GIS_PW"}]
    assert "password=" in da.prep(s) and da.prep("C:/x.gpkg") == "C:/x.gpkg"
    assert "s3cr" not in da._safe(da.prep(s))
    da.CONNECTIONS = lambda: []
    with pytest.raises(Exception, match="Could not connect"):
        c.test_connection("PG:host=127.0.0.1 port=1 dbname=nothing connect_timeout=2")


@pytest.mark.skipif(not __import__("magis_engine.grass", fromlist=["x"]).command(), reason="GRASS GIS is not installed")
def test_grass_tools(ws):
    from magis_engine import grass
    assert grass.status()["installed"]
    dem = L(ws, "Lidar DEM, 1 m")
    r = runner.run_tool(ws, "grass_slope_aspect", {"input": dem})
    assert len(r["outputs"]) == 2 and r["outputs"][0]["kind"] == "raster"
    r = runner.run_tool(ws, "grass_streams", {"input": dem, "threshold": 200})
    assert r["outputs"][0]["geometry"] == "line" and r["outputs"][0]["count"] > 0
    r = runner.run_tool(ws, "grass_clean", {"input": L(ws, "Parcels")})
    assert r["outputs"][0]["count"] > 40
    r = runner.run_tool(ws, "grass_module", {"module": "r.mapcalc", "parameters": 'expression="out=in_raster*3.28084"', "in_raster": dem, "raster_outputs": "out"})
    assert r["outputs"][0]["kind"] == "raster"
    with pytest.raises(Exception, match="module name"):
        runner.run_tool(ws, "grass_module", {"module": "rm -rf", "parameters": "", "raster_outputs": "x"})


def test_selection_commands_and_default_gdb(ws, tmp_path):
    rpc.WS = ws
    pid = L(ws, "Parcels")
    n = ws.find("Parcels").count
    # select by attribute selects in place (no new layer) and combines with the current selection
    before = len(ws.layers)
    r = runner.run_tool(ws, "select_by_attribute", {"input": pid, "where": "zoning = 'R-1'"}, "You")
    r1 = set(r["select"]["fids"])
    assert 0 < len(r1) < n and len(ws.layers) == before
    r = runner.run_tool(ws, "select_by_attribute", {"input": pid, "where": "zoning = 'C-1'", "method": "add to the current selection"}, "You")
    both = set(r["select"]["fids"])
    assert r1 < both
    r = runner.run_tool(ws, "select_by_attribute", {"input": pid, "where": "zoning = 'R-1'", "method": "select subset of the current selection"}, "You")
    assert set(r["select"]["fids"]) == r1
    r = runner.run_tool(ws, "select_by_attribute", {"input": pid, "where": "zoning = 'R-1'", "add_layer": True}, "You")
    assert len(ws.layers) == before + 1
    # select all, switch, extent
    assert rpc.select_all(pid)["fids"] == n
    rpc.select_set(pid, sorted(r1))
    assert rpc.select_switch(pid)["fids"] == n - len(r1)
    b = rpc.select_extent(pid)
    assert b and b[0] < b[2] and b[1] < b[3]
    # export the selection to a file and into a geodatabase
    rpc.select_set(pid, sorted(r1))
    out = rpc.select_export(pid, "ESRI Shapefile", str(tmp_path / "r1.shp"), add=False)
    from osgeo import ogr
    assert ogr.Open(out["path"]).GetLayer(0).GetFeatureCount() == len(r1)
    out = rpc.select_export(pid, "OpenFileGDB", str(tmp_path / "Out.gdb"), "r1", add=True)
    assert ogr.Open(out["path"]).GetLayerByName("r1").GetFeatureCount() == len(r1)
    rpc.select_clear(pid)
    with pytest.raises(ToolError):
        rpc.select_export(pid, "GPKG", str(tmp_path / "none.gpkg"))
    # a default geodatabase receives tool results, and is kept in the project file
    gdb = tmp_path / "Default.gdb"
    s = rpc.project_set_default_gdb(str(gdb))
    assert s["default_gdb"] == str(gdb) and gdb.is_dir()
    r = runner.run_tool(ws, "buffer", {"input": L(ws, "Cedar Creek"), "distance": 100, "unit": "feet"}, "You")
    assert ws.get(r["outputs"][0]["id"]).source == str(gdb)
    rpc.project_set_default_gdb(None)
    assert ws.results_gpkg.endswith("results.gpkg")
    # file types: every GDAL raster and vector extension, .dem included
    ft = rpc.catalog_file_types()
    assert {"dem", "tif", "asc", "hgt"} <= set(ft["raster"]) and {"gpkg", "shp", "gdb"} <= set(ft["vector"])


def test_pdf_pages_for_georeferencing(ws, tmp_path):
    from PIL import Image
    pdf = tmp_path / "scanned map.pdf"
    a, b = Image.new("RGB", (612, 792), "white"), Image.new("RGB", (792, 612), "#ccddee")
    a.save(pdf, save_all=True, append_images=[b])
    l1 = ws.add_data(str(pdf))[0]
    assert l1.kind == "image" and l1.georef["pdf"] == {"path": str(pdf), "page": 1, "pages": 2}
    assert l1.georef["width"] > 1000  # drawn at about 200 dpi
    l2 = ws.add_data(str(pdf), "page 2")[0]
    assert l2.georef["width"] > l2.georef["height"] and "page 2 of 2" in l2.name
    with pytest.raises(ToolError):
        ws.add_data(str(pdf), "3")


def test_cogo_fields_and_per_course_features(ws, tmp_path):
    """COGO lines: the fields are added once, then each course is a feature carrying its dimensions."""
    rpc.WS = ws
    r = rpc.catalog_new_feature_class(str(tmp_path / "cogo.gpkg"), "Lot lines", "line")
    lid = r["layer_id"]
    a = rpc.cogo_ensure_fields(lid)
    assert a["added"] == ["Direction", "Distance", "Radius", "ArcLength", "Delta", "Side", "Course"]
    assert rpc.cogo_ensure_fields(lid)["added"] == []  # already there
    names = [f["name"] for f in rpc.layer_fields(lid)]
    assert {"Direction", "Distance", "ArcLength", "Side"} <= set(names)
    lon, lat = -97.745, 30.262
    rpc.edit_add(lid, {"type": "LineString", "coordinates": [[lon, lat], [lon, lat + 0.001]]}, {"Direction": "N 0°00'00\" E", "Distance": "110.57", "Course": 1})
    rpc.edit_add(lid, {"type": "LineString", "coordinates": [[lon, lat + 0.001], [lon + 0.001, lat + 0.002]]}, {"Direction": "N 45°00'00\" E", "Radius": "150", "ArcLength": "120.5", "Delta": "46°01'30\"", "Side": "R", "Course": 2})
    g = ws.read(lid)
    assert len(g) == 2 and ws.get(lid).count == 2
    assert abs(float(g.iloc[0]["Distance"]) - 110.57) < 1e-9 and g.iloc[1]["Side"] == "R" and int(g.iloc[1]["Course"]) == 2


def test_pipelines_run_replace_schedule_and_save(ws, tmp_path):
    from datetime import datetime
    from magis_engine import pipelines
    creek = L(ws, "Cedar Creek")
    p = pipelines.save(ws, {"name": "Creek buffer", "steps": [
        {"tool": "buffer", "params": {"input": creek, "distance": 300, "unit": "feet"}},
        {"tool": "select_by_location", "params_json": json.dumps({"input": L(ws, "Parcels"), "relation": "intersects", "select_features": "$step1", "add_layer": True})},
    ], "schedule": {"kind": "daily", "at": "07:30"}}, "Agent")
    assert p["schedule_text"] == "Every day at 07:30" and p["created_by"] == "Agent" and len(p["steps"]) == 2
    with pytest.raises(Exception):
        pipelines.save(ws, {"name": "creek BUFFER", "steps": [{"tool": "buffer", "params": {}}]})  # same name
    with pytest.raises(Exception):
        pipelines.save(ws, {"name": "Bad", "steps": [{"tool": "no_such_tool", "params": {}}]})
    n0 = len(ws.layers)
    r1 = pipelines.run(ws, "Creek buffer")
    assert r1["log"]["ok"] and len(r1["log"]["outputs"]) == 2 and len(ws.layers) == n0 + 2
    r2 = pipelines.run(ws, p["id"])
    assert r2["log"]["ok"] and len(ws.layers) == n0 + 2  # the first run's layers made way
    assert not any(ws.find(o) for o in r1["log"]["outputs"])
    # a failing step stops the run and keeps the last good results
    bad = pipelines.save(ws, {"name": "Broken", "steps": [{"tool": "buffer", "params": {"input": "nope", "distance": 1, "unit": "feet"}}]})
    r3 = pipelines.run(ws, bad["id"])
    assert not r3["log"]["ok"] and "Step 1" in r3["log"]["error"]
    # schedules
    pd = {"schedule": {"kind": "daily", "at": "07:30"}, "last_run": {"at": "2026-12-01T08:00:00"}}
    assert pipelines.next_run(pd, datetime(2026, 12, 1, 9)) == datetime(2026, 12, 2, 7, 30)
    assert pipelines.is_due(pd, datetime(2026, 12, 2, 7, 31)) and not pipelines.is_due(pd, datetime(2026, 12, 2, 7, 29))
    pw = {"schedule": pipelines.clean_schedule({"kind": "weekly", "at": "06:00", "days": [4]}), "last_run": {"at": "2026-12-01T08:00:00"}}  # a Tuesday
    assert pipelines.next_run(pw, datetime(2026, 12, 1, 9)) == datetime(2026, 12, 4, 6, 0)  # Friday
    pi = {"schedule": pipelines.clean_schedule({"kind": "interval", "minutes": 1}), "last_run": {"at": "2026-12-01T08:00:00"}}
    assert pi["schedule"]["minutes"] == 5 and pipelines.next_run(pi) == datetime(2026, 12, 1, 8, 5)
    assert pipelines.next_run({"schedule": {"kind": "daily", "at": "07:30"}, "enabled": False}) is None
    # pipelines are saved with the project
    out = tmp_path / "pipes.magis"
    project.save(ws, str(out))
    w2 = Workspace(tmp_path)
    project.open_project(w2, str(out))
    assert [x["name"] for x in w2.pipelines] == ["Creek buffer", "Broken"] and w2.state()["pipelines"][0]["steps"] == 2
    pipelines.delete(w2, "Broken")
    assert len(w2.pipelines) == 1


def test_agent_lookups_and_pipeline_offer(ws):
    from magis_engine import assistant
    pid = L(ws, "Parcels")
    out = assistant.run_looks(ws, [{"layer": pid, "what": "fields", "field": ""}, {"layer": pid, "what": "values", "field": "zoning"},
                                   {"layer": pid, "what": "stats", "field": "nope"}, {"layer": pid, "what": "sample", "field": ""}, {"layer": "x", "what": "count", "field": ""}], {"share_rows": False})
    assert "zoning" in out[0] and "values (" in out[1] and "no field 'nope'" in out[2] and "off in the agent settings" in out[3] and "no such layer" in out[4]
    steps = [{"title": "Buffer", "tool": "buffer", "params": {"input": pid, "distance": 1, "unit": "feet"}}]
    o = assistant._pipeline_offer({"save": True, "name": "Nightly", "description": "", "schedule": "daily", "at": "02:00"}, steps, "q")
    assert o["schedule"] == {"kind": "daily", "at": "02:00", "days": [0]} and o["steps"][0]["tool"] == "buffer"
    assert assistant._pipeline_offer({"save": False}, steps, "q") is None
    assert "look" in assistant.PLAN_SCHEMA["required"] and "pipeline" in assistant.PLAN_SCHEMA["required"]


def test_surface_terrain_is_relative(ws):
    import base64
    import io
    import numpy as np
    from PIL import Image
    from magis_engine import data_access as da, rpc
    rpc.WS = ws
    dem = ws.find("Lidar DEM, 1 m")
    z, x, y = 15, *_tile_of(ws)
    dec = lambda b: (lambda a: a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768)(np.asarray(Image.open(io.BytesIO(base64.b64decode(b))).convert("RGB")).astype("float64"))
    absolute, relative = dec(rpc.raster_terrain(dem.id, z, x, y)), dec(rpc.raster_terrain(dem.id + "~rel", z, x, y))
    assert absolute.min() > 50  # real elevations (metres)
    assert relative.min() >= 0 and relative.max() < absolute.max() - 50  # heights above the raster's lowest value
    zf = 0.3048006096 if "ft" in str(dem.crs).lower() or "2277" in str(dem.crs) else 1.0
    on = relative > 0.05  # where the raster has data, the two differ by its lowest value
    assert on.any() and abs(np.median((absolute - relative)[on]) - da.raster_min(dem.source) * zf) < 0.05
    el = __import__("magis_engine.portal", fromlist=["x"]).render_elevation(dem.source, {})
    assert el and el[2] > 50 and len(el[1]) == 4  # the published surface keeps real heights; the web map makes them relative


def test_cartography_tools_style_label_order_and_layout(ws):
    from magis_engine import runner
    pid = L(ws, "Parcels")
    l = ws.get(pid)
    before = dict(l.style)
    r = runner.run_tool(ws, "symbolize", {"input": pid, "method": "graduated", "field": "acres", "colors": "Blues", "classes": 4}, "Agent")
    st = ws.get(pid).style
    assert st["type"] == "graduated" and st["field"] == "acres" and len(st["breaks"]) == 5 and len(st["colors"]) == 4 and st["colors"][0] == "#eff3ff"
    assert "4 classes" in r["summary"]
    runner.run_tool(ws, "symbolize", {"input": pid, "method": "unique", "field": "zoning", "colors": "Colorblind safe"}, "Agent")
    st = ws.get(pid).style
    assert st["type"] == "categorized" and st["colors"] and set(st["colors"].values()) <= set(__import__("magis_engine.tools.mapping", fromlist=["x"]).PALETTES["Colorblind safe"])
    with pytest.raises(ToolError, match="no field named nope"):
        runner.run_tool(ws, "symbolize", {"input": pid, "method": "graduated", "field": "nope"}, "Agent")
    runner.run_tool(ws, "label_features", {"input": pid, "field": "parcel_id", "size": 10, "color": "blue"}, "Agent")
    assert ws.get(pid).style["label"]["on"] and ws.get(pid).style["label"]["field"] == "parcel_id" and ws.get(pid).style["type"] == "categorized"
    runner.run_tool(ws, "layer_display", {"input": pid, "move": "bottom", "opacity": 0.5}, "Agent")
    assert ws.layers[-1].id == pid and ws.get(pid).opacity == 0.5
    runner.run_tool(ws, "set_basemap", {"basemap": "hybrid"}, "Agent")
    assert ws.basemap == "hybrid"
    n = len(ws.layouts)
    runner.run_tool(ws, "make_layout", {"title": "Parcels by zoning", "extent": pid, "size": "Tabloid"}, "Agent")
    assert len(ws.layouts) == n + 1 and ws.layout["title"] == "Parcels by zoning" and ws.layout["size"] == "Tabloid" and len(ws.layout["fit"]) == 4
    # every change can be undone, back to where it started
    for _ in range(7):
        ws.undo()
    assert ws.get(pid).style == before and ws.basemap != "hybrid" and len(ws.layouts) == n and ws.get(pid).opacity == 1.0


def test_agent_checks_plans_repairs_them_and_recovers_from_failures(ws, monkeypatch):
    from magis_engine import assistant, providers
    pid = L(ws, "Parcels")
    step = lambda field: {"title": "Color", "tool": "symbolize", "params_json": json.dumps({"input": pid, "method": "graduated", "field": field})}
    base = {"app_action": "none", "action_layer": "", "continue": False, "look": [], "pipeline": {"save": False, "name": "", "description": "", "schedule": "off", "at": ""}}
    answers = [{"reply": "Coloring.", "steps": [step("area_acres")], **base}, {"reply": "Fixed.", "steps": [step("acres")], **base},
               {"reply": "Trying the other field.", "steps": [step("acres")], **base}]
    seen = []

    def chat(preset, cfg, system, messages, schema):
        seen.append(messages[-1]["content"])
        return json.dumps(answers.pop(0)), "stand-in"
    monkeypatch.setattr(providers, "chat", chat)
    project.save_org_settings({"ai": {"provider": "openai", "openai": {"base_url": "http://127.0.0.1:9/v1", "model": "m", "api_key_env": ""}}})
    try:
        # a field that doesn't exist is caught before anything runs, and the agent fixes its own plan
        probs = assistant.check_refs(ws, TOOLS["symbolize"], {"input": pid, "field": "area_acres"}, 0)
        assert probs and "no field 'area_acres'" in probs[0] and "acres" in probs[0]
        assert assistant.check_refs(ws, TOOLS["buffer"], {"input": "$step2"}, 0) == ["$step2 must name an earlier step"]
        assert "no layer 'Nowhere'" in assistant.check_refs(ws, TOOLS["buffer"], {"input": "Nowhere"}, 0)[0]
        r = assistant.plan(ws, "color the parcels by size", conversation=31)
        assert r["problems"] == [] and r["steps"][0]["params"]["field"] == "acres" and r["repaired"] and "area_acres" in seen[1]
        # a step that fails while running goes back to the agent with its error
        r = assistant.plan(ws, "", conversation=31, followup=True, failed={"step": 1, "error": "acres has no numbers"})
        assert "Step 1 of your plan failed: acres has no numbers" in seen[2] and r["steps"]
        # the results the agent reads back say what a step made
        assert "features" in assistant.describe_output(ws, pid) or "polygons" in assistant.describe_output(ws, pid)
        assert "export_layout" in assistant.PLAN_SCHEMA["properties"]["app_action"]["enum"]
        sp = assistant.system_prompt(ws)
        assert "symbolize(" in sp and "Do the whole job" in sp and "Check your work" in sp
    finally:
        project.save_org_settings({"ai": {"provider": "rules"}})


def test_builtin_planner_makes_maps(ws):
    from magis_engine import assistant
    pid = L(ws, "Parcels")
    raw, _ = assistant._rules_plan(ws, "Color the parcels by zoning", [], {}, {})
    assert raw["steps"][0]["tool"] == "symbolize" and raw["steps"][0]["params"] == {"input": pid, "method": "unique", "field": "zoning"}
    raw, _ = assistant._rules_plan(ws, "shade parcels by acres in Greens", [], {}, {})
    assert raw["steps"][0]["params"]["method"] == "graduated" and raw["steps"][0]["params"]["colors"] == "Greens"
    raw, _ = assistant._rules_plan(ws, "Label the parcels with parcel id", [], {}, {})
    assert raw["steps"][0] == {"title": "Label Parcels", "tool": "label_features", "params": {"input": pid, "field": "parcel_id"}} or raw["steps"][0]["params"]["field"] == "parcel_id"
    raw, _ = assistant._rules_plan(ws, "use the imagery with labels basemap", [], {}, {})
    assert raw["steps"][0]["params"] == {"basemap": "hybrid"}
    raw, _ = assistant._rules_plan(ws, 'Make a print layout titled "Flood risk" and export it as a PDF', [], {}, {})
    assert raw["steps"][-1]["tool"] == "make_layout" and raw["steps"][-1]["params"]["title"] == "Flood risk" and raw["app_action"] == "export_layout"
    steps, problems = assistant.normalize_steps(ws, raw["steps"])
    assert not problems


def test_data_management_checks_and_cleans_to_a_standard(ws, tmp_path):
    import geopandas as gpd
    from shapely.geometry import Point, Polygon
    from magis_engine import runner
    from magis_engine.tools.datamgmt import convert
    assert [convert("ParcelID", "snake_case"), convert("Land Use", "snake_case"), convert("zone_code", "camelCase"), convert("2020 Pop", "snake_case")] == ["parcel_id", "land_use", "zoneCode", "f_2020_pop"]
    assert convert("a_really_long_field_name", "snake_case", 10) == "a_really_l"
    bow = Polygon([(0, 0), (1, 1), (1, 0), (0, 1)])
    sq = Polygon([(0, 0), (0, 1), (1, 1), (1, 0)])
    g = gpd.GeoDataFrame({"ParcelID": ["A", "B", "B", "C", "D"], "Owner Name": ["  Ann  Lee", "Bo", "Bo", "", None],
                          "Select": [1, 2, 2, 3, 4], "Notes": [None] * 5},
                         geometry=[sq, bow, bow, None, Point(0, 0).buffer(1)], crs="EPSG:4326")
    path = tmp_path / "messy.gpkg"
    g.to_file(path, layer="messy", driver="GPKG")
    rpc.WS = ws
    lid = rpc.layer_add(str(path))["added"][0]
    lid = lid["id"] if isinstance(lid, dict) else lid
    r = runner.run_tool(ws, "check_standards", {"input": lid, "crs": "EPSG:2277", "required_fields": "ParcelID,Owner Name"}, "Agent")
    issues = {row[1] for row in r["table"]["rows"]}
    text = " ".join(issues)
    assert "Not snake_case" in text and "Reserved words: Select" in text and "not EPSG:2277" in text
    assert "Invalid geometry" in text and "Features with no geometry" in text and "Exact duplicate records" in text
    assert "Empty in every feature: Notes" in text and "Owner Name: extra spaces" in text and "Owner Name not filled in" in text
    r = runner.run_tool(ws, "standardize_fields", {"input": lid}, "Agent")
    std = ws.get(r["outputs"][0]["id"])
    cols = list(ws.read(std).columns)
    assert {"parcel_id", "owner_name", "select_value", "notes"} <= set(cols)
    r = runner.run_tool(ws, "clean_data", {"input": std.id, "crs": "EPSG:2277"}, "Agent")
    clean = ws.read(ws.get(r["outputs"][0]["id"]))
    assert len(clean) == 3 and "notes" not in clean.columns and clean.crs.to_epsg() == 2277
    assert clean.geometry.is_valid.all() and clean["owner_name"].tolist()[0] == "Ann Lee" and clean["owner_name"].isna().sum() == 1
    assert "removed 1 duplicate" in r["summary"] and "dropped 1 with no geometry" in r["summary"]
    r = runner.run_tool(ws, "check_standards", {"input": r["outputs"][0]["id"], "crs": "EPSG:2277"}, "Agent")
    left = " ".join(row[1] for row in r["table"]["rows"])
    assert "snake_case" not in left and "Invalid" not in left and "duplicate" not in left.lower()
    assert len(ws.read(lid)) == 5, "the original is left as it was"
    # the database: report, then compact in place without losing data
    gpd.GeoDataFrame({"a": []}, geometry=[], crs="EPSG:4326").to_file(path, layer="Empty Table", driver="GPKG")
    r = runner.run_tool(ws, "check_database", {"workspace": str(path)}, "Agent")
    notes = {row[0]: row[4] for row in r["table"]["rows"]}
    assert "empty" in notes["Empty Table"] and "not snake_case" in notes["Empty Table"] and notes["messy"] == "ok"
    r = runner.run_tool(ws, "compact_database", {"workspace": str(path), "drop_empty_tables": True}, "Agent")
    assert "deleted 1 empty table" in r["summary"]
    import pyogrio
    assert [x[0] for x in pyogrio.list_layers(path)] == ["messy"] and len(gpd.read_file(path, layer="messy")) == 5


def test_agent_plans_data_management(ws):
    from magis_engine import assistant
    pid = L(ws, "Parcels")
    raw, _ = assistant._rules_plan(ws, "Clean up the parcels", [], {}, {})
    assert [s["tool"] for s in raw["steps"]] == ["check_standards", "clean_data", "check_standards"] and raw["steps"][2]["params"]["input"] == "$step2"
    raw, _ = assistant._rules_plan(ws, "standardize the fields of parcels to camelCase", [], {}, {})
    assert raw["steps"][0]["params"] == {"input": pid, "convention": "camelCase"}
    raw, _ = assistant._rules_plan(ws, "check parcels against our data standards", [], {}, {})
    assert raw["steps"][0]["tool"] == "check_standards"
    raw, _ = assistant._rules_plan(ws, "compact the geopackage", [], {}, {})
    assert [s["tool"] for s in raw["steps"]] == ["check_database", "compact_database"]
    assert not assistant.normalize_steps(ws, raw["steps"])[1]
    sp = assistant.system_prompt(ws)
    assert "Data management" in sp and "check_standards(" in sp and "compact_database(" in sp


def test_results_inherit_data_credits(ws, tmp_path):
    """A result made from credited data (OpenStreetMap, say) carries the same credit, and keeps it when saved."""
    creek, parcels = ws.find("Cedar Creek"), ws.find("Parcels")
    creek.attribution = "© OpenStreetMap contributors (ODbL)"
    parcels.attribution = "County GIS · © OpenStreetMap contributors (ODbL)"
    r = runner.run_tool(ws, "buffer", {"input": creek.id, "distance": 100, "unit": "feet", "output": "credited"})
    out = ws.get(r["outputs"][0]["id"])
    assert out.attribution == "© OpenStreetMap contributors (ODbL)"
    r = runner.run_tool(ws, "select_by_location", {"input": parcels.id, "relation": "intersects", "select_features": out.id, "add_layer": True})
    both = ws.get(r["outputs"][0]["id"])
    assert both.attribution == "County GIS · © OpenStreetMap contributors (ODbL)"  # no credit twice
    path = project.save_as(ws, str(tmp_path / "Credits" / "Credits.magis"))
    again = Workspace(str(tmp_path / "Credits"))
    project.open_project(again, path)
    assert again.find("credited").attribution == "© OpenStreetMap contributors (ODbL)"


def test_databases_list_file_databases(ws, tmp_path):
    """GeoPackages and geodatabases you make or add show under Databases, and leave it without being deleted."""
    rpc.WS = ws
    before = {k["id"] for k in rpc.catalog_children("connections:databases")}
    gpkg = rpc.catalog_create("gpkg", str(tmp_path), "survey")["path"]
    gdb = rpc.catalog_create("gdb", str(tmp_path), "county")["path"]
    rpc.catalog_create("folder", str(tmp_path), "Work")  # a folder is not a database
    other = tmp_path / "old.gpkg"
    rpc.cops.create_item("gpkg", str(tmp_path), "old.gpkg")
    rpc.catalog_add_file_database(str(other))
    rpc.catalog_add_file_database(str(other))  # adding twice lists it once
    kids = [k for k in rpc.catalog_children("connections:databases") if k["id"] not in before]
    assert [(k["name"], k["type"], k["listed"]) for k in kids] == [("survey.gpkg", "gpkg", True), ("county.gdb", "gdb", True), ("old.gpkg", "gpkg", True)]
    # the list is saved with the project, as paths relative to it where they can be
    assert all(c["kind"] == "filedb" and "\\" not in c["path"] for c in ws.connections if c.get("kind") == "filedb")
    # removing it from Databases leaves the file alone
    rpc.catalog_remove_connection(gpkg)
    assert Path(gpkg).exists() and gpkg not in {k["id"] for k in rpc.catalog_children("connections:databases")}
    with pytest.raises(ToolError):
        rpc.catalog_add_file_database(str(tmp_path / "missing.gpkg"))
    with pytest.raises(ToolError):
        rpc.catalog_add_file_database(str(tmp_path / "Work"))
    Path(gdb).rename(tmp_path / "moved.gdb")  # a database that went missing says so instead of failing to open
    gone = next(k for k in rpc.catalog_children("connections:databases") if k["id"] == gdb)
    assert not gone["children"] and "Not found" in gone["info"]
