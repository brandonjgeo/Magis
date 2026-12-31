"""Network analysis on a line layer (roads): routes, service areas, facilities."""
from __future__ import annotations

import numpy as np

from ..registry import P, ToolError, tool
from ..workspace import distance_in_crs, projected, to_unit
from . import UNITS

IMPEDANCE = ["length", "travel time"]


class Net:
    def __init__(self, ctx, ref, impedance="length"):
        import networkx as nx
        from scipy.spatial import cKDTree
        g = projected(ctx.ws.read(ref), ctx.ws)
        if not g.geometry.geom_type.isin(["LineString", "MultiLineString"]).all():
            raise ToolError("The network must be a line layer")
        self.crs = g.crs
        self.G = nx.Graph()
        tol = 0.5
        speed_field = next((c for c in g.columns if "speed" in c.lower()), None)
        g = self._noded(g.explode(index_parts=False))
        for idx, row in g.iterrows():
            coords = list(row.geometry.coords)
            for a, b in zip(coords[:-1], coords[1:]):
                ka, kb = self.key(a, tol), self.key(b, tol)
                ln = float(np.hypot(b[0] - a[0], b[1] - a[1]))
                w = ln
                if impedance == "travel time":
                    spd = float(row[speed_field]) if speed_field and row[speed_field] else 25.0
                    w = to_unit(ln, self.crs, "miles") / max(spd, 1) * 60  # minutes
                self.G.add_edge(ka, kb, weight=w, length=ln, fid=int(idx))
        self.nodes = list(self.G.nodes)
        if not self.nodes:
            raise ToolError("The network has no lines")
        self.tree = cKDTree(np.array(self.nodes))
        self.impedance = impedance

    @staticmethod
    def _noded(g):
        """Split lines where they cross so the graph connects at intersections, keeping attributes."""
        import geopandas as gpd
        import shapely
        merged = shapely.unary_union(list(g.geometry))
        pieces = list(getattr(merged, "geoms", [merged]))
        mids = gpd.GeoSeries([p.interpolate(0.5, normalized=True) for p in pieces], crs=g.crs)
        src = g.copy()
        src["_src_fid"] = g.index
        src = src.reset_index(drop=True)
        tree = shapely.STRtree(list(src.geometry))
        idx = tree.nearest(list(mids))
        attrs = src.drop(columns=[src.geometry.name]).iloc[idx].reset_index(drop=True)
        out = gpd.GeoDataFrame(attrs, geometry=pieces, crs=g.crs)
        out.index = out.pop("_src_fid").values
        return out

    @staticmethod
    def key(p, tol):
        return (round(p[0] / tol) * tol, round(p[1] / tol) * tol)

    def snap(self, xy):
        _, i = self.tree.query(xy)
        return self.nodes[int(i)]

    def path_geom(self, path):
        from shapely.geometry import LineString
        return LineString(path) if len(path) > 1 else None

    def cost(self, path):
        return sum(self.G[a][b]["weight"] for a, b in zip(path[:-1], path[1:]))

    def length(self, path):
        return sum(self.G[a][b]["length"] for a, b in zip(path[:-1], path[1:]))


def _points_xy(ctx, pts, crs):
    from pyproj import Transformer
    tr = Transformer.from_crs("EPSG:4326", crs, always_xy=True)
    return [tr.transform(float(p[0]), float(p[1])) for p in pts]


def _layer_xy(ctx, ref, crs):
    g = ctx.ws.read(ref).to_crs(crs)
    c = g.geometry.representative_point()
    return g, list(zip(c.x, c.y))


def _cost_label(net):
    return "minutes" if net.impedance == "travel time" else "feet"


@tool("route", "Route", "Network", "Shortest path through stops in order along a road network.",
      [P("network", "vector", "Network lines", geom=["line"]), P("stops", "points", "Stops (pick on the map)"),
       P("impedance", "enum", "Impedance", "length", options=IMPEDANCE), P("output", "output", "Output name", "Route")])
