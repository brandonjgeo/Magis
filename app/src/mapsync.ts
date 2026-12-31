// Draws a GIS Pro project in a MapLibre map: basemap, engine raster tiles, vector layers,
// labels, selection and 3D terrain. Used by the main map and the layout map frame.
import maplibregl from "maplibre-gl";
import { call } from "./engine";
import { asDrawn, isShown, type Layer, type Project } from "./store";
import { DASHES, MARKER_BASE, ZERO, arrowImage, markerImage, patternImage, rampN } from "./symbols";
export { ZERO };

let protocolAdded = false;
const b64ToBuf = (b64: string) => {
  const bin = atob(b64);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u.buffer;
};

export function addProtocol() {
  if (protocolAdded) return;
  protocolAdded = true;
  // gispro://tile/<layer>/<z>/<x>/<y>?v=n  and  gispro://terrain/<layer>/<z>/<x>/<y>
  maplibregl.addProtocol("gispro", async (params) => {
    const m = params.url.match(/^gispro:\/\/(tile|terrain|planet)\/([^/]+)\/(\d+)\/(\d+)\/(\d+)/);
    if (!m) throw new Error("bad gispro url");
    const [, kind, id, z, x, y] = m;
    const b64 = kind === "planet"
      ? await call<string>("world.tile", { source: id, z: +z, x: +x, y: +y })
      : await call<string>(kind === "tile" ? "raster.tile" : "raster.terrain", { id: decodeURIComponent(id), z: +z, x: +x, y: +y });
    return { data: b64ToBuf(b64) };
  });
}

