// Symbols shared with Magis desktop: the same style description draws the same way on the web.
// (Adapted from app/src/symbols.ts so a map published from the desktop keeps its look.)
export const ZERO = "#9aa0a6";
export const MARKERS = ["circle", "square", "triangle", "diamond", "pentagon", "hexagon", "star", "cross", "x", "pin"] as const;
export const DASHES: Record<string, number[] | null> = { solid: null, dash: [3, 2], dot: [0.6, 1.8], dashdot: [4, 2, 0.6, 2], long: [8, 3] };

export const RAMPS: Record<string, string[]> = {
  "Yellow to red": ["#ffffb2", "#fecc5c", "#fd8d3c", "#f03b20", "#bd0026"],
  Greens: ["#edf8e9", "#bae4b3", "#74c476", "#31a354", "#006d2c"],
  Blues: ["#eff3ff", "#bdd7e7", "#6baed6", "#3182bd", "#08519c"],
  Purples: ["#f2f0f7", "#cbc9e2", "#9e9ac8", "#756bb1", "#54278f"],
  Oranges: ["#feedde", "#fdbe85", "#fd8d3c", "#e6550d", "#a63603"],
  Grays: ["#f7f7f7", "#cccccc", "#969696", "#636363", "#252525"],
  Viridis: ["#440154", "#3b528b", "#21918c", "#5ec962", "#fde725"],
  Magma: ["#000004", "#51127c", "#b73779", "#fc8961", "#fcfdbf"],
  "Red to blue": ["#d7191c", "#fdae61", "#ffffbf", "#abd9e9", "#2c7bb6"],
  "Red to green": ["#d7191c", "#fdae61", "#ffffbf", "#a6d96a", "#1a9641"],
  Spectral: ["#9e0142", "#f46d43", "#fee08b", "#abdda4", "#3288bd"],
  Heat: ["#ffffcc", "#ffeda0", "#feb24c", "#f03b20", "#800026"],
};
export const PALETTES: Record<string, string[]> = {
  Bold: ["#e41a1c", "#377eb8", "#4daf4a", "#984ea3", "#ff7f00", "#ffd92f", "#a65628", "#f781bf", "#1b9e77", "#666666", "#66a61e", "#e6ab02"],
  Pastel: ["#ffd08a", "#9fd0f5", "#ffb3c7", "#cfeaa8", "#c7d7f5", "#ffe7a8", "#d7c3f5", "#f7c59f", "#a8e6cf", "#f5b7b1", "#bcd4e6", "#e6d3a3"],
  Cool: ["#0a84ff", "#30b0c7", "#5e5ce6", "#34c759", "#64d2ff", "#bf5af2", "#007aff", "#00c7be", "#5856d6", "#32ade6", "#af52de", "#30d158"],
  Earth: ["#8c510a", "#bf812d", "#dfc27d", "#80cdc1", "#35978f", "#01665e", "#c7a76c", "#7f6a4b", "#a6bddb", "#5a7d5a", "#d9b38c", "#6b8e23"],
};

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
export function hex(c: string): number[] {
  const s = c.replace("#", "");
  const f = s.length === 3 ? s.split("").map((x) => x + x).join("") : s;
  return [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16) || 0);
}

export function fmtNum(b: number) {
  if (b == null || !isFinite(b)) return "";
  const a = Math.abs(b);
  return b.toLocaleString(undefined, { maximumFractionDigits: a < 1 ? 3 : a < 10 ? 2 : a < 1000 ? 1 : 0 });
}

export type Cls = { label: string; color: string; size?: number; value?: string; min?: number };
export type StyledLayer = { geometry?: string | null; style?: any };

export function base(l: StyledLayer): string {
  const s = l.style || {};
  return (l.geometry === "line" ? s.stroke : s.fill) || s.fill || s.stroke || ZERO;
}

