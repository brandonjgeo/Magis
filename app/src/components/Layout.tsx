// Print layout editor: a page of elements (map frames, text, legends, scale bars, north arrows,
// pictures and shapes) laid out in inches, edited on a zoomable pasteboard like a page-layout
// program's. Every element except the map itself draws as SVG, and the same SVG is
// rasterised for export, so the page exports exactly as it looks.
import { insets } from "../dock";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import maplibregl from "maplibre-gl";
import { call } from "../engine";
import { runTool } from "../actions";
import { BASEMAPS, baseStyle, MapSync } from "../mapsync";
import { FONTS as MAP_FONTS } from "../basemaps";
import { classSymbol, classes, patchSVG, rasterGradient } from "../symbols";
import { ctl } from "../mapctl";
import { boundsOf, metersPerPixel, UNITS } from "../geo";
import { applyState, get, isShown, set, toast, useStore, type Layer } from "../store";
import { I } from "../icons";

const PPI = 96; // CSS pixels per inch at 100%
const PT = 72;
export const SIZES: Record<string, [number, number]> = {
  Letter: [11, 8.5], Legal: [14, 8.5], Tabloid: [17, 11], "ANSI C": [22, 17], "ANSI D": [34, 22],
  A4: [11.69, 8.27], A3: [16.54, 11.69], A2: [23.39, 16.54], Custom: [11, 8.5],
};
const FONTS = ["System", "Inter", "Segoe UI", "Arial", "Helvetica", "Verdana", "Tahoma", "Trebuchet MS", "Georgia", "Times New Roman", "Garamond", "Palatino Linotype", "Courier New", "Consolas"];
const stack = (f?: string) => (!f || f === "System"
  ? "-apple-system, 'Segoe UI', Inter, Helvetica, Arial, sans-serif"
  : `'${f}', ${/Georgia|Times|Garamond|Palatino/.test(f) ? "serif" : /Courier|Consolas/.test(f) ? "monospace" : "sans-serif"}`);

export type ElType = "map" | "text" | "legend" | "north" | "scalebar" | "image" | "rect" | "ellipse" | "line";
type View = { center: [number, number]; zoom: number; bearing: number };
export type El = {
  id: string; type: ElType; name: string; x: number; y: number; w: number; h: number; rot?: number;
  hidden?: boolean; locked?: boolean; opacity?: number;
  text?: string; font?: string; size?: number; weight?: number; italic?: boolean; color?: string;
  align?: "left" | "center" | "right"; valign?: "top" | "middle" | "bottom"; lineH?: number;
  fill?: string; fillOp?: number; stroke?: string; strokeW?: number; radius?: number; dash?: string; arrow?: boolean; flip?: boolean;
  view?: View; basemap?: string; grid?: boolean;
  frame?: string; units?: string; divisions?: number; style?: string; exclude?: string[];
  src?: string; fit?: "contain" | "cover" | "fill";
  // scale bar and north arrow options
  fill2?: string; barH?: number; strokeBar?: number; subdiv?: number; labels?: "all" | "ends" | "none"; labelPos?: "above" | "below";
  unitLabel?: "abbrev" | "full" | "none"; unitPos?: "after" | "below"; fixedLen?: number; noRotate?: boolean; hideField?: boolean;
  /** The element group it's in: clicking any member selects them all, and they move and arrange together. */
  group?: string;
  /** Map frames: draw the map series sheets, with the current one highlighted (a locator or inset map). */
  idx?: { color?: string; others?: boolean; labels?: boolean; fill?: boolean };
  /** Map frames: layers this frame leaves out. */
  hideLayers?: string[];
};
export type ElGroup = { id: string; name: string };
const TYPE_NAME: Record<ElType, string> = { map: "Map frame", text: "Text", legend: "Legend", north: "North arrow", scalebar: "Scale bar", image: "Picture", rect: "Rectangle", ellipse: "Ellipse", line: "Line" };
const TYPE_ICON: Record<ElType, string> = { map: "mapf", text: "text", legend: "legend", north: "north", scalebar: "scalebar", image: "image", rect: "rect", ellipse: "ellipse", line: "line" };
const DEF = { v: 0, size: "Letter", orient: "Landscape", cw: 11, ch: 8.5, elements: [] as El[], fmt: "PDF", dpi: 300, series: null as null | Series, scaleEls: true,
  bg: "#ffffff", margins: [0.25, 0.25, 0.25, 0.25] as number[], showMargins: false, groups: [] as ElGroup[] };
/** A map series: one page per value of a field, with the map frame moved to fit each page's features. */
export type Series = { layer: string; field: string; frame?: string; sort?: string; desc?: boolean; extent?: "best" | "center" | "fixed" | "index"; margin?: number; scale?: number; only?: string[] };
type Page = { value: string; bounds: number[] | null; props: Record<string, any>; features: any[] };
type Model = typeof DEF;

export function useLayout(): Model {
  const lay = useStore((s) => s.project?.layout);
  return { ...DEF, ...(lay || {}) };
}
const model = (): Model => ({ ...DEF, ...(get().project?.layout || {}) });
export function pageSize(L: Pick<Model, "size" | "orient" | "cw" | "ch">): [number, number] {
  if (L.size === "Custom") return [L.cw || 11, L.ch || 8.5];
  const [a, b] = SIZES[L.size] || SIZES.Letter;
  return L.orient === "Portrait" ? [b, a] : [a, b];
}

let saveT: any;
export function patchLayout(patch: any) {
  const p = get().project;
  if (!p) return;
  const layout = { ...p.layout, ...patch };
  set({ project: { ...p, layout } });
  clearTimeout(saveT);
  saveT = setTimeout(() => {
    saveT = null;
    const send = get().project?.layout;
    call<any>("project.set", { layout: send }).then((st) => applyState({ ...st, layout: get().project?.layout ?? st.layout })).catch((e) => toast(e.message));
  }, 400);
}

// ---------------------------------------------------------- editor state
type Tool = "select" | "text" | "rect" | "ellipse" | "line" | "image" | "map" | "legend" | "north" | "scalebar";
type UI = {
  sel: string[]; tool: Tool; z: number; ox: number; oy: number; fit: boolean; editing: string | null; active: string | null;
  draft: El[] | null; guides: { x: number[]; y: number[] }; marquee: null | { x: number; y: number; w: number; h: number };
  cursor: null | [number, number]; pages: Page[]; page: number;
  seriesView: null | { id: string; view: View }; space: boolean; v: number;
};
let ui: UI = { sel: [], tool: "select", z: 0.6, ox: 40, oy: 40, fit: true, editing: null, active: null, draft: null, guides: { x: [], y: [] }, marquee: null, cursor: null, pages: [], page: 0, seriesView: null, space: false, v: 0 };
const uisubs = new Set<() => void>();
function setUI(p: Partial<UI> | ((u: UI) => Partial<UI>)) {
  ui = { ...ui, ...(typeof p === "function" ? p(ui) : p), v: ui.v + 1 };
  uisubs.forEach((f) => f());
}
const useUI = () => useSyncExternalStore((f) => { uisubs.add(f); return () => { uisubs.delete(f); }; }, () => ui);
const elements = (): El[] => ui.draft ?? model().elements;

// undo history for the layout (separate from the engine's data undo)
const hist = { past: [] as any[], future: [] as any[], key: "", t: 0 };
const snap = () => { const L = model(); return { size: L.size, orient: L.orient, cw: L.cw, ch: L.ch, elements: L.elements }; };
function commit(patch: any, key = "") {
  const now = Date.now();
  const coalesce = key && key === hist.key && (key.startsWith("~") || now - hist.t < 900);
  if (!coalesce) { hist.past.push(snap()); if (hist.past.length > 150) hist.past.shift(); }
  hist.future = []; hist.key = key; hist.t = now;
  patchLayout(patch);
}
/** Send a layout change that is still waiting, and start a fresh undo history (before opening another layout). */
export async function flushLayout(resetHistory = false) {
  if (saveT) {
    clearTimeout(saveT);
    saveT = null;
    await call("project.set", { layout: get().project?.layout }).catch((e: any) => toast(e.message));
  }
  if (resetHistory) { hist.past = []; hist.future = []; hist.key = ""; setUI({ sel: [], editing: null, active: null, draft: null, pages: [], page: 0, seriesView: null }); }
}
export function layoutUndo(redo = false) {
  const from = redo ? hist.future : hist.past, to = redo ? hist.past : hist.future;
  const s = from.pop();
  if (!s) { toast(redo ? "Nothing to redo in the layout" : "Nothing to undo in the layout"); return; }
  to.push(snap());
  hist.key = "";
  patchLayout(s);
  setUI({ sel: ui.sel.filter((id) => s.elements.some((e: El) => e.id === id)), draft: null, editing: null });
}
const setEls = (els: El[], key = "") => commit({ elements: els }, key);
const updEl = (id: string, patch: Partial<El>, key = "") => setEls(model().elements.map((e) => (e.id === id ? { ...e, ...patch } : e)), key);
const updSel = (patch: Partial<El>, key = "") => setEls(model().elements.map((e) => (ui.sel.includes(e.id) ? { ...e, ...patch } : e)), key);
const nid = () => Math.random().toString(36).slice(2, 9);

// ------------------------------------------------------------ element groups
/** The ids plus every other member of the groups they're in. */
function withGroups(ids: string[], all = elements()) {
  const gs = new Set(all.filter((e) => ids.includes(e.id) && e.group).map((e) => e.group));
  return [...new Set([...ids, ...all.filter((e) => e.group && gs.has(e.group)).map((e) => e.id)])];
}
const liveGroups = (L: Model = model()) => (L.groups || []).filter((g) => L.elements.some((e) => e.group === g.id));
/** Group the selected elements, together in the drawing order where the topmost of them was. */
export function groupSelection() {
  const all = model().elements, sel = all.filter((e) => ui.sel.includes(e.id));
  if (sel.length < 2) { toast("Select two or more elements to group (Shift-click or drag a box)"); return; }
  const gid = nid();
  const groups = liveGroups();
  let n = groups.length + 1;
  while (groups.some((g) => g.name === `Group ${n}`)) n++;
  const top = Math.max(...sel.map((e) => all.indexOf(e)));
  const rest = all.filter((e) => !sel.includes(e));
  const at = rest.filter((e) => all.indexOf(e) < top).length;
  const members = sel.map((e) => ({ ...e, group: gid }));
  commit({ elements: [...rest.slice(0, at), ...members, ...rest.slice(at)], groups: [...groups, { id: gid, name: `Group ${n}` }] });
  toast(`Grouped ${sel.length} elements. Ctrl-click one to select it on its own.`);
}
export function ungroupSelection() {
  const all = model().elements;
  const gs = new Set(all.filter((e) => ui.sel.includes(e.id) && e.group).map((e) => e.group));
  if (!gs.size) return;
  commit({ elements: all.map((e) => (e.group && gs.has(e.group) ? { ...e, group: undefined } : e)), groups: liveGroups().filter((g) => !gs.has(g.id)) });
}
const renameElGroup = (gid: string, name: string) => commit({ groups: liveGroups().map((g) => (g.id === gid ? { ...g, name } : g)) });

// ------------------------------------------------------------ map frames
const frames = new Map<string, { map: maplibregl.Map; sync: MapSync }>();
const effView = (el: El): View => (ui.seriesView?.id === el.id ? ui.seriesView.view : el.view || { center: [0, 0], zoom: 2, bearing: 0 });
const frameFor = (el: El, list: El[]) => list.find((e) => e.id === el.frame && e.type === "map") || list.find((e) => e.type === "map");
const scaleDen = (v: View) => (metersPerPixel(v.center[1], v.zoom) * PPI) / 0.0254;
const zoomForScale = (lat: number, den: number) => Math.log2(metersPerPixel(lat, 0) / ((den * 0.0254) / PPI));
function mainView(w: number, h: number): View {
  const m = ctl.map;
  if (!m) { const v = get().project?.view || {}; return { center: v.center || [0, 0], zoom: (v.zoom ?? 10) - 1, bearing: v.bearing || 0 }; }
  const c = m.getContainer(), cc = m.getCenter();
  const k = Math.min((w * PPI) / c.clientWidth, (h * PPI) / c.clientHeight);
  return { center: [cc.lng, cc.lat], zoom: m.getZoom() + Math.log2(k), bearing: m.getBearing() };
}
/** The view of a map frame w×h inches that shows bounds [west, south, east, north], from the main map's camera. */
function fitView(b: number[], w: number, h: number): View | null {
  const m = ctl.map;
  if (!m || b?.length !== 4) return null;
  const c = m.getContainer();
  const cam = m.cameraForBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 24, maxZoom: 19 } as any);
  if (!cam) return null;
  const k = Math.min((w * PPI) / c.clientWidth, (h * PPI) / c.clientHeight);
  const cc = maplibregl.LngLat.convert(cam.center as any);
  return { center: [cc.lng, cc.lat], zoom: (cam.zoom ?? 10) + Math.log2(k), bearing: 0 };
}
function idle(m: maplibregl.Map) {
  return new Promise<void>((res) => { let done = false; const fin = () => { if (!done) { done = true; res(); } }; m.once("idle", fin); setTimeout(fin, 10000); m.triggerRepaint(); });
}
function viewOfBounds(el: El, b: number[], padIn = 0.15): View | null {
  const f = frames.get(el.id);
  if (!f) return null;
  const pad = padIn * PPI;
  const cam = f.map.cameraForBounds([[b[0], b[1]], [b[2], b[3]]], { padding: { top: pad, bottom: pad, left: pad, right: pad }, bearing: el.view?.bearing || 0, maxZoom: 19 } as any);
  if (!cam) return null;
  const c = maplibregl.LngLat.convert(cam.center as any);
  return { center: [c.lng, c.lat], zoom: cam.zoom ?? 10, bearing: el.view?.bearing || 0 };
}

// ------------------------------------------------------ default elements
function defaults(old: any, W: number, H: number): El[] {
  const on = { title: true, frame: true, legend: true, north: true, scalebar: true, grid: false, text: true, ...(old?.els || {}) };
  const m = 0.4, top = 1.0, bottom = 0.75, fw = W - 2 * m, fh = H - top - bottom;
  // a layout the agent made can name the area to show (longitude and latitude bounds)
  const view = (old?.fit && fitView(old.fit, fw, fh)) || mainView(fw, fh);
  const map: El = { id: nid(), type: "map", name: "Map frame", x: m, y: top, w: fw, h: fh, stroke: "#1d1d1f", strokeW: 1, grid: !!on.grid, view, hidden: !on.frame };
  const ink = "#1d1d1f";
  return [
    map,
    { id: nid(), type: "legend", name: "Legend", x: m + 0.15, y: top + fh - 0.15 - 1.8, w: 2.1, h: 1.8, frame: map.id, text: "Legend", size: 9, color: ink, fill: "#ffffff", fillOp: 0.94, hidden: !on.legend },
    { id: nid(), type: "north", name: "North arrow", x: W - m - 0.6, y: top + 0.15, w: 0.45, h: 0.62, frame: map.id, color: ink, hidden: !on.north },
    { id: nid(), type: "scalebar", name: "Scale bar", x: W - m - 0.15 - 2.6, y: top + fh - 0.15 - 0.5, w: 2.6, h: 0.5, frame: map.id, units: old?.units || get().units || "feet", size: 8, divisions: 4, color: ink, fill: "#ffffff", fillOp: 0.94, hidden: !on.scalebar },
    { id: nid(), type: "text", name: "Title", x: m, y: 0.3, w: fw, h: 0.6, text: old?.title || "{project}", size: 22, weight: 700, color: ink, valign: "middle", hidden: !on.title },
    { id: nid(), type: "text", name: "Notes", x: m, y: H - 0.62, w: W - 2 * m - 3.3, h: 0.45, text: old?.text || "", size: 9, color: "#3a3a3c", hidden: !on.text },
    { id: nid(), type: "text", name: "Credits", x: W - m - 3.2, y: H - 0.62, w: 3.2, h: 0.5, text: "{crs} · {credits} · Made with Magis", size: 7, color: "#6e6e73", align: "right" },
  ];
}
function newElement(type: ElType, x: number, y: number, w: number, h: number, list: El[]): El {
  const ink = "#1d1d1f";
  const map = list.find((e) => ui.sel.includes(e.id) && e.type === "map") || list.find((e) => e.type === "map");
  const n = list.filter((e) => e.type === type).length + 1;
  const base: El = { id: nid(), type, name: `${TYPE_NAME[type]}${n > 1 ? " " + n : ""}`, x, y, w, h };
  switch (type) {
    case "text": return { ...base, text: "Text", size: 14, color: ink };
    case "rect": return { ...base, fill: "#ffffff", stroke: ink, strokeW: 1, radius: 0 };
    case "ellipse": return { ...base, fill: "#ffffff", stroke: ink, strokeW: 1 };
    case "line": return { ...base, stroke: ink, strokeW: 1.5 };
    case "map": return { ...base, stroke: ink, strokeW: 1, view: mainView(w, h) };
    case "legend": return { ...base, frame: map?.id, text: "Legend", size: 9, color: ink, fill: "#ffffff", fillOp: 0.94 };
    case "north": return { ...base, frame: map?.id, color: ink };
    case "scalebar": return { ...base, frame: map?.id, units: get().units || "feet", size: 8, divisions: 4, color: ink, fill: "#ffffff", fillOp: 0.94 };
    case "image": return { ...base, fit: "contain" };
  }
}
const DEFAULT_SIZE: Record<string, [number, number]> = { text: [3, 0.5], rect: [2, 1.4], ellipse: [2, 1.4], line: [2, 0], map: [5, 3.5], legend: [2, 1.8], north: [0.45, 0.62], scalebar: [2.6, 0.5], image: [3, 2] };

