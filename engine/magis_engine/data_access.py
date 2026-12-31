"""Reading, writing and rendering data through GDAL/OGR, pyogrio and rasterio."""
from __future__ import annotations

import io
import json
import math
import os
from pathlib import Path

import numpy as np

from .registry import ToolError

os.environ.setdefault("OGR_GEOJSON_MAX_OBJ_SIZE", "0")


def _gdal():
    from osgeo import gdal, ogr, osr
    gdal.UseExceptions()
    ogr.UseExceptions()
    osr.UseExceptions()
    return gdal, ogr, osr


# ---------------------------------------------------------- database passwords
# The workspace's connections; set by the RPC server. A connection may name an environment variable that
# holds its password: it is read only here, when the database is opened, and never stored or shown.
CONNECTIONS = lambda: []  # noqa: E731


def prep(path):
    """The string GDAL opens: a database connection gets its password from its environment variable."""
    if isinstance(path, str) and path.startswith(("PG:", "MSSQL:")):
        for c in CONNECTIONS():
            conn = c.get("connection") or ""
            if c.get("password_env") and conn and path.startswith(conn):
                from .catalog_ops import with_password
                return with_password(conn, c["password_env"]) + path[len(conn):]
    return path


def _safe(path) -> str:
    """A name for messages: never a connection string's password."""
    import re as _re
    s = str(path)
    if s.startswith(("PG:", "MSSQL:")):
        return _re.sub(r"password\s*=\s*('[^']*'|\S+)|PWD=\{[^}]*\}", "password=***", s)
    return Path(s).name

# ------------------------------------------------------------------ vectors
GEOM_KIND = {
    "Point": "point", "MultiPoint": "point", "LineString": "line", "MultiLineString": "line",
    "Polygon": "polygon", "MultiPolygon": "polygon", "LinearRing": "line",
}


def geom_kind(name: str | None) -> str | None:
    if not name:
        return None
    n = str(name).replace(" Z", "").replace(" M", "").replace("3D ", "").replace("Measured ", "")
    n = n.replace("ZM", "").strip()
    for k, v in GEOM_KIND.items():
        if n.lower() == k.lower():
            return v
    if "polygon" in n.lower():
        return "polygon"
    if "line" in n.lower() or "curve" in n.lower():
        return "line"
    if "point" in n.lower():
        return "point"
    return None


def _gdb_layers(path: str):
    """GDAL 3.13 can't open an empty file geodatabase read-only ("Permission denied"), though it opens for update.
    List a .gdb that way when the plain open fails, or None when it isn't one."""
    if not (str(path).lower().endswith(".gdb") and Path(path).is_dir()):
        return None
    gdal, ogr, _ = _gdal()
    try:
        ds = gdal.OpenEx(str(path), gdal.OF_VECTOR | gdal.OF_UPDATE, allowed_drivers=["OpenFileGDB"])
    except Exception:  # noqa: BLE001
        return None
    if ds is None:
        return None
    out = []
    for i in range(ds.GetLayerCount()):
        lyr = ds.GetLayer(i)
        out.append((lyr.GetName(), ogr.GeometryTypeToName(lyr.GetGeomType())))
    ds = None
    return out


def vector_layers(path: str) -> list[str]:
    import pyogrio
    try:
        arr = pyogrio.list_layers(prep(path))
    except Exception as e:  # noqa: BLE001
        g = _gdb_layers(path)
        if g is not None:
            return [n for n, _ in g]
        raise ToolError(f"Cannot open {_safe(path)}: {_safe(e) if str(path).startswith(('PG:', 'MSSQL:')) else e}")
    return [str(r[0]) for r in arr]


def vector_layers_typed(path: str) -> list[tuple[str, str | None]]:
    import pyogrio
    try:
        return [(str(r[0]), geom_kind(r[1])) for r in pyogrio.list_layers(prep(path))]
    except Exception:  # noqa: BLE001
        g = _gdb_layers(path)
        if g is None:
            raise
        return [(n, geom_kind(t)) for n, t in g]


def vector_meta(path: str, layer: str | None) -> dict:
    import pyogrio
    info = pyogrio.read_info(prep(path), layer=layer)
    crs = info.get("crs")
    return {
        "geometry": geom_kind(info.get("geometry_type")),
        "crs": crs,
        "count": int(info.get("features") or 0),
        "fields": [str(f) for f in info.get("fields", [])],
        "dtypes": [str(t) for t in info.get("dtypes", [])],
        "bounds": [float(b) for b in info["total_bounds"]] if info.get("total_bounds") is not None else None,
        "driver": info.get("driver"),
    }


def read_vector(path: str, layer: str | None):
    import geopandas as gpd
    import pyogrio
    try:
        gdf = pyogrio.read_dataframe(prep(path), layer=layer, fid_as_index=True)
    except Exception as e:  # noqa: BLE001
        raise ToolError(f"Cannot read {_safe(path)}{'|' + layer if layer else ''}: {e}")
    if "geometry" not in getattr(gdf, "columns", []):
        gdf = gpd.GeoDataFrame(gdf, geometry=gpd.GeoSeries([None] * len(gdf), index=gdf.index))
    if not isinstance(gdf, gpd.GeoDataFrame):
        gdf = gpd.GeoDataFrame(gdf)
    gdf.index.name = "fid"
    return gdf


