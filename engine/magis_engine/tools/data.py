"""Data management: GeoPackages, feature tables, fields, conversion, geocoding, topology."""
from __future__ import annotations

import os
import re
from pathlib import Path

import numpy as np
import pandas as pd

from .. import data_access as da
from ..registry import P, ToolError, tool
from . import query

FIELD_TYPES = ["text", "integer", "double", "date"]
GEOMS = ["polygon", "line", "point"]


def _gdal():
    from osgeo import gdal, ogr, osr
    gdal.UseExceptions()
    ogr.UseExceptions()
    return gdal, ogr, osr


def _abs(ctx, p):
    return ctx.ws.abspath(p)


@tool("create_geopackage", "Create GeoPackage", "Data", "Create an empty GeoPackage.",
      [P("path", "path", "New GeoPackage path", "data/new.gpkg")])
def create_geopackage(ctx, path):
    gdal, ogr, _ = _gdal()
    p = _abs(ctx, path if path.lower().endswith(".gpkg") else path + ".gpkg")
    if os.path.exists(p):
        raise ToolError(f"{p} already exists")
    Path(p).parent.mkdir(parents=True, exist_ok=True)
    ds = ogr.GetDriverByName("GPKG").CreateDataSource(p)
    ds = None
    ctx.created.append(("file", p, None))
    return {"summary": f"Created {Path(p).name}"}


@tool("create_file_geodatabase", "Create file geodatabase", "Data", "Create an empty Esri file geodatabase.",
      [P("path", "path", "New geodatabase path", "data/new.gdb")])
def create_file_geodatabase(ctx, path):
    gdal, ogr, _ = _gdal()
    p = _abs(ctx, path if path.lower().endswith(".gdb") else path + ".gdb")
    if os.path.exists(p):
        raise ToolError(f"{p} already exists")
    ds = ogr.GetDriverByName("OpenFileGDB").CreateDataSource(p)
    ds = None
    return {"summary": f"Created {Path(p).name}"}


@tool("create_feature_class", "Create feature table", "Data",
      "Create an empty feature table (a vector layer) with fields, ready for editing. Fields are name:type, comma separated.",
      [P("workspace", "path", "GeoPackage or geodatabase", "results.gpkg"), P("name", "string", "Feature table name"),
       P("geometry", "enum", "Geometry", "polygon", options=GEOMS),
       P("fields", "string", "Fields", "name:text, notes:text"), P("crs", "crs", "Coordinate system", "EPSG:2277"),
       P("feature_dataset", "string", "Feature dataset (file geodatabase only)", required=False)])
def create_feature_class(ctx, workspace, name, geometry, fields, crs, feature_dataset):
    gdal, ogr, osr = _gdal()
    p = _abs(ctx, workspace)
    srs = osr.SpatialReference()
    srs.SetFromUserInput(crs)
    gt = {"polygon": ogr.wkbMultiPolygon, "line": ogr.wkbMultiLineString, "point": ogr.wkbPoint}[geometry]
    if os.path.exists(p):
        ds = gdal.OpenEx(p, gdal.OF_VECTOR | gdal.OF_UPDATE)
    else:
        drv = "OpenFileGDB" if p.lower().endswith(".gdb") else "GPKG"
        ds = ogr.GetDriverByName(drv).CreateDataSource(p)
    lname = re.sub(r"\W+", "_", name).strip("_").lower()
    if ds.GetLayerByName(lname) is not None:
        raise ToolError(f"{lname} already exists in {Path(p).name}")
    opts = [f"FEATURE_DATASET={feature_dataset}"] if feature_dataset and p.lower().endswith(".gdb") else []
    lyr = ds.CreateLayer(lname, srs, gt, options=opts)
    tmap = {"text": ogr.OFTString, "integer": ogr.OFTInteger64, "double": ogr.OFTReal, "date": ogr.OFTDate}
    for f in [x.strip() for x in (fields or "").split(",") if x.strip()]:
        fn, _, ft = f.partition(":")
        lyr.CreateField(ogr.FieldDefn(fn.strip(), tmap.get(ft.strip().lower() or "text", ogr.OFTString)))
    ds = None
    ctx.created.append(("gpkg", p, lname)) if p.lower().endswith(".gpkg") else None
    ctx.ws.add_data(p, lname)
    ctx.outputs.append(ctx.ws.layers[0].id)
    return {"summary": f"Created {lname} in {Path(p).name}; it is on the map, ready to edit"}


