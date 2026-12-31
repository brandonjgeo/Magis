"""Map series index: strip along a line, grid over polygons, page 0 overview."""
import math

import geopandas as gpd
import pytest
import shapely

from gispro_engine import project
from gispro_engine.registry import TOOLS
from gispro_engine.runner import run_tool
from gispro_engine.workspace import Workspace


@pytest.fixture(autouse=True)
def scratch_config(tmp_path, monkeypatch):
    monkeypatch.setenv("GISPRO_CONFIG", str(tmp_path / "cfg"))
    monkeypatch.setattr(project, "CONFIG_DIR", tmp_path / "cfg", raising=False)


def _ws(tmp_path, geoms):
    ws = Workspace(tmp_path / "w")
    g = gpd.GeoDataFrame({"name": [f"f{i}" for i in range(len(geoms))]}, geometry=geoms, crs=26910)
    return ws, ws.write_vector(g, "input")


def test_strip_follows_a_line_with_page_zero(tmp_path):
    # an L-shaped line: 3000 m east, then 2000 m north
    ws, lyr = _ws(tmp_path, [shapely.LineString([(0, 0), (3000, 0), (3000, 2000)])])
    r = run_tool(ws, "map_series_index", {"input": lyr.id, "scale": 12000, "frame_width": 4, "frame_height": 3, "overlap": 10})
    out = ws.read(ws.resolve(r["data"]["layer"])).sort_values("page_num")
    assert out.page_num.iloc[0] == 0 and out.kind.iloc[0] == "overview" and out.map_scale.iloc[0] == 0
    sheets = out[out.kind == "sheet"]
    gw = 4 * 12000 * 0.0254  # 1219 m on the ground
    assert len(sheets) == math.ceil((5000 - gw) / (gw * 0.9)) + 1
    assert sheets.page_num.tolist() == list(range(1, len(sheets) + 1))
    assert (sheets.map_scale == 12000).all()
    assert abs(sheets.geometry.iloc[0].area - gw * 3 * 12000 * 0.0254) < 1  # sized for the frame
    assert sheets.angle.iloc[0] == 0  # runs east: no rotation
    assert abs(abs(sheets.angle.iloc[-1]) - 90) < 1e-6  # runs north: turned a quarter
    line = ws.read(lyr).geometry.iloc[0]
    assert line.within(shapely.unary_union(list(sheets.geometry)).buffer(1))
    assert out.geometry.iloc[0].covers(shapely.unary_union(list(sheets.geometry)))
    assert ws.layout["series"]["layer"] == r["data"]["layer"] and ws.layout["series"]["sort"] == "page_num"


def test_grid_keeps_only_sheets_that_touch_and_names_neighbours(tmp_path):
    ws, lyr = _ws(tmp_path, [shapely.box(0, 0, 1000, 1000), shapely.box(4000, 0, 5000, 1000)])
    r = run_tool(ws, "map_series_index", {"input": lyr.id, "scale": 10000, "frame_width": 4, "frame_height": 4, "overlap": 0, "cover": False,
                                          "use_in_layout": False})
    out = ws.read(ws.resolve(r["data"]["layer"])).sort_values("page_num")
    assert (out.kind == "sheet").all() and len(out) < 5  # the empty middle is left out
    a1 = out[out.page_name == "A1"].iloc[0]
    assert a1.adj_w == "" and a1.page_num == 1
    assert "series" not in (ws.layout or {})
    assert TOOLS["map_series_index"].category == "Cartography"


def test_strip_refuses_polygons(tmp_path):
    ws, lyr = _ws(tmp_path, [shapely.box(0, 0, 100, 100)])
    with pytest.raises(Exception, match="strip index follows lines"):
        run_tool(ws, "map_series_index", {"input": lyr.id, "kind": "strip"})
