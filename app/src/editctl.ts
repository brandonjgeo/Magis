// Editing state shared by the Edit pane and the map: the feature template, the sketch being drawn,
// the vertices being reshaped, snapping, and the geometry helpers behind them.
import { useSyncExternalStore } from "react";
import { pathLength, ringArea } from "./geo";
import type { Seg, SegKind } from "./segments";

export type Kind = "point" | "line" | "polygon";
export type Shape = "point" | "xy" | "line" | "polygon" | "rectangle" | "circle" | "freehand";
export type Purpose = "create" | "split";
/** segs: what added each vertex after the first (a curve adds many); through: an arc's middle point, waiting for its end; ghost: what the pointer would add. */
export type Sketch = { purpose: Purpose; shape: Shape; kind: Kind; layer: string; pts: number[][]; cursor: number[] | null; drawing?: boolean;
  segs?: Seg[]; through?: number[] | null; ghost?: number[][] | null };
export type Vertices = { layer: string; fid: number; geom: any; dirty: boolean };
export type Mod = null | "vertices" | "move" | "rotate" | "scale";
/** The modes where the selected features follow the mouse. */
export const DRAG_MODS: Mod[] = ["move", "rotate", "scale"];

export type EditState = {
  tab: "create" | "modify" | "cogo";
  cogo: "line" | "curve" | "traverse" | "point" | "inverse"; // the COGO tool
  cogoDraw: null | "line" | "curve"; // drawing a traverse by hand: what the next click adds
  seg: SegKind;                       // what the next click adds to a line or polygon sketch
  template: string | null;            // layer id new features go into
  shape: Shape;
  values: Record<string, Record<string, any>>; // attributes for new features, per layer
  sketch: Sketch | null;
  vertices: Vertices | null;
  mod: Mod;
  snap: boolean;
  snapEdges: boolean;
  snapHit: number[] | null;           // where the cursor snapped, for the marker
  moveGeoms: { layer: string; fid: number; geom: any }[] | null; // what Move drags
  moveFrom: number[] | null;
  moveTo: number[] | null;
  movePivot: number[] | null;          // what Rotate and Scale turn about (lon, lat): the middle of the features
  snapAngle: boolean;                  // Shift held: rotate in 15° steps
  busy: boolean;
};

let st: EditState = {
  tab: "create", cogo: "traverse", cogoDraw: null, seg: "line", template: null, shape: "polygon", values: {}, sketch: null, vertices: null, mod: null,
  snap: true, snapEdges: true, snapHit: null, moveGeoms: null, moveFrom: null, moveTo: null, movePivot: null, snapAngle: false, busy: false,
};
const subs = new Set<() => void>();
export const getEdit = () => st;
export function setEdit(p: Partial<EditState> | ((s: EditState) => Partial<EditState>)) {
  st = { ...st, ...(typeof p === "function" ? p(st) : p) };
  subs.forEach((f) => f());
}
/** Call f whenever the editing state changes. Returns the unsubscribe. */
export function onEdit(f: () => void) { subs.add(f); return () => { subs.delete(f); }; }
export function useEdit<T>(sel: (s: EditState) => T): T {
  return useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => sel(st));
}

export const SHAPES: Record<Kind, [Shape, string, string][]> = {
  point: [["point", "Point", "Click to place a point"], ["xy", "At XY", "Type the coordinates"]],
  line: [["line", "Line", "Click vertices, double-click or Enter to finish"], ["freehand", "Freehand", "Press and drag"], ["rectangle", "Rectangle", "Click two corners"], ["circle", "Circle", "Click the centre, then the edge"]],
  polygon: [["polygon", "Polygon", "Click vertices, double-click or Enter to finish"], ["rectangle", "Rectangle", "Click two corners"], ["circle", "Circle", "Click the centre, then the edge"], ["freehand", "Freehand", "Press and drag"]],
};