@tool("feature_class_to_shapefile", "Export to shapefile", "Data", "Export a layer to a shapefile.",
      [P("input", "vector", "Input features"), P("folder", "path", "Output folder", "exports")])
def fc_to_shapefile(ctx, input, folder):
    l = ctx.ws.resolve(input)
    g = ctx.ws.read(l)
    d = Path(_abs(ctx, folder))
    d.mkdir(parents=True, exist_ok=True)
    out = d / (re.sub(r"\W+", "_", l.name).strip("_").lower()[:40] + ".shp")
    g2 = g.copy()
    g2.columns = [c if c == g.geometry.name else c[:10] for c in g.columns]
    da.write_vector(g2, str(out), None)
    ctx.created.append(("file", str(out), None))
    return {"summary": f"Wrote {out.name} ({len(g)} features) to {d}"}


def _export(ctx, input, path, fmt):
    l = ctx.ws.resolve(input)
    g = ctx.ws.read(l)
    p = _abs(ctx, path)
    Path(p).parent.mkdir(parents=True, exist_ok=True)
    if fmt == "parquet":
        g.reset_index().to_parquet(p)
    else:
        da.write_vector(g, p, Path(p).stem if fmt == "gpkg" else None)
    return {"summary": f"Exported {len(g)} features to {Path(p).name}"}


@tool("export_geoparquet", "Export to GeoParquet", "Data", "Export a layer to GeoParquet.",
      [P("input", "vector", "Input features"), P("path", "path", "Output file", "exports/output.parquet")])
def export_geoparquet(ctx, input, path):
    return _export(ctx, input, path, "parquet")


@tool("export_geopackage", "Export to GeoPackage", "Data", "Export a layer to a GeoPackage.",
      [P("input", "vector", "Input features"), P("path", "path", "Output GeoPackage", "exports/output.gpkg")])
def export_geopackage(ctx, input, path):
    return _export(ctx, input, path, "gpkg")


@tool("import_to_geodatabase", "Import to GeoPackage", "Data", "Copy a layer into a GeoPackage (or an Esri file geodatabase).",
      [P("input", "vector", "Input features"), P("workspace", "path", "Target GeoPackage or .gdb", "data/cedar_creek.gpkg"),
       P("name", "string", "New name", required=False)])
def import_to_geodatabase(ctx, input, workspace, name):
    l = ctx.ws.resolve(input)
    g = ctx.ws.read(l)
    p = _abs(ctx, workspace)
    nm = re.sub(r"\W+", "_", name or l.layer or l.name).strip("_").lower()
    if os.path.exists(p) and nm in da.vector_layers(p):
        raise ToolError(f"{nm} already exists in {Path(p).name}")
    da.write_vector(g, p, nm)
    if p.lower().endswith(".gpkg"):
        ctx.created.append(("gpkg", p, nm))
    return {"summary": f"Imported {len(g)} features as {nm} in {Path(p).name}"}


@tool("project", "Reproject", "Data", "Transform a layer to another coordinate reference system (CRS), optionally with a chosen datum transformation.",
      [P("input", "vector", "Input features"), P("crs", "crs", "Output coordinate system", "EPSG:4326"),
       P("transformation", "transformation", "Datum transformation", "", required=False,
         help="Leave empty for the most accurate one PROJ has"),
       P("output", "output", "Output name", "Projected")])
def project(ctx, input, crs, transformation, output):
    g = ctx.ws.read(input)
    if g.crs is None:
        raise ToolError("The input has no coordinate system; use Define projection first")
    if transformation:
        import shapely
        from pyproj import Transformer
        try:
            tr = Transformer.from_pipeline(transformation)
        except Exception as e:  # noqa: BLE001
            raise ToolError(f"That datum transformation can't be used: {e}") from e
        out = g.copy()
        out.geometry = shapely.transform(g.geometry.values, lambda xy: __import__("numpy").column_stack(tr.transform(xy[:, 0], xy[:, 1])))
        out = out.set_crs(crs, allow_override=True)
    else:
        out = g.to_crs(crs)
    ctx.ws.write_vector(out, output if output != "Projected" else f"{ctx.ws.resolve(input).name} {crs}", ctx=ctx)
    return {"summary": f"Projected {len(g)} features to {crs}"}


@tool("define_projection", "Define coordinate reference system", "Data",
      "Record the coordinate reference system (CRS) of data that has none (or a wrong one), without moving coordinates. Writes a copy.",
      [P("input", "vector", "Input features"), P("crs", "crs", "Coordinate system", "EPSG:2277"),
       P("output", "output", "Output name", "Defined")])