def driver_for(path: str) -> str:
    ext = Path(path).suffix.lower()
    return {".gpkg": "GPKG", ".shp": "ESRI Shapefile", ".geojson": "GeoJSON", ".json": "GeoJSON",
            ".gdb": "OpenFileGDB", ".fgb": "FlatGeobuf", ".parquet": "Parquet", ".geoparquet": "Parquet",
            ".csv": "CSV", ".kml": "KML", ".gpx": "GPX"}.get(ext, "GPKG")


def write_vector(gdf, path: str, layer: str | None, mode: str = "w", **opts) -> None:
    import pyogrio
    g = gdf.copy()
    g = g.reset_index(drop=True)
    for c in g.columns:
        if c != g.geometry.name and g[c].dtype == object:
            g[c] = g[c].map(lambda v: v if v is None or isinstance(v, (str, int, float, bool)) else str(v))
    drv = driver_for(path)
    kw = {}
    if drv == "GPKG":
        kw["layer"] = layer
    elif drv == "OpenFileGDB":
        kw["layer"] = layer
    if mode == "a":
        kw["append"] = True
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    if drv == "OpenFileGDB" and Path(path).is_dir():
        return _write_into_gdb(g, path, layer, mode, opts)
    try:
        pyogrio.write_dataframe(g, path, driver=drv, promote_to_multi=None, **kw, **opts)
    except Exception as e:  # noqa: BLE001
        raise ToolError(f"Cannot write {Path(path).name}: {e}")


def _write_into_gdb(g, path: str, layer: str | None, mode: str, opts: dict) -> None:
    """Add a layer to an existing file geodatabase: pyogrio can only create one, so write a GeoPackage and translate it."""
    import shutil
    import tempfile
    import pyogrio
    gdal, _, _ = _gdal()
    tmp = Path(tempfile.mkdtemp(prefix="magis_gdb_")) / "t.gpkg"
    try:
        pyogrio.write_dataframe(g, str(tmp), layer="t", driver="GPKG", promote_to_multi=None)
        r = gdal.VectorTranslate(str(path), str(tmp), format="OpenFileGDB", layers=["t"], layerName=layer,
                                 accessMode="append" if mode == "a" else "update",
                                 layerCreationOptions=None if mode == "a" else ["TARGET_ARCGIS_VERSION=ARCGIS_PRO_3_2_OR_LATER"])
        if r is None:
            raise ToolError(f"Cannot write {Path(path).name}")
        r = None
    except ToolError:
        raise
    except Exception as e:  # noqa: BLE001
        raise ToolError(f"Cannot write {Path(path).name}: {e}")
    finally:
        shutil.rmtree(tmp.parent, ignore_errors=True)


def write_table(df, path: str, layer: str) -> None:
    import geopandas as gpd
    import pyogrio
    g = gpd.GeoDataFrame(df.reset_index(drop=True).copy())
    if driver_for(path) == "OpenFileGDB" and Path(path).is_dir():
        return _write_into_gdb(g, path, layer, "w", {})
    pyogrio.write_dataframe(g, path, layer=layer, driver=driver_for(path))


def delete_gpkg_layer(path: str, layer: str) -> None:
    gdal, ogr, _ = _gdal()
    if not os.path.exists(path):
        return
    ds = ogr.Open(path, 1)
    if ds is None:
        return
    for i in range(ds.GetLayerCount()):
        if ds.GetLayerByIndex(i).GetName() == layer:
            ds.DeleteLayer(i)
            break
    ds = None


def display_crs(crs) -> str:
    """Lon/lat the map draws in: WGS 84 on Earth, the body's own geographic system on the Moon, Mars..."""
    from .crs_catalog import display_crs as dc
    return dc(crs) if crs is not None else "EPSG:4326"


def to_display(gdf):
    if gdf.crs is None:
        return gdf
    d = display_crs(gdf.crs)
    return gdf if gdf.crs.equals(d) else gdf.to_crs(d)


def display_bounds(crs, bounds):
    from rasterio.warp import transform_bounds
    return transform_bounds(crs, display_crs(crs), *bounds, densify_pts=21)


def web_crs(crs):
    """(web mercator CRS on the raster's own body, scale from Earth tile meters)."""
    from .crs_catalog import body_of_crs, BODIES
    b = body_of_crs(crs)
    if b == "Earth":
        return "EPSG:3857", 1.0
    r = BODIES[b]["radius"]
    try:
        from pyproj import CRS
        r = CRS.from_user_input(crs).ellipsoid.semi_major_metre or r
    except Exception:  # noqa: BLE001
        pass
    return f"+proj=merc +R={r} +units=m +no_defs", r / 6378137.0


def to_geojson(gdf, max_features: int = 200000) -> dict:
    """FeatureCollection in lon/lat (WGS 84, or the body's own) with each feature's fid in __fid."""
    gdf = to_display(gdf)
    g = gdf.head(max_features).copy()
    g["__fid"] = g.index.astype("int64")
    for c in g.columns:
        if c == g.geometry.name:
            continue
        if str(g[c].dtype).startswith("datetime"):
            g[c] = g[c].astype(str)
    return json.loads(g.to_json(na="null", drop_id=True, default=str))


