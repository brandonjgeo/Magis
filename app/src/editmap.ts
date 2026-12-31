// The map side of editing: draws the sketch, snaps, places vertices, drags features, and saves through the engine.
import maplibregl from "maplibre-gl";
import { call } from "./engine";
import { ctl } from "./mapctl";
import { bump, get, layerById, refreshState, set, toast } from "./store";
import {
  canFinish, getEdit, onEdit, minVerts, pathsOf, setEdit, sketchGeometry, sketchPoints, snapAt, withPaths, DRAG_MODS, dragTransform, dragged, middleOf,
  type Kind, type Shape, type Sketch,
} from "./editctl";
import { construct, SEG_TOOLS, type SegKind } from "./segments";

/** Whether a sketch draws vertex by vertex, so the segment tools apply. */
export const segmented = (s: Sketch | null) => !!s && (s.shape === "line" || s.shape === "polygon");

/** Add what a click makes with the current segment tool. */
function addSegment(s: Sketch, q: number[]) {
  const kind = s.pts.length ? getEdit().seg : "line";
  const r = construct(kind, s.pts, q, s.through || null);
  if ("error" in r) { toast(r.error); return; }
  if ("through" in r) { setEdit({ sketch: { ...s, through: r.through, ghost: null } }); return; }
  const segs = s.pts.length ? [...(s.segs || []), { kind, n: r.add.length }] : [];
  setEdit({ sketch: { ...s, pts: [...s.pts, ...r.add], segs, through: null, ghost: null } });
}

/** Take back the last segment (a whole curve), or the arc's middle point if one is waiting. */
export function undoSegment() {
  const s = getEdit().sketch;
  if (!s) return;
  if (s.through) { setEdit({ sketch: { ...s, through: null, ghost: null } }); return; }
  const segs = s.segs || [];
  const tracked = segs.reduce((k, g) => k + g.n, 0) === s.pts.length - 1;
  const n = tracked && segs.length ? segs[segs.length - 1].n : 1;
  setEdit({ sketch: { ...s, pts: s.pts.slice(0, Math.max(0, s.pts.length - n)), segs: tracked ? segs.slice(0, -1) : [], ghost: null } });
}

/** Add a vertex at a bearing and distance from the last one (from the Direction and distance box). */
export function addTyped(add: number[]) {
  const s = getEdit().sketch;
  if (!s || !s.pts.length) { toast("Click the first vertex, then type directions and distances"); return; }
  setEdit({ sketch: { ...s, pts: [...s.pts, add], segs: [...(s.segs || []), { kind: "typed", n: 1 }], through: null, ghost: null } });
  ctl.map?.easeTo({ center: add as [number, number] });
}

/** Segment tools, undo, finish and discard, on a right-click while sketching. */
export function sketchMenu(x: number, y: number) {
  const s = getEdit().sketch;
  if (!s) return;
  const cur = getEdit().seg;
  const items: any[] = segmented(s) ? SEG_TOOLS.map(([k, label, hint]) => ({ label: `${cur === k ? "✓ " : ""}${label}`, hint, disabled: (k === "right" || k === "tangent") && s.pts.length < 2, fn: () => setEdit({ seg: k, sketch: { ...getEdit().sketch!, through: null, ghost: null } }) })) : [];
  if (segmented(s)) items.push({ label: "Direction and distance…", hint: "Type a bearing and distance for the next vertex (D)", disabled: !s.pts.length, fn: () => document.dispatchEvent(new CustomEvent("magis:typed-segment")) }, { label: "", sep: true });
  items.push(
    { label: "Undo the last segment", hint: "Backspace", disabled: !s.pts.length, fn: undoSegment },
    { label: "Finish", hint: "Double-click, Enter or F2", disabled: !canFinish({ ...s, pts: dedupe(s.pts) }), fn: finishSketch },
    { label: "Discard the sketch", hint: "Esc", danger: true, disabled: !s.pts.length, fn: () => setEdit({ sketch: { ...getEdit().sketch!, pts: [], segs: [], through: null, ghost: null } }) },
  );
  set({ popover: null, ctxMenu: { x, y, items } });
}

