// SPDX-License-Identifier: Apache-2.0
// Segment construction while sketching a line or polygon, like a CAD or survey sketch toolbar:
// straight lines, right-angle lines, three-point arcs, tangent curves, and lines typed by direction and distance.
// Curves are stored as dense vertices; each segment remembers how many it added, so undo takes back a whole curve,
// and its dimensions, for the readout.
import { frame, type Frame } from "./cogoframe";
import { fmtDMS, fmtQuadrant } from "./cogo";

export type SegKind = "line" | "right" | "arc" | "tangent";
export type Seg = { kind: SegKind | "typed"; n: number };
export const SEG_TOOLS: [SegKind, string, string, string][] = [
  ["line", "Line", "Straight segments: click each vertex (L)", "line"],
  ["right", "Right angle", "A segment square to the last one (R)", "rightangle"],
  ["arc", "Arc", "A circular arc: click a point on it, then its end (A)", "arc"],
  ["tangent", "Tangent curve", "A curve that leaves along the last segment and ends where you click (T)", "tangent"],
];

const D = Math.PI / 180;
const az = (a: number[], b: number[]) => ((Math.atan2(b[0] - a[0], b[1] - a[1]) / D) + 360) % 360;

/** Points along an arc from a to b around centre c, turning the shorter (or given) way; a excluded, b included. */
function arcPts(c: number[], a: number[], b: number[], ccw: boolean, steps?: number) {
  const r = Math.hypot(a[0] - c[0], a[1] - c[1]);
  const t0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
  let t1 = Math.atan2(b[1] - c[1], b[0] - c[0]);
  let d = t1 - t0;
  if (ccw) { while (d <= 0) d += 2 * Math.PI; } else { while (d >= 0) d -= 2 * Math.PI; }
  const n = steps || Math.max(6, Math.min(180, Math.ceil(Math.abs(d) / (2 * D))));
  return { pts: Array.from({ length: n }, (_, i) => [c[0] + r * Math.cos(t0 + (d * (i + 1)) / n), c[1] + r * Math.sin(t0 + (d * (i + 1)) / n)]), r, delta: Math.abs(d) / D };
}

/** The circle through three points (plane), or null when they're in a line. */
function circle3(a: number[], b: number[], c: number[]) {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-12) return null;
  const s = (p: number[]) => p[0] * p[0] + p[1] * p[1];
  return [(s(a) * (b[1] - c[1]) + s(b) * (c[1] - a[1]) + s(c) * (a[1] - b[1])) / d, (s(a) * (c[0] - b[0]) + s(b) * (a[0] - c[0]) + s(c) * (b[0] - a[0])) / d];
}

/** The direction the sketch is heading at its last vertex (plane azimuth), from its last segment. */
function heading(xy: number[][]): number | null {
  for (let i = xy.length - 1; i > 0; i--) if (Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]) > 1e-9) return az(xy[i - 1], xy[i]);
  return null;
}

/**
 * What a click (or the pointer, for the preview) adds with this segment tool: the new vertices in lon/lat,
 * or { through } when an arc still needs its end point. `pts` are the sketch's vertices so far.
 */
export function construct(kind: SegKind, pts: number[][], click: number[], through: number[] | null): { add: number[][] } | { through: number[] } | { error: string } {
  if (!pts.length) return { add: [click] };
  const f = frame(pts[0]);
  const xy = pts.map(f.to), p = f.to(click), last = xy[xy.length - 1];
  if (kind === "line") return { add: [click] };
  if (kind === "right") {
    const h = heading(xy);
    if (h == null) return { error: "Draw a segment first: a right angle is square to the last one" };
    // the point on the perpendicular through the last vertex nearest the click
    const n = [Math.cos(h * D), -Math.sin(h * D)]; // unit normal (east-north) to the heading
    const t = (p[0] - last[0]) * n[0] + (p[1] - last[1]) * n[1];
    if (Math.abs(t) < 1e-9) return { error: "Click to one side of the last segment" };
    return { add: [f.from([last[0] + t * n[0], last[1] + t * n[1]])] };
  }
  if (kind === "tangent") {
    const h = heading(xy);
    if (h == null) return { error: "Draw a segment first: a tangent curve follows on from one" };
    const chord = Math.hypot(p[0] - last[0], p[1] - last[1]);
    if (chord < 1e-9) return { error: "Click somewhere else" };
    let th = az(last, p) - h; th = ((th + 540) % 360) - 180;
    if (Math.abs(th) < 0.2) return { add: [click] }; // straight ahead
    if (Math.abs(th) > 179) return { error: "That point is behind the last segment" };
    const R = chord / (2 * Math.sin(Math.abs(th) * D));
    const side = th > 0 ? 1 : -1; // right turn (clockwise) when th > 0
    const nrm = [side * Math.cos(h * D), -side * Math.sin(h * D)]; // towards the centre
    const c = [last[0] + R * nrm[0], last[1] + R * nrm[1]];
    return { add: arcPts(c, last, p, side < 0).pts.map(f.from) };
  }
  // three-point arc: the first click is a point on the arc, the second its end
  if (!through) return { through: click };
  const m = f.to(through);
  const c = circle3(last, m, p);
  if (!c) return { add: [through, click] };
  const cross = (m[0] - last[0]) * (p[1] - last[1]) - (m[1] - last[1]) * (p[0] - last[0]);
  return { add: arcPts(c, last, p, cross < 0 ? false : true).pts.map(f.from) };
}

/** A point at a bearing and distance (in the project's units) from the last vertex. */
export function byDirection(pts: number[][], bearingDeg: number, dist: number, k = 1): number[] {
  const f = frame(pts[0]);
  const o = f.to(pts[pts.length - 1]);
  const d = dist * k;
  return f.from([o[0] + d * Math.sin(bearingDeg * D), o[1] + d * Math.cos(bearingDeg * D)]);
}

export type SegInfo = { kind: Seg["kind"]; dir: string; dist: number; radius?: number; arc?: number; delta?: string; side?: "R" | "L" };
/**
 * The dimensions of each segment, in the frame's units: the chord's bearing and length, plus radius, arc length
 * and delta for curves. `segs` describe the vertices after the first, in order.
 */
export function describe(pts: number[][], segs: Seg[]): { f: Frame; rows: SegInfo[] } {
  const f = frame(pts[0] || null);
  const xy = pts.map(f.to);
  const rows: SegInfo[] = [];
  let end = 0; // the vertex this segment starts from
  for (const s of segs) {
    const run = xy.slice(end, end + s.n + 1);
    end += s.n;
    if (run.length < 2) continue;
    const a = run[0], b = run[run.length - 1];
    const chord = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (run.length > 2 && (s.kind === "arc" || s.kind === "tangent")) {
      // a dense arc of N steps: the first and last chords differ by delta·(N-1)/N
      const N = run.length - 1;
      // summed step by step, so arcs past a half circle come out right
      let turn = 0;
      for (let j = 2; j <= N; j++) { let t = az(run[j - 1], run[j]) - az(run[j - 2], run[j - 1]); t = ((t + 540) % 360) - 180; turn += t; }
      const delta = (Math.abs(turn) * N) / (N - 1);
      const R = chord / (2 * Math.sin((delta * D) / 2));
      rows.push({ kind: s.kind, dir: fmtQuadrant(az(a, b)), dist: chord, radius: R, arc: R * delta * D, delta: fmtDMS(delta), side: turn > 0 ? "R" : "L" });
    } else rows.push({ kind: s.kind, dir: fmtQuadrant(az(a, b)), dist: chord });
  }
  return { f, rows };
}
