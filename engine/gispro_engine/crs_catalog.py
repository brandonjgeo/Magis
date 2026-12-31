# SPDX-License-Identifier: Apache-2.0
"""Coordinate systems: search PROJ's catalog (EPSG, ESRI, IAU and others), describe a system,
list datum transformations between two, and combine a horizontal system with a vertical datum.

Everything is answered from the PROJ database that ships with GIS Pro, so it works offline.
Datum grids for the most accurate transformations can be fetched from the PROJ CDN when the user
turns that on (pyproj's network setting).
"""
from __future__ import annotations

import re
from functools import lru_cache

from .registry import ToolError

# The bodies GIS Pro can map. IAU_2015 codes are the body's code times 100 (Mars 499 -> 49900...).
BODIES = {
    "Earth": {"radius": 6371008.8, "geographic": "EPSG:4326"},
    "Moon": {"radius": 1737400.0, "geographic": "IAU_2015:30100"},
    "Mars": {"radius": 3396190.0, "geographic": "IAU_2015:49900"},
    "Mercury": {"radius": 2439400.0, "geographic": "IAU_2015:19900"},
    "Venus": {"radius": 6051800.0, "geographic": "IAU_2015:29900"},
    "Ceres": {"radius": 470000.0, "geographic": "IAU_2015:200000100"},
    "Vesta": {"radius": 255000.0, "geographic": "IAU_2015:200000400"},
    "Io": {"radius": 1821490.0, "geographic": "IAU_2015:50100"},
    "Europa": {"radius": 1560800.0, "geographic": "IAU_2015:50200"},
    "Ganymede": {"radius": 2631200.0, "geographic": "IAU_2015:50300"},
    "Callisto": {"radius": 2410300.0, "geographic": "IAU_2015:50400"},
    "Titan": {"radius": 2575000.0, "geographic": "IAU_2015:60600"},
    "Enceladus": {"radius": 252100.0, "geographic": "IAU_2015:60200"},
    "Pluto": {"radius": 1188300.0, "geographic": "IAU_2015:99900"},
    "Charon": {"radius": 606000.0, "geographic": "IAU_2015:90100"},
}
KINDS = {
    "projected": {"PROJECTED_CRS"},
    "geographic": {"GEOGRAPHIC_2D_CRS", "GEOGRAPHIC_3D_CRS"},
    "vertical": {"VERTICAL_CRS"},
    "compound": {"COMPOUND_CRS"},
    "geocentric": {"GEOCENTRIC_CRS"},
}
# A few well-known systems shown first when nothing is typed.
COMMON = ["EPSG:4326", "EPSG:3857", "EPSG:4269", "EPSG:5070", "EPSG:32614", "EPSG:2277", "EPSG:6588",
          "EPSG:8857", "ESRI:54030", "ESRI:54009", "EPSG:3035", "EPSG:3413", "EPSG:3031", "EPSG:27700"]


def _body_of(auth: str, name: str) -> str:
    if auth == "IAU_2015":
        return name.split(" (")[0].strip()
    m = re.match(r"^(?:GCS_)?([A-Z][a-z]+)_\d{4}", name)
    if auth == "ESRI" and m and m.group(1) in BODIES and m.group(1) != "Earth":
        return m.group(1)
    for b in BODIES:
        if b != "Earth" and (name.startswith(b + "_") or name.startswith("GCS_" + b)):
            return b
    return "Earth"


@lru_cache(maxsize=1)
def catalog() -> list[dict]:
    from pyproj.database import query_crs_info
    out = []
    for i in query_crs_info():
        a = i.area_of_use
        out.append({
            "code": f"{i.auth_name}:{i.code}", "name": i.name, "type": i.type.name, "auth": i.auth_name,
            "deprecated": i.deprecated, "method": i.projection_method_name or "",
            "area": a.name if a else "", "bounds": [a.west, a.south, a.east, a.north] if a else None,
            "body": _body_of(i.auth_name, i.name),
        })
    return out


def _kind(t: str) -> str:
    for k, v in KINDS.items():
        if t in v:
            return k
    return "other"


def _overlaps(b, bbox) -> bool:
    if not b or not bbox:
        return True
    w, s, e, n = b
    if w > e:  # crosses the antimeridian
        return not (bbox[1] > n or bbox[3] < s)
    return not (bbox[0] > e or bbox[2] < w or bbox[1] > n or bbox[3] < s)


