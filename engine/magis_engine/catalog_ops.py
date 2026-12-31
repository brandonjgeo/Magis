"""Catalog operations behind the Catalog pane's right-click menus.

Create folders, geodatabases, GeoPackages, SpatiaLite databases and feature classes (in any GDAL/OGR format
that can write); rename, delete (files go to the Recycle Bin), copy into and export out of workspaces;
build database connections (PostGIS, SQL Server, SpatiaLite or any GDAL connection string).

Database passwords are never stored: a connection names an environment variable (or relies on a pg_service
or pgpass file), and the password is read from it only when the database is opened.
"""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

from . import data_access as da
from .registry import ToolError

# Vector formats offered first under New and Export; the rest of GDAL's writable formats follow under "Other format".
COMMON_VECTOR = ["GPKG", "OpenFileGDB", "ESRI Shapefile", "GeoJSON", "FlatGeobuf", "Parquet", "CSV", "KML", "GPX", "DXF",
                 "SQLite", "MapInfo File", "GML", "XLSX"]
COMMON_RASTER = ["GTiff", "COG", "GPKG", "PNG", "JPEG", "VRT", "HFA", "netCDF", "AAIGrid", "ENVI"]
# drivers that hold many layers in one file or folder (New feature class adds a layer to them)
MULTI_LAYER = {"GPKG", "OpenFileGDB", "SQLite", "PostgreSQL", "MSSQLSpatial", "XLSX", "ODS", "GML", "KML", "LIBKML"}
# drivers that write a folder rather than a file
DIR_DRIVERS = {"OpenFileGDB"}
SIDECARS = [".shp", ".shx", ".dbf", ".prj", ".cpg", ".sbn", ".sbx", ".qix", ".shp.xml", ".aux.xml", ".ovr", ".tfw", ".wld"]


def _gdal():
    return da._gdal()


def _ext(drv) -> str:
    e = (drv.GetMetadataItem("DMD_EXTENSION") or (drv.GetMetadataItem("DMD_EXTENSIONS") or "").split(" ")[0] or "").strip()
    return {"OpenFileGDB": "gdb", "ESRI Shapefile": "shp", "Parquet": "parquet", "SQLite": "sqlite"}.get(drv.ShortName, e)


def drivers() -> dict:
    """GDAL/OGR formats this engine can write, common ones first."""
    gdal, _, _ = _gdal()
    vec, ras = [], []
    for i in range(gdal.GetDriverCount()):
        d = gdal.GetDriver(i)
        md = d.GetMetadata() or {}
        name = d.ShortName
        if name in ("MEM", "Memory", "MBTiles", "PCIDSK", "PDS4", "VICAR", "PGDUMP", "Selafin", "WAsP", "S57", "Carto", "AmigoCloud",
                    "Elasticsearch", "NGW", "MiraMonVector", "VDV", "OGR_GMT", "GPSBabel", "MVT", "PMTiles", "MapML", "Arrow"):
            continue
        entry = {"driver": name, "label": d.LongName, "ext": _ext(d), "multi": name in MULTI_LAYER, "dir": name in DIR_DRIVERS}
        if md.get("DCAP_VECTOR") == "YES" and md.get("DCAP_CREATE") == "YES" and name not in ("PostgreSQL", "MSSQLSpatial"):
            vec.append({**entry, "common": name in COMMON_VECTOR})
        if md.get("DCAP_RASTER") == "YES" and (md.get("DCAP_CREATECOPY") == "YES" or md.get("DCAP_CREATE") == "YES"):
            ras.append({**entry, "common": name in COMMON_RASTER})
    order = lambda common: (lambda e: (common.index(e["driver"]) if e["driver"] in common else 99, e["label"].lower()))  # noqa: E731
    vec.sort(key=order(COMMON_VECTOR))
    ras.sort(key=order(COMMON_RASTER))
    dbs = [{"engine": "postgis", "label": "PostgreSQL / PostGIS", "available": gdal.GetDriverByName("PostgreSQL") is not None},
           {"engine": "mssql", "label": "SQL Server", "available": gdal.GetDriverByName("MSSQLSpatial") is not None},
           {"engine": "sqlite", "label": "SpatiaLite or SQLite file", "available": gdal.GetDriverByName("SQLite") is not None},
           {"engine": "other", "label": "Other GDAL connection string", "available": True}]
    return {"vector": vec, "raster": ras, "databases": dbs}


