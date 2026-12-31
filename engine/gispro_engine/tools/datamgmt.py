# SPDX-License-Identifier: Apache-2.0
"""Data management: check data against standards and conventions, then clean and standardize it.

The checks only read. The fixes write a cleaned copy as a new layer and leave the original as it was, so nothing is lost
and Undo takes the copy away. The agent uses these when asked to clean up data or a database, or to make data follow a
standard ("snake_case field names, EPSG:2277, no duplicates"); they're in the Toolbox under Data and work in pipelines.
"""
from __future__ import annotations

import re
import sqlite3
from pathlib import Path

import pandas as pd

from ..registry import P, ToolError, tool

CONVENTIONS = ["snake_case", "lowercase", "UPPERCASE", "camelCase", "PascalCase", "keep"]
# words that break SQL, shapefiles or databases as field names
RESERVED = {"select", "from", "where", "table", "order", "group", "by", "and", "or", "not", "null", "is", "in", "as",
            "join", "on", "user", "date", "time", "timestamp", "value", "values", "index", "key", "primary", "default",
            "check", "column", "create", "delete", "drop", "insert", "update", "limit", "offset", "desc", "asc", "level",
            "size", "type", "shape", "objectid", "fid", "oid", "geometry", "geom"}
KEEP = {"fid", "objectid", "oid", "ogc_fid"}  # identifier columns keep their names


def _words(name: str) -> list[str]:
    s = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", str(name))
    s = re.sub(r"([A-Z]+)([A-Z][a-z])", r"\1 \2", s)
    return [w for w in re.split(r"[^A-Za-z0-9]+", s) if w]


def convert(name: str, convention: str, max_length: int = 0) -> str:
    """A field or layer name in a naming convention, at most max_length characters (0: any length)."""
    if convention == "keep":
        out = str(name)
    else:
        w = _words(name) or ["field"]
        if convention == "snake_case":
            out = "_".join(x.lower() for x in w)
        elif convention == "lowercase":
            out = "".join(x.lower() for x in w)
        elif convention == "UPPERCASE":
            out = "_".join(x.upper() for x in w)
        elif convention == "camelCase":
            out = w[0].lower() + "".join(x[:1].upper() + x[1:].lower() for x in w[1:])
        else:
            out = "".join(x[:1].upper() + x[1:].lower() for x in w)
    if out[:1].isdigit():
        out = ("f_" if convention in ("snake_case", "UPPERCASE") else "f") + out
    if max_length and len(out) > max_length:
        out = out[:max_length].rstrip("_")
    return out


def _fields(g):
    return [c for c in g.columns if c != g.geometry.name]


def _name_map(cols, convention, max_length):
    """New names for the columns, unique and never a reserved word."""
    out, used = {}, set()
    for c in cols:
        if c.lower() in KEEP:
            out[c] = c
            used.add(c.lower())
            continue
        n = convert(c, convention, max_length)
        if n.lower() in RESERVED:
            n = convert(n + "_value" if convention == "snake_case" else n + "Value", convention, max_length)
        base, k = n, 2
        while n.lower() in used:
            sfx = f"_{k}" if convention in ("snake_case", "UPPERCASE") else str(k)
            n = (base[: max_length - len(sfx)] if max_length else base) + sfx
            k += 1
        used.add(n.lower())
        out[c] = n
    return out


def _is_text(s) -> bool:
    return s.dtype == object or pd.api.types.is_string_dtype(s)


def _text_cols(g):
    return [c for c in _fields(g) if _is_text(g[c])]


@tool("check_standards", "Check data standards", "Data",
      "Check a layer against data standards and naming conventions: field names (convention, length, reserved words, "
      "duplicates), the coordinate system, invalid, empty or duplicate geometry, duplicate records, empty fields and "
      "untidy text. Reads only; lists each issue with how to fix it.",
      [P("input", "vector", "Layer"),
       P("convention", "enum", "Field naming convention", "snake_case", options=CONVENTIONS),
       P("max_length", "integer", "Longest field name", 30, help="10 for shapefiles, 30 for most databases, 63 for PostgreSQL and GeoPackage; 0 for any"),
       P("crs", "crs", "Required coordinate system", required=False, help="for example EPSG:2277; empty to skip this check"),
       P("required_fields", "string", "Required fields", required=False, help="comma-separated field names every feature must have filled in")])