// ------------------------------------------------------------- drawing
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
let mctx: CanvasRenderingContext2D | null = null;
function measure(t: string, font: string) { mctx ||= document.createElement("canvas").getContext("2d")!; mctx.font = font; return mctx.measureText(t).width; }
const fontCss = (el: El, size: number) => `${el.italic ? "italic " : ""}${el.weight || 400} ${size}px ${stack(el.font)}`;
function wrapLines(text: string, font: string, maxW: number) {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const w of para.split(/ +/)) {
      const t = line ? line + " " + w : w;
      if (line && measure(t, font) > maxW) { out.push(line); line = w; } else line = t;
    }
    out.push(line);
  }
  return out;
}
/** The page's number: the index's page_num when it has one (so an overview can be page 0), else its place in the series. */
const pageNum = (i: number) => { const n = ui.pages[i]?.props?.page_num; return n != null && n !== "" ? String(n) : String(i + 1); };
const hasCover = () => ui.pages.some((pg) => String(pg.props?.page_num) === "0");
/** Dynamic text for text elements: {name} or {name:argument}. */
export const TOKENS: [string, string][] = [
  ["{project}", "Project name"], ["{author}", "Your name"], ["{date}", "Today's date"], ["{time}", "The time"], ["{year}", "The year"],
  ["{crs}", "Coordinate system"], ["{scale}", "Map scale (1:N)"], ["{scaleIn}", "Map scale as 1 in = N ft"], ["{rotation}", "Map rotation"], ["{center}", "Map center (lat, long)"],
  ["{page}", "Page name"], ["{pageNum}", "Page number"], ["{pageCount}", "Number of pages (without page 0)"], ["{prevPage}", "Previous page number"], ["{nextPage}", "Next page number"],
  ["{attr:FIELD}", "A field of the page's index feature"], ["{layers}", "Visible layers"], ["{credits}", "Credits for the basemap and data"],
];
function tokens(t: string, list: El[]) {
  const p = get().project;
  const S = model().series;
  const f = (S && list.find((e) => e.id === S.frame && e.type === "map")) || list.find((e) => e.type === "map");
  const pg = ui.pages[ui.page];
  return t.replace(/\{(\w+)(?::([^}]+))?\}/g, (m, k, arg) => {
    const v = f ? effView(f) : null;
    if (k === "project") return p?.name ?? "";
    if (k === "date") return new Date().toLocaleDateString();
    if (k === "time") return new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    if (k === "year") return String(new Date().getFullYear());
    if (k === "crs") return get().crsInfo?.name || p?.crs || "";
    if (k === "page") return pg?.value ?? "";
    if (k === "pageNum") return ui.pages.length ? pageNum(ui.page) : "";
    if (k === "pageCount") return ui.pages.length ? String(ui.pages.length - (hasCover() ? 1 : 0)) : "";
    if (k === "prevPage" || k === "nextPage") {
      const own = pg?.props?.[k === "prevPage" ? "prev_page" : "next_page"];
      if (own != null) return String(own);
      const j = ui.page + (k === "prevPage" ? -1 : 1);
      return j >= 0 && j < ui.pages.length ? pageNum(j) : "";
    }
    if (k === "attr") { const x = pg?.props?.[arg || ""]; return x == null ? "" : String(x); }
    if (k === "author") return get().org?.user?.name || "";
    if (k === "layers") return (p?.layers || []).filter((l) => isShown(l, p) && !(f?.hideLayers || []).includes(l.id)).map((l) => l.name).join(", ");
    if (k === "credits") {
      const shown = (p?.layers || []).filter((l) => isShown(l, p) && !(f?.hideLayers || []).includes(l.id));
      const base = BASEMAPS[f?.basemap || p?.basemap || "light"] || BASEMAPS.light;
      const all = [base.attribution, ...shown.flatMap((l) => (l.attribution || (l.kind === "tiles" ? l.name : "")).split(" · "))].filter(Boolean);
      return [...new Set(all.flatMap((c) => c.split(" · ")))].join(" · ");
    }
    if (!v) return m;
    if (k === "scale") return `1:${Math.round(scaleDen(v)).toLocaleString()}`;
    if (k === "scaleIn") return `1 in = ${Math.round(scaleDen(v) / 12).toLocaleString()} ft`;
    if (k === "rotation") return `${Math.round(((v.bearing % 360) + 360) % 360)}°`;
    if (k === "center") return `${v.center[1].toFixed(5)}, ${v.center[0].toFixed(5)}`;
    return m;
  });
}
const paint = (c?: string) => (c ? esc(c) : "none");

function textBody(el: El, w: number, h: number, list: El[], skipText = false) {
  const size = el.size || 12, pad = 2, lh = size * (el.lineH || 1.2);
  let out = "";
  if (el.fill || el.stroke) out += `<rect x="${(el.strokeW || 0) / 2}" y="${(el.strokeW || 0) / 2}" width="${Math.max(0, w - (el.strokeW || 0))}" height="${Math.max(0, h - (el.strokeW || 0))}" fill="${paint(el.fill)}" fill-opacity="${el.fillOp ?? 1}" stroke="${paint(el.stroke)}" stroke-width="${el.stroke ? el.strokeW || 1 : 0}"/>`;
  if (skipText) return out;
  const font = fontCss(el, size);
  const lines = wrapLines(tokens(el.text || "", list), font, Math.max(1, w - 2 * pad));
  const total = lines.length * lh;
  const y0 = el.valign === "middle" ? (h - total) / 2 : el.valign === "bottom" ? h - pad - total : pad;
  const anchor = el.align === "center" ? "middle" : el.align === "right" ? "end" : "start";
  const x = el.align === "center" ? w / 2 : el.align === "right" ? w - pad : pad;
  out += `<text font-family="${esc(stack(el.font))}" font-size="${size}" font-weight="${el.weight || 400}" font-style="${el.italic ? "italic" : "normal"}" fill="${paint(el.color || "#1d1d1f")}" text-anchor="${anchor}">`;
  lines.forEach((l, i) => { out += `<tspan x="${x}" y="${y0 + i * lh + size * 0.93}" xml:space="preserve">${esc(l)}</tspan>`; });
  return out + "</text>";
}

function legendRows(el: El) {
  const layers = (get().project?.layers || []).filter((l) => isShown(l) && !(el.exclude || []).includes(l.id) && !(l.kind === "vector" && !l.geometry));
  const rows: { name: string; geom: string; sym?: any; ramp?: string[]; sub?: boolean }[] = [];
  for (const l of layers) {
    const geom = l.kind === "vector" ? l.geometry || "polygon" : "raster";
    if (l.kind !== "vector") { rows.push({ name: l.name, geom: "raster", ramp: l.kind === "raster" ? rasterGradient(l as Layer) : ["#dfe7d5", "#a8d3f2"] }); continue; }
    const cls = classes(l as Layer);
    if (cls.length > 1) {
      rows.push({ name: l.name + (l.style?.field && !el.hideField ? ` (${l.style.field})` : ""), geom: "none" });
      for (const c of cls.slice(0, 16)) rows.push({ name: c.label, geom, sym: classSymbol(l as Layer, c), sub: true });
    } else rows.push({ name: l.name, geom, sym: classSymbol(l as Layer) });
  }
  return rows;
}
function legendHeight(el: El) {
  const size = el.size || 9;
  return (6 + size * 1.5 + legendRows(el).length * size * 1.55 + 6) / PT;
}
function legendBody(el: El, w: number, h: number) {
  const size = el.size || 9, pad = 6, ink = paint(el.color || "#1d1d1f");
  let out = `<rect x="${(el.strokeW || 0) / 2}" y="${(el.strokeW || 0) / 2}" width="${w - (el.strokeW || 0)}" height="${h - (el.strokeW || 0)}" rx="3" fill="${paint(el.fill)}" fill-opacity="${el.fillOp ?? 1}" stroke="${paint(el.stroke)}" stroke-width="${el.stroke ? el.strokeW || 1 : 0}"/>`;
  const ff = esc(stack(el.font));
  let y = pad;
  if (el.text) { out += `<text x="${pad}" y="${y + size * 1.15}" font-family="${ff}" font-size="${size * 1.2}" font-weight="700" fill="${ink}">${esc(el.text)}</text>`; y += size * 1.5; }
  let gi = 0;
  for (const r of legendRows(el)) {
    if (y + size * 1.3 > h - 2) break;
    const x = pad + (r.sub ? 10 : 0), sw = size * 1.6, sh = size * 1.1, cy = y + size * 0.75;
    let tx = x;
    if (r.geom === "raster") {
      const id = `g${el.id}${gi++}`, cs = r.ramp || ["#999", "#eee"];
      out += `<defs><linearGradient id="${id}">${cs.map((c, i) => `<stop offset="${cs.length > 1 ? i / (cs.length - 1) : 0}" stop-color="${esc(c)}"/>`).join("")}</linearGradient></defs>`;
      out += `<rect x="${x}" y="${cy - sh / 2}" width="${sw}" height="${sh}" rx="1.5" fill="url(#${id})" stroke="rgba(0,0,0,.25)" stroke-width=".6"/>`;
      tx = x + sw + 5;
    } else if (r.geom !== "none") {
      out += `<g transform="translate(${x} ${cy - sh / 2})">${patchSVG(r.geom, r.sym || {}, sw, sh, `lg${el.id}${gi++}`, size / 11)}</g>`;
      tx = x + sw + 5;
    }
    out += `<text x="${tx}" y="${cy + size * 0.35}" font-family="${ff}" font-size="${size}" font-weight="${r.geom === "none" ? 600 : 400}" fill="${ink}">${esc(r.name)}</text>`;
    y += size * 1.55;
  }
  return out;
}
export const NORTH_STYLES: [string, string][] = [["classic", "Classic"], ["simple", "Simple"], ["arrow", "Arrow"], ["compass", "Compass"], ["circle", "Circle"], ["star", "Star"]];
function northArt(style: string, ink: string) {
  // drawn in a 30 × 40 box; north is up
  switch (style) {
    case "simple": return `<path d="M15 2l8 26-8-6-8 6z" fill="${ink}"/>`;
    case "arrow": return `<path d="M15 3l10 13h-6v19h-8v-19h-6z" fill="${ink}"/>`;
    case "compass": return `<circle cx="15" cy="20" r="11" fill="none" stroke="${ink}" stroke-width="1"/><path d="M15 2l3.5 14.5L15 20l-3.5-3.5z" fill="${ink}"/><path d="M15 38l3.5-14.5L15 20l-3.5 3.5z" fill="#ffffff" stroke="${ink}" stroke-width=".8"/><path d="M29 20l-10.5 3.5L15 20l3.5-3.5z" fill="#ffffff" stroke="${ink}" stroke-width=".8"/><path d="M1 20l10.5-3.5L15 20l-3.5 3.5z" fill="#ffffff" stroke="${ink}" stroke-width=".8"/>`;
    case "circle": return `<circle cx="15" cy="22" r="12" fill="#ffffff" stroke="${ink}" stroke-width="1.4"/><path d="M15 12l6 16-6-4-6 4z" fill="${ink}"/>`;
    case "star": return `<path d="M15 1l3 15 12 4-12 4-3 15-3-15-12-4 12-4z" fill="#ffffff" stroke="${ink}" stroke-width="1" stroke-linejoin="round"/><path d="M15 1l3 15-3 4zM15 39l-3-15 3-4zM30 20l-12 4-3-4zM0 20l12-4 3 4z" fill="${ink}"/>`;
    default: return `<path d="M15 2l9 30-9-7-9 7z" fill="${ink}"/><path d="M15 2l-9 30 9-7z" fill="#ffffff" stroke="${ink}" stroke-width="1.2" stroke-linejoin="round"/>`;
  }
}
export function northPreview(style: string, ink = "#1d1d1f") {
  return `<g transform="translate(0 -2)">${northArt(style, ink)}</g>${style === "compass" || style === "star" ? "" : `<text x="15" y="${style === "circle" ? 8 : 39.5}" text-anchor="middle" font-size="8" font-weight="700" fill="${ink}" font-family="sans-serif">N</text>`}`;
}
function northBody(el: El, w: number, h: number, list: El[]) {
  const f = frameFor(el, list);
  const b = f && !el.noRotate ? effView(f).bearing : 0;
  const ink = paint(el.color || "#1d1d1f");
  if (el.style === "custom" && el.src) {
    return `<g transform="rotate(${-b} ${w / 2} ${h / 2})"><image href="${esc(el.src)}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="xMidYMid meet"/></g>`;
  }
  const s = Math.min(w / 30, h / 40);
  const style = el.style || "classic";
  const n = style === "compass" || style === "star"
    ? `<text x="15" y="-1" text-anchor="middle" font-family="${esc(stack(el.font))}" font-size="7" font-weight="700" fill="${ink}" transform="rotate(${b} 15 -3)">N</text>`
    : `<text x="15" y="${style === "circle" ? 8 : 39.5}" text-anchor="middle" font-family="${esc(stack(el.font))}" font-size="8" font-weight="700" fill="${ink}" transform="rotate(${b} 15 ${style === "circle" ? 5 : 36})">N</text>`;
  const k = style === "compass" || style === "star" ? 0.86 : 1;
  return `<g transform="translate(${w / 2} ${h / 2}) scale(${s * k}) rotate(${-b}) translate(-15 ${style === "compass" || style === "star" ? -18 : -20})">${northArt(style, ink)}${n}</g>`;
}
const NICE = [8, 6, 5, 4, 3, 2.5, 2, 1.5, 1];
const niceFloor = (v: number) => { if (v <= 0) return 0; const p = 10 ** Math.floor(Math.log10(v)); const f = v / p; return (NICE.find((n) => f >= n) ?? 1) * p; };
export const SB_UNITS: Record<string, { short: string; full: string; perMeter: number }> = {
  feet: { short: "ft", full: "Feet", perMeter: 3.280839895 }, yards: { short: "yd", full: "Yards", perMeter: 1.0936132983 },
  miles: { short: "mi", full: "Miles", perMeter: 1 / 1609.344 }, meters: { short: "m", full: "Meters", perMeter: 1 },
  kilometers: { short: "km", full: "Kilometers", perMeter: 1 / 1000 }, nautical: { short: "NM", full: "Nautical miles", perMeter: 1 / 1852 },
};
export const SB_STYLES: [string, string][] = [["alternating", "Alternating"], ["double", "Double alternating"], ["single", "Solid bar"], ["hollow", "Hollow bar"], ["line", "Line with ticks"], ["stepped", "Stepped line"]];
function scalebarBody(el: El, w: number, h: number, list: El[]) {
  const size = el.size || 8, pad = 5, ink = paint(el.color || "#1d1d1f"), alt = paint(el.fill2 || "#ffffff");
  let out = `<rect x="0" y="0" width="${w}" height="${h}" rx="3" fill="${paint(el.fill)}" fill-opacity="${el.fillOp ?? 1}" stroke="${paint(el.stroke)}" stroke-width="${el.stroke ? el.strokeW || 1 : 0}"/>`;
  const f = frameFor(el, list);
  const ff = esc(stack(el.font));
  if (!f) return out + `<text x="${pad}" y="${h / 2}" font-family="${ff}" font-size="${size}" fill="${ink}">Add a map frame</text>`;
  const v = effView(f), u = SB_UNITS[el.units || "feet"] || SB_UNITS.feet;
  const unitsPerPt = (metersPerPixel(v.center[1], v.zoom) * PPI * u.perMeter) / PT; // ground units per point on paper
  const unitTxt = el.unitLabel === "none" ? "" : el.unitLabel === "full" ? u.full : u.short;
  const unitBelow = el.unitPos === "below";
  const n = Math.max(1, Math.min(12, el.divisions || 4));
  const fmtN = (x: number) => x.toLocaleString(undefined, { maximumFractionDigits: x < 1 ? 2 : x < 10 ? 1 : 0 });
  const font = `${el.weight && el.weight >= 600 ? "bold " : ""}${size}px ${stack(el.font)}`;
  const reserve = unitTxt && !unitBelow ? measure(` ${unitTxt}`, font) + measure("0000", font) / 2 : measure("0000", font) / 2;
  const avail = Math.max(10, w - 2 * pad - reserve);
  const d = el.fixedLen && el.fixedLen > 0 ? el.fixedLen : niceFloor((avail * unitsPerPt) / n) * n;
  const bw = d / unitsPerPt;
  const bh = Math.max(1, el.barH ?? Math.max(3, size * 0.55));
  const above = el.labelPos === "above";
  const labelH = el.labels === "none" ? 0 : size * 1.15;
  const y = pad + (above ? labelH + 1 : 0);
  const x0 = pad;
  const sub = Math.max(0, Math.min(10, el.subdiv || 0));
  const seg = bw / n;
  // segment boundaries along the bar: the first division may be subdivided
  const cuts: number[] = [];
  if (sub > 1) for (let i = 0; i < sub; i++) cuts.push((seg * i) / sub);
  for (let i = sub > 1 ? 1 : 0; i <= n; i++) cuts.push(seg * i);
  const style = el.style || "alternating";
  const sw = Math.max(0.5, el.strokeBar ?? 0.8);
  if (style === "alternating" || style === "double") {
    const rows = style === "double" ? 2 : 1, rh = bh / rows;
    for (let r = 0; r < rows; r++)
      for (let i = 0; i < cuts.length - 1; i++) out += `<rect x="${x0 + cuts[i]}" y="${y + r * rh}" width="${cuts[i + 1] - cuts[i]}" height="${rh}" fill="${(i + r) % 2 ? alt : ink}"/>`;
    out += `<rect x="${x0}" y="${y}" width="${bw}" height="${bh}" fill="none" stroke="${ink}" stroke-width="${sw}"/>`;
  } else if (style === "single") {
    out += `<rect x="${x0}" y="${y}" width="${bw}" height="${bh}" fill="${ink}"/>`;
  } else if (style === "hollow") {
    out += `<rect x="${x0}" y="${y}" width="${bw}" height="${bh}" fill="${alt}" stroke="${ink}" stroke-width="${sw}"/>`;
    for (const c of cuts.slice(1, -1)) out += `<line x1="${x0 + c}" y1="${y}" x2="${x0 + c}" y2="${y + bh}" stroke="${ink}" stroke-width="${sw}"/>`;
  } else if (style === "line") {
    const ly = above ? y + bh : y;
    out += `<line x1="${x0}" y1="${ly}" x2="${x0 + bw}" y2="${ly}" stroke="${ink}" stroke-width="${sw * 1.4}"/>`;
    cuts.forEach((c, i) => {
      const major = i === 0 || i === cuts.length - 1 || cuts.indexOf(c) >= sub;
      const th = major ? bh : bh * 0.55;
      out += `<line x1="${x0 + c}" y1="${above ? ly - th : ly}" x2="${x0 + c}" y2="${above ? ly : ly + th}" stroke="${ink}" stroke-width="${sw}"/>`;
    });
  } else if (style === "stepped") {
    let d0 = `M${x0} ${y + bh}`;
    for (let i = 0; i < cuts.length - 1; i++) {
      const yy = i % 2 ? y + bh : y;
      d0 += `L${x0 + cuts[i]} ${yy}L${x0 + cuts[i + 1]} ${yy}`;
    }
    d0 += `L${x0 + bw} ${y + bh}`;
    out += `<path d="${d0}" fill="none" stroke="${ink}" stroke-width="${sw * 1.3}" stroke-linejoin="miter"/>`;
  }
  // labels
  out += `<g font-family="${ff}" font-size="${size}" fill="${ink}"${el.weight && el.weight >= 600 ? ' font-weight="700"' : ""}${el.italic ? ' font-style="italic"' : ""}>`;
  const ty = above ? y - 2.5 : y + bh + size * 1.05;
  if (el.labels !== "none") {
    const marks = el.labels === "ends" ? [0, n] : Array.from({ length: n + 1 }, (_, i) => i);
    for (const i of marks) {
      const x = x0 + seg * i, val = (d / n) * i;
      const last = i === n;
      out += `<text x="${x}" y="${ty}" text-anchor="${i === 0 ? "start" : "middle"}">${fmtN(val)}${last && unitTxt && !unitBelow ? " " + esc(unitTxt) : ""}</text>`;
    }
  } else if (unitTxt && !unitBelow) out += `<text x="${x0 + bw + 4}" y="${y + bh / 2 + size * 0.35}">${esc(unitTxt)}</text>`;
  if (unitTxt && unitBelow) out += `<text x="${x0 + bw / 2}" y="${(above ? y + bh : ty) + size * 1.15}" text-anchor="middle">${esc(unitTxt)}</text>`;
  out += `</g>`;
  return out;
}
export function scalebarHeight(el: El) {
  const size = el.size || 8, bh = el.barH ?? Math.max(3, size * 0.55);
  return (5 + bh + (el.labels === "none" ? 2 : size * 1.4) + (el.unitPos === "below" && el.unitLabel !== "none" ? size * 1.2 : 0) + 4) / PT;
}
function shapeBody(el: El, w: number, h: number) {
  const sw = el.stroke ? el.strokeW ?? 1 : 0;
  const dash = el.dash === "dash" ? `stroke-dasharray="${sw * 4} ${sw * 2.5}"` : el.dash === "dot" ? `stroke-dasharray="0 ${sw * 2.2}" stroke-linecap="round"` : "";
  const common = `fill="${paint(el.fill)}" fill-opacity="${el.fillOp ?? 1}" stroke="${paint(el.stroke)}" stroke-width="${sw}" ${dash}`;
  if (el.type === "rect") return `<rect x="${sw / 2}" y="${sw / 2}" width="${Math.max(0, w - sw)}" height="${Math.max(0, h - sw)}" rx="${el.radius || 0}" ${common}/>`;
  if (el.type === "ellipse") return `<ellipse cx="${w / 2}" cy="${h / 2}" rx="${Math.max(0, (w - sw) / 2)}" ry="${Math.max(0, (h - sw) / 2)}" ${common}/>`;
  // line from one corner to the other
  const lw = el.strokeW ?? 1.5;
  const [x1, y1, x2, y2] = el.flip ? [0, h, w, 0] : [0, 0, w, h];
  let out = `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${paint(el.stroke || "#1d1d1f")}" stroke-width="${lw}" stroke-linecap="${el.dash === "dot" ? "round" : "butt"}" ${el.dash === "dash" ? `stroke-dasharray="${lw * 4} ${lw * 2.5}"` : el.dash === "dot" ? `stroke-dasharray="0 ${lw * 2.2}"` : ""}/>`;
  if (el.arrow) {
    const a = Math.atan2(y2 - y1, x2 - x1), L = lw * 4 + 4, s = 0.45;
    const p = (ang: number) => `${x2 - L * Math.cos(a + ang)},${y2 - L * Math.sin(a + ang)}`;
    out += `<polygon points="${x2},${y2} ${p(s)} ${p(-s)}" fill="${paint(el.stroke || "#1d1d1f")}"/>`;
  }
  return out;
}
function mapOverlay(el: El, w: number, h: number) {
  let out = "";
  if (el.grid) {
    out += `<g stroke="rgba(0,0,0,.25)" stroke-width=".6">`;
    for (let i = 1; i < 4; i++) out += `<line x1="${(w * i) / 4}" y1="0" x2="${(w * i) / 4}" y2="${h}"/><line x1="0" y1="${(h * i) / 4}" x2="${w}" y2="${(h * i) / 4}"/>`;
    out += "</g>";
  }
  if (el.stroke) out += `<rect x="${(el.strokeW || 1) / 2}" y="${(el.strokeW || 1) / 2}" width="${w - (el.strokeW || 1)}" height="${h - (el.strokeW || 1)}" fill="none" stroke="${paint(el.stroke)}" stroke-width="${el.strokeW || 1}"/>`;
  return out;
}
function imageBody(el: El, w: number, h: number) {
  if (!el.src) return `<rect width="${w}" height="${h}" fill="#f2f2f7" stroke="#c7c7cc" stroke-dasharray="4 3"/><text x="${w / 2}" y="${h / 2}" text-anchor="middle" font-family="${esc(stack())}" font-size="10" fill="#8e8e93">Picture</text>`;
  const par = el.fit === "fill" ? "none" : el.fit === "cover" ? "xMidYMid slice" : "xMidYMid meet";
  return `<image href="${esc(el.src)}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="${par}"/>` + (el.stroke ? `<rect x="${(el.strokeW || 1) / 2}" y="${(el.strokeW || 1) / 2}" width="${w - (el.strokeW || 1)}" height="${h - (el.strokeW || 1)}" fill="none" stroke="${paint(el.stroke)}" stroke-width="${el.strokeW || 1}"/>` : "");
}
const padOf = (el: El) => Math.max(4, (el.strokeW || 1) * 3 + (el.arrow ? 8 : 0)); // points of bleed around the box

