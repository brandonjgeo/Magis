// Earth basemaps: where each one's tiles come from, and how it is added to a MapLibre style.
//
// Every built-in source allows use in other apps with no account or key:
//   OpenFreeMap (OpenStreetMap vector maps): free, no limits, commercial use allowed, with attribution.
//   NASA GIBS (Blue Marble): free and open, with acknowledgment.
//   USGS The National Map: US government data, public domain.
//   GEBCO: free to use with attribution.
//   Terrain tiles on AWS Open Data (Mapzen terrarium): open, with attribution.
//
// This file is the same in Magis Desktop (app/src/basemaps.ts) and Magis Enterprise
// (enterprise/src/map/basemaps.ts); a test keeps the two copies identical.

export const GLYPHS = "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf";
export const FONTS = { regular: "Noto Sans Regular", bold: "Noto Sans Bold", italic: "Noto Sans Italic" };
const OFM_STYLE = "https://tiles.openfreemap.org/styles/";
const OFM_CREDIT = "OpenFreeMap © OpenMapTiles · Data © OpenStreetMap contributors";
export const TERRAIN_CREDIT = "Terrain: Mapzen, AWS Open Data (SRTM, GMTED, ETOPO1 and others)";
export const TERRARIUM = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png";

export type VectorStyle = "positron" | "liberty" | "dark";
export type Raster = { tiles: string[]; minzoom?: number; maxzoom?: number; tileSize?: number; bounds?: [number, number, number, number] };
export type BasemapDef = {
  name: string;
  bg: string;
  thumb: string;
  attribution: string;
  body?: string;               // another world; Earth when unset
  raster?: Raster[];           // drawn bottom to top
  vector?: VectorStyle;        // an OpenFreeMap style
  labels?: VectorStyle;        // only the place and road names of that style, light on dark, over imagery
  hillshade?: boolean;         // shaded relief from world terrain
};

const IMAGERY: Raster[] = [
  // the whole world, from NASA's Blue Marble (500 m), sharp to about zoom 8
  { tiles: ["https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_NextGeneration/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg"], maxzoom: 8 },
  // the United States, from USGS aerial imagery
  { tiles: ["https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}"], minzoom: 7, maxzoom: 16, bounds: [-179.9, 17.5, -64.5, 71.6] },
];
const IMAGERY_CREDIT = "Imagery: NASA GIBS Blue Marble · USGS The National Map";

export const EARTH: Record<string, BasemapDef> = {
  light: { name: "Light", vector: "positron", attribution: OFM_CREDIT, bg: "#f2f3f0", thumb: "linear-gradient(135deg,#f2f3f0 55%,#a8d3f2 55%)" },
  dark: { name: "Dark", vector: "dark", attribution: OFM_CREDIT, bg: "#0c0c0c", thumb: "linear-gradient(135deg,#1e2124 55%,#1f3a52 55%)" },
  streets: { name: "Streets", vector: "liberty", attribution: OFM_CREDIT, bg: "#f8f4f0", thumb: "linear-gradient(135deg,#f2efe9 55%,#aad3df 55%)" },
  terrain: { name: "Terrain", vector: "liberty", hillshade: true, attribution: `${OFM_CREDIT} · ${TERRAIN_CREDIT}`, bg: "#f8f4f0", thumb: "linear-gradient(135deg,#e7dfc6 55%,#8cc3e6 55%)" },
  imagery: { name: "Imagery", raster: IMAGERY, attribution: IMAGERY_CREDIT, bg: "#0b1a2a", thumb: "linear-gradient(135deg,#5b6b4a 55%,#2f4e63 55%)" },
  hybrid: { name: "Imagery with labels", raster: IMAGERY, labels: "positron", attribution: `${IMAGERY_CREDIT} · Labels: ${OFM_CREDIT}`, bg: "#0b1a2a", thumb: "linear-gradient(135deg,#5b6b4a 55%,#2f4e63 55%)" },
  oceans: {
    name: "Oceans", attribution: "GEBCO Compilation Group, GEBCO Grid", bg: "#a9c8e0", thumb: "linear-gradient(135deg,#a9c8e0 55%,#2f5f8a 55%)",
    raster: [{ tiles: ["https://wms.gebco.net/mapserv?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&FORMAT=image/png&LAYERS=GEBCO_LATEST&STYLES=&CRS=EPSG:3857&WIDTH=256&HEIGHT=256&BBOX={bbox-epsg-3857}"], maxzoom: 10 }],
  },
};