# -------------------------------------------------------------------- connections
_FT = None


def raster_only_ext() -> set:
    """Extensions only raster drivers claim (so a file with one opens as a raster)."""
    global _FT
    if _FT is None:
        ft = file_types()
        _FT = {"." + e for e in ft["raster"]} - {"." + e for e in ft["vector"]}
    return _FT


_FILE_TYPES = None


def file_types() -> dict:
    """File extensions GDAL can open, by kind, plus the ones Magis handles itself."""
    global _FILE_TYPES
    if _FILE_TYPES is None:
        _FILE_TYPES = _file_types()
    return _FILE_TYPES


def _file_types() -> dict:
    gdal = _gdal_mod()
    vec, ras = set(), set()
    for i in range(gdal.GetDriverCount()):
        drv = gdal.GetDriver(i)
        md = drv.GetMetadata() or {}
        exts = [e.strip(". ").lower() for e in (md.get("DMD_EXTENSIONS") or md.get("DMD_EXTENSION") or "").split() if e.strip(". ")]
        if md.get("DCAP_VECTOR") == "YES":
            vec.update(exts)
        if md.get("DCAP_RASTER") == "YES":
            ras.update(exts)
    vec.update({"gdb", "shp", "csv", "geojson", "json", "kml", "kmz", "gpx", "fgb", "parquet", "geoparquet", "sqlite", "gpkg", "tab", "mif", "dxf", "gml"})
    ras.update({"tif", "tiff", "dem", "asc", "img", "jp2", "vrt", "nc", "hgt", "dt0", "dt1", "dt2", "bil", "flt", "adf", "ecw", "sid", "png", "jpg", "jpeg"})
    junk = {"xml", "txt", "aux", "ovr", "prj", "zip", "gz", "tar", "html", "htm", "pdf", "lbl", "hdr", "dbf", "shx"}
    vec -= junk
    ras -= junk | {"json"}
    return {"vector": sorted(vec), "raster": sorted(ras - vec) + sorted(ras & vec), "pointcloud": ["las", "laz", "copc.laz"],
            "project": ["magis", "magisx", "gispro", "gisprox"]}


def _gdal_mod():
    from osgeo import gdal
    return gdal


# file geodatabase layers in the ArcGIS Pro 3.2+ format, which keeps Date, Time and 64-bit integer fields
GDB_LCO = ["TARGET_ARCGIS_VERSION=ARCGIS_PRO_3_2_OR_LATER"]


def connection_string(engine: str, p: dict) -> str:
    """Build a GDAL connection string from the connection form. Never includes a password."""
    q = lambda v: "'" + str(v).replace("\\", "\\\\").replace("'", "\\'") + "'" if re.search(r"[\s'\\]", str(v)) or not str(v) else str(v)  # noqa: E731
    if engine in ("postgis", "mssql") and not p.get("service") and not str(p.get("database") or "").strip():
        raise ToolError("Enter the database name")
    if engine == "postgis":
        if p.get("service"):
            parts = [f"service={q(p['service'])}"]
        else:
            parts = [f"host={q(p.get('host') or 'localhost')}", f"port={int(p.get('port') or 5432)}", f"dbname={q(str(p['database']).strip())}"]
            if p.get("user"):
                parts.append(f"user={q(p['user'])}")
            if p.get("sslmode"):
                parts.append(f"sslmode={p['sslmode']}")
        s = "PG:" + " ".join(parts)
        if p.get("schemas"):
            s += f" schemas={','.join(x.strip() for x in str(p['schemas']).split(',') if x.strip())}"
        return s
    if engine == "mssql":
        parts = [f"server={p.get('host') or 'localhost'}", f"database={p['database']}"]
        if p.get("user"):
            parts.append(f"UID={p['user']}")
        else:
            parts.append("trusted_connection=yes")
        parts.append(f"driver={{{p.get('odbc') or 'ODBC Driver 18 for SQL Server'}}}")
        if p.get("trust_cert", True):
            parts.append("TrustServerCertificate=yes")
        return "MSSQL:" + ";".join(parts)
    if engine == "sqlite":
        return str(Path(p["path"]).resolve())
    s = (p.get("connection") or "").strip()
    if re.search(r"password\s*=", s, re.I):
        raise ToolError("Leave the password out of the connection string: name an environment variable that holds it instead")
    return s


