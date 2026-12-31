import proj4 from "proj4";

let toProject: ((ll: [number, number]) => [number, number]) | null = null;
let toLonLat: ((xy: [number, number]) => [number, number]) | null = null;
let unitLabel = "";

/** Use crs.info's answer: the project system for coordinates, and the body's radius for measuring. */
export function applyCrsInfo(ci: any) {
  R = ci?.radius || EARTH_R;
  setProjectCrs(ci?.proj4 ?? null, ci?.unit ?? "", ci?.lonlat || "EPSG:4326");
}

export function setProjectCrs(def: string | null, unit: string, from = "EPSG:4326") {
  if (!def) { toProject = toLonLat = null; unitLabel = ""; return; }
  try {
    const t = proj4(from, def);
    toProject = (ll) => t.forward(ll) as [number, number];
    toLonLat = (xy) => t.inverse(xy) as [number, number];
    unitLabel = /us survey/i.test(unit) ? "ftUS" : /foot|feet/i.test(unit) ? "ft" : /metre|meter/i.test(unit) ? "m" : /degree/i.test(unit) ? "°" : unit;
  } catch {
    toProject = toLonLat = null;
  }
}

export const projectXY = (lng: number, lat: number): [number, number] | null => (toProject ? toProject([lng, lat]) : null);
export const lonLat = (x: number, y: number): [number, number] | null => (toLonLat ? toLonLat([x, y]) : null);
export const crsUnit = () => unitLabel;

export const fmt = (n: number, d = 0) => n.toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d });

export const UNITS: Record<string, { short: string; perMeter: number; area: string; areaPerSqM: number }> = {
  feet: { short: "ft", perMeter: 3.280839895, area: "acres", areaPerSqM: 1 / 4046.8564224 },
  meters: { short: "m", perMeter: 1, area: "ha", areaPerSqM: 1 / 10000 },
  miles: { short: "mi", perMeter: 1 / 1609.344, area: "sq mi", areaPerSqM: 1 / 2589988.11 },
  kilometers: { short: "km", perMeter: 1 / 1000, area: "km²", areaPerSqM: 1 / 1e6 },
};
export const UNIT_ORDER = ["feet", "meters", "miles", "kilometers"];

// Area units: "auto" follows the distance unit (feet: acres, meters: hectares, ...)
export const AREAS: Record<string, { label: string; short: string; perSqM: number }> = {
  auto: { label: "Match distance units", short: "", perSqM: 0 },
  acres: { label: "Acres", short: "acres", perSqM: 1 / 4046.8564224 },
  hectares: { label: "Hectares", short: "ha", perSqM: 1 / 10000 },
  sqft: { label: "Square feet", short: "sq ft", perSqM: 10.7639104 },
  sqm: { label: "Square meters", short: "m²", perSqM: 1 },
  sqmi: { label: "Square miles", short: "sq mi", perSqM: 1 / 2589988.11 },
  sqkm: { label: "Square kilometers", short: "km²", perSqM: 1 / 1e6 },
};
/** Distance and area units together, for measure and sketch readouts. */
export function unitOf(units: string, areaUnits = "auto") {
  const u = UNITS[units] ?? UNITS.feet, a = AREAS[areaUnits];
  return a && a.perSqM ? { ...u, area: a.short, areaPerSqM: a.perSqM } : u;
}

/** A cursor position for the status bar: map units, decimal degrees or degrees, minutes and seconds. */
export function fmtLonLat(lng: number, lat: number, f: string) {
  if (f === "dms") {
    const d = (v: number, pos: string, neg: string) => {
      const a = Math.abs(v), deg = Math.floor(a), m = Math.floor((a - deg) * 60), s = ((a - deg) * 60 - m) * 60;
      return `${deg}°${String(m).padStart(2, "0")}′${s.toFixed(1).padStart(4, "0")}″${v < 0 ? neg : pos}`;
    };
    return `${d(lat, "N", "S")} ${d(lng, "E", "W")}`;
  }
  return `${fmt(lat, 5)}, ${fmt(lng, 5)}`;
}

