"""ArcGIS REST services: browse a services directory, download feature layers,
and show map or image services as live map images.

Public services only: nothing here stores a token or password.
"""
from __future__ import annotations

import json
import os
import tempfile
import urllib.parse
import urllib.request

from .registry import ToolError

UA = "GIS Pro desktop"
MAX_FEATURES = 250_000
WEB_MERC = {102100, 102113, 3857, 900913}


def _clean(url: str) -> str:
    url = (url or "").strip()
    if not url:
        raise ToolError("Enter the URL of an ArcGIS REST service")
    if not url.lower().startswith(("http://", "https://")):
        url = "https://" + url
    p = urllib.parse.urlsplit(url)
    return urllib.parse.urlunsplit((p.scheme, p.netloc, p.path.rstrip("/"), "", ""))


def _get(url: str, params: dict | None = None, timeout: int = 30) -> dict:
    q = {"f": "json", **(params or {})}
    full = url + ("&" if "?" in url else "?") + urllib.parse.urlencode(q)
    req = urllib.request.Request(full, headers={"User-Agent": UA, "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            body = r.read()
    except Exception as e:  # noqa: BLE001
        raise ToolError(f"Could not reach {urllib.parse.urlsplit(url).netloc}: {e}")
    try:
        j = json.loads(body)
    except ValueError:
        raise ToolError("That URL did not answer with ArcGIS REST JSON")
    if isinstance(j, dict) and "error" in j:
        e = j["error"] or {}
        msg = e.get("message") or "error"
        if e.get("code") in (498, 499) or "token" in msg.lower():
            msg = "This service needs a sign-in. Only public services can be added for now."
        raise ToolError(f"The service answered: {msg}")
    return j


def _extent4326(ext: dict | None):
    if not ext or ext.get("xmin") is None:
        return None
    sr = ext.get("spatialReference") or {}
    wkid = sr.get("latestWkid") or sr.get("wkid")
    try:
        from pyproj import CRS, Transformer
        crs = CRS.from_epsg(3857 if wkid in WEB_MERC else int(wkid)) if wkid else CRS.from_wkt(sr["wkt"])
        t = Transformer.from_crs(crs, "EPSG:4326", always_xy=True)
        b = t.transform_bounds(ext["xmin"], ext["ymin"], ext["xmax"], ext["ymax"])
    except Exception:  # noqa: BLE001
        return None
    b = [max(-180, b[0]), max(-85, b[1]), min(180, b[2]), min(85, b[3])]
    return b if b[0] < b[2] and b[1] < b[3] else None


GEOM = {"esriGeometryPoint": "point", "esriGeometryMultipoint": "point", "esriGeometryPolyline": "line",
        "esriGeometryPolygon": "polygon", "esriGeometryEnvelope": "polygon"}


def _kind_of(url: str, j: dict) -> str:
    tail = url.rsplit("/", 2)
    if "folders" in j or ("services" in j and "layers" not in j):
        return "directory"
    if url.endswith("/ImageServer") or j.get("serviceDataType", "").startswith("esriImageService"):
        return "image"
    if url.endswith(("/MapServer", "/FeatureServer")) or "layers" in j:
        return "service"
    if tail[-1].isdigit():
        return "layer"
    return "service"


def describe(url: str) -> dict:
    """What lives at this URL: a directory of services, a service, or one layer."""
    url = _clean(url)
    j = _get(url)
    kind = _kind_of(url, j)
    if kind == "directory":
        base = url
        root = url.split("/rest/services")[0] + "/rest/services" if "/rest/services" in url else url
        items = [{"type": "folder", "name": f.split("/")[-1], "url": f"{root}/{f}"} for f in j.get("folders", [])]
        for s in j.get("services", []):
            t = s.get("type", "")
            if t not in ("MapServer", "FeatureServer", "ImageServer"):
                continue
            items.append({"type": t, "name": s["name"].split("/")[-1], "url": f"{root}/{s['name']}/{t}"})
        return {"kind": "directory", "url": base, "name": "All services" if url.endswith("/rest/services") else url.rsplit("/", 1)[-1], "items": items}
    if kind == "image":
        return {"kind": "image", "url": url, "name": j.get("name") or url.split("/")[-2],
                "description": (j.get("description") or "")[:300], "extent": _extent4326(j.get("fullExtent") or j.get("extent"))}
    if kind == "layer":
        return {"kind": "layer", "url": url, **_layer_info(url, j)}
    is_map = url.endswith("/MapServer")
    layers = []
    for l in j.get("layers", []) + [dict(t, _table=True) for t in j.get("tables", [])]:
        if l.get("subLayerIds"):
            layers.append({"id": l["id"], "name": l["name"], "group": True})
            continue
        g = GEOM.get(l.get("geometryType") or "")
        layers.append({"id": l["id"], "name": l["name"], "url": f"{url}/{l['id']}",
                       "geometry": g or ("table" if l.get("_table") else None), "parent": l.get("parentLayerId", -1)})
    ti = j.get("tileInfo") or {}
    wkid = (ti.get("spatialReference") or {}).get("latestWkid") or (ti.get("spatialReference") or {}).get("wkid")
    return {"kind": "service", "type": "MapServer" if is_map else "FeatureServer", "url": url,
            "name": j.get("mapName") or j.get("documentInfo", {}).get("Title") or url.split("/")[-2],
            "description": (j.get("serviceDescription") or j.get("description") or "")[:300],
            "cached": bool(is_map and j.get("singleFusedMapCache") and wkid in WEB_MERC),
            "can_query": "Query" in (j.get("capabilities") or "Query"),
            "extent": _extent4326(j.get("fullExtent") or j.get("initialExtent")), "layers": layers}


def _layer_info(url: str, j: dict) -> dict:
    return {"name": j.get("name") or url.rsplit("/", 1)[-1], "geometry": GEOM.get(j.get("geometryType") or "") or "table",
            "max_records": j.get("maxRecordCount") or 1000, "extent": _extent4326(j.get("extent")),
            "can_query": "Query" in (j.get("capabilities") or "Query")}


def download_layer(url: str, where: str = "1=1"):
    """All features of a feature or map service layer, as a GeoDataFrame in EPSG:4326."""
    import geopandas as gpd
    import pandas as pd
    url = _clean(url)
    info = _layer_info(url, _get(url))
    if not info["can_query"]:
        raise ToolError("This layer does not allow queries, so its features can't be downloaded. Add the service as a map image instead.")
    ids = _get(url + "/query", {"where": where, "returnIdsOnly": "true"}).get("objectIds") or []
    if not ids:
        raise ToolError(f"{info['name']} has no features to add")
    ids = sorted(ids)
    truncated = len(ids) > MAX_FEATURES
    ids = ids[:MAX_FEATURES]
    step = max(1, min(int(info["max_records"]), 2000))
    frames = []
    tmp = tempfile.mkdtemp(prefix="gispro_rest_")
    try:
        for i in range(0, len(ids), step):
            chunk = ids[i:i + step]
            page = _get(url + "/query", {"objectIds": ",".join(map(str, chunk)), "outFields": "*",
                                         "outSR": "4326", "returnGeometry": "true"}, timeout=120)
            path = os.path.join(tmp, f"p{i}.json")
            with open(path, "w", encoding="utf-8") as f:
                json.dump(page, f)
            g = gpd.read_file(path)
            frames.append(g)
    finally:
        for f in os.listdir(tmp):
            os.remove(os.path.join(tmp, f))
        os.rmdir(tmp)
    gdf = pd.concat(frames, ignore_index=True)
    gdf = gdf.rename(columns={c: c.rsplit(".", 1)[-1] for c in gdf.columns if c != "geometry" and "." in c})
    gdf = gdf.loc[:, ~gdf.columns.duplicated()]
    gdf = gpd.GeoDataFrame(gdf, geometry="geometry", crs="EPSG:4326") if "geometry" in gdf else gdf
    return gdf, info, truncated


def image_url(url: str, layers: list[int] | None = None) -> str:
    """A tile template MapLibre can draw for a map or image service."""
    url = _clean(url)
    bbox = "bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=256,256&dpi=96"
    if url.endswith("/ImageServer"):
        return f"{url}/exportImage?{bbox}&format=png&f=image"
    show = f"&layers=show:{','.join(map(str, layers))}" if layers else ""
    return f"{url}/export?{bbox}&format=png32&transparent=true{show}&f=image"