def with_password(conn: str, password_env: str | None) -> str:
    """The connection string to open, with the password read from its environment variable (if any)."""
    if not password_env:
        return conn
    pw = os.environ.get(password_env)
    if pw is None:
        raise ToolError(f"The environment variable {password_env} is not set. Set it to the database password and restart Magis.")
    if conn.startswith("PG:"):
        return conn + " password='" + pw.replace("\\", "\\\\").replace("'", "\\'") + "'"
    if conn.startswith("MSSQL:"):
        return conn + ";PWD={" + pw.replace("}", "}}") + "}"
    return conn


def test_connection(conn: str) -> dict:
    try:
        layers = da.vector_layers_typed(conn)
    except Exception as e:  # noqa: BLE001
        msg = re.sub(r"password='[^']*'|PWD=\{[^}]*\}", "password=***", str(e))
        raise ToolError(f"Could not connect: {msg.strip()}")
    return {"tables": len(layers), "sample": [n for n, _ in layers[:8]]}


# ------------------------------------------------------------------------- create
def _clean_name(name: str, keep_case=False) -> str:
    n = re.sub(r"[^\w.-]+", "_", name.strip()).strip("_.")
    if not n:
        raise ToolError("Give it a name")
    return n if keep_case else n


def create_item(kind: str, parent: str, name: str) -> dict:
    """New folder, file geodatabase, GeoPackage or SpatiaLite database in a folder."""
    gdal, ogr, _ = _gdal()
    base = Path(parent)
    if not base.is_dir():
        raise ToolError(f"{parent} is not a folder")
    n = _clean_name(name)
    ext = {"folder": "", "gdb": ".gdb", "gpkg": ".gpkg", "sqlite": ".sqlite"}[kind]
    if ext and not n.lower().endswith(ext):
        n += ext
    p = base / n
    if p.exists():
        raise ToolError(f"{p.name} already exists in {base.name}")
    if kind == "folder":
        p.mkdir()
    elif kind == "gdb":
        ogr.GetDriverByName("OpenFileGDB").CreateDataSource(str(p))
    elif kind == "gpkg":
        ogr.GetDriverByName("GPKG").CreateDataSource(str(p))
    else:
        try:
            ds = ogr.GetDriverByName("SQLite").CreateDataSource(str(p), options=["SPATIALITE=YES"])
        except Exception:  # noqa: BLE001  (GDAL built without SpatiaLite: a plain SQLite database still holds features)
            ds = ogr.GetDriverByName("SQLite").CreateDataSource(str(p))
        ds = None
    return {"path": str(p), "name": p.name}


GEOM_TYPES = {
    "point": "wkbPoint", "multipoint": "wkbMultiPoint", "line": "wkbMultiLineString", "polygon": "wkbMultiPolygon", "table": "wkbNone",
}
FIELD_TYPES = {"text": ("OFTString", None), "integer": ("OFTInteger64", None), "short": ("OFTInteger", None),
               "double": ("OFTReal", None), "date": ("OFTDate", None), "datetime": ("OFTDateTime", None),
               "boolean": ("OFTInteger", "OFSTBoolean")}