def define_projection(ctx, input, crs, output):
    g = ctx.ws.read(input).copy()
    g = g.set_crs(crs, allow_override=True)
    ctx.ws.write_vector(g, output if output != "Defined" else f"{ctx.ws.resolve(input).name} ({crs})", ctx=ctx)
    return {"summary": f"Defined {crs} on a copy of {ctx.ws.resolve(input).name}"}


@tool("append", "Append", "Data", "Add the features of one layer to an existing layer. Changes the target data.",
      [P("input", "vector", "Features to add"), P("target", "vector", "Target layer")], writes=True)
def append(ctx, input, target):
    a = ctx.ws.read(input)
    tl = ctx.ws.resolve(target)
    t = ctx.ws.read(tl, use_definition=False)
    a = a.to_crs(t.crs) if a.crs != t.crs else a
    keep = [c for c in t.columns if c in a.columns]
    add = a[keep].copy()
    before = set(t.index)
    da.write_vector(add, tl.source, tl.layer, mode="a")
    ctx.ws.invalidate(tl)
    t2 = ctx.ws.read(tl, use_definition=False)
    new = sorted(set(t2.index) - before)
    tl.count = len(t2)

    def undo():
        ds, lyr = da.ogr_layer(tl.source, tl.layer)
        for f in new:
            lyr.DeleteFeature(int(f))
        ds = None
        ctx.ws.invalidate(tl)
        tl.count = len(t)
    ctx.extra_undo.append(undo)
    return {"summary": f"Appended {len(new)} features to {tl.name}"}


@tool("merge", "Merge", "Data", "Combine layers of the same geometry type into a new layer.",
      [P("inputs", "layers", "Input layers"), P("output", "output", "Output name", "Merged")])
def merge(ctx, inputs, output):
    if not inputs or len(inputs) < 2:
        raise ToolError("Pick two or more layers")
    import geopandas as gpd
    gs = [ctx.ws.read(r) for r in inputs]
    crs = gs[0].crs
    parts = []
    for r, g in zip(inputs, gs):
        g = g.to_crs(crs) if g.crs != crs else g
        g = g.copy()
        g["source"] = ctx.ws.resolve(r).name
        parts.append(g)
    out = gpd.GeoDataFrame(pd.concat(parts, ignore_index=True), crs=crs)
    ctx.ws.write_vector(out, output, ctx=ctx)
    return {"summary": f"Merged {len(out)} features from {len(gs)} layers"}


def _row_eval(df, expr):
    """Evaluate a field expression. Fields are written as !name! (ArcGIS style) or plain names."""
    e = re.sub(r"!(\w+)!", r"`\1`", expr)
    if "__" in e or "@" in e or "import" in e or "lambda" in e:
        raise ToolError("That expression is not allowed")
    try:
        return df.eval(e, engine="python")
    except Exception as err:  # noqa: BLE001
        raise ToolError(f"Could not calculate '{expr}': {err}")


def _field_edit(ctx, input, fn, label):
    """Run fn(gdf) -> gdf on a copy and write it back to the layer's source, with undo."""
    l = ctx.ws.resolve(input)
    if l.id == "adhoc":
        raise ToolError("Add the layer to the map first")
    g = ctx.ws.read(l, use_definition=False)
    backup = g.copy()
    new = fn(g.copy())
    _overwrite(ctx, l, new)

    def undo():
        _overwrite(ctx, l, backup)
    ctx.extra_undo.append(undo)
    return l, new


def _overwrite(ctx, l, gdf):
    """Rewrite a layer in place, keeping feature ids."""
    import pyogrio
    p = l.source
    g = gdf.copy()
    g.index.name = "fid"
    drv = da.driver_for(p)
    if drv == "GPKG":
        g2 = g.reset_index()
        pyogrio.write_dataframe(g2, p, layer=l.layer, driver="GPKG", layer_options={"FID": "fid"})
    else:
        da.write_vector(g, p, l.layer)
    ctx.ws.invalidate(l)


@tool("calculate_field", "Calculate field", "Data",
      "Set a field from an expression, for example !acres! * 43560 or round(acres, 1). Creates the field if needed. Changes the layer's data.",
      [P("input", "vector", "Input table"), P("field", "string", "Field name"), P("expression", "expression", "Expression"),
       P("where", "expression", "Only rows where (optional)", required=False)], writes=True)