/** The element as an SVG document sized for `pxPerIn` pixels per inch, including `padOf` bleed. */
function elSVG(el: El, list: El[], pxPerIn: number, skipText = false) {
  const w = el.w * PT, h = el.h * PT, pad = padOf(el);
  const body = el.type === "text" ? textBody(el, w, h, list, skipText)
    : el.type === "legend" ? legendBody(el, w, h)
      : el.type === "north" ? northBody(el, w, h, list)
        : el.type === "scalebar" ? scalebarBody(el, w, h, list)
          : el.type === "map" ? mapOverlay(el, w, h)
            : el.type === "image" ? imageBody(el, w, h)
              : shapeBody(el, w, h);
  const clip = el.type === "legend" || el.type === "image" || el.type === "text" || el.type === "scalebar";
  const pw = ((w + 2 * pad) / PT) * pxPerIn, ph = ((h + 2 * pad) / PT) * pxPerIn;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${pw}" height="${ph}" viewBox="${-pad} ${-pad} ${w + 2 * pad} ${h + 2 * pad}">${clip ? `<defs><clipPath id="c${el.id}"><rect x="-1" y="-1" width="${w + 2}" height="${h + 2}"/></clipPath></defs><g clip-path="url(#c${el.id})">${body}</g>` : body}</svg>`;
}

// ----------------------------------------------------------- export
function svgImage(svg: string) {
  return new Promise<HTMLImageElement>((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error("Could not draw a layout element"));
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  });
}
/** Export the open layout as the layout pane does (its format and resolution) once its map frames have drawn. For the agent. */
export async function exportLayoutNow(): Promise<{ path: string }> {
  const start = Date.now();
  // the layout view builds its elements and frames after it opens
  while (Date.now() - start < 15000) {
    const L = model();
    const maps = L.elements.filter((e) => e.type === "map" && !e.hidden);
    if (L.v === 2 && L.elements.length && maps.every((e) => frames.has(e.id))) {
      await Promise.all(maps.map((e) => idle(frames.get(e.id)!.map)));
      const { url, ppi } = await renderPage(Number(L.dpi) || 300);
      return call<any>("layout.export", { image: url, format: L.fmt || "PDF", dpi: ppi, title: get().project?.name || "Layout" });
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("the layout didn't finish drawing");
}

async function renderPage(dpi: number): Promise<{ url: string; ppi: number }> {
  const L = model(), list = L.elements, [W, H] = pageSize(L);
  let ppi = Math.min(dpi, 7000 / Math.max(W, H));
  for (const e of list) if (e.type === "map" && !e.hidden) ppi = Math.min(ppi, 8000 / Math.max(e.w, e.h));
  const cv = document.createElement("canvas");
  cv.width = Math.round(W * ppi); cv.height = Math.round(H * ppi);
  const g = cv.getContext("2d")!;
  g.fillStyle = model().bg || "#ffffff"; g.fillRect(0, 0, cv.width, cv.height);
  for (const e of list) {
    if (e.hidden) continue;
    g.save();
    g.globalAlpha = e.opacity ?? 1;
    g.translate((e.x + e.w / 2) * ppi, (e.y + e.h / 2) * ppi);
    if (e.rot) g.rotate((e.rot * Math.PI) / 180);
    const x0 = (-e.w / 2) * ppi, y0 = (-e.h / 2) * ppi;
    if (e.type === "map") {
      const f = frames.get(e.id);
      if (f) {
        const old = f.map.getPixelRatio();
        f.map.setPixelRatio(ppi / PPI);
        await idle(f.map);
        g.drawImage(f.map.getCanvas(), x0, y0, e.w * ppi, e.h * ppi);
        f.map.setPixelRatio(old);
      }
    }
    const pad = (padOf(e) / PT) * ppi;
    const img = await svgImage(elSVG(e, list, ppi));
    g.drawImage(img, x0 - pad, y0 - pad);
    g.restore();
  }
  return { url: cv.toDataURL("image/png"), ppi };
}

// ------------------------------------------------------------- snapping
function snapBox(box: { x: number; y: number; w: number; h: number }, list: El[], skip: Set<string>, W: number, H: number, tol: number, ex = [true, true, true], ey = [true, true, true]) {
  const cx = [0, W / 2, W], cy = [0, H / 2, H];
  for (const e of list) if (!skip.has(e.id) && !e.hidden) { cx.push(e.x, e.x + e.w / 2, e.x + e.w); cy.push(e.y, e.y + e.h / 2, e.y + e.h); }
  const bx = [box.x, box.x + box.w / 2, box.x + box.w], by = [box.y, box.y + box.h / 2, box.y + box.h];
  let dx = 0, dy = 0, bestX = tol, bestY = tol, gx: number[] = [], gy: number[] = [];
  bx.forEach((v, i) => { if (!ex[i]) return; for (const c of cx) { const d = Math.abs(c - v); if (d < bestX - 1e-9) { bestX = d; dx = c - v; gx = [c]; } } });
  by.forEach((v, i) => { if (!ey[i]) return; for (const c of cy) { const d = Math.abs(c - v); if (d < bestY - 1e-9) { bestY = d; dy = c - v; gy = [c]; } } });
  return { dx, dy, gx, gy };
}

// ---------------------------------------------------------- map frame
/** The project as this frame draws it: without the layers the frame leaves out. */
const framed = <T extends { layers: Layer[] }>(p: T, el: El): T => (el.hideLayers?.length ? { ...p, layers: p.layers.map((l) => (el.hideLayers!.includes(l.id) ? { ...l, visible: false } : l)) } : p);
/** Draw (or clear) the map series sheets in a frame, the current page's sheet in its own color. */
function drawSheets(map: maplibregl.Map, el: El) {
  const ids = ["__idx-fill", "__idx-line", "__idx-cur", "__idx-lab"];
  const idx = el.idx;
  if (!idx || !ui.pages.length) { ids.forEach((i) => map.getLayer(i) && map.removeLayer(i)); if (map.getSource("__idx")) map.removeSource("__idx"); return; }
  const cur = ui.pages[ui.page];
  const features = ui.pages.flatMap((pg) => (String(pg.props?.page_num) === "0" ? [] : pg.features.map((f: any) => ({ type: "Feature", geometry: f.geometry, properties: { name: pg.value, cur: pg === cur ? 1 : 0 } }))));
  const data = { type: "FeatureCollection", features } as any;
  const color = idx.color || "#ff3b30";
  const src = map.getSource("__idx") as maplibregl.GeoJSONSource | undefined;
  if (src) src.setData(data); else map.addSource("__idx", { type: "geojson", data });
  const curF: any = ["==", ["get", "cur"], 1];
  const add = (spec: any) => { if (!map.getLayer(spec.id)) map.addLayer(spec); };
  add({ id: "__idx-fill", type: "fill", source: "__idx", paint: { "fill-color": color, "fill-opacity": 0 } });
  add({ id: "__idx-line", type: "line", source: "__idx", paint: { "line-color": "#6e6e73", "line-width": 1 } });
  add({ id: "__idx-cur", type: "line", source: "__idx", filter: curF, paint: { "line-color": color, "line-width": 2.5 } });
  add({ id: "__idx-lab", type: "symbol", source: "__idx", layout: { "text-field": ["get", "name"], "text-font": [MAP_FONTS.bold], "text-size": 11, "text-allow-overlap": false }, paint: { "text-color": "#1d1d1f", "text-halo-color": "#ffffff", "text-halo-width": 1.4 } });
  map.setPaintProperty("__idx-fill", "fill-opacity", idx.fill === false ? 0 : ["case", curF, 0.18, 0] as any);
  map.setPaintProperty("__idx-cur", "line-color", color);
  map.setFilter("__idx-line", idx.others === false ? ["==", ["get", "cur"], 2] : null);
  map.setLayoutProperty("__idx-lab", "visibility", idx.labels ? "visible" : "none");
  map.setFilter("__idx-lab", idx.others === false ? curF : null);
  for (const i of ids) map.moveLayer(i);
}

function MapFrame({ el, active }: { el: El; active: boolean }) {
  const div = useRef<HTMLDivElement>(null);
  const p = useStore((s) => s.project);
  const dv = useStore((s) => s.dataVersion);
  const U = useUI();
  const elRef = useRef(el);
  elRef.current = el;
  const view = effView(el);
  useEffect(() => {
    const basemap = el.basemap || get().project?.basemap || "light";
    const v = effView(el);
    const map = new maplibregl.Map({
      container: div.current!, style: baseStyle(basemap), attributionControl: false, center: v.center, zoom: v.zoom, bearing: v.bearing,
      canvasContextAttributes: { preserveDrawingBuffer: true }, maxCanvasSize: [8192, 8192], doubleClickZoom: false, boxZoom: false, keyboard: false,
      pitchWithRotate: false, fadeDuration: 0, pixelRatio: Math.min(4, Math.max(0.3, devicePixelRatio * ui.z)),
    } as any);
    map.dragPan.disable(); map.scrollZoom.disable(); map.touchZoomRotate.disable(); map.dragRotate.disable();
    const sync = new MapSync(map);
    sync.showSelection = false;
    sync.basemap = basemap;
    frames.set(el.id, { map, sync });
    map.on("load", () => { const pr = get().project; if (pr) sync.sync(framed(pr, elRef.current), get().dataVersion, false); drawSheets(map, elRef.current); setUI({}); });
    map.on("styledata", () => { if (elRef.current.idx && ui.pages.length && !map.getLayer("__idx-cur")) drawSheets(map, elRef.current); });
    map.on("moveend", (e: any) => {
      if (!e.originalEvent && !(e as any).fromUser) return;
      const c = map.getCenter();
      updEl(elRef.current.id, { view: { center: [c.lng, c.lat], zoom: map.getZoom(), bearing: map.getBearing() } }, `~view${elRef.current.id}`);
    });
    return () => { map.remove(); frames.delete(el.id); };
  }, []);
  // follow the model (or the series page) unless the person is panning it
  useEffect(() => {
    const m = frames.get(el.id)?.map;
    if (!m || active) return;
    const c = m.getCenter();
    if (Math.abs(c.lng - view.center[0]) > 1e-9 || Math.abs(c.lat - view.center[1]) > 1e-9 || Math.abs(m.getZoom() - view.zoom) > 1e-6 || Math.abs(m.getBearing() - view.bearing) > 1e-6)
      m.jumpTo({ center: view.center, zoom: view.zoom, bearing: view.bearing });
  }, [view.center[0], view.center[1], view.zoom, view.bearing, active]);
  // the frame's size on paper
  useEffect(() => { frames.get(el.id)?.map.resize(); }, [el.w, el.h]);
  // sharp at any workspace zoom
  useEffect(() => {
    const t = setTimeout(() => frames.get(el.id)?.map.setPixelRatio(Math.min(4, Math.max(0.3, devicePixelRatio * U.z))), 120);
    return () => clearTimeout(t);
  }, [U.z]);
  useEffect(() => {
    const m = frames.get(el.id)?.map;
    if (!m) return;
    const hs = [m.dragPan, m.scrollZoom, m.touchZoomRotate, m.dragRotate];
    hs.forEach((h) => (active ? h.enable() : h.disable()));
  }, [active]);
  useEffect(() => {
    const f = frames.get(el.id);
    if (!f || !p || !f.map.isStyleLoaded()) return;
    const b = el.basemap || p.basemap;
    const fp = framed(p, el);
    if (f.sync.basemap !== b) f.sync.setBasemap(b, fp, dv); else f.sync.sync(fp, dv, false);
  }, [p?.layers, p?.basemap, el.basemap, dv, (el.hideLayers || []).join("|")]);
  useEffect(() => {
    const m = frames.get(el.id)?.map;
    if (m && m.isStyleLoaded()) drawSheets(m, el);
  }, [U.pages, U.page, JSON.stringify(el.idx || null)]);
  return (
    <div className={`lmapw${active ? " active" : ""}`} onPointerDown={(e) => { if (active) e.stopPropagation(); }}>
      <div ref={div} className="lmap" style={{ width: el.w * PPI, height: el.h * PPI, transform: `scale(${U.z})` }} />
    </div>
  );
}

// -------------------------------------------------------------- view
export function LayoutView() {
  const p = useStore((s) => s.project);
  const lay = useStore((s) => insets(s));
  const U = useUI();
  const L = useLayout();
  const wsRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [W, H] = pageSize(L);
  const dims = useRef([W, H]);
  dims.current = [W, H];
  const list = U.draft ?? L.elements;

  // first open: turn the old fixed layout into elements
  useEffect(() => {
    if (!p || L.v === 2) return;
    const [w, h] = pageSize({ ...DEF, ...(p.layout || {}) });
    patchLayout({ ...DEF, ...(p.layout || {}), v: 2, elements: defaults(p.layout || {}, w, h) });
  }, [p?.path, L.v]);
  useEffect(() => {
    set({ leftTab: "elements" });
    return () => {
      if (get().leftTab === "elements") set({ leftTab: "layers" });
      setUI({ sel: [], editing: null, active: null, draft: null, tool: "select" });
    };
  }, []);

  // fit the page in the workspace
  function fit() {
    const r = wsRef.current?.getBoundingClientRect();
    if (!r || r.width < 50) return;
    // leave room for the rulers, the tool bar above the page and the zoom bar below it
    const [w, h] = dims.current, ml = 40, mr = 40, mt = 64, mb = 56;
    const aw = r.width - 20 - ml - mr, ah = r.height - 20 - mt - mb;
    const z = Math.max(0.05, Math.min(aw / (w * PPI), ah / (h * PPI)));
    setUI({ z, ox: 20 + ml + (aw - w * PPI * z) / 2, oy: 20 + mt + (ah - h * PPI * z) / 2, fit: true });
  }
  useEffect(() => { if (ui.fit) fit(); }, [W, H]);
  useEffect(() => {
    const ro = new ResizeObserver(() => { if (ui.fit) fit(); });
    ro.observe(wsRef.current!);
    return () => ro.disconnect();
  }, []);
  const zoomTo = (z2: number, cx?: number, cy?: number) => {
    const r = wsRef.current!.getBoundingClientRect();
    const px = cx ?? r.width / 2, py = cy ?? r.height / 2;
    const z = Math.max(0.05, Math.min(8, z2)), k = z / ui.z;
    setUI({ z, ox: px - (px - ui.ox) * k, oy: py - (py - ui.oy) * k, fit: false });
  };
  useEffect(() => {
    const el = wsRef.current!;
    const h = (e: WheelEvent) => {
      if (ui.active && (e.target as HTMLElement).closest?.(".lmapw.active")) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) zoomTo(ui.z * Math.exp(-e.deltaY * 0.0022), e.clientX - r.left, e.clientY - r.top);
      else setUI({ ox: ui.ox - (e.shiftKey ? e.deltaY : e.deltaX), oy: ui.oy - (e.shiftKey ? 0 : e.deltaY), fit: false });
    };
    el.addEventListener("wheel", h, { passive: false });
    return () => el.removeEventListener("wheel", h);
  }, []);

  // map series
  const series = L.series;
  const dv = useStore((s) => s.dataVersion);
  useEffect(() => {
    if (!series?.layer || !series.field) { setUI({ pages: [], page: 0, seriesView: null }); return; }
    call<any>("layer.geojson", { id: series.layer }).then((gj) => {
      const groups = new Map<string, any[]>();
      for (const f of gj.features) { const k = String(f.properties?.[series.field] ?? ""); if (!groups.has(k)) groups.set(k, []); groups.get(k)!.push(f); }
      const sk = series.sort || series.field;
      const key = (fs: any[]) => fs[0]?.properties?.[sk];
      const pages = [...groups.entries()].filter(([v]) => !series.only?.length || series.only.includes(v))
        .sort((a, b) => { const x = key(a[1]), y = key(b[1]); const c = typeof x === "number" && typeof y === "number" ? x - y : String(x ?? "").localeCompare(String(y ?? ""), undefined, { numeric: true }); return series.desc ? -c : c; })
        .map(([value, fs]) => ({ value, bounds: boundsOf({ type: "FeatureCollection", features: fs }), props: fs[0]?.properties || {}, features: fs }));
      setUI({ pages, page: Math.min(ui.page, Math.max(0, pages.length - 1)) });
    }).catch((e) => toast(e.message));
  }, [series?.layer, series?.field, series?.sort, series?.desc, (series?.only || []).join("|"), dv[series?.layer || ""]]);
  const seriesFrame = series ? L.elements.find((e) => e.id === series.frame && e.type === "map") || L.elements.find((e) => e.type === "map") : undefined;
  useEffect(() => {
    const b = U.pages[U.page]?.bounds;
    if (!series || !seriesFrame || !b) { if (ui.seriesView) setUI({ seriesView: null }); return; }
    if (series.extent === "index") {
      // a sheet from a map series index: its own scale and rotation; page 0 (no scale) fits every sheet
      const pr = U.pages[U.page].props || {}, den = Number(pr.map_scale) || 0, bearing = Number(pr.angle) || 0;
      const c: [number, number] = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
      const v = den > 0 ? { center: c, zoom: zoomForScale(c[1], den), bearing } : viewOfBounds({ ...seriesFrame, view: { ...(seriesFrame.view || { center: c, zoom: 10 }), bearing: 0 } }, b, ((series.margin ?? 4) / 100) * Math.min(seriesFrame.w, seriesFrame.h));
      if (v) setUI({ seriesView: { id: seriesFrame.id, view: v } });
      return;
    }
    let v = viewOfBounds(seriesFrame, b, ((series.margin ?? 10) / 100) * Math.min(seriesFrame.w, seriesFrame.h));
    if (v && series.extent && series.extent !== "best") {
      const own = seriesFrame.view || v;
      const zoom = series.extent === "fixed" && series.scale ? zoomForScale(v.center[1], series.scale) : own.zoom;
      v = { ...v, center: [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2], zoom };
    }
    if (v) setUI({ seriesView: { id: seriesFrame.id, view: v } });
  }, [U.page, U.pages, seriesFrame?.id, seriesFrame?.w, seriesFrame?.h, seriesFrame?.view?.zoom, series?.extent, series?.margin, series?.scale, frames.size]);

  // keys
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (/INPUT|TEXTAREA|SELECT/.test(t?.tagName) || t?.isContentEditable) return;
      if (get().modal || get().dialog) return;
      const k = e.key, ctrl = e.ctrlKey || e.metaKey;
      const sel = ui.sel, all = model().elements;
      const nudge = (dx: number, dy: number) => setEls(all.map((x) => (sel.includes(x.id) && !x.locked ? { ...x, x: x.x + dx, y: x.y + dy } : x)), "nudge");
      if (k === " " && !ui.space) { setUI({ space: true }); e.preventDefault(); return; }
      if (k === "Escape") { e.stopPropagation(); if (ui.editing || ui.active) setUI({ editing: null, active: null }); else if (ui.tool !== "select") setUI({ tool: "select" }); else setUI({ sel: [] }); return; }
      if ((k === "Delete" || k === "Backspace") && sel.length) { e.preventDefault(); setEls(all.filter((x) => !sel.includes(x.id) || x.locked)); setUI({ sel: [] }); return; }
      if (k.startsWith("Arrow") && sel.length) {
        e.preventDefault();
        const s = e.shiftKey ? 0.25 : 1 / 32;
        nudge(k === "ArrowLeft" ? -s : k === "ArrowRight" ? s : 0, k === "ArrowUp" ? -s : k === "ArrowDown" ? s : 0);
        return;
      }
      if (ctrl) {
        const kk = k.toLowerCase();
        if (kk === "d" && sel.length) { e.preventDefault(); duplicate(); }
        else if (kk === "g") { e.preventDefault(); if (e.shiftKey) ungroupSelection(); else groupSelection(); }
        else if (kk === "a") { e.preventDefault(); setUI({ sel: all.filter((x) => !x.hidden && !x.locked).map((x) => x.id) }); }
        else if (kk === "c" && sel.length) { clip = all.filter((x) => sel.includes(x.id)); }
        else if (kk === "v" && clip.length) { e.preventDefault(); paste(); }
        else if (k === "]" || k === "}") { e.preventDefault(); arrange(e.shiftKey ? "front" : "forward"); }
        else if (k === "[" || k === "{") { e.preventDefault(); arrange(e.shiftKey ? "back" : "backward"); }
        else if (k === "0") { e.preventDefault(); fit(); }
        else if (k === "1") { e.preventDefault(); zoomTo(1); }
        else if (k === "=" || k === "+") { e.preventDefault(); zoomTo(ui.z * 1.25); }
        else if (k === "-") { e.preventDefault(); zoomTo(ui.z / 1.25); }
        return;
      }
      const tk: Record<string, Tool> = { v: "select", t: "text", r: "rect", o: "ellipse", l: "line", f: "map" };
      if (tk[k.toLowerCase()]) { e.stopPropagation(); setUI({ tool: tk[k.toLowerCase()] }); }
    };
    const up = (e: KeyboardEvent) => { if (e.key === " ") setUI({ space: false }); };
    addEventListener("keydown", h, true);
    addEventListener("keyup", up);
    return () => { removeEventListener("keydown", h, true); removeEventListener("keyup", up); };
  }, []);

  if (!p) return null;
  const px = PPI * U.z;
  const toPage = (cx: number, cy: number): [number, number] => {
    const r = wsRef.current!.getBoundingClientRect();
    return [(cx - r.left - ui.ox) / (PPI * ui.z), (cy - r.top - ui.oy) / (PPI * ui.z)];
  };

  // ---------------------------------------------------------- pointer work
  function drag(e: React.PointerEvent, move: (ev: PointerEvent, dx: number, dy: number) => void, done?: (moved: boolean, ev: PointerEvent) => void) {
    const x0 = e.clientX, y0 = e.clientY;
    let moved = false;
    const mv = (ev: PointerEvent) => {
      const dx = ev.clientX - x0, dy = ev.clientY - y0;
      if (!moved && Math.abs(dx) + Math.abs(dy) < 3) return;
      moved = true;
      move(ev, dx, dy);
    };
    const upH = (ev: PointerEvent) => { removeEventListener("pointermove", mv); removeEventListener("pointerup", upH); done?.(moved, ev); };
    addEventListener("pointermove", mv);
    addEventListener("pointerup", upH);
  }
  function pan(e: React.PointerEvent) {
    const ox = ui.ox, oy = ui.oy;
    drag(e, (_ev, dx, dy) => setUI({ ox: ox + dx, oy: oy + dy, fit: false }));
  }
  function onBackground(e: React.PointerEvent) {
    if (e.button === 1 || ui.space) { e.preventDefault(); pan(e); return; }
    if (e.button !== 0) return;
    if (ui.editing || ui.active) setUI({ editing: null, active: null });
    const [sx, sy] = toPage(e.clientX, e.clientY);
    const tool = ui.tool;
    if (tool === "image") { fileRef.current?.click(); return; }
    if (tool !== "select") {
      const type = tool as ElType;
      drag(e, (ev) => {
        let [x, y] = toPage(ev.clientX, ev.clientY);
        if (ev.shiftKey && type !== "line") { const s = Math.max(Math.abs(x - sx), Math.abs(y - sy)); x = sx + Math.sign(x - sx || 1) * s; y = sy + Math.sign(y - sy || 1) * s; }
        if (ev.shiftKey && type === "line") { if (Math.abs(x - sx) > Math.abs(y - sy) * 2) y = sy; else if (Math.abs(y - sy) > Math.abs(x - sx) * 2) x = sx; }
        setUI({ marquee: { x: Math.min(sx, x), y: Math.min(sy, y), w: Math.abs(x - sx), h: Math.abs(y - sy) } });
        (drag as any).flip = (x - sx) * (y - sy) < 0;
        (drag as any).end = [x, y];
      }, (moved) => {
        const m = ui.marquee;
        const [dw, dh] = DEFAULT_SIZE[type];
        const box = moved && m && (m.w > 0.05 || m.h > 0.05) ? m : { x: sx - dw / 2, y: sy - dh / 2, w: dw, h: dh };
        if (type !== "line" && type !== "text") { box.w = Math.max(box.w, 0.1); box.h = Math.max(box.h, 0.1); }
        if (type === "text") { box.w = Math.max(box.w, 1); box.h = Math.max(box.h, 0.35); }
        const el = newElement(type, box.x, box.y, box.w, box.h, model().elements);
        if (type === "line") el.flip = moved ? !!(drag as any).flip : false;
        if (type === "legend" && !moved) el.h = Math.max(0.6, legendHeight(el));
        setEls([...model().elements, el]);
        setUI({ marquee: null, sel: [el.id], tool: "select", editing: type === "text" ? el.id : null });
        set({ right: "layout" });
      });
      return;
    }
    // marquee selection
    const keep = e.shiftKey ? ui.sel : [];
    if (!e.shiftKey) setUI({ sel: [] });
    drag(e, (ev) => {
      const [x, y] = toPage(ev.clientX, ev.clientY);
      const m = { x: Math.min(sx, x), y: Math.min(sy, y), w: Math.abs(x - sx), h: Math.abs(y - sy) };
      const hit = model().elements.filter((el) => !el.hidden && !el.locked && el.x < m.x + m.w && el.x + el.w > m.x && el.y < m.y + m.h && el.y + el.h > m.y).map((el) => el.id);
      setUI({ marquee: m, sel: withGroups([...new Set([...keep, ...hit])]) });
    }, () => setUI({ marquee: null }));
  }
  function onElement(e: React.PointerEvent, el: El) {
    if (e.button === 1 || ui.space) { e.stopPropagation(); e.preventDefault(); pan(e); return; }
    if (e.button !== 0 || ui.tool !== "select" || el.locked) return;
    e.stopPropagation();
    if (ui.editing === el.id || ui.active === el.id) return;
    if (ui.editing || ui.active) setUI({ editing: null, active: null });
    let sel = ui.sel;
    const ctrl = e.ctrlKey || e.metaKey;
    const mine = ctrl ? [el.id] : withGroups([el.id]);
    if (e.shiftKey) sel = sel.includes(el.id) ? sel.filter((x) => !mine.includes(x)) : [...new Set([...sel, ...mine])];
    else if (ctrl) sel = [el.id];
    else if (!sel.includes(el.id)) sel = mine;
    setUI({ sel });
    set({ right: "layout" });
    moveSelection(e, sel);
  }
  function moveSelection(e: React.PointerEvent, sel: string[]) {
    let start = model().elements;
    const [W0, H0] = dims.current;
    let ids = sel.filter((id) => !start.find((x) => x.id === id)?.locked);
    let duped = false;
    drag(e, (ev, dxp, dyp) => {
      if (ev.altKey && !duped) {
        duped = true;
        const regroup = new Map<string, string>();
        const copies = start.filter((x) => ids.includes(x.id)).map((x) => {
          if (x.group && !regroup.has(x.group)) regroup.set(x.group, nid());
          return { ...x, id: nid(), name: x.name + " copy", group: x.group ? regroup.get(x.group) : undefined };
        });
        if (regroup.size) { const gs = liveGroups(); patchLayout({ groups: [...gs, ...[...regroup].map(([o, id]) => ({ id, name: (gs.find((g) => g.id === o)?.name || "Group") + " copy" }))] }); }
        start = [...start, ...copies];
        ids = copies.map((c) => c.id);
        setUI({ sel: ids });
      }
      let dx = dxp / (PPI * ui.z), dy = dyp / (PPI * ui.z);
      if (ev.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      const moving = start.filter((x) => ids.includes(x.id));
      if (!moving.length) return;
      const bx = Math.min(...moving.map((m) => m.x)), by = Math.min(...moving.map((m) => m.y));
      const box = { x: bx + dx, y: by + dy, w: Math.max(...moving.map((m) => m.x + m.w)) - bx, h: Math.max(...moving.map((m) => m.y + m.h)) - by };
      let g = { x: [] as number[], y: [] as number[] };
      if (!ev.ctrlKey) {
        const s = snapBox(box, start, new Set(ids), W0, H0, 7 / (PPI * ui.z));
        dx += s.dx; dy += s.dy; g = { x: s.gx, y: s.gy };
      }
      setUI({ draft: start.map((x) => (ids.includes(x.id) ? { ...x, x: x.x + dx, y: x.y + dy } : x)), guides: g });
    }, (moved) => {
      if (moved && ui.draft) setEls(ui.draft);
      setUI({ draft: null, guides: { x: [], y: [] } });
    });
  }
  function resize(e: React.PointerEvent, el: El, hx: number, hy: number) {
    e.stopPropagation();
    const start = model().elements, s = start.find((x) => x.id === el.id)!;
    const [W0, H0] = dims.current;
    const rad = ((s.rot || 0) * Math.PI) / 180, cos = Math.cos(rad), sin = Math.sin(rad);
    const keepRatio = s.type === "north" || s.type === "image";
    drag(e, (ev, dxp, dyp) => {
      const dX = dxp / (PPI * ui.z), dY = dyp / (PPI * ui.z);
      const lx = dX * cos + dY * sin, ly = -dX * sin + dY * cos;
      let w = s.w + hx * lx, h = s.h + hy * ly;
      if ((ev.shiftKey !== keepRatio) && hx && hy) { const k = Math.max(w / s.w, h / s.h); w = s.w * k; h = s.h * k; }
      const min = 0.05;
      w = Math.max(min, w); h = Math.max(min, h);
      let g = { x: [] as number[], y: [] as number[] };
      // keep the opposite side fixed
      const ax = (-hx * s.w) / 2, ay = (-hy * s.h) / 2, bx = (-hx * w) / 2, by = (-hy * h) / 2;
      let cx = s.x + s.w / 2 + (ax - bx) * cos - (ay - by) * sin;
      let cy = s.y + s.h / 2 + (ax - bx) * sin + (ay - by) * cos;
      let box = { x: cx - w / 2, y: cy - h / 2, w, h };
      if (!s.rot && !ev.ctrlKey) {
        const sn = snapBox(box, start, new Set([s.id]), W0, H0, 7 / (PPI * ui.z), [hx < 0, false, hx > 0], [hy < 0, false, hy > 0]);
        if (hx < 0) { box.x += sn.dx; box.w -= sn.dx; } else if (hx > 0) box.w += sn.dx;
        if (hy < 0) { box.y += sn.dy; box.h -= sn.dy; } else if (hy > 0) box.h += sn.dy;
        g = { x: sn.gx, y: sn.gy };
      }
      setUI({ draft: start.map((x) => (x.id === s.id ? { ...x, ...box } : x)), guides: g });
    }, (moved) => {
      if (moved && ui.draft) setEls(ui.draft);
      setUI({ draft: null, guides: { x: [], y: [] } });
    });
  }
  function lineEnd(e: React.PointerEvent, el: El, end: 0 | 1) {
    e.stopPropagation();
    const start = model().elements, s = start.find((x) => x.id === el.id)!;
    const pts = s.flip ? [[s.x, s.y + s.h], [s.x + s.w, s.y]] : [[s.x, s.y], [s.x + s.w, s.y + s.h]];
    drag(e, (ev) => {
      let [x, y] = toPage(ev.clientX, ev.clientY);
      const o = pts[1 - end];
      if (ev.shiftKey) { if (Math.abs(x - o[0]) > Math.abs(y - o[1]) * 2) y = o[1]; else if (Math.abs(y - o[1]) > Math.abs(x - o[0]) * 2) x = o[0]; }
      const a = end === 0 ? [x, y] : o, b = end === 0 ? o : [x, y];
      const box = { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(b[0] - a[0]), h: Math.abs(b[1] - a[1]), flip: (b[0] - a[0]) * (b[1] - a[1]) < 0 };
      setUI({ draft: start.map((q) => (q.id === s.id ? { ...q, ...box } : q)) });
    }, (moved) => { if (moved && ui.draft) setEls(ui.draft); setUI({ draft: null }); });
  }
  function rotate(e: React.PointerEvent, el: El) {
    e.stopPropagation();
    const start = model().elements, s = start.find((x) => x.id === el.id)!;
    const cx = s.x + s.w / 2, cy = s.y + s.h / 2;
    drag(e, (ev) => {
      const [x, y] = toPage(ev.clientX, ev.clientY);
      let a = (Math.atan2(y - cy, x - cx) * 180) / Math.PI + 90;
      a = ev.shiftKey ? Math.round(a / 15) * 15 : Math.round(a);
      a = ((a % 360) + 540) % 360 - 180;
      setUI({ draft: start.map((q) => (q.id === s.id ? { ...q, rot: a } : q)) });
    }, (moved) => { if (moved && ui.draft) setEls(ui.draft); setUI({ draft: null }); });
  }
  async function placeImage(f: File) {
    try {
      const src = await shrinkPicture(f);
      const img = await svgImageFrom(src);
      const [w0, h0] = dims.current;
      const w = Math.min(3, w0 * 0.4), h = (w * img.height) / img.width;
      const el = { ...newElement("image", (w0 - w) / 2, (h0 - h) / 2, w, h, model().elements), src, name: f.name.replace(/\.[^.]+$/, "") || "Picture" };
      setEls([...model().elements, el]);
      setUI({ sel: [el.id], tool: "select" });
    } catch (er: any) { toast(er.message); }
  }

  const sel = U.sel;
  const single = sel.length === 1 ? list.find((x) => x.id === sel[0]) : undefined;
  return (
    <div id="layout">
      <div ref={wsRef} className={`ws${U.space ? " panning" : ""}${U.tool !== "select" ? " drawing" : ""}${U.active ? " mapactive" : ""}`} style={{ left: lay.left, right: lay.right }}
        onPointerDown={onBackground}
        onPointerMove={(e) => { const c = toPage(e.clientX, e.clientY); setUI({ cursor: c }); }}
        onPointerLeave={() => setUI({ cursor: null })}>
        <div className="lpage" style={{ left: U.ox, top: U.oy, width: W * px, height: H * px, background: L.bg || "#fff" }}>
          {L.showMargins && <div className="lmargin" style={{ left: L.margins[3] * px, top: L.margins[0] * px, right: L.margins[1] * px, bottom: L.margins[2] * px }} />}
          {list.map((el) => el.hidden ? null : (
            <ElView key={el.id} el={el} list={list} z={U.z} editing={U.editing === el.id} active={U.active === el.id}
              onDown={(e) => onElement(e, el)}
              onDbl={() => { if (el.locked) return; if (el.type === "text") setUI({ editing: el.id, sel: [el.id] }); else if (el.type === "map") setUI({ active: el.id, sel: [el.id] }); }} />
          ))}
        </div>
        {/* overlays in screen space */}
        <div className="lover" style={{ left: U.ox, top: U.oy }}>
          {list.filter((x) => sel.includes(x.id) && !x.hidden).map((el) => (
            <SelBox key={el.id} el={el} z={U.z} handles={!!single && !el.locked && U.editing !== el.id}
              onResize={(e, hx, hy) => resize(e, el, hx, hy)} onRotate={(e) => rotate(e, el)} onLineEnd={(e, end) => lineEnd(e, el, end)} />
          ))}
          {U.guides.x.map((g, i) => <div key={"gx" + i} className="guide v" style={{ left: g * px, top: -U.oy, height: 4000 }} />)}
          {U.guides.y.map((g, i) => <div key={"gy" + i} className="guide h" style={{ top: g * px, left: -U.ox, width: 6000 }} />)}
          {U.marquee && <div className={U.tool === "select" ? "marq" : "marq draw"} style={{ left: U.marquee.x * px, top: U.marquee.y * px, width: U.marquee.w * px, height: U.marquee.h * px }} />}
        </div>
        <Rulers W={W} H={H} />
        <div className="ltools glass" onPointerDown={(e) => e.stopPropagation()}>
          {TOOLS.map(([t, ic, label], i) => (
            <span key={t} style={{ display: "contents" }}>
              {(i === 1 || i === 6) && <span className="dv" />}
              <button className="tb" aria-pressed={U.tool === t} title={label} aria-label={label} onClick={() => { if (t === "image") fileRef.current?.click(); setUI({ tool: t, editing: null, active: null }); }}><I n={ic} size={18} /></button>
            </span>
          ))}
        </div>
        <div className="lzoom glass" onPointerDown={(e) => e.stopPropagation()}>
          <button className="tb" title="Zoom out (Ctrl −)" aria-label="Zoom out" onClick={() => zoomTo(ui.z / 1.25)}>−</button>
          <button className="pct" title="Actual size (Ctrl 1)" onClick={() => zoomTo(1)}>{Math.round(U.z * 100)}%</button>
          <button className="tb" title="Zoom in (Ctrl +)" aria-label="Zoom in" onClick={() => zoomTo(ui.z * 1.25)}>+</button>
          <span className="dv" />
          <button className="tb" aria-pressed={U.fit} title="Fit page (Ctrl 0)" aria-label="Fit page" onClick={fit}><I n="fit" size={16} /></button>
        </div>
        <div className="lstat glass">
          {L.size === "Custom" ? "Custom" : L.size} · {W.toFixed(2).replace(/\.?0+$/, "")} × {H.toFixed(2).replace(/\.?0+$/, "")} in
          {U.cursor && <> · X {U.cursor[0].toFixed(2)} Y {U.cursor[1].toFixed(2)}</>}
          {single && <> · {single.name}</>}
        </div>
        {U.active && <div className="lchip glass">Moving the map in its frame · scroll to zoom, right-drag to rotate · <button onClick={() => setUI({ active: null })}>Done</button></div>}
        {U.pages.length > 0 && (
          <div className="pager glass" onPointerDown={(e) => e.stopPropagation()}>
            <button className="tb" aria-label="Previous page" onClick={() => setUI({ page: (ui.page + ui.pages.length - 1) % ui.pages.length })}>‹</button>
            <span>Page {pageNum(U.page)} of {U.pages.length - (hasCover() ? 1 : 0)}{hasCover() ? " (and page 0)" : ""} · {U.pages[U.page]?.value}</span>
            <button className="tb" aria-label="Next page" onClick={() => setUI({ page: (ui.page + 1) % ui.pages.length })}>›</button>
          </div>
        )}
      </div>
      <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) placeImage(f); else setUI({ tool: "select" }); }} />
    </div>
  );
}
const TOOLS: [Tool, string, string][] = [
  ["select", "cursor", "Select and move (V)"], ["text", "text", "Text (T)"], ["rect", "rect", "Rectangle (R)"], ["ellipse", "ellipse", "Ellipse (O)"], ["line", "line", "Line (L)"], ["image", "image", "Picture"],
  ["map", "mapf", "Map frame (F)"], ["legend", "legend", "Legend"], ["north", "north", "North arrow"], ["scalebar", "scalebar", "Scale bar"],
];
let clip: El[] = [];
function duplicate(els = model().elements.filter((x) => ui.sel.includes(x.id))) {
  const remap = new Map<string, string>();
  for (const x of els) if (x.group && !remap.has(x.group)) remap.set(x.group, nid());
  const copies = els.map((x) => ({ ...x, id: nid(), name: x.name + " copy", x: x.x + 0.15, y: x.y + 0.15, locked: false, group: x.group ? remap.get(x.group) : undefined }));
  const groups = liveGroups();
  const added = [...remap].map(([old, id]) => ({ id, name: (groups.find((g) => g.id === old)?.name || "Group") + " copy" }));
  commit({ elements: [...model().elements, ...copies], ...(added.length ? { groups: [...groups, ...added] } : {}) });
  setUI({ sel: copies.map((c) => c.id) });
}
function paste() { duplicate(clip); clip = clip.map((x) => ({ ...x, x: x.x + 0.15, y: x.y + 0.15 })); }
function arrange(how: "front" | "forward" | "backward" | "back") {
  let a = [...model().elements];
  const ids = ui.sel;
  if (how === "front") a = [...a.filter((x) => !ids.includes(x.id)), ...a.filter((x) => ids.includes(x.id))];
  else if (how === "back") a = [...a.filter((x) => ids.includes(x.id)), ...a.filter((x) => !ids.includes(x.id))];
  else if (how === "forward") { for (let i = a.length - 2; i >= 0; i--) if (ids.includes(a[i].id) && !ids.includes(a[i + 1].id)) [a[i], a[i + 1]] = [a[i + 1], a[i]]; }
  else for (let i = 1; i < a.length; i++) if (ids.includes(a[i].id) && !ids.includes(a[i - 1].id)) [a[i], a[i - 1]] = [a[i - 1], a[i]];
  setEls(a);
}
function align(how: "l" | "c" | "r" | "t" | "m" | "b", toPage: boolean) {
  const all = model().elements, sel = all.filter((x) => ui.sel.includes(x.id) && !x.locked);
  if (!sel.length) return;
  const [W, H] = pageSize(model());
  const b = toPage || sel.length === 1 ? { x: 0, y: 0, w: W, h: H } : (() => { const x = Math.min(...sel.map((s) => s.x)), y = Math.min(...sel.map((s) => s.y)); return { x, y, w: Math.max(...sel.map((s) => s.x + s.w)) - x, h: Math.max(...sel.map((s) => s.y + s.h)) - y }; })();
  setEls(all.map((e) => {
    if (!sel.includes(e)) return e;
    if (how === "l") return { ...e, x: b.x }; if (how === "c") return { ...e, x: b.x + (b.w - e.w) / 2 }; if (how === "r") return { ...e, x: b.x + b.w - e.w };
    if (how === "t") return { ...e, y: b.y }; if (how === "m") return { ...e, y: b.y + (b.h - e.h) / 2 }; return { ...e, y: b.y + b.h - e.h };
  }));
}
function distribute(axis: "x" | "y") {
  const all = model().elements, sel = all.filter((x) => ui.sel.includes(x.id) && !x.locked).sort((a, b) => a[axis] - b[axis]);
  if (sel.length < 3) return;
  const size = axis === "x" ? "w" : "h";
  const first = sel[0], last = sel[sel.length - 1];
  const gap = (last[axis] + last[size] - first[axis] - sel.reduce((s, e) => s + e[size], 0)) / (sel.length - 1);
  let pos = first[axis];
  const out = new Map<string, number>();
  for (const e of sel) { out.set(e.id, pos); pos += e[size] + gap; }
  setEls(all.map((e) => (out.has(e.id) ? { ...e, [axis]: out.get(e.id)! } : e)));
}

