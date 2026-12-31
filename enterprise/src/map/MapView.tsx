// Draws a web map. Used by the map viewer and designer, story blocks and dashboard widgets.
import { useEffect, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { api, fileUrl } from "../api";
import { buildStyle, drawnLayers, makeImage, prefix, tagFeatures, type View, type WebLayer, type WebMap } from "./style";

export type MapViewProps = {
  map: WebMap;
  view?: View | null;
  fly?: boolean;
  filters?: Record<string, any>;
  highlight?: Record<string, (string | number)[]>;
  interactive?: boolean;
  /** Mouse-wheel zoom; off in stories so the wheel scrolls the page. */
  scrollZoom?: boolean;
  popups?: boolean;
  controls?: boolean;
  className?: string;
  keepBuffer?: boolean;
  onReady?: (m: maplibregl.Map) => void;
  onMove?: (v: View, bounds: [number, number, number, number]) => void;
  onData?: (data: Map<string, any>) => void;
  onPick?: (layer: WebLayer, feature: any) => void;
};

/** Load the features of every vector layer of a map. Shared cache, so dashboards don't fetch twice. */
export function useLayerData(layers: WebLayer[]) {
  const [data, setData] = useState<Map<string, any>>(new Map());
  const keys = layers.filter((l) => l.kind === "vector").map((l) => l.item || l.url || "").filter(Boolean);
  const sig = [...new Set(keys)].sort().join("|");
  useEffect(() => {
    let alive = true;
    for (const k of new Set(keys)) {
      if (data.has(k)) continue;
      const l = layers.find((x) => (x.item || x.url) === k)!;
      const p = l.item ? api.layerData(l.item) : fetch(l.url!).then((r) => r.json());
      p.then((fc) => { if (alive) setData((d) => new Map(d).set(k, tagFeatures(fc))); })
        .catch(() => { if (alive) setData((d) => new Map(d).set(k, { type: "FeatureCollection", features: [], error: true })); });
    }
    return () => { alive = false; };
  }, [sig]);
  return data;
}

function resolveUrls(wm: WebMap): WebMap {
  return { ...wm, layers: wm.layers.map((l) => ({ ...l, ...(l.url ? { url: fileUrl(l.url) } : {}), ...(l.elevation ? { elevation: { ...l.elevation, url: fileUrl(l.elevation.url) } } : {}) })) };
}

// A published raster's values come as one Terrarium PNG over its footprint; MapLibre's terrain wants tiles,
// so each tile is cut from that image here (no smoothing: the colours are encoded heights).
const elevImages = new Map<string, Promise<ImageBitmap>>();
const R = 6378137;
const mercX = (lon: number) => (lon * Math.PI * R) / 180;
const mercY = (lat: number) => R * Math.log(Math.tan(Math.PI / 4 + (Math.max(-85, Math.min(85, lat)) * Math.PI) / 360));
let protocolOn = false;
/** Re-encode a Terrarium image as heights above `base` (and 0 for no data, which is at base). */
async function relativeHeights(bm: ImageBitmap, base: number) {
  const c = new OffscreenCanvas(bm.width, bm.height);
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(bm, 0, 0);
  const im = g.getImageData(0, 0, bm.width, bm.height), d = im.data;
  for (let i = 0; i < d.length; i += 4) {
    const v = Math.max(0, d[i] * 256 + d[i + 1] + d[i + 2] / 256 - 32768 - base) + 32768;
    d[i] = Math.floor(v / 256); d[i + 1] = Math.floor(v % 256); d[i + 2] = Math.floor((v % 1) * 256); d[i + 3] = 255;
  }
  return createImageBitmap(im);
}

function elevationProtocol() {
  if (protocolOn) return;
  protocolOn = true;
  maplibregl.addProtocol("gpelev", async (params) => {
    const u = new URL(params.url.replace(/^gpelev:/, "http:"));
    const [z, x, y] = u.pathname.split("/").filter(Boolean).map(Number);
    const src = u.searchParams.get("u") || "", base = Number(u.searchParams.get("z") || 0);
    const [w, s, e, n] = (u.searchParams.get("b") || "").split(",").map(Number);
    // heights above the surface's lowest value: it rises from the ground around it, with no cliff at its edges
    if (!elevImages.has(src)) elevImages.set(src, fetch(src, { credentials: "include" }).then((r) => r.blob())
      .then((b) => createImageBitmap(b, { colorSpaceConversion: "none", premultiplyAlpha: "none" })).then((bm) => relativeHeights(bm, base)));
    const img = await elevImages.get(src)!;
    const size = 256, world = 2 * Math.PI * R, t = world / 2 ** z;
    const tx0 = -world / 2 + x * t, ty1 = world / 2 - y * t; // tile west and north, in metres
    const ix0 = mercX(w), ix1 = mercX(e), iy0 = mercY(s), iy1 = mercY(n);
    const c = new OffscreenCanvas(size, size);
    const g = c.getContext("2d")!;
    g.imageSmoothingEnabled = false;
    g.fillStyle = "rgb(128,0,0)"; // height 0, where the raster isn't
    g.fillRect(0, 0, size, size);
    const px = (mx: number) => ((mx - tx0) / t) * size, py = (my: number) => ((ty1 - my) / t) * size;
    g.drawImage(img, px(ix0), py(iy1), px(ix1) - px(ix0), py(iy0) - py(iy1));
    const blob = await c.convertToBlob({ type: "image/png" });
    return { data: await blob.arrayBuffer() };
  });
}

const esc = (s: any) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
export function fmtValue(v: any) {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "number") return v.toLocaleString(undefined, { maximumFractionDigits: 3 });
  return String(v);
}
/** "{name} – {zoning}" style templates. */
export const fillTemplate = (t: string, p: any) => t.replace(/\{([^}]+)\}/g, (_, k) => fmtValue(p?.[k.trim()]));