// ----------------------------------------------------------------- web mercator, for shapes drawn on screen
const R = 6378137;
export const toM = ([lon, lat]: number[]) => [(lon * Math.PI * R) / 180, R * Math.log(Math.tan(Math.PI / 4 + (Math.max(-85, Math.min(85, lat)) * Math.PI) / 360))];
export const fromM = ([x, y]: number[]) => [(x / R) * (180 / Math.PI), (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * (180 / Math.PI)];

function rect(a: number[], b: number[]) {
  return [a, [b[0], a[1]], b, [a[0], b[1]]];
}
function circle(c: number[], edge: number[], n = 72) {
  const cm = toM(c), em = toM(edge);
  const r = Math.hypot(em[0] - cm[0], em[1] - cm[1]);
  return Array.from({ length: n }, (_, i) => fromM([cm[0] + r * Math.cos((2 * Math.PI * i) / n), cm[1] + r * Math.sin((2 * Math.PI * i) / n)]));
}

/** The vertices a sketch describes so far, with the cursor as the next one. */
export function sketchPoints(s: Sketch, withCursor = true): number[][] {
  const pts = withCursor && s.ghost?.length && !s.drawing ? [...s.pts, ...s.ghost] : withCursor && s.cursor && !s.drawing ? [...s.pts, s.cursor] : s.pts;
  if ((s.shape === "rectangle" || s.shape === "circle") && pts.length >= 2) return s.shape === "rectangle" ? rect(pts[0], pts[1]) : circle(pts[0], pts[1]);
  return pts;
}

/** Whether the sketch is complete enough to finish. */
export function canFinish(s: Sketch): boolean {
  const n = s.pts.length;
  if (s.shape === "point" || s.shape === "xy") return n >= 1;
  if (s.shape === "rectangle" || s.shape === "circle") return n >= 2;
  if (s.purpose === "split") return n >= 2;
  return s.kind === "polygon" ? n >= 3 : n >= 2;
}

/** The finished geometry, as GeoJSON in lon/lat. */
export function sketchGeometry(s: Sketch, withCursor = false): any | null {
  const pts = sketchPoints(s, withCursor);
  if (!pts.length) return null;
  if (s.kind === "point") return { type: "Point", coordinates: pts[0] };
  const closed = s.shape === "rectangle" || s.shape === "circle";
  if (s.kind === "line" || s.purpose === "split") {
    if (pts.length < 2) return null;
    return { type: "LineString", coordinates: closed ? [...pts, pts[0]] : pts };
  }
  if (pts.length < 3) return pts.length === 2 ? { type: "LineString", coordinates: pts } : null;
  return { type: "Polygon", coordinates: [[...pts, pts[0]]] };
}

/** Length and area of a sketch, for the readout. */
export function sketchMeasure(s: Sketch): { length: number; area: number } {
  const pts = sketchPoints(s, true);
  const closed = s.kind === "polygon" || s.shape === "rectangle" || s.shape === "circle";
  return { length: pathLength(closed && pts.length > 2 ? [...pts, pts[0]] : pts), area: s.kind === "polygon" && pts.length > 2 ? ringArea(pts) : 0 };
}

// --------------------------------------------------------- vertex paths of any geometry (parts and holes kept)
export type Path = { coords: number[][]; closed: boolean };

/** Every editable run of vertices: points, line parts, and polygon rings (outer and holes) without the closing vertex. */
export function pathsOf(g: any): Path[] {
  if (!g) return [];
  const ring = (r: number[][]) => ({ coords: r.slice(0, -1), closed: true });
  switch (g.type) {
    case "Point": return [{ coords: [g.coordinates], closed: false }];
    case "MultiPoint": return g.coordinates.map((c: number[]) => ({ coords: [c], closed: false }));
    case "LineString": return [{ coords: g.coordinates, closed: false }];
    case "MultiLineString": return g.coordinates.map((c: number[][]) => ({ coords: c, closed: false }));
    case "Polygon": return g.coordinates.map(ring);
    case "MultiPolygon": return g.coordinates.flatMap((p: number[][][]) => p.map(ring));
    default: return [];
  }
}

/** The geometry with its paths replaced, in the same structure. */
export function withPaths(g: any, paths: Path[]): any {
  let i = 0;
  const next = () => paths[i++].coords;
  const ring = () => { const c = next(); return [...c, c[0]]; };
  switch (g.type) {
    case "Point": return { type: "Point", coordinates: next()[0] };
    case "MultiPoint": return { type: "MultiPoint", coordinates: g.coordinates.map(() => next()[0]) };
    case "LineString": return { type: "LineString", coordinates: next() };
    case "MultiLineString": return { type: "MultiLineString", coordinates: g.coordinates.map(() => next()) };
    case "Polygon": return { type: "Polygon", coordinates: g.coordinates.map(() => ring()) };
    case "MultiPolygon": return { type: "MultiPolygon", coordinates: g.coordinates.map((p: any[]) => p.map(() => ring())) };
    default: return g;
  }
}

/** Minimum vertices a path keeps: 1 for points, 2 for lines, 3 for rings. */
export const minVerts = (p: Path, isPoint: boolean) => (isPoint ? 1 : p.closed ? 3 : 2);

export function translate(g: any, dx: number, dy: number): any {
  const mv = (c: number[]) => { const m = toM(c); return fromM([m[0] + dx, m[1] + dy]); };
  const walk = (x: any): any => (typeof x[0] === "number" ? mv(x) : x.map(walk));
  return { ...g, coordinates: walk(g.coordinates) };
}

/** Rotate (radians, counterclockwise) and scale a geometry about a pivot, in Web Mercator so it looks right on the map. */
export function affine(g: any, pivot: number[], angle: number, k: number): any {
  const p = toM(pivot), cos = Math.cos(angle) * k, sin = Math.sin(angle) * k;
  const mv = (c: number[]) => { const m = toM(c), x = m[0] - p[0], y = m[1] - p[1]; return fromM([p[0] + x * cos - y * sin, p[1] + x * sin + y * cos]); };
  const walk = (x: any): any => (typeof x[0] === "number" ? mv(x) : x.map(walk));
  return { ...g, coordinates: walk(g.coordinates) };
}

/** The middle of the features' extent, as lon, lat. */
export function middleOf(geoms: any[]): number[] | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const walk = (c: any) => { if (typeof c[0] === "number") { const m = toM(c); x0 = Math.min(x0, m[0]); y0 = Math.min(y0, m[1]); x1 = Math.max(x1, m[0]); y1 = Math.max(y1, m[1]); } else c.forEach(walk); };
  geoms.forEach((g) => g?.coordinates && walk(g.coordinates));
  return isFinite(x0) ? fromM([(x0 + x1) / 2, (y0 + y1) / 2]) : null;
}

