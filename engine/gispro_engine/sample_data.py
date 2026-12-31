"""Build the Cedar Creek sample project (sample data, not for regulatory use).

    pixi run sample                      -> ~/GIS Projects/Cedar Creek
    python -m gispro_engine.sample_data "D:/somewhere/Cedar Creek"

Coordinates are NAD83 Texas Central (US feet), EPSG:2277.
"""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import numpy as np

CRS = "EPSG:2277"
X0, Y0 = 3112000.0, 10070000.0   # upper-left corner of the study area, ftUS
FT = 4.0                         # sample units -> feet (the area is 1000 x 650 units = 4,000 x 2,600 ft)
W_U, H_U = 1000, 650


def to_map(x, y):
    return X0 + np.asarray(x) * FT, Y0 - np.asarray(y) * FT


def bezier(p0, c1, c2, p1, n=60):
    t = np.linspace(0, 1, n)[:, None]
    return ((1 - t) ** 3) * p0 + 3 * ((1 - t) ** 2) * t * c1 + 3 * (1 - t) * t ** 2 * c2 + t ** 3 * p1


def river_units() -> np.ndarray:
    P = np.array
    segs = [bezier(P([-40, 470]), P([120, 400]), P([240, 560]), P([410, 470])),
            bezier(P([410, 470]), P([580, 380]), P([640, 300]), P([770, 380])),
            bezier(P([770, 380]), P([900, 460]), P([930, 500]), P([1050, 420]))]
    return np.vstack([segs[0], segs[1][1:], segs[2][1:]])


