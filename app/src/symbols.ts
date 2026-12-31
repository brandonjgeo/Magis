// Symbols: one description of how a layer draws, shared by the map (MapLibre), the Contents pane,
// the symbology dialog and the layout legend, so all four always agree.
import type { Layer } from "./store";

export const ZERO = "#9aa0a6";
export type Geom = "point" | "line" | "polygon" | "raster" | "table" | "tiles" | "image";

export const MARKERS = ["circle", "square", "triangle", "diamond", "pentagon", "hexagon", "star", "cross", "x", "pin"] as const;
export const DASHES: Record<string, number[] | null> = { solid: null, dash: [3, 2], dot: [0.6, 1.8], dashdot: [4, 2, 0.6, 2], long: [8, 3] };
export const PATTERNS = ["none", "horizontal", "vertical", "diagonal", "backdiagonal", "cross", "grid", "dots"] as const;

export const RAMPS: Record<string, string[]> = {
  "Yellow to red": ["#ffffb2", "#fecc5c", "#fd8d3c", "#f03b20", "#bd0026"],
  "Greens": ["#edf8e9", "#bae4b3", "#74c476", "#31a354", "#006d2c"],
  "Blues": ["#eff3ff", "#bdd7e7", "#6baed6", "#3182bd", "#08519c"],
  "Purples": ["#f2f0f7", "#cbc9e2", "#9e9ac8", "#756bb1", "#54278f"],
  "Oranges": ["#feedde", "#fdbe85", "#fd8d3c", "#e6550d", "#a63603"],
  "Grays": ["#f7f7f7", "#cccccc", "#969696", "#636363", "#252525"],
  "Viridis": ["#440154", "#3b528b", "#21918c", "#5ec962", "#fde725"],
  "Magma": ["#000004", "#51127c", "#b73779", "#fc8961", "#fcfdbf"],
  "Elevation": ["#2d6a4f", "#74c69d", "#e9c46a", "#f4a261", "#bc6c25"],
  "Red to blue": ["#d7191c", "#fdae61", "#ffffbf", "#abd9e9", "#2c7bb6"],
  "Red to green": ["#d7191c", "#fdae61", "#ffffbf", "#a6d96a", "#1a9641"],
  "Spectral": ["#9e0142", "#f46d43", "#fee08b", "#abdda4", "#3288bd"],
  "Heat": ["#ffffcc", "#ffeda0", "#feb24c", "#f03b20", "#800026"],
  "Cividis": ["#00224e", "#434e6c", "#7d7c78", "#bcaf6f", "#fee838"],
  "Inferno": ["#000004", "#57106e", "#bc3754", "#f98e09", "#fcffa4"],
  "Plasma": ["#0d0887", "#7e03a8", "#cc4778", "#f89540", "#f0f921"],
  "Turbo": ["#30123b", "#28bceb", "#a4fc3c", "#fb7e21", "#7a0403"],
  "Mako": ["#0b0405", "#3e356b", "#357ba2", "#49c1ad", "#def5e5"],
  "Ocean": ["#f7fbff", "#c6dbef", "#6baed6", "#2171b5", "#08306b"],
  "Terrain": ["#1a9850", "#91cf60", "#d9ef8b", "#c8a165", "#8c6d31"],
  "Ice": ["#ffffff", "#d6ecf5", "#8ccbe6", "#3f8fc7", "#1d3f8a"],
  "Brown to teal": ["#a6611a", "#dfc27d", "#f5f5f5", "#80cdc1", "#018571"],
  "Pink to green": ["#d01c8b", "#f1b6da", "#f7f7f7", "#b8e186", "#4dac26"],
  "Purple to orange": ["#5e3c99", "#b2abd2", "#f7f7f7", "#fdb863", "#e66101"],
};
export const PALETTES: Record<string, string[]> = {
  Pastel: ["#ffd08a", "#9fd0f5", "#ffb3c7", "#cfeaa8", "#c7d7f5", "#ffe7a8", "#d7c3f5", "#f7c59f", "#a8e6cf", "#f5b7b1", "#bcd4e6", "#e6d3a3"],
  Bold: ["#e41a1c", "#377eb8", "#4daf4a", "#984ea3", "#ff7f00", "#ffd92f", "#a65628", "#f781bf", "#1b9e77", "#666666", "#66a61e", "#e6ab02"],
  Earth: ["#8c510a", "#bf812d", "#dfc27d", "#80cdc1", "#35978f", "#01665e", "#c7a76c", "#7f6a4b", "#a6bddb", "#5a7d5a", "#d9b38c", "#6b8e23"],
  Cool: ["#0a84ff", "#30b0c7", "#5e5ce6", "#34c759", "#64d2ff", "#bf5af2", "#007aff", "#00c7be", "#5856d6", "#32ade6", "#af52de", "#30d158"],
  "Colorblind safe": ["#0072b2", "#e69f00", "#009e73", "#cc79a7", "#56b4e9", "#d55e00", "#f0e442", "#000000", "#999999", "#882255", "#44aa99", "#117733"],
  Tableau: ["#4e79a7", "#f28e2b", "#e15759", "#76b7b2", "#59a14f", "#edc948", "#b07aa1", "#ff9da7", "#9c755f", "#bab0ac", "#86bcb6", "#d37295"],
  "Land use": ["#ffff73", "#ff7f7f", "#a87000", "#e600a9", "#bee8ff", "#38a800", "#cccccc", "#ffaa00", "#73b2ff", "#d7c29e", "#89cd66", "#828282"],
};
export const PALETTE = PALETTES.Pastel;

