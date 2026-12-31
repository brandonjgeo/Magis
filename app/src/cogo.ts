// SPDX-License-Identifier: Apache-2.0
// Coordinate geometry (COGO): lines by direction and distance, circular curves and traverses, computed in the project's
// coordinate system (grid bearings and distances), with the closure report and a compass-rule adjustment.

export type Course =
  // a line; with defl, the bearing field is a deflection from the course before (R 30-00-00, 30 L, or -30 for left)
  | { kind: "line"; bearing: string; dist: number; defl?: boolean }
  // a circular curve: radius, and either the arc length or the central angle (delta); turning left or right;
  // tangent to the course before it unless a chord bearing is given
  | { kind: "curve"; radius: number; by: "arc" | "delta" | "chord" | "tangent"; value: string; side: "R" | "L"; chord?: string; bt?: "chord" | "tangent" | "radial" };

const D = Math.PI / 180;

/** Degrees from "123.5", "123-30-15", "123°30'15\"", "123 30 15". */
export function parseAngle(s: string): number | null {
  const t = String(s).trim().replace(/[°º'′"″dms]/gi, " ").replace(/-/g, " ").trim();
  if (!t) return null;
  const p = t.split(/\s+/).map(Number);
  if (p.some((x) => !isFinite(x))) return null;
  return (p[0] || 0) + (p[1] || 0) / 60 + (p[2] || 0) / 3600;
}

/** An azimuth (degrees clockwise from north) from a quadrant bearing (N 45-30-15 E) or an azimuth (123.5 or 123-30-15). */
export function parseBearing(s: string): number | null {
  const t = String(s).trim().toUpperCase().replace(/\s+/g, " ");
  const q = t.match(/^([NS])\s*(.+?)\s*([EW])$/);
  if (q) {
    const a = parseAngle(q[2]);
    if (a == null || a > 90) return null;
    const [ns, ew] = [q[1], q[3]];
    return ns === "N" ? (ew === "E" ? a : 360 - a) : ew === "E" ? 180 - a : 180 + a;
  }
  const a = parseAngle(t);
  return a == null ? null : ((a % 360) + 360) % 360;
}

export function fmtDMS(deg: number) {
  let d = Math.floor(deg), m = Math.floor((deg - d) * 60), s = Math.round(((deg - d) * 60 - m) * 60);
  if (s === 60) { s = 0; m++; }
  if (m === 60) { m = 0; d++; }
  return `${d}°${String(m).padStart(2, "0")}'${String(s).padStart(2, "0")}"`;
}
export function fmtQuadrant(az: number) {
  az = ((az % 360) + 360) % 360;
  const [a, b, c] = az <= 90 ? ["N", az, "E"] : az <= 180 ? ["S", 180 - az, "E"] : az <= 270 ? ["S", az - 180, "W"] : ["N", 360 - az, "W"];
  return `${a} ${fmtDMS(b as number)} ${c}`;
}

const step = (p: number[], az: number, d: number) => [p[0] + d * Math.sin(az * D), p[1] + d * Math.cos(az * D)];
const azOf = (a: number[], b: number[]) => ((Math.atan2(b[0] - a[0], b[1] - a[1]) / D) + 360) % 360;

/** One course as run: its points, and the dimensions COGO fields record (in project units; chordAz is the chord's azimuth). */
export type Leg = { pts: number[][]; length: number; azIn: number; azOut: number; label: string; kind: "line" | "curve"; chordAz: number; radius?: number; delta?: number; side?: "R" | "L" };
export type Result = {
  legs: Leg[]; pts: number[][]; corners: number[][]; length: number;
  misclose: number; miscloseAz: number; precision: number | null; area: number; error?: string;
};

/** Run the courses from start (project coordinates). `k` converts the distances typed into project units. */
export function compute(start: number[], courses: Course[], k = 1, opts: { close?: boolean; adjust?: boolean } = {}): Result {
  const legs: Leg[] = [];
  let p = start, az = 0, error: string | undefined;
  courses.forEach((c, i) => {
    if (error) return;
    if (c.kind === "line") {
      let a: number | null;
      if (c.defl) {
        if (!legs.length) { error = `Course ${i + 1}: a deflection needs a course before it`; return; }
        const t = String(c.bearing).trim().toUpperCase();
        const left = /^-|^L|L$/.test(t);
        const v = parseAngle(t.replace(/^[-+]|^[LR]\s*|\s*[LR]$/g, ""));
        a = v == null ? null : (((az + (left ? -v : v)) % 360) + 360) % 360;
      } else a = parseBearing(c.bearing);
      const d = Number(c.dist) * k;
      if (a == null) { error = `Course ${i + 1}: "${c.bearing}" is not a bearing (N 45-30-15 E, or an azimuth such as 123.5)`; return; }
      if (!(d > 0)) { error = `Course ${i + 1}: the distance must be more than zero`; return; }
      const q = step(p, a, d);
      legs.push({ pts: [p, q], length: d, azIn: a, azOut: a, label: `${fmtQuadrant(a)} ${c.dist}`, kind: "line", chordAz: a });
      p = q; az = a;
      return;
    }
    const R = Number(c.radius) * k, s = c.side === "L" ? -1 : 1;
    if (!(R > 0)) { error = `Course ${i + 1}: the radius must be more than zero`; return; }
    let delta: number | null;
    if (c.by === "delta") delta = parseAngle(c.value);
    else if (c.by === "tangent") { const t = Number(c.value) * k; delta = t > 0 ? (2 * Math.atan(t / R)) / D : null; }
    else if (c.by === "chord") { const ch = Number(c.value) * k; delta = ch > 0 && ch <= 2 * R ? (2 * Math.asin(ch / (2 * R))) / D : null; }
    else { const L = Number(c.value) * k; delta = L > 0 ? (L / R) / D : null; }
    if (delta == null || !(delta > 0) || delta >= 360) { error = `Course ${i + 1}: give an arc length, chord or delta that fits the radius`; return; }
    let tin: number;
    if (c.chord && c.chord.trim()) {
      const cb = parseBearing(c.chord);
      if (cb == null) { error = `Course ${i + 1}: "${c.chord}" is not a bearing`; return; }
      // the bearing given is the chord's (default), the tangent at the start, or the radial from the start to the centre
      tin = c.bt === "tangent" ? cb : c.bt === "radial" ? cb - s * 90 : cb - (s * delta) / 2;
    } else {
      if (!legs.length) { error = `Course ${i + 1}: a curve that starts the traverse needs a chord bearing`; return; }
      tin = az;
    }
    const center = step(p, tin + s * 90, R);
    const a0 = tin + s * 90 + 180;
    const n = Math.max(8, Math.ceil(delta / 2));
    const pts = Array.from({ length: n + 1 }, (_, j) => step(center, a0 + (s * delta! * j) / n, R));
    pts[0] = p;
    legs.push({ pts, length: R * delta * D, azIn: tin, azOut: tin + s * delta, label: `Curve ${c.side === "L" ? "left" : "right"} R ${c.radius}, Δ ${fmtDMS(delta)}, arc ${(R * delta * D / k).toFixed(2)}` , kind: "curve", chordAz: (((tin + (s * delta) / 2) % 360) + 360) % 360, radius: R, delta, side: c.side });
    p = pts[n]; az = (((tin + s * delta) % 360) + 360) % 360;
  });
  const empty = { legs, pts: [start], corners: [start], length: 0, misclose: 0, miscloseAz: 0, precision: null, area: 0, error };
  if (error || !legs.length) return empty;
  let pts = [start, ...legs.flatMap((l) => l.pts.slice(1))];
  const corners = [start, ...legs.map((l) => l.pts[l.pts.length - 1])];
  const length = legs.reduce((s, l) => s + l.length, 0);
  const end = pts[pts.length - 1];
  const ex = end[0] - start[0], ey = end[1] - start[1];
  const misclose = Math.hypot(ex, ey);
  const r: Result = { legs, pts, corners, length, misclose, miscloseAz: misclose ? azOf(end, start) : 0, precision: misclose > 1e-9 ? length / misclose : null, area: 0 };
  if (opts.close && opts.adjust && misclose > 0) {
    // compass (Bowditch) rule: each point moves back by its share of the distance travelled
    let run = 0;
    const adj = [start];
    for (let i = 1; i < pts.length; i++) {
      run += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      const f = run / length;
      adj.push([pts[i][0] - ex * f, pts[i][1] - ey * f]);
    }
    const map = new Map(pts.map((q, i) => [q, adj[i]]));
    r.corners = corners.map((q) => map.get(q) || q);
    pts = adj;
    r.pts = pts;
  }
  if (opts.close) {
    const ring = pts;
    let a = 0;
    for (let i = 0; i < ring.length; i++) { const [x1, y1] = ring[i], [x2, y2] = ring[(i + 1) % ring.length]; a += x1 * y2 - x2 * y1; }
    r.area = Math.abs(a) / 2;
  }
  return r;
}

/**
 * Courses from pasted text, one per line:
 *   N 45-30-15 E 120.50        a line (or "L N45-30-15E 120.5", or an azimuth: "123.5 80")
 *   C R 200 L 50 Right         a curve: radius 200, arc length 50, turning right (A for arc, D for delta, CH for chord)
 *   C R 200 D 30-00-00 L CB N 10 E   ...with a chord bearing
 */
export function parseCourses(text: string): { courses: Course[]; bad: string[] } {
  const courses: Course[] = [], bad: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const t = raw.trim().replace(/,/g, " ");
    if (!t || t.startsWith("#")) continue;
    const c = t.toUpperCase().match(/^C(?:URVE)?\s+R\s*=?\s*([\d.]+)\s+(A|L|ARC|D|DELTA|CH|CHORD)\s*=?\s*([\d.°'"\- ]+?)\s+(RIGHT|LEFT|R|L)\b(?:\s+CB\s+(.+))?$/);
    if (c) {
      const by = /^D/.test(c[2]) ? "delta" : /^CH/.test(c[2]) ? "chord" : "arc";
      courses.push({ kind: "curve", radius: Number(c[1]), by, value: c[3].trim(), side: c[4].startsWith("L") ? "L" : "R", chord: c[5]?.trim() });
      continue;
    }
    const l = t.replace(/^L(?:INE)?\s+/i, "").match(/^(.+?)\s+([\d.]+)\s*(?:FT|FEET|M|METERS)?$/i);
    if (l && parseBearing(l[1]) != null) { courses.push({ kind: "line", bearing: l[1].trim(), dist: Number(l[2]) }); continue; }
    bad.push(raw);
  }
  return { courses, bad };
}

export type TraverseFile = { courses: Course[]; start: number[] | null; end: number[] | null; close: boolean; bad: string[]; notes: string[] };

/**
 * A traverse text file, as survey and COGO programs save them: one command per line.
 *   SP x y                 start point (the point of beginning) · EP [x y] end point (EP alone, or at the start: closed)
 *   DT QB|NA|SA|PA         direction type: quadrant bearing, north azimuth, south azimuth, polar angle (counterclockwise from east)
 *   DU DMS|DD|GON|RAD      direction units
 *   AD dir dist            a line by direction and distance · DD defl dist: by deflection from the line before (R/L, or -)
 *   TC p v p v side        a curve tangent to the course before: two of R radius, A arc, C chord, D delta, T tangent length; side R or L
 *   NC p v p v dir side    a non-tangent curve: as TC plus a direction (chord by default; prefix TB tangent, RB radial to the centre)
 * Blank lines and comments (#, //, ;, REM) are skipped; anything else that reads as a course in the paste format is used too.
 */
export function parseTraverseFile(text: string): TraverseFile {
  const out: TraverseFile = { courses: [], start: null, end: null, close: false, bad: [], notes: [] };
  let dt = "QB", du = "DMS";
  const nums = (s: string[]) => s.map(Number).filter((v) => isFinite(v));
  const toDeg = (s: string): number | null => {
    if (du === "DMS") return parseAngle(s);
    const v = Number(s.replace(/[°]/g, ""));
    if (!isFinite(v)) return parseAngle(s);
    return du === "GON" ? v * 0.9 : du === "RAD" ? (v * 180) / Math.PI : v;
  };
  // a direction in the file's type and units, as an azimuth string the solver reads
  const dir = (s: string): string | null => {
    const t = s.trim().toUpperCase();
    if (!t) return null;
    const q = t.match(/^([NS])\s*(.+?)\s*([EW])$/);
    if (q) { const a = toDeg(q[2]); return a == null ? null : `${q[1]} ${a} ${q[3]}`; }
    const a = toDeg(t);
    if (a == null) return null;
    const az = dt === "SA" ? a + 180 : dt === "PA" ? 90 - a : a;
    return String(((az % 360) + 360) % 360);
  };
  const lines = text.split(/\r?\n/);
  for (const raw of lines) {
    const t = raw.trim();
    if (!t || /^(#|\/\/|;|REM\b)/i.test(t)) continue;
    const w = t.replace(/,/g, " ").split(/\s+/);
    const cmd = w[0].toUpperCase();
    try {
      if (cmd === "DT") { dt = (w[1] || "QB").toUpperCase(); continue; }
      if (cmd === "DU") { du = (w[1] || "DMS").toUpperCase().replace("DEG", "DD"); continue; }
      if (cmd === "SP") { const n = nums(w.slice(1)); if (n.length >= 2) out.start = n.slice(0, 2); continue; }
      if (cmd === "EP") {
        const n = nums(w.slice(1));
        out.end = n.length >= 2 ? n.slice(0, 2) : null;
        out.close = !out.end || (!!out.start && Math.hypot(out.end[0] - out.start[0], out.end[1] - out.start[1]) < 1e-6);
        continue;
      }
      if (cmd === "AD" || cmd === "DD") {
        // the direction may be split by spaces (N 45 30 15 E): the distance is the last number
        const dist = Number(w[w.length - 1]);
        const d = w.slice(1, -1).join(" ");
        if (!isFinite(dist)) throw 0;
        if (cmd === "DD") {
          const left = /^-|L/i.test(d), v = toDeg(d.replace(/^[-+]|[LR]/gi, "").trim());
          if (v == null) throw 0;
          out.courses.push({ kind: "line", bearing: `${left ? "L" : "R"} ${v}`, dist, defl: true });
        } else {
          const b = dir(d);
          if (b == null) throw 0;
          out.courses.push({ kind: "line", bearing: b, dist });
        }
        continue;
      }
      if (cmd === "TC" || cmd === "NC") {
        const rest = w.slice(1);
        const side = (rest[rest.length - 1] || "").toUpperCase();
        if (side !== "R" && side !== "L") throw 0;
        const p: Record<string, number> = {};
        let i = 0;
        for (; i < rest.length - 1 && Object.keys(p).length < 2; i += 2) {
          const key = rest[i].toUpperCase(), v = rest[i + 1];
          if (!/^[RACDT]$/.test(key)) break;
          const val = key === "D" ? toDeg(v) : Number(v);
          if (val == null || !isFinite(val)) throw 0;
          p[key] = val;
        }
        let bt: "chord" | "tangent" | "radial" = "chord", bearing = "";
        if (cmd === "NC") {
          let b = rest.slice(i, -1);
          const pre = (b[0] || "").toUpperCase();
          if (["CB", "TB", "RB", "CH", "TA", "RA"].includes(pre)) { bt = pre[0] === "T" ? "tangent" : pre[0] === "R" ? "radial" : "chord"; b = b.slice(1); }
          const d = dir(b.join(" "));
          if (d == null) throw 0;
          bearing = d;
        }
        // to the solver's radius plus one of arc, chord, delta or tangent length
        let R = p.R;
        const rad = (deg: number) => (deg * Math.PI) / 180;
        if (!R && p.D) R = p.A ? p.A / rad(p.D) : p.C ? p.C / (2 * Math.sin(rad(p.D) / 2)) : p.T ? p.T / Math.tan(rad(p.D) / 2) : 0;
        if (!R) throw 0;
        const [by, value] = p.A ? ["arc", p.A] : p.D ? ["delta", p.D] : p.C ? ["chord", p.C] : p.T ? ["tangent", p.T] : [null, 0];
        if (!by) throw 0;
        out.courses.push({ kind: "curve", radius: R, by: by as any, value: String(value), side: side as "R" | "L", chord: bearing || undefined, bt });
        continue;
      }
      // the paste format (N 45-30-15 E 120.50, C R 200 A 50 R)
      const pc = parseCourses(t);
      if (pc.courses.length) { out.courses.push(...pc.courses); continue; }
      throw 0;
    } catch { out.bad.push(raw); }
  }
  if (out.start) out.notes.push(`The file starts at ${out.start[0]}, ${out.start[1]}`);
  return out;
}

/** The points of each leg in r.pts (which may be adjusted), so each course can be its own feature. */
export function legPoints(r: Result): number[][][] {
  const out: number[][][] = [];
  let i = 0;
  for (const l of r.legs) { const n = l.pts.length - 1; out.push(r.pts.slice(i, i + n + 1)); i += n; }
  return out;
}

/** A course from the last point and outgoing azimuth to a clicked point (project coordinates), rounded the way it would be typed:
 *  bearings to the second, lengths to 0.01 of the display unit. A tangent curve needs the azimuth it leaves along. */
export function courseTo(from: number[], to: number[], k: number, kind: "line" | "curve", tangentAz: number | null): Course | { error: string } {
  const dx = to[0] - from[0], dy = to[1] - from[1], c = Math.hypot(dx, dy);
  if (c < 1e-9) return { error: "Click somewhere other than the last point" };
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const az = ((Math.atan2(dx, dy) / D) + 360) % 360;
  if (kind === "line") return { kind: "line", bearing: fmtQuadrant(Math.round(az * 3600) / 3600), dist: r2(c / k) };
  if (tangentAz == null) return { error: "A tangent curve follows on from a course: draw a line first" };
  let th = az - tangentAz;
  th = ((th + 540) % 360) - 180; // the turn from the tangent to the chord, -180..180
  if (Math.abs(th) < 0.25) return { error: "That point is straight ahead: use a line" };
  if (Math.abs(th) > 179) return { error: "That point is behind the tangent" };
  const delta = 2 * Math.abs(th), R = c / (2 * Math.sin(Math.abs(th) * D));
  return { kind: "curve", radius: r2(R / k), by: "arc", value: String(r2((R * delta * D) / k)), side: th > 0 ? "R" : "L" };
}