export const BASEMAPS: Record<string, { name: string; tiles: string[]; attribution: string; bg: string; thumb: string; maxzoom?: number; body?: string; overlays?: string[][] }> = {
  // follows the app's theme: dark in dark mode, light in light mode (and light when printed)
  auto: { name: "Match the theme", tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}"], attribution: "Esri, HERE, Garmin, © OpenStreetMap contributors", bg: "#f2f0ea", thumb: "linear-gradient(135deg,#f2f0ea 50%,#1e2124 50%)", maxzoom: 16 },
  light: { name: "Light", tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}"], attribution: "Esri, HERE, Garmin, © OpenStreetMap contributors", bg: "#f2f0ea", thumb: "linear-gradient(135deg,#f2f0ea 55%,#a8d3f2 55%)", maxzoom: 16 },
  dark: { name: "Dark", tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}"], attribution: "Esri, HERE, Garmin, © OpenStreetMap contributors", bg: "#1e2124", thumb: "linear-gradient(135deg,#1e2124 55%,#1f3a52 55%)", maxzoom: 16 },
  streets: { name: "Streets", tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"], attribution: "© OpenStreetMap contributors", bg: "#f2efe9", thumb: "linear-gradient(135deg,#f2efe9 55%,#aad3df 55%)", maxzoom: 19 },
  terrain: { name: "Terrain", tiles: ["a", "b", "c"].map((s) => `https://${s}.tile.opentopomap.org/{z}/{x}/{y}.png`), attribution: "© OpenStreetMap contributors, SRTM · © OpenTopoMap (CC-BY-SA)", bg: "#e7dfc6", thumb: "linear-gradient(135deg,#e7dfc6 55%,#8cc3e6 55%)", maxzoom: 17 },
  hybrid: { name: "Imagery with labels", tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"], overlays: [["https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}"], ["https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}"]], attribution: "Imagery © Esri, Maxar, Earthstar Geographics · Labels © Esri, HERE, Garmin", bg: "#5b6b4a", thumb: "linear-gradient(135deg,#5b6b4a 55%,#2f4e63 55%)", maxzoom: 19 },
  imagery: { name: "Imagery", tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"], attribution: "Imagery © Esri, Maxar, Earthstar Geographics", bg: "#5b6b4a", thumb: "linear-gradient(135deg,#5b6b4a 55%,#2f4e63 55%)", maxzoom: 19 },
  none: { name: "None (offline)", tiles: [], attribution: "", bg: "#f2f0ea", thumb: "linear-gradient(135deg,#f7f6f2,#ecebe6)" },
  // other worlds: Mars and the Moon from OpenPlanetaryMap; the rest reprojected by the engine from NASA Trek and USGS
  "mars-opm": { name: "Mars", body: "Mars", tiles: ["https://cartocdn-gusc.global.ssl.fastly.net/opmbuilder/api/v1/map/named/opm-mars-basemap-v0-2/all/{z}/{x}/{y}.png"], attribution: "OpenPlanetaryMap, NASA/JPL/USGS", bg: "#c1643c", thumb: "radial-gradient(circle at 35% 35%,#c1643c, #111 140%)", maxzoom: 9 },
  "mars-viking": { name: "Viking color", body: "Mars", tiles: ["https://s3-eu-west-1.amazonaws.com/whereonmars.cartodb.net/viking_mdim21_global/{z}/{x}/{y}.png"], attribution: "NASA/USGS Viking MDIM 2.1, OpenPlanetaryMap", bg: "#9a6b4b", thumb: "radial-gradient(circle at 35% 35%,#9a6b4b, #111 140%)", maxzoom: 7 },
  "mars-mola": { name: "Elevation", body: "Mars", tiles: ["https://s3-eu-west-1.amazonaws.com/whereonmars.cartodb.net/mola-color/{z}/{x}/{y}.png"], attribution: "NASA/JPL/GSFC MOLA, OpenPlanetaryMap", bg: "#4a6b9a", thumb: "radial-gradient(circle at 35% 35%,#4a6b9a, #111 140%)", maxzoom: 6 },
  "moon-opm": { name: "Moon", body: "Moon", tiles: ["https://cartocdn-gusc.global.ssl.fastly.net/opmbuilder/api/v1/map/named/opm-moon-basemap-v0-1/all/{z}/{x}/{y}.png"], attribution: "OpenPlanetaryMap, NASA/GSFC/ASU LRO", bg: "#5d5d5d", thumb: "radial-gradient(circle at 35% 35%,#5d5d5d, #111 140%)", maxzoom: 8 },
  "moon-wac": { name: "LRO mosaic", body: "Moon", tiles: ["gispro://planet/moon-wac/{z}/{x}/{y}"], attribution: "NASA/GSFC/ASU LRO WAC, NASA Trek", bg: "#707070", thumb: "radial-gradient(circle at 35% 35%,#707070, #111 140%)", maxzoom: 9 },
  "mercury-mdis": { name: "Mercury", body: "Mercury", tiles: ["gispro://planet/mercury-mdis/{z}/{x}/{y}"], attribution: "NASA/JHUAPL/CIW MESSENGER, NASA Trek", bg: "#6f6a64", thumb: "radial-gradient(circle at 35% 35%,#6f6a64, #111 140%)", maxzoom: 7 },
  "venus-magellan": { name: "Venus radar", body: "Venus", tiles: ["gispro://planet/venus-magellan/{z}/{x}/{y}"], attribution: "NASA/JPL Magellan, NASA Trek", bg: "#a47b3d", thumb: "radial-gradient(circle at 35% 35%,#a47b3d, #111 140%)", maxzoom: 6 },
  "ceres-dawn": { name: "Ceres", body: "Ceres", tiles: ["gispro://planet/ceres-dawn/{z}/{x}/{y}"], attribution: "NASA/JPL-Caltech/UCLA/MPS/DLR/IDA Dawn, NASA Trek", bg: "#555555", thumb: "radial-gradient(circle at 35% 35%,#555555, #111 140%)", maxzoom: 7 },
  "vesta-dawn": { name: "Vesta", body: "Vesta", tiles: ["gispro://planet/vesta-dawn/{z}/{x}/{y}"], attribution: "NASA/JPL-Caltech/UCLA/MPS/DLR/IDA Dawn, NASA Trek", bg: "#555555", thumb: "radial-gradient(circle at 35% 35%,#555555, #111 140%)", maxzoom: 7 },
  "io-ssi": { name: "Io", body: "Io", tiles: ["gispro://planet/io-ssi/{z}/{x}/{y}"], attribution: "NASA/JPL Galileo and Voyager, USGS, NASA Trek", bg: "#b9a24c", thumb: "radial-gradient(circle at 35% 35%,#b9a24c, #111 140%)", maxzoom: 7 },
  "europa-ssi": { name: "Europa", body: "Europa", tiles: ["gispro://planet/europa-ssi/{z}/{x}/{y}"], attribution: "NASA/JPL Galileo and Voyager, USGS, NASA Trek", bg: "#a89a86", thumb: "radial-gradient(circle at 35% 35%,#a89a86, #111 140%)", maxzoom: 7 },
  "ganymede-ssi": { name: "Ganymede", body: "Ganymede", tiles: ["gispro://planet/ganymede-ssi/{z}/{x}/{y}"], attribution: "NASA/JPL Galileo and Voyager, USGS, NASA Trek", bg: "#776f66", thumb: "radial-gradient(circle at 35% 35%,#776f66, #111 140%)", maxzoom: 7 },
  "callisto-ssi": { name: "Callisto", body: "Callisto", tiles: ["gispro://planet/callisto-ssi/{z}/{x}/{y}"], attribution: "NASA/JPL Galileo and Voyager, USGS, NASA Trek", bg: "#5b544c", thumb: "radial-gradient(circle at 35% 35%,#5b544c, #111 140%)", maxzoom: 7 },
  "titan-iss": { name: "Titan", body: "Titan", tiles: ["gispro://planet/titan-iss/{z}/{x}/{y}"], attribution: "NASA/JPL/Space Science Institute Cassini, NASA Trek", bg: "#8b6a3e", thumb: "radial-gradient(circle at 35% 35%,#8b6a3e, #111 140%)", maxzoom: 6 },
  "enceladus-iss": { name: "Enceladus", body: "Enceladus", tiles: ["gispro://planet/enceladus-iss/{z}/{x}/{y}"], attribution: "NASA/JPL/Space Science Institute Cassini, NASA Trek", bg: "#c9cdd1", thumb: "radial-gradient(circle at 35% 35%,#c9cdd1, #111 140%)", maxzoom: 8 },
  "pluto-nh": { name: "Pluto", body: "Pluto", tiles: ["gispro://planet/pluto-nh/{z}/{x}/{y}"], attribution: "NASA/JHUAPL/SwRI New Horizons, USGS Astrogeology", bg: "#8a7663", thumb: "radial-gradient(circle at 35% 35%,#8a7663, #111 140%)", maxzoom: 6 },
};
/** The bodies GIS Pro has maps of, nearest first. */
export const WORLDS = ["Earth", "Moon", "Mars", "Mercury", "Venus", "Ceres", "Vesta", "Io", "Europa", "Ganymede", "Callisto", "Titan", "Enceladus", "Pluto", "Charon"];
export const basemapsFor = (world: string) => Object.entries(BASEMAPS).filter(([k, b]) => (b.body || "Earth") === world || k === "none");

export function baseStyle(basemap: string): maplibregl.StyleSpecification {
  const b = BASEMAPS[basemap] ?? BASEMAPS.light;
  const style: maplibregl.StyleSpecification = {
    version: 8,
    glyphs: "https://fonts.openmaptiles.org/{fontstack}/{range}.pbf",
    sources: {},
    layers: [{ id: "bg", type: "background", paint: { "background-color": b.bg } }],
  };
  if (b.tiles.length) {
    style.sources.basemap = { type: "raster", tiles: b.tiles, tileSize: 256, attribution: b.attribution, maxzoom: b.maxzoom ?? 20 };
    style.layers.push({ id: "basemap", type: "raster", source: "basemap", paint: { "raster-opacity": basemap === "light" || basemap === "auto" ? 0.9 : 1 } });
    (b.overlays || []).forEach((t, i) => {
      style.sources[`basemap-ref${i}`] = { type: "raster", tiles: t, tileSize: 256, maxzoom: b.maxzoom ?? 20 };
      style.layers.push({ id: `basemap-ref${i}`, type: "raster", source: `basemap-ref${i}` });
    });
  }
  return style;
}

// ---------------------------------------------------------------- styles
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

export function swatch(l: Layer): string {
  const s = l.style || {};
  if (l.kind === "raster") {
    if (s.type === "rgb") return "linear-gradient(135deg,#5b6b4a,#a49a7a,#3f5f7a)";
    return "linear-gradient(90deg,#2d6a4f,#e9c46a,#bc6c25)";
  }
  if (l.kind === "image") return "#efe2c4";
  if (l.kind === "tiles") return "linear-gradient(135deg,#dfe7d5,#a8d3f2)";
  if (s.type === "categorized") {
    const c = Object.values(s.colors || {}) as string[];
    return c.length > 1 ? `linear-gradient(135deg,${c.slice(0, 3).join(",")})` : c[0] || ZERO;
  }
  if (s.type === "graduated") return `linear-gradient(90deg,${(s.colors || []).join(",")})`;
  if (s.type === "bivariate") return `linear-gradient(135deg,${[(s.colors || [])[0], (s.colors || [])[4], (s.colors || [])[8]].filter(Boolean).join(",")})`;
  if (s.type === "multivariate") return "linear-gradient(135deg,#ff3c3c,#3cff3c,#3c3cff)";
  if (l.geometry === "line") return s.stroke || ZERO;
  return s.fill || s.stroke || ZERO;
}

const FONT = (italic?: boolean, bold?: boolean) => [italic ? "Open Sans Italic" : bold ? "Open Sans Semibold" : "Open Sans Regular"];

/** Replace the colors inside a match/step color expression (or a plain color) with fn(color). */
function mapColors(expr: any, fn: (c: string) => any): any {
  if (typeof expr === "string") return fn(expr);
  if (!Array.isArray(expr)) return expr;
  if (expr[0] === "match") return ["match", expr[1], ...expr.slice(2, -1).map((v, i) => (i % 2 ? fn(v) : v)), fn(expr[expr.length - 1])];
  if (expr[0] === "step") return ["step", expr[1], fn(expr[2]), ...expr.slice(3).map((v, i) => (i % 2 ? fn(v) : v))];
  return fn(ZERO); // mixed colors (bivariate, multivariate) can't become one image per color
}

function ensureImage(map: maplibregl.Map, id: string, make: () => ImageData) {
  if (!map.hasImage(id)) map.addImage(id, make(), { pixelRatio: 2 });
  return id;
}
const pendingSrc = new Set<string>();
function ensureSrcImage(map: maplibregl.Map, id: string, src: string, done: () => void) {
  if (map.hasImage(id) || pendingSrc.has(id)) return id;
  pendingSrc.add(id);
  const img = new Image();
  img.onload = () => { pendingSrc.delete(id); if (!map.hasImage(id)) map.addImage(id, img, { pixelRatio: 2 }); done(); };
  img.onerror = () => pendingSrc.delete(id);
  img.src = src;
  return id;
}

const sizeExpr = (s: any, a: number, b: number) =>
  ["interpolate", ["linear"], ["to-number", ["get", s.field], s.min ?? 0], s.min ?? 0, a, Math.max((s.max ?? 1), (s.min ?? 0) + 1e-9), b];

// ---------------------------------------------------------------- chart symbols
// Pie, donut and bar charts per feature, drawn as icons the first time the map asks for one.
const chartData = new Map<string, { props: Map<string, any>; max: Record<string, number>; maxTotal: number }>();
const chartStyle = new Map<string, any>();
const chartMaps = new WeakSet<maplibregl.Map>();
export function setChartData(id: string, gj: any, st: any) {
  const fields: string[] = st?.fields || [];
  const props = new Map<string, any>();
  const max: Record<string, number> = {};
  let maxTotal = 0;
  for (const f of gj.features || []) {
    const p = f.properties || {};
    props.set(String(p.__fid ?? f.id), p);
    let t = 0;
    for (const k of fields) { const v = Math.max(0, Number(p[k]) || 0); max[k] = Math.max(max[k] || 0, v); t += v; }
    maxTotal = Math.max(maxTotal, t);
  }
  chartData.set(id, { props, max, maxTotal });
}
function chartSig(s: any) { return hashS(JSON.stringify([s.chart, s.fields, s.colors, s.size, s.scale_by_total, s.stroke])); }
function drawChart(s: any, p: any, d: { max: Record<string, number>; maxTotal: number }): ImageData | null {
  const fields: string[] = s.fields || [];
  const cols: string[] = s.colors || [];
  const vals = fields.map((k) => Math.max(0, Number(p[k]) || 0));
  const total = vals.reduce((a, b) => a + b, 0);
  if (!total) return null;
  const base = s.size ?? 36;
  const k = s.scale_by_total !== false && d.maxTotal ? Math.max(0.35, Math.sqrt(total / d.maxTotal)) : 1;
  const px = Math.max(8, Math.round(base * k)) * 2; // drawn at 2x for sharp edges
  const c = document.createElement("canvas");
  c.width = c.height = px + 4;
  const g = c.getContext("2d")!;
  const cx = c.width / 2, cy = c.height / 2, r = px / 2;
  if (s.chart === "bar") {
    const n = vals.length, bw = (px - 4) / n;
    g.fillStyle = "rgba(255,255,255,.75)"; g.fillRect(2, 2, px, px);
    vals.forEach((v, i) => {
      const h = d.max[fields[i]] ? (v / d.max[fields[i]]) * (px - 6) : 0;
      g.fillStyle = cols[i] || "#888"; g.fillRect(4 + i * bw, px + 1 - h, bw - 2, h);
    });
    g.strokeStyle = s.stroke || "#ffffff"; g.lineWidth = 2; g.strokeRect(2, 2, px, px);
  } else {
    let a = -Math.PI / 2;
    vals.forEach((v, i) => {
      if (!v) return;
      const e = a + (v / total) * Math.PI * 2;
      g.beginPath(); g.moveTo(cx, cy); g.arc(cx, cy, r, a, e); g.closePath();
      g.fillStyle = cols[i] || "#888"; g.fill();
      g.strokeStyle = s.stroke || "#ffffff"; g.lineWidth = 2; g.stroke();
      a = e;
    });
    if (s.chart === "donut") { g.globalCompositeOperation = "destination-out"; g.beginPath(); g.arc(cx, cy, r * 0.52, 0, Math.PI * 2); g.fill(); }
  }
  return g.getImageData(0, 0, c.width, c.height);
}
function watchCharts(map: maplibregl.Map) {
  if (chartMaps.has(map)) return;
  chartMaps.add(map);
  map.on("styleimagemissing", (e: any) => {
    const m = /^ch:(.+):([^:]+):([^:]+)$/.exec(e.id);
    if (!m) return;
    const [, lid, , fid] = m;
    const d = chartData.get(lid), s = chartStyle.get(lid);
    if (!d || !s) return;
    const img = drawChart(s, d.props.get(fid) || {}, d);
    if (!map.hasImage(e.id)) map.addImage(e.id, img || new ImageData(1, 1), { pixelRatio: 2 });
  });
}

// ---------------------------------------------------------------- dot density
function inRing(x: number, y: number, r: number[][]) {
  let ins = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) ins = !ins;
  }
  return ins;
}
function inPoly(x: number, y: number, rings: number[][][]) {
  if (!inRing(x, y, rings[0])) return false;
  for (let k = 1; k < rings.length; k++) if (inRing(x, y, rings[k])) return false;
  return true;
}
/** Random dots inside each polygon, one per `per` units of the field (seeded, so they don't jump around). */
export function dotDensity(gj: any, field: string, per: number, limit = 60000) {
  let seed = 42;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const out: any[] = [];
  const total = (gj.features || []).reduce((a: number, f: any) => a + Math.max(0, Number(f.properties?.[field]) || 0), 0);
  const scale = total / Math.max(per, 1e-9) > limit ? limit / (total / per) : 1;
  for (const f of gj.features || []) {
    const g = f.geometry;
    if (!g || (g.type !== "Polygon" && g.type !== "MultiPolygon")) continue;
    const polys: number[][][][] = g.type === "Polygon" ? [g.coordinates] : g.coordinates;
    let n = Math.round((Math.max(0, Number(f.properties?.[field]) || 0) / per) * scale);
    let minx = 180, miny = 90, maxx = -180, maxy = -90;
    for (const p of polys) for (const [x, y] of p[0]) { minx = Math.min(minx, x); maxx = Math.max(maxx, x); miny = Math.min(miny, y); maxy = Math.max(maxy, y); }
    let tries = 0;
    while (n > 0 && tries < n * 60 + 200) {
      tries++;
      const x = minx + rnd() * (maxx - minx), y = miny + rnd() * (maxy - miny);
      if (polys.some((p) => inPoly(x, y, p))) { out.push({ type: "Feature", geometry: { type: "Point", coordinates: [x, y] }, properties: {} }); n--; }
    }
  }
  return { type: "FeatureCollection", features: out };
}