def default_vector_style(geom: str | None, n: int) -> dict:
    from .workspace import PALETTE
    c = PALETTE[n % len(PALETTE)]
    if geom == "polygon":
        return {"type": "single", "fill": c, "stroke": "#ffffff", "width": 1.5, "fill_opacity": 0.55}
    if geom == "line":
        return {"type": "single", "stroke": c, "width": 2.5}
    if geom == "point":
        return {"type": "single", "fill": c, "stroke": "#ffffff", "radius": 5}
    return {"type": "table"}


# ------------------------------------------------------------------- rasters
def raster_info(path: str) -> dict:
    import rasterio
    try:
        with rasterio.open(path) as src:
            crs = src.crs.to_string() if src.crs else None
            bounds = list(src.bounds) if src.crs else None
            stats = []
            for b in range(1, min(src.count, 4) + 1):
                stats.append(band_stats(src, b))
            return {
                "crs": crs, "width": src.width, "height": src.height, "count": src.count,
                "dtype": src.dtypes[0], "res": list(src.res), "bounds": bounds, "nodata": src.nodata,
                "stats": stats, "driver": src.driver,
                "overviews": src.overviews(1) if src.count else [],
                "colorinterp": [ci.name for ci in src.colorinterp],
            }
    except Exception as e:  # noqa: BLE001
        raise ToolError(f"Cannot open raster {Path(path).name}: {e}")