/** Ramp of n colors from a 5-color ramp. */
export function rampN(name: string | string[], n: number, invert = false): string[] {
  const base = Array.isArray(name) ? name : RAMPS[name] || RAMPS["Yellow to red"];
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push(mix(base, n === 1 ? 0.5 : i / (n - 1)));
  return invert ? out.reverse() : out;
}
function mix(stops: string[], t: number) {
  const x = t * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(x)), f = x - i;
  const a = hex(stops[i]), b = hex(stops[i + 1] ?? stops[i]);
  return "#" + a.map((v, k) => Math.round(v + (b[k] - v) * f).toString(16).padStart(2, "0")).join("");
}
function hex(c: string): number[] {
  const s = c.replace("#", "");
  const f = s.length === 3 ? s.split("").map((x) => x + x).join("") : s;
  return [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16) || 0);
}

// ----------------------------------------------------------------- classes
export type Cls = { label: string; color: string; size?: number; value?: string; min?: number };

export function fmtNum(b: number) {
  const a = Math.abs(b);
  return b.toLocaleString(undefined, { maximumFractionDigits: a < 1 ? 3 : a < 10 ? 2 : a < 1000 ? 1 : 0 });
}

/** The legend classes of a vector layer's style. */
export function classes(l: Layer): Cls[] {
  const s = l.style || {};
  if (s.type === "categorized") {
    const out: Cls[] = Object.entries(s.colors || {}).map(([k, c]) => ({ label: s.labels?.[k] || k, color: c as string, value: k }));
    if (s.show_other !== false && out.length) out.push({ label: "All other values", color: s.other || ZERO });
    return out;
  }
  if (s.type === "graduated") {
    const br: number[] = s.breaks || [], cols: string[] = s.colors || [];
    return cols.map((c, i) => {
      const lo = br[i], hi = br[i + 1];
      return { label: s.labels?.[i] || (hi != null ? `${fmtNum(lo)} – ${fmtNum(hi)}` : `${fmtNum(lo)} or more`), color: c, min: lo };
    }).filter((c) => c.min != null);
  }
  if (s.type === "bivariate") {
    const L = ["low", "middle", "high"], n = Math.max(1, (s.breaks?.length || 2) - 1);
    const out: Cls[] = [];
    for (let j = n - 1; j >= 0; j--) for (let i = 0; i < n; i++) out.push({ label: s.labels?.[j * n + i] || `${s.field} ${L[Math.round((i * 2) / Math.max(1, n - 1))]} · ${s.field2} ${L[Math.round((j * 2) / Math.max(1, n - 1))]}`, color: (s.colors || [])[j * n + i] || ZERO });
    return out;
  }
  if (s.type === "multivariate") return (s.fields || []).map((f: string, i: number) => ({ label: `More ${f}`, color: ["#ff3c3c", "#3cff3c", "#3c3cff"][i] }));
  if (s.type === "proportional") {
    const [a, b] = s.sizes || (l.geometry === "line" ? [1, 8] : [3, 16]);
    const lo = s.min ?? 0, hi = s.max ?? 1;
    return [0, 0.5, 1].map((t) => ({ label: fmtNum(lo + (hi - lo) * t), color: base(l), size: a + (b - a) * t })).reverse();
  }
  if (s.type === "chart") return (s.fields || []).map((f: string, i: number) => ({ label: s.labels?.[f] || f, color: (s.colors || [])[i] || ZERO }));
  if (s.type === "dots") return [{ label: `1 dot = ${fmtNum(s.per || 1)} ${s.field || ""}`.trim(), color: s.dot_color || "#1d1d1f", size: 2 }];
  if (s.type === "heatmap") return [{ label: "Low", color: rampN(s.ramp || "Heat", 5)[0] }, { label: "High", color: rampN(s.ramp || "Heat", 5)[4] }];
  if (s.type === "cluster") return [{ label: "Clusters (count)", color: s.cluster_color || base(l), size: 9 }, { label: "Single features", color: base(l) }];
  return [];
}