def build(home: str | Path) -> Path:
    import geopandas as gpd
    import pandas as pd
    import rasterio
    from rasterio.features import rasterize
    from rasterio.transform import from_origin
    from scipy import ndimage as nd
    from shapely.geometry import LineString, MultiLineString, Point, Polygon, box
    from shapely.ops import unary_union

    home = Path(home)
    (home / "data" / "shapefiles").mkdir(parents=True, exist_ok=True)
    for d in ("rasters", "layouts", "scripts", "toolboxes", "styles", "locators", "results"):
        (home / d).mkdir(parents=True, exist_ok=True)
    gpkg = home / "data" / "cedar_creek.gpkg"
    gdb = home / "data" / "county_base.gdb"
    for p in (gpkg,):
        if p.exists():
            p.unlink()
    if gdb.exists():
        import shutil
        shutil.rmtree(gdb)
    rng = np.random.default_rng(7)

    # ---------------------------------------------------------------- river
    ru = river_units()
    rx, ry = to_map(ru[:, 0], ru[:, 1])
    river = LineString(np.column_stack([rx, ry]))
    river_gdf = gpd.GeoDataFrame({"name": ["Cedar Creek"], "reach": ["Lower"], "gnis_id": ["1373240"]}, geometry=[river], crs=CRS)

    # ---------------------------------------------------------------- parcels
    cols, rows = 11, 8
    cw, rh = W_U / cols, H_U / rows
    days = ["2026-12-29", "2026-12-28", "2026-12-22", "2026-12-18", "2026-11-30"]
    recs, geoms = [], []
    n = 1
    for r in range(rows):
        for c in range(cols):
            x, y, w, h = c * cw + 6, r * rh + 6, cw - 12, rh - 12
            cx, cy = x + w / 2, y + h / 2
            cpt = Point(*to_map(cx, cy))
            d_u = river.distance(cpt) / FT
            if d_u < 54:
                continue
            j = lambda: (rng.random() - .5) * 7  # noqa: E731
            pts = [(x + j(), y + j()), (x + w + j(), y + j()), (x + w + j(), y + h + j()), (x + j(), y + h + j())]
            if cx > 650 and cy < 300:
                zs = ["C-1", "C-1", "R-2"]
            elif cy > 480:
                zs = ["AG", "AG", "R-1"]
            elif cx < 300:
                zs = ["R-1", "R-1", "R-2", "PUD"]
            else:
                zs = ["R-2", "R-1", "C-1", "PUD"]
            z = zs[int(rng.random() * len(zs))]
            poly = Polygon([tuple(map(float, to_map(px, py))) for px, py in pts])
            recs.append({"parcel_id": f"CC-{1000 + n}", "zoning": z, "acres": round(poly.area / 43560, 2),
                         "flood_zone": "AE" if d_u < 75 else "X", "elev_ft": 0.0,
                         "owner_type": ["Private", "Private", "Private", "LLC", "Trust"][int(rng.random() * 5)],
                         "assessed": int(rng.integers(80, 900)) * 1000, "last_edited": days[int(rng.random() * len(days))],
                         "address": f"{100 + n * 10} {['Cedar', 'Oak', 'Elm', 'Pecan', 'Willow', 'Mill', 'Bluff', 'Creek'][r]} {['St', 'Ave', 'Rd', 'Ln'][c % 4]}"})
            geoms.append(poly)
            n += 1
    parcels = gpd.GeoDataFrame(recs, geometry=geoms, crs=CRS)

    # ---------------------------------------------------------------- DEM (1 m ≈ 3.28 ft cells)
    cell = 3.28084
    W = int(math.ceil(W_U * FT / cell))
    H = int(math.ceil(H_U * FT / cell))
    tr = from_origin(X0, Y0, cell, cell)
    rmask = rasterize([(river.buffer(12), 1)], out_shape=(H, W), transform=tr, fill=0, dtype="uint8")
    dist_ft = nd.distance_transform_edt(rmask == 0) * cell
    yy, xx = np.indices((H, W))
    regional = 0.004 * (yy * cell) * -1 + 0.0035 * (xx * cell) * -1  # falls toward the south-west
    valley = 486 + 34 * (1 - np.exp(-dist_ft / 900))
    noise = nd.gaussian_filter(rng.normal(0, 1, (H, W)), 18) * 25
    dem = (valley + 0.6 * regional + noise).astype("float32")
    dem -= dem[rmask == 1].min() - 486  # creek bed at 486 ft
    dem[rmask == 1] -= 1.5
    prof = {"driver": "GTiff", "height": H, "width": W, "count": 1, "dtype": "float32", "crs": CRS, "transform": tr,
            "nodata": -9999.0, "tiled": True, "blockxsize": 256, "blockysize": 256, "compress": "deflate"}
    dem_path = home / "rasters" / "lidar_dem_1m.tif"
    with rasterio.open(dem_path, "w", **prof) as dst:
        dst.write(dem, 1)
        dst.build_overviews([2, 4, 8], rasterio.enums.Resampling.average)
        dst.update_tags(1, units="US survey foot", source="Sample lidar, 2025")
    # sample elevation at parcels
    with rasterio.open(dem_path) as src:
        cents = parcels.geometry.representative_point()
        parcels["elev_ft"] = [round(float(v[0]), 1) for v in src.sample(zip(cents.x, cents.y))]

    # ---------------------------------------------------------------- floodplain (BFE ~ 494 ft) from the DEM
    flood = ((dem < 494.5) & (dist_ft < 700)).astype("uint8")
    flood = nd.binary_opening(flood, iterations=3).astype("uint8")
    from rasterio.features import shapes
    from shapely.geometry import shape
    fpolys = [shape(g) for g, v in shapes(flood, mask=flood == 1, transform=tr) if v == 1]
    fpolys = sorted(fpolys, key=lambda p: -p.area)[:4]
    fl = gpd.GeoDataFrame({"fld_zone": ["AE"] * len(fpolys), "sfha": ["T"] * len(fpolys),
                           "static_bfe": [494.0 + i * 0.5 for i in range(len(fpolys))]},
                          geometry=[p.simplify(6).buffer(0) for p in fpolys], crs=CRS)
    parcels["flood_zone"] = np.where(parcels.intersects(fl.union_all()), "AE", "X")

    # ---------------------------------------------------------------- write GeoPackage
    import pyogrio
    pyogrio.write_dataframe(parcels, gpkg, layer="parcels", driver="GPKG")
    pyogrio.write_dataframe(river_gdf, gpkg, layer="river_centerline", driver="GPKG")
    pyogrio.write_dataframe(fl, gpkg, layer="floodplain_100yr", driver="GPKG")
    codes = pd.DataFrame({"code": ["R-1", "R-2", "C-1", "AG", "PUD"],
                          "description": ["Single family", "Two family", "Commercial", "Agriculture", "Planned development"],
                          "min_lot_sqft": [7500, 6000, 10000, 217800, 0]})
    pyogrio.write_dataframe(gpd.GeoDataFrame(codes), gpkg, layer="zoning_codes", driver="GPKG")
    # contours from the DEM
    from osgeo import gdal, ogr, osr
    gdal.UseExceptions()
    ds = gdal.Open(str(dem_path))
    srs = ds.GetSpatialRef()
    out = ogr.GetDriverByName("GPKG").Open(str(gpkg), 1)
    cl = out.CreateLayer("contours_10ft", srs, ogr.wkbLineString)
    cl.CreateField(ogr.FieldDefn("id", ogr.OFTInteger))
    cl.CreateField(ogr.FieldDefn("elev_ft", ogr.OFTReal))
    gdal.ContourGenerateEx(ds.GetRasterBand(1), cl, options=["LEVEL_INTERVAL=10", "ID_FIELD=0", "ELEV_FIELD=1", "NODATA=-9999"])
    cl.CreateField(ogr.FieldDefn("index", ogr.OFTInteger))
    for f in cl:
        f.SetField("index", 1 if int(round(f.GetField("elev_ft"))) % 50 == 0 else 0)
        cl.SetFeature(f)
    # coded domain on zoning
    dom = ogr.CreateCodedFieldDomain("zoning_class", "Zoning districts", ogr.OFTString, ogr.OFSTNone,
                                     {"R-1": "Single family", "R-2": "Two family", "C-1": "Commercial", "AG": "Agriculture", "PUD": "Planned development"})
    out.AddFieldDomain(dom)
    out = None
    ds = None

    # ---------------------------------------------------------------- roads, addresses: file geodatabase
    lines = []
    for c in range(cols + 1):
        x = c * cw
        lines.append(("N-S", f"{['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth', 'Ninth', 'Tenth', 'Eleventh', 'Twelfth'][c]} St",
                      [(x, 0), (x, H_U)]))
    for r in range(rows + 1):
        y = r * rh
        lines.append(("E-W", f"{['Cedar', 'Oak', 'Elm', 'Pecan', 'Willow', 'Mill', 'Bluff', 'Creek', 'County Line'][r]} Rd", [(0, y), (W_U, y)]))
    rgeo, rrec = [], []
    for kind, name, pts in lines:
        (ax, ay), (bx, by) = pts
        segs = 12
        for s in range(segs):
            t0, t1 = s / segs, (s + 1) / segs
            p0 = to_map(ax + (bx - ax) * t0, ay + (by - ay) * t0)
            p1 = to_map(ax + (bx - ax) * t1, ay + (by - ay) * t1)
            rgeo.append(LineString([tuple(map(float, p0)), tuple(map(float, p1))]))
            cls = "Collector" if name.startswith(("Sixth", "Mill")) else "Local"
            rrec.append({"name": name, "class": cls, "speed_mph": 35 if cls == "Collector" else 25, "oneway": "N"})
    roads = gpd.GeoDataFrame(rrec, geometry=rgeo, crs=CRS)
    inter = roads.geometry.intersection(river)
    bpts = [g for g in inter if not g.is_empty]
    bpts = [p if p.geom_type == "Point" else list(p.geoms)[0] for p in bpts]
    bridges = gpd.GeoDataFrame({"bridge_id": [f"B-{i + 1:02d}" for i in range(len(bpts))],
                                "built": [int(rng.integers(1955, 2020)) for _ in bpts],
                                "condition": [["Good", "Fair", "Poor"][int(rng.integers(0, 3))] for _ in bpts]}, geometry=bpts, crs=CRS)
    streams = gpd.GeoDataFrame({"name": ["Cedar Creek", "Mill Branch"], "strahler": [3, 1], "perennial": ["Y", "N"]},
                               geometry=[river, LineString([tuple(map(float, to_map(600, 0))), tuple(map(float, to_map(640, 200))), tuple(map(float, to_map(700, 330)))])], crs=CRS)
    gauges = gpd.GeoDataFrame({"site_no": ["08159000", "08159010"], "datum_ft": [480.2, 482.9], "active": ["Y", "N"]},
                              geometry=[river.interpolate(0.35, normalized=True), river.interpolate(0.8, normalized=True)], crs=CRS)
    addr = gpd.GeoDataFrame({"full_addr": parcels["address"], "unit": "", "zip": "78602", "status": "Active"},
                            geometry=parcels.geometry.representative_point(), crs=CRS)
    for lyr, g, fds in (("roads", roads, "Transportation"), ("bridges", bridges, "Transportation"),
                        ("streams", streams, "Hydrography"), ("gauges", gauges, "Hydrography"), ("addresses", addr, None)):
        opts = {"TARGET_ARCGIS_VERSION": "ARCGIS_PRO_3_2_OR_LATER", **({"FEATURE_DATASET": fds} if fds else {})}
        pyogrio.write_dataframe(g, gdb, layer=lyr, driver="OpenFileGDB", layer_options=opts)
    gds = gdal.OpenEx(str(gdb), gdal.OF_VECTOR | gdal.OF_UPDATE)
    for name, desc, vals in (("road_class", "Road class", {"Local": "Local", "Collector": "Collector", "Arterial": "Arterial"}),
                             ("bridge_condition", "Bridge condition", {"Good": "Good", "Fair": "Fair", "Poor": "Poor"}),
                             ("address_status", "Address status", {"Active": "Active", "Retired": "Retired", "Pending": "Pending"})):
        gds.AddFieldDomain(ogr.CreateCodedFieldDomain(name, desc, ogr.OFTString, ogr.OFSTNone, vals))
    gds = None

    # ---------------------------------------------------------------- shapefiles in other coordinate systems
    pts = rng.uniform([0, 0], [W_U, H_U], (40, 2))
    from shapely.ops import voronoi_diagram
    from shapely.geometry import MultiPoint
    mp = MultiPoint([tuple(map(float, to_map(*p))) for p in pts])
    area = box(*to_map(0, H_U), *to_map(W_U, 0))
    vor = [p.intersection(area) for p in voronoi_diagram(mp, envelope=area).geoms]
    soil_names = [("HuB", "Houston Black clay, 1 to 3 percent slopes", "D"), ("BaA", "Bastrop fine sandy loam", "B"),
                  ("Fr", "Frio clay loam, frequently flooded", "C"), ("Ts", "Tinn clay, occasionally flooded", "D"),
                  ("AxB", "Axtell fine sandy loam", "C")]
    soils = gpd.GeoDataFrame([{"MUSYM": s[0], "MUNAME": s[1], "HYDGRP": s[2]} for s in (soil_names[int(rng.integers(0, 5))] for _ in vor)],
                             geometry=vor, crs=CRS).to_crs("EPSG:4269")
    pyogrio.write_dataframe(soils, home / "data" / "shapefiles" / "soils.shp")
    wp = rng.uniform([20, 20], [W_U - 20, H_U - 20], (88, 2))
    wells = gpd.GeoDataFrame({"WELL_ID": [f"W{i + 1:03d}" for i in range(88)], "DEPTH_FT": rng.integers(60, 900, 88),
                              "USE": [["Domestic", "Irrigation", "Stock", "Monitor"][int(rng.integers(0, 4))] for _ in range(88)]},
                             geometry=[Point(*map(float, to_map(*p))) for p in wp], crs=CRS).to_crs("EPSG:4326")
    pyogrio.write_dataframe(wells, home / "data" / "shapefiles" / "wells.shp")

    # permits table (addresses for geocoding)
    pm = []
    for i in range(1530):
        p = parcels.iloc[int(rng.integers(0, len(parcels)))]
        a = p["address"]
        if rng.random() < 0.15:
            a = a.replace(" St", " Street").replace(" Ave", " Avenue")
        pm.append({"permit_no": f"P26-{i + 1:04d}", "parcel_id": p["parcel_id"], "type": ["Building", "Fence", "Pool", "Floodplain", "Remodel"][int(rng.integers(0, 5))],
                   "issued": f"2026-{int(rng.integers(1, 13)):02d}-{int(rng.integers(1, 28)):02d}", "address": a})
    pd.DataFrame(pm).to_csv(home / "data" / "permits_2026.csv", index=False)

    # ---------------------------------------------------------------- orthophoto: 4 bands R G B NIR, 4 ft cells
    ocell = 4.0
    OW, OH = int(W_U * FT / ocell), int(H_U * FT / ocell)
    otr = from_origin(X0, Y0, ocell, ocell)
    zcode = {"R-1": 1, "R-2": 2, "C-1": 3, "AG": 4, "PUD": 5}
    zr = rasterize(((g, zcode[z]) for g, z in zip(parcels.geometry, parcels.zoning)), out_shape=(OH, OW), transform=otr, fill=0, dtype="uint8")
    rr = rasterize([(roads.union_all().buffer(14), 1)], out_shape=(OH, OW), transform=otr, fill=0, dtype="uint8")
    wr = rasterize([(river.buffer(16), 1)], out_shape=(OH, OW), transform=otr, fill=0, dtype="uint8")
    col = {0: (120, 140, 95, 150), 1: (150, 160, 120, 140), 2: (160, 155, 130, 120), 3: (185, 180, 175, 70), 4: (110, 150, 70, 210), 5: (135, 155, 110, 160)}
    img = np.zeros((4, OH, OW), dtype="float32")
    for k, c in col.items():
        m = zr == k
        for b in range(4):
            img[b][m] = c[b]
    tex = nd.gaussian_filter(rng.normal(0, 1, (OH, OW)), 2) * 18
    img += tex[None]
    for b, v in enumerate((95, 95, 95, 40)):
        img[b][rr == 1] = v + tex[rr == 1] * 0.3
    for b, v in enumerate((60, 95, 110, 20)):
        img[b][wr == 1] = v
    img = np.clip(img, 1, 255).astype("uint8")
    with rasterio.open(home / "rasters" / "ortho_2024.tif", "w", driver="GTiff", height=OH, width=OW, count=4, dtype="uint8",
                       crs=CRS, transform=otr, tiled=True, blockxsize=256, blockysize=256, compress="deflate", photometric="RGB",
                       alpha="unspecified") as dst:
        dst.write(img)
        dst.build_overviews([2, 4, 8], rasterio.enums.Resampling.average)
        dst.descriptions = ("Red", "Green", "Blue", "Near infrared")

    # ---------------------------------------------------------------- 1962 plat scan (no coordinate system)
    from PIL import Image, ImageDraw, ImageFilter, ImageFont
    pw, ph = 2000, 1500
    scan = Image.new("RGB", (pw, ph), (239, 226, 196))
    dr = ImageDraw.Draw(scan)
    # plat covers sample units x 3..8 cols, y 2..6 rows; pixel = (u - u0) * s + margin
    u0, v0 = 3 * cw, 2 * rh
    s = (pw - 240) / (5 * cw)
    mx, my = 120, 160

    def px(u, v):
        return mx + (u - u0) * s, my + (v - v0) * s
    for c in range(3, 9):
        dr.line([px(c * cw, 2 * rh), px(c * cw, 6 * rh)], fill=(107, 79, 42), width=4)
    for r in range(2, 7):
        dr.line([px(3 * cw, r * rh), px(8 * cw, r * rh)], fill=(107, 79, 42), width=4)
    seg = [px(u, v) for u, v in ru if 3 * cw <= u <= 8 * cw and 2 * rh <= v <= 6 * rh]
    for a, b in zip(seg[:-1], seg[1:]):
        dr.line([a, b], fill=(107, 79, 42), width=6)
    try:
        font = ImageFont.truetype("georgiai.ttf", 46)
    except OSError:
        font = ImageFont.load_default()
    dr.text((mx, 50), "Plat of Cedar Creek Addition · 1962", fill=(107, 79, 42), font=font)
    k = 1
    for r in range(2, 6):
        for c in range(3, 8):
            x, y = px(c * cw + cw / 2, r * rh + rh / 2)
            dr.text((x - 20, y - 15), f"{k}", fill=(107, 79, 42), font=font if font else None)
            k += 1
    scan = scan.rotate(3.5, resample=Image.BICUBIC, expand=False, fillcolor=(239, 226, 196)).filter(ImageFilter.GaussianBlur(0.8))
    arr = np.asarray(scan).astype("int16") + rng.normal(0, 6, (ph, pw, 1)).astype("int16")
    scan = Image.fromarray(np.clip(arr, 0, 255).astype("uint8"))
    scan.save(home / "rasters" / "plat_1962_scan.tif", compression="tiff_deflate")
    # the true pixel->map relation, for tests and as a hint: corners of the plat block
    ang = math.radians(3.5)
    cxp, cyp = pw / 2, ph / 2

    def rot(x, y):  # PIL rotates counter-clockwise about the centre
        dx, dy = x - cxp, y - cyp
        return cxp + dx * math.cos(ang) + dy * math.sin(ang), cyp - dx * math.sin(ang) + dy * math.cos(ang)
    truth = []
    for c, r in ((3, 2), (8, 2), (3, 6), (8, 6), (5, 3), (7, 5)):
        sx, sy = rot(*px(c * cw, r * rh))
        X, Y = to_map(c * cw, r * rh)
        truth.append([round(sx, 1), round(sy, 1), float(X), float(Y)])
    (home / "rasters" / "plat_1962_scan.gcps.json").write_text(json.dumps({"note": "Surveyed block corners (scan x, scan y, map X, map Y in EPSG:2277)", "gcps": truth}, indent=1))

    # ---------------------------------------------------------------- lidar tile
    import laspy
    from pyproj import CRS as PCRS
    npts = 160000
    lx = rng.uniform(X0 + 800, X0 + 2400, npts)
    ly = rng.uniform(Y0 - 2200, Y0 - 1000, npts)
    with rasterio.open(dem_path) as src:
        gz = np.array([v[0] for v in src.sample(zip(lx, ly))], dtype="float64")
    lz = gz + rng.normal(0, 0.15, npts)
    above = rng.random(npts)
    near_river = np.array([river.distance(Point(a, b)) < 150 for a, b in zip(lx[::50], ly[::50])])
    veg = (above < 0.25)
    lz[veg] += rng.uniform(8, 40, veg.sum())
    hdr = laspy.LasHeader(point_format=1, version="1.4")
    hdr.scales = [0.01, 0.01, 0.01]
    hdr.offsets = [X0, Y0 - 2600, 0]
    try:
        hdr.add_crs(PCRS.from_user_input(CRS))
    except Exception:  # noqa: BLE001
        pass
    las = laspy.LasData(hdr)
    las.x, las.y, las.z = lx, ly, lz
    las.classification = np.ones(npts, dtype="uint8")
    las.write(home / "rasters" / "lidar_tile.las")

    # ---------------------------------------------------------------- extras for the catalog
    (home / "scripts" / "near_creek.py").write_text(
        "# Parcels near Cedar Creek, exported from GIS Pro History\n"
        "import gpropy as gp\n\n"
        "gp.open_project('.')\n"
        "gp.buffer(input='data/cedar_creek.gpkg|river_centerline', distance=500, unit='feet', dissolve=True, output='River buffer 500 ft')\n")
    (home / "toolboxes" / "project_tools.py").write_text('''"""Project tools: a Python toolbox. Any @tool here shows in the Toolbox."""
from gispro_engine.registry import P, tool
from gispro_engine.workspace import area_unit, projected


@tool("parcel_report", "Parcel acreage report", "Project tools",
      "Acres of each zoning class inside a polygon layer, as a table.",
      [P("parcels", "vector", "Parcels"), P("zone_field", "field", "Zoning field", "zoning", of="parcels")])
def parcel_report(ctx, parcels, zone_field):
    g = projected(ctx.ws.read(parcels), ctx.ws)
    g["acres_calc"] = g.geometry.area.map(lambda a: round(area_unit(a, g.crs, "acres"), 2))
    t = g.groupby(zone_field)["acres_calc"].agg(["count", "sum"]).reset_index()
    ctx.table = {"columns": [zone_field, "parcels", "acres"], "rows": t.values.tolist()}
    return {"summary": f"{len(g)} parcels, {g.acres_calc.sum():,.1f} acres"}
''')
    (home / "styles" / "county_cartography.style.json").write_text(json.dumps({
        "name": "County cartography", "zoning": {"R-1": "#ffe7a8", "R-2": "#ffd08a", "C-1": "#ffb3c7", "AG": "#cfeaa8", "PUD": "#c7d7f5"}}, indent=1))
    (home / "locators" / "county_addresses.locator.json").write_text(json.dumps({
        "name": "County addresses", "layer": "data/county_base.gdb|addresses", "field": "full_addr", "built": "2026-12-12"}, indent=1))

    # ---------------------------------------------------------------- project file
    from .project import save
    from .workspace import Workspace
    from . import data_access as da
    ws = Workspace(home)
    ws.name = "Cedar Creek floodplain"
    zcolors = {"R-1": "#ffe7a8", "R-2": "#ffd08a", "C-1": "#ffb3c7", "AG": "#cfeaa8", "PUD": "#c7d7f5"}
    ws.add_data(str(dem_path), name="Lidar DEM, 1 m")
    dem_l = ws.layers[0]
    dem_l.visible = False
    dem_l.style = {"type": "stretch", "band": 1, "min": 484, "max": 540, "ramp": "terrain", "hillshade": True, "z_to_m": 0.3048006096}
    ws.add_data(str(gpkg), "contours_10ft", "Contours, 10 ft")
    ws.layers[0].style = {"type": "single", "stroke": "#c9b89a", "width": 1, "label": {"field": "elev_ft", "on": False}}
    ws.add_data(str(gpkg), "floodplain_100yr", "Floodplain, 100-year")
    ws.layers[0].style = {"type": "single", "fill": "#9fcfee", "stroke": "#5aa9e6", "width": 1, "fill_opacity": 0.45}
    ws.add_data(str(gpkg), "river_centerline", "Cedar Creek")
    ws.layers[0].style = {"type": "single", "stroke": "#5aa9e6", "width": 6, "label": {"field": "name", "on": True, "size": 14, "halo": True, "italic": True, "color": "#2c7fc0"}}
    ws.add_data(str(gpkg), "parcels", "Parcels")
    ws.layers[0].style = {"type": "categorized", "field": "zoning", "colors": zcolors, "stroke": "#ffffff", "width": 2,
                          "fill_opacity": 0.92, "label": {"field": "zoning", "on": True, "size": 11, "color": "#6b5a3e"}}
    for l in ws.layers:
        l.is_new = False
    lon_lat = _corners_ll()
    ws.view = {"center": lon_lat["center"], "zoom": 15.4, "pitch": 0, "bearing": 0}
    ws.bookmarks = [
        {"name": "All parcels", "bounds": lon_lat["all"], "scale": "Full extent"},
        {"name": "Downtown crossing", "bounds": _ll_box(340, 330, 300, 195), "scale": "1:1,200"},
        {"name": "North pasture", "bounds": _ll_box(60, 430, 400, 260), "scale": "1:2,400"},
        {"name": "Gauge station 4", "bounds": _ll_box(690, 300, 220, 143), "scale": "1:800"},
    ]
    ws.layout = {"title": "Parcels within 500 ft of Cedar Creek",
                 "text": "Parcels are from the county assessor, 2026. Floodplain from FEMA. Sample data, not for regulatory use."}
    ws.connections = [{"kind": "server", "name": "USGS Imagery", "url": "https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}",
                       "service": "xyz", "info": "XYZ tiles · USGS The National Map (public domain)"},
                      {"kind": "server", "name": "USGS Topo", "url": "https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}",
                       "service": "xyz", "info": "XYZ tiles · USGS The National Map (public domain)"}]
    ws.container = True  # the folder holds the project and all its data
    path = save(ws, str(home / "Cedar Creek floodplain.gispro"))
    return Path(path)


def _corners_ll():
    from pyproj import Transformer
    t = Transformer.from_crs(CRS, "EPSG:4326", always_xy=True)
    a = t.transform(X0, Y0 - H_U * FT)
    b = t.transform(X0 + W_U * FT, Y0)
    c = t.transform(X0 + W_U * FT / 2, Y0 - H_U * FT / 2)
    return {"all": [a[0], a[1], b[0], b[1]], "center": [c[0], c[1]]}


def _ll_box(x, y, w, h):
    from pyproj import Transformer
    t = Transformer.from_crs(CRS, "EPSG:4326", always_xy=True)
    a = t.transform(X0 + x * FT, Y0 - (y + h) * FT)
    b = t.transform(X0 + (x + w) * FT, Y0 - y * FT)
    return [a[0], a[1], b[0], b[1]]


def main():
    home = sys.argv[1] if len(sys.argv) > 1 else str(Path.home() / "GIS Projects" / "Cedar Creek")
    p = build(home)
    print(f"Sample project: {p}")


if __name__ == "__main__":
    main()
