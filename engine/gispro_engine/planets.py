# SPDX-License-Identifier: Apache-2.0
"""Basemaps for other worlds.

Mars and the Moon have Web Mercator tiles (OpenPlanetaryMap) the map draws directly. NASA Trek and
USGS Astrogeology serve the other bodies in simple cylindrical (plate carrée) tiles or WMS, which
MapLibre can't draw, so the engine reprojects them into Web Mercator tiles on request. Map tiles are
cached under ~/.gispro/cache/worlds so a body you've looked at works offline.
"""
from __future__ import annotations

import base64
import hashlib
import io
import math
import threading
import urllib.parse
import urllib.request
from collections import OrderedDict

import numpy as np

from .registry import ToolError

UA = "GIS Pro (desktop GIS)"
TREK = "https://trek.nasa.gov/tiles/{body}/EQ/{layer}/1.0.0/default/default028mm/{z}/{row}/{col}.{ext}"
USGS_WMS = "https://planetarymaps.usgs.gov/cgi-bin/mapserv?map=/maps/{body}/{body}_simp_cyl.map"

# Each basemap: XYZ tiles (drawn directly), or "trek"/"wms" sources the engine reprojects.
SOURCES: dict[str, dict] = {
    "mars-opm": {"body": "Mars", "name": "Mars", "xyz": "https://cartocdn-gusc.global.ssl.fastly.net/opmbuilder/api/v1/map/named/opm-mars-basemap-v0-2/all/{z}/{x}/{y}.png",
                 "attribution": "OpenPlanetaryMap, NASA/JPL/USGS", "maxzoom": 9, "bg": "#c1643c"},
    "mars-viking": {"body": "Mars", "name": "Viking color", "xyz": "https://s3-eu-west-1.amazonaws.com/whereonmars.cartodb.net/viking_mdim21_global/{z}/{x}/{y}.png",
                    "attribution": "NASA/USGS Viking MDIM 2.1, OpenPlanetaryMap", "maxzoom": 7, "bg": "#9a6b4b"},
    "mars-mola": {"body": "Mars", "name": "Elevation (MOLA)", "xyz": "https://s3-eu-west-1.amazonaws.com/whereonmars.cartodb.net/mola-color/{z}/{x}/{y}.png",
                  "attribution": "NASA/JPL/GSFC MOLA, OpenPlanetaryMap", "maxzoom": 6, "bg": "#4a6b9a"},
    "moon-opm": {"body": "Moon", "name": "Moon", "xyz": "https://cartocdn-gusc.global.ssl.fastly.net/opmbuilder/api/v1/map/named/opm-moon-basemap-v0-1/all/{z}/{x}/{y}.png",
                 "attribution": "OpenPlanetaryMap, NASA/GSFC/ASU LRO", "maxzoom": 8, "bg": "#5d5d5d"},
    "moon-wac": {"body": "Moon", "name": "LRO WAC mosaic", "trek": ("Moon", "LRO_WAC_Mosaic_Global_303ppd_v02"), "maxlevel": 7,
                 "attribution": "NASA/GSFC/ASU LRO WAC, NASA Trek", "bg": "#707070"},
    "mercury-mdis": {"body": "Mercury", "name": "Mercury", "trek": ("Mercury", "Mercury_MESSENGER_MDIS_Basemap_EnhancedColor_Mosaic_Global_665m"), "maxlevel": 5,
                     "attribution": "NASA/JHUAPL/CIW MESSENGER, NASA Trek", "bg": "#6f6a64"},
    "venus-magellan": {"body": "Venus", "name": "Venus (radar)", "trek": ("Venus", "Venus_Magellan_C3-MDIR_Global_Mosaic_2025m"), "ext": "png", "maxlevel": 4,
                       "attribution": "NASA/JPL Magellan, NASA Trek", "bg": "#a47b3d"},
    "ceres-dawn": {"body": "Ceres", "name": "Ceres", "trek": ("Ceres", "Ceres_Dawn_FC_HAMO_ClrShade_DLR_Global_60ppd_Oct2016"), "maxlevel": 5,
                   "attribution": "NASA/JPL-Caltech/UCLA/MPS/DLR/IDA Dawn, NASA Trek", "bg": "#555"},
    "vesta-dawn": {"body": "Vesta", "name": "Vesta", "trek": ("Vesta", "Vesta_Dawn_FC_HAMO_Mosaic_Global_74ppd"), "maxlevel": 5,
                   "attribution": "NASA/JPL-Caltech/UCLA/MPS/DLR/IDA Dawn, NASA Trek", "bg": "#555"},
    "io-ssi": {"body": "Io", "name": "Io", "trek": ("Io", "Io_GalileoSSI_Voyager_Global_Mosaic_1km"), "ext": "png", "maxlevel": 5,
               "attribution": "NASA/JPL Galileo and Voyager, USGS, NASA Trek", "bg": "#b9a24c"},
    "europa-ssi": {"body": "Europa", "name": "Europa", "trek": ("Europa", "Europa_Voyager_GalileoSSI_global_mosaic_500m"), "ext": "png", "maxlevel": 5,
                   "attribution": "NASA/JPL Galileo and Voyager, USGS, NASA Trek", "bg": "#a89a86"},
    "ganymede-ssi": {"body": "Ganymede", "name": "Ganymede", "trek": ("Ganymede", "Ganymede_Voyager_GalileoSSI_global_mosaic_1km"), "ext": "png", "maxlevel": 5,
                     "attribution": "NASA/JPL Galileo and Voyager, USGS, NASA Trek", "bg": "#776f66"},
    "callisto-ssi": {"body": "Callisto", "name": "Callisto", "trek": ("Callisto", "Callisto_Voyager_GalileoSSI_global_mosaic_1km"), "ext": "png", "maxlevel": 5,
                     "attribution": "NASA/JPL Galileo and Voyager, USGS, NASA Trek", "bg": "#5b544c"},
    "titan-iss": {"body": "Titan", "name": "Titan", "trek": ("Titan", "Titan_ISS_P19658_Mosaic_Global_4km"), "ext": "png", "maxlevel": 4,
                  "attribution": "NASA/JPL/Space Science Institute Cassini, NASA Trek", "bg": "#8b6a3e"},
    "enceladus-iss": {"body": "Enceladus", "name": "Enceladus", "trek": ("Enceladus", "Enceladus_Cassini_ISS_Global_Mosaic_100m_HPF"), "ext": "png", "maxlevel": 6,
                      "attribution": "NASA/JPL/Space Science Institute Cassini, NASA Trek", "bg": "#c9cdd1"},
    "pluto-nh": {"body": "Pluto", "name": "Pluto", "wms": ("pluto", "NEWHORIZONS_PLUTO_MOSAIC"),
                 "attribution": "NASA/JHUAPL/SwRI New Horizons, USGS Astrogeology", "bg": "#8a7663"},
}