def new_feature_class(workspace: str, name: str, geometry: str, crs: str | None, fields: list[dict] | None = None,
                      driver: str | None = None, has_z: bool = False, feature_dataset: str | None = None) -> dict:
    """Create an empty feature class (or table) in a GeoPackage, geodatabase, database or folder.

    In a folder, `driver` picks the file format (Shapefile, GeoJSON, FlatGeobuf or any writable OGR format).
    Returns the new item's reference: path and layer name.
    """
    gdal, ogr, osr = _gdal()
    if geometry not in GEOM_TYPES:
        raise ToolError(f"Unknown geometry {geometry}")
    gt = getattr(ogr, GEOM_TYPES[geometry])
    if has_z and geometry != "table":
        gt = ogr.GT_SetZ(gt)
    srs = None
    if geometry != "table":
        srs = osr.SpatialReference()
        try:
            srs.SetFromUserInput(crs or "EPSG:4326")
        except Exception:  # noqa: BLE001
            raise ToolError(f"Unknown coordinate system {crs}")
        srs.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    is_db = workspace.startswith(("PG:", "MSSQL:"))
    p = Path(workspace) if not is_db else None
    lname = re.sub(r"[^\w.]+", "_", name.strip()).strip("_")
    if not lname:
        raise ToolError("Give the feature table a name")
    opts: list[str] = []
    if is_db:
        ds = gdal.OpenEx(da.prep(workspace), gdal.OF_VECTOR | gdal.OF_UPDATE)
        ref_path = workspace
    elif p.is_dir() and p.suffix.lower() != ".gdb":
        drv_name = driver or "ESRI Shapefile"
        drv = ogr.GetDriverByName(drv_name)
        if drv is None:
            raise ToolError(f"This GDAL build can't write {drv_name}")
        ext = _ext(drv)
        out = p / (lname if not ext or lname.lower().endswith("." + ext) else f"{lname}.{ext}")
        if out.exists():
            raise ToolError(f"{out.name} already exists in {p.name}")
        ds = drv.CreateDataSource(str(out))
        if ds is None:
            raise ToolError(f"Could not create {out.name}")
        ref_path = str(out)
        if drv_name == "ESRI Shapefile":
            lname = out.stem
    else:
        if not p.exists() and p.suffix.lower() in (".gpkg", ".gdb", ".sqlite"):
            p.parent.mkdir(parents=True, exist_ok=True)
            create_item({".gpkg": "gpkg", ".gdb": "gdb", ".sqlite": "sqlite"}[p.suffix.lower()], str(p.parent), p.name)
        ds = gdal.OpenEx(str(p), gdal.OF_VECTOR | gdal.OF_UPDATE)
        ref_path = str(p)
        if p.suffix.lower() == ".gdb" and feature_dataset:
            opts.append(f"FEATURE_DATASET={feature_dataset}")
        if p.suffix.lower() == ".gdb":
            opts.append("TARGET_ARCGIS_VERSION=ARCGIS_PRO_3_2_OR_LATER")  # real date fields
    if ds is None:
        raise ToolError(f"Could not open {Path(workspace).name if p else 'the database'} to add to it")
    if ds.GetLayerByName(lname) is not None:
        raise ToolError(f"{lname} already exists")
    lyr = ds.CreateLayer(lname, srs, gt, options=opts)
    if lyr is None:
        raise ToolError(f"Could not create {lname}")
    for f in fields or []:
        fname = (f.get("name") or "").strip()
        if not fname:
            continue
        t, sub = FIELD_TYPES.get(f.get("type") or "text", FIELD_TYPES["text"])
        fd = ogr.FieldDefn(fname, getattr(ogr, t))
        if sub:
            fd.SetSubType(getattr(ogr, sub))
        if t == "OFTString" and f.get("length"):
            fd.SetWidth(int(f["length"]))
        if f.get("alias"):
            try:
                fd.SetAlternativeName(str(f["alias"]))
            except Exception:  # noqa: BLE001
                pass
        if f.get("default") not in (None, ""):
            d = str(f["default"])
            fd.SetDefault(d if t not in ("OFTString", "OFTDate", "OFTDateTime") else "'" + d.replace("'", "''") + "'")
        lyr.CreateField(fd)
    lyr.SyncToDisk()
    real = lyr.GetName()
    ds = None
    return {"path": ref_path, "layer": real}


def new_feature_dataset(gdb: str, name: str, crs: str, first: dict) -> dict:
    """A feature dataset in a file geodatabase, with its first feature class (GDAL makes a dataset only with a class in it)."""
    if not gdb.lower().endswith(".gdb"):
        raise ToolError("Feature datasets live in file geodatabases")
    n = re.sub(r"\W+", "_", name).strip("_")
    if not n:
        raise ToolError("Name the feature dataset")
    r = new_feature_class(gdb, first.get("name") or f"{n}_features", first.get("geometry") or "polygon", crs,
                          first.get("fields"), None, bool(first.get("has_z")), n)
    return {**r, "dataset": n}


# --------------------------------------------------------------- rename / delete
def _split(ref: str) -> tuple[str, str | None]:
    path, _, layer = ref.partition("|")
    return path, (layer or None)


def _container(path: str) -> bool:
    return path.startswith(("PG:", "MSSQL:")) or Path(path).suffix.lower() in (".gpkg", ".gdb", ".sqlite", ".db")