const EMPTY: any = { type: "FeatureCollection", features: [] };
const feat = (geometry: any, properties: any = {}) => ({ type: "Feature", geometry, properties });
let markers: maplibregl.Marker[] = [];
let markerKey: any = null;

const vectorIds = () => { const p = get().project; return p && ctl.sync ? ctl.sync.vectorLayerIds(p) : []; };
const ll = (e: maplibregl.MapMouseEvent) => [e.lngLat.lng, e.lngLat.lat];

/** Where a pointer event lands, snapped when snapping is on. */
export function snapped(e: maplibregl.MapMouseEvent, extra: number[][] = []): number[] {
  const s = getEdit();
  if (!s.snap || e.originalEvent.altKey) return ll(e);
  return snapAt(ctl.map, vectorIds(), e.point, extra) ?? ll(e);
}

// ----------------------------------------------------------------------------- start / stop
export function startSketch(layer: string, shape: Shape) {
  const l = layerById(layer);
  if (!l?.geometry) return;
  set({ mapTool: "edit" });
  setEdit({ template: layer, shape, sketch: { purpose: "create", shape, kind: l.geometry as Kind, layer, pts: [], cursor: null }, vertices: null, mod: null, moveGeoms: null });
}

export function cancelSketch() { setEdit({ sketch: null, snapHit: null }); }

export function selectionByLayer(): [string, number[]][] {
  return Object.entries(get().project?.selection || {}).filter(([, f]) => f.length);
}

export function startSplit() {
  const sel = selectionByLayer();
  if (sel.length !== 1) { toast(sel.length ? "Select features of one layer to split" : "Select the lines or polygons to split"); return; }
  const l = layerById(sel[0][0]);
  if (!l || l.geometry === "point") { toast("Split works on lines and polygons"); return; }
  set({ mapTool: "edit" });
  setEdit({ sketch: { purpose: "split", shape: "line", kind: "line", layer: l.id, pts: [], cursor: null }, mod: null, vertices: null });
  toast("Draw a line across the features. Double-click or Enter to split.");
}

export async function startVertices(layer?: string, fid?: number) {
  if (layer == null || fid == null) {
    const sel = selectionByLayer();
    if (sel.length !== 1 || sel[0][1].length !== 1) { toast("Select one feature to edit its vertices"); return; }
    [layer, fid] = [sel[0][0], sel[0][1][0]];
  }
  try {
    const f = await call<any>("layer.feature", { id: layer, fid });
    if (!f.geometry) { toast("That feature has no shape"); return; }
    set({ mapTool: "edit" });
    setEdit({ vertices: { layer, fid, geom: f.geometry, dirty: false }, mod: "vertices", sketch: null, moveGeoms: null });
  } catch (e: any) { toast(e.message); }
}

export async function startMove(kind: "move" | "rotate" | "scale" = "move") {
  const sel = selectionByLayer();
  const n = sel.reduce((k, [, f]) => k + f.length, 0);
  if (!n) { toast(`Select the features to ${kind}`); return; }
  if (n > 500) { toast(`${kind[0].toUpperCase() + kind.slice(1)} up to 500 features at a time`); return; }
  try {
    const geoms = (await Promise.all(sel.flatMap(([layer, fids]) => fids.map(async (fid) => ({ layer, fid, geom: (await call<any>("layer.feature", { id: layer, fid })).geometry })))))
      .filter((g) => g.geom);
    set({ mapTool: "edit" });
    setEdit({ mod: kind, moveGeoms: geoms, moveFrom: null, moveTo: null, movePivot: middleOf(geoms.map((g) => g.geom)), sketch: null, vertices: null });
  } catch (e: any) { toast(e.message); }
}

export function stopModify() { setEdit({ mod: null, vertices: null, moveGeoms: null, moveFrom: null, moveTo: null, movePivot: null }); }

async function afterEdit(layers: string[]) {
  bump(layers);
  await refreshState();
}

