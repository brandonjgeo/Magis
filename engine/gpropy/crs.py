"""Coordinate systems: find them, read about them, combine and transform.

    gp.crs.search("texas central")          # projected, geographic and vertical systems, best first
    gp.crs.info("EPSG:2277")                # name, units, datum, area of use
    gp.crs.compound("EPSG:2277", "EPSG:5703")
    gp.crs.transformations("EPSG:4267", "EPSG:4269")
"""
from __future__ import annotations

from gispro_engine import crs_catalog as _c

__all__ = ["search", "info", "compound", "transformations"]


def search(text: str = "", kind: str = "", body: str = "Earth", bbox=None, limit: int = 50, deprecated: bool = False) -> list[dict]:
    """Systems matching every word of ``text``. ``kind``: projected, geographic, vertical, compound or geocentric.

    ``bbox`` (west, south, east, north in degrees) keeps systems whose area of use overlaps it.
    """
    r = _c.search(text, kind, body, bbox, limit, deprecated)
    return r.get("results", r) if isinstance(r, dict) else r


def info(code: str) -> dict:
    """Everything about one system: name, kind, units, datum, ellipsoid, area of use, WKT."""
    return _c.info(code)


def compound(horizontal: str, vertical: str) -> dict:
    """A compound system: a horizontal system with a vertical datum (heights)."""
    return _c.compound(horizontal, vertical)


def transformations(source: str, target: str, bbox=None) -> list[dict]:
    """The ways to transform between two systems, most accurate first."""
    r = _c.transformations(source, target, bbox)
    return r.get("operations", r) if isinstance(r, dict) else r