def check_standards(ctx, input, convention, max_length, crs, required_fields):
    l = ctx.ws.resolve(input)
    g = ctx.ws.read(input)
    rows: list[list] = []

    def issue(kind, what, n, fix):
        rows.append([kind, what, int(n), fix])

    cols = _fields(g)
    if convention != "keep":
        off = [c for c in cols if c.lower() not in KEEP and convert(c, convention) != c]
        if off:
            issue("Field names", f"Not {convention}: {', '.join(off[:8])}{'…' if len(off) > 8 else ''}", len(off), "Standardize fields")
    if max_length:
        long = [c for c in cols if len(c) > max_length]
        if long:
            issue("Field names", f"Longer than {max_length} characters: {', '.join(long[:6])}", len(long), "Standardize fields")
    res = [c for c in cols if c.lower() in RESERVED and c.lower() not in KEEP]
    if res:
        issue("Field names", f"Reserved words: {', '.join(res)}", len(res), "Standardize fields")
    lower = [c.lower() for c in cols]
    dup = sorted({c for c in cols if lower.count(c.lower()) > 1})
    if dup:
        issue("Field names", f"Same name in different case: {', '.join(dup)}", len(dup), "Standardize fields")
    if crs:
        from pyproj import CRS
        want = CRS.from_user_input(crs)
        if g.crs is None:
            issue("Coordinate system", "No coordinate system defined", len(g), f"Define coordinate reference system, then Reproject to {crs}")
        elif not CRS.from_user_input(g.crs).equals(want):
            issue("Coordinate system", f"In {g.crs.to_string()}, not {want.to_string()}", len(g), f"Reproject to {crs}")
    elif g.crs is None:
        issue("Coordinate system", "No coordinate system defined", len(g), "Define coordinate reference system")
    geom = g.geometry
    null = int(geom.isna().sum())
    if null:
        issue("Geometry", "Features with no geometry", null, "Clean data (drop features with no geometry)")
    empty = int((geom.notna() & geom.is_empty).sum())
    if empty:
        issue("Geometry", "Empty geometry", empty, "Clean data or Repair geometry")
    ok = geom.notna() & ~geom.is_empty
    bad = int((ok & ~geom.is_valid).sum())
    if bad:
        issue("Geometry", "Invalid geometry (self-intersections, bad rings)", bad, "Clean data or Repair geometry")
    kinds = set(geom[ok].geom_type.str.replace("Multi", "", regex=False))
    if len(kinds) > 1:
        issue("Geometry", f"Mixed geometry types: {', '.join(sorted(kinds))}", len(kinds), "Split by geometry type, or Multipart to singlepart")
    if ok.any():
        wkb = geom[ok].apply(lambda x: x.wkb)
        dgeo = int(wkb.duplicated().sum())
        if dgeo:
            issue("Duplicates", "Features with the same geometry as another", dgeo, "Clean data (remove duplicates by geometry)")
    if cols:
        drec = int(g[cols].astype(str).assign(_g=geom.apply(lambda x: x.wkb if x is not None else b"")).duplicated().sum())
        if drec:
            issue("Duplicates", "Exact duplicate records (same values and geometry)", drec, "Clean data (remove exact duplicates)")
    allnull = [c for c in cols if g[c].isna().all() or (_is_text(g[c]) and g[c].fillna("").astype(str).str.strip().eq("").all())]
    if allnull:
        issue("Fields", f"Empty in every feature: {', '.join(allnull[:8])}", len(allnull), "Clean data (drop empty fields)")
    for c in _text_cols(g):
        s = g[c].dropna().astype(str)
        sp = int((s != s.str.strip()).sum() + s.str.contains(r"\s{2,}", regex=True).sum())
        if sp:
            issue("Text", f"{c}: extra spaces", sp, "Clean data (tidy text)")
        blank = int(s.str.strip().eq("").sum())
        if blank:
            issue("Text", f"{c}: blank text instead of no value", blank, "Clean data (blanks to no value)")
    for f in [x.strip() for x in (required_fields or "").split(",") if x.strip()]:
        if f not in g.columns:
            issue("Required fields", f"{f} is missing", len(g), f"Add field {f}")
        else:
            v = g[f]
            n = int(v.isna().sum() + (v.astype(str).str.strip().eq("").sum() if _is_text(v) else 0))
            if n:
                issue("Required fields", f"{f} not filled in", n, "Fill it in with Calculate field, or in the table")
    ctx.table = {"columns": ["Check", "Issue", "Count", "How to fix"], "rows": rows}
    if not rows:
        return {"summary": f"{l.name} meets the standards checked: {convention} field names, {'the required coordinate system, ' if crs else ''}valid geometry, no duplicates"}
    kinds_ = sorted({r[0] for r in rows})
    return {"summary": f"{l.name}: {len(rows)} issue{'s' if len(rows) != 1 else ''} ({', '.join(kinds_).lower()}). The table lists each one and its fix."}