def listing() -> list[dict]:
    out = []
    for k, s in SOURCES.items():
        out.append({"id": k, "body": s["body"], "name": s["name"], "attribution": s["attribution"], "bg": s["bg"],
                    "tiles": s["xyz"] if "xyz" in s else f"gispro://planet/{k}/{{z}}/{{x}}/{{y}}",
                    "maxzoom": s.get("maxzoom") or (s.get("maxlevel", 5) + 2)})
    return out


def default_for(body: str) -> str:
    return next((k for k, s in SOURCES.items() if s["body"] == body), "")


# ------------------------------------------------------------------ fetching and caching
_mem: OrderedDict[str, np.ndarray | None] = OrderedDict()
_lock = threading.Lock()


def _cache_dir():
    from . import project
    d = project.CONFIG_DIR / "cache" / "worlds"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _fetch(url: str) -> bytes | None:
    key = hashlib.sha1(url.encode()).hexdigest()
    f = _cache_dir() / key[:2] / (key + ".img")
    if f.is_file():
        return f.read_bytes() or None
    try:
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=30) as r:
            b = r.read()
            if not r.headers.get_content_type().startswith("image/"):
                b = b""
    except urllib.error.HTTPError as e:
        b = b"" if e.code == 404 else None
    except (urllib.error.URLError, TimeoutError, OSError):
        return None  # offline: not cached, try again later
    if b is None:
        return None
    f.parent.mkdir(exist_ok=True)
    f.write_bytes(b)
    return b or None


def _decode(b: bytes | None) -> np.ndarray | None:
    if not b:
        return None
    from PIL import Image
    im = Image.open(io.BytesIO(b)).convert("RGBA")
    return np.asarray(im)