function ElView({ el, list, z, editing, active, onDown, onDbl }: { el: El; list: El[]; z: number; editing: boolean; active: boolean; onDown: (e: React.PointerEvent) => void; onDbl: () => void }) {
  useUI(); // series page and map views feed tokens, north arrows and scale bars
  const px = PPI * z, pad = (padOf(el) / PT) * px;
  const svg = elSVG(el, list, px, editing);
  const lineHit = el.type === "line" ? { padding: 4, margin: -4 } : null;
  return (
    <div className={`lel t-${el.type}${el.locked ? " locked" : ""}`} data-id={el.id}
      style={{ left: el.x * px, top: el.y * px, width: el.w * px, height: el.h * px, transform: el.rot ? `rotate(${el.rot}deg)` : undefined, opacity: el.opacity ?? 1, ...(lineHit && { boxSizing: "content-box", left: el.x * px - 4, top: el.y * px - 4 }) }}
      onPointerDown={onDown} onDoubleClick={onDbl}>
      {el.type === "map" && <MapFrame el={el} active={active} />}
      <div className="lsvg" style={{ left: -pad + (lineHit ? 4 : 0), top: -pad + (lineHit ? 4 : 0) }} dangerouslySetInnerHTML={{ __html: svg }} />
      {editing && <TextEdit el={el} z={z} />}
    </div>
  );
}