export function base(l: Layer): string {
  const s = l.style || {};
  return (l.geometry === "line" ? s.stroke : s.fill) || s.fill || s.stroke || ZERO;
}

/** Symbol for one class: the layer's symbol with the class color in the right place. */
export function classSymbol(l: Layer, c?: Cls): any {
  const s = { ...(l.style || {}) };
  if (!c) return s;
  if (l.geometry === "line") s.stroke = c.color;
  else s.fill = c.color;
  if (c.size != null) { if (l.geometry === "line") s.width = c.size; else s.radius = c.size; }
  return s;
}

// --------------------------------------------------------------- drawing
export function markerPath(shape: string, cx: number, cy: number, r: number): string {
  const poly = (n: number, rot = -Math.PI / 2, rr = r) => Array.from({ length: n }, (_, i) => {
    const a = rot + (i * 2 * Math.PI) / n;
    return `${i ? "L" : "M"}${(cx + rr * Math.cos(a)).toFixed(2)} ${(cy + rr * Math.sin(a)).toFixed(2)}`;
  }).join("") + "Z";
  switch (shape) {
    case "square": { const h = r * 0.86; return `M${cx - h} ${cy - h}H${cx + h}V${cy + h}H${cx - h}Z`; }
    case "triangle": return poly(3, -Math.PI / 2, r * 1.12);
    case "diamond": return poly(4, -Math.PI / 2, r * 1.1);
    case "pentagon": return poly(5);
    case "hexagon": return poly(6, 0);
    case "star": return Array.from({ length: 10 }, (_, i) => {
      const a = -Math.PI / 2 + (i * Math.PI) / 5, rr = i % 2 ? r * 0.45 : r * 1.12;
      return `${i ? "L" : "M"}${(cx + rr * Math.cos(a)).toFixed(2)} ${(cy + rr * Math.sin(a)).toFixed(2)}`;
    }).join("") + "Z";
    case "cross": { const w = r * 0.34; return `M${cx - w} ${cy - r}H${cx + w}V${cy - w}H${cx + r}V${cy + w}H${cx + w}V${cy + r}H${cx - w}V${cy + w}H${cx - r}V${cy - w}H${cx - w}Z`; }
    case "x": {
      const w = r * 0.3, pts = [[-w, -r], [w, -r], [w, -w], [r, -w], [r, w], [w, w], [w, r], [-w, r], [-w, w], [-r, w], [-r, -w], [-w, -w]];
      const k = Math.SQRT1_2;
      return pts.map(([x, y], i) => `${i ? "L" : "M"}${(cx + (x - y) * k).toFixed(2)} ${(cy + (x + y) * k).toFixed(2)}`).join("") + "Z";
    }
    case "pin": return `M${cx} ${cy + r * 1.25}C${cx - r * 0.35} ${cy + r * 0.55} ${cx - r} ${cy + r * 0.1} ${cx - r} ${cy - r * 0.35}A${r} ${r} 0 1 1 ${cx + r} ${cy - r * 0.35}C${cx + r} ${cy + r * 0.1} ${cx + r * 0.35} ${cy + r * 0.55} ${cx} ${cy + r * 1.25}Z`;
    default: return `M${cx - r} ${cy}A${r} ${r} 0 1 0 ${cx + r} ${cy}A${r} ${r} 0 1 0 ${cx - r} ${cy}Z`;
  }
}