def search(q: str = "", kind: str = "", body: str = "Earth", bbox=None, limit: int = 200, deprecated: bool = False) -> dict:
    """Systems whose name, code, area or method matches every word of q, best matches first."""
    q = (q or "").strip()
    words = [w for w in re.split(r"[\s,]+", q.lower()) if w]
    code_q = re.sub(r"^epsg\s*:?\s*", "", q.lower()) if re.match(r"^(epsg\s*:?\s*)?\d+$", q.lower()) else ""
    res = []
    for c in catalog():
        if not deprecated and c["deprecated"]:
            continue
        if body and c["body"] != body:
            continue
        if kind and _kind(c["type"]) != kind:
            continue
        if bbox and not _overlaps(c["bounds"], bbox):
            continue
        if words:
            hay = f'{c["code"]} {c["name"]} {c["area"]} {c["method"]}'.lower()
            if code_q:
                if c["code"].split(":")[1] != code_q and not c["code"].lower().endswith(":" + code_q):
                    continue
            elif not all(w in hay for w in words):
                continue
        res.append(c)

    def rank(c):
        n = c["name"].lower()
        score = 0
        if q and (c["code"].lower() == q.lower() or c["code"].split(":")[1] == q):
            score -= 100
        if q and n.startswith(q.lower()):
            score -= 20
        if words and all(w in n for w in words):
            score -= 40  # the name matches, not just the area of use
        elif words and any(w in n for w in words):
            score -= 10
        if c["auth"] == "EPSG":
            score -= 5
        if c["code"] in COMMON:
            score -= (50 - COMMON.index(c["code"])) if not q else 8
        if c["bounds"] and bbox:  # smaller areas of use that still cover the view are more specific
            w, s, e, nn = c["bounds"]
            score += min(10, ((e - w) % 361) * (nn - s) / 6000)
        return (score, len(n))
    res.sort(key=rank)
    return {"total": len(res), "results": [{k: v for k, v in c.items()} | {"kind": _kind(c["type"])} for c in res[:limit]]}


def _parse(code):
    from pyproj import CRS
    try:
        return CRS.from_user_input(code)
    except Exception as e:  # noqa: BLE001
        raise ToolError(f"Not a coordinate system GIS Pro knows: {code}") from e


def info(code: str) -> dict:
    c = _parse(code)
    a = c.area_of_use
    ell = c.ellipsoid
    out = {
        "code": code, "name": c.name, "type": c.type_name, "kind": "compound" if c.is_compound else
        "projected" if c.is_projected else "vertical" if c.is_vertical else "geographic" if c.is_geographic else "other",
        "area": a.name if a else "", "bounds": [a.west, a.south, a.east, a.north] if a else None,
        "datum": c.datum.name if c.datum else "", "ellipsoid": ell.name if ell else "",
        "semi_major": ell.semi_major_metre if ell else None, "inverse_flattening": ell.inverse_flattening if ell else None,
        "prime_meridian": c.prime_meridian.name if c.prime_meridian else "",
        "units": sorted({ax.unit_name for ax in c.axis_info}), "axes": [f"{ax.name} ({ax.direction}, {ax.unit_name})" for ax in c.axis_info],
        "method": "", "parameters": [], "proj4": "", "wkt": c.to_wkt(pretty=True),
        "body": _body_of((code.split(":")[0] if ":" in code else ""), c.name) if ":" in code else "Earth",
        "horizontal": None, "vertical": None,
    }
    try:
        out["proj4"] = c.to_proj4()
    except Exception:  # noqa: BLE001
        pass
    if ell and ell.semi_major_metre and out["body"] == "Earth":
        r = ell.semi_major_metre
        for b, v in BODIES.items():
            if b != "Earth" and abs(r - v["radius"]) / v["radius"] < 0.02 and abs(r - 6378137) > 100000:
                out["body"] = b
    if c.is_compound:
        h, v = c.sub_crs_list[0], c.sub_crs_list[-1]
        out["horizontal"] = {"name": h.name, "code": _code_of(h)}
        out["vertical"] = {"name": v.name, "code": _code_of(v), "datum": v.datum.name if v.datum else ""}
        pc = h
    else:
        pc = c
    if c.is_vertical:
        out["vertical"] = {"name": c.name, "code": code, "datum": c.datum.name if c.datum else ""}
    op = getattr(pc, "coordinate_operation", None)
    if op is not None:
        out["method"] = op.method_name
        out["parameters"] = [{"name": p.name, "value": p.value, "unit": p.unit_name} for p in op.params]
    return out