// ------------------------------------------------------------ OpenFreeMap styles
const styles = new Map<VectorStyle, any>();
const waiting = new Set<() => void>();
const CACHE = "basemap.style.";

/**
 * Get the OpenFreeMap styles. A copy saved by an earlier start is used at once (so maps draw without
 * waiting, and offline) and refreshed in the background for next time; the first start waits for the
 * network, up to timeoutMs. Maps already drawn without a style are told when it arrives.
 */
export function loadStyles(names: VectorStyle[] = ["positron", "liberty", "dark"], timeoutMs = 4000): Promise<void> {
  const fetchOne = async (n: VectorStyle) => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await fetch(OFM_STYLE + n, { signal: ctl.signal });
      if (!r.ok) throw new Error(String(r.status));
      const j = await r.json();
      if (!Array.isArray(j?.layers) || typeof j?.sources !== "object") throw new Error("not a map style");
      try { localStorage.setItem(CACHE + n, JSON.stringify(j)); } catch { /* storage full or unavailable */ }
      return j;
    } finally {
      clearTimeout(t);
    }
  };
  const one = async (n: VectorStyle) => {
    if (styles.has(n)) return;
    let saved: any = null;
    try { const c = localStorage.getItem(CACHE + n); saved = c && JSON.parse(c); } catch { /* no saved copy */ }
    if (saved) {
      styles.set(n, saved);
      fetchOne(n).catch(() => { /* offline: the saved copy stays */ });
      return;
    }
    try { styles.set(n, await fetchOne(n)); } catch { /* offline on a first start: the basemap draws without its streets */ }
  };
  return Promise.all(names.map(one)).then(() => { for (const f of [...waiting]) f(); });
}
/** Whether a basemap can be drawn now (its vector style has arrived). */
export const basemapReady = (b: BasemapDef) => [b.vector, b.labels].every((s) => !s || styles.has(s));
/** Call f each time styles arrive; returns a function that stops it. */
export function onStylesLoaded(f: () => void) { waiting.add(f); return () => { waiting.delete(f); }; }

const LABEL_PAINT = { "text-color": "#ffffff", "text-halo-color": "rgba(0,0,0,0.8)", "text-halo-width": 1.3 };

/** Add a basemap's sources and layers to a style that so far has only its background. */
export function addBasemap(style: any, b: BasemapDef, o: { opacity?: number } = {}) {
  style.glyphs = GLYPHS;
  (b.raster || []).forEach((r, i) => {
    const tiles = r.tiles;
    style.sources[`basemap${i || ""}`] = {
      type: "raster", tiles, tileSize: r.tileSize ?? 256, maxzoom: r.maxzoom ?? 19,
      ...(r.minzoom ? { minzoom: r.minzoom } : {}), ...(r.bounds ? { bounds: r.bounds } : {}), ...(i ? {} : { attribution: b.attribution }),
    };
    style.layers.push({ id: `basemap${i || ""}`, type: "raster", source: `basemap${i || ""}`, ...(r.minzoom ? { minzoom: r.minzoom } : {}), paint: { "raster-opacity": o.opacity ?? 1 } });
  });
  const v = b.vector || b.labels;
  const src = v && styles.get(v);
  if (!src) return;
  style.sprite = src.sprite;
  for (const [k, s] of Object.entries<any>(src.sources)) style.sources[`bm-${k}`] = { ...s, ...(k === "openmaptiles" ? { attribution: b.attribution } : {}) };
  const keep = (l: any) => (b.labels ? l.type === "symbol" || l["source-layer"] === "boundary" : l.type !== "background");
  const out = src.layers.filter(keep).map((l: any) => {
    const c: any = { ...l, id: `bm-${l.id}`, ...(l.source ? { source: `bm-${l.source}` } : {}) };
    if (b.labels) {
      c.paint = { ...(l.paint || {}), ...(l.type === "symbol" ? LABEL_PAINT : { "line-color": "rgba(255,255,255,0.55)" }) };
    }
    return c;
  });
  if (b.hillshade) {
    style.sources["bm-dem"] = { type: "raster-dem", tiles: [TERRARIUM], encoding: "terrarium", tileSize: 256, maxzoom: 15 };
    const at = out.findIndex((l: any) => ["transportation", "building", "waterway", "boundary"].includes(l["source-layer"]));
    out.splice(at < 0 ? out.length : at, 0, { id: "bm-hillshade", type: "hillshade", source: "bm-dem", paint: { "hillshade-exaggeration": 0.4, "hillshade-shadow-color": "#5a5040" } });
  }
  style.layers.push(...out);
}