function vectorLayers(l: Layer, pre: string, src: string, opts: { scene: boolean; footFactor: number; map: maplibregl.Map; redraw: () => void }): maplibregl.LayerSpecification[] {
  const s = l.style || {};
  const map = opts.map;
  const op = l.opacity ?? 1;
  const out: any[] = [];
  const prop = s.type === "proportional" && s.field;
  const col = prop || s.type === "chart" || s.type === "dots" ? (l.geometry === "line" ? s.stroke || ZERO : s.type === "chart" || s.type === "dots" ? s.fill || "#f2f2f7" : s.fill || ZERO) : colorExpr(s);
  const vis = l.visible ? "visible" : "none";
  const zoom = { ...(s.min_zoom != null ? { minzoom: s.min_zoom } : {}), ...(s.max_zoom != null ? { maxzoom: s.max_zoom } : {}) };
  if (l.geometry === "polygon") {
    if (opts.scene && s.extrude?.on && s.extrude.field) {
      out.push({ id: pre + "ext", type: "fill-extrusion", source: src, layout: { visibility: vis }, ...zoom,
        paint: { "fill-extrusion-color": col, "fill-extrusion-opacity": 0.85 * op,
          "fill-extrusion-height": ["*", ["to-number", ["get", s.extrude.field], 0], s.extrude.scale ?? 1, opts.footFactor] } });
    } else {
      out.push({ id: pre + "fill", type: "fill", source: src, layout: { visibility: vis }, ...zoom,
        paint: { "fill-color": col, "fill-opacity": s.no_fill ? 0 : (s.fill_opacity ?? 0.6) * op } });
      if (s.pattern && s.pattern !== "none") {
        const pc = s.pattern_color || s.stroke || "#555555";
        const id = ensureImage(map, `pat:${s.pattern}:${pc}`, () => patternImage(s.pattern, pc));
        out.push({ id: pre + "pat", type: "fill", source: src, layout: { visibility: vis }, ...zoom, paint: { "fill-pattern": id, "fill-opacity": op } });
      }
    }
    const dash = DASHES[s.outline_dash || "solid"];
    out.push({ id: pre + "line", type: "line", source: src, layout: { visibility: vis, "line-join": "round" }, ...zoom,
      paint: { "line-color": s.stroke || "#ffffff", "line-width": s.width ?? 1.2, "line-opacity": s.no_outline ? 0 : op, ...(dash ? { "line-dasharray": dash } : {}) } });
  } else if (l.geometry === "line") {
    const width = prop ? sizeExpr(s, ...((s.sizes || [1, 8]) as [number, number])) : s.width ?? 2;
    const color = s.type === "single" || prop ? s.stroke || "#5aa9e6" : col;
    const dash = DASHES[s.dash === true ? "dash" : s.dash || "solid"];
    if (s.casing)
      out.push({ id: pre + "case", type: "line", source: src, layout: { visibility: vis, "line-join": "round", "line-cap": s.cap || "round" }, ...zoom,
        paint: { "line-color": s.casing, "line-width": prop ? ["+", width, 2 * (s.casing_width ?? 1)] : (s.width ?? 2) + 2 * (s.casing_width ?? 1), "line-opacity": op, ...(s.offset ? { "line-offset": s.offset } : {}) } });
    out.push({ id: pre + "line", type: "line", source: src, layout: { visibility: vis, "line-join": "round", "line-cap": dash ? "butt" : s.cap || "round" }, ...zoom,
      paint: { "line-color": color, "line-width": width, "line-opacity": op, ...(dash ? { "line-dasharray": dash } : {}), ...(s.offset ? { "line-offset": s.offset } : {}) } });
    if (s.arrows) {
      const icon = mapColors(color, (c: string) => ensureImage(map, `arr:${c}`, () => arrowImage(c)));
      out.push({ id: pre + "arr", type: "symbol", source: src, ...zoom,
        layout: { visibility: vis, "symbol-placement": "line", "symbol-spacing": s.arrow_spacing ?? 90, "icon-image": icon, "icon-size": Math.max(0.7, (s.width ?? 2) / 2.5), "icon-allow-overlap": true, "icon-rotation-alignment": "map" },
        paint: { "icon-opacity": op } });
    }
  } else if (l.geometry === "point") {
    const radius = prop ? sizeExpr(s, ...((s.sizes || [3, 16]) as [number, number])) : s.radius ?? 5;
    const unclustered = s.type === "cluster" ? { filter: ["!", ["has", "point_count"]] } : {};
    if (s.type === "heatmap") {
      const cs = rampN(s.ramp || "Heat", 5);
      out.push({ id: pre + "heat", type: "heatmap", source: src, layout: { visibility: vis }, ...zoom,
        paint: { "heatmap-radius": s.heat_radius ?? 24, "heatmap-intensity": s.intensity ?? 1, "heatmap-opacity": op * 0.9,
          "heatmap-weight": s.field ? ["interpolate", ["linear"], ["to-number", ["get", s.field], 0], s.min ?? 0, 0, Math.max(s.max ?? 1, (s.min ?? 0) + 1e-9), 1] : 1,
          "heatmap-color": ["interpolate", ["linear"], ["heatmap-density"], 0, "rgba(0,0,0,0)", 0.15, cs[0], 0.35, cs[1], 0.55, cs[2], 0.8, cs[3], 1, cs[4]] } });
      // the points themselves fade in close up, so they can still be picked
      out.push({ id: pre + "pt", type: "circle", source: src, layout: { visibility: vis }, minzoom: 15,
        paint: { "circle-color": cs[4], "circle-radius": 3, "circle-stroke-color": "#ffffff", "circle-stroke-width": 1, "circle-opacity": ["interpolate", ["linear"], ["zoom"], 15, 0, 16, op] } });
    } else {
      if (s.type === "cluster") {
        const cc = s.cluster_color || s.fill || "#0a84ff";
        out.push({ id: pre + "clu", type: "circle", source: src, filter: ["has", "point_count"], layout: { visibility: vis }, ...zoom,
          paint: { "circle-color": cc, "circle-opacity": 0.85 * op, "circle-stroke-color": "#ffffff", "circle-stroke-width": 2,
            "circle-radius": ["step", ["get", "point_count"], 12, 10, 16, 50, 21, 200, 27] } });
        out.push({ id: pre + "cluc", type: "symbol", source: src, filter: ["has", "point_count"], layout: { visibility: vis, "text-field": ["get", "point_count_abbreviated"], "text-font": FONT(false, true), "text-size": 12, "text-allow-overlap": true }, ...zoom,
          paint: { "text-color": "#ffffff" } });
      }
      const marker = s.type === "bivariate" || s.type === "multivariate" ? "circle" : s.marker || "circle"; // mixed colors draw as circles
      if (s.type === "chart") { /* drawn by the chart layer below */ }
      else if (marker === "circle") {
        out.push({ id: pre + "pt", type: "circle", source: src, layout: { visibility: vis }, ...zoom, ...unclustered,
          paint: { "circle-color": col, "circle-radius": radius, "circle-stroke-color": s.stroke || "#ffffff", "circle-stroke-width": s.stroke_width ?? 1.5, "circle-opacity": op, "circle-stroke-opacity": op } });
      } else {
        const sw = s.stroke_width ?? 1.5, stroke = s.stroke || "#ffffff";
        const icon = marker === "image" && s.marker_src
          ? ensureSrcImage(map, `img:${l.id}:${hashS(s.marker_src)}`, s.marker_src, opts.redraw)
          : mapColors(col, (c: string) => ensureImage(map, `mk:${marker}:${c}:${stroke}:${sw}`, () => markerImage(marker, c, stroke, sw)));
        const base = marker === "image" ? 32 : MARKER_BASE + sw + 2;
        const size = prop ? ["/", radius, MARKER_BASE] : (s.radius ?? 5) / MARKER_BASE;
        out.push({ id: pre + "pt", type: "symbol", source: src, ...zoom, ...unclustered,
          layout: { visibility: vis, "icon-image": icon, "icon-size": marker === "image" ? (prop ? ["/", radius, 16] : (s.radius ?? 8) / 16) : size, "icon-allow-overlap": true, "icon-ignore-placement": true,
            ...(marker === "pin" ? { "icon-anchor": "bottom" } : {}),
            "icon-rotate": s.rotation_field ? ["to-number", ["get", s.rotation_field], 0] : s.rotation ?? 0, "icon-rotation-alignment": "map" },
          paint: { "icon-opacity": op } });
        void base;
      }
    }
  }
  if (s.type === "dots" && l.geometry === "polygon" && s.field) {
    out.push({ id: pre + "dots", type: "circle", source: src + ":dots", layout: { visibility: vis }, ...zoom,
      paint: { "circle-color": s.dot_color || "#1d1d1f", "circle-radius": s.dot_size ?? 1.6, "circle-opacity": 0.85 * op, "circle-stroke-width": 0 } });
  }
  if (s.type === "chart" && (s.fields || []).length && l.geometry !== "line") {
    watchCharts(map);
    chartStyle.set(l.id, s);
    out.push({ id: pre + "chart", type: "symbol", source: src, ...zoom,
      layout: { visibility: vis, "icon-image": ["concat", `ch:${l.id}:${chartSig(s)}:`, ["to-string", ["get", "__fid"]]], "icon-allow-overlap": true, "icon-ignore-placement": true, "symbol-sort-key": ["-", 0, ["to-number", ["get", (s.fields || [])[0]], 0]] },
      paint: { "icon-opacity": op } });
  }
  // selection on top, by filter
  const none = ["in", ["get", "__fid"], ["literal", [-1]]];
  if (l.geometry === "point") {
    out.push({ id: pre + "sel", type: "circle", source: src, layout: { visibility: vis },
      paint: { "circle-radius": (typeof radius0(s) === "number" ? radius0(s) : 6) + 3, "circle-color": "rgba(0,0,0,0)", "circle-stroke-color": "#007aff", "circle-stroke-width": 3 }, filter: none });
  } else {
    if (l.geometry === "polygon")
      out.push({ id: pre + "self", type: "fill", source: src, layout: { visibility: vis },
        paint: { "fill-color": "#007aff", "fill-opacity": 0.18 }, filter: none });
    out.push({ id: pre + "sel", type: "line", source: src, layout: { visibility: vis, "line-join": "round" },
      paint: { "line-color": "#007aff", "line-width": 4 }, filter: none });
  }
  const lab = s.label;
  if (lab?.on && lab.field) {
    const anchor = lab.position && lab.position !== "center" ? lab.position : undefined;
    const field: any = ["to-string", ["get", lab.field]];
    out.push({ id: pre + "lab", type: "symbol", source: src, ...(lab.min_zoom != null ? { minzoom: lab.min_zoom } : {}), ...(lab.max_zoom != null ? { maxzoom: lab.max_zoom } : {}),
      ...(s.type === "cluster" ? { filter: ["!", ["has", "point_count"]] } : {}),
      layout: { visibility: vis, "text-field": lab.prefix || lab.suffix ? ["concat", lab.prefix || "", field, lab.suffix || ""] : field,
        "text-size": lab.size ?? 11, "text-font": FONT(lab.italic, lab.bold),
        ...(lab.uppercase ? { "text-transform": "uppercase" } : {}), "text-letter-spacing": lab.spacing ?? 0, "text-max-width": lab.max_width ?? 10,
        ...(l.geometry === "line" ? { "symbol-placement": "line", "text-max-angle": 30 } : {}),
        ...(l.geometry === "point" && anchor ? { "text-anchor": anchor, "text-radial-offset": ((s.radius ?? 5) + 3) / (lab.size ?? 11) } : {}),
        "text-allow-overlap": !!lab.overlap, "text-padding": 2 },
      paint: { "text-color": lab.color || "#3a3a3c", "text-halo-color": lab.halo_color || "rgba(255,255,255,.9)", "text-halo-width": lab.halo === false ? 0 : lab.halo_width ?? 1.4, "text-opacity": op } });
  }
  return out;
}
const radius0 = (s: any) => (s.type === "proportional" ? (s.sizes || [3, 16])[1] : s.radius ?? 5);
function hashS(s: string) { let h = 0; for (let i = 0; i < s.length; i += Math.max(1, Math.floor(s.length / 400))) h = (h * 31 + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36) + s.length; }