// --------------------------------------------------------------------------- finishing
function dedupe(pts: number[][]) {
  const out: number[][] = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (!q || Math.abs(q[0] - p[0]) > 1e-10 || Math.abs(q[1] - p[1]) > 1e-10) out.push(p);
  }
  return out;
}

export async function finishSketch() {
  const s = getEdit().sketch;
  if (!s || getEdit().busy) return;
  const sk: Sketch = { ...s, pts: dedupe(s.pts), cursor: null };
  if (!canFinish(sk)) { toast(sk.kind === "polygon" ? "A polygon needs at least three vertices" : "Add another vertex first"); return; }
  const geometry = sketchGeometry(sk);
  if (!geometry) return;
  setEdit({ busy: true });
  try {
    if (sk.purpose === "split") {
      const fids = get().project?.selection?.[sk.layer] || [];
      const r = await call<any>("edit.split", { layer: sk.layer, fids, line: geometry.coordinates });
      await afterEdit([sk.layer]);
      toast(`Split into ${r.fids.length} features. Undo takes it back.`);
      setEdit({ sketch: null });
    } else {
      const values = Object.fromEntries(Object.entries(getEdit().values[sk.layer] || {}).filter(([, v]) => v !== "" && v != null));
      const r = await call<any>("edit.add", { layer: sk.layer, geometry, values });
      await afterEdit([sk.layer]);
      await call("select.set", { layer: sk.layer, fids: [r.fid], mode: "new" }).catch(() => undefined);
      await refreshState();
      set({ feature: { layer: sk.layer, fid: r.fid }, current: sk.layer });
      // keep drawing with the same template, like a pen that stays down
      setEdit({ sketch: { ...sk, pts: [], segs: [], through: null, ghost: null, cursor: s.cursor } });
      toast(`Added to ${layerById(sk.layer)?.name}. Keep drawing, or press Esc.`);
    }
  } catch (e: any) { toast(e.message); } finally { setEdit({ busy: false }); }
}

export async function addPointXY(lonlat: number[]) {
  const s = getEdit().sketch;
  if (!s) return;
  setEdit({ sketch: { ...s, pts: [...s.pts, lonlat] } });
  if (s.kind === "point") await finishSketch();
  else ctl.map?.easeTo({ center: lonlat as [number, number] });
}

export async function saveVertices() {
  const v = getEdit().vertices;
  if (!v?.dirty) return;
  try {
    await call("edit.geometry", { layer: v.layer, fid: v.fid, geometry: v.geom });
    await afterEdit([v.layer]);
    setEdit({ vertices: { ...v, dirty: false } });
    toast("Shape saved. Undo takes it back.");
  } catch (e: any) { toast(e.message); }
}

async function finishMove() {
  const s = getEdit();
  if (!s.moveGeoms || !s.moveFrom || !s.moveTo) return;
  const from = s.moveFrom, to = s.moveTo, t = dragTransform(s), op = s.mod as "move" | "rotate" | "scale";
  if (op === "rotate" && Math.abs(t.angle) < 1e-4) { setEdit({ moveFrom: null, moveTo: null }); return; }
  if (op === "scale" && Math.abs(t.k - 1) < 1e-4) { setEdit({ moveFrom: null, moveTo: null }); return; }
  const shown = s.moveGeoms.map((g) => ({ ...g, geom: dragged(s, g.geom) }));
  setEdit({ moveFrom: null, moveTo: null, busy: true });
  const byLayer = new Map<string, number[]>();
  s.moveGeoms.forEach((g) => byLayer.set(g.layer, [...(byLayer.get(g.layer) || []), g.fid]));
  const params = op === "move" ? { from, to } : op === "rotate" ? { angle: (-t.angle * 180) / Math.PI, origin: s.movePivot } : { factor: t.k, origin: s.movePivot };
  try {
    for (const [layer, fids] of byLayer) await call("edit.transform", { layer, fids, op, params });
    setEdit({ moveGeoms: shown, movePivot: op === "move" ? middleOf(shown.map((g) => g.geom)) : s.movePivot });
    await afterEdit([...byLayer.keys()]);
  } catch (e: any) { toast(e.message); } finally { setEdit({ busy: false }); }
}