function patternLines(kind: string, x: number, y: number, w: number, h: number, step: number): string {
  const segs: string[] = [];
  if (kind === "horizontal" || kind === "grid") for (let yy = y + step / 2; yy < y + h; yy += step) segs.push(`M${x} ${yy}H${x + w}`);
  if (kind === "vertical" || kind === "grid") for (let xx = x + step / 2; xx < x + w; xx += step) segs.push(`M${xx} ${y}V${y + h}`);
  if (kind === "diagonal" || kind === "cross") for (let k = -h; k < w; k += step) segs.push(`M${x + k} ${y + h}L${x + k + h} ${y}`);
  if (kind === "backdiagonal" || kind === "cross") for (let k = -h; k < w; k += step) segs.push(`M${x + k} ${y}L${x + k + h} ${y + h}`);
  return segs.join("");
}

const esc = (s: string) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

/** SVG markup (no outer element) of a legend patch w×h for a geometry and symbol. */
export function patchSVG(geom: Geom | string, s: any, w: number, h: number, id = "p", scale = 1): string {
  const op = s.opacity ?? 1;
  if (geom === "point") {
    const r = Math.min(h / 2 - 0.5, Math.max(1.5, (s.radius ?? 5) * scale * 0.9));
    if (s.marker === "image" && s.marker_src) return `<image href="${esc(s.marker_src)}" x="${w / 2 - r}" y="${h / 2 - r}" width="${r * 2}" height="${r * 2}" preserveAspectRatio="xMidYMid meet"/>`;
    return `<path d="${markerPath(s.marker || "circle", w / 2, h / 2 - (s.marker === "pin" ? r * 0.15 : 0), s.marker === "pin" ? r * 0.8 : r)}" fill="${esc(s.fill || ZERO)}" fill-opacity="${op}" stroke="${esc(s.stroke || "#ffffff")}" stroke-width="${Math.min(2, (s.stroke_width ?? 1.5) * scale)}" stroke-linejoin="round"/>`;
  }
  if (geom === "line") {
    const lw = Math.min(h - 2, Math.max(0.8, (s.width ?? 2) * scale));
    const d = `M${1 + lw / 2} ${h * 0.62}C${w * 0.35} ${h * 0.15} ${w * 0.6} ${h * 0.95} ${w - 1 - lw / 2} ${h * 0.38}`;
    const dash = DASHES[s.dash === true ? "dash" : s.dash || "solid"];
    let out = "";
    if (s.casing) out += `<path d="${d}" fill="none" stroke="${esc(s.casing)}" stroke-width="${lw + 2 * Math.max(0.6, (s.casing_width ?? 1) * scale)}" stroke-linecap="${s.cap || "round"}"/>`;
    out += `<path d="${d}" fill="none" stroke="${esc(s.stroke || ZERO)}" stroke-opacity="${op}" stroke-width="${lw}" stroke-linecap="${dash ? "butt" : s.cap || "round"}"${dash ? ` stroke-dasharray="${dash.map((x) => x * lw).join(" ")}"` : ""}/>`;
    if (s.arrows) out += `<path d="M${w * 0.62} ${h * 0.3}L${w * 0.78} ${h * 0.5}L${w * 0.62} ${h * 0.7}" fill="none" stroke="${esc(s.stroke || ZERO)}" stroke-width="${Math.max(1, lw * 0.6)}" stroke-linecap="round" stroke-linejoin="round"/>`;
    return out;
  }
  if (geom === "polygon") {
    const sw = Math.min(3, (s.width ?? 1.2) * scale), x = sw / 2 + 0.5, y = sw / 2 + 0.5, ww = w - sw - 1, hh = h - sw - 1;
    const dash = DASHES[s.outline_dash || "solid"];
    let out = "";
    if (!s.no_fill) out += `<rect x="${x}" y="${y}" width="${ww}" height="${hh}" rx="1.5" fill="${esc(s.fill || ZERO)}" fill-opacity="${(s.fill_opacity ?? 0.6) * op}"/>`;
    if (s.pattern && s.pattern !== "none") {
      out += `<clipPath id="${id}c"><rect x="${x}" y="${y}" width="${ww}" height="${hh}" rx="1.5"/></clipPath>`;
      const pc = esc(s.pattern_color || s.stroke || "#555");
      if (s.pattern === "dots") {
        let dots = "";
        for (let yy = y + 2; yy < y + hh; yy += 4) for (let xx = x + 2 + ((yy / 4) % 2 ? 2 : 0); xx < x + ww; xx += 4) dots += `<circle cx="${xx}" cy="${yy}" r=".75"/>`;
        out += `<g clip-path="url(#${id}c)" fill="${pc}">${dots}</g>`;
      } else out += `<path clip-path="url(#${id}c)" d="${patternLines(s.pattern, x, y, ww, hh, 4)}" stroke="${pc}" stroke-width=".8" fill="none"/>`;
    }
    out += `<rect x="${x}" y="${y}" width="${ww}" height="${hh}" rx="1.5" fill="none" stroke="${esc(s.stroke || "rgba(0,0,0,.3)")}" stroke-width="${Math.max(0.6, sw)}"${dash ? ` stroke-dasharray="${dash.map((v) => v * Math.max(1, sw)).join(" ")}"` : ""}/>`;
    return out;
  }
  return "";
}