function TextEdit({ el, z }: { el: El; z: number }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { const t = ref.current!; t.focus(); t.select(); }, []);
  const k = (PPI / PT) * z;
  return (
    <textarea ref={ref} className="ltext" value={el.text || ""} spellCheck
      style={{ fontFamily: stack(el.font), fontSize: (el.size || 12) * k, fontWeight: el.weight || 400, fontStyle: el.italic ? "italic" : "normal", color: el.color || "#1d1d1f", textAlign: el.align || "left", lineHeight: el.lineH || 1.2, padding: 2 * k }}
      onPointerDown={(e) => e.stopPropagation()}
      onChange={(e) => updEl(el.id, { text: e.target.value }, "text" + el.id)}
      onKeyDown={(e) => { if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) { e.preventDefault(); e.stopPropagation(); setUI({ editing: null }); } }}
      onBlur={() => setUI({ editing: null })} />
  );
}

function SelBox({ el, z, handles, onResize, onRotate, onLineEnd }: { el: El; z: number; handles: boolean; onResize: (e: React.PointerEvent, hx: number, hy: number) => void; onRotate: (e: React.PointerEvent) => void; onLineEnd: (e: React.PointerEvent, end: 0 | 1) => void }) {
  const px = PPI * z;
  if (el.type === "line") {
    const [a, b] = el.flip ? [[0, el.h], [el.w, 0]] : [[0, 0], [el.w, el.h]];
    return (
      <div className="lselbox line" style={{ left: el.x * px, top: el.y * px, width: el.w * px, height: el.h * px }}>
        {handles && <>
          <i className="hd" style={{ left: a[0] * px, top: a[1] * px, cursor: "crosshair" }} onPointerDown={(e) => onLineEnd(e, 0)} />
          <i className="hd" style={{ left: b[0] * px, top: b[1] * px, cursor: "crosshair" }} onPointerDown={(e) => onLineEnd(e, 1)} />
        </>}
      </div>
    );
  }
  const H: [number, number, string][] = [[-1, -1, "nwse"], [0, -1, "ns"], [1, -1, "nesw"], [1, 0, "ew"], [1, 1, "nwse"], [0, 1, "ns"], [-1, 1, "nesw"], [-1, 0, "ew"]];
  return (
    <div className={`lselbox${el.locked ? " locked" : ""}`} style={{ left: el.x * px, top: el.y * px, width: el.w * px, height: el.h * px, transform: el.rot ? `rotate(${el.rot}deg)` : undefined }}>
      {handles && <>
        {H.map(([hx, hy, c]) => <i key={`${hx}${hy}`} className="hd" style={{ left: `${(hx + 1) * 50}%`, top: `${(hy + 1) * 50}%`, cursor: `${c}-resize` }} onPointerDown={(e) => onResize(e, hx, hy)} />)}
        <b className="rh" title="Rotate (Shift snaps to 15°)" onPointerDown={onRotate} />
      </>}
    </div>
  );
}

function Rulers({ W, H }: { W: number; H: number }) {
  const U = useUI();
  const px = PPI * U.z;
  const step = px > 150 ? 0.125 : px > 70 ? 0.25 : px > 30 ? 0.5 : px > 14 ? 1 : 2;
  const major = px > 30 ? 1 : px > 14 ? 2 : 5;
  const ticks = (len: number, o: number, max: number) => {
    const out: { p: number; v: number; maj: boolean }[] = [];
    const a = Math.floor(-o / px / step) * step, b = (len - o) / px;
    for (let v = a; v <= b; v += step) { const maj = Math.abs(v / major - Math.round(v / major)) < 1e-6; if (v >= -0.001 && v <= max + 0.001 || maj) out.push({ p: o + v * px, v, maj }); }
    return out;
  };
  const r = 4000;
  const sel = (U.draft ?? model().elements).filter((e) => U.sel.includes(e.id));
  const sx = sel.length ? [Math.min(...sel.map((e) => e.x)), Math.max(...sel.map((e) => e.x + e.w))] : null;
  const sy = sel.length ? [Math.min(...sel.map((e) => e.y)), Math.max(...sel.map((e) => e.y + e.h))] : null;
  return (
    <>
      <svg className="ruler h" width={r} height={20} onPointerDown={(e) => e.stopPropagation()}>
        <rect x={U.ox} width={W * px} height={20} className="rpage" />
        {sx && <rect x={U.ox + sx[0] * px} width={(sx[1] - sx[0]) * px} height={20} className="rsel" />}
        {ticks(r, U.ox, W).map((t, i) => <g key={i}><line x1={t.p} x2={t.p} y1={t.maj ? 6 : Math.abs(t.v * 2 - Math.round(t.v * 2)) < 1e-6 ? 12 : 15} y2={20} />{t.maj && <text x={t.p + 3} y={12}>{Math.round(t.v)}</text>}</g>)}
        {U.cursor && <line className="rcur" x1={U.ox + U.cursor[0] * px} x2={U.ox + U.cursor[0] * px} y1={0} y2={20} />}
      </svg>
      <svg className="ruler v" width={20} height={r} onPointerDown={(e) => e.stopPropagation()}>
        <rect y={U.oy} height={H * px} width={20} className="rpage" />
        {sy && <rect y={U.oy + sy[0] * px} height={(sy[1] - sy[0]) * px} width={20} className="rsel" />}
        {ticks(r, U.oy, H).map((t, i) => <g key={i}><line y1={t.p} y2={t.p} x1={t.maj ? 6 : Math.abs(t.v * 2 - Math.round(t.v * 2)) < 1e-6 ? 12 : 15} x2={20} />{t.maj && <text x={12} y={t.p + 3} transform={`rotate(-90 12 ${t.p + 3})`}>{Math.round(t.v)}</text>}</g>)}
        {U.cursor && <line className="rcur" y1={U.oy + U.cursor[1] * px} y2={U.oy + U.cursor[1] * px} x1={0} x2={20} />}
      </svg>
      <div className="rcorner" />
    </>
  );
}