// ------------------------------------------------------------------------------ drawing
function render() {
  const map = ctl.map;
  const src = map?.getSource("draw") as maplibregl.GeoJSONSource | undefined;
  const pts = map?.getSource("editpts") as maplibregl.GeoJSONSource | undefined;
  if (!map || !src || !pts) return;
  const s = getEdit();
  const fs: any[] = [], vs: any[] = [];
  if (s.sketch) {
    const g = sketchGeometry(s.sketch, true);
    if (g) fs.push(feat(g));
    let shown = s.sketch.shape === "rectangle" || s.sketch.shape === "circle" ? s.sketch.pts : sketchPoints(s.sketch, false);
    // a curve's many vertices show as one segment: dots only where segments meet
    const segs = s.sketch.segs || [];
    if (segmented(s.sketch) && shown.length && segs.reduce((k, g) => k + g.n, 0) === shown.length - 1) {
      const ends = [0]; segs.forEach((g) => ends.push(ends[ends.length - 1] + g.n));
      shown = ends.map((i) => shown[i]);
    }
    shown.forEach((c, i) => vs.push(feat({ type: "Point", coordinates: c }, { k: i === shown.length - 1 ? "last" : "v" })));
    if (s.sketch.through) vs.push(feat({ type: "Point", coordinates: s.sketch.through }, { k: "v" }));
  } else if (s.vertices) fs.push(feat(s.vertices.geom));
  else if (DRAG_MODS.includes(s.mod) && s.moveGeoms) {
    s.moveGeoms.forEach((g) => fs.push(feat(dragged(s, g.geom))));
    if (s.mod !== "move" && s.movePivot) {
      vs.push(feat({ type: "Point", coordinates: s.movePivot }, { k: "last" }));
      if (s.moveTo) fs.push(feat({ type: "LineString", coordinates: [s.movePivot, s.moveTo] }));
    }
  }
  if (s.snapHit) vs.push(feat({ type: "Point", coordinates: s.snapHit }, { k: "snap" }));
  src.setData({ type: "FeatureCollection", features: fs });
  pts.setData({ type: "FeatureCollection", features: vs });
  renderMarkers();
}

/** Draggable vertex handles while reshaping a feature. */
function renderMarkers() {
  const map = ctl.map!;
  const v = getEdit().vertices;
  const key = v ? `${v.layer}:${v.fid}:${JSON.stringify(v.geom).length}:${v.dirty}:${pathsOf(v.geom).map((p) => p.coords.length).join(",")}` : null;
  if (key === markerKey && v) return;
  markerKey = key;
  markers.forEach((m) => m.remove());
  markers = [];
  if (!v) return;
  const isPt = v.geom.type.endsWith("Point");
  const paths = pathsOf(v.geom);
  const update = (np: typeof paths, dirty = true) => setEdit({ vertices: { ...v, geom: withPaths(v.geom, np), dirty } });
  paths.forEach((p, pi) => {
    p.coords.forEach((c, i) => {
      const d = document.createElement("div");
      d.className = "vertex";
      d.title = "Drag to move · Alt-click to delete";
      const mk = new maplibregl.Marker({ element: d, draggable: true }).setLngLat(c as [number, number]).addTo(map);
      const moved = () => {
        const pos = mk.getLngLat();
        let q = [pos.lng, pos.lat];
        if (getEdit().snap) {
          const own = paths.flatMap((pp, j) => pp.coords.filter((_, k) => !(j === pi && k === i)));
          q = snapAt(map, vectorIds(), map.project(pos), own) ?? q;
        }
        return paths.map((pp, j) => (j !== pi ? pp : { ...pp, coords: pp.coords.map((cc, k) => (k === i ? q : cc)) }));
      };
      mk.on("drag", () => {
        const np = moved();
        (map.getSource("draw") as maplibregl.GeoJSONSource).setData({ type: "FeatureCollection", features: [feat(withPaths(v.geom, np))] });
      });
      mk.on("dragend", () => update(moved()));
      d.addEventListener("click", (ev) => {
        if (!ev.altKey) return;
        ev.stopPropagation();
        if (p.coords.length <= minVerts(p, isPt)) { toast("That part has the fewest vertices it can have"); return; }
        update(paths.map((pp, j) => (j !== pi ? pp : { ...pp, coords: pp.coords.filter((_, k) => k !== i) })));
      });
      markers.push(mk);
    });
    if (isPt) return;
    const segs = p.closed ? p.coords.length : p.coords.length - 1;
    for (let i = 0; i < segs; i++) {
      const a = p.coords[i], b = p.coords[(i + 1) % p.coords.length];
      const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const d = document.createElement("div");
      d.className = "vertex mid";
      d.title = "Click to add a vertex";
      const mk = new maplibregl.Marker({ element: d }).setLngLat(mid as [number, number]).addTo(map);
      d.addEventListener("click", (ev) => {
        ev.stopPropagation();
        update(paths.map((pp, j) => (j !== pi ? pp : { ...pp, coords: [...pp.coords.slice(0, i + 1), mid, ...pp.coords.slice(i + 1)] })));
      });
      markers.push(mk);
    }
  });
}