export function rasterGradient(l: Layer): string[] {
  const s = l.style || {};
  if (s.type === "rgb") return ["#5b6b4a", "#a49a7a", "#3f5f7a"];
  if (s.type === "classified" && s.colors?.length) return s.colors;
  const r: Record<string, string[]> = {
    terrain: ["#2d6a4f", "#74c69d", "#e9c46a", "#f4a261", "#bc6c25"], gray: ["#000000", "#ffffff"],
    viridis: RAMPS.Viridis, magma: RAMPS.Magma, blues: RAMPS.Blues, greens: RAMPS.Greens, "red-green": RAMPS["Red to green"],
    slope: ["#38a800", "#d1ff73", "#ffff00", "#ff9900", "#ff0000"], spectral: RAMPS.Spectral, inferno: ["#000004", "#57106e", "#bc3754", "#f98e09", "#fcffa4"],
    cividis: ["#00204d", "#414d6b", "#7c7b78", "#bcae6e", "#ffea46"], bathymetry: ["#08306b", "#2171b5", "#6baed6", "#c6dbef", "#f7fbff"],
    aspect: ["#ff0000", "#ffa500", "#ffff00", "#00ff00", "#00ffff", "#0000ff", "#ff00ff"], categorical: ["#1f77b4", "#ff7f0e", "#2ca02c", "#d62728", "#9467bd"],
    plasma: RAMPS.Plasma, turbo: ["#30123b", "#4686fb", "#1ae4b6", "#a4fc3c", "#fbb938", "#e4460a", "#7a0403"], mako: RAMPS.Mako, ice: RAMPS.Ice,
    hypsometric: ["#5a8f4e", "#a8c682", "#e8e0a6", "#d8a86b", "#a8714a", "#d9d4cf", "#ffffff"], "brown-teal": RAMPS["Brown to teal"], "purple-orange": RAMPS["Purple to orange"],
    mars: ["#3b1d10", "#7a3b1d", "#b5652e", "#d9a066", "#f2dcb8"],
  };
  const c = r[s.ramp || "terrain"] || r.terrain;
  return s.invert ? [...c].reverse() : c;
}

