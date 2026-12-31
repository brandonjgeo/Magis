# SPDX-License-Identifier: Apache-2.0
"""Web data: open catalogs and services GIS Pro can search and add to the map without a sign-in.

  STAC imagery     Earth Search (Element 84, on AWS) and Microsoft Planetary Computer
  OpenStreetMap    features in the map view, through the Overpass API
  Boundaries       country and admin boundaries from geoBoundaries
  Elevation        Copernicus DEM GLO-30 (worldwide, 30 m) for the map view
  Overture Maps    buildings, places, roads... as GeoParquet straight from Overture's bucket
  Any URL          COG, GeoTIFF, GeoParquet, FlatGeobuf, GeoJSON, PMTiles (through GDAL), Zarr, KML, CSV, zipped
                   shapefiles, STAC items, and {z}/{x}/{y} tile templates

Data read over the network goes through GDAL's /vsicurl/ (streamed, not copied), except OSM, boundaries
and elevation, which are saved into the project's results so they work offline afterwards.
"""
from __future__ import annotations

import json
import math
import re
import urllib.parse
import urllib.request
from pathlib import Path

from .registry import ToolError

UA = "GIS Pro (desktop GIS)"
CATALOGS = {
    "earth-search": {"name": "Earth Search", "by": "Element 84 on AWS", "url": "https://earth-search.aws.element84.com/v1",
                     "featured": ["sentinel-2-l2a", "landsat-c2-l2", "naip", "cop-dem-glo-30", "sentinel-1-grd"]},
    "planetary-computer": {"name": "Planetary Computer", "by": "Microsoft", "url": "https://planetarycomputer.microsoft.com/api/stac/v1",
                           "featured": ["sentinel-2-l2a", "landsat-c2-l2", "naip", "esa-worldcover", "io-lulc-annual-v02", "cop-dem-glo-30", "3dep-seamless"]},
}
PC_SIGN = "https://planetarycomputer.microsoft.com/api/sas/v1/sign?href="


