// Shared handle on the main map, and small helpers the panes use.
import type maplibregl from "maplibre-gl";
import { call } from "./engine";
import type { MapSync } from "./mapsync";
import { get, isShown, toast } from "./store";
import { insets } from "./dock";
import { onBus, panelWindow, post } from "./bus";

// a panel window has no map: it keeps the main map's bounds, as the main window reports them
let mainBounds: number[] | null = null;
if (panelWindow()) onBus((m) => { if (m.t === "view" && m.bounds) mainBounds = m.bounds; });
/** The map's current bounds, west, south, east, north: this window's map, or the main window's. */
export function mapBounds(): number[] | null {
  const m = ctl.map;
  if (!m) return mainBounds;
  const b = m.getBounds();
  return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
}

export const ctl: { map: maplibregl.Map | null; sync: MapSync | null } = { map: null, sync: null };

type ViewInfo = { lng: number; lat: number; zoom: number; bearing: number; pitch: number; cursor: [number, number] | null };
const viewSubs = new Set<(v: ViewInfo) => void>();
let view: ViewInfo = { lng: 0, lat: 0, zoom: 0, bearing: 0, pitch: 0, cursor: null };
export const onView = (f: (v: ViewInfo) => void) => { viewSubs.add(f); f(view); return () => { viewSubs.delete(f); }; };
export function pushView(p: Partial<ViewInfo>) {
  view = { ...view, ...p };
  viewSubs.forEach((f) => f(view));
}
export const currentView = () => view;

export function fitBounds(b: number[] | null | undefined, opts: { padding?: number; maxZoom?: number } = {}) {
  const m = ctl.map;
  if (!b || b.length < 4 || !b.every(isFinite)) return;
  if (!m) { if (panelWindow()) post({ t: "zoom", bounds: b, opts }); return; }
  const s = get();
  const pad = opts.padding ?? 60;
  const i = insets(s);
  const padding = { top: i.top + pad, bottom: Math.max(24, i.bottom) + pad, left: i.left + pad, right: Math.max(60, i.right) + pad };
  try {
    m.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding, maxZoom: opts.maxZoom ?? 19, duration: 600 });
  } catch {
    m.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 20, maxZoom: opts.maxZoom ?? 19, duration: 600 });
  }
}

export async function zoomToLayer(id: string) {
  try {
    const b = await call<number[] | null>("layer.extent", { id });
    if (!b) { toast("That layer has no extent to zoom to"); return; }
    fitBounds(b, { maxZoom: 18 });
  } catch (e: any) {
    toast(e.message);
  }
}

export async function zoomAll() {
  const p = get().project;
  if (!p) return;
  const bs: number[][] = [];
  await Promise.all(p.layers.filter((l) => isShown(l, p) && l.kind !== "tiles").map(async (l) => {
    try { const b = await call<number[] | null>("layer.extent", { id: l.id }); if (b) bs.push(b); } catch { /* no extent */ }
  }));
  if (!bs.length) { if (p.bookmarks[0]) fitBounds(p.bookmarks[0].bounds); return; }
  fitBounds([Math.min(...bs.map((b) => b[0])), Math.min(...bs.map((b) => b[1])), Math.max(...bs.map((b) => b[2])), Math.max(...bs.map((b) => b[3]))]);
}

export function mapViewState() {
  const m = ctl.map;
  if (!m) return null;
  const c = m.getCenter();
  return { center: [c.lng, c.lat], zoom: m.getZoom(), pitch: m.getPitch(), bearing: m.getBearing() };
}
if (import.meta.env.DEV) (window as any).__gis = { ctl, get };

/** The contiguous United States (lower 48). */
export const US48: [number, number, number, number] = [-124.8, 24.4, -66.9, 49.4];
export function showUS48(animate = false) {
  const m = ctl.map;
  if (!m) return;
  const s = get();
  const i = insets(s);
  const padding = { top: i.top + 20, bottom: i.bottom + 28, left: i.left + 28, right: Math.max(80, i.right + 20) };
  try { m.fitBounds([[US48[0], US48[1]], [US48[2], US48[3]]], { padding, duration: animate ? 600 : 0 }); }
  catch { m.fitBounds([[US48[0], US48[1]], [US48[2], US48[3]]], { padding: 20, duration: 0 }); }
}

let searchPin: maplibregl.Marker | null = null;
/** Move the map to a place at the zoom it has now: no zooming in or out. */
export async function panToPlace(lng: number, lat: number) {
  const m = ctl.map;
  if (!m) return;
  const { default: ml } = await import("maplibre-gl");
  searchPin?.remove();
  searchPin = new ml.Marker({ color: "#ff3b30" }).setLngLat([lng, lat]).addTo(m);
  const s = get();
  const { left, right, top, bottom } = insets(s);
  m.easeTo({ center: [lng, lat], zoom: m.getZoom(), offset: [(left - right) / 2, (top - bottom) / 2], duration: 700 });
}
export function clearSearchPin() { searchPin?.remove(); searchPin = null; }

/** How close to come for each kind of place. Places are fitted to their bounds, up to this zoom. */
const PLACE_MAXZOOM: Record<string, number> = {
  continent: 4, country: 6, state: 8, province: 8, region: 8, state_district: 9, county: 10, district: 11,
  city: 12.5, municipality: 12.5, town: 13.5, borough: 14, village: 15, hamlet: 15.5, suburb: 15, quarter: 15,
  neighbourhood: 16, postcode: 14, road: 17, island: 13,
};
/** Zoom for places whose bounds cross the 180th meridian. */
const PLACE_ZOOM_FALLBACK: Record<string, number> = { continent: 2, country: 3, state: 4, province: 4, region: 4 };
export type PlaceHit = { lng: number; lat: number; kind?: string; bbox?: [number, number, number, number]; country?: string };
/** Go to a found place: countries, states and cities fit to their size; plain coordinates keep the zoom. */
export async function goToPlace(p: PlaceHit) {
  const m = ctl.map;
  if (!m) return;
  if (!p.kind || !p.bbox) return panToPlace(p.lng, p.lat);
  const { default: ml } = await import("maplibre-gl");
  searchPin?.remove();
  searchPin = null;
  const big = ["continent", "country", "state", "province", "region", "county", "state_district"].includes(p.kind);
  if (!big) searchPin = new ml.Marker({ color: "#ff3b30" }).setLngLat([p.lng, p.lat]).addTo(m);
  if (p.kind === "country" && p.country === "us") { showUS48(true); return; }
  const [w, s, e, n] = p.bbox;
  if (e - w > 180) {
    const s2 = get();
    const i = insets(s2);
    m.easeTo({ center: [p.lng, p.lat], zoom: PLACE_ZOOM_FALLBACK[p.kind] ?? 4, offset: [(i.left - i.right) / 2, (i.top - i.bottom) / 2], duration: 700 });
    return;
  }
  fitBounds([w, s, e, n], { padding: big ? 20 : 40, maxZoom: PLACE_MAXZOOM[p.kind] ?? 17 });
}