// Ground meters per CSS pixel at a latitude and MapLibre zoom (512 px world tiles).
export const metersPerPixel = (lat: number, zoom: number) => (2 * Math.PI * R * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** zoom);

export function scaleText(lat: number, zoom: number, units: string) {
  const mpp = metersPerPixel(lat, zoom);
  const den = mpp * (96 / 0.0254); // a screen at 96 dpi
  const r = den > 10000 ? Math.round(den / 1000) * 1000 : den > 1000 ? Math.round(den / 100) * 100 : Math.round(den / 10) * 10;
  const u = UNITS[units] ?? UNITS.feet;
  const d = niceRound(mpp * 100 * u.perMeter); // about 100 px on screen
  return { ratio: `1:${fmt(r)}`, dist: `${fmt(d, d < 1 ? 2 : 0)} ${u.short}`, den };
}

export function niceRound(v: number) {
  if (v <= 0) return 0;
  const p = 10 ** Math.floor(Math.log10(v));
  const f = v / p;
  return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p;
}

const EARTH_R = 6371008.8;
let R = EARTH_R; // the radius of the body the map is on
export const bodyRadius = () => R;
export function haversine(a: number[], b: number[]) {
  const t = Math.PI / 180;
  const dLat = (b[1] - a[1]) * t, dLon = (b[0] - a[0]) * t;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * t) * Math.cos(b[1] * t) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
export function pathLength(pts: number[][]) {
  let d = 0;
  for (let i = 1; i < pts.length; i++) d += haversine(pts[i - 1], pts[i]);
  return d;
}
/** Initial bearing from a to b, in degrees clockwise from north (0–360). */
export function bearingDeg(a: number[], b: number[]) {
  const t = Math.PI / 180;
  const y = Math.sin((b[0] - a[0]) * t) * Math.cos(b[1] * t);
  const x = Math.cos(a[1] * t) * Math.sin(b[1] * t) - Math.sin(a[1] * t) * Math.cos(b[1] * t) * Math.cos((b[0] - a[0]) * t);
  return ((Math.atan2(y, x) / t) + 360) % 360;
}
/** A surveyor's quadrant bearing: N 45°30' E. */
export function quadrantBearing(az: number) {
  const q = az <= 90 ? ["N", az, "E"] : az <= 180 ? ["S", 180 - az, "E"] : az <= 270 ? ["S", az - 180, "W"] : ["N", 360 - az, "W"];
  const d = q[1] as number, deg = Math.floor(d), min = Math.round((d - deg) * 60);
  return `${q[0]} ${min === 60 ? deg + 1 : deg}°${String(min === 60 ? 0 : min).padStart(2, "0")}' ${q[2]}`;
}
/** The point a distance (m) from c along a bearing (degrees). */
export function destination(c: number[], dist: number, brg: number) {
  const t = Math.PI / 180, d = dist / R, b = brg * t, la = c[1] * t, lo = c[0] * t;
  const la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(b));
  const lo2 = lo + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(la2));
  return [lo2 / t, la2 / t];
}
/** A circle on the ground as a ring of points. */
export function circleRing(c: number[], r: number, n = 96) {
  return Array.from({ length: n }, (_, i) => destination(c, r, (360 * i) / n));
}
// Spherical polygon area in square meters.
export function ringArea(pts: number[][]) {
  if (pts.length < 3) return 0;
  const t = Math.PI / 180;
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length];
    s += (x2 - x1) * t * (2 + Math.sin(y1 * t) + Math.sin(y2 * t));
  }
  return Math.abs((s * R * R) / 2);
}

export function boundsOf(fc: any): [number, number, number, number] | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const walk = (c: any) => {
    if (typeof c[0] === "number") { x0 = Math.min(x0, c[0]); y0 = Math.min(y0, c[1]); x1 = Math.max(x1, c[0]); y1 = Math.max(y1, c[1]); }
    else for (const k of c) walk(k);
  };
  for (const f of fc.features || [fc]) if (f.geometry) walk(f.geometry.coordinates);
  return isFinite(x0) ? [x0, y0, x1, y1] : null;
}