def _get(url: str, timeout=60, data: bytes | None = None, headers=None, raw=False):
    req = urllib.request.Request(url, data=data, headers={"User-Agent": UA, "Accept": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            b = r.read()
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")[:300]
        raise ToolError(f"{urllib.parse.urlsplit(url).netloc} answered {e.code}: {detail or e.reason}") from None
    except urllib.error.URLError as e:
        raise ToolError(f"Can't reach {urllib.parse.urlsplit(url).netloc} ({e.reason}). Check the internet connection.") from None
    return b if raw else json.loads(b.decode("utf-8"))


# ------------------------------------------------------------------ STAC
def stac_collections(catalog: str) -> list[dict]:
    c = CATALOGS.get(catalog) or {"url": catalog.rstrip("/"), "featured": []}
    j = _get(c["url"] + "/collections")
    out = []
    for col in j.get("collections", []):
        ext = (col.get("extent") or {}).get("temporal", {}).get("interval", [[None, None]])[0]
        out.append({"id": col["id"], "title": col.get("title") or col["id"], "description": (col.get("description") or "")[:240],
                    "keywords": col.get("keywords") or [], "start": ext[0], "end": ext[1],
                    "featured": col["id"] in c.get("featured", []),
                    "cloud": "eo:cloud_cover" in json.dumps(col.get("summaries") or {}) or "eo" in " ".join(col.get("stac_extensions") or [])})
    out.sort(key=lambda x: (not x["featured"], x["title"].lower()))
    return out


def _thumb(item: dict) -> str:
    a = item.get("assets") or {}
    for k in ("thumbnail", "rendered_preview", "preview", "overview"):
        if k in a and a[k].get("href", "").startswith("http"):
            return a[k]["href"]
    return ""


def _cog_assets(item: dict) -> list[dict]:
    out = []
    for k, a in (item.get("assets") or {}).items():
        t = a.get("type", "")
        if "tiff" in t or "cloud-optimized" in t or a.get("href", "").lower().split("?")[0].endswith((".tif", ".tiff")):
            out.append({"key": k, "title": a.get("title") or k, "roles": a.get("roles") or []})
    order = ["visual", "rendered_preview", "image", "data", "elevation", "red", "nir", "B04"]
    out.sort(key=lambda a: (order.index(a["key"]) if a["key"] in order else 99, a["key"]))
    return out


def stac_search(catalog: str, collection: str, bbox, start: str = "", end: str = "", cloud: float | None = None, limit: int = 30) -> dict:
    c = CATALOGS.get(catalog) or {"url": catalog.rstrip("/")}
    body: dict = {"collections": [collection], "bbox": [float(v) for v in bbox], "limit": int(limit)}
    if start or end:
        body["datetime"] = f"{start or '..'}T00:00:00Z/{end or '..'}T23:59:59Z".replace("..T00:00:00Z", "..").replace("..T23:59:59Z", "..")
    if cloud is not None:
        body["query"] = {"eo:cloud_cover": {"lte": float(cloud)}}
    body["sortby"] = [{"field": "properties.datetime", "direction": "desc"}]
    try:
        j = _get(c["url"] + "/search", data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    except ToolError as e:
        if "sortby" in str(e) or "query" in str(e) or " 400" in str(e):
            body.pop("sortby", None)
            j = _get(c["url"] + "/search", data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
        else:
            raise
    items = []
    for it in j.get("features", []):
        p = it.get("properties") or {}
        items.append({"id": it["id"], "collection": it.get("collection") or collection, "datetime": p.get("datetime") or p.get("start_datetime"),
                      "cloud": p.get("eo:cloud_cover"), "platform": p.get("platform") or p.get("constellation") or "",
                      "bbox": it.get("bbox"), "geometry": it.get("geometry"), "thumbnail": _thumb(it),
                      "assets": _cog_assets(it), "self": next((l["href"] for l in it.get("links", []) if l.get("rel") == "self"), "")})
    return {"items": items, "matched": (j.get("context") or {}).get("matched") or j.get("numberMatched")}


def _sign(catalog: str, href: str) -> str:
    if catalog == "planetary-computer" or "blob.core.windows.net" in href:
        return _get(PC_SIGN + urllib.parse.quote(href, safe=""))["href"]
    return href


# The credit line each source's licence asks for, shown with the layer wherever it is drawn or published.
OSM_CREDIT = "© OpenStreetMap contributors (ODbL)"
COPERNICUS_DEM_CREDIT = ("Copernicus DEM GLO-30: produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and "
                         "© Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA")
OVERTURE_CREDIT = {"places": "© Overture Maps Foundation (CDLA Permissive 2.0)",
                   "addresses": "© Overture Maps Foundation and its address sources"}
STAC_CREDITS = [  # (collection id starts with, credit)
    ("sentinel-2", "Contains modified Copernicus Sentinel data"), ("sentinel-1", "Contains modified Copernicus Sentinel data"),
    ("cop-dem", COPERNICUS_DEM_CREDIT), ("landsat", "Landsat imagery courtesy of the U.S. Geological Survey"),
    ("naip", "USDA Farm Service Agency, NAIP"), ("hls", "NASA Harmonized Landsat Sentinel-2 (HLS)"),
    ("esa-worldcover", "© ESA WorldCover project, contains modified Copernicus Sentinel data"),
]


def stac_credit(collection: str, item: dict, coll: dict | None = None) -> str:
    year = ((item.get("properties") or {}).get("datetime") or "")[:4]
    for pre, credit in STAC_CREDITS:
        if collection.lower().startswith(pre):
            return f"{credit} {year}".strip() if "Sentinel data" in credit else credit
    lic = (coll or {}).get("license") or item.get("license") or ""
    return f"{collection} ({lic})" if lic and lic not in ("proprietary", "various", "other") else collection


def stac_add(ws, catalog: str, collection: str, item_id: str, asset: str = "", name: str = ""):
    c = CATALOGS.get(catalog) or {"url": catalog.rstrip("/")}
    it = _get(f"{c['url']}/collections/{collection}/items/{urllib.parse.quote(item_id)}")
    assets = _cog_assets(it)
    if not assets:
        raise ToolError("This item has no image GIS Pro can draw (no GeoTIFF assets)")
    key = asset or assets[0]["key"]
    href = it["assets"][key]["href"]
    if href.startswith("s3://"):
        href = "/vsis3/" + href[5:]
    p = it.get("properties") or {}
    when = (p.get("datetime") or "")[:10]
    nm = name or f"{collection} {when} {key}".strip()
    out = add_remote_raster(ws, _sign(catalog, href) if href.startswith("http") else href, nm,
                            {"stac": {"catalog": catalog, "collection": collection, "item": item_id, "asset": key}})
    try:
        coll = _get(f"{c['url']}/collections/{collection}")
    except Exception:  # noqa: BLE001
        coll = None
    for l in out:
        l.attribution = stac_credit(collection, it, coll)
    return out


# ------------------------------------------------------------------ any URL
def _vsi(url: str) -> str:
    if url.startswith("/vsi") or url.upper().startswith(("ZARR:", "PG:", "WFS:")):
        return url
    if url.startswith("s3://"):
        return "/vsis3/" + url[5:]
    if url.startswith("gs://"):
        return "/vsigs/" + url[5:]
    path = urllib.parse.urlsplit(url).path.lower()
    if path.endswith(".zip"):
        return "/vsizip//vsicurl/" + url
    if path.endswith(".gz") and not path.endswith(".tar.gz"):
        return "/vsigzip//vsicurl/" + url
    return "/vsicurl/" + url


def _name(url: str) -> str:
    p = urllib.parse.unquote(urllib.parse.urlsplit(url).path.rstrip("/"))
    return Path(p).stem or urllib.parse.urlsplit(url).netloc


def add_remote_raster(ws, url: str, name: str, extra_style: dict | None = None):
    from . import data_access as da
    from .workspace import Layer
    src = url if url.startswith("/vsi") or url.upper().startswith("ZARR:") else _vsi(url)
    try:
        info = da.raster_info(src)
    except Exception as e:  # noqa: BLE001
        raise ToolError(f"GDAL couldn't open that raster: {e}") from e
    if not info.get("crs"):
        raise ToolError("That raster has no coordinate system, so it can't be placed on the map")
    st = da.default_raster_style(info)
    st.update(extra_style or {})
    l = Layer(ws.new_id(name), name, "raster", src, crs=info.get("crs"), style=st, is_new=True)
    return [ws.insert(l)]


def add_url(ws, url: str, name: str = ""):
    """Add whatever is at a URL: tiles, imagery, vector data, a STAC item, a Zarr store."""
    from osgeo import gdal
    from . import data_access as da
    from .workspace import Layer
    url = url.strip()
    if not url:
        raise ToolError("Paste a URL")
    if "{z}" in url or "{x}" in url:
        return ws.add_data(url, name=name or "Tile layer")
    low = urllib.parse.urlsplit(url).path.lower()
    if "/rest/services/" in url.lower():
        raise ToolError("That's an ArcGIS REST service: use the REST service tab, which lists its layers.")
    if low.endswith(".json") and not low.endswith((".geojson", ".topojson")):
        try:
            j = _get(url, timeout=30)
        except ToolError:
            j = None
        if isinstance(j, dict) and j.get("type") == "Feature" and j.get("stac_version"):
            assets = _cog_assets(j)
            if not assets:
                raise ToolError("This STAC item has no GeoTIFF assets to draw")
            href = j["assets"][assets[0]["key"]]["href"]
            href = urllib.parse.urljoin(url, href)
            return add_remote_raster(ws, _sign("", href), name or f"{j.get('collection', '')} {j['id']}".strip())
    if low.endswith(".zarr") or low.endswith(".zarr/") or "zarr" in low.split("/")[-1]:
        return add_remote_raster(ws, f'ZARR:"{_vsi(url)}"', name or _name(url))
    src = _vsi(url)
    gdal.UseExceptions()
    try:
        ds = gdal.OpenEx(src, gdal.OF_RASTER | gdal.OF_VECTOR | gdal.OF_READONLY)
    except Exception as e:  # noqa: BLE001
        raise ToolError(f"GDAL couldn't open that URL: {str(e)[:200]}") from None
    if ds is None:
        raise ToolError("GDAL couldn't open that URL")
    is_raster = ds.RasterCount > 0 and ds.GetLayerCount() == 0
    subs = ds.GetMetadata("SUBDATASETS") if ds.RasterCount == 0 else {}
    ds = None
    if subs:
        first = next((v for k, v in subs.items() if k.endswith("_NAME")), None)
        if first:
            return add_remote_raster(ws, first, name or _name(url))
    if is_raster:
        return add_remote_raster(ws, src, name or _name(url))
    added = []
    for i, lyr in enumerate(da.vector_layers(src)):
        meta = da.vector_meta(src, lyr)
        nm = name or (lyr if lyr and lyr != _name(url) else _name(url))
        l = Layer(ws.new_id(nm), nm, "vector", src, lyr, meta["geometry"], crs=meta["crs"], count=meta["count"],
                  is_new=True, style=da.default_vector_style(meta["geometry"], len(ws.layers) + i))
        added.append(ws.insert(l))
    if not added:
        raise ToolError("Nothing GIS Pro can draw was found at that URL")
    return added


# ------------------------------------------------------------------ OpenStreetMap
OSM_PRESETS = {
    "buildings": {"label": "Buildings", "query": 'way["building"];relation["building"]["type"="multipolygon"];', "area": True},
    "roads": {"label": "Roads and paths", "query": 'way["highway"];', "area": False},
    "water": {"label": "Water", "query": 'way["natural"="water"];relation["natural"="water"];way["waterway"];', "area": True},
    "parks": {"label": "Parks and green space", "query": 'way["leisure"="park"];relation["leisure"="park"];way["landuse"~"grass|forest|meadow"];', "area": True},
    "amenities": {"label": "Places and amenities", "query": 'node["amenity"];node["shop"];node["tourism"];', "area": False},
    "landuse": {"label": "Land use", "query": 'way["landuse"];relation["landuse"]["type"="multipolygon"];', "area": True},
    "rail": {"label": "Railways", "query": 'way["railway"~"rail|light_rail|subway|tram"];', "area": False},
    "boundaries": {"label": "Admin boundaries", "query": 'relation["boundary"="administrative"];', "area": True},
}
OVERPASS = "https://overpass-api.de/api/interpreter"


def _osm_query(preset: str, tag: str, bbox) -> str:
    s, w, n, e = bbox[1], bbox[0], bbox[3], bbox[2]
    if tag:
        k, _, v = tag.partition("=")
        sel = f'["{k.strip()}"' + (f'="{v.strip()}"]' if v.strip() else "]")
        body = f"node{sel};way{sel};relation{sel};"
    else:
        body = OSM_PRESETS[preset]["query"]
    return f"[out:json][timeout:90][bbox:{s},{w},{n},{e}];({body});out geom;"


def osm_fetch(ws, bbox, preset: str = "buildings", tag: str = "", name: str = "", ctx=None):
    import geopandas as gpd
    from shapely.geometry import LineString, Point, Polygon, MultiPolygon
    w, s, e, n = [float(v) for v in bbox]
    km2 = abs(e - w) * 111 * math.cos(math.radians((s + n) / 2)) * abs(n - s) * 111
    if km2 > 400:
        raise ToolError(f"The map view covers {km2:,.0f} km². Zoom in to under 400 km² for OpenStreetMap features.")
    if not tag and preset not in OSM_PRESETS:
        raise ToolError("Choose what to get from OpenStreetMap")
    q = _osm_query(preset, tag, (w, s, e, n))
    j = _get(OVERPASS, timeout=120, data=urllib.parse.urlencode({"data": q}).encode(),
             headers={"Content-Type": "application/x-www-form-urlencoded"})
    want_area = OSM_PRESETS.get(preset, {}).get("area", True) if not tag else True
    rows, geoms = [], []
    for el in j.get("elements", []):
        g = None
        if el["type"] == "node" and "lat" in el:
            g = Point(el["lon"], el["lat"])
        elif el["type"] == "way" and el.get("geometry"):
            pts = [(p["lon"], p["lat"]) for p in el["geometry"]]
            closed = len(pts) > 3 and pts[0] == pts[-1]
            areaish = want_area and closed and not ("highway" in (el.get("tags") or {}) or "waterway" in (el.get("tags") or {}))
            g = Polygon(pts) if areaish else LineString(pts) if len(pts) > 1 else None
        elif el["type"] == "relation":
            outers = [m for m in el.get("members", []) if m.get("role") == "outer" and m.get("geometry")]
            polys = []
            for m in outers:
                pts = [(p["lon"], p["lat"]) for p in m["geometry"]]
                if len(pts) > 3 and pts[0] == pts[-1]:
                    polys.append(Polygon(pts))
            if polys:
                g = MultiPolygon(polys) if len(polys) > 1 else polys[0]
        if g is None or g.is_empty:
            continue
        geoms.append(g)
        rows.append({"osm_id": f'{el["type"][0]}{el["id"]}', **(el.get("tags") or {})})
    if not geoms:
        raise ToolError("OpenStreetMap has nothing of that kind in the map view")
    gdf = gpd.GeoDataFrame(rows, geometry=geoms, crs="EPSG:4326")
    # keep the tags most features have, so the table stays readable
    counts = gdf.drop(columns="geometry").notna().sum()
    keep = ["osm_id"] + [c for c in counts.sort_values(ascending=False).index if c != "osm_id"][:40]
    gdf = gdf[keep + ["geometry"]]
    gdf.geometry = gdf.geometry.make_valid()
    # one geometry type per layer: the most common one
    kinds = gdf.geom_type.str.replace("Multi", "")
    top = kinds.value_counts().index[0]
    gdf = gdf[kinds == top]
    label = tag or OSM_PRESETS[preset]["label"]
    l = ws.write_vector(gdf, name or f"OSM {label}", ctx=ctx)
    l.attribution = OSM_CREDIT
    return {"layer": l, "count": len(gdf), "summary": f"{len(gdf)} {label.lower()} from OpenStreetMap"}


# ------------------------------------------------------------------ boundaries
def boundaries(ws, iso3: str, level: int = 0, ctx=None):
    import geopandas as gpd
    iso3 = (iso3 or "").strip().upper()
    if not re.fullmatch(r"[A-Z]{3}", iso3):
        raise ToolError("Enter a three-letter country code, such as USA, MEX or FRA")
    meta = _get(f"https://www.geoboundaries.org/api/current/gbOpen/{iso3}/ADM{int(level)}/")
    if isinstance(meta, list):
        meta = meta[0] if meta else {}
    url = meta.get("simplifiedGeometryGeoJSON") or meta.get("gjDownloadURL")
    if not url:
        raise ToolError(f"geoBoundaries has no level {level} boundaries for {iso3}")
    raw = _get(url, timeout=180, raw=True)
    gdf = gpd.read_file(__import__("io").BytesIO(raw))
    gdf = gdf.set_crs(4326) if gdf.crs is None else gdf
    l = ws.write_vector(gdf, f"{meta.get('boundaryName') or iso3} ADM{level}", ctx=ctx)
    l.attribution = f"geoBoundaries ({meta.get('boundaryLicense') or 'open license'}), {meta.get('boundarySource') or 'www.geoboundaries.org'}".replace(", ,", ",")
    return {"layer": l, "count": len(gdf), "summary": f"{len(gdf)} boundaries for {meta.get('boundaryName') or iso3} (geoBoundaries, {meta.get('boundaryLicense') or 'open license'})"}


# ------------------------------------------------------------------ elevation
def _cop_tiles(bbox):
    w, s, e, n = bbox
    out = []
    for lat in range(math.floor(s), math.ceil(n)):
        for lon in range(math.floor(w), math.ceil(e)):
            ns = f"N{lat:02d}" if lat >= 0 else f"S{-lat:02d}"
            ew = f"E{lon:03d}" if lon >= 0 else f"W{-lon:03d}"
            nm = f"Copernicus_DSM_COG_10_{ns}_00_{ew}_00_DEM"
            out.append(f"/vsicurl/https://copernicus-dem-30m.s3.amazonaws.com/{nm}/{nm}.tif")
    return out


def elevation(ws, bbox, name: str = "Elevation (Copernicus 30 m)", ctx=None):
    """Copernicus GLO-30 DEM cropped to the view, saved as a GeoTIFF in the project's results."""
    from osgeo import gdal
    w, s, e, n = [float(v) for v in bbox]
    if (e - w) * (n - s) > 4:
        raise ToolError("Zoom in to an area under about 2 × 2 degrees for elevation")
    gdal.UseExceptions()
    gdal.SetConfigOption("GDAL_DISABLE_READDIR_ON_OPEN", "EMPTY_DIR")
    srcs = []
    for t in _cop_tiles((w, s, e, n)):
        try:
            if gdal.Open(t) is not None:
                srcs.append(t)
        except Exception:  # noqa: BLE001
            pass  # ocean tiles don't exist
    if not srcs:
        raise ToolError("No Copernicus elevation covers this area (open ocean?)")
    if ctx:
        ctx.progress(40, "Downloading elevation")
    out = ws.raster_out(name)
    gdal.Warp(out, srcs, outputBounds=(w, s, e, n), dstSRS="EPSG:4326", format="GTiff",
              creationOptions=["COMPRESS=DEFLATE", "TILED=YES", "PREDICTOR=3"], multithread=True)
    l = ws.add_raster_output(out, name, ctx=ctx)
    l.attribution = COPERNICUS_DEM_CREDIT
    return {"layer": l, "summary": f"Elevation from Copernicus GLO-30 for the view ({len(srcs)} tile{'s' if len(srcs) > 1 else ''})"}


# ------------------------------------------------------------------ Overture
OVERTURE_THEMES = {
    "buildings": ("buildings", "building"), "places": ("places", "place"), "roads": ("transportation", "segment"),
    "addresses": ("addresses", "address"), "land use": ("base", "land_use"), "water": ("base", "water"),
    "divisions": ("divisions", "division_area"),
}


def overture_release() -> str:
    from osgeo import gdal
    gdal.SetConfigOption("AWS_NO_SIGN_REQUEST", "YES")
    gdal.SetConfigOption("AWS_REGION", "us-west-2")
    rel = gdal.ReadDir("/vsis3/overturemaps-us-west-2/release/") or []
    rel = sorted(r for r in rel if re.match(r"\d{4}-\d{2}-\d{2}", r))
    if not rel:
        raise ToolError("Can't list Overture Maps releases. Check the internet connection.")
    return rel[-1]


def overture_fetch(ws, bbox, theme: str = "buildings", ctx=None):
    import geopandas as gpd
    from osgeo import gdal, ogr
    if theme not in OVERTURE_THEMES:
        raise ToolError("Choose an Overture theme")
    w, s, e, n = [float(v) for v in bbox]
    km2 = abs(e - w) * 111 * math.cos(math.radians((s + n) / 2)) * abs(n - s) * 111
    if km2 > 100:
        raise ToolError(f"The view covers {km2:,.0f} km². Zoom in to under 100 km² for Overture data.")
    rel = overture_release()
    th, ty = OVERTURE_THEMES[theme]
    gdal.UseExceptions()
    path = f"PARQUET:/vsis3/overturemaps-us-west-2/release/{rel}/theme={th}/type={ty}/"
    if ctx:
        ctx.progress(20, f"Reading Overture {theme} ({rel})")
    ds = gdal.OpenEx(path, gdal.OF_VECTOR)
    lyr = ds.GetLayer(0)
    lyr.SetSpatialFilterRect(w, s, e, n)
    drv = ogr.GetDriverByName("Memory") or ogr.GetDriverByName("MEM")
    mem = drv.CreateDataSource("ov")
    mem.CopyLayer(lyr, "ov")
    ml = mem.GetLayer(0)
    feats = []
    for f in ml:
        d = f.items()
        g = f.GetGeometryRef()
        if g is None:
            continue
        d = {k: (json.dumps(v) if isinstance(v, (dict, list)) else v) for k, v in d.items()}
        d["geometry"] = __import__("shapely").from_wkb(bytes(g.ExportToWkb()))
        feats.append(d)
    if not feats:
        raise ToolError(f"Overture has no {theme} in the view")
    gdf = gpd.GeoDataFrame(feats, geometry="geometry", crs="EPSG:4326")
    for c in ("names", "sources", "categories", "bbox"):
        if c in gdf and c != "names":
            gdf = gdf.drop(columns=c)
    if "names" in gdf:
        gdf["name"] = gdf["names"].map(lambda v: (json.loads(v) or {}).get("primary") if isinstance(v, str) and v.startswith("{") else None)
        gdf = gdf.drop(columns="names")
    l = ws.write_vector(gdf, f"Overture {theme}", ctx=ctx)
    l.attribution = OVERTURE_CREDIT.get(theme, "© Overture Maps Foundation, © OpenStreetMap contributors (ODbL)")
    return {"layer": l, "count": len(gdf), "summary": f"{len(gdf)} Overture {theme} (release {rel}, ODbL/CDLA)"}