function popupHTML(l: WebLayer, f: any, i: number, n: number) {
  const p = f.properties || {};
  const fields = (l.popup?.fields?.length ? l.popup.fields : Object.keys(p).filter((k) => !k.startsWith("__"))).slice(0, 40);
  const title = l.popup?.title ? fillTemplate(l.popup.title, p) : l.title;
  const rows = fields.filter((k) => k !== "_attachments").map((k) => `<tr><th>${esc(k)}</th><td>${esc(fmtValue(p[k]))}</td></tr>`).join("");
  // photos and documents attached in a field app
  let files: any[] = [];
  try { files = p._attachments ? JSON.parse(p._attachments) : []; } catch { /* not a list */ }
  const att = files.filter((a) => /^api\/files\/[A-Za-z0-9]+\.[a-z0-9]{2,5}$/.test(a?.url || "")).slice(0, 12).map((a) => {
    const u = esc(fileUrl(a.url));
    return /^image\/(png|jpeg|gif|webp)/.test(a.type) ? `<a href="${u}" target="_blank" rel="noopener"><img src="${u}" alt="${esc(a.name)}" loading="lazy"></a>`
      : `<a class="pdoc" href="${u}" target="_blank" rel="noopener">${esc(a.name || "File")}</a>`;
  }).join("");
  const nav = n > 1 ? `<div class="pnav"><button data-d="-1" aria-label="Previous feature">‹</button><span>${i + 1} of ${n}</span><button data-d="1" aria-label="Next feature">›</button></div>` : "";
  return `<div class="pop"><div class="ptitle">${esc(title)}</div><div class="psub">${esc(l.title)}</div><table>${rows}</table>${att ? `<div class="patt">${att}</div>` : ""}${nav}</div>`;
}