function shrinkPicture(f: File, max = 1800): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onerror = () => rej(new Error("Could not read that picture"));
    r.onload = () => {
      const src = String(r.result);
      if (/svg/.test(f.type)) { res(src); return; }
      const img = new Image();
      img.onload = () => {
        const k = Math.min(1, max / Math.max(img.width, img.height));
        if (k === 1 && f.size < 1.5e6) { res(src); return; }
        const c = document.createElement("canvas");
        c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
        res(c.toDataURL(/png|gif|webp/.test(f.type) ? "image/png" : "image/jpeg", 0.9));
      };
      img.onerror = () => rej(new Error("That file is not a picture GIS Pro can read"));
      img.src = src;
    };
    r.readAsDataURL(f);
  });
}
const svgImageFrom = (src: string) => new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("That file is not a picture GIS Pro can read")); i.src = src; });

// ------------------------------------------------------ elements list
export function ElementsList() {
  const L = useLayout();
  const U = useUI();
  const [drag, setDrag] = useState<string | null>(null); // an element id, or "g:" and a group id
  const [over, setOver] = useState<string | null>(null);
  const [rename, setRename] = useState<string | null>(null);
  const [shut, setShut] = useState<Set<string>>(new Set());
  const all = U.draft ?? L.elements;
  const list = [...all].reverse(); // top of the list draws on top
  const groups = new Map((L.groups || []).map((g) => [g.id, g]));
  type R = { kind: "el"; el: El; g?: ElGroup } | { kind: "group"; g: ElGroup; members: El[] };
  const rows: R[] = [];
  const seen = new Set<string>();
  for (const el of list) {
    const g = el.group ? groups.get(el.group) : undefined;
    if (g && !seen.has(g.id)) { seen.add(g.id); rows.push({ kind: "group", g, members: list.filter((x) => x.group === g.id) }); }
    if (!g || !shut.has(g.id)) rows.push({ kind: "el", el, g });
  }
  // drop the dragged element or group above a row; onto a member joins that group, onto anything else leaves it
  const drop = (target: R) => {
    if (!drag) return;
    const isG = drag.startsWith("g:");
    const moving = isG ? list.filter((e) => e.group === drag.slice(2)).map((e) => e.id) : [drag];
    const tid = target.kind === "el" ? target.el.id : target.members[0]?.id;
    if (!tid || moving.includes(tid)) return;
    const joinG = isG ? undefined : target.kind === "el" ? target.g?.id : undefined;
    const byId = new Map(L.elements.map((e) => [e.id, e]));
    const top = list.map((e) => e.id).filter((i) => !moving.includes(i));
    // a group moves to above the whole group it lands in
    const anchor = isG && target.kind === "el" && target.g ? list.find((e) => e.group === target.g!.id)!.id : tid;
    top.splice(top.indexOf(anchor), 0, ...moving);
    setEls(top.reverse().map((id) => { const e = byId.get(id)!; return !isG && id === drag ? { ...e, group: joinG } : e; }));
  };
  const toggleAll = (members: El[], k: "hidden" | "locked") => { const v = !members.every((m) => m[k]); const ids = members.map((m) => m.id); setEls(L.elements.map((e) => (ids.includes(e.id) ? { ...e, [k]: v } : e))); };
  if (!L.elements.length) return <p className="note" style={{ padding: "0 8px" }}>No elements yet. Use the tools above the page to add a map frame, text, legend and more.</p>;
  const dnd = (key: string, target: R) => ({
    draggable: rename !== key,
    onDragStart: () => setDrag(key), onDragEnd: () => { setDrag(null); setOver(null); },
    onDragOver: (e: React.DragEvent) => { e.preventDefault(); setOver(key); }, onDragLeave: () => setOver(null), onDrop: () => { drop(target); setOver(null); },
  });
  return (
    <div className="ellist">
      {rows.map((r) => {
        if (r.kind === "group") {
          const g = r.g, key = "g:" + g.id, ids = r.members.map((m) => m.id);
          const hidden = r.members.every((m) => m.hidden), locked = r.members.every((m) => m.locked);
          const open = !shut.has(g.id);
          return (
            <div key={key} className={`row elrow elgroup${over === key ? " drop" : ""}`} aria-current={ids.every((i) => U.sel.includes(i))} {...dnd(key, r)}
              onClick={(e) => { setUI({ sel: e.shiftKey ? [...new Set([...ui.sel, ...ids])] : ids }); set({ right: "layout" }); }}
              onDoubleClick={() => setRename(key)}>
              <button className="caret" aria-expanded={open} aria-label={open ? `Collapse ${g.name}` : `Expand ${g.name}`} onClick={(e) => { e.stopPropagation(); setShut((s) => { const n = new Set(s); if (n.has(g.id)) n.delete(g.id); else n.add(g.id); return n; }); }}><I n="chev" size={12} /></button>
              <I n="folder" size={16} />
              {rename === key
                ? <input autoFocus defaultValue={g.name} onClick={(e) => e.stopPropagation()} onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== g.name) renameElGroup(g.id, v); setRename(null); }} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setRename(null); }} />
                : <span style={{ opacity: hidden ? 0.5 : 1 }}><b>{g.name}</b><small>Group · {r.members.length} elements</small></span>}
              <button className="x" title={locked ? "Unlock the group" : "Lock the group"} aria-label={locked ? `Unlock ${g.name}` : `Lock ${g.name}`} aria-pressed={locked} onClick={(e) => { e.stopPropagation(); toggleAll(r.members, "locked"); }}><I n={locked ? "lock" : "unlock"} size={14} /></button>
              <button className="x" title={hidden ? "Show the group" : "Hide the group"} aria-label={hidden ? `Show ${g.name}` : `Hide ${g.name}`} onClick={(e) => { e.stopPropagation(); toggleAll(r.members, "hidden"); }}><I n={hidden ? "eyeoff" : "eye"} size={14} /></button>
            </div>
          );
        }
        const el = r.el;
        return (
          <div key={el.id} className={`row elrow${r.g ? " inelg" : ""}${over === el.id ? " drop" : ""}`} aria-current={U.sel.includes(el.id)} {...dnd(el.id, r)}
            onClick={(e) => { setUI({ sel: e.shiftKey ? (ui.sel.includes(el.id) ? ui.sel.filter((x) => x !== el.id) : [...ui.sel, el.id]) : [el.id] }); set({ right: "layout" }); }}
            onDoubleClick={() => setRename(el.id)}>
            <I n={TYPE_ICON[el.type]} size={16} />
            {rename === el.id
              ? <input autoFocus defaultValue={el.name} onClick={(e) => e.stopPropagation()} onBlur={(e) => { updEl(el.id, { name: e.target.value || el.name }); setRename(null); }} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setRename(null); }} />
              : <span style={{ opacity: el.hidden ? 0.5 : 1 }}><b>{el.name}</b><small>{TYPE_NAME[el.type]}{el.type === "text" && el.text ? ` · ${el.text.split("\n")[0]}` : ""}</small></span>}
            <button className="x" title={el.locked ? "Unlock" : "Lock"} aria-label={el.locked ? `Unlock ${el.name}` : `Lock ${el.name}`} aria-pressed={!!el.locked} onClick={(e) => { e.stopPropagation(); updEl(el.id, { locked: !el.locked }); }}><I n={el.locked ? "lock" : "unlock"} size={14} /></button>
            <button className="x" title={el.hidden ? "Show" : "Hide"} aria-label={el.hidden ? `Show ${el.name}` : `Hide ${el.name}`} onClick={(e) => { e.stopPropagation(); updEl(el.id, { hidden: !el.hidden }); }}><I n={el.hidden ? "eyeoff" : "eye"} size={14} /></button>
          </div>
        );
      })}
      {U.sel.length > 1 && !(() => { const s = all.filter((e) => U.sel.includes(e.id)); return s[0]?.group && s.every((e) => e.group === s[0].group); })() &&
        <div className="acts" style={{ padding: "4px 8px 0", justifyContent: "flex-start" }}><button className="btn sm pri" onClick={groupSelection}><I n="folder" size={13} /> Group {U.sel.length} elements</button></div>}
      <p className="note" style={{ padding: "4px 8px" }}>Top of the list draws on top. Drag to reorder, or onto a grouped element to add to its group. Shift-click several, then Group (Ctrl+G). Double-click to rename.</p>
    </div>
  );
}

// ------------------------------------------------------------ format pane
function Num({ label, value, onChange, step = 0.05, min, max, unit, digits = 2 }: { label: string; value: number | undefined; onChange: (v: number) => void; step?: number; min?: number; max?: number; unit?: string; digits?: number }) {
  const [txt, setTxt] = useState("");
  const [focus, setFocus] = useState(false);
  const shown = focus ? txt : value === undefined || !isFinite(value) ? "" : String(+value.toFixed(digits));
  return (
    <label className="fl nf">{label}
      <span className="nfw">
        <input type="number" step={step} min={min} max={max} value={shown}
          onFocus={() => { setFocus(true); setTxt(value === undefined ? "" : String(+value.toFixed(digits))); }} onBlur={() => setFocus(false)}
          onChange={(e) => { setTxt(e.target.value); const v = parseFloat(e.target.value); if (isFinite(v)) onChange(min !== undefined ? Math.max(min, max !== undefined ? Math.min(max, v) : v) : v); }} />
        {unit && <i>{unit}</i>}
      </span>
    </label>
  );
}
function Color({ label, value, onChange, none }: { label: string; value?: string; onChange: (v: string) => void; none?: boolean }) {
  return (
    <label className="fl">{label}
      <span className="colw">
        <input type="color" value={value || "#ffffff"} disabled={none && !value} onChange={(e) => onChange(e.target.value)} />
        {none && <button type="button" className="chip" aria-pressed={!value} onClick={() => onChange(value ? "" : "#1d1d1f")}>{value ? "None" : "Add"}</button>}
      </span>
    </label>
  );
}
function Seg<T extends string>({ value, options, onChange }: { value: T; options: [T, string, string?][]; onChange: (v: T) => void }) {
  return <div className="seg3">{options.map(([v, l, ic]) => <button key={v} type="button" aria-pressed={value === v} title={l} onClick={() => onChange(v)}>{ic ? <I n={ic} size={14} /> : l}</button>)}</div>;
}

export function LayoutPane() {
  const L = useLayout();
  const U = useUI();
  const list = U.draft ?? L.elements;
  const sel = list.filter((e) => U.sel.includes(e.id));
  const setup = useStore((st) => st.layoutSettings);
  if (setup) return <PageSetup />;
  if (sel.length === 1) return <ElementPane el={sel[0]} list={list} />;
  if (sel.length > 1) return <MultiPane n={sel.length} />;
  return <PagePane />;
}

function MultiPane({ n }: { n: number }) {
  const L = useLayout();
  const sel = L.elements.filter((e) => ui.sel.includes(e.id));
  const gids = [...new Set(sel.map((e) => e.group).filter(Boolean))] as string[];
  const whole = gids.length === 1 && sel.every((e) => e.group === gids[0]) && L.elements.filter((e) => e.group === gids[0]).length === sel.length;
  const g = whole ? (L.groups || []).find((x) => x.id === gids[0]) : undefined;
  return (
    <>
      <div className="card"><h3>{g ? g.name : `${n} elements selected`}</h3>
        {g && <label className="fl">Group name<input defaultValue={g.name} key={g.id} onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== g.name) renameElGroup(g.id, v); }} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} /></label>}
        <div className="acts" style={{ justifyContent: "flex-start", marginTop: 0 }}>
          {!whole && <button className="btn sm pri" title="Group (Ctrl+G)" onClick={groupSelection}><I n="folder" size={13} /> Group</button>}
          {gids.length > 0 && <button className="btn sm" title="Ungroup (Ctrl+Shift+G)" onClick={ungroupSelection}>Ungroup</button>}
        </div>
        {g && <p className="note" style={{ margin: "0 0 8px" }}>{n} elements. They move, align and arrange together. Ctrl-click one on the page to change it on its own.</p>}
        <div className="grp" style={{ padding: "0 0 4px" }}>Align to each other</div>
        <AlignRow toPage={false} />
        <div className="grp" style={{ padding: "8px 0 4px" }}>Align to page</div>
        <AlignRow toPage />
        <div className="acts" style={{ justifyContent: "flex-start" }}>
          <button className="btn sm" disabled={n < 3} onClick={() => distribute("x")}>Distribute across</button>
          <button className="btn sm" disabled={n < 3} onClick={() => distribute("y")}>Distribute down</button>
        </div>
      </div>
      <ArrangeCard />
    </>
  );
}
function AlignRow({ toPage }: { toPage: boolean }) {
  const A: ["l" | "c" | "r" | "t" | "m" | "b", string][] = [["l", "Left"], ["c", "Center"], ["r", "Right"], ["t", "Top"], ["m", "Middle"], ["b", "Bottom"]];
  return <div className="seg3">{A.map(([k, l]) => <button key={k} type="button" title={`Align ${l.toLowerCase()}${toPage ? " to the page" : ""}`} onClick={() => align(k, toPage)}><AlignIcon k={k} /></button>)}</div>;
}
function AlignIcon({ k }: { k: string }) {
  const v = k === "l" || k === "c" || k === "r";
  const pos = k === "l" || k === "t" ? 3 : k === "c" || k === "m" ? 8 : 13;
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
      {v ? <><rect x={pos - 0.5} y="1" width="1" height="14" /><rect x={k === "l" ? 4 : k === "r" ? 5 : 4} y="3.5" width="7" height="3" rx=".8" opacity=".7" /><rect x={k === "l" ? 4 : k === "r" ? 8 : 5.5} y="9.5" width={k === "c" ? 5 : 4} height="3" rx=".8" opacity=".7" /></>
        : <><rect y={pos - 0.5} x="1" height="1" width="14" /><rect y={k === "t" ? 4 : k === "b" ? 5 : 4} x="3.5" height="7" width="3" rx=".8" opacity=".7" /><rect y={k === "t" ? 4 : k === "b" ? 8 : 5.5} x="9.5" height={k === "m" ? 5 : 4} width="3" rx=".8" opacity=".7" /></>}
    </svg>
  );
}
function ArrangeCard() {
  const n = ui.sel.length;
  return (
    <div className="card"><h3>Arrange</h3>
      <div className="seg3">
        <button type="button" title="Bring to front (Ctrl Shift ])" onClick={() => arrange("front")}><I n="front" size={14} /> Front</button>
        <button type="button" title="Bring forward (Ctrl ])" onClick={() => arrange("forward")}>Forward</button>
        <button type="button" title="Send backward (Ctrl [)" onClick={() => arrange("backward")}>Backward</button>
        <button type="button" title="Send to back (Ctrl Shift [)" onClick={() => arrange("back")}><I n="back" size={14} /> Back</button>
      </div>
      <div className="acts" style={{ justifyContent: "flex-start" }}>
        <button className="btn sm" onClick={() => duplicate()}><I n="copy" size={13} /> Duplicate</button>
        <button className="btn sm" onClick={() => { setEls(model().elements.filter((x) => !ui.sel.includes(x.id))); setUI({ sel: [] }); }}><I n="trash" size={13} /> Delete{n > 1 ? ` ${n}` : ""}</button>
      </div>
    </div>
  );
}

const U_pagesNote = () => (ui.pages.length
  ? "Use it on an inset or locator map: as you move through the pages, the current sheet is outlined in this color. Turn it on for the main map frame too, to show every sheet on page 0."
  : "Turn on a map series (the gear in the Layout pane) to use this. An inset or locator map then outlines the current sheet as you move through the pages.");

