// A web map definition, turned into a MapLibre style. Layers use the same style description as GIS Pro desktop.
import type maplibregl from "maplibre-gl";
import { DASHES, MARKER_BASE, ZERO, arrowImage, markerImage, patternImage, rampN } from "./symbols";

export type View = { center: [number, number]; zoom: number; bearing?: number; pitch?: number };
export type WebLayer = {
  id: string; title: string; kind: "vector" | "tiles" | "image";
  item?: string; url?: string; coordinates?: number[][];
  geometry?: string | null; fields?: { name: string; type: string }[];
  visible: boolean; opacity: number; style: any;
  popup?: { enabled: boolean; title?: string; fields?: string[] };
  minzoom?: number; maxzoom?: number; attribution?: string;
  /** A raster's values (Terrarium-encoded PNG over the same footprint), so it can be raised as a 3D surface. */
  elevation?: { url: string; coordinates: number[][]; base: number; encoding?: string };
  /** The group layer it's in (an id in WebMap.groups). */
  group?: string;
};
/** A group layer: its layers sit together in the list, and turning it off hides them all. */
export type WebGroup = { id: string; title: string; visible: boolean; open?: boolean };
/** 2D, 3D (tilted, with elevation) or the globe; terrain is world elevation unless a raster is chosen as the surface. */
export type Scene = { mode?: "2d" | "3d" | "globe"; terrain?: boolean; exaggeration?: number };
export type MapWidgetDef = { id: string; type: "summary" | "chart" | "histogram" | "filter" | "time" | "list"; layer: string; field?: string; agg?: string; vfield?: string; title?: string };
export type WebMap = { basemap: string; view: View; layers: WebLayer[]; groups?: WebGroup[]; bookmarks?: { name: string; view: View }[]; legend?: boolean; search?: boolean;
  scene?: Scene; widgets?: MapWidgetDef[] };

/** The raster raised as the 3D surface: the top visible one with "Show as a 3D surface" on. */
export const surfaceLayer = (wm: WebMap) => drawnLayers(wm.layers, wm.groups).find((l) => l.visible && l.elevation && l.style?.surface);
const WORLD_DEM = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png";
/** A raster's elevation image cut into terrain tiles in the browser (see MapView's gpelev protocol). */
export function elevTiles(e: NonNullable<WebLayer["elevation"]>) {
  const xs = e.coordinates.map((c) => c[0]), ys = e.coordinates.map((c) => c[1]);
  const q = new URLSearchParams({ u: e.url, b: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].join(","), z: String(e.base ?? 0) });
  return [`gpelev://t/{z}/{x}/{y}?${q}`];
}

/** The layers as they draw: a layer in a group that's off doesn't. */
export function drawnLayers(layers: WebLayer[], groups?: WebGroup[]): WebLayer[] {
  const off = new Set((groups || []).filter((g) => !g.visible).map((g) => g.id));
  return off.size ? layers.map((l) => (l.visible && l.group && off.has(l.group) ? { ...l, visible: false } : l)) : layers;
}
/** Keep each group's layers together (where its topmost layer is) and drop groups with no layers. */
export function tidyGroups(wm: WebMap): WebMap {
  const known = new Map((wm.groups || []).map((g) => [g.id, g]));
  const ls = wm.layers.map((l) => (l.group && !known.has(l.group) ? { ...l, group: undefined } : l));
  const out: WebLayer[] = [];
  const placed = new Set<string>();
  for (const l of ls) {
    if (!l.group) out.push(l);
    else if (!placed.has(l.group)) { placed.add(l.group); out.push(...ls.filter((x) => x.group === l.group)); }
  }
  return { ...wm, layers: out, groups: (wm.groups || []).filter((g) => placed.has(g.id)) };
}

export const DEFAULT_VIEW: View = { center: [-98.5, 39.5], zoom: 3.4 };
export const emptyMap = (): WebMap => ({ basemap: "light", view: { ...DEFAULT_VIEW }, layers: [], bookmarks: [], legend: true });