// ------------------------------------------------------------------------------- events
/** Wire editing into the map. Returns a cleanup. MapView calls editClick from its own click handler. */
export function installEditing(map: maplibregl.Map) {
  const unsub = onEdit(render);
  const editing = () => get().mapTool === "edit";
  const onMove = (e: maplibregl.MapMouseEvent) => {
    if (!editing()) return;
    const s = getEdit();
    if (s.sketch) {
      const own = s.sketch.pts;
      if (s.sketch.drawing) {
        const last = own[own.length - 1];
        const lp = last ? map.project(last as [number, number]) : null;
        if (!lp || Math.hypot(lp.x - e.point.x, lp.y - e.point.y) > 3) setEdit({ sketch: { ...s.sketch, pts: [...own, ll(e)] } });
        return;
      }
      const q = snapped(e, own);
      const hit = q[0] !== e.lngLat.lng || q[1] !== e.lngLat.lat;
      let ghost: number[][] | null = null;
      if (segmented(s.sketch) && own.length && (s.seg !== "line" || s.sketch.through)) {
        const r = construct(s.seg, own, q, s.sketch.through || null);
        ghost = "add" in r ? r.add : "through" in r ? [q] : null;
      }
      setEdit({ sketch: { ...s.sketch, cursor: q, ghost }, snapHit: hit ? q : null });
    } else if (DRAG_MODS.includes(s.mod) && s.moveFrom) setEdit({ moveTo: s.mod === "move" ? snapped(e) : ll(e), snapAngle: e.originalEvent.shiftKey });
    else if (s.snapHit) setEdit({ snapHit: null });
  };
  const onDown = (e: maplibregl.MapMouseEvent) => {
    if (!editing() || e.originalEvent.button !== 0) return;
    const s = getEdit();
    if (s.sketch?.shape === "freehand" && !s.sketch.pts.length) {
      map.dragPan.disable();
      setEdit({ sketch: { ...s.sketch, pts: [snapped(e)], drawing: true } });
    } else if (DRAG_MODS.includes(s.mod) && s.moveGeoms?.length && !s.busy) {
      map.dragPan.disable();
      const q = s.mod === "move" ? snapped(e) : ll(e);
      setEdit({ moveFrom: q, moveTo: q });
    }
  };
  const onUp = () => {
    const s = getEdit();
    if (s.sketch?.drawing) {
      map.dragPan.enable();
      setEdit({ sketch: { ...s.sketch, drawing: false } });
      finishSketch();
    } else if (DRAG_MODS.includes(s.mod) && s.moveFrom) {
      map.dragPan.enable();
      const [a, b] = [map.project(s.moveFrom as [number, number]), map.project((s.moveTo || s.moveFrom) as [number, number])];
      if (Math.hypot(a.x - b.x, a.y - b.y) < 2) setEdit({ moveFrom: null, moveTo: null });
      else finishMove();
    }
  };
  const onDbl = (e: maplibregl.MapMouseEvent) => {
    if (!editing() || !getEdit().sketch) return;
    e.preventDefault();
    finishSketch();
  };
  const onCtx = (e: maplibregl.MapMouseEvent) => {
    const s = getEdit().sketch;
    if (!editing() || !s) return;
    e.preventDefault();
    sketchMenu(e.originalEvent.clientX, e.originalEvent.clientY);
  };
  const onKey = (e: KeyboardEvent) => {
    if (!editing()) return;
    const t = e.target as HTMLElement;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
    const s = getEdit();
    const k = e.key;
    if (s.sketch) {
      if (k === "Enter" || k === "F2") { e.preventDefault(); e.stopPropagation(); finishSketch(); }
      else if (k === "Escape") { e.preventDefault(); e.stopPropagation(); if (s.sketch.through) setEdit({ sketch: { ...s.sketch, through: null, ghost: null } }); else if (s.sketch.pts.length) setEdit({ sketch: { ...s.sketch, pts: [], segs: [], ghost: null } }); else cancelSketch(); }
      else if (k === "Backspace" || k === "Delete" || ((e.ctrlKey || e.metaKey) && k.toLowerCase() === "z")) {
        e.preventDefault(); e.stopPropagation();
        undoSegment();
      } else if (segmented(s.sketch) && !e.ctrlKey && !e.metaKey && !e.altKey && k.length === 1 && "lrat".includes(k.toLowerCase())) {
        const m: Record<string, SegKind> = { l: "line", r: "right", a: "arc", t: "tangent" };
        setEdit({ seg: m[k.toLowerCase()], sketch: { ...s.sketch, through: null, ghost: null } });
      } else if (segmented(s.sketch) && k.toLowerCase() === "d" && !e.ctrlKey && !e.metaKey) { e.preventDefault(); document.dispatchEvent(new CustomEvent("magis:typed-segment")); }
    } else if (s.mod === "vertices" && s.vertices) {
      if (k === "Enter") { e.preventDefault(); e.stopPropagation(); saveVertices(); }
      else if (k === "Escape") { e.preventDefault(); e.stopPropagation(); stopModify(); }
    } else if (DRAG_MODS.includes(s.mod) && k === "Escape") { e.preventDefault(); e.stopPropagation(); stopModify(); }
  };
  map.on("mousemove", onMove);
  map.on("mousedown", onDown);
  map.on("mouseup", onUp);
  map.on("dblclick", onDbl);
  map.on("contextmenu", onCtx);
  window.addEventListener("keydown", onKey, true);
  return () => {
    unsub();
    map.off("mousemove", onMove); map.off("mousedown", onDown); map.off("mouseup", onUp); map.off("dblclick", onDbl); map.off("contextmenu", onCtx);
    window.removeEventListener("keydown", onKey, true);
    markers.forEach((m) => m.remove()); markers = []; markerKey = null;
  };
}

/** A map click while editing. True when editing used it (otherwise the click selects, as usual). */
export function editClick(e: maplibregl.MapMouseEvent): boolean {
  const s = getEdit();
  if (s.sketch) {
    if (s.sketch.shape === "freehand") return true;
    const q = snapped(e, s.sketch.pts);
    if (segmented(s.sketch)) { addSegment(s.sketch, q); return true; }
    const pts = [...s.sketch.pts, q];
    setEdit({ sketch: { ...s.sketch, pts } });
    if (s.sketch.kind === "point" && s.sketch.purpose === "create") finishSketch();
    else if ((s.sketch.shape === "rectangle" || s.sketch.shape === "circle") && pts.length >= 2) finishSketch();
    return true;
  }
  if (DRAG_MODS.includes(s.mod)) return true;
  if (s.mod === "vertices") return !!s.vertices?.dirty; // keep the reshape; otherwise a click picks another feature
  return false;
}

/** After a click selected a feature in vertex mode, edit that one. */
export function editSelected(layer: string, fid: number) {
  const s = getEdit();
  if (s.mod === "vertices" && !s.vertices?.dirty) startVertices(layer, fid);
}