def _trek_tile(body: str, layer: str, z: int, row: int, col: int, ext: str = "jpg") -> np.ndarray | None:
    url = TREK.format(body=body, layer=layer, z=z, row=row, col=col, ext=ext)
    with _lock:
        if url in _mem:
            _mem.move_to_end(url)
            return _mem[url]
    a = _decode(_fetch(url))
    with _lock:
        _mem[url] = a
        while len(_mem) > 256:
            _mem.popitem(last=False)
    return a


# ------------------------------------------------------------------ reprojection
def _merc_bounds(z: int, x: int, y: int):
    n = 2 ** z
    lon0, lon1 = x / n * 360 - 180, (x + 1) / n * 360 - 180
    lat = lambda t: math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * t / n))))
    return lon0, lat(y + 1), lon1, lat(y)


def _sample_grid(z: int, x: int, y: int, size: int = 256):
    """Longitude and latitude of each output pixel's center."""
    n = 2 ** z
    px = (x + (np.arange(size) + 0.5) / size) / n
    py = (y + (np.arange(size) + 0.5) / size) / n
    lon = px * 360 - 180
    lat = np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * py))))
    return lon, lat


def _png(a: np.ndarray) -> bytes:
    from PIL import Image
    buf = io.BytesIO()
    Image.fromarray(a, "RGBA").save(buf, "PNG", optimize=False)
    return buf.getvalue()


def _from_trek(src: dict, z: int, x: int, y: int) -> np.ndarray:
    body, layer = src["trek"]
    lon, lat = _sample_grid(z, x, y)
    span = 360 / 2 ** z * max(0.05, math.cos(math.radians(min(85.0, float(np.abs(lat).min())))))  # degrees per tile, nearer the poles finer
    L = max(0, min(src.get("maxlevel", 5), math.ceil(math.log2(max(1e-9, 180 / span)))))
    deg = 180 / 2 ** L  # degrees per Trek tile
    out = np.zeros((256, 256, 4), np.uint8)
    cols = np.floor((lon + 180) / deg).astype(int)
    rows = np.floor((90 - lat) / deg).astype(int)
    for r in np.unique(rows):
        for c in np.unique(cols):
            t = _trek_tile(body, layer, L, int(r), int(c), src.get("ext", "jpg"))
            if t is None:
                continue
            h, w = t.shape[:2]
            ri = np.where(rows == r)[0]
            ci = np.where(cols == c)[0]
            py = np.clip(((90 - lat[ri]) - r * deg) / deg * h, 0, h - 1).astype(int)
            px = np.clip(((lon[ci] + 180) - c * deg) / deg * w, 0, w - 1).astype(int)
            out[np.ix_(ri, ci)] = t[np.ix_(py, px)]
    return out


def _from_wms(src: dict, z: int, x: int, y: int) -> np.ndarray:
    body, layer = src["wms"]
    w, s, e, n = _merc_bounds(z, x, y)
    hpx = 512 if z < 3 else 256
    q = urllib.parse.urlencode({"SERVICE": "WMS", "VERSION": "1.1.1", "REQUEST": "GetMap", "LAYERS": layer, "STYLES": "",
                                "SRS": "EPSG:4326", "BBOX": f"{w},{s},{e},{n}", "WIDTH": 256, "HEIGHT": hpx,
                                "FORMAT": "image/png", "TRANSPARENT": "TRUE"})
    a = _decode(_fetch(USGS_WMS.format(body=body) + "&" + q))
    out = np.zeros((256, 256, 4), np.uint8)
    if a is None:
        return out
    _, lat = _sample_grid(z, x, y)
    rows = np.clip(((n - lat) / (n - s) * a.shape[0]).astype(int), 0, a.shape[0] - 1)
    out[:] = a[rows][:, np.clip((np.arange(256) * a.shape[1] / 256).astype(int), 0, a.shape[1] - 1)]
    return out


def tile(source: str, z: int, x: int, y: int) -> str:
    """A 256 px Web Mercator PNG tile of a reprojected planetary basemap, base64-encoded."""
    src = SOURCES.get(source)
    if not src or "xyz" in src:
        raise ToolError(f"No reprojected basemap named {source}")
    a = _from_trek(src, z, x, y) if "trek" in src else _from_wms(src, z, x, y)
    return base64.b64encode(_png(a)).decode()