export const BASEMAPS: Record<string, { name: string; tiles: string[]; attribution: string; bg: string; thumb: string; maxzoom?: number; dark?: boolean; overlays?: string[][] }> = {
  light: { name: "Light gray", tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}"], attribution: "Esri, HERE, Garmin, © OpenStreetMap contributors", bg: "#f2f0ea", thumb: "linear-gradient(135deg,#f2f0ea 55%,#a8d3f2 55%)", maxzoom: 16 },
  dark: { name: "Dark gray", tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}"], attribution: "Esri, HERE, Garmin, © OpenStreetMap contributors", bg: "#1e2124", thumb: "linear-gradient(135deg,#1e2124 55%,#1f3a52 55%)", maxzoom: 16, dark: true },
  streets: { name: "Streets", tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"], attribution: "© OpenStreetMap contributors", bg: "#f2efe9", thumb: "linear-gradient(135deg,#f2efe9 55%,#aad3df 55%)", maxzoom: 19 },
  topo: { name: "Topographic", tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}"], attribution: "Esri, HERE, Garmin, USGS, © OpenStreetMap contributors", bg: "#e7dfc6", thumb: "linear-gradient(135deg,#e7dfc6 55%,#8cc3e6 55%)", maxzoom: 19 },
  imagery: { name: "Imagery", tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"], attribution: "Imagery © Esri, Maxar, Earthstar Geographics", bg: "#5b6b4a", thumb: "linear-gradient(135deg,#5b6b4a 55%,#2f4e63 55%)", maxzoom: 19, dark: true },
  hybrid: { name: "Imagery with labels", tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"], overlays: [["https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}"], ["https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}"]], attribution: "Imagery © Esri, Maxar, Earthstar Geographics · Labels © Esri, HERE, Garmin", bg: "#5b6b4a", thumb: "linear-gradient(135deg,#5b6b4a 55%,#2f4e63 55%)", maxzoom: 19, dark: true },
  oceans: { name: "Oceans", tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/Ocean/World_Ocean_Base/MapServer/tile/{z}/{y}/{x}"], attribution: "Esri, GEBCO, NOAA, National Geographic, Garmin, HERE", bg: "#b7d3e3", thumb: "linear-gradient(135deg,#d9e6c9 45%,#7fb2d1 45%)", maxzoom: 13 },
  none: { name: "None", tiles: [], attribution: "", bg: "#f2f0ea", thumb: "linear-gradient(135deg,#f7f6f2,#ecebe6)" },
};
// desktop basemap names that differ
const ALIAS: Record<string, string> = { terrain: "topo", auto: "light" };
export const basemapKey = (b?: string) => (b && BASEMAPS[b] ? b : ALIAS[b || ""] || "light");

const FONT = (italic?: boolean, bold?: boolean) => [italic ? "Open Sans Italic" : bold ? "Open Sans Semibold" : "Open Sans Regular"];
const EMPTY = { type: "FeatureCollection", features: [] };

export function colorExpr(st: any, fallback = "#0a84ff"): any {
  if (st?.type === "categorized" && st.field) {
    const pairs = Object.entries(st.colors || {}).flatMap(([k, c]) => [k, c]);
    return pairs.length ? ["match", ["to-string", ["get", st.field]], ...pairs, st.show_other === false ? "rgba(0,0,0,0)" : st.other || ZERO] : fallback;
  }
  if (st?.type === "graduated" && st.field && st.breaks?.length) {
    const cols: string[] = st.colors;
    const out: any[] = ["step", ["to-number", ["get", st.field], 0], cols[0]];
    st.breaks.slice(1, cols.length).forEach((b: number, i: number) => out.push(b, cols[i + 1]));
    return out;
  }
  if (st?.type === "bivariate" && st.field && st.field2 && st.breaks?.length > 1 && st.breaks2?.length > 1) {
    // a 3 x 3 grid: the class of the first field across, the second field up
    const cls = (f: string, br: number[]) => ["step", ["to-number", ["get", f], br[0]], 0, ...br.slice(1, -1).flatMap((b, i) => [b, i + 1])];
    const n = Math.max(1, (st.breaks.length || 2) - 1);
    return ["to-color", ["at", ["+", cls(st.field, st.breaks), ["*", n, cls(st.field2, st.breaks2)]], ["literal", st.colors || []]], st.other || ZERO];
  }
  if (st?.type === "multivariate" && st.fields?.length) {
    // up to three fields mixed into one color: the first drives red, the second green, the third blue
    const ch = (i: number) => {
      const f = st.fields[i];
      if (!f) return 60;
      const lo = st.mins?.[i] ?? 0, hi = st.maxs?.[i] ?? 1;
      return ["*", 255, ["max", 0, ["min", 1, ["/", ["-", ["to-number", ["get", f], lo], lo], Math.max(1e-12, hi - lo)]]]];
    };
    return ["rgb", ch(0), ch(1), ch(2)];
  }
  return st?.fill ?? st?.stroke ?? fallback;
}

function mapColors(expr: any, fn: (c: string) => any): any {
  if (typeof expr === "string") return fn(expr);
  if (!Array.isArray(expr)) return expr;
  if (expr[0] === "match") return ["match", expr[1], ...expr.slice(2, -1).map((v: any, i: number) => (i % 2 ? fn(v) : v)), fn(expr[expr.length - 1])];
  if (expr[0] === "step") return ["step", expr[1], fn(expr[2]), ...expr.slice(3).map((v: any, i: number) => (i % 2 ? fn(v) : v))];
  return expr;
}

const sizeExpr = (s: any, a: number, b: number) =>
  ["interpolate", ["linear"], ["to-number", ["get", s.field], s.min ?? 0], s.min ?? 0, a, Math.max(s.max ?? 1, (s.min ?? 0) + 1e-9), b];

/** Images are named by what they draw, so the map can make any of them when it first needs it. */
export function makeImage(id: string): ImageData | null {
  const p = id.split("|");
  if (p[0] === "mk") return markerImage(p[1], p[2], p[3], Number(p[4]));
  if (p[0] === "pat") return patternImage(p[1], p[2]);
  if (p[0] === "arr") return arrowImage(p[1]);
  return null;
}

export const srcId = (l: WebLayer) => `src-${l.id}`;
export const prefix = (l: WebLayer) => `wl-${l.id}-`;

export function vectorLayers(l: WebLayer, filter?: any): any[] {
  const s = l.style || {};
  const pre = prefix(l), src = srcId(l);
  const op = l.opacity ?? 1;
  const out: any[] = [];
  const prop = s.type === "proportional" && s.field;
  const col = prop ? (l.geometry === "line" ? s.stroke || ZERO : s.fill || ZERO) : colorExpr(s);
  const vis = l.visible ? "visible" : "none";
  const zoom = { ...(l.minzoom != null || s.min_zoom != null ? { minzoom: l.minzoom ?? s.min_zoom } : {}), ...(l.maxzoom != null || s.max_zoom != null ? { maxzoom: l.maxzoom ?? s.max_zoom } : {}) };
  const f = (extra?: any) => {
    const parts = [extra, filter].filter(Boolean);
    return parts.length ? { filter: parts.length === 1 ? parts[0] : ["all", ...parts] } : {};
  };
  const geom = l.geometry || "point";
  if (geom === "polygon") {
    out.push({ id: pre + "fill", type: "fill", source: src, layout: { visibility: vis }, ...zoom, ...f(),
      paint: { "fill-color": col, "fill-opacity": s.no_fill ? 0 : (s.fill_opacity ?? 0.6) * op } });
    if (s.pattern && s.pattern !== "none")
      out.push({ id: pre + "pat", type: "fill", source: src, layout: { visibility: vis }, ...zoom, ...f(), paint: { "fill-pattern": `pat|${s.pattern}|${s.pattern_color || s.stroke || "#555555"}`, "fill-opacity": op } });
    const dash = DASHES[s.outline_dash || "solid"];
    out.push({ id: pre + "line", type: "line", source: src, layout: { visibility: vis, "line-join": "round" }, ...zoom, ...f(),
      paint: { "line-color": s.stroke || "#ffffff", "line-width": s.width ?? 1.2, "line-opacity": s.no_outline ? 0 : op, ...(dash ? { "line-dasharray": dash } : {}) } });
  } else if (geom === "line") {
    const width = prop ? sizeExpr(s, ...((s.sizes || [1, 8]) as [number, number])) : s.width ?? 2;
    const color = s.type === "single" || prop ? s.stroke || "#5aa9e6" : col;
    const dash = DASHES[s.dash === true ? "dash" : s.dash || "solid"];
    if (s.casing)
      out.push({ id: pre + "case", type: "line", source: src, layout: { visibility: vis, "line-join": "round", "line-cap": "round" }, ...zoom, ...f(),
        paint: { "line-color": s.casing, "line-width": prop ? ["+", width, 2 * (s.casing_width ?? 1)] : (s.width ?? 2) + 2 * (s.casing_width ?? 1), "line-opacity": op } });
    out.push({ id: pre + "line", type: "line", source: src, layout: { visibility: vis, "line-join": "round", "line-cap": dash ? "butt" : "round" }, ...zoom, ...f(),
      paint: { "line-color": color, "line-width": width, "line-opacity": op, ...(dash ? { "line-dasharray": dash } : {}) } });
    if (s.arrows)
      out.push({ id: pre + "arr", type: "symbol", source: src, ...zoom, ...f(),
        layout: { visibility: vis, "symbol-placement": "line", "symbol-spacing": s.arrow_spacing ?? 90, "icon-image": mapColors(color, (c) => `arr|${c}`), "icon-size": Math.max(0.7, (s.width ?? 2) / 2.5), "icon-allow-overlap": true, "icon-rotation-alignment": "map" },
        paint: { "icon-opacity": op } });
  } else {
    const radius = prop ? sizeExpr(s, ...((s.sizes || [3, 16]) as [number, number])) : s.radius ?? 5;
    const unclustered = s.type === "cluster" ? ["!", ["has", "point_count"]] : undefined;
    if (s.type === "heatmap") {
      const cs = rampN(s.ramp || "Heat", 5);
      out.push({ id: pre + "heat", type: "heatmap", source: src, layout: { visibility: vis }, ...zoom, ...f(),
        paint: { "heatmap-radius": s.heat_radius ?? 24, "heatmap-intensity": s.intensity ?? 1, "heatmap-opacity": op * 0.9,
          "heatmap-weight": s.field ? ["interpolate", ["linear"], ["to-number", ["get", s.field], 0], s.min ?? 0, 0, Math.max(s.max ?? 1, (s.min ?? 0) + 1e-9), 1] : 1,
          "heatmap-color": ["interpolate", ["linear"], ["heatmap-density"], 0, "rgba(0,0,0,0)", 0.15, cs[0], 0.35, cs[1], 0.55, cs[2], 0.8, cs[3], 1, cs[4]] } });
      out.push({ id: pre + "pt", type: "circle", source: src, layout: { visibility: vis }, minzoom: 15, ...f(),
        paint: { "circle-color": cs[4], "circle-radius": 3, "circle-stroke-color": "#ffffff", "circle-stroke-width": 1, "circle-opacity": ["interpolate", ["linear"], ["zoom"], 15, 0, 16, op] } });
    } else {
      if (s.type === "cluster") {
        const cc = s.cluster_color || s.fill || "#0a84ff";
        out.push({ id: pre + "clu", type: "circle", source: src, filter: ["has", "point_count"], layout: { visibility: vis }, ...zoom,
          paint: { "circle-color": cc, "circle-opacity": 0.85 * op, "circle-stroke-color": "#ffffff", "circle-stroke-width": 2, "circle-radius": ["step", ["get", "point_count"], 12, 10, 16, 50, 21, 200, 27] } });
        out.push({ id: pre + "cluc", type: "symbol", source: src, filter: ["has", "point_count"], layout: { visibility: vis, "text-field": ["get", "point_count_abbreviated"], "text-font": FONT(false, true), "text-size": 12, "text-allow-overlap": true }, ...zoom,
          paint: { "text-color": "#ffffff" } });
      }
      const marker = s.marker && s.marker !== "image" && s.type !== "bivariate" && s.type !== "multivariate" ? s.marker : "circle";
      if (marker === "circle") {
        out.push({ id: pre + "pt", type: "circle", source: src, layout: { visibility: vis }, ...zoom, ...f(unclustered),
          paint: { "circle-color": col, "circle-radius": radius, "circle-stroke-color": s.stroke || "#ffffff", "circle-stroke-width": s.stroke_width ?? 1.5, "circle-opacity": op, "circle-stroke-opacity": op } });
      } else {
        const sw = s.stroke_width ?? 1.5, stroke = s.stroke || "#ffffff";
        out.push({ id: pre + "pt", type: "symbol", source: src, ...zoom, ...f(unclustered),
          layout: { visibility: vis, "icon-image": mapColors(col, (c) => `mk|${marker}|${c}|${stroke}|${sw}`), "icon-size": prop ? ["/", radius, MARKER_BASE] : (s.radius ?? 5) / MARKER_BASE,
            "icon-allow-overlap": true, "icon-ignore-placement": true, ...(marker === "pin" ? { "icon-anchor": "bottom" } : {}),
            "icon-rotate": s.rotation_field ? ["to-number", ["get", s.rotation_field], 0] : s.rotation ?? 0, "icon-rotation-alignment": "map" },
          paint: { "icon-opacity": op } });
      }
    }
  }
  const lab = s.label;
  if (lab?.on && lab.field) {
    const anchor = lab.position && lab.position !== "center" ? lab.position : undefined;
    const field: any = ["to-string", ["get", lab.field]];
    out.push({ id: pre + "lab", type: "symbol", source: src, ...(lab.min_zoom != null ? { minzoom: lab.min_zoom } : {}), ...f(s.type === "cluster" ? ["!", ["has", "point_count"]] : undefined),
      layout: { visibility: vis, "text-field": lab.prefix || lab.suffix ? ["concat", lab.prefix || "", field, lab.suffix || ""] : field,
        "text-size": lab.size ?? 11, "text-font": FONT(lab.italic, lab.bold), ...(lab.uppercase ? { "text-transform": "uppercase" } : {}),
        "text-max-width": lab.max_width ?? 10, ...(geom === "line" ? { "symbol-placement": "line", "text-max-angle": 30 } : {}),
        ...(geom === "point" && anchor ? { "text-anchor": anchor, "text-radial-offset": ((s.radius ?? 5) + 3) / (lab.size ?? 11) } : {}),
        "text-allow-overlap": !!lab.overlap, "text-padding": 2 },
      paint: { "text-color": lab.color || "#3a3a3c", "text-halo-color": lab.halo_color || "rgba(255,255,255,.9)", "text-halo-width": lab.halo === false ? 0 : lab.halo_width ?? 1.4, "text-opacity": op } });
  }
  return out;
}

/** Highlight of picked features, drawn above everything. */
function highlightLayers(l: WebLayer, ids: (string | number)[]): any[] {
  const pre = prefix(l), src = srcId(l), filter = ["in", ["get", "__hid"], ["literal", ids]];
  if (l.geometry === "point") return [{ id: pre + "hl", type: "circle", source: src, filter, paint: { "circle-radius": (l.style?.radius ?? 5) + 4, "circle-color": "rgba(0,0,0,0)", "circle-stroke-color": "#00e5ff", "circle-stroke-width": 3 } }];
  return [
    ...(l.geometry === "polygon" ? [{ id: pre + "hlf", type: "fill", source: src, filter, paint: { "fill-color": "#00e5ff", "fill-opacity": 0.18 } }] : []),
    { id: pre + "hl", type: "line", source: src, filter, paint: { "line-color": "#00e5ff", "line-width": 3.5 } },
  ];
}

export type BuildOpts = { data: Map<string, any>; filters?: Record<string, any>; highlight?: Record<string, (string | number)[]> };

export function buildStyle(wm: WebMap, o: BuildOpts): maplibregl.StyleSpecification {
  const b = BASEMAPS[basemapKey(wm.basemap)];
  const style: any = { version: 8, glyphs: "https://fonts.openmaptiles.org/{fontstack}/{range}.pbf", sources: {}, layers: [{ id: "bg", type: "background", paint: { "background-color": b.bg } }] };
  if (b.tiles.length) {
    style.sources.basemap = { type: "raster", tiles: b.tiles, tileSize: 256, attribution: b.attribution, maxzoom: b.maxzoom ?? 19 };
    style.layers.push({ id: "basemap", type: "raster", source: "basemap" });
    (b.overlays || []).forEach((t, i) => {
      style.sources[`basemap-ref${i}`] = { type: "raster", tiles: t, tileSize: 256, maxzoom: b.maxzoom ?? 19 };
      style.layers.push({ id: `basemap-ref${i}`, type: "raster", source: `basemap-ref${i}` });
    });
  }
  // the list is drawn bottom-up: the first layer in the list is on top
  const layers = [...drawnLayers(wm.layers, wm.groups)].reverse();
  for (const l of layers) {
    const vis = l.visible ? "visible" : "none";
    if (l.kind === "tiles" && l.url) {
      style.sources[srcId(l)] = { type: "raster", tiles: [l.url], tileSize: 256, ...(l.attribution ? { attribution: l.attribution } : {}) };
      style.layers.push({ id: prefix(l) + "r", type: "raster", source: srcId(l), layout: { visibility: vis }, paint: { "raster-opacity": l.opacity ?? 1 } });
    } else if (l.kind === "image" && l.url && l.coordinates) {
      style.sources[srcId(l)] = { type: "image", url: l.url, coordinates: l.coordinates };
      style.layers.push({ id: prefix(l) + "r", type: "raster", source: srcId(l), layout: { visibility: vis }, paint: { "raster-opacity": l.opacity ?? 1, "raster-fade-duration": 0 } });
    } else if (l.kind === "vector") {
      const key = l.item || l.url || "";
      const cluster = l.style?.type === "cluster";
      style.sources[srcId(l)] = { type: "geojson", data: o.data.get(key) || EMPTY, ...(cluster ? { cluster: true, clusterRadius: l.style.cluster_radius ?? 50 } : {}) };
      style.layers.push(...vectorLayers(l, o.filters?.[l.id]));
    }
  }
  for (const l of layers) if (l.kind === "vector" && o.highlight?.[l.id]?.length) style.layers.push(...highlightLayers(l, o.highlight[l.id]));
  // 3D and the globe
  const sc = wm.scene || {};
  if (sc.mode === "globe") style.projection = { type: "globe" };
  if (sc.mode === "3d" || sc.mode === "globe") {
    const surf = surfaceLayer(wm);
    const tiles = surf ? elevTiles(surf.elevation!) : sc.terrain !== false ? [WORLD_DEM] : null;
    if (tiles) {
      const dem = { type: "raster-dem", tiles, tileSize: 256, encoding: "terrarium", maxzoom: surf ? 18 : 15, ...(surf ? {} : { attribution: "Terrain: Mapzen, AWS Open Data" }) };
      style.sources.terrain = dem;
      style.sources["terrain-hs"] = { ...dem };
      // hillshade just above the basemap, under the data
      const at = style.layers.findIndex((x: any) => x.id !== "bg" && !String(x.id).startsWith("basemap"));
      style.layers.splice(at < 0 ? style.layers.length : at, 0, { id: "terrain-shade", type: "hillshade", source: "terrain-hs", paint: { "hillshade-exaggeration": 0.3, "hillshade-shadow-color": "#4a4438" } });
      style.terrain = { source: "terrain", exaggeration: surf ? +(surf.style.surface_exag ?? 1) : +(sc.exaggeration ?? 1.5) };
    }
    style.sky = { "sky-color": b.dark ? "#0b1220" : "#a9c8ec", "horizon-color": b.dark ? "#1d2a3d" : "#e6eef7", "fog-color": b.dark ? "#141c28" : "#eef2f6", "sky-horizon-blend": 0.6, "horizon-fog-blend": 0.6, "fog-ground-blend": 0.4, "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 1, 7, 0] };
  }
  return style;
}

/** Features get a stable __hid so they can be highlighted and matched across widgets. */
export function tagFeatures(fc: any) {
  if (!fc?.features) return fc;
  fc.features.forEach((f: any, i: number) => {
    f.properties = f.properties || {};
    if (f.properties.__hid === undefined) f.properties.__hid = f.properties.__fid ?? i;
  });
  return fc;
}

export function boundsOf(fc: any): [number, number, number, number] | null {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  const walk = (x: any) => { if (typeof x[0] === "number") { a = Math.min(a, x[0]); c = Math.max(c, x[0]); b = Math.min(b, x[1]); d = Math.max(d, x[1]); } else x.forEach(walk); };
  for (const f of fc?.features || []) if (f.geometry?.coordinates) walk(f.geometry.coordinates);
  return isFinite(a) ? [a, b, c, d] : null;
}

/** A sensible first style for a new layer, in the desktop's format. */
export function defaultStyle(geometry: string | null | undefined, i = 0) {
  const cols = ["#0a84ff", "#ff9f0a", "#30d158", "#bf5af2", "#ff375f", "#64d2ff", "#ffd60a"];
  const c = cols[i % cols.length];
  if (geometry === "line") return { type: "single", stroke: c, width: 2.2 };
  if (geometry === "polygon") return { type: "single", fill: c, stroke: "#ffffff", width: 1, fill_opacity: 0.45 };
  return { type: "single", fill: c, stroke: "#ffffff", radius: 6, stroke_width: 1.5 };
}