// ------------------------------------------------------------------ sync
const previews = new Map<string, Promise<string | null>>();
export function previewFor(id: string) {
  if (!previews.has(id))
    previews.set(id, call<any>("raster.preview", { id }).then((r) => `data:image/png;base64,${r.png}`).catch(() => null));
  return previews.get(id)!;
}

const geoCache = new Map<string, Promise<any>>();
export function geojsonFor(id: string, version: string) {
  const k = id + "@" + version;
  if (!geoCache.has(k)) {
    for (const key of geoCache.keys()) if (key.startsWith(id + "@")) geoCache.delete(key);
    geoCache.set(k, call("layer.geojson", { id }).catch(() => ({ type: "FeatureCollection", features: [] })));
  }
  return geoCache.get(k)!;
}

export class MapSync {
  map: maplibregl.Map;
  sigs = new Map<string, string>();   // layer id -> rendered signature
  dataSigs = new Map<string, string>();
  ids = new Map<string, string[]>();  // layer id -> maplibre layer ids
  selected = new Map<string, Set<number>>();
  clustered = new Map<string, boolean>();
  scene = false;
  showSelection = true;
  terrainId: string | null = null;
  exaggeration = 1.5;
  world = "Earth";
  footFactor = 0.3048;
  basemap = "";
  onStyle?: () => void;