def calculate_field(ctx, input, field, expression, where):
    def fn(g):
        vals = _row_eval(g, expression)
        if where:
            idx = query(g, where).index
            if field not in g.columns:
                g[field] = None
            g.loc[idx, field] = vals.loc[idx] if hasattr(vals, "loc") else vals
        else:
            g[field] = vals
        return g
    l, g = _field_edit(ctx, input, fn, "Calculate field")
    return {"summary": f"Calculated {field} on {l.name}"}


@tool("add_field", "Add field", "Data", "Add a field to a layer. Changes the layer's schema.",
      [P("input", "vector", "Input table"), P("field", "string", "Field name"),
       P("type", "enum", "Type", "text", options=FIELD_TYPES), P("default", "string", "Default value", required=False)], writes=True)
def add_field(ctx, input, field, type, default):
    def fn(g):
        if field in g.columns:
            raise ToolError(f"{field} already exists")
        v = default
        if type == "integer":
            g[field] = pd.Series([int(v) if v not in (None, "") else None] * len(g), index=g.index, dtype="Int64")
        elif type == "double":
            g[field] = float(v) if v not in (None, "") else np.nan
        elif type == "date":
            g[field] = pd.to_datetime(v) if v else pd.NaT
        else:
            g[field] = v if v else None
            g[field] = g[field].astype(object)
        return g
    l, _ = _field_edit(ctx, input, fn, "Add field")
    return {"summary": f"Added {type} field {field} to {l.name}"}


@tool("add_attribute_domain", "Add attribute domain", "Data",
      "Create a coded value domain in a GeoPackage or file geodatabase and optionally assign it to a field. Codes are code=description, comma separated.",
      [P("workspace", "path", "GeoPackage or .gdb", "data/cedar_creek.gpkg"), P("name", "string", "Domain name"),
       P("codes", "string", "Codes", "R-1=Single family, R-2=Two family"),
       P("layer", "string", "Layer to assign (optional)", required=False), P("field", "string", "Field to assign (optional)", required=False)],
      writes=True)
def add_attribute_domain(ctx, workspace, name, codes, layer, field):
    gdal, ogr, _ = _gdal()
    p = _abs(ctx, workspace)
    ds = gdal.OpenEx(p, gdal.OF_VECTOR | gdal.OF_UPDATE)
    pairs = {}
    for c in codes.split(","):
        k, _, v = c.partition("=")
        if k.strip():
            pairs[k.strip()] = v.strip() or k.strip()
    dom = ogr.CreateCodedFieldDomain(name, "", ogr.OFTString, ogr.OFSTNone, pairs)
    if not ds.AddFieldDomain(dom):
        raise ToolError(f"Could not add domain {name}; it may already exist")
    if layer and field:
        lyr = ds.GetLayerByName(layer)
        i = lyr.GetLayerDefn().GetFieldIndex(field)
        if i < 0:
            raise ToolError(f"No field {field} in {layer}")
        fd = lyr.GetLayerDefn().GetFieldDefn(i)
        nfd = ogr.FieldDefn(fd.GetName(), fd.GetType())
        nfd.SetDomainName(name)
        lyr.AlterFieldDefn(i, nfd, ogr.ALTER_DOMAIN_FLAG)
    ds = None
    return {"summary": f"Added domain {name} with {len(pairs)} codes" + (f", assigned to {layer}.{field}" if layer and field else "")}


def _norm_addr(s):
    s = str(s or "").upper()
    s = re.sub(r"[.,#]", " ", s)
    for a, b in [(" STREET", " ST"), (" AVENUE", " AVE"), (" ROAD", " RD"), (" DRIVE", " DR"), (" LANE", " LN"),
                 (" NORTH ", " N "), (" SOUTH ", " S "), (" EAST ", " E "), (" WEST ", " W "), (" BOULEVARD", " BLVD")]:
        s = s.replace(a, b)
    return re.sub(r"\s+", " ", s).strip()


@tool("geocode", "Geocode addresses", "Data",
      "Match a table of addresses to an address point layer (the locator) and create points.",
      [P("table", "vector", "Table with addresses"), P("address_field", "field", "Address field", of="table"),
       P("locator", "vector", "Address points (locator)", geom=["point"]),
       P("locator_field", "field", "Locator address field", "full_addr", of="locator"),
       P("output", "output", "Output name", "Geocoded")])