@tool("standardize_fields", "Standardize fields", "Data",
      "Rename fields to a naming convention (snake_case and others), shorten long names, avoid reserved words and "
      "clashing names, and optionally put fields in alphabetical order. Writes a standardized copy.",
      [P("input", "vector", "Layer"), P("convention", "enum", "Naming convention", "snake_case", options=CONVENTIONS),
       P("max_length", "integer", "Longest field name", 30, help="0 for any length"),
       P("sort", "bool", "Put fields in alphabetical order", False),
       P("output", "output", "Output name", "Standardized")])
def standardize_fields(ctx, input, convention, max_length, sort, output):
    g = ctx.ws.read(input).copy()
    l = ctx.ws.resolve(input)
    m = _name_map(_fields(g), convention, int(max_length or 0))
    g = g.rename(columns=m)
    if sort:
        g = g[sorted(_fields(g), key=str.lower) + [g.geometry.name]]
    changed = {a: b for a, b in m.items() if a != b}
    name = output if output != "Standardized" else f"{l.name} standardized"
    ctx.ws.write_vector(g, name, dict(l.style or {}) if l.id != "adhoc" else None, ctx)
    if changed:
        ctx.table = {"columns": ["Field", "Renamed to"], "rows": [[a, b] for a, b in changed.items()]}
    return {"summary": f"{len(changed)} field{'s' if len(changed) != 1 else ''} renamed to {convention}" if changed else f"Field names already follow {convention}"}


@tool("clean_data", "Clean data", "Data",
      "Clean a layer: tidy text (extra spaces, blanks to no value), drop fields that are empty everywhere, remove "
      "duplicate features, drop features with no geometry, repair invalid geometry and optionally reproject. Writes a "
      "cleaned copy and reports what changed.",
      [P("input", "vector", "Layer"),
       P("tidy_text", "bool", "Trim extra spaces in text", True),
       P("blanks_to_null", "bool", "Blank text becomes no value", True),
       P("drop_empty_fields", "bool", "Drop fields that are empty everywhere", True),
       P("duplicates", "enum", "Remove duplicates", "exact", options=["none", "exact", "geometry"], help="exact: same values and geometry; geometry: same geometry"),
       P("drop_null_geometry", "bool", "Drop features with no geometry", True),
       P("repair", "bool", "Repair invalid geometry", True),
       P("crs", "crs", "Reproject to", required=False),
       P("output", "output", "Output name", "Cleaned")])
