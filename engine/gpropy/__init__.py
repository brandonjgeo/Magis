"""gpropy: GIS Pro in Python.

Everything GIS Pro desktop analyses and processes, and everything GIS Pro Enterprise administers,
from a Python script, a notebook or the command line.

    import gpropy as gp

    p = gp.open_project("C:/GIS Projects/Cedar Creek/Cedar Creek floodplain.gispro")
    buf = gp.buffer("Cedar Creek", distance=500, unit="feet")       # any of the 119 tools
    hits = gp.clip("Parcels", buf.output)
    hits.read().head()                                                # a GeoDataFrame
    gp.raster.slope("Lidar DEM, 1 m")                                 # tools by Toolbox category
    gp.select_by_attribute("Parcels", "zoning = 'R-1'")             # selections are tools too
    p.desktop.layer.table(id=p["Parcels"].id)                          # every other desktop action
    p.save()

    ent = gp.Enterprise("http://localhost:8790", "admin")             # portal administration
    ent.users.create("ana", password="...", role="creator")
    ent.teams.create("Floodplain mapping", members=["ana"])

Areas:
    gp.Project, gp.open_project, gp.new_project, gp.current   projects, layers and results
    gp.<tool>(...), gp.tools(), gp.tool_help(name)            geoprocessing tools
    gp.analysis, gp.raster, gp.data, gp.stats, gp.network,
    gp.imagery, gp.carto, gp.lidar, gp.grass                  the same tools, by category
    Project.desktop                                           every GIS Pro desktop action
    gp.crs                                                    coordinate systems
    gp.teams                                                  working on projects together
    gp.Enterprise, gp.enterprise.serve                        GIS Pro Enterprise
"""
from __future__ import annotations

from gispro_engine import __version__ as engine_version

from . import crs, desktop, enterprise, teams
from ._core import GproError, Layer, Project, Result, current, new_project, open_project, set_current
from ._tools import CATEGORIES, ToolGroup, function, tool_help, tools
from .enterprise import Enterprise, EnterpriseError

__version__ = "0.1.0"

analysis = ToolGroup("Analysis")
raster = ToolGroup("Raster")
data = ToolGroup("Data")
stats = ToolGroup("Statistics")
network = ToolGroup("Network")
imagery = ToolGroup("Imagery")
carto = ToolGroup("Cartography")
lidar = ToolGroup("3D and lidar")
grass = ToolGroup("GRASS")

__all__ = [
    "Project", "Layer", "Result", "GproError", "current", "open_project", "new_project", "set_current",
    "tools", "tool_help", "function", "Enterprise", "EnterpriseError", "crs", "desktop", "enterprise", "teams",
    "analysis", "raster", "data", "stats", "network", "imagery", "carto", "lidar", "grass", "read",
]


def read(layer, project: Project | None = None):
    """A layer of the current project (or a file path) as a GeoDataFrame."""
    p = project or current()
    if isinstance(layer, Layer) or (isinstance(layer, str) and layer in p):
        return p.read(layer)
    import geopandas as gpd
    path, _, sub = str(layer).partition("|")
    return gpd.read_file(path, layer=sub or None)


def __getattr__(name: str):
    # gp.buffer(...), gp.slope(...): every tool, made on first use
    if name.startswith("_"):
        raise AttributeError(name)
    try:
        return function(name)
    except AttributeError:
        raise AttributeError(f"module 'gpropy' has no attribute '{name}' (and GIS Pro has no tool by that name; gpropy.tools() lists them)") from None


def __dir__():
    return sorted(set(globals()) | {t["name"] for t in tools()})