def band_stats(src, b: int) -> dict:
    step = max(1, int(max(src.width, src.height) / 1024))
    arr = src.read(b, out_shape=(max(1, src.height // step), max(1, src.width // step)), masked=True)
    a = arr.compressed().astype("float64")
    a = a[np.isfinite(a)]
    if a.size == 0:
        return {"min": 0, "max": 1, "mean": 0, "std": 0}
    return {"min": float(a.min()), "max": float(a.max()), "mean": float(a.mean()), "std": float(a.std()),
            "p2": float(np.percentile(a, 2)), "p98": float(np.percentile(a, 98))}


def default_raster_style(info: dict) -> dict:
    if info["count"] >= 3 and info["dtype"] == "uint8":
        return {"type": "rgb", "bands": [1, 2, 3]}
    s = info["stats"][0] if info["stats"] else {"min": 0, "max": 1}
    if info["dtype"] in ("uint8", "int16", "int32", "uint16") and s.get("max", 0) - s.get("min", 0) <= 12:
        return {"type": "unique", "band": 1, "min": s["min"], "max": s["max"], "ramp": "categorical"}
    return {"type": "stretch", "band": 1, "min": s.get("p2", s["min"]), "max": s.get("p98", s["max"]),
            "ramp": "terrain", "hillshade": False}


RAMPS = {
    "terrain": ["#2d6a4f", "#74c69d", "#e9c46a", "#f4a261", "#bc6c25", "#ffffff"],
    "gray": ["#000000", "#ffffff"],
    "viridis": ["#440154", "#3b528b", "#21918c", "#5ec962", "#fde725"],
    "magma": ["#000004", "#51127c", "#b73779", "#fc8961", "#fcfdbf"],
    "blues": ["#f7fbff", "#c6dbef", "#6baed6", "#2171b5", "#08306b"],
    "greens": ["#f7fcf5", "#c7e9c0", "#74c476", "#238b45", "#00441b"],
    "red-green": ["#d7191c", "#fdae61", "#ffffbf", "#a6d96a", "#1a9641"],
    "slope": ["#38a800", "#d1ff73", "#ffff00", "#ff9900", "#ff0000"],
    "spectral": ["#9e0142", "#f46d43", "#fee08b", "#abdda4", "#3288bd"],
    "inferno": ["#000004", "#57106e", "#bc3754", "#f98e09", "#fcffa4"],
    "cividis": ["#00204d", "#414d6b", "#7c7b78", "#bcae6e", "#ffea46"],
    "plasma": ["#0d0887", "#7e03a8", "#cc4778", "#f89540", "#f0f921"],
    "turbo": ["#30123b", "#4686fb", "#1ae4b6", "#a4fc3c", "#fbb938", "#e4460a", "#7a0403"],
    "mako": ["#0b0405", "#3e356b", "#357ba2", "#49c1ad", "#def5e5"],
    "ice": ["#ffffff", "#d6ecf5", "#8ccbe6", "#3f8fc7", "#1d3f8a"],
    "hypsometric": ["#5a8f4e", "#a8c682", "#e8e0a6", "#d8a86b", "#a8714a", "#d9d4cf", "#ffffff"],
    "brown-teal": ["#a6611a", "#dfc27d", "#f5f5f5", "#80cdc1", "#018571"],
    "purple-orange": ["#5e3c99", "#b2abd2", "#f7f7f7", "#fdb863", "#e66101"],
    "mars": ["#3b1d10", "#7a3b1d", "#b5652e", "#d9a066", "#f2dcb8"],
    "bathymetry": ["#08306b", "#2171b5", "#6baed6", "#c6dbef", "#f7fbff"],
    "aspect": ["#ff0000", "#ffa500", "#ffff00", "#00ff00", "#00ffff", "#0000ff", "#ff00ff", "#ff0000"],
    "categorical": ["#1f77b4", "#ff7f0e", "#2ca02c", "#d62728", "#9467bd", "#8c564b", "#e377c2",
                    "#7f7f7f", "#bcbd22", "#17becf", "#aec7e8", "#ffbb78"],
}


def _clear(c) -> bool:
    """A color that draws nothing: "transparent", "none" or a hex with zero alpha."""
    s = str(c or "").strip().lower()
    return s in ("transparent", "none", "") or (s.startswith("#") and len(s) == 9 and s[7:] == "00")


def _hex(c: str) -> tuple[int, int, int]:
    if _clear(c):
        return 0, 0, 0
    c = c.lstrip("#")
    return int(c[0:2], 16), int(c[2:4], 16), int(c[4:6], 16)


def ramp_lut(name: str, n: int = 256, invert: bool = False) -> np.ndarray:
    cs = list(name) if isinstance(name, (list, tuple)) else RAMPS.get(name, RAMPS["terrain"])
    stops = np.array([_hex(c) for c in (cs[::-1] if invert else cs)], dtype="float64")
    if name == "categorical":
        return np.array([stops[i % len(stops)] for i in range(n)], dtype="uint8")
    xs = np.linspace(0, 1, len(stops))
    t = np.linspace(0, 1, n)
    return np.stack([np.interp(t, xs, stops[:, k]) for k in range(3)], axis=1).astype("uint8")


def hillshade_array(z: np.ndarray, cell: float, az: float = 315, alt: float = 45, zf: float = 1.0) -> np.ndarray:
    zz = np.where(np.isfinite(z), z, np.nanmean(z) if np.isfinite(z).any() else 0)
    dy, dx = np.gradient(zz * zf, cell)
    slope = np.pi / 2 - np.arctan(np.hypot(dx, dy))
    aspect = np.arctan2(-dx, dy)
    a, al = np.radians(360 - az + 90), np.radians(alt)
    hs = np.sin(al) * np.sin(slope) + np.cos(al) * np.cos(slope) * np.cos(a - aspect)
    return np.clip(hs, 0, 1)


def colorize(src_arrays: list[np.ndarray], style: dict, valid: np.ndarray, cell: float = 1.0) -> np.ndarray:
    """Return an RGBA uint8 image for already-read band arrays."""
    h, w = valid.shape
    rgba = np.zeros((h, w, 4), dtype="uint8")
    t = style.get("type", "stretch")
    clear = np.zeros(valid.shape, dtype=bool)  # classes drawn as transparent
    if t == "rgb":
        for k in range(3):
            a = src_arrays[min(k, len(src_arrays) - 1)].astype("float64")
            lo, hi = style.get("ranges", [[0, 255]] * 3)[k] if style.get("ranges") else (0, 255)
            rgba[..., k] = np.clip((a - lo) / max(hi - lo, 1e-9) * 255, 0, 255)
    elif t == "classified":
        a = src_arrays[0].astype("float64")
        breaks = [float(x) for x in style.get("breaks") or [0, 1]]
        cols = np.array([_hex(c) for c in style.get("colors") or ["#000000", "#ffffff"]], dtype="uint8")
        idx = np.clip(np.digitize(np.nan_to_num(a, nan=breaks[0]), breaks[1:-1]), 0, len(cols) - 1)
        rgb = cols[idx].astype("float64")
        for j, c in enumerate(style.get("colors") or []):
            if _clear(c):
                clear |= idx == j
        if style.get("hillshade"):
            hs = hillshade_array(a, cell, az=float(style.get("hs_azimuth", 315)), alt=float(style.get("hs_altitude", 45)), zf=float(style.get("z_factor", 1.0)))
            rgb = rgb * (0.45 + 0.55 * hs[..., None])
        rgba[..., :3] = np.clip(rgb, 0, 255)
    elif t == "unique":
        a = src_arrays[0]
        lut = ramp_lut("categorical", 256)
        colors = style.get("colors") or {}
        idx = np.nan_to_num(a, nan=0).astype("int64") % 256
        rgb = lut[idx]
        for k, c in colors.items():
            m = a == float(k)
            rgb[m] = _hex(c)
            if _clear(c):
                clear |= m
        rgba[..., :3] = rgb
    else:
        a = src_arrays[0].astype("float64")
        lo, hi = float(style.get("min", np.nanmin(a) if valid.any() else 0)), float(style.get("max", 1))
        tnorm = np.clip((a - lo) / max(hi - lo, 1e-12), 0, 1)
        if style.get("gamma") and float(style["gamma"]) != 1:
            tnorm = tnorm ** (1 / float(style["gamma"]))
        lut = ramp_lut(style.get("ramp", "terrain"), invert=bool(style.get("invert")))
        rgb = lut[np.nan_to_num(tnorm * 255, nan=0).astype("int64")].astype("float64")
        if style.get("hillshade"):
            hs = hillshade_array(a, cell, az=float(style.get("hs_azimuth", 315)), alt=float(style.get("hs_altitude", 45)), zf=float(style.get("z_factor", 1.0)))
            rgb = rgb * (0.45 + 0.55 * hs[..., None])
        rgba[..., :3] = np.clip(rgb, 0, 255)
    rgba[..., 3] = np.where(valid & ~clear, 255, 0)
    return rgba


def png_bytes(rgba: np.ndarray) -> bytes:
    from PIL import Image
    buf = io.BytesIO()
    Image.fromarray(rgba, "RGBA").save(buf, "PNG", optimize=False, compress_level=3)
    return buf.getvalue()


EMPTY_TILE: bytes | None = None


def empty_tile() -> bytes:
    global EMPTY_TILE
    if EMPTY_TILE is None:
        EMPTY_TILE = png_bytes(np.zeros((256, 256, 4), dtype="uint8"))
    return EMPTY_TILE


def tile_bounds_3857(z: int, x: int, y: int) -> tuple[float, float, float, float]:
    o = 20037508.342789244
    size = 2 * o / (2 ** z)
    minx = -o + x * size
    maxy = o - y * size
    return minx, maxy - size, minx + size, maxy


def read_tile(path: str, z: int, x: int, y: int, bands: list[int], size: int = 256,
              resampling: str = "bilinear"):
    """Reproject bands of a raster into one web-mercator tile. Returns (arrays, valid) or None."""
    import rasterio
    from rasterio.enums import Resampling
    from rasterio.transform import from_bounds
    from rasterio.warp import reproject, transform_bounds
    with rasterio.open(path) as src:
        if src.crs is None:
            return None
        wc, k = web_crs(src.crs)
        b = tuple(v * k for v in tile_bounds_3857(z, x, y))
        sb = transform_bounds(src.crs, wc, *src.bounds, densify_pts=21)
        if b[0] > sb[2] or b[2] < sb[0] or b[1] > sb[3] or b[3] < sb[1]:
            return None
        dst_t = from_bounds(*b, size, size)
        arrays = []
        valid = np.zeros((size, size), dtype=bool)
        for bi in bands:
            dst = np.full((size, size), np.nan, dtype="float32")
            reproject(source=rasterio.band(src, bi), destination=dst, dst_transform=dst_t, dst_crs=wc,
                      resampling=getattr(Resampling, resampling), src_nodata=src.nodata, dst_nodata=np.nan,
                      init_dest_nodata=True)
            arrays.append(dst)
            valid |= np.isfinite(dst)
        return arrays, valid


def render_tile(path: str, style: dict, z: int, x: int, y: int) -> bytes:
    t = style.get("type", "stretch")
    bands = style.get("bands", [1, 2, 3]) if t == "rgb" else [int(style.get("band", 1))]
    res = read_tile(path, z, x, y, bands, resampling="nearest" if t == "unique" else "bilinear")
    if res is None:
        return empty_tile()
    arrays, valid = res
    if not valid.any():
        return empty_tile()
    o = 20037508.342789244
    cell = 2 * o / (2 ** z) / 256
    lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (y + 0.5) / 2 ** z))))
    cell_m = cell * math.cos(math.radians(lat))
    # elevation is often in feet while cells are in meters: scale with the raster's z unit
    st = dict(style)
    if st.get("hillshade") and "z_factor" not in st:
        st["z_factor"] = float(style.get("z_to_m", 1.0)) * float(style.get("hs_exaggeration", 1.0))
    return png_bytes(colorize(arrays, st, valid, cell_m))