def clean_data(ctx, input, tidy_text, blanks_to_null, drop_empty_fields, duplicates, drop_null_geometry, repair, crs, output):
    l = ctx.ws.resolve(input)
    g = ctx.ws.read(input).copy()
    n0, done = len(g), []
    if tidy_text or blanks_to_null:
        n = 0
        for c in _text_cols(g):
            s = g[c]
            if tidy_text:
                t = s.where(s.isna(), s.astype(str).str.strip().str.replace(r"\s{2,}", " ", regex=True))
                n += int((t.fillna("") != s.fillna("")).sum())
                s = t
            if blanks_to_null:
                b = s.notna() & s.astype(str).eq("")
                n += int(b.sum())
                s = s.mask(b)
            g[c] = s
        if n:
            done.append(f"tidied {n:,} text value{'s' if n != 1 else ''}")
    if drop_null_geometry:
        keep = g.geometry.notna() & ~g.geometry.is_empty
        if (~keep).any():
            done.append(f"dropped {int((~keep).sum()):,} with no geometry")
            g = g[keep]
    if repair and len(g):
        bad = ~g.geometry.is_valid
        if bad.any():
            g.loc[bad, g.geometry.name] = g.geometry[bad].make_valid()
            done.append(f"repaired {int(bad.sum()):,} geometr{'ies' if bad.sum() != 1 else 'y'}")
    if duplicates != "none" and len(g):
        wkb = g.geometry.apply(lambda x: x.wkb if x is not None else b"")
        key = wkb if duplicates == "geometry" else g[_fields(g)].astype(str).assign(_g=wkb)
        d = key.duplicated()
        if d.any():
            done.append(f"removed {int(d.sum()):,} duplicate{'s' if d.sum() != 1 else ''}")
            g = g[~d.values]
    if drop_empty_fields:
        empty = [c for c in _fields(g) if c.lower() not in KEEP and (g[c].isna().all() or (_is_text(g[c]) and g[c].fillna("").astype(str).str.strip().eq("").all()))]
        if empty:
            g = g.drop(columns=empty)
            done.append(f"dropped empty field{'s' if len(empty) != 1 else ''} {', '.join(empty)}")
    if crs:
        if g.crs is None:
            raise ToolError(f"{l.name} has no coordinate system to reproject from. Define it first.")
        g = g.to_crs(crs)
        done.append(f"reprojected to {crs}")
    if not len(g):
        raise ToolError(f"Nothing is left of {l.name} after cleaning")
    name = output if output != "Cleaned" else f"{l.name} cleaned"
    ctx.ws.write_vector(g, name, dict(l.style or {}) if l.id != "adhoc" else None, ctx)
    return {"summary": f"{l.name} cleaned: " + ("; ".join(done) if done else "nothing needed changing") + f" ({len(g):,} of {n0:,} features kept)"}


@tool("check_database", "Check database", "Data",
      "Report on a GeoPackage or SQLite database: each table and layer with its rows, geometry, coordinate system and "
      "spatial index, empty tables, table names that break the naming convention, and how much space a compact would "
      "free. Reads only.",
      [P("workspace", "path", "GeoPackage or SQLite database"),
       P("convention", "enum", "Table naming convention", "snake_case", options=CONVENTIONS)])