def geocode(ctx, table, address_field, locator, locator_field, output):
    import difflib
    import geopandas as gpd
    t = ctx.ws.read(table)
    loc = ctx.ws.read(locator)
    keys = loc[locator_field].map(_norm_addr)
    lookup = dict(zip(keys, loc.geometry))
    names = list(lookup)
    geoms, scores, matched = [], [], []
    for a in t[address_field]:
        k = _norm_addr(a)
        if k in lookup:
            geoms.append(lookup[k]); scores.append(100); matched.append(k)
            continue
        c = difflib.get_close_matches(k, names, n=1, cutoff=0.82)
        if c:
            geoms.append(lookup[c[0]]); scores.append(int(difflib.SequenceMatcher(None, k, c[0]).ratio() * 100)); matched.append(c[0])
        else:
            geoms.append(None); scores.append(0); matched.append(None)
    out = gpd.GeoDataFrame(t.drop(columns=[t.geometry.name], errors="ignore").copy(), geometry=geoms, crs=loc.crs)
    out["match_score"] = scores
    out["match_addr"] = matched
    out["status"] = np.where(out["match_score"] == 100, "M", np.where(out["match_score"] > 0, "T", "U"))
    ok = out[out.geometry.notna()]
    if not len(ok):
        raise ToolError("No addresses matched")
    ctx.ws.write_vector(ok, output, {"type": "single", "fill": "#30d158", "stroke": "#ffffff", "radius": 5}, ctx)
    return {"summary": f"Matched {len(ok)} of {len(out)} addresses ({int((out.status == 'M').sum())} exact, {int((out.status == 'T').sum())} close)"}


@tool("validate_topology", "Validate topology", "Data",
      "Find invalid geometries, overlaps and gaps between polygons, or dangles in lines. Errors become a new layer.",
      [P("input", "vector", "Input features"), P("output", "output", "Output name", "Topology errors")])
def validate_topology(ctx, input, output):
    import geopandas as gpd
    import shapely
    g = ctx.ws.read(input)
    errs = []
    for fid, geom in g.geometry.items():
        if geom is None or geom.is_empty:
            continue
        if not geom.is_valid:
            errs.append({"rule": "Must be valid", "fid": int(fid), "detail": shapely.is_valid_reason(geom), "geometry": geom.representative_point()})
    kinds = set(g.geometry.geom_type)
    if kinds & {"Polygon", "MultiPolygon"}:
        sidx = g.sindex
        valid = g.geometry.make_valid()
        for i, (fid, geom) in enumerate(valid.items()):
            for j in sidx.query(geom, predicate="intersects"):
                fj = g.index[j]
                if fj <= fid:
                    continue
                inter = geom.intersection(valid.iloc[j])
                if inter.area > 1e-6 * max(geom.area, 1):
                    errs.append({"rule": "Must not overlap", "fid": int(fid), "detail": f"overlaps {int(fj)}", "geometry": inter})
        u = valid.union_all()
        hull = u.envelope.buffer(0)
        holes = [shapely.Polygon(r) for p in getattr(u, "geoms", [u]) for r in getattr(p, "interiors", [])]
        for h in holes:
            errs.append({"rule": "Must not have gaps", "fid": None, "detail": f"gap of {h.area:,.0f} sq units", "geometry": h})
    if kinds & {"LineString", "MultiLineString"}:
        ends = []
        for fid, geom in g.geometry.items():
            for part in getattr(geom, "geoms", [geom]):
                cs = list(part.coords)
                ends += [(fid, cs[0]), (fid, cs[-1])]
        from collections import Counter
        cnt = Counter((round(x, 2), round(y, 2)) for _, (x, y) in ends)
        for fid, (x, y) in ends:
            if cnt[(round(x, 2), round(y, 2))] == 1:
                errs.append({"rule": "Must not have dangles", "fid": int(fid), "detail": "dangle", "geometry": shapely.Point(x, y)})
    if not errs:
        return {"summary": f"No topology errors in {len(g)} features"}
    out = gpd.GeoDataFrame(errs, geometry="geometry", crs=g.crs)
    out["fid"] = out["fid"].astype("Int64")
    ctx.ws.write_vector(out, output, {"type": "categorized", "field": "rule", "colors": {"Must be valid": "#ff375f", "Must not overlap": "#ff9f0a",
                                                                                          "Must not have gaps": "#bf5af2", "Must not have dangles": "#ff375f"},
                                      "stroke": "#ff375f", "width": 2, "fill_opacity": 0.6, "radius": 6}, ctx)
    return {"summary": f"{len(out)} topology errors: " + ", ".join(f"{k} {v}" for k, v in out.rule.value_counts().items())}