def rename(ref: str, new_name: str) -> dict:
    """Rename a file, folder, geodatabase or a feature class inside one. Returns the new reference."""
    gdal, ogr, _ = _gdal()
    path, layer = _split(ref)
    if layer:
        ds = gdal.OpenEx(da.prep(path), gdal.OF_VECTOR | gdal.OF_UPDATE)
        lyr = ds.GetLayerByName(layer) if ds else None
        if lyr is None:
            raise ToolError(f"{layer} was not found")
        n = re.sub(r"[^\w.]+", "_", new_name.strip()).strip("_")
        if not n:
            raise ToolError("Give it a name")
        if ds.GetLayerByName(n) is not None:
            raise ToolError(f"{n} already exists")
        if not lyr.TestCapability(ogr.OLCRename):
            raise ToolError(f"{Path(path).name if not path.startswith(('PG:', 'MSSQL:')) else 'This database'} can't rename feature tables")
        lyr.Rename(n)
        ds = None
        return {"ref": f"{path}|{n}", "path": path, "layer": n}
    p = Path(path)
    if not p.exists():
        raise ToolError(f"{p.name} was not found")
    n = re.sub(r'[<>:"/\\|?*]+', "_", new_name.strip()).strip(". ")
    if not n:
        raise ToolError("Give it a name")
    if p.is_file() and not Path(n).suffix:
        n += p.suffix
    if p.suffix.lower() == ".gdb" and not n.lower().endswith(".gdb"):
        n += ".gdb"
    dest = p.with_name(n)
    if dest.exists():
        raise ToolError(f"{dest.name} already exists")
    if p.suffix.lower() == ".shp":
        stem = Path(n).stem
        for side in SIDECARS:
            s = p.with_name(p.stem + side)
            if s.exists():
                s.rename(p.with_name(stem + side))
    else:
        p.rename(dest)
        for side in ("-wal", "-shm", ".aux.xml", ".ovr"):
            s = Path(str(p) + side)
            if s.exists():
                s.rename(Path(str(dest) + side))
    return {"ref": str(dest), "path": str(dest), "layer": None}


def _recycle(paths: list[Path]) -> bool:
    """Send files to the Windows Recycle Bin. False where there is none (the caller then refuses)."""
    if sys.platform != "win32":
        return False
    import ctypes
    from ctypes import wintypes

    class SHFILEOPSTRUCTW(ctypes.Structure):
        _fields_ = [("hwnd", wintypes.HWND), ("wFunc", wintypes.UINT), ("pFrom", wintypes.LPCWSTR), ("pTo", wintypes.LPCWSTR),
                    ("fFlags", ctypes.c_uint16), ("fAnyOperationsAborted", wintypes.BOOL), ("hNameMappings", ctypes.c_void_p),
                    ("lpszProgressTitle", wintypes.LPCWSTR)]
    FO_DELETE, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_SILENT, FOF_NOERRORUI = 3, 0x40, 0x10, 0x4, 0x400
    op = SHFILEOPSTRUCTW(None, FO_DELETE, "\0".join(str(p) for p in paths) + "\0\0", None,
                         FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI, False, None, None)
    return ctypes.windll.shell32.SHFileOperationW(ctypes.byref(op)) == 0 and not op.fAnyOperationsAborted


def delete(ref: str) -> dict:
    """Delete an item. Files and folders go to the Recycle Bin; a feature class inside a container is dropped for good."""
    gdal, ogr, _ = _gdal()
    path, layer = _split(ref)
    if layer:
        ds = gdal.OpenEx(da.prep(path), gdal.OF_VECTOR | gdal.OF_UPDATE)
        if ds is None:
            raise ToolError("Could not open it to delete from it")
        for i in range(ds.GetLayerCount()):
            if ds.GetLayerByIndex(i).GetName() == layer:
                ds.DeleteLayer(i)
                ds = None
                return {"deleted": ref, "recycled": False}
        raise ToolError(f"{layer} was not found")
    p = Path(path)
    if not p.exists():
        raise ToolError(f"{p.name} was not found")
    files = [p]
    if p.suffix.lower() == ".shp":
        files = [p.with_name(p.stem + s) for s in SIDECARS if p.with_name(p.stem + s).exists()]
    else:
        files += [Path(str(p) + s) for s in ("-wal", "-shm", ".aux.xml", ".ovr") if Path(str(p) + s).exists()]
    if not _recycle(files):
        raise ToolError("Could not move it to the Recycle Bin. Delete it in File Explorer instead.")
    return {"deleted": ref, "recycled": True}