def _code_of(c) -> str:
    try:
        a = c.to_authority(min_confidence=70)
        return f"{a[0]}:{a[1]}" if a else ""
    except Exception:  # noqa: BLE001
        return ""


def compound(horizontal: str, vertical: str) -> dict:
    """A compound system from a horizontal system and a vertical datum ('EPSG:2277+5703' style when both have codes)."""
    from pyproj import CRS
    from pyproj.crs import CompoundCRS
    h, v = _parse(horizontal), _parse(vertical)
    if h.is_compound:
        h = h.sub_crs_list[0]
    if not v.is_vertical:
        raise ToolError(f"{v.name} is not a vertical coordinate system")
    hc, vc = _code_of(h), _code_of(v)
    if hc and vc and hc.split(":")[0] == vc.split(":")[0] == "EPSG":
        code = f"{hc}+{vc.split(':')[1]}"
        CRS.from_user_input(code)
        return {"code": code, "name": f"{h.name} + {v.name}"}
    cc = CompoundCRS(name=f"{h.name} + {v.name}", components=[h, v])
    return {"code": cc.to_wkt(), "name": cc.name}


def transformations(source: str, target: str, bbox=None) -> dict:
    """The ways PROJ can transform between two systems, most accurate first, with any missing grids."""
    from pyproj import network
    from pyproj.aoi import AreaOfInterest
    from pyproj.transformer import TransformerGroup
    s, t = _parse(source), _parse(target)
    aoi = AreaOfInterest(*bbox) if bbox else None
    try:
        g = TransformerGroup(s, t, always_xy=True, area_of_interest=aoi)
    except Exception as e:  # noqa: BLE001
        raise ToolError(f"PROJ can't transform between these systems: {e}") from e
    ops = []
    for i, tr in enumerate(g.transformers):
        ops.append({"index": i, "name": re.sub(r" \(with axis order normalized for visualization\)", "", tr.description or tr.name),
                    "accuracy": tr.accuracy if tr.accuracy and tr.accuracy > 0 else None, "available": True,
                    "pipeline": tr.definition, "area": tr.area_of_use.name if tr.area_of_use else "", "grids": []})
    for op in g.unavailable_operations:
        grids = [gr.short_name for gr in op.grids if not gr.available]
        ops.append({"index": None, "name": op.name, "accuracy": op.accuracy if op.accuracy and op.accuracy > 0 else None,
                    "available": False, "pipeline": "", "area": op.area_of_use.name if op.area_of_use else "", "grids": grids})
    ops.sort(key=lambda o: (not o["available"], o["accuracy"] if o["accuracy"] is not None else 1e9))
    return {"source": s.name, "target": t.name, "operations": ops, "network": network.is_network_enabled(),
            "best_available": g.best_available}


def set_grid_download(on: bool) -> bool:
    """Let PROJ fetch datum grids from cdn.proj.org when a transformation needs one."""
    from pyproj import network
    network.set_network_enabled(bool(on))
    return network.is_network_enabled()


def body_of_crs(crs) -> str:
    """The body a CRS is on ('Earth' for terrestrial systems)."""
    from pyproj import CRS
    c = crs if isinstance(crs, CRS) else _parse(crs)
    ell = c.ellipsoid
    if ell is None:
        return "Earth"
    r = ell.semi_major_metre
    if abs(r - 6378137) < 50000:
        return "Earth"
    best, d = "Earth", 1e18
    for b, v in BODIES.items():
        if b == "Earth":
            continue
        dd = abs(r - v["radius"]) / v["radius"]
        if dd < d:
            best, d = b, dd
    return best if d < 0.05 else "Earth"


def display_crs(crs):
    """The geographic system a layer is drawn in: WGS 84 on Earth, the body's own lon/lat elsewhere."""
    b = body_of_crs(crs)
    return "EPSG:4326" if b == "Earth" else BODIES[b]["geographic"]
