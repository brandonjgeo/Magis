import { I } from "../icons";
import { useEffect, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import { call } from "../engine";
import { addProtocol, baseStyle, BASEMAPS, MapSync } from "../mapsync";
import { TERRAIN_CREDIT } from "../basemaps";
import { ctl, fitBounds, pushView, showUS48, zoomAll } from "../mapctl";
import { post } from "../bus";
import { projectXY, pathLength, ringArea, UNITS, unitOf, fmt, fmtLonLat, bearingDeg, quadrantBearing, circleRing, haversine } from "../geo";
import { get, isShown, MEASURES, openRight, refreshState, set, toast, useStore, type MeasureMode } from "../store";
import { editClick, editSelected, installEditing, snapped } from "../editmap";
import { cogoHand } from "../cogohand";
import { setEdit } from "../editctl";
import { EditBanner } from "./EditPane";

const EMPTY: any = { type: "FeatureCollection", features: [] };

export function MapView() {
  const el = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const project = useStore((s) => s.project);
  const theme = useStore((s) => s.theme);
  // Dark mode draws the dark gray canvas in place of the light one, without changing the project.
  // "Match the theme" is dark in dark mode and light in light mode; Light and Dark are always what they say
  const shownBase = (b?: string) => (!b || b === "auto" ? (theme === "dark" ? "dark" : "light") : b);
  const dv = useStore((s) => s.dataVersion);
  const scene = useStore((s) => s.scene);
  const exag = useStore((s) => s.exaggeration);
  const globe = useStore((s) => s.globe);
  const tool = useStore((s) => s.mapTool);
  const pick = useStore((s) => s.pick);
  const georef = useStore((s) => s.georef);
  const units = useStore((s) => s.units);
  const [measure, setMeasure] = useState<number[][]>([]);
  const [measureDone, setMeasureDone] = useState(false);
  const mode = useStore((s) => s.measureMode);
  const [featM, setFeatM] = useState<null | { name: string; measures: Record<string, any> }>(null);
  const stateRef = useRef<any>({});
  stateRef.current = { tool, pick, georef, measure, measureDone, mode };

  // ---------------------------------------------------------------- create
  useEffect(() => {
    addProtocol();
    const p = get().project;
    const v = p?.view || {};
    const map = new maplibregl.Map({
      container: el.current!,
      style: baseStyle(shownBase(p?.basemap)),
      center: v.center || [-98.6, 39.0],
      zoom: v.zoom ?? 3.4,
      pitch: v.pitch || 0,
      bearing: v.bearing || 0,
      attributionControl: false,
      maxPitch: 75,
      doubleClickZoom: false,
      canvasContextAttributes: { preserveDrawingBuffer: false },
    } as any);
    const sync = new MapSync(map);
    sync.basemap = shownBase(p?.basemap);
    ctl.map = map;
    ctl.sync = sync;
    const addOverlays = () => {
      if (!map.getLayer("overlay-base")) map.addLayer({ id: "overlay-base", type: "background", paint: { "background-opacity": 0 } });
      for (const [id, data] of [["measure", EMPTY], ["draw", EMPTY], ["editpts", EMPTY], ["pick", EMPTY], ["cogo", EMPTY]] as const)
        if (!map.getSource(id)) map.addSource(id, { type: "geojson", data });
      const add = (spec: any) => { if (!map.getLayer(spec.id)) map.addLayer(spec); };
      add({ id: "measure-fill", type: "fill", source: "measure", filter: ["==", "$type", "Polygon"], paint: { "fill-color": "#007aff", "fill-opacity": 0.12 } });
      add({ id: "measure-line", type: "line", source: "measure", filter: ["==", "$type", "LineString"], paint: { "line-color": "#007aff", "line-width": 3, "line-dasharray": [2, 1.6] } });
      add({ id: "measure-pt", type: "circle", source: "measure", filter: ["==", "$type", "Point"], paint: { "circle-radius": 5, "circle-color": "#fff", "circle-stroke-color": "#007aff", "circle-stroke-width": 2.5 } });
      add({ id: "draw-fill", type: "fill", source: "draw", filter: ["==", "$type", "Polygon"], paint: { "fill-color": "#ff9f0a", "fill-opacity": 0.2 } });
      add({ id: "draw-line", type: "line", source: "draw", paint: { "line-color": "#ff9f0a", "line-width": 2.5 } });
      add({ id: "draw-pt", type: "circle", source: "draw", filter: ["==", "$type", "Point"], paint: { "circle-radius": 6, "circle-color": "#ff9f0a", "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });
      add({ id: "edit-vtx", type: "circle", source: "editpts", filter: ["!=", "k", "snap"], paint: { "circle-radius": ["case", ["==", ["get", "k"], "last"], 5, 4], "circle-color": "#fff", "circle-stroke-color": "#ff9f0a", "circle-stroke-width": 2 } });
      add({ id: "edit-snap", type: "circle", source: "editpts", filter: ["==", "k", "snap"], paint: { "circle-radius": 8, "circle-color": "rgba(255,45,85,0.15)", "circle-stroke-color": "#ff2d55", "circle-stroke-width": 2 } });
      add({ id: "cogo-fill", type: "fill", source: "cogo", filter: ["==", "$type", "Polygon"], paint: { "fill-color": "#af52de", "fill-opacity": 0.15 } });
      add({ id: "cogo-line", type: "line", source: "cogo", filter: ["==", "$type", "LineString"], paint: { "line-color": "#af52de", "line-width": 3 } });
      add({ id: "cogo-pt", type: "circle", source: "cogo", filter: ["==", "$type", "Point"], paint: { "circle-radius": ["case", ["==", ["get", "k"], "start"], 6, 4], "circle-color": ["case", ["==", ["get", "k"], "start"], "#34c759", "#fff"], "circle-stroke-color": "#af52de", "circle-stroke-width": 2 } });
      add({ id: "pick-pt", type: "circle", source: "pick", paint: { "circle-radius": 6, "circle-color": "#34c759", "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });
    };
    map.on("style.load", addOverlays);
    sync.onStyle = addOverlays;
    map.on("load", () => {
      addOverlays();
      setReady(true);
      const pr = get().project;
      if (pr && !pr.view?.center) { if (pr.bookmarks?.[0]) fitBounds(pr.bookmarks[0].bounds); else showUS48(); }
    });
    const report = () => {
      const c = map.getCenter();
      pushView({ lng: c.lng, lat: c.lat, zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() });
    };
    map.on("move", report);
    map.on("moveend", () => { const b = map.getBounds(); post({ t: "view", bounds: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()] }); });
    map.on("mousemove", (e) => {
      pushView({ cursor: projectXY(e.lngLat.lng, e.lngLat.lat) ?? [e.lngLat.lng, e.lngLat.lat] });
      const st = stateRef.current;
      if (cogoHand.h && !st.pick) cogoHand.h.move(snapped(e));
      if (st.tool === "measure" && st.measure.length && !st.measureDone && st.mode !== "point" && st.mode !== "feature") drawMeasure([...st.measure, [e.lngLat.lng, e.lngLat.lat]], st.mode === "area", st.mode);
    });
    map.on("click", (e) => onClick(e));
    map.on("dblclick", (e) => onDblClick(e));
    map.on("contextmenu", (e) => {
      const st = stateRef.current;
      if (cogoHand.h && !st.pick) { e.preventDefault(); (e.originalEvent as MouseEvent).preventDefault(); cogoHand.h.menu((e.originalEvent as MouseEvent).clientX, (e.originalEvent as MouseEvent).clientY); return; }
      if (st.tool === "measure") { e.preventDefault(); if (st.mode === "distance" || st.mode === "area") setMeasureDone(true); return; }
      if (st.tool === "edit") return; // editing uses right-click itself
      // the map's own menu: what used to be the All and rotate buttons
      const ev = e.originalEvent as MouseEvent;
      ev.preventDefault();
      const here = e.lngLat;
      const xy = fmtLonLat(here.lng, here.lat, get().coordFmt === "dms" ? "dms" : "dd");
      set({ popover: null, ctxMenu: { x: ev.clientX, y: ev.clientY, items: [
        { label: "Zoom to all layers", fn: () => zoomAll() },
        { label: "Center here", fn: () => map.easeTo({ center: here, duration: 400 }) },
        { label: "Face north", fn: () => map.easeTo({ bearing: 0, pitch: get().scene ? map.getPitch() : 0, duration: 400 }), disabled: !map.getBearing() && !map.getPitch() },
        { label: "", sep: true },
        { label: `Copy ${xy}`, hint: "Copy these coordinates", fn: () => navigator.clipboard?.writeText(xy).then(() => toast("Coordinates copied"), () => toast(xy)) },
      ] } });
    });
    report();
    const unEdit = installEditing(map);
    return () => { unEdit(); map.remove(); ctl.map = null; ctl.sync = null; };
  }, []);

  // ------------------------------------------------------------------ sync
  useEffect(() => {
    if (!ready || !project) return;
    const sync = ctl.sync!;
    const want = shownBase(project.basemap);
    sync.exaggeration = exag;
    sync.world = (project as any).world || "Earth";
    if (sync.basemap !== want) sync.setBasemap(want, project, dv);
    else sync.sync(project, dv, scene);
    sync.applyScene(globe, theme === "dark");
  }, [ready, project, dv, scene, theme, exag, globe]);

  useEffect(() => {
    const m = ctl.map;
    if (!m || !ready) return;
    if (scene) m.easeTo({ pitch: 60, bearing: m.getBearing() || -20, duration: 900 });
    else m.easeTo({ pitch: 0, bearing: 0, duration: 600 });
  }, [scene, ready]);

  useEffect(() => { if (tool !== "edit") setEdit({ sketch: null, mod: null, vertices: null, moveGeoms: null, snapHit: null }); }, [tool]);

  // ----------------------------------------------------------- measuring
  const drawMeasure = (pts: number[][], closed = false, how: string = stateRef.current.mode) => {
    const m = ctl.map;
    const src = m?.getSource("measure") as maplibregl.GeoJSONSource | undefined;
    if (!src) return;
    const f: any[] = pts.map((c) => ({ type: "Feature", geometry: { type: "Point", coordinates: c }, properties: {} }));
    if (how === "radius" && pts.length > 1) {
      const ring = circleRing(pts[0], haversine(pts[0], pts[1]));
      f.push({ type: "Feature", geometry: { type: "LineString", coordinates: [pts[0], pts[1]] }, properties: {} });
      f.push({ type: "Feature", geometry: { type: "LineString", coordinates: [...ring, ring[0]] }, properties: {} });
      f.push({ type: "Feature", geometry: { type: "Polygon", coordinates: [[...ring, ring[0]]] }, properties: {} });
      src.setData({ type: "FeatureCollection", features: f });
      return;
    }
    if (pts.length > 1) f.push({ type: "Feature", geometry: { type: "LineString", coordinates: closed ? [...pts, pts[0]] : pts }, properties: {} });
    if (closed && pts.length > 2) f.push({ type: "Feature", geometry: { type: "Polygon", coordinates: [[...pts, pts[0]]] }, properties: {} });
    src.setData({ type: "FeatureCollection", features: f });
  };
  useEffect(() => {
    setMeasure([]); setMeasureDone(false); setFeatM(null); drawMeasure([]);
  }, [tool, mode]);
  useEffect(() => { if (ready) drawMeasure(measure, (mode === "area" || (mode === "distance" && measureDone)) && measure.length > 2); }, [measure, measureDone, ready]);

  // --------------------------------------------------------- pick points
  useEffect(() => {
    const src = ctl.map?.getSource("pick") as maplibregl.GeoJSONSource | undefined;
    if (!src) return;
    const pts = pick?.points || [];
    src.setData({ type: "FeatureCollection", features: pts.map((c) => ({ type: "Feature", geometry: { type: "Point", coordinates: c }, properties: {} })) });
  }, [pick, ready]);

  // ---------------------------------------------------------------- clicks
  function topFeature(e: maplibregl.MapMouseEvent) {
    const map = ctl.map!, p = get().project!;
    const ids = ctl.sync!.vectorLayerIds(p);
    if (!ids.length) return null;
    const pad = 4;
    const fs = map.queryRenderedFeatures([[e.point.x - pad, e.point.y - pad], [e.point.x + pad, e.point.y + pad]], { layers: ids });
    if (!fs.length) return null;
    // the topmost project layer wins
    const order = p.layers.map((l) => l.id);
    fs.sort((a, b) => order.indexOf(a.layer.id.split(":")[1]) - order.indexOf(b.layer.id.split(":")[1]));
    const f = fs[0];
    return { layer: f.layer.id.split(":")[1], fid: Number(f.id ?? f.properties?.__fid) };
  }

  async function onClick(e: maplibregl.MapMouseEvent) {
    const st = stateRef.current;
    const ll: [number, number] = [e.lngLat.lng, e.lngLat.lat];
    if (st.pick) {
      const pk = st.pick;
      if (pk.kind === "point") { set({ pick: null }); pk.onDone(ll); }
      else set({ pick: { ...pk, points: [...pk.points, ll] } });
      return;
    }
    if (cogoHand.h) { cogoHand.h.click(snapped(e)); return; }
    if (st.georef?.pending?.scan) {
      const xy = projectXY(ll[0], ll[1]);
      if (!xy) { toast("The project coordinate system is not known yet"); return; }
      window.dispatchEvent(new CustomEvent("georef-map-point", { detail: xy }));
      return;
    }
    if (st.tool === "measure") {
      if (st.mode === "feature") {
        const hit = topFeature(e);
        if (!hit) { setFeatM(null); toast("Click a feature on a visible layer"); return; }
        await selectFeature(hit.layer, hit.fid, false);
        try {
          const r = await call<any>("layer.feature", { id: hit.layer, fid: hit.fid });
          setFeatM({ name: get().project?.layers.find((l) => l.id === hit.layer)?.name || "Feature", measures: r.measures || {} });
        } catch (er: any) { toast(er.message); }
        return;
      }
      if (st.mode === "point") { setMeasure([ll]); setMeasureDone(true); return; }
      if (st.measureDone) { setMeasureDone(false); setMeasure([ll]); return; }
      // two clicks make a radius or a bearing
      if ((st.mode === "radius" || st.mode === "bearing") && st.measure.length === 1) { setMeasure([st.measure[0], ll]); setMeasureDone(true); return; }
      setMeasure((m) => [...m, ll]);
      return;
    }
    if (st.tool === "edit" && editClick(e)) return;
    const hit = topFeature(e);
    const additive = e.originalEvent.shiftKey || e.originalEvent.ctrlKey || e.originalEvent.metaKey;
    if (!hit) {
      if (!additive && Object.keys(get().project?.selection || {}).length) {
        await call("select.clear");
        await refreshState();
        set({ feature: null });
      }
      return;
    }
    await selectFeature(hit.layer, hit.fid, additive);
    if (st.tool === "edit" && !additive) editSelected(hit.layer, hit.fid);
  }

  function onDblClick(e: maplibregl.MapMouseEvent) {
    const st = stateRef.current;
    if (st.tool === "measure") {
      e.preventDefault();
      if (st.mode === "distance" || st.mode === "area") {
        // the double-click's own clicks added the last point twice
        setMeasure((m) => (m.length > 1 && Math.abs(m[m.length - 1][0] - m[m.length - 2][0]) < 1e-9 && Math.abs(m[m.length - 1][1] - m[m.length - 2][1]) < 1e-9 ? m.slice(0, -1) : m));
        setMeasureDone(true);
      }
      return;
    }
    if (st.pick?.kind === "points") { e.preventDefault(); const pk = st.pick; set({ pick: null }); pk.onDone(pk.points); return; }
    if (st.tool === "select") ctl.map?.easeTo({ center: e.lngLat, zoom: ctl.map.getZoom() + 1 });
  }

  const areaUnits = useStore((s) => s.areaUnits);
  const mUnit = unitOf(units, areaUnits);
  const mLen = pathLength(mode === "area" && measure.length > 2 ? [...measure, measure[0]] : measure) * mUnit.perMeter;
  const mArea = (mode === "area" || measureDone) && measure.length > 2 ? ringArea(measure) * mUnit.areaPerSqM : 0;
  const d = (v: number) => `${fmt(v, v < 10 ? 2 : 0)} ${mUnit.short}`;
  const a = (v: number) => `${fmt(v, v < 10 ? 2 : 1)} ${mUnit.area}`;
  const info = MEASURES.find((x) => x[0] === mode)!;
  const readout = (() => {
    if (mode === "feature") return featM ? <span><b>{featM.name}</b>{Object.entries(featM.measures).map(([k, v]) => <span key={k}> · {k} <b>{String(v)}</b></span>)}{!Object.keys(featM.measures).length && " · no measurements (a point)"}</span> : null;
    if (mode === "point" && measure.length) {
      const [x, y] = measure[0], xy = projectXY(x, y);
      return <span><b>{fmtLonLat(x, y, "dd")}</b> · {fmtLonLat(x, y, "dms")}{xy ? <> · X {fmt(xy[0], 2)}, Y {fmt(xy[1], 2)}</> : null}</span>;
    }
    if (measure.length < 2) return null;
    if (mode === "radius") {
      const r = haversine(measure[0], measure[1]);
      return <span>Radius <b>{d(r * mUnit.perMeter)}</b> · diameter {d(2 * r * mUnit.perMeter)} · circumference {d(2 * Math.PI * r * mUnit.perMeter)} · area <b>{a(Math.PI * r * r * mUnit.areaPerSqM)}</b></span>;
    }
    if (mode === "bearing") {
      const az = bearingDeg(measure[0], measure[1]);
      return <span>Bearing <b>{az.toFixed(1)}°</b> ({quadrantBearing(az)}) · distance <b>{d(haversine(measure[0], measure[1]) * mUnit.perMeter)}</b></span>;
    }
    if (mode === "area") return <span>Area <b>{measure.length > 2 ? a(mArea) : "–"}</b> · perimeter <b>{d(mLen)}</b></span>;
    return <span><b>{d(mLen)}</b>{measure.length > 2 && <> · last segment {d(haversine(measure[measure.length - 2], measure[measure.length - 1]) * mUnit.perMeter)}</>}{mArea > 0 && <> · closed area <b>{a(mArea)}</b></>}</span>;
  })();
  // the readout as plain text, and (where there are several values) as a table to paste into a spreadsheet
  const copyOut = (() => {
    const L = (m: number) => fmt(m * mUnit.perMeter, 3).replace(/,/g, "");
    const A = (m2: number) => fmt(m2 * mUnit.areaPerSqM, 3).replace(/,/g, "");
    const rowsT = (h: string[], rs: (string | number)[][]) => [h, ...rs].map((r) => r.join("\t")).join("\n");
    if (mode === "feature") {
      if (!featM) return null;
      const es = Object.entries(featM.measures);
      return { text: `${featM.name}${es.map(([k, v]) => ` · ${k} ${v}`).join("")}`, table: es.length ? rowsT(["Feature", "Measure", "Value"], es.map(([k, v]) => [featM.name, k, String(v)])) : null };
    }
    if (mode === "point" && measure.length) {
      const [x, y] = measure[0], xy = projectXY(x, y);
      return { text: `${fmtLonLat(x, y, "dd")}${xy ? ` · X ${xy[0].toFixed(3)}, Y ${xy[1].toFixed(3)}` : ""}`, table: rowsT(["Longitude", "Latitude", "DMS", ...(xy ? ["X", "Y"] : [])], [[x.toFixed(7), y.toFixed(7), fmtLonLat(x, y, "dms"), ...(xy ? [xy[0].toFixed(3), xy[1].toFixed(3)] : [])]]) };
    }
    if (measure.length < 2) return null;
    if (mode === "radius") {
      const r = haversine(measure[0], measure[1]);
      return { text: `Radius ${d(r * mUnit.perMeter)} · diameter ${d(2 * r * mUnit.perMeter)} · circumference ${d(2 * Math.PI * r * mUnit.perMeter)} · area ${a(Math.PI * r * r * mUnit.areaPerSqM)}`,
        table: rowsT(["Measure", "Value", "Unit"], [["Radius", L(r), mUnit.short], ["Diameter", L(2 * r), mUnit.short], ["Circumference", L(2 * Math.PI * r), mUnit.short], ["Area", A(Math.PI * r * r), mUnit.area]]) };
    }
    if (mode === "bearing") {
      const az = bearingDeg(measure[0], measure[1]);
      return { text: `Bearing ${az.toFixed(1)}° (${quadrantBearing(az)}) · distance ${d(haversine(measure[0], measure[1]) * mUnit.perMeter)}`,
        table: rowsT(["Azimuth (°)", "Bearing", `Distance (${mUnit.short})`], [[az.toFixed(4), quadrantBearing(az), L(haversine(measure[0], measure[1]))]]) };
    }
    // distance and area: every vertex and segment
    const closed = mode === "area" || (measureDone && measure.length > 2);
    const legs = measure.map((p, i) => (i ? [measure[i - 1], p] : null)).filter(Boolean) as number[][][];
    if (closed && measure.length > 2) legs.push([measure[measure.length - 1], measure[0]]);
    let run = 0;
    const rs = legs.map(([p, q], i) => { const s = haversine(p, q); run += s; const az = bearingDeg(p, q); return [i + 1, p[0].toFixed(7), p[1].toFixed(7), q[0].toFixed(7), q[1].toFixed(7), quadrantBearing(az), L(s), L(run)]; });
    const table = rowsT(["Segment", "From longitude", "From latitude", "To longitude", "To latitude", "Bearing", `Length (${mUnit.short})`, `Running total (${mUnit.short})`], rs)
      + (mArea > 0 ? `\n\nArea (${mUnit.area})\t${(mArea).toFixed(3)}` : "");
    const text = mode === "area" ? `Area ${measure.length > 2 ? a(mArea) : "–"} · perimeter ${d(mLen)}` : `Distance ${d(mLen)}${mArea > 0 ? ` · closed area ${a(mArea)}` : ""}`;
    return { text, table };
  })();
  const copy = (t: string, what: string) => navigator.clipboard.writeText(t).then(() => toast(`Copied ${what}`), () => toast("Couldn't reach the clipboard"));
  const cls = [tool === "measure" ? "measure" : pick || georef?.pending?.scan ? "pick" : tool === "edit" ? "edit" : "", globe ? "globe" : ""].filter(Boolean).join(" ");
  const shown = shownBase(project?.basemap);
  const base = BASEMAPS[shown];
  const worldTerrain = scene && ctl.sync?.terrainId === "@world";
  const extraAttr = [...new Set((project?.layers || []).filter((l) => isShown(l, project)).flatMap((l) => (l.attribution || (l.kind === "tiles" ? l.name : "")).split(" · ")).filter(Boolean))];

  return (
    <>
      <div id="map" ref={el} className={cls} />
      <div className="attrib">{[base?.attribution, worldTerrain ? TERRAIN_CREDIT : "", ...extraAttr].filter(Boolean).join(" · ")}</div>
      {tool === "measure" && (
        <div className="banner glass">
          <select className="mmode" aria-label="What to measure" value={mode} onChange={(e) => set({ measureMode: e.target.value as MeasureMode })}>
            {MEASURES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}
          </select>
          {readout || <span>{info[3]}.</span>}
          {copyOut && <button className="btn sm" title="Copy the measurement as text" onClick={() => copy(copyOut.text, "the measurement")}><I n="copy" size={14} /> Copy</button>}
          {copyOut?.table && <button className="btn sm" title="Copy as a table: paste into Excel or a spreadsheet" onClick={() => copy(copyOut.table!, "the measurement as a table")}><I n="table" size={14} /> Table</button>}
          {(measure.length > 0 || featM) && <button className="btn sm" onClick={() => { setMeasure([]); setMeasureDone(false); setFeatM(null); drawMeasure([]); }}>Clear</button>}
        </div>
      )}
      {pick && (
        <div className="banner glass">
          <span>{pick.label}{pick.kind === "points" ? ` · ${pick.points.length} picked · double-click to finish` : ""}</span>
          {pick.kind === "points" && <button className="btn sm pri" onClick={() => { const pk = pick; set({ pick: null }); pk.onDone(pk.points); }}>Done</button>}
          <button className="btn sm" onClick={() => set({ pick: null })}>Cancel</button>
        </div>
      )}
      {tool === "edit" && !pick && <EditBanner />}
    </>
  );
}

export async function selectFeature(layer: string, fid: number, additive: boolean) {
  try {
    if (!additive) await call("select.clear");
    await call("select.set", { layer, fids: [fid], mode: additive ? "xor" : "new" });
    await refreshState();
    set({ feature: { layer, fid }, current: layer });
    if (get().mapTool === "edit") { if (get().right !== "edit") openRight("edit"); setEdit({ tab: "modify" }); }
    else if (get().right !== "georef" && get().right !== "layout") openRight("info");
  } catch (e: any) {
    toast(e.message);
  }
}