def reveal(path: str) -> bool:
    """Show an item in File Explorer (Finder, or the file manager)."""
    p = Path(path.split("|")[0])
    if not p.exists():
        raise ToolError(f"{p} was not found")
    if sys.platform == "win32":
        subprocess.Popen(["explorer", "/select,", str(p)] if p.is_file() or p.suffix.lower() == ".gdb" else ["explorer", str(p)])
    elif sys.platform == "darwin":
        subprocess.Popen(["open", "-R", str(p)])
    else:
        subprocess.Popen(["xdg-open", str(p if p.is_dir() else p.parent)])
    return True


# ------------------------------------------------------------- import / export
def export(ref: str, driver: str, out: str, name: str | None = None, kind: str = "vector") -> dict:
    """Copy a feature class, table or raster to another format (any writable GDAL/OGR format)."""
    gdal, ogr, _ = _gdal()
    path, layer = _split(ref)
    outp = Path(out)
    if kind == "raster":
        drv = gdal.GetDriverByName(driver)
        if drv is None:
            raise ToolError(f"This GDAL build can't write {driver}")
        outp.parent.mkdir(parents=True, exist_ok=True)
        opts = ["COMPRESS=DEFLATE"] if driver in ("GTiff", "COG") else []
        r = gdal.Translate(str(outp), path, format=driver, creationOptions=opts)
        if r is None:
            raise ToolError(f"Could not write {outp.name}")
        r = None
        return {"path": str(outp), "layer": None}
    src = gdal.OpenEx(da.prep(path), gdal.OF_VECTOR)
    if src is None:
        raise ToolError(f"Could not open {Path(path).name}")
    lname = name or (layer or Path(path).stem).split(".")[-1]
    multi = driver in MULTI_LAYER
    exists = outp.exists() or str(out).startswith(("PG:", "MSSQL:"))
    if exists and not multi:
        raise ToolError(f"{outp.name} already exists")
    if not str(out).startswith(("PG:", "MSSQL:")):
        outp.parent.mkdir(parents=True, exist_ok=True)
    try:
        r = gdal.VectorTranslate(da.prep(str(out)) if str(out).startswith(("PG:", "MSSQL:")) else str(outp), src, format=driver,
                                 layers=[layer] if layer else None, layerName=lname if multi or driver != "ESRI Shapefile" else None,
                                 accessMode="update" if exists and multi else None, skipFailures=False,
                                 layerCreationOptions=GDB_LCO if driver == "OpenFileGDB" else None)
    except Exception as e:  # noqa: BLE001
        raise ToolError(f"Could not export: {e}")
    if r is None:
        raise ToolError("Could not export")
    out_layer = r.GetLayer(r.GetLayerCount() - 1).GetName() if multi and r.GetLayerCount() else None
    r = None
    return {"path": str(out), "layer": out_layer}


def import_into(workspace: str, refs: list[str]) -> dict:
    """Copy feature classes or tables into a GeoPackage, geodatabase, SpatiaLite file or database."""
    gdal, _, _ = _gdal()
    drv = ("PostgreSQL" if workspace.startswith("PG:") else "MSSQLSpatial" if workspace.startswith("MSSQL:")
           else {".gdb": "OpenFileGDB", ".gpkg": "GPKG", ".sqlite": "SQLite", ".db": "SQLite"}.get(Path(workspace).suffix.lower()))
    if not drv:
        raise ToolError("Import into a GeoPackage, file geodatabase or database")
    done = []
    for ref in refs:
        path, layer = _split(ref)
        src = gdal.OpenEx(da.prep(path), gdal.OF_VECTOR)
        if src is None:
            raise ToolError(f"Could not open {Path(path).name}")
        lyrs = [layer] if layer else [src.GetLayerByIndex(i).GetName() for i in range(src.GetLayerCount())]
        for ln in lyrs:
            target = re.sub(r"\W+", "_", (ln if layer or len(lyrs) > 1 else Path(path).stem)).strip("_")
            try:
                r = gdal.VectorTranslate(da.prep(workspace), src, format=drv, layers=[ln], layerName=target, accessMode="update",
                                         layerCreationOptions=GDB_LCO if drv == "OpenFileGDB" else None)
            except Exception as e:  # noqa: BLE001
                raise ToolError(f"Could not import {ln}: {e}")
            r = None
            done.append(target)
    return {"imported": done}