export default function MapView(p: MapViewProps) {
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const propsRef = useRef(p);
  propsRef.current = p;
  const data = useLayerData(p.map.layers);
  const loaded = useRef(false);
  const latest = useRef<maplibregl.StyleSpecification | null>(null);

  useEffect(() => { p.onData?.(data); }, [data]);

  useEffect(() => {
    elevationProtocol();
    const v = p.view || p.map.view;
    const m = new maplibregl.Map({
      container: el.current!, style: buildStyle(resolveUrls(p.map), { data, filters: p.filters, highlight: p.highlight }),
      center: v.center, zoom: v.zoom, bearing: v.bearing || 0, pitch: v.pitch || 0, attributionControl: { compact: true },
      interactive: p.interactive !== false, scrollZoom: p.scrollZoom !== false, canvasContextAttributes: { preserveDrawingBuffer: !!p.keepBuffer }, maxPitch: 85,
    });
    mapRef.current = m;
    m.on("styleimagemissing", (e) => {
      const img = makeImage(e.id);
      if (img && !m.hasImage(e.id)) m.addImage(e.id, img, { pixelRatio: 2 });
    });
    if (p.controls !== false && p.interactive !== false) {
      m.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-right");
      m.addControl(new maplibregl.ScaleControl({ unit: "imperial" }), "bottom-left");
    }
    const moved = () => {
      const c = m.getCenter(), b = m.getBounds();
      propsRef.current.onMove?.({ center: [+c.lng.toFixed(6), +c.lat.toFixed(6)], zoom: +m.getZoom().toFixed(2), bearing: +m.getBearing().toFixed(1), pitch: +m.getPitch().toFixed(1) },
        [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]);
    };
    m.on("moveend", moved);
    m.on("load", () => {
      loaded.current = true;
      // changes that came in while the first style was loading (layer data, visibility) are applied now
      if (latest.current) m.setStyle(latest.current, { diff: true });
      moved(); propsRef.current.onReady?.(m);
    });

    let popup: maplibregl.Popup | null = null;
    m.on("click", (e) => {
      const pp = propsRef.current;
      const layers = drawnLayers(pp.map.layers, pp.map.groups).filter((l) => l.kind === "vector" && l.visible && l.popup?.enabled !== false);
      const ids = layers.flatMap((l) => ["fill", "line", "pt", "case"].map((s) => prefix(l) + s)).filter((id) => m.getLayer(id));
      if (!ids.length) return;
      const hits = m.queryRenderedFeatures(e.point, { layers: ids });
      const seen = new Set<string>();
      const list = hits.map((f) => ({ f, l: layers.find((l) => f.layer.id.startsWith(prefix(l)))! }))
        .filter(({ f, l }) => { const k = l.id + ":" + f.properties?.__hid; if (seen.has(k)) return false; seen.add(k); return true; });
      if (!list.length) return;
      list.forEach(({ l, f }) => pp.onPick?.(l, f));
      if (pp.popups === false) return;
      let i = 0;
      popup?.remove();
      const node = document.createElement("div");
      const draw = () => {
        node.innerHTML = popupHTML(list[i].l, list[i].f, i, list.length);
        node.querySelectorAll("button[data-d]").forEach((b) => b.addEventListener("click", () => { i = (i + Number((b as HTMLElement).dataset.d) + list.length) % list.length; draw(); }));
      };
      draw();
      popup = new maplibregl.Popup({ maxWidth: "320px", className: "gp-popup" }).setLngLat(e.lngLat).setDOMContent(node).addTo(m);
    });
    m.on("mousemove", (e) => {
      const pp = propsRef.current;
      const ids = drawnLayers(pp.map.layers, pp.map.groups).filter((l) => l.kind === "vector" && l.visible).flatMap((l) => ["fill", "pt", "line"].map((s) => prefix(l) + s)).filter((id) => m.getLayer(id));
      m.getCanvas().style.cursor = ids.length && m.queryRenderedFeatures(e.point, { layers: ids }).length ? "pointer" : "";
    });
    const ro = new ResizeObserver(() => m.resize());
    ro.observe(el.current!);
    return () => { ro.disconnect(); m.remove(); mapRef.current = null; loaded.current = false; };
  }, []);

  // restyle on any change: MapLibre diffs the style, so only what changed is redrawn
  useEffect(() => {
    const m = mapRef.current;
    if (!m) return;
    latest.current = buildStyle(resolveUrls(p.map), { data, filters: p.filters, highlight: p.highlight });
    if (loaded.current) m.setStyle(latest.current, { diff: true });
  }, [p.map, data, p.filters, p.highlight]);

  const viewKey = p.view ? JSON.stringify(p.view) : "";
  useEffect(() => {
    const m = mapRef.current;
    if (!m || !p.view) return;
    const v = p.view;
    const opts = { center: v.center, zoom: v.zoom, bearing: v.bearing || 0, pitch: v.pitch || 0 };
    if (p.fly === false) m.jumpTo(opts); else m.flyTo({ ...opts, duration: 1800, essential: true });
  }, [viewKey]);

  return <div ref={el} className={"mapview " + (p.className || "")} />;
}