/** Whole-layer patch for the Contents pane. */
export function layerPatchSVG(l: Layer, w: number, h: number): string {
  const s = l.style || {};
  if (l.kind === "raster") {
    const cs = rasterGradient(l);
    return `<defs><linearGradient id="rg${l.id}">${cs.map((c, i) => `<stop offset="${i / Math.max(1, cs.length - 1)}" stop-color="${c}"/>`).join("")}</linearGradient></defs><rect x=".5" y=".5" width="${w - 1}" height="${h - 1}" rx="2" fill="url(#rg${l.id})"/>`;
  }
  if (l.kind === "image") return `<rect x=".5" y=".5" width="${w - 1}" height="${h - 1}" rx="2" fill="#efe2c4" stroke="#c9b48a"/><path d="M3 ${h - 3}L${w / 2} ${h / 2}L${w - 3} ${h - 3}" fill="none" stroke="#a8936a"/>`;
  if (l.kind === "tiles") return `<rect x=".5" y=".5" width="${w - 1}" height="${h - 1}" rx="2" fill="#dfe7d5"/><path d="M0 ${h * 0.7}C${w * 0.3} ${h * 0.4} ${w * 0.6} ${h} ${w} ${h * 0.5}V${h}H0Z" fill="#a8d3f2"/>`;
  if (l.kind === "vector" && !l.geometry) return `<rect x="1" y="1.5" width="${w - 2}" height="${h - 3}" rx="1.5" fill="#fff" stroke="#8e8e93"/><path d="M1 ${h / 2}H${w - 1}M${w / 2} 1.5V${h - 1.5}" stroke="#8e8e93" stroke-width=".8"/>`;
  const cls = classes(l);
  if (s.type === "heatmap") {
    const cs = rampN(s.ramp || "Heat", 5);
    return `<defs><radialGradient id="hm${l.id}">${cs.reverse().map((c, i) => `<stop offset="${i / 4}" stop-color="${c}" stop-opacity="${1 - i * 0.2}"/>`).join("")}</radialGradient></defs><ellipse cx="${w / 2}" cy="${h / 2}" rx="${w / 2}" ry="${h / 2}" fill="url(#hm${l.id})"/>`;
  }
  if ((s.type === "categorized" || s.type === "graduated") && cls.length > 1) {
    // a few class patches side by side
    const n = Math.min(3, cls.length), cw = w / n;
    return cls.slice(0, n).map((c, i) => `<g transform="translate(${i * cw} 0)">${patchSVG(l.geometry!, { ...classSymbol(l, c), radius: Math.min(s.radius ?? 5, 3.2) }, cw, h, `${l.id}${i}`, 0.7)}</g>`).join("");
  }
  return patchSVG(l.geometry!, { ...s, radius: Math.min(s.radius ?? 5, 6) }, w, h, `l${l.id}`, 0.9);
}

// ------------------------------------------------------------ map images
/** Marker image for MapLibre: the shape drawn at 2x, centered in a square. */
export function markerImage(shape: string, fill: string, stroke: string, sw: number): ImageData {
  const R = 16, pr = 2, pad = Math.ceil(sw) + 2, size = (R + pad) * 2 * pr;
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d")!;
  g.scale(pr, pr);
  const mid = R + pad;
  const p = new Path2D(markerPath(shape, mid, shape === "pin" ? mid - R * 0.15 : mid, shape === "pin" ? R * 0.8 : R));
  g.fillStyle = fill; g.fill(p);
  if (sw > 0) { g.lineWidth = sw; g.strokeStyle = stroke; g.lineJoin = "round"; g.stroke(p); }
  return g.getImageData(0, 0, size, size);
}
export const MARKER_BASE = 16; // radius of the drawn marker in CSS px

export function patternImage(kind: string, color: string): ImageData {
  const n = 16, pr = 2, c = document.createElement("canvas");
  c.width = c.height = n * pr;
  const g = c.getContext("2d")!;
  g.scale(pr, pr);
  g.strokeStyle = color; g.fillStyle = color; g.lineWidth = 1.1;
  if (kind === "dots") { for (const [x, y] of [[4, 4], [12, 12]]) { g.beginPath(); g.arc(x, y, 1.3, 0, Math.PI * 2); g.fill(); } }
  else {
    const d = patternLines(kind, -n, -n, n * 3, n * 3, 8);
    g.stroke(new Path2D(d));
  }
  return g.getImageData(0, 0, n * pr, n * pr);
}

export function arrowImage(color: string): ImageData {
  const pr = 2, w = 14, h = 12, c = document.createElement("canvas");
  c.width = w * pr; c.height = h * pr;
  const g = c.getContext("2d")!;
  g.scale(pr, pr);
  g.strokeStyle = color; g.lineWidth = 2; g.lineCap = "round"; g.lineJoin = "round";
  g.beginPath(); g.moveTo(4, 2); g.lineTo(10, 6); g.lineTo(4, 10); g.stroke();
  return g.getImageData(0, 0, w * pr, h * pr);
}