def route(ctx, network, stops, impedance, output):
    import geopandas as gpd
    import networkx as nx
    if not stops or len(stops) < 2:
        raise ToolError("Pick at least two stops")
    net = Net(ctx, network, impedance)
    xy = _points_xy(ctx, stops, net.crs)
    nodes = [net.snap(p) for p in xy]
    full, cost = [], 0.0
    for a, b in zip(nodes[:-1], nodes[1:]):
        try:
            p = nx.shortest_path(net.G, a, b, weight="weight")
        except nx.NetworkXNoPath:
            raise ToolError("No path connects those stops")
        cost += net.cost(p)
        full.extend(p if not full else p[1:])
    ln = net.length(full)
    gdf = gpd.GeoDataFrame({"stops": [len(stops)], "length_ft": [round(to_unit(ln, net.crs, "feet"), 1)],
                            "cost": [round(cost, 2)], "cost_unit": [_cost_label(net)]},
                           geometry=[net.path_geom(full)], crs=net.crs)
    ctx.ws.write_vector(gdf, output, {"type": "single", "stroke": "#0a84ff", "width": 5}, ctx)
    return {"summary": f"Route through {len(stops)} stops: {to_unit(ln, net.crs, 'miles'):.2f} mi"}


@tool("service_area", "Service area", "Network", "Area reachable along the network within travel breaks.",
      [P("network", "vector", "Network lines", geom=["line"]), P("facilities", "points", "Facilities (pick on the map)"),
       P("breaks", "string", "Breaks, comma separated", "1000, 2000"), P("unit", "enum", "Unit", "feet", options=UNITS + ["minutes"]),
       P("output", "output", "Output name", "Service area")])
def service_area(ctx, network, facilities, breaks, unit, output):
    import geopandas as gpd
    import networkx as nx
    import shapely
    from shapely.geometry import LineString, MultiLineString
    imp = "travel time" if unit == "minutes" else "length"
    net = Net(ctx, network, imp)
    bks = sorted(float(b) for b in str(breaks).replace(";", ",").split(",") if b.strip())
    if not bks:
        raise ToolError("Give at least one break")
    xy = _points_xy(ctx, facilities, net.crs)
    rows, geoms = [], []
    for fi, p in enumerate(xy):
        src = net.snap(p)
        lim = bks[-1] if unit == "minutes" else distance_in_crs(bks[-1], unit, net.crs)
        dist = nx.single_source_dijkstra_path_length(net.G, src, cutoff=lim, weight="weight")
        for b in reversed(bks):
            bl = b if unit == "minutes" else distance_in_crs(b, unit, net.crs)
            segs = [LineString([a, c]) for a, c in net.G.edges() if dist.get(a, 1e18) <= bl and dist.get(c, 1e18) <= bl]
            if not segs:
                continue
            ml = MultiLineString(segs)
            poly = shapely.concave_hull(ml, ratio=0.3).buffer(distance_in_crs(60, "feet", net.crs))
            rows.append({"facility": fi + 1, "break": b, "unit": unit})
            geoms.append(poly)
    if not geoms:
        raise ToolError("Nothing is reachable within those breaks")
    gdf = gpd.GeoDataFrame(rows, geometry=geoms, crs=net.crs)
    ctx.ws.write_vector(gdf, output, {"type": "graduated", "field": "break", "ramp": "greens", "stroke": "#238b45", "width": 1, "fill_opacity": 0.35}, ctx)
    return {"summary": f"Service areas for {len(xy)} facilities at {', '.join(f'{b:g}' for b in bks)} {unit}"}


def _matrix(net, oxy, dxy):
    import networkx as nx
    on = [net.snap(p) for p in oxy]
    dn = [net.snap(p) for p in dxy]
    M = np.full((len(on), len(dn)), np.inf)
    paths = {}
    for i, o in enumerate(on):
        dist, pth = nx.single_source_dijkstra(net.G, o, weight="weight")
        for j, d in enumerate(dn):
            if d in dist:
                M[i, j] = dist[d]
                paths[(i, j)] = pth[d]
    return M, paths


@tool("closest_facility", "Closest facility", "Network", "Route each incident to its nearest facility over the network.",
      [P("network", "vector", "Network lines", geom=["line"]), P("incidents", "vector", "Incidents"),
       P("facilities", "vector", "Facilities"), P("output", "output", "Output name", "Closest facility routes")])