/** What the current drag does: the angle (radians, counterclockwise) and scale factor about the pivot. */
export function dragTransform(s: EditState): { dx: number; dy: number; angle: number; k: number } {
  const none = { dx: 0, dy: 0, angle: 0, k: 1 };
  if (!s.moveFrom || !s.moveTo) return none;
  const a = toM(s.moveFrom), b = toM(s.moveTo);
  if (s.mod === "move") return { ...none, dx: b[0] - a[0], dy: b[1] - a[1] };
  if (!s.movePivot) return none;
  const p = toM(s.movePivot);
  if (s.mod === "rotate") {
    let ang = Math.atan2(b[1] - p[1], b[0] - p[0]) - Math.atan2(a[1] - p[1], a[0] - p[0]);
    ang = Math.atan2(Math.sin(ang), Math.cos(ang));
    if (s.snapAngle) ang = Math.round(ang / (Math.PI / 12)) * (Math.PI / 12);
    return { ...none, angle: ang };
  }
  const da = Math.hypot(a[0] - p[0], a[1] - p[1]), db = Math.hypot(b[0] - p[0], b[1] - p[1]);
  return { ...none, k: da > 0 ? Math.max(0.01, db / da) : 1 };
}

/** Where a feature is drawn while it is being dragged. */
export function dragged(s: EditState, g: any): any {
  const t = dragTransform(s);
  if (s.mod === "move") return translate(g, t.dx, t.dy);
  return s.movePivot ? affine(g, s.movePivot, t.angle, t.k) : g;
}

// ---------------------------------------------------------------------------- snapping
type Px = { x: number; y: number };
const d2 = (a: Px, b: Px) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;

/** Snap a screen point to the nearest vertex (or edge) of visible features and the sketch itself, within tol pixels. */
export function snapAt(map: any, layerIds: string[], p: Px, extra: number[][] = [], tol = 10): number[] | null {
  const best = { d: tol * tol, ll: null as number[] | null, edge: false };
  const consider = (c: number[], edge = false) => {
    const q = map.project(c as [number, number]);
    const d = d2(q, p);
    // a vertex wins over an edge at the same distance
    if (d < best.d || (best.edge && !edge && d <= best.d * 1.5)) { best.d = d; best.ll = c; best.edge = edge; }
  };
  const segs: [number[], number[]][] = [];
  const walk = (x: any, closed: boolean) => {
    if (typeof x[0] === "number") { consider(x); return; }
    if (typeof x[0][0] === "number") {
      x.forEach((c: number[]) => consider(c));
      for (let i = 0; i + 1 < x.length; i++) segs.push([x[i], x[i + 1]]);
      if (closed && x.length > 2) segs.push([x[x.length - 1], x[0]]);
      return;
    }
    x.forEach((y: any) => walk(y, closed));
  };
  if (layerIds.length) {
    const fs = map.queryRenderedFeatures([[p.x - tol, p.y - tol], [p.x + tol, p.y + tol]], { layers: layerIds });
    for (const f of fs.slice(0, 60)) if (f.geometry && "coordinates" in f.geometry) walk((f.geometry as any).coordinates, false);
  }
  if (extra.length) walk(extra, false);
  if (best.ll) return best.ll;
  if (!getEdit().snapEdges) return null;
  for (const [a, b] of segs) {
    const pa = map.project(a), pb = map.project(b);
    const vx = pb.x - pa.x, vy = pb.y - pa.y, L = vx * vx + vy * vy;
    if (!L) continue;
    const t = Math.max(0, Math.min(1, ((p.x - pa.x) * vx + (p.y - pa.y) * vy) / L));
    const q = { x: pa.x + t * vx, y: pa.y + t * vy };
    const d = d2(q, p);
    if (d < best.d) { best.d = d; best.ll = map.unproject([q.x, q.y]).toArray(); best.edge = true; }
  }
  return best.ll;
}

/** Sources Magis can write features to in place. */
export const writable = (source: string) => /\.(gpkg|gdb|shp|geojson|json|sqlite|db)$/i.test(source.split("|")[0]) || /^(PG|MSSQL):/.test(source);