  constructor(map: maplibregl.Map) {
    this.map = map;
  }

  setBasemap(b: string, project: Project | null, dv: Record<string, number>) {
    if (b === this.basemap) return;
    this.basemap = b;
    this.sigs.clear();
    this.dataSigs.clear();
    this.ids.clear();
    this.terrainId = null;
    this.map.setStyle(baseStyle(b));
    this.map.once("style.load", () => {
      if (project) this.sync(project, dv, this.scene);
      this.onStyle?.();
    });
  }

  sync(p: Project, dv: Record<string, number>, scene: boolean) {
    const map = this.map;
    if (!map.isStyleLoaded() && !map.getStyle()) return;
    this.scene = scene;
    this.footFactor = /ft|foot|2277|US survey/i.test(p.crs) ? 0.3048 : 1;
    const present = new Set(p.layers.map((l) => l.id));
    for (const id of [...this.ids.keys()]) if (!present.has(id)) this.removeLayer(id);

    for (const l0 of p.layers) {
      const l = asDrawn(l0, p);
      const ver = String(dv[l.id] || 0);
      const dataSig = `${ver}|${l.definition || ""}|${l.source}|${l.layer || ""}|${JSON.stringify(l.kind === "vector" ? {} : l.style)}`;
      const sig = `${dataSig}|${JSON.stringify(l.style)}|${l.visible}|${l.opacity}|${scene}|${l.kind === "image" ? JSON.stringify(l.georef?.corners) : ""}`;
      if (this.sigs.get(l.id) === sig) continue;
      const src = "src:" + l.id;
      const dataChanged = this.dataSigs.get(l.id) !== dataSig;
      // drop old style layers
      for (const lid of this.ids.get(l.id) || []) if (map.getLayer(lid)) map.removeLayer(lid);
      this.ids.set(l.id, []);
      if (l.kind === "vector") {
        if (!l.geometry) { this.sigs.set(l.id, sig); continue; }
        const cluster = l.geometry === "point" && l.style?.type === "cluster";
        if (map.getSource(src) && this.clustered.get(l.id) !== cluster) { map.removeSource(src); this.dataSigs.delete(l.id); }
        if (!map.getSource(src)) {
          map.addSource(src, { type: "geojson", data: { type: "FeatureCollection", features: [] }, promoteId: "__fid",
            ...(cluster ? { cluster: true, clusterRadius: l.style?.cluster_radius ?? 50, clusterMaxZoom: 16 } : {}) });
          this.clustered.set(l.id, cluster);
        }
        const needData = this.dataSigs.get(l.id) !== dataSig;
        if (needData) {
          geojsonFor(l.id, dataSig).then((gj) => {
            const s = map.getSource(src) as maplibregl.GeoJSONSource | undefined;
            if (l.style?.type === "chart") setChartData(l.id, gj, l.style);
            if (l.style?.type === "dots") (map.getSource(src + ":dots") as any)?.setData(dotDensity(gj, l.style.field, l.style.per || 1));
            if (s) { s.setData(gj); setTimeout(() => this.applySelection(p.selection, true), 50); }
          });
        }
        if (l.style?.type === "chart" && !needData) geojsonFor(l.id, dataSig).then((gj) => setChartData(l.id, gj, l.style));
        if (l.style?.type === "dots" && l.geometry === "polygon") {
          if (!map.getSource(src + ":dots")) map.addSource(src + ":dots", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
          if (!needData) geojsonFor(l.id, dataSig).then((gj) => (map.getSource(src + ":dots") as any)?.setData(dotDensity(gj, l.style.field, l.style.per || 1)));
        }
        const specs = vectorLayers(l, `L:${l.id}:`, src, { scene, footFactor: this.footFactor, map, redraw: () => { this.sigs.delete(l.id); this.sync(p, dv, this.scene); } });
        for (const s of specs) map.addLayer(s);
        this.ids.set(l.id, specs.map((s) => s.id));
        this.selected.delete(l.id);
        this.applySelection(p.selection);
      } else if (l.kind === "raster" || l.kind === "tiles") {
        if (dataChanged && map.getSource(src)) map.removeSource(src);
        if (!map.getSource(src)) {
          if (l.kind === "tiles") {
            map.addSource(src, { type: "raster", tiles: [l.source], tileSize: 256, maxzoom: 19 });
          } else {
            map.addSource(src, { type: "raster", tiles: [`gispro://tile/${encodeURIComponent(l.id)}/{z}/{x}/{y}?v=${hash(dataSig)}`], tileSize: 256, maxzoom: 22,
              ...(l.style?.bounds ? { bounds: l.style.bounds } : {}) });
          }
        }
        const id = `L:${l.id}:ras`;
        map.addLayer({ id, type: "raster", source: src, layout: { visibility: l.visible ? "visible" : "none" },
          paint: { "raster-opacity": l.opacity ?? 1, "raster-fade-duration": 0, "raster-resampling": l.style?.type === "unique" ? "nearest" : "linear" } });
        this.ids.set(l.id, [id]);
      } else if (l.kind === "image") {
        const c = l.georef?.corners;
        if (dataChanged && map.getSource(src)) map.removeSource(src);
        if (c) {
          const id = `L:${l.id}:img`;
          const vis = l.visible ? "visible" : "none", op = (l.opacity ?? 1) * 0.8;
          this.ids.set(l.id, [id]);
          previewFor(l.id).then((url) => {
            if (!url || this.ids.get(l.id)?.[0] !== id) return;
            const s = map.getSource(src) as maplibregl.ImageSource | undefined;
            if (!s) map.addSource(src, { type: "image", url, coordinates: c });
            else s.setCoordinates(c);
            if (!map.getLayer(id)) map.addLayer({ id, type: "raster", source: src, layout: { visibility: vis }, paint: { "raster-opacity": op, "raster-fade-duration": 0 } }, map.getLayer("overlay-base") ? "overlay-base" : undefined);
          });
        }
      }
      this.dataSigs.set(l.id, dataSig);
      this.sigs.set(l.id, sig);
    }
    // draw order: project.layers[0] is on top
    const firstOverlay = map.getLayer("overlay-base") ? "overlay-base" : undefined;
    for (let i = p.layers.length - 1; i >= 0; i--) {
      for (const lid of this.ids.get(p.layers[i].id) || []) if (map.getLayer(lid)) map.moveLayer(lid, firstOverlay);
    }
    // labels above all geometry
    for (const l of p.layers) for (const lid of this.ids.get(l.id) || []) if (lid.endsWith(":lab") && map.getLayer(lid)) map.moveLayer(lid, firstOverlay);
    this.applySelection(p.selection);
    this.applyTerrain(p);
  }

  removeLayer(id: string) {
    for (const lid of this.ids.get(id) || []) if (this.map.getLayer(lid)) this.map.removeLayer(lid);
    if (this.map.getSource("src:" + id)) this.map.removeSource("src:" + id);
    if (this.map.getSource("src:" + id + ":dots")) this.map.removeSource("src:" + id + ":dots");
    this.ids.delete(id);
    this.sigs.delete(id);
    this.dataSigs.delete(id);
    this.selected.delete(id);
    this.clustered.delete(id);
  }

  applySelection(sel: Record<string, number[]>, force = false) {
    const map = this.map;
    for (const [id] of this.ids) {
      const src = "src:" + id;
      if (!map.getSource(src) || (map.getSource(src) as any).type !== "geojson") continue;
      const want = new Set(this.showSelection ? sel[id] || [] : []);
      const had = this.selected.get(id) || new Set<number>();
      if (!force && want.size === had.size && [...want].every((f) => had.has(f))) continue;
      const filter: any = ["in", ["get", "__fid"], ["literal", want.size ? [...want] : [-1]]];
      for (const lid of this.ids.get(id) || []) if ((lid.endsWith(":sel") || lid.endsWith(":self")) && map.getLayer(lid)) map.setFilter(lid, filter);
      this.selected.set(id, want);
    }
  }

  applyTerrain(p: Project) {
    const map = this.map;
    // a raster chosen as a 3D surface wins (a canopy height model, a DEM...), then the first elevation-looking raster
    const shown = this.scene ? p.layers.filter((l) => l.kind === "raster" && isShown(l, p)) : [];
    const surf = shown.find((l) => l.style?.surface);
    const dem = surf || shown.find((l) => l.style?.surface !== false && (l.style?.z_to_m || l.style?.type === "stretch"));
    const exag = surf ? +(surf.style.surface_exag ?? 1) : this.exaggeration;
    // with no elevation layer, Earth uses world terrain (Terrarium tiles from AWS Open Data)
    // a raster shown as a 3D surface rises by its height above its own lowest value (no cliff at its edges)
    const want = dem ? dem.id + (surf ? "~rel" : "") : this.scene && this.world === "Earth" ? "@world" : null;
    if (want === this.terrainId) { if (want) map.setTerrain({ source: "terrain", exaggeration: exag }); return; }
    if (this.terrainId) {
      map.setTerrain(null);
      if (map.getLayer("terrain-shade")) map.removeLayer("terrain-shade");
      if (map.getSource("terrain")) map.removeSource("terrain");
      if (map.getSource("terrain-hs")) map.removeSource("terrain-hs");
    }
    this.terrainId = want;
    if (!want) return;
    const world = want === "@world";
    const tiles = world ? ["https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"] : [`gispro://terrain/${encodeURIComponent(want)}/{z}/{x}/{y}`];  // "<id>~rel" = relative heights
    const extra = world ? { maxzoom: 15, attribution: "Terrain: Mapzen, AWS Open Data (SRTM, GMTED, ETOPO1 and others)" } : { maxzoom: 17 };
    map.addSource("terrain", { type: "raster-dem", tiles, tileSize: 256, encoding: "terrarium", ...extra });
    map.addSource("terrain-hs", { type: "raster-dem", tiles, tileSize: 256, encoding: "terrarium", ...extra });
    map.addLayer({ id: "terrain-shade", type: "hillshade", source: "terrain-hs", paint: { "hillshade-exaggeration": 0.35, "hillshade-shadow-color": "#5a5040" } }, map.getLayer("basemap") ? undefined : undefined);
    const first = p.layers.length ? (this.ids.get(p.layers[p.layers.length - 1].id) || [])[0] : undefined;
    if (first && map.getLayer(first)) map.moveLayer("terrain-shade", first);
    map.setTerrain({ source: "terrain", exaggeration: exag });
  }

  /** Sky and haze in 3D, the globe at small scales. */
  applyScene(globe: boolean, dark: boolean) {
    const map = this.map;
    try {
      (map as any).setProjection?.({ type: globe ? "globe" : "mercator" });
      if (globe) (map as any).setSky?.({ "sky-color": "#05080f", "horizon-color": "#3d6fb3", "fog-color": "#0b1224",
        "sky-horizon-blend": 0.5, "horizon-fog-blend": 0.5, "fog-ground-blend": 0.5, "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 0.9, 4, 0.6, 7, 0] });
      else if (this.scene) (map as any).setSky?.({ "sky-color": dark ? "#0b1a2e" : "#8cc2f2", "horizon-color": dark ? "#2a3a52" : "#e6f1fb", "fog-color": dark ? "#1b2433" : "#eef3f8",
        "sky-horizon-blend": 0.6, "horizon-fog-blend": 0.6, "fog-ground-blend": 0.35, "atmosphere-blend": 0.4 });
      else (map as any).setSky?.(undefined);
    } catch { /* an older renderer: flat map without sky */ }
  }

  vectorLayerIds(p: Project) {
    const out: string[] = [];
    for (const l of p.layers) if (isShown(l, p) && l.kind === "vector") for (const lid of this.ids.get(l.id) || []) if (/:(fill|line|pt|ext)$/.test(lid) && this.map.getLayer(lid)) out.push(lid);
    return out;
  }
}

function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