def check_database(ctx, workspace, convention):
    db = _db(ctx, workspace)
    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    try:
        rows, issues = [], 0
        geo = {}
        try:
            for t, gc, gt, srs in con.execute("SELECT table_name, column_name, geometry_type_name, srs_id FROM gpkg_geometry_columns"):
                geo[t] = (gc, gt, srs)
        except sqlite3.Error:
            pass
        tables = [r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'gpkg_%' AND name NOT LIKE 'rtree_%'")]
        for t in tables:
            n = con.execute(f'SELECT COUNT(*) FROM "{t}"').fetchone()[0]
            notes = []
            if not n:
                notes.append("empty")
            if convention != "keep" and convert(t, convention) != t:
                notes.append(f"not {convention}")
            if t in geo:
                has_idx = con.execute("SELECT 1 FROM sqlite_master WHERE name=?", (f"rtree_{t}_{geo[t][0]}",)).fetchone()
                if not has_idx:
                    notes.append("no spatial index")
                if geo[t][2] in (0, -1):
                    notes.append("no coordinate system")
            issues += bool(notes)
            rows.append([t, geo[t][1] if t in geo else "table", n, f"EPSG:{geo[t][2]}" if t in geo and geo[t][2] > 0 else "", "; ".join(notes) or "ok"])
        page, free = con.execute("PRAGMA page_size").fetchone()[0], con.execute("PRAGMA freelist_count").fetchone()[0]
    finally:
        con.close()
    ctx.table = {"columns": ["Table", "Geometry", "Rows", "Coordinate system", "Notes"], "rows": rows}
    mb = page * free / 1e6
    return {"summary": f"{Path(db).name}: {len(rows)} tables, {issues} with something to fix" + (f"; compacting would free {mb:.1f} MB" if mb >= 0.1 else "")}


@tool("compact_database", "Compact database", "Data",
      "Tidy a GeoPackage or SQLite database in place: rebuild missing spatial indexes, refresh statistics and compact the "
      "file (VACUUM). Changes the file but no data in it. Optionally deletes tables with no rows.",
      [P("workspace", "path", "GeoPackage or SQLite database"),
       P("drop_empty_tables", "bool", "Delete tables with no rows", False)],
      writes=True)
def compact_database(ctx, workspace, drop_empty_tables):
    db = _db(ctx, workspace)
    before = Path(db).stat().st_size
    open_here = {l.layer for l in ctx.ws.layers if l.kind == "vector" and Path(l.source).resolve() == Path(db).resolve()}
    done = []
    con = sqlite3.connect(db)
    try:
        con.enable_load_extension(False)
        geo = {}
        try:
            geo = {t: gc for t, gc in con.execute("SELECT table_name, column_name FROM gpkg_geometry_columns")}
        except sqlite3.Error:
            pass
        if drop_empty_tables:
            tables = [r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'gpkg_%' AND name NOT LIKE 'rtree_%'")]
            empty = [t for t in tables if t not in open_here and not con.execute(f'SELECT 1 FROM "{t}" LIMIT 1').fetchone()]
            for t in empty:
                con.execute(f'DROP TABLE "{t}"')
                for tbl in ("gpkg_contents", "gpkg_geometry_columns"):
                    try:
                        con.execute(f"DELETE FROM {tbl} WHERE table_name=?", (t,))
                    except sqlite3.Error:
                        pass
                geo.pop(t, None)
            if empty:
                done.append(f"deleted {len(empty)} empty table{'s' if len(empty) != 1 else ''} ({', '.join(empty)})")
        con.commit()
    finally:
        con.close()
    missing = []
    con = sqlite3.connect(db)
    try:
        missing = [(t, gc) for t, gc in geo.items() if not con.execute("SELECT 1 FROM sqlite_master WHERE name=?", (f"rtree_{t}_{gc}",)).fetchone()]
    finally:
        con.close()
    if missing:
        from osgeo import gdal
        ds = gdal.OpenEx(db, gdal.OF_VECTOR | gdal.OF_UPDATE)
        for t, gc in missing:
            ds.ExecuteSQL(f"SELECT CreateSpatialIndex('{t}', '{gc}')")
        ds = None
        done.append(f"built {len(missing)} spatial index{'es' if len(missing) != 1 else ''}")
    con = sqlite3.connect(db)
    try:
        con.execute("ANALYZE")
        con.execute("VACUUM")
    finally:
        con.close()
    after = Path(db).stat().st_size
    if before - after > 0:
        done.append(f"compacted from {before / 1e6:.1f} to {after / 1e6:.1f} MB")
    return {"summary": f"{Path(db).name}: " + ("; ".join(done) if done else "already tidy")}


def _db(ctx, path: str) -> str:
    from .data import _abs
    p = Path(_abs(ctx, str(path).split("|")[0]))
    if p.suffix.lower() not in (".gpkg", ".sqlite", ".db") or not p.is_file():
        raise ToolError("Choose a GeoPackage (.gpkg) or SQLite database file")
    return str(p)