/** Legend classes of a vector style. */
export function classes(l: StyledLayer): Cls[] {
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
    return [1, 0.5, 0].map((t) => ({ label: fmtNum(lo + (hi - lo) * t), color: base(l), size: a + (b - a) * t }));
  }
  if (s.type === "heatmap") { const r = rampN(s.ramp || "Heat", 5); return [{ label: "Low", color: r[0] }, { label: "High", color: r[4] }]; }
  if (s.type === "cluster") return [{ label: "Clusters (count)", color: s.cluster_color || base(l), size: 9 }, { label: "Single features", color: base(l) }];
  return [];
}

export function classSymbol(l: StyledLayer, c?: Cls): any {
  const s = { ...(l.style || {}) };
  if (!c) return s;
  if (l.geometry === "line") s.stroke = c.color; else s.fill = c.color;
  if (c.size != null) { if (l.geometry === "line") s.width = c.size; else s.radius = c.size; }
  return s;
}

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
export const MARKER_BASE = 16;

export function patternImage(kind: string, color: string): ImageData {
  const n = 16, pr = 2, c = document.createElement("canvas");
  c.width = c.height = n * pr;
  const g = c.getContext("2d")!;
  g.scale(pr, pr);
  g.strokeStyle = color; g.fillStyle = color; g.lineWidth = 1.1;
  if (kind === "dots") { for (const [x, y] of [[4, 4], [12, 12]]) { g.beginPath(); g.arc(x, y, 1.3, 0, Math.PI * 2); g.fill(); } }
  else g.stroke(new Path2D(patternLines(kind, -n, -n, n * 3, n * 3, 8)));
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

const esc = (s: string) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

/** Legend patch (SVG inner markup) for a geometry and symbol. */
export function patchSVG(geom: string | null | undefined, s: any, w: number, h: number, id = "p"): string {
  const op = s.opacity ?? 1;
  if (geom === "point") {
    const r = Math.min(h / 2 - 0.5, Math.max(1.5, (s.radius ?? 5) * 0.9));
    return `<path d="${markerPath(s.marker && s.marker !== "image" ? s.marker : "circle", w / 2, h / 2, r)}" fill="${esc(s.fill || ZERO)}" fill-opacity="${op}" stroke="${esc(s.stroke || "#ffffff")}" stroke-width="${Math.min(2, s.stroke_width ?? 1.5)}"/>`;
  }
  if (geom === "line") {
    const lw = Math.min(h - 2, Math.max(0.8, s.width ?? 2));
    const d = `M${1 + lw / 2} ${h * 0.62}C${w * 0.35} ${h * 0.15} ${w * 0.6} ${h * 0.95} ${w - 1 - lw / 2} ${h * 0.38}`;
    const dash = DASHES[s.dash === true ? "dash" : s.dash || "solid"];
    return `<path d="${d}" fill="none" stroke="${esc(s.stroke || ZERO)}" stroke-opacity="${op}" stroke-width="${lw}" stroke-linecap="round"${dash ? ` stroke-dasharray="${dash.map((x) => x * lw).join(" ")}"` : ""}/>`;
  }
  const sw = Math.min(3, s.width ?? 1.2), x = sw / 2 + 0.5, ww = w - sw - 1, hh = h - sw - 1;
  let out = "";
  if (!s.no_fill) out += `<rect x="${x}" y="${x}" width="${ww}" height="${hh}" rx="2" fill="${esc(s.fill || ZERO)}" fill-opacity="${(s.fill_opacity ?? 0.6) * op}"/>`;
  if (s.pattern && s.pattern !== "none") out += `<clipPath id="${id}c"><rect x="${x}" y="${x}" width="${ww}" height="${hh}"/></clipPath><path clip-path="url(#${id}c)" d="${patternLines(s.pattern, x, x, ww, hh, 4)}" stroke="${esc(s.pattern_color || s.stroke || "#555")}" stroke-width=".8" fill="none"/>`;
  out += `<rect x="${x}" y="${x}" width="${ww}" height="${hh}" rx="2" fill="none" stroke="${esc(s.stroke || "rgba(0,0,0,.3)")}" stroke-width="${Math.max(0.6, sw)}"/>`;
  return out;
}