def closest_facility(ctx, network, incidents, facilities, output):
    import geopandas as gpd
    net = Net(ctx, network)
    gi, ixy = _layer_xy(ctx, incidents, net.crs)
    gf, fxy = _layer_xy(ctx, facilities, net.crs)
    M, paths = _matrix(net, ixy, fxy)
    rows, geoms = [], []
    for i in range(len(ixy)):
        j = int(np.argmin(M[i]))
        if not np.isfinite(M[i, j]):
            continue
        rows.append({"incident_fid": int(gi.index[i]), "facility_fid": int(gf.index[j]),
                     "length_ft": round(to_unit(M[i, j], net.crs, "feet"), 1)})
        geoms.append(net.path_geom(paths[(i, j)]))
    gdf = gpd.GeoDataFrame(rows, geometry=geoms, crs=net.crs)
    ctx.ws.write_vector(gdf, output, {"type": "single", "stroke": "#ff375f", "width": 3}, ctx)
    return {"summary": f"Routed {len(rows)} incidents to the closest of {len(fxy)} facilities"}


@tool("od_matrix", "Origin-destination matrix", "Network", "Network distance from every origin to every destination.",
      [P("network", "vector", "Network lines", geom=["line"]), P("origins", "vector", "Origins"),
       P("destinations", "vector", "Destinations"), P("output", "output", "Output name", "OD matrix")])
def od_matrix(ctx, network, origins, destinations, output):
    import pandas as pd
    net = Net(ctx, network)
    go, oxy = _layer_xy(ctx, origins, net.crs)
    gd, dxy = _layer_xy(ctx, destinations, net.crs)
    if len(oxy) * len(dxy) > 250000:
        raise ToolError("Too many origin and destination pairs; select fewer features")
    M, _ = _matrix(net, oxy, dxy)
    recs = [{"origin_fid": int(go.index[i]), "destination_fid": int(gd.index[j]),
             "length_ft": round(to_unit(M[i, j], net.crs, "feet"), 1) if np.isfinite(M[i, j]) else None}
            for i in range(len(oxy)) for j in range(len(dxy))]
    ctx.ws.write_table(pd.DataFrame(recs), output, ctx)
    return {"summary": f"{len(recs)} origin-destination pairs"}


@tool("location_allocation", "Location-allocation", "Network",
      "Choose the best facilities from candidates to minimize total travel to demand points (p-median).",
      [P("network", "vector", "Network lines", geom=["line"]), P("demand", "vector", "Demand points"),
       P("candidates", "vector", "Candidate facilities"), P("count", "integer", "Facilities to choose", 2),
       P("weight_field", "field", "Demand weight field", required=False, of="demand"),
       P("output", "output", "Output name", "Chosen facilities")])
def location_allocation(ctx, network, demand, candidates, count, weight_field, output):
    net = Net(ctx, network)
    gd, dxy = _layer_xy(ctx, demand, net.crs)
    gc, cxy = _layer_xy(ctx, candidates, net.crs)
    M, _ = _matrix(net, dxy, cxy)
    M = np.where(np.isfinite(M), M, M[np.isfinite(M)].max() * 10 if np.isfinite(M).any() else 1e9)
    wts = gd[weight_field].astype(float).to_numpy() if weight_field else np.ones(len(dxy))
    chosen: list[int] = []
    for _ in range(min(int(count), len(cxy))):
        best, bv = None, np.inf
        for j in range(len(cxy)):
            if j in chosen:
                continue
            v = float((wts * M[:, chosen + [j]].min(axis=1)).sum())
            if v < bv:
                best, bv = j, v
        chosen.append(best)
    # one swap pass (Teitz-Bart)
    improved = True
    while improved:
        improved = False
        cur = float((wts * M[:, chosen].min(axis=1)).sum())
        for k in range(len(chosen)):
            for j in range(len(cxy)):
                if j in chosen:
                    continue
                trial = chosen.copy()
                trial[k] = j
                v = float((wts * M[:, trial].min(axis=1)).sum())
                if v < cur - 1e-9:
                    chosen, cur, improved = trial, v, True
    out = gc.iloc[chosen].copy().to_crs(net.crs)
    assign = M[:, chosen].argmin(axis=1)
    out["demand_count"] = [int((assign == k).sum()) for k in range(len(chosen))]
    out["rank"] = range(1, len(chosen) + 1)
    ctx.ws.write_vector(out, output, {"type": "single", "fill": "#ff375f", "stroke": "#ffffff", "radius": 8}, ctx)
    return {"summary": f"Chose {len(chosen)} of {len(cxy)} candidates; total weighted distance {to_unit(cur, net.crs, 'miles'):,.2f} mi"}