_MIN: dict[str, float] = {}


def raster_min(path: str) -> float:
    """The lowest value of band 1 (from an overview, so it's quick); cached per file."""
    if path not in _MIN:
        import rasterio
        with rasterio.open(path) as src:
            f = max(1, max(src.width, src.height) // 1024)
            a = src.read(1, out_shape=(max(1, src.height // f), max(1, src.width // f)), masked=True).astype("float64")
            _MIN[path] = float(a.min()) if a.count() else 0.0
    return _MIN[path]


def terrain_tile(path: str, z: int, x: int, y: int, z_to_m: float = 1.0, relative_to: float | None = None) -> bytes:
    """Terrarium-encoded elevation tile for MapLibre 3D terrain. With relative_to, heights are above that value
    and 0 where the raster has no data, so a raster shown as a 3D surface rises from the ground with no cliff."""
    res = read_tile(path, z, x, y, [1], size=256)
    if res is None:
        h = np.zeros((256, 256), dtype="float64")
        valid = np.zeros((256, 256), dtype=bool)
    else:
        (h,), valid = res
        h = h.astype("float64") * z_to_m
    if relative_to is not None:
        h = np.where(valid, np.maximum(h - relative_to, 0.0), 0.0)
    else:
        base = float(np.nanmedian(h[valid])) if valid.any() else 0.0
        h = np.where(valid, h, base if valid.any() else 0.0)
    v = h + 32768.0
    r = np.floor(v / 256)
    g = np.floor(v % 256)
    bch = np.floor((v - np.floor(v)) * 256)
    rgba = np.stack([r, g, bch, np.full_like(r, 255)], axis=-1).clip(0, 255).astype("uint8")
    return png_bytes(rgba)


def image_preview(path: str, max_size: int = 1600) -> tuple[bytes, int, int]:
    """PNG preview of an unreferenced image (for georeferencing)."""
    from PIL import Image
    import rasterio
    with rasterio.open(path) as src:
        scale = min(1.0, max_size / max(src.width, src.height))
        oh, ow = max(1, int(src.height * scale)), max(1, int(src.width * scale))
        n = min(src.count, 3)
        arr = src.read(list(range(1, n + 1)), out_shape=(n, oh, ow))
        w, h = src.width, src.height
    if n == 1:
        arr = np.repeat(arr, 3, axis=0)
    img = np.moveaxis(arr[:3], 0, -1).astype("uint8")
    rgba = np.dstack([img, np.full(img.shape[:2], 255, dtype="uint8")])
    return png_bytes(rgba), w, h


# ------------------------------------------------------------------ catalog
SIDE_CAR = {".shx", ".dbf", ".prj", ".cpg", ".sbn", ".sbx", ".qix", ".aux", ".xml", ".ovr", ".tfw",
            ".wld", ".pgw", ".jgw", ".lock", ".gpkg-wal", ".gpkg-shm", ".gpkg-journal"}


def _crs_text(srs) -> str | None:
    if srs is None:
        return None
    a, c = srs.GetAuthorityName(None), srs.GetAuthorityCode(None)
    return f"{a}:{c}" if a and c else srs.ExportToWkt() or None


def _container_layers(p: Path, gdal) -> list[dict]:
    """The layers of a GeoPackage or SQLite file, from one open of it (counts come from its contents table, not a scan)."""
    ds = gdal.OpenEx(str(p), gdal.OF_VECTOR | gdal.OF_READONLY)
    if ds is None:
        return [{"id": f"{p}|{n}", "name": n, "type": k or "table"} for n, k in vector_layers_typed(str(p))]
    from osgeo import ogr
    out = []
    for i in range(ds.GetLayerCount()):
        lyr = ds.GetLayerByIndex(i)
        name = lyr.GetName()
        gt = lyr.GetGeomType()
        kind = geom_kind(ogr.GeometryTypeToName(gt)) if gt != ogr.wkbNone else None
        node = {"id": f"{p}|{name}", "name": name, "type": kind or "table"}
        n = lyr.GetFeatureCount(0)  # cheap or -1, never a full scan
        if n >= 0:
            node["count"] = int(n)
        crs = _crs_text(lyr.GetSpatialRef())
        if crs:
            node["crs"] = crs
        out.append(node)
    ds = None
    return out


# what a folder's files were last time: (modified, size) -> node, so a refresh doesn't open unchanged files again
_NODE_CACHE: dict[str, tuple[int, int, dict | None]] = {}
BIG_TEXT = 25_000_000  # GeoJSON, CSV, KML and GPX this big are read in full to count them: listed without a count


def node_for_file(p: Path) -> dict | None:
    if p.is_file() and p.suffix.lower() in (".shp", ".csv", ".parquet", ".geoparquet", ".geojson", ".json", ".fgb", ".kml", ".gpx"):
        try:
            st = p.stat()
        except OSError:
            return None
        hit = _NODE_CACHE.get(str(p))
        if hit and hit[0] == st.st_mtime_ns and hit[1] == st.st_size:
            return dict(hit[2]) if hit[2] else None
        node = _node_for_file(p, st.st_size)
        if len(_NODE_CACHE) > 5000:
            _NODE_CACHE.clear()
        _NODE_CACHE[str(p)] = (st.st_mtime_ns, st.st_size, node)
        return dict(node) if node else None
    return _node_for_file(p, 0)


def _node_for_file(p: Path, size: int) -> dict | None:
    from .workspace import RASTER_EXT, VECTOR_EXT
    ext = p.suffix.lower()
    if p.is_dir():
        if ext == ".gdb":
            return {"id": str(p), "name": p.name, "type": "gdb", "children": True}
        if p.name.startswith(".") or p.name in ("__pycache__", ".pixi", "node_modules"):
            return None
        return {"id": str(p), "name": p.name, "type": "folder", "children": True}
    if ext in SIDE_CAR or p.name.endswith(".aux.xml"):
        return None
    if ext == ".sqlite":
        return {"id": str(p), "name": p.name, "type": "sqlite", "children": True}
    if ext == ".pdf":  # a map as a PDF: added as an image to georeference
        return {"id": str(p), "name": p.name, "type": "raster", "pdf": True}
    if ext in (".gpkg", ".magis", ".gispro"):
        return {"id": str(p), "name": p.name, "type": "gpkg" if ext == ".gpkg" else "project", "children": ext == ".gpkg"}
    if ext == ".shp":
        try:
            m = vector_meta(str(p), None)
            return {"id": str(p), "name": p.name, "type": m["geometry"] or "table", "count": m["count"], "crs": m["crs"]}
        except Exception:  # noqa: BLE001
            return {"id": str(p), "name": p.name, "type": "table"}
    if ext in (".csv", ".geojson", ".json", ".kml", ".gpx") and size > BIG_TEXT:
        return {"id": str(p), "name": p.name, "type": "table" if ext == ".csv" else "vector", "info": "Large file: open it to see its features"}
    if ext in (".csv", ".parquet", ".geoparquet", ".geojson", ".json", ".fgb", ".kml", ".gpx"):
        try:
            m = vector_meta(str(p), None)
            return {"id": str(p), "name": p.name, "type": m["geometry"] or "table", "count": m["count"], "crs": m["crs"]}
        except Exception:  # noqa: BLE001
            return None
    from .catalog_ops import file_types, raster_only_ext
    if ext in RASTER_EXT or ext in raster_only_ext():
        return {"id": str(p), "name": p.name, "type": "raster"}
    if ext.strip(".") in file_types()["vector"]:
        try:
            m = vector_meta(str(p), None)
            return {"id": str(p), "name": p.name, "type": m["geometry"] or "table", "count": m["count"], "crs": m["crs"]}
        except Exception:  # noqa: BLE001
            return None
    if ext == ".py":
        return {"id": str(p), "name": p.name, "type": "py"}
    if ext == ".pyt":
        return {"id": str(p), "name": p.name, "type": "tbx"}
    if ext in (".gisstyle",) or p.name.endswith(".style.json"):
        return {"id": str(p), "name": p.name, "type": "style"}
    if p.name.endswith(".layout.json"):
        return {"id": str(p), "name": p.name.replace(".layout.json", ""), "type": "layout"}
    if p.name.endswith(".locator.json"):
        return {"id": str(p), "name": p.name.replace(".locator.json", ""), "type": "loc"}
    if ext in (".laz", ".las"):
        return {"id": str(p), "name": p.name, "type": "lidar"}
    if ext == ".pdf" or ext == ".svg":
        return {"id": str(p), "name": p.name, "type": "doc"}
    return None


def gdb_tree(path: str) -> list[dict]:
    """Feature datasets and feature classes in a file geodatabase."""
    gdal, ogr, _ = _gdal()
    ds = gdal.OpenEx(path, gdal.OF_VECTOR)
    out: list[dict] = []
    seen: set[str] = set()

    def lyr_node(name: str) -> dict:
        l = ds.GetLayerByName(name)
        gt = ogr.GeometryTypeToName(l.GetGeomType()) if l.GetGeomType() else None
        seen.add(name)
        srs = l.GetSpatialRef()
        epsg = None
        if srs is not None:
            srs.AutoIdentifyEPSG()
            code = srs.GetAuthorityCode(None)
            epsg = f"EPSG:{code}" if code else srs.GetName()
        return {"id": f"{path}|{name}", "name": name, "type": geom_kind(gt) or "table",
                "count": l.GetFeatureCount(), "crs": epsg}

    rg = ds.GetRootGroup() if hasattr(ds, "GetRootGroup") else None
    if rg is not None:
        for g in rg.GetGroupNames() or []:
            grp = rg.OpenGroup(g)
            kids = [lyr_node(n) for n in (grp.GetVectorLayerNames() or [])]
            out.append({"id": f"{path}#{g}", "name": g, "type": "fds", "kids": kids})
    for i in range(ds.GetLayerCount()):
        n = ds.GetLayerByIndex(i).GetName()
        if n not in seen:
            out.append(lyr_node(n))
    try:
        doms = ds.GetFieldDomainNames() or []
    except Exception:  # noqa: BLE001
        doms = []
    if doms:
        out.append({"id": f"{path}#domains", "name": "Domains", "type": "dom", "info": f"{len(doms)} attribute domains: " + ", ".join(doms)})
    return out


def catalog_children(path: str) -> list[dict]:
    p = Path(path.split("|")[0].split("#")[0])
    if p.suffix.lower() == ".gdb":
        return gdb_tree(str(p))
    if p.suffix.lower() in (".gpkg", ".sqlite"):
        gdal, ogr, _ = _gdal()
        nodes = _container_layers(p, gdal)
        try:
            ds = gdal.OpenEx(str(p), gdal.OF_RASTER)
            subs = ds.GetSubDatasets() if ds else []
            if ds is not None and not subs and ds.RasterCount:
                nodes.append({"id": str(p), "name": "raster tiles", "type": "raster"})
        except Exception:  # noqa: BLE001
            pass
        return nodes
    if not p.is_dir():
        return []
    kids = []
    for c in sorted(p.iterdir(), key=lambda q: (not q.is_dir() or q.suffix.lower() == ".gdb", q.name.lower())):
        n = node_for_file(c)
        if n:
            kids.append(n)
    return kids


def describe(ref: str) -> dict:
    """Properties of a catalog item."""
    path, _, lyr = ref.partition("|")
    p = Path(path)
    from .workspace import RASTER_EXT
    if p.suffix.lower() in RASTER_EXT:
        info = raster_info(path)
        return {"kind": "raster", "name": p.name, **info, "size_mb": round(p.stat().st_size / 1e6, 2)}
    if p.is_dir() and p.suffix.lower() != ".gdb":
        return {"kind": "folder", "name": p.name, "path": str(p), "items": len(list(p.iterdir()))}
    if p.suffix.lower() in (".gpkg", ".gdb", ".sqlite") and not lyr:
        size = sum(f.stat().st_size for f in p.rglob("*") if f.is_file()) if p.is_dir() else p.stat().st_size
        return {"kind": "gpkg" if p.suffix.lower() == ".gpkg" else "gdb", "name": p.name, "path": str(p),
                "layers": len(vector_layers(path)), "size_mb": round(size / 1e6, 2)}
    m = vector_meta(path, lyr or None)
    return {"kind": "vector", "name": lyr or p.name, "path": path, "layer": lyr or None, **m}


# ------------------------------------------------------------------ editing
def ogr_layer(path: str, layer: str | None, update: bool = True):
    gdal, ogr, _ = _gdal()
    ds = gdal.OpenEx(prep(path), gdal.OF_VECTOR | (gdal.OF_UPDATE if update else 0))
    if ds is None:
        raise ToolError(f"Cannot open {_safe(path)} for editing")
    lyr = ds.GetLayerByName(layer) if layer else ds.GetLayer(0)
    if lyr is None:
        raise ToolError(f"No layer {layer} in {Path(path).name}")
    return ds, lyr


def feature_snapshot(lyr, fid: int) -> dict | None:
    f = lyr.GetFeature(int(fid))
    if f is None:
        return None
    g = f.GetGeometryRef()
    return {"fields": {f.GetFieldDefnRef(i).GetName(): f.GetField(i) for i in range(f.GetFieldCount())},
            "wkb": bytes(g.ExportToWkb()) if g is not None else None}


def apply_snapshot(path: str, layer: str | None, fid: int, snap: dict | None) -> None:
    """Restore a feature to a snapshot (None deletes it)."""
    gdal, ogr, _ = _gdal()
    ds, lyr = ogr_layer(path, layer)
    f = lyr.GetFeature(int(fid))
    if snap is None:
        if f is not None:
            lyr.DeleteFeature(int(fid))
        ds = None
        return
    create = f is None
    if create:
        f = ogr.Feature(lyr.GetLayerDefn())
        f.SetFID(int(fid))
    for k, v in snap["fields"].items():
        idx = f.GetFieldIndex(k)
        if idx >= 0:
            if v is None:
                f.SetFieldNull(idx)
            else:
                f.SetField(idx, v)
    if snap.get("wkb") is not None:
        f.SetGeometry(ogr.CreateGeometryFromWkb(snap["wkb"]))
    if create:
        lyr.CreateFeature(f)
    else:
        lyr.SetFeature(f)
    ds = None


def class_breaks(v: np.ndarray, method: str = "quantile", k: int = 5) -> list[float]:
    """Class breaks (k + 1 values, from the minimum to the maximum) for graduated symbols."""
    v = np.sort(v[np.isfinite(v)])
    k = max(1, min(int(k), 12))
    lo, hi = float(v[0]), float(v[-1])
    if hi <= lo or len(v) == 1:
        return [lo, hi]
    if method == "equal":
        b = list(np.linspace(lo, hi, k + 1))
    elif method == "stddev":
        m, s = float(v.mean()), float(v.std()) or 1.0
        inner = [m + s * (i - (k - 2) / 2) for i in range(k - 1)]  # k classes, centered on the mean, one std wide
        b = [lo] + [x for x in inner if lo < x < hi] + [hi]
    elif method == "natural":
        b = _natural_breaks(v, k)
    elif method == "pretty":
        step = (hi - lo) / k
        mag = 10 ** np.floor(np.log10(step))
        step = min((s * mag for s in (1, 2, 2.5, 5, 10) if s * mag >= step), default=step)
        start = np.floor(lo / step) * step
        b = [max(lo, start + i * step) for i in range(int(np.ceil((hi - start) / step)) + 1)]
        b[-1] = hi
    else:
        b = [float(np.quantile(v, q)) for q in np.linspace(0, 1, k + 1)]
    out = []  # class lower bounds without repeats, then the maximum (a top class can hold just the maximum)
    for x in b[:-1]:
        if not out or x > out[-1]:
            out.append(float(x))
    out.append(hi)
    return out


def _natural_breaks(v: np.ndarray, k: int) -> list[float]:
    """Natural breaks: 1-D k-means on the sorted values (minimizes the variance within classes, like Jenks)."""
    if len(v) > 4000:
        v = v[np.linspace(0, len(v) - 1, 4000).astype(int)]
    uniq = np.unique(v)
    if len(uniq) <= k:
        return [float(v[0])] + [float(x) for x in uniq[1:]] + ([float(v[-1])] if uniq[-1] != v[-1] else [])
    centers = np.quantile(v, (np.arange(k) + 0.5) / k)
    for _ in range(60):
        edges = (centers[:-1] + centers[1:]) / 2
        idx = np.searchsorted(edges, v)
        new = np.array([v[idx == i].mean() if np.any(idx == i) else centers[i] for i in range(k)])
        if np.allclose(new, centers):
            break
        centers = new
    edges = (centers[:-1] + centers[1:]) / 2
    idx = np.searchsorted(edges, v)
    b = [float(v[0])] + [float(v[idx == i].min()) for i in range(1, k) if np.any(idx == i)] + [float(v[-1])]
    return b