function ElementPane({ el, list }: { el: El; list: El[] }) {
  const p = useStore((s) => s.project);
  const up = (patch: Partial<El>, key = "") => updEl(el.id, patch, key ? key + el.id : "");
  const maps = list.filter((e) => e.type === "map");
  const isText = el.type === "text" || el.type === "legend" || el.type === "scalebar";
  const v = el.view;
  const den = v ? scaleDen(v) : 0;
  return (
    <>
      <div className="card">
        <h3 style={{ display: "flex", alignItems: "center", gap: 6 }}><I n={TYPE_ICON[el.type]} size={15} />{TYPE_NAME[el.type]}</h3>
        <label className="fl" style={{ marginTop: 0 }}>Name<input value={el.name} onChange={(e) => up({ name: e.target.value }, "name")} /></label>
        <div className="g4">
          <Num label="X" unit="in" value={el.x} onChange={(x) => up({ x }, "x")} />
          <Num label="Y" unit="in" value={el.y} onChange={(y) => up({ y }, "y")} />
          <Num label="Width" unit="in" min={0} value={el.w} onChange={(w) => up(el.type === "north" || el.type === "image" ? { w, h: el.w ? (el.h * w) / el.w : el.h } : { w }, "w")} />
          <Num label="Height" unit="in" min={0} value={el.h} onChange={(h) => up({ h }, "h")} />
        </div>
        <div className="g2">
          {el.type !== "line" ? <Num label="Rotation" unit="°" step={1} digits={0} value={el.rot || 0} onChange={(rot) => up({ rot }, "rot")} /> : <span />}
          <Num label="Opacity" unit="%" step={5} min={0} max={100} digits={0} value={Math.round((el.opacity ?? 1) * 100)} onChange={(o) => up({ opacity: o / 100 }, "op")} />
        </div>
        <div className="acts" style={{ justifyContent: "flex-start", marginTop: 4 }}>
          <button className="btn sm" aria-pressed={!!el.locked} onClick={() => up({ locked: !el.locked })}><I n={el.locked ? "lock" : "unlock"} size={13} /> {el.locked ? "Locked" : "Lock"}</button>
          <button className="btn sm" onClick={() => up({ hidden: !el.hidden })}><I n={el.hidden ? "eyeoff" : "eye"} size={13} /> {el.hidden ? "Hidden" : "Hide"}</button>
        </div>
      </div>

      {el.type === "text" && (
        <div className="card"><h3>Text</h3>
          <textarea className="ltxt" rows={3} value={el.text || ""} onChange={(e) => up({ text: e.target.value }, "text")} />
          <label className="fl">Insert dynamic text<select value="" onChange={(e) => { const t = e.target.value; if (t) up({ text: (el.text || "") + t }); }}>
            <option value="">Choose…</option>
            {TOKENS.map(([t, d]) => <option key={t} value={t}>{d} · {t}</option>)}
          </select></label>
          <p className="note" style={{ marginTop: 4 }}>Dynamic text changes with the map and the page: the scale and rotation follow the map frame, and the page fields follow the map series. {"{attr:FIELD}"} shows a field of the page's index feature, such as {"{attr:adj_n}"} for the sheet to the north.</p>
        </div>
      )}
      {isText && <FontCard el={el} up={up} />}
      {el.type === "text" && (
        <div className="card"><h3>Paragraph</h3>
          <div className="g2">
            <div className="fl">Align<Seg value={el.align || "left"} options={[["left", "Left"], ["center", "Center"], ["right", "Right"]]} onChange={(align) => up({ align })} /></div>
            <div className="fl">Vertical<Seg value={el.valign || "top"} options={[["top", "Top"], ["middle", "Mid"], ["bottom", "Bot"]]} onChange={(valign) => up({ valign })} /></div>
          </div>
          <Num label="Line spacing" step={0.05} min={0.8} max={3} value={el.lineH || 1.2} onChange={(lineH) => up({ lineH }, "lh")} />
        </div>
      )}

      {el.type === "map" && v && (
        <div className="card"><h3>Map frame</h3>
          <div className="g2">
            <label className="fl nf">Scale<span className="nfw"><i style={{ marginRight: 2 }}>1:</i><ScaleInput den={den} onChange={(d) => up({ view: { ...v, zoom: zoomForScale(v.center[1], d) } }, "scale")} /></span></label>
            <Num label="Map rotation" unit="°" step={1} digits={0} value={v.bearing} onChange={(b) => up({ view: { ...v, bearing: b } }, "bear")} />
          </div>
          <label className="fl">Basemap<select value={el.basemap || ""} onChange={(e) => up({ basemap: e.target.value || undefined })}>
            <option value="">Same as the map ({BASEMAPS[p?.basemap || "light"]?.name || p?.basemap})</option>
            {Object.entries(BASEMAPS).map(([k, b]) => <option key={k} value={k}>{b.name}</option>)}
          </select></label>
          <label className="chk"><input type="checkbox" checked={!!el.grid} onChange={(e) => up({ grid: e.target.checked })} />Grid lines</label>
          <div className="acts" style={{ justifyContent: "flex-start", flexWrap: "wrap" }}>
            <button className="btn sm" onClick={() => setUI({ active: el.id })}>Move the map</button>
            <button className="btn sm" onClick={() => up({ view: mainView(el.w, el.h) })}>Match the main map</button>
            <button className="btn sm" onClick={async () => {
              const b: number[][] = [];
              await Promise.all((p?.layers || []).filter((l) => isShown(l, p) && l.kind !== "tiles").map(async (l) => { try { const x = await call<number[] | null>("layer.extent", { id: l.id }); if (x) b.push(x); } catch { /* no extent */ } }));
              if (!b.length) return;
              const nv = viewOfBounds(el, [Math.min(...b.map((x) => x[0])), Math.min(...b.map((x) => x[1])), Math.max(...b.map((x) => x[2])), Math.max(...b.map((x) => x[3]))]);
              if (nv) up({ view: nv });
            }}>Zoom to all layers</button>
          </div>
          <p className="note">Double-click the frame to pan and zoom the map inside it. Press Esc when done.</p>
        </div>
      )}
      {el.type === "map" && (
        <div className="card"><h3>Layers in this frame</h3>
          {(p?.layers || []).filter((l) => isShown(l, p)).map((l) => (
            <label key={l.id} className="chk"><input type="checkbox" checked={!(el.hideLayers || []).includes(l.id)} onChange={(e) => up({ hideLayers: e.target.checked ? (el.hideLayers || []).filter((x) => x !== l.id) : [...(el.hideLayers || []), l.id] })} />{l.name}</label>
          ))}
          <p className="note">Leave layers out of this frame only, for example to keep an inset map simple. Layers with a visible range (Symbology › Visibility) turn on and off with this frame's scale.</p>
        </div>
      )}
      {el.type === "map" && (
        <div className="card"><h3>Map series sheets</h3>
          <label className="chk" style={{ marginTop: 0 }}><input type="checkbox" checked={!!el.idx} onChange={(e) => up({ idx: e.target.checked ? { color: "#ff3b30", others: true, labels: true, fill: true } : undefined })} />Show the sheets, the current one highlighted</label>
          {el.idx && (
            <>
              <div className="g2">
                <Color label="Current sheet" value={el.idx.color || "#ff3b30"} onChange={(color) => up({ idx: { ...el.idx, color } }, "idxc")} />
                <span />
              </div>
              <label className="chk"><input type="checkbox" checked={el.idx.others !== false} onChange={(e) => up({ idx: { ...el.idx, others: e.target.checked } })} />Outline the other sheets</label>
              <label className="chk"><input type="checkbox" checked={!!el.idx.labels} onChange={(e) => up({ idx: { ...el.idx, labels: e.target.checked } })} />Label the sheets</label>
              <label className="chk"><input type="checkbox" checked={el.idx.fill !== false} onChange={(e) => up({ idx: { ...el.idx, fill: e.target.checked } })} />Tint the current sheet</label>
            </>
          )}
          <p className="note">{U_pagesNote()}</p>
        </div>
      )}
      {el.type === "legend" && (
        <div className="card"><h3>Legend</h3>
          <label className="fl" style={{ marginTop: 0 }}>Title<input value={el.text || ""} placeholder="No title" onChange={(e) => up({ text: e.target.value }, "lt")} /></label>
          <div className="grp" style={{ padding: "4px 0" }}>Layers</div>
          {(p?.layers || []).filter((l) => isShown(l, p) && !(l.kind === "vector" && !l.geometry)).map((l) => (
            <label key={l.id} className="chk"><input type="checkbox" checked={!(el.exclude || []).includes(l.id)} onChange={(e) => up({ exclude: e.target.checked ? (el.exclude || []).filter((x) => x !== l.id) : [...(el.exclude || []), l.id] })} />{l.name}</label>
          ))}
          <div className="acts" style={{ justifyContent: "flex-start" }}><button className="btn sm" onClick={() => up({ h: legendHeight(el) })}>Fit height to items</button></div>
        </div>
      )}
      {el.type === "scalebar" && (
        <div className="card"><h3>Scale bar</h3>
          <div className="sbstyles" role="group" aria-label="Scale bar style">
            {SB_STYLES.map(([k, t]) => (
              <button key={k} title={t} aria-label={t} aria-pressed={(el.style || "alternating") === k} onClick={() => up({ style: k })}>
                <svg width="64" height="18" viewBox="0 0 64 18" dangerouslySetInnerHTML={{ __html: sbPreview(k) }} />
              </button>
            ))}
          </div>
          <div className="g2">
            <label className="fl">Units<select value={el.units || "feet"} onChange={(e) => up({ units: e.target.value })}>{Object.entries(SB_UNITS).map(([k, u]) => <option key={k} value={k}>{u.full}</option>)}</select></label>
            <label className="fl">Unit label<select value={el.unitLabel || "abbrev"} onChange={(e) => up({ unitLabel: e.target.value as any })}><option value="abbrev">Short ({(SB_UNITS[el.units || "feet"] || SB_UNITS.feet).short})</option><option value="full">Full name</option><option value="none">None</option></select></label>
            <Num label="Divisions" step={1} min={1} max={12} digits={0} value={el.divisions || 4} onChange={(divisions) => up({ divisions }, "div")} />
            <label className="fl">Subdivide the first<select value={el.subdiv || 0} onChange={(e) => up({ subdiv: +e.target.value })}><option value={0}>No</option>{[2, 4, 5].map((n) => <option key={n} value={n}>Into {n}</option>)}</select></label>
            <label className="fl">Numbers<select value={el.labels || "all"} onChange={(e) => up({ labels: e.target.value as any })}><option value="all">At every division</option><option value="ends">At the ends</option><option value="none">None</option></select></label>
            <label className="fl">Number position<select value={el.labelPos || "below"} onChange={(e) => up({ labelPos: e.target.value as any })}><option value="below">Below the bar</option><option value="above">Above the bar</option></select></label>
            <label className="fl">Unit position<select value={el.unitPos || "after"} onChange={(e) => up({ unitPos: e.target.value as any })}><option value="after">After the last number</option><option value="below">Centered below</option></select></label>
            <Num label="Bar height" unit="pt" step={0.5} min={0.5} max={30} value={el.barH ?? Math.max(3, (el.size || 8) * 0.55)} onChange={(barH) => up({ barH }, "bh")} />
            <Color label="Bar color" value={el.color || "#1d1d1f"} onChange={(color) => up({ color }, "col")} />
            <Color label="Alternate color" value={el.fill2 || "#ffffff"} onChange={(fill2) => up({ fill2 }, "f2")} />
          </div>
          <label className="chk"><input type="checkbox" checked={!!el.fixedLen} onChange={(e) => up({ fixedLen: e.target.checked ? Math.round(scaleLenNow(el, list)) || 1000 : undefined })} />Fixed length</label>
          {!!el.fixedLen && <Num label={`Length (${(SB_UNITS[el.units || "feet"] || SB_UNITS.feet).short})`} step={10} min={0} value={el.fixedLen} onChange={(fixedLen) => up({ fixedLen }, "fl")} />}
          <p className="note">{el.fixedLen ? "The bar keeps this length on the ground; it gets longer or shorter on the page as the map scale changes." : "The length adjusts to round numbers that fit the element as the map scale changes."}</p>
          <div className="acts" style={{ justifyContent: "flex-start" }}><button className="btn sm" onClick={() => up({ h: scalebarHeight(el) })}>Fit height</button></div>
        </div>
      )}
      {el.type === "north" && (
        <div className="card"><h3>North arrow</h3>
          <div className="norths" role="group" aria-label="North arrow style">
            {NORTH_STYLES.map(([k, t]) => (
              <button key={k} title={t} aria-label={t} aria-pressed={(el.style || "classic") === k} onClick={() => up({ style: k })}>
                <svg width="26" height="34" viewBox="-2 -4 34 46" dangerouslySetInnerHTML={{ __html: northPreview(k) }} />
              </button>
            ))}
            <label className="nup" title="Use your own picture" aria-pressed={el.style === "custom"}>
              {el.src && el.style === "custom" ? <img src={el.src} alt="" /> : <span>Your own</span>}
              <input type="file" accept="image/png,image/svg+xml,image/jpeg,image/webp" hidden onChange={async (e) => {
                const f = e.target.files?.[0]; e.target.value = "";
                if (!f) return;
                try { up({ style: "custom", src: /svg/.test(f.type) ? await readDataUrl(f) : await shrinkPicture(f, 600) }); } catch (er: any) { toast(er.message); }
              }} />
            </label>
          </div>
          {el.style === "custom" && <p className="note" style={{ marginTop: 0 }}>Upload a PNG or SVG with north pointing up. It turns with the map like the built-in arrows.</p>}
          {el.style !== "custom" && <Color label="Color" value={el.color} onChange={(color) => up({ color }, "col")} />}
          <label className="chk"><input type="checkbox" checked={!el.noRotate} onChange={(e) => up({ noRotate: !e.target.checked })} />Turn with the map's rotation</label>
        </div>
      )}
      {(el.type === "legend" || el.type === "scalebar" || el.type === "north") && maps.length > 1 && (
        <div className="card"><label className="fl" style={{ margin: 0 }}>Linked map frame<select value={frameFor(el, list)?.id} onChange={(e) => up({ frame: e.target.value })}>{maps.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label></div>
      )}
      {el.type === "image" && (
        <div className="card"><h3>Picture</h3>
          <div className="fl" style={{ marginTop: 0 }}>Fit<Seg value={el.fit || "contain"} options={[["contain", "Fit"], ["cover", "Fill"], ["fill", "Stretch"]]} onChange={(fit) => up({ fit })} /></div>
          <label className="btn sm" style={{ display: "inline-flex", alignItems: "center", marginTop: 6, cursor: "pointer" }}>Replace picture
            <input type="file" accept="image/*" hidden onChange={async (e) => { const f = e.target.files?.[0]; if (f) { try { up({ src: await shrinkPicture(f) }); } catch (er: any) { toast(er.message); } } }} />
          </label>
        </div>
      )}
      {el.type === "line" && (
        <div className="card"><h3>Line</h3>
          <div className="g2">
            <Color label="Color" value={el.stroke || "#1d1d1f"} onChange={(stroke) => up({ stroke }, "st")} />
            <Num label="Width" unit="pt" step={0.25} min={0.25} value={el.strokeW ?? 1.5} onChange={(strokeW) => up({ strokeW }, "sw")} />
          </div>
          <div className="fl">Style<Seg value={(el.dash as any) || "solid"} options={[["solid", "Solid"], ["dash", "Dashed"], ["dot", "Dotted"]]} onChange={(dash) => up({ dash })} /></div>
          <label className="chk"><input type="checkbox" checked={!!el.arrow} onChange={(e) => up({ arrow: e.target.checked })} />Arrowhead at the end</label>
        </div>
      )}
      {el.type !== "line" && el.type !== "north" && (
        <div className="card"><h3>{el.type === "map" || el.type === "image" ? "Border" : "Fill and border"}</h3>
          {el.type !== "map" && el.type !== "image" && (
            <div className="g2">
              <Color label="Fill" none value={el.fill} onChange={(fill) => up({ fill }, "fill")} />
              <Num label="Fill opacity" unit="%" step={5} min={0} max={100} digits={0} value={Math.round((el.fillOp ?? 1) * 100)} onChange={(o) => up({ fillOp: o / 100 }, "fo")} />
            </div>
          )}
          <div className="g2">
            <Color label="Border" none value={el.stroke} onChange={(stroke) => up({ stroke }, "st")} />
            <Num label="Border width" unit="pt" step={0.25} min={0} value={el.strokeW ?? 1} onChange={(strokeW) => up({ strokeW }, "sw")} />
          </div>
          {el.type === "rect" && <Num label="Corner radius" unit="pt" step={1} min={0} digits={1} value={el.radius || 0} onChange={(radius) => up({ radius }, "rad")} />}
          {(el.type === "rect" || el.type === "ellipse") && <div className="fl">Border style<Seg value={(el.dash as any) || "solid"} options={[["solid", "Solid"], ["dash", "Dashed"], ["dot", "Dotted"]]} onChange={(dash) => up({ dash })} /></div>}
        </div>
      )}
      <div className="card"><h3>Position on the page</h3><AlignRow toPage /></div>
      <ArrangeCard />
    </>
  );
}
function ScaleInput({ den, onChange }: { den: number; onChange: (d: number) => void }) {
  const [txt, setTxt] = useState<string | null>(null);
  const shown = txt ?? Math.round(den).toLocaleString();
  return <input value={shown} onFocus={() => setTxt(String(Math.round(den)))} onBlur={() => setTxt(null)} onChange={(e) => { setTxt(e.target.value); const v = parseFloat(e.target.value.replace(/[, ]/g, "")); if (v > 1) onChange(v); }} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />;
}
function FontCard({ el, up }: { el: El; up: (p: Partial<El>, key?: string) => void }) {
  return (
    <div className="card"><h3>Font</h3>
      <div className="g2">
        <label className="fl" style={{ marginTop: 0 }}>Typeface<select value={el.font || "System"} style={{ fontFamily: stack(el.font) }} onChange={(e) => up({ font: e.target.value })}>{FONTS.map((f) => <option key={f} style={{ fontFamily: stack(f) }}>{f}</option>)}</select></label>
        <Num label="Size" unit="pt" step={1} min={4} max={400} digits={1} value={el.size || 12} onChange={(size) => up({ size }, "size")} />
      </div>
      <div className="g2">
        <div className="fl">Style
          <div className="seg3">
            <button type="button" aria-pressed={(el.weight || 400) >= 600} title="Bold" style={{ fontWeight: 700 }} onClick={() => up({ weight: (el.weight || 400) >= 600 ? 400 : 700 })}>B</button>
            <button type="button" aria-pressed={!!el.italic} title="Italic" style={{ fontStyle: "italic", fontFamily: "Georgia, serif" }} onClick={() => up({ italic: !el.italic })}>I</button>
            <select value={String(el.weight || 400)} title="Weight" onChange={(e) => up({ weight: Number(e.target.value) })}>{[[300, "Light"], [400, "Regular"], [500, "Medium"], [600, "Semibold"], [700, "Bold"], [800, "Heavy"]].map(([w, n]) => <option key={w} value={w}>{n}</option>)}</select>
          </div>
        </div>
        <Color label="Color" value={el.color || "#1d1d1f"} onChange={(color) => up({ color }, "col")} />
      </div>
    </div>
  );
}

function PagePane() {
  const L = useLayout();
  const U = useUI();
  const p = useStore((s) => s.project);
  const [busy, setBusy] = useState(false);
  if (!p) return null;
  const [W, H] = pageSize(L);
  async function exportLayout(all = false) {
    setBusy(true);
    setUI({ sel: [], editing: null, active: null });
    try {
      const n = all && ui.pages.length ? ui.pages.length : 1;
      const start = ui.page;
      const paths: string[] = [];
      for (let i = 0; i < n; i++) {
        if (all && ui.pages.length) { setUI({ page: i }); await new Promise((r) => setTimeout(r, 120)); }
        const { url, ppi } = await renderPage(Number(L.dpi));
        const title = p!.name + (ui.pages.length ? ` - ${ui.pages[ui.page]?.value}` : "");
        const r = await call<any>("layout.export", { image: url, format: L.fmt, dpi: ppi, title });
        paths.push(r.path);
      }
      if (all && ui.pages.length) setUI({ page: start });
      toast(n > 1 ? `Exported ${n} pages to the layouts folder` : `Exported ${paths[0].split(/[\\/]/).pop()} to the layouts folder`);
    } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  async function print() {
    setBusy(true);
    setUI({ sel: [], editing: null, active: null });
    try {
      const { url } = await renderPage(150);
      const f = document.createElement("iframe");
      f.style.cssText = "position:fixed;width:0;height:0;border:0;right:0;bottom:0";
      document.body.appendChild(f);
      f.contentDocument!.write(`<html><head><style>@page{size:${W}in ${H}in;margin:0}body{margin:0}img{width:100%;display:block}</style></head><body><img src="${url}"></body></html>`);
      f.contentDocument!.close();
      setTimeout(() => { f.contentWindow!.focus(); f.contentWindow!.print(); setTimeout(() => f.remove(), 2000); }, 300);
    } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  const opt = (list: string[]) => list.map((x) => <option key={x}>{x}</option>);
  const pm = () => import("../projmaps");
  const lays = p.layouts || [], cur = p.layout_id || "", curL = lays.find((l) => l.id === cur);
  return (
    <>
      <div className="card lysw"><h3>Layout</h3>
        <div className="mapsw" style={{ padding: 0 }}>
          <select aria-label="Open layout" value={cur} onChange={async (e) => { const v = e.target.value; if (v === "__new") (await pm()).newLayout(); else (await pm()).openLayout(v); }}>
            {lays.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            <option value="__new">New layout…</option>
          </select>
          <button className="ib" title="Rename the layout" aria-label="Rename the layout" onClick={async () => (await pm()).renameLayout(cur)}><I n="pen" size={14} /></button>
          <button className="ib" title="Duplicate the layout" aria-label="Duplicate the layout" onClick={async () => (await pm()).newLayout(cur)}><I n="copy" size={14} /></button>
          <button className="ib" title="Delete the layout" aria-label="Delete the layout" disabled={lays.length < 2} onClick={async () => (await pm()).removeLayout(cur)}><I n="trash" size={14} /></button>
        </div>
        <label className="fl" style={{ margin: 0 }}>Map it shows<select value={curL?.map || p.map_id} onChange={async (e) => { const v = e.target.value; (await pm()).setLayoutMap(cur, v); }}>
          {(p.maps || []).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select></label>
        <p className="note" style={{ margin: 0 }}>Each layout belongs to one of the project's maps; its map frames draw that map. Opening the layout opens its map.</p>
      </div>
      <div className="card"><h3>Page</h3>
        <p className="note" style={{ marginTop: 0 }}>{L.size === "Custom" ? "Custom" : L.size} · {L.size === "Custom" ? (W >= H ? "Landscape" : "Portrait") : L.orient} · {W.toFixed(2).replace(/\.?0+$/, "")} × {H.toFixed(2).replace(/\.?0+$/, "")} in{L.series ? ` · map series of ${U.pages.length} pages` : ""}</p>
        <div className="acts" style={{ justifyContent: "flex-start" }}><button className="btn" onClick={() => set({ layoutSettings: true })}><I n="gear" size={14} /> Page setup and map series</button></div>
        <p className="note">Click an element to format it. Draw new ones with the tools above the page. Ctrl + scroll zooms, scroll pans, Ctrl 0 fits the page.</p>
      </div>
      <div className="card"><h3>Export</h3>
        <div className="g2">
          <label className="fl" style={{ margin: 0 }}>Format<select value={L.fmt} onChange={(e) => patchLayout({ fmt: e.target.value })}>{opt(["PDF", "PNG", "SVG", "TIFF", "JPEG"])}</select></label>
          <label className="fl" style={{ margin: 0 }}>Resolution<select value={String(L.dpi)} onChange={(e) => patchLayout({ dpi: Number(e.target.value) })}>{opt(["150", "300", "600"])}</select></label>
        </div>
        <div className="acts">
          <button className="btn pri" disabled={busy} onClick={() => exportLayout(false)}>{busy ? "Exporting…" : "Export layout"}</button>
          {L.series && <button className="btn" disabled={busy} onClick={() => exportLayout(true)}>Export all pages</button>}
          <button className="btn" disabled={busy} onClick={print}>Print</button>
        </div>
        <p className="note">Files go to the project's layouts folder.</p>
      </div>
    </>
  );
}

function sbPreview(style: string) {
  // the bar alone at a fixed length, without needing a map
  const x0 = 4, y = 6, bw = 56, bh = 6, cuts = [0, 14, 28, 42, 56], ink = "#1d1d1f";
  let out = "";
  if (style === "alternating" || style === "double") {
    const rows = style === "double" ? 2 : 1, rh = bh / rows;
    for (let r = 0; r < rows; r++) for (let i = 0; i < 4; i++) out += `<rect x="${x0 + cuts[i]}" y="${y + r * rh}" width="14" height="${rh}" fill="${(i + r) % 2 ? "#fff" : ink}"/>`;
    out += `<rect x="${x0}" y="${y}" width="${bw}" height="${bh}" fill="none" stroke="${ink}" stroke-width=".8"/>`;
  } else if (style === "single") out += `<rect x="${x0}" y="${y}" width="${bw}" height="${bh}" fill="${ink}"/>`;
  else if (style === "hollow") { out += `<rect x="${x0}" y="${y}" width="${bw}" height="${bh}" fill="#fff" stroke="${ink}" stroke-width=".8"/>`; for (const c of cuts.slice(1, -1)) out += `<line x1="${x0 + c}" y1="${y}" x2="${x0 + c}" y2="${y + bh}" stroke="${ink}" stroke-width=".8"/>`; }
  else if (style === "line") { out += `<line x1="${x0}" y1="${y}" x2="${x0 + bw}" y2="${y}" stroke="${ink}" stroke-width="1.2"/>`; for (const c of cuts) out += `<line x1="${x0 + c}" y1="${y}" x2="${x0 + c}" y2="${y + bh}" stroke="${ink}" stroke-width=".8"/>`; }
  else { let d = `M${x0} ${y + bh}`; for (let i = 0; i < 4; i++) { const yy = i % 2 ? y + bh : y; d += `L${x0 + cuts[i]} ${yy}L${x0 + cuts[i + 1]} ${yy}`; } out += `<path d="${d}L${x0 + bw} ${y + bh}" fill="none" stroke="${ink}" stroke-width="1"/>`; }
  return out;
}

/** The length the scale bar shows right now, in its units (to start a fixed length from). */
function scaleLenNow(el: El, list: El[]) {
  const f = frameFor(el, list);
  if (!f) return 0;
  const v = effView(f), u = SB_UNITS[el.units || "feet"] || SB_UNITS.feet;
  const unitsPerPt = (metersPerPixel(v.center[1], v.zoom) * PPI * u.perMeter) / PT;
  const n = Math.max(1, el.divisions || 4);
  return niceFloor(((el.w * PT - 30) * unitsPerPt) / n) * n;
}

function readDataUrl(f: File): Promise<string> {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(new Error("That file could not be read")); r.readAsDataURL(f); });
}

const PAGE_COLORS = ["#ffffff", "#fbfaf6", "#f4f1e8", "#eef3f7", "#1d1d1f"];
function PageSetup() {
  const L = useLayout();
  const U = useUI();
  const p = useStore((s) => s.project);
  const [fields, setFields] = useState<{ name: string; type: string }[]>([]);
  const [values, setValues] = useState<string[]>([]);
  const sl = L.series?.layer || p?.layers.find((l) => l.kind === "vector" && l.geometry === "polygon")?.id || "";
  useEffect(() => { if (sl) call<any[]>("layer.fields", { id: sl }).then((f) => setFields(f.filter((x) => !x.name.startsWith("__")))).catch(() => setFields([])); }, [sl]);
  useEffect(() => { if (L.series?.layer && L.series.field) call<any[]>("layer.categories", { id: L.series.layer, field: L.series.field }).then((c) => setValues(c.map((x) => String(x.value)))).catch(() => setValues([])); else setValues([]); }, [L.series?.layer, L.series?.field]);
  if (!p) return null;
  const [W, H] = pageSize(L);
  const maps = L.elements.filter((e) => e.type === "map");
  const S = L.series;
  const setS = (patch: Partial<Series>) => commit({ series: { ...(S as Series), ...patch } });
  function setPage(patch: Partial<Model>) {
    const next = { ...L, ...patch };
    const [W2, H2] = pageSize(next);
    let elements = L.elements;
    if (L.scaleEls && (W2 !== W || H2 !== H)) {
      const kx = W2 / W, ky = H2 / H;
      elements = elements.map((e) => ({ ...e, x: e.x * kx, y: e.y * ky, w: e.type === "north" ? e.w : e.w * kx, h: e.type === "north" ? e.h : e.h * ky }));
    }
    setUI({ fit: true });
    commit({ ...patch, elements });
  }
  const opt = (list: string[]) => list.map((x) => <option key={x}>{x}</option>);
  const m = L.margins || [0.25, 0.25, 0.25, 0.25];
  const setM = (i: number, v: number) => patchLayout({ margins: m.map((x, k) => (k === i ? v : x)) });
  const frame = maps.find((e) => e.id === S?.frame) || maps[0];
  return (
    <>
      <div className="card"><h3>Page</h3>
        <div className="g2">
          <label className="fl" style={{ margin: 0 }}>Size<select value={L.size} onChange={(e) => setPage(e.target.value === "Custom" ? { size: "Custom", cw: W, ch: H } : { size: e.target.value })}>{opt(Object.keys(SIZES))}</select></label>
          <label className="fl" style={{ margin: 0 }}>Orientation<select value={L.size === "Custom" ? (W >= H ? "Landscape" : "Portrait") : L.orient} onChange={(e) => setPage(L.size === "Custom" ? { cw: H, ch: W, orient: e.target.value } : { orient: e.target.value })}>{opt(["Landscape", "Portrait"])}</select></label>
        </div>
        {L.size === "Custom" && (
          <div className="g2">
            <Num label="Width" unit="in" min={1} max={200} value={L.cw} onChange={(cw) => setPage({ cw })} />
            <Num label="Height" unit="in" min={1} max={200} value={L.ch} onChange={(ch) => setPage({ ch })} />
          </div>
        )}
        <label className="chk" style={{ marginTop: 6 }}><input type="checkbox" checked={L.scaleEls !== false} onChange={(e) => patchLayout({ scaleEls: e.target.checked })} />Resize elements with the page</label>
        <div className="fl">Page color</div>
        <div className="pcolors">
          {PAGE_COLORS.map((c) => <button key={c} aria-label={c} aria-pressed={(L.bg || "#ffffff") === c} style={{ background: c }} onClick={() => patchLayout({ bg: c })} />)}
          <input type="color" aria-label="Other page color" value={L.bg || "#ffffff"} onChange={(e) => patchLayout({ bg: e.target.value })} />
        </div>
      </div>
      <div className="card"><h3>Margins</h3>
        <div className="g2">
          <Num label="Top" unit="in" min={0} max={4} value={m[0]} onChange={(v) => setM(0, v)} />
          <Num label="Bottom" unit="in" min={0} max={4} value={m[2]} onChange={(v) => setM(2, v)} />
          <Num label="Left" unit="in" min={0} max={4} value={m[3]} onChange={(v) => setM(3, v)} />
          <Num label="Right" unit="in" min={0} max={4} value={m[1]} onChange={(v) => setM(1, v)} />
        </div>
        <label className="chk"><input type="checkbox" checked={!!L.showMargins} onChange={(e) => patchLayout({ showMargins: e.target.checked })} />Show the margin guide on the page</label>
        <p className="note">The guide is not printed. It marks the printer's safe area so nothing important gets cut off.</p>
      </div>
      <div className="card"><h3>Map series</h3>
        <label className="chk"><input type="checkbox" checked={!!S} onChange={(e) => commit({ series: e.target.checked ? { layer: sl, field: fields.find((f) => f.name === "zoning")?.name || fields.find((f) => f.type !== "number")?.name || fields[0]?.name || "", frame: maps[0]?.id, extent: "best", margin: 10 } : null })} />Make a multi-page map set</label>
        {!S && <p className="note">One page per feature or per value of a field, such as one page per zoning district or per map sheet. The map frame moves to each page's features and the rest of the layout stays the same.</p>}
        {S && (
          <>
            <div className="g2">
              <label className="fl" style={{ margin: 0 }}>Index layer<select value={S.layer} onChange={(e) => setS({ layer: e.target.value, only: [] })}>{p.layers.filter((l) => l.kind === "vector" && l.geometry).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
              <label className="fl" style={{ margin: 0 }}>Page name from<select value={S.field} onChange={(e) => setS({ field: e.target.value, only: [] })}>{fields.map((f) => <option key={f.name}>{f.name}</option>)}</select></label>
              <label className="fl">Sort pages by<select value={S.sort || ""} onChange={(e) => setS({ sort: e.target.value || undefined })}><option value="">Page name</option>{fields.map((f) => <option key={f.name}>{f.name}</option>)}</select></label>
              <label className="fl">Order<select value={S.desc ? "d" : "a"} onChange={(e) => setS({ desc: e.target.value === "d" })}><option value="a">Ascending</option><option value="d">Descending</option></select></label>
            </div>
            {maps.length > 1 && <label className="fl">Map frame that moves<select value={S.frame || maps[0].id} onChange={(e) => setS({ frame: e.target.value })}>{maps.map((mm) => <option key={mm.id} value={mm.id}>{mm.name}</option>)}</select></label>}
            <div className="fl">Map extent on each page</div>
            <Seg value={S.extent || "best"} options={[["best", "Best fit"], ["center", "Center, keep scale"], ["fixed", "Fixed scale"], ...(fields.some((f) => f.name === "map_scale") ? [["index", "From the index"] as [string, string]] : [])]} onChange={(extent) => setS({ extent: extent as any, scale: extent === "fixed" ? S.scale || (frame ? Math.round(scaleDen(effView(frame)) / 100) * 100 : 24000) : S.scale })} />
            <div className="g2">
              {(S.extent || "best") === "best" && <Num label="Margin around features" unit="%" step={1} digits={0} min={0} max={100} value={S.margin ?? 10} onChange={(margin) => setS({ margin })} />}
              {S.extent === "fixed" && <label className="fl nf">Scale<span className="nfw"><i style={{ marginRight: 2 }}>1:</i><ScaleInput den={S.scale || 24000} onChange={(scale) => setS({ scale })} /></span></label>}
            </div>
            {values.length > 0 && (
              <details className="pagepick">
                <summary>Pages to include · {S.only?.length ? `${S.only.length} of ${values.length}` : `all ${values.length}`}</summary>
                <div className="acts" style={{ justifyContent: "flex-start", margin: "4px 0" }}>
                  <button className="btn sm" onClick={() => setS({ only: [] })}>All</button>
                </div>
                <div className="pagelist">
                  {values.map((v) => (
                    <label key={v} className="chk"><input type="checkbox" checked={!S.only?.length || S.only.includes(v)} onChange={(e) => {
                      const cur = S.only?.length ? S.only : values;
                      const next = e.target.checked ? [...new Set([...cur, v])] : cur.filter((x) => x !== v);
                      setS({ only: next.length === values.length ? [] : next.length ? next : [v] });
                    }} />{v || "(blank)"}</label>
                  ))}
                </div>
              </details>
            )}
            {S.extent === "index" && <p className="note">Each sheet uses the scale and rotation stored in the index (map_scale and angle). Page 0, the overview, fits every sheet.</p>}
            <p className="note">{U.pages.length} pages. In a text element, {"{page}"} shows the page name, {"{pageNum}"} the page number and {"{pageCount}"} the number of pages. Move between pages with the arrows under the page; Export all pages is in the Export card.</p>
          </>
        )}
      </div>
      <IndexMaker frame={frame} />
      <div className="acts"><button className="btn pri" onClick={() => set({ layoutSettings: false })}>Done</button></div>
    </>
  );
}

/** Make map sheets from a line (a strip) or polygons (a grid), with page 0 as an overview, and use them as the map series. */
function IndexMaker({ frame }: { frame?: El }) {
  const p = useStore((s) => s.project);
  const src = (p?.layers || []).filter((l) => l.kind === "vector" && (l.geometry === "line" || l.geometry === "polygon"));
  const fv = frame ? effView(frame) : null;
  const [o, setO] = useState(() => ({ input: src.find((l) => l.geometry === "line")?.id || src[0]?.id || "", kind: "auto", scale: fv ? Math.max(100, Math.round(scaleDen(fv) / 100) * 100) : 2400, overlap: 10, cover: true, cover_name: "Overview", north_up: true }));
  const [busy, setBusy] = useState(false);
  if (!p || !src.length) return null;
  const geom = src.find((l) => l.id === o.input)?.geometry;
  const kind = o.kind === "auto" ? (geom === "line" ? "strip" : "grid") : o.kind;
  return (
    <div className="card"><h3>Make map sheets</h3>
      <p className="note" style={{ marginTop: 0 }}>Cut a line (a road, pipeline or creek) into a strip of pages that follow it, or cover lines or polygons with a grid of pages, each sized for {frame ? `"${frame.name}" (${frame.w.toFixed(2)} × ${frame.h.toFixed(2)} in)` : "the map frame"} at the scale below. The sheets become a new layer and this layout's map series.</p>
      <div className="g2">
        <label className="fl" style={{ margin: 0 }}>Features to cover<select value={o.input} onChange={(e) => setO({ ...o, input: e.target.value })}>{src.map((l) => <option key={l.id} value={l.id}>{l.name} ({l.geometry})</option>)}</select></label>
        <label className="fl" style={{ margin: 0 }}>Index<select value={o.kind} onChange={(e) => setO({ ...o, kind: e.target.value })}>
          <option value="auto">{geom === "line" ? "Strip (follows the line)" : "Grid"}</option>
          {geom === "line" && <option value="grid">Grid</option>}
        </select></label>
        <label className="fl nf">Scale<span className="nfw"><i style={{ marginRight: 2 }}>1:</i><ScaleInput den={o.scale} onChange={(scale) => setO({ ...o, scale })} /></span></label>
        <Num label="Overlap" unit="%" step={1} digits={0} min={0} max={50} value={o.overlap} onChange={(overlap) => setO({ ...o, overlap })} />
      </div>
      <label className="chk"><input type="checkbox" checked={o.cover} onChange={(e) => setO({ ...o, cover: e.target.checked })} />Add page 0, an overview or cover page of all sheets</label>
      {o.cover && <label className="fl">Page 0 name<input value={o.cover_name} onChange={(e) => setO({ ...o, cover_name: e.target.value })} /></label>}
      {kind === "strip" && <label className="chk"><input type="checkbox" checked={o.north_up} onChange={(e) => setO({ ...o, north_up: e.target.checked })} />Keep north toward the top of each page</label>}
      <div className="acts" style={{ justifyContent: "flex-start" }}>
        <button className="btn pri" disabled={busy || !frame} onClick={async () => {
          setBusy(true);
          try {
            await runTool("map_series_index", { ...o, kind: o.kind, frame_width: frame!.w, frame_height: frame!.h, use_in_layout: true, output: "Map series index" });
            setUI({ page: 0 });
          } catch { /* the toast says why */ } finally { setBusy(false); }
        }}>{busy ? "Making sheets…" : "Make sheets"}</button>
      </div>
      <p className="note">Also in the Toolbox: Cartography › Create map series index. Add an inset map frame and turn on <i>Map series sheets</i> in its Format panel to outline the current sheet on every page.</p>
    </div>
  );
}
