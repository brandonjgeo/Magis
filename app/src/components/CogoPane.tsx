// SPDX-License-Identifier: Apache-2.0
// The COGO tab of the Edit pane: build lines, curves, traverses and points from bearings and distances, see them on the
// map as you type, check the closure, and write them into a feature layer (undo takes them back).
import { useEffect, useMemo, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import { call } from "../engine";
import { ctl } from "../mapctl";
import { get, layerById, refreshState, set, toast, useStore, bump } from "../store";
import { crsUnit, fmt } from "../geo";
import { compute, courseTo, fmtDMS, fmtQuadrant, legPoints, parseBearing, parseCourses, parseTraverseFile, type Course } from "../cogo";
import { cogoHand } from "../cogohand";
import { frame, UNIT_M } from "../cogoframe";
import { getEdit, setEdit, useEdit, writable } from "../editctl";
import { I } from "../icons";

export type CogoMode = "line" | "curve" | "traverse" | "point" | "inverse";
export const COGO_TOOLS: [CogoMode, string, string, string][] = [
  ["line", "Line by direction and distance", "A line from a start point, a bearing and a distance", "bearing"],
  ["curve", "Curve", "A circular arc from its radius and arc, chord or delta", "radius"],
  ["traverse", "Traverse", "A run of lines and curves, with closure and compass-rule adjustment", "line"],
  ["point", "Point by direction and distance", "A point at a bearing and distance from another point", "pin"],
  ["inverse", "Inverse", "Bearing and distance between two points", "ruler"],
];

const blankLine = (): Course => ({ kind: "line", bearing: "", dist: 0 });
const isBlank = (c: Course) => (c.kind === "line" ? !String(c.bearing).trim() && !c.dist : !c.radius && !String(c.value).trim());
const blankCurve = (): Course => ({ kind: "curve", radius: 0, by: "arc", value: "", side: "R" });

function preview(lines: number[][][], pts: number[][], polygon?: number[][]) {
  const src = ctl.map?.getSource("cogo") as maplibregl.GeoJSONSource | undefined;
  if (!src) return;
  const f: any[] = [];
  if (polygon && polygon.length > 2) f.push({ type: "Feature", geometry: { type: "Polygon", coordinates: [[...polygon, polygon[0]]] }, properties: {} });
  for (const l of lines) if (l.length > 1) f.push({ type: "Feature", geometry: { type: "LineString", coordinates: l }, properties: {} });
  pts.forEach((p, i) => f.push({ type: "Feature", geometry: { type: "Point", coordinates: p }, properties: { k: i === 0 ? "start" : "pt" } }));
  src.setData({ type: "FeatureCollection", features: f });
}
/** Hands a traverse file chosen from the toolbar menu to the COGO tab, now or once it is showing. */
export const cogoFile = (() => {
  let f: ((fl: File) => void) | null = null, pending: File | null = null;
  return {
    on(fn: (fl: File) => void) { f = fn; if (pending) { const p = pending; pending = null; fn(p); } return () => { if (f === fn) f = null; }; },
    give(fl: File) { if (f) f(fl); else pending = fl; },
  };
})();
export const clearCogo = () => preview([], []);

/** A new layer for COGO results, like New layer on the Draw tab; a line layer by default, or the kind the tool needs. */
function newCogoLayer(kind?: string | null) {
  const p = get().project;
  set({ modal: { kind: "newfc", data: { workspace: (p as any)?.default_gdb || `${p?.home || ""}\\edits.gpkg`, add: true, template: true, shape: kind || "line", name: "COGO" } } });
}

export function CogoTab() {
  const mode = useEdit((s) => s.cogo);
  const layers = useStore((s) => s.project?.layers || []);
  const [start, setStart] = useState<number[] | null>(null); // lon, lat
  const [sx, setSx] = useState(""); const [sy, setSy] = useState("");
  const [units, setUnits] = useState<string>(() => (crsUnit() in UNIT_M ? crsUnit() : "ft"));
  const [courses, setCourses] = useState<Course[]>([blankLine()]);
  const [close, setClose] = useState(false);
  const [adjust, setAdjust] = useState(false);
  const [paste, setPaste] = useState<string | null>(null);
  const [target, setTarget] = useState<string>("");
  const [end, setEnd] = useState<number[] | null>(null); // inverse: the second point
  const draw = useEdit((s) => s.cogoDraw);
  const [ghost, setGhost] = useState<Course | null>(null); // the course the pointer would add, while drawing by hand
  const [perCourse, setPerCourse] = useState(true);
  const [file, setFile] = useState<{ name: string; start: number[] | null; n: number; bad: string[] } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const openFile = () => fileRef.current?.click();
  const loaded = useRef(false); // a file's courses are in: switching to Traverse must keep them
  const startRef = useRef(start); startRef.current = start;
  const readFile = async (fl: File) => {
    const t = parseTraverseFile(await fl.text());
    if (!t.courses.length) { toast(`No courses found in ${fl.name}`); return; }
    loaded.current = true;
    setEdit({ cogo: "traverse" });
    setCourses(t.courses); setClose(t.close); setAdjust(false);
    setFile({ name: fl.name, start: t.start, n: t.courses.length, bad: t.bad });
    const skipped = t.bad.length ? ` Skipped ${t.bad.length} line${t.bad.length === 1 ? "" : "s"} it couldn't read.` : "";
    toast(startRef.current ? `Read ${t.courses.length} courses from ${fl.name}, drawn from the POB.${skipped}` : `Read ${t.courses.length} courses. Now pick the point of beginning (POB) on the map${t.start ? ", or use the file's start point" : ""}.${skipped}`);
  };
  useEffect(() => cogoFile.on(readFile), []);
  const crs = useStore((s) => s.project?.crs);
  const fr = useMemo(() => frame(start), [start, crs]);

  // each tool starts with the course it needs
  useEffect(() => {
    if (mode === "curve") setCourses([{ ...(blankCurve() as any), chord: "" }]);
    else if (mode === "line" || mode === "point") setCourses([blankLine()]);
    else if (mode === "traverse" && courses.length < 2 && !loaded.current) setCourses([...courses, blankLine(), blankLine()]);
    if (mode !== "traverse") { loaded.current = false; setFile(null); }
    setEnd(null);
  }, [mode]);
  useEffect(() => () => { clearCogo(); if (get().pick?.label?.startsWith("COGO")) set({ pick: null }); }, []);

  const wanted = mode === "point" ? "point" : mode === "traverse" ? null : "line";
  const targets = layers.filter((l) => l.kind === "vector" && l.geometry && writable(l.source) && (!wanted || l.geometry === wanted));
  useEffect(() => {
    if (targets.some((l) => l.id === target)) return;
    const tpl = getEdit().template;
    setTarget(targets.find((l) => l.id === tpl)?.id || targets[0]?.id || "");
  }, [targets.map((l) => l.id).join(), mode]);
  const tl = target ? layerById(target) : null;

  const k = (UNIT_M[units] || 1) / (UNIT_M[fr.unit] || 1);
  const s0 = start ? fr.to(start) : null;
  const res = useMemo(() => (s0 && mode !== "inverse" ? compute(s0, courses, k, { close: close && mode === "traverse", adjust }) : null), [s0?.join(), courses, k, close, adjust, mode]);
  // what the map shows: the courses, plus the one the pointer would add while drawing by hand
  const view = useMemo(() => (ghost && s0 && mode === "traverse" ? compute(s0, [...courses.filter((c) => !isBlank(c)), ghost], k) : res), [res, ghost]);

  // ------------------------------------------------------------------ drawing by hand
  const live = useRef<any>({}); live.current = { courses, start, k, fr, draw, s0 };
  const tail = (cs: Course[]) => {
    const L = live.current;
    const r = L.s0 && cs.length ? compute(L.s0, cs, L.k) : null;
    return !r || r.error || !r.legs.length ? { from: L.s0, az: null as number | null } : { from: r.corners[r.corners.length - 1], az: r.legs[r.legs.length - 1].azOut };
  };
  const stopDraw = () => { setEdit({ cogoDraw: null }); setGhost(null); };
  const startDraw = () => {
    if (getEdit().cogo !== "traverse") setEdit({ cogo: "traverse" });
    setEdit({ cogoDraw: "line" });
    if (!start) toast("Click the map to set the point of beginning (POB), then click to add each course");
  };
  const undoLast = () => setCourses((cs) => { const n = cs.filter((c) => !isBlank(c)); return n.slice(0, -1); });
  useEffect(() => {
    if (!draw) { cogoHand.h = null; return; }
    setCourses((cs) => cs.filter((c) => !isBlank(c)));
    let raf = 0;
    cogoHand.h = {
      click: (ll) => {
        const L = live.current;
        if (!L.start) { setStartLL(ll); toast("POB set. Click to add courses; right-click to switch between line and curve, undo or finish."); return; }
        const cs = L.courses.filter((c: Course) => !isBlank(c));
        const { from, az } = tail(cs);
        const c = courseTo(from, L.fr.to(ll), L.k, L.draw, az);
        if ("error" in c) { toast(c.error); return; }
        setCourses([...cs, c]); setGhost(null);
      },
      move: (ll) => {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => {
          const L = live.current;
          if (!ll || !L.start) { setGhost(null); return; }
          const { from, az } = tail(L.courses.filter((c: Course) => !isBlank(c)));
          const c = courseTo(from, L.fr.to(ll), L.k, L.draw, az);
          setGhost("error" in c ? null : c);
        });
      },
      menu: (x, y) => {
        const L = live.current;
        const n = L.courses.filter((c: Course) => !isBlank(c)).length;
        set({ popover: null, ctxMenu: { x, y, items: [
          { label: `${L.draw === "line" ? "✓ " : ""}Line`, hint: "The next click adds a straight course (L)", fn: () => setEdit({ cogoDraw: "line" }) },
          { label: `${L.draw === "curve" ? "✓ " : ""}Tangent curve`, hint: "The next click adds a curve that leaves along the last course and ends where you click (C)", disabled: !n, fn: () => setEdit({ cogoDraw: "curve" }) },
          { label: "", sep: true },
          { label: "Type the next course…", fn: () => { stopDraw(); setCourses((cs) => [...cs.filter((c) => !isBlank(c)), blankLine()]); setTimeout(() => (document.querySelectorAll<HTMLInputElement>(".cogo .course input")).forEach((el, i, all) => i === all.length - 2 && el.focus()), 60); } },
          { label: "Undo the last course", hint: "Backspace", disabled: !n, fn: undoLast },
          { label: "Close back to the POB", disabled: n < 2, fn: () => { setClose(true); stopDraw(); } },
          { label: "", sep: true },
          { label: "Finish drawing", hint: "Enter or Esc", fn: stopDraw },
        ] } });
      },
    };
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      const kk = e.key.toLowerCase();
      if (kk === "l") setEdit({ cogoDraw: "line" });
      else if (kk === "c" && !e.ctrlKey && !e.metaKey) setEdit({ cogoDraw: "curve" });
      else if (kk === "backspace") { e.preventDefault(); undoLast(); }
      else if (kk === "enter" || kk === "escape") stopDraw();
      else return;
      setGhost(null);
    };
    window.addEventListener("keydown", key);
    return () => { cogoHand.h = null; cancelAnimationFrame(raf); window.removeEventListener("keydown", key); };
  }, [!!draw]);
  useEffect(() => () => { cogoHand.h = null; if (getEdit().cogoDraw) setEdit({ cogoDraw: null }); }, []);
  useEffect(() => { if (mode !== "traverse" && draw) stopDraw(); }, [mode]);

  // draw it
  useEffect(() => {
    if (mode === "inverse") { preview(start && end ? [[start, end]] : [], [start, end].filter(Boolean) as number[][]); return; }
    if (!start) { clearCogo(); return; }
    if (!view || view.error || !view.legs.length) { preview([], [start]); return; }
    const ll = view.pts.map(fr.from);
    const corners = view.corners.map(fr.from);
    preview(mode === "point" ? [ll] : [ll], mode === "point" ? [start, corners[corners.length - 1]] : corners, close && mode === "traverse" && tl?.geometry === "polygon" ? ll : undefined);
  }, [view, start, end, mode, close, tl?.geometry]);

  const setStartLL = (ll: number[]) => { setStart(ll); const xy = frame(ll).to(ll); setSx(xy[0].toFixed(3)); setSy(xy[1].toFixed(3)); };
  const pickStart = () => set({ pick: { kind: "point", label: "COGO: click the start point", points: [], onDone: (ll: number[]) => setStartLL(ll) } });
  const pickEnd = () => set({ pick: { kind: "point", label: "COGO: click the second point", points: [], onDone: (ll: number[]) => setEnd(ll) } });
  const typeStart = () => {
    const x = parseFloat(sx), y = parseFloat(sy);
    if (!isFinite(x) || !isFinite(y)) { toast("Enter the start X and Y"); return; }
    if (!fr.projected) { toast("This project has no projected coordinate system: pick the start on the map, or set one in Project settings"); return; }
    const ll = fr.from([x, y]);
    setStart(ll); ctl.map?.easeTo({ center: ll as [number, number] });
  };

  const put = (i: number, p: Partial<Course>) => setCourses((cs) => cs.map((c, j) => (j === i ? ({ ...c, ...p } as Course) : c)));
  const many = mode === "traverse";

  const save = async () => {
    if (!tl || !start || !res || res.error || !res.legs.length) return;
    const ll = res.pts.map(fr.from);
    const values = Object.fromEntries(Object.entries(getEdit().values[tl.id] || {}).filter(([, v]) => v !== "" && v != null));
    const geoms: any[] = [];
    if (tl.geometry === "point") {
      const cs = res.corners.map(fr.from);
      (mode === "point" ? [cs[cs.length - 1]] : cs).forEach((c) => geoms.push({ type: "Point", coordinates: c }));
    } else if (tl.geometry === "polygon") {
      if (!close) { toast("Turn on Close the traverse to make a polygon"); return; }
      geoms.push({ type: "Polygon", coordinates: [[...ll, ll[0]]] });
    } else geoms.push({ type: "LineString", coordinates: close ? [...ll, ll[0]] : ll });
    const cogoRows = tl.geometry === "line" && perCourse;
    const r3 = (v: number) => Math.round(v * 1000) / 1000;
    const list: { geometry: any; values: any }[] = !cogoRows ? geoms.map((geometry) => ({ geometry, values }))
      : legPoints(res).map((pts, i) => {
        const l = res.legs[i];
        const chord = l.kind === "curve" ? 2 * l.radius! * Math.sin((l.delta! * Math.PI) / 360) : l.length;
        return { geometry: { type: "LineString", coordinates: pts.map(fr.from) }, values: { ...values, Course: i + 1, Direction: fmtQuadrant(l.chordAz), Distance: r3(chord / k),
          ...(l.kind === "curve" ? { Radius: r3(l.radius! / k), ArcLength: r3(l.length / k), Delta: fmtDMS(l.delta!), Side: l.side } : {}) } };
      });
    setEdit({ busy: true });
    try {
      if (cogoRows) { const a = await call<any>("cogo.ensure_fields", { layer: tl.id }); if (a.added?.length) toast(`Added the COGO fields ${a.added.join(", ")} to ${tl.name}`); }
      const fids: number[] = [];
      for (const g of list) fids.push((await call<any>("edit.add", { layer: tl.id, geometry: g.geometry, values: g.values })).fid);
      await refreshState(); bump([tl.id]);
      await call("select.set", { layer: tl.id, fids, mode: "new" }).catch(() => undefined);
      await refreshState();
      set({ current: tl.id });
      toast(`Added ${list.length === 1 ? "1 feature" : `${list.length} features`} to ${tl.name}${cogoRows ? ", one per course with its COGO dimensions. Undo takes them back one course at a time." : ". Undo takes it back."}`);
      // carry on from where this one ended
      if (mode !== "traverse") setStartLL(res.corners.map(fr.from)[res.corners.length - 1]);
    } catch (e: any) { toast(e.message); } finally { setEdit({ busy: false }); }
  };

  const u = units;
  return (
    <div className="cogo">
      <input ref={fileRef} type="file" accept=".txt,.trv,.tra,.csv,text/plain" hidden aria-hidden="true" onChange={(e) => { const fl = e.target.files?.[0]; e.target.value = ""; if (fl) readFile(fl); }} />
      <div className="card cogolayer">
        <h3>Create into</h3>
        {mode === "inverse" ? <p className="note">Inverse only measures; it makes no features.</p> : targets.length ? (
          <select value={target} onChange={(e) => setTarget(e.target.value)} aria-label="Layer to create into">
            {targets.map((l) => <option key={l.id} value={l.id}>{l.name} ({l.geometry}s)</option>)}
          </select>
        ) : <p className="note">No editable {wanted ? `${wanted} ` : ""}layer yet. Make one to create COGO features into.</p>}
        <button className="btn" onClick={() => newCogoLayer(wanted)}><I n="plus" size={14} /> New layer…</button>
      </div>
      <div className="cogohow" role="group" aria-label="How to enter COGO">
        <button className={`row${draw ? " on" : ""}`} aria-pressed={!!draw} onClick={() => (draw ? stopDraw() : startDraw())}>
          <I n="bearing" /><span><b>{draw ? "Drawing by hand…" : "By hand"}</b><small>Click lines and curves on the map; each keeps its bearing, distance and radius</small></span>
        </button>
        <button className={`row${!draw ? " on" : ""}`} aria-pressed={!draw} onClick={() => { if (draw) stopDraw(); }}>
          <I n="line" /><span><b>By bearing and distance</b><small>Type lines, curves, traverses, points and inverses</small></span>
        </button>
        <button className="row" onClick={() => { if (getEdit().cogo !== "traverse") setEdit({ cogo: "traverse" }); openFile(); }}>
          <I n="folder" /><span><b>From a traverse file…</b><small>Open a traverse text file, then pick the point of beginning</small></span>
        </button>
      </div>
      <label className="f">Tool
        <select value={mode} onChange={(e) => setEdit({ cogo: e.target.value as CogoMode })}>
          {COGO_TOOLS.map(([m, t]) => <option key={m} value={m}>{t}</option>)}
        </select>
      </label>
      <p className="note" style={{ marginTop: -4 }}>{COGO_TOOLS.find((t) => t[0] === mode)?.[2]}. Bearings are quadrant (N 45-30-15 E) or azimuths (123.5, 123-30-15); distances are grid distances in the project's coordinate system.</p>

      <div className="card">
        <h3>{mode === "inverse" ? "First point" : mode === "traverse" ? "Point of beginning (POB)" : "Start point"}</h3>
        <div className="row2">
          <input inputMode="decimal" placeholder={`X${fr.projected ? ` (${fr.unit})` : ""}`} aria-label="Start X" value={sx} onChange={(e) => setSx(e.target.value)} onKeyDown={(e) => e.key === "Enter" && typeStart()} />
          <input inputMode="decimal" placeholder={`Y${fr.projected ? ` (${fr.unit})` : ""}`} aria-label="Start Y" value={sy} onChange={(e) => setSy(e.target.value)} onKeyDown={(e) => e.key === "Enter" && typeStart()} />
          <button className="btn sm" onClick={typeStart}>Set</button>
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button className={`btn sm${mode === "traverse" && file && !start ? " pri" : ""}`} onClick={pickStart}><I n="pin" size={14} /> {mode === "traverse" ? "Pick the POB on the map" : "Pick on the map"}</button>
          {mode === "traverse" && file?.start && fr.projected && <button className="btn sm" title="Start where the file says the traverse begins" onClick={() => { const ll = fr.from(file.start!); setStartLL(ll); ctl.map?.easeTo({ center: ll as [number, number] }); }}>Use the file's start ({fmt(file.start[0], 2)}, {fmt(file.start[1], 2)})</button>}
        </div>
        {start && <p className="note" style={{ margin: "6px 0 0" }}>{start[1].toFixed(6)}, {start[0].toFixed(6)}</p>}
      </div>

      {mode === "inverse" ? (
        <div className="card">
          <h3>Second point</h3>
          <button className="btn sm" onClick={pickEnd} disabled={!start}><I n="pin" size={14} /> Pick on the map</button>
          {start && end && (() => {
            const a = fr.to(start), b = fr.to(end), dx = b[0] - a[0], dy = b[1] - a[1];
            const az = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360, d = Math.hypot(dx, dy) / k;
            return <div className="cogores"><div><span>Bearing</span><b>{fmtQuadrant(az)}</b></div><div><span>Azimuth</span><b>{az.toFixed(4)}°</b></div><div><span>Distance</span><b>{fmt(d, 3)} {u}</b></div><div><span>ΔX, ΔY</span><b>{fmt(dx / k, 3)}, {fmt(dy / k, 3)}</b></div></div>;
          })()}
        </div>
      ) : (
        <div className="card">
          <div className="cogohead">
            <h3>{many ? "Courses" : mode === "curve" ? "Curve" : "Direction and distance"}</h3>
            <select value={units} onChange={(e) => setUnits(e.target.value)} aria-label="Distance units">
              <option value="ft">feet</option><option value="ftUS">US survey feet</option><option value="m">meters</option>
            </select>
          </div>
          {courses.map((c, i) => (
            <div key={i} className="course">
              {many && <span className="n">{i + 1}</span>}
              {many && (
                <select aria-label={`Course ${i + 1} type`} value={c.kind === "line" && c.defl ? "defl" : c.kind} onChange={(e) => setCourses((cs) => cs.map((x, j) => (j === i ? (e.target.value === "curve" ? blankCurve() : { ...blankLine(), defl: e.target.value === "defl" } as Course) : x)))}>
                  <option value="line">Line</option><option value="defl">Deflection</option><option value="curve">Curve</option>
                </select>
              )}
              {c.kind === "line" ? (
                <div className="flds">
                  <input placeholder={c.defl ? "Deflection (R 30-00-00 or L 15)" : "Bearing (N 45-30-15 E)"} aria-label={`Course ${i + 1} bearing`} className={c.bearing && !c.defl && parseBearing(c.bearing) == null ? "bad" : ""} value={c.bearing} onChange={(e) => put(i, { bearing: e.target.value })} />
                  <input inputMode="decimal" placeholder={`Distance (${u})`} aria-label={`Course ${i + 1} distance`} value={c.dist || ""} onChange={(e) => put(i, { dist: Number(e.target.value) })} />
                </div>
              ) : (
                <div className="flds curve">
                  <input inputMode="decimal" placeholder={`Radius (${u})`} aria-label={`Course ${i + 1} radius`} value={c.radius || ""} onChange={(e) => put(i, { radius: Number(e.target.value) })} />
                  <select aria-label={`Course ${i + 1} curve by`} value={c.by} onChange={(e) => put(i, { by: e.target.value as any })}>
                    <option value="arc">Arc length</option><option value="chord">Chord length</option><option value="delta">Delta angle</option><option value="tangent">Tangent length</option>
                  </select>
                  <input placeholder={c.by === "delta" ? "Delta: 30-00-00" : `Length (${u})`} aria-label={`Course ${i + 1} ${c.by}`} value={c.value} onChange={(e) => put(i, { value: e.target.value })} />
                  <select aria-label={`Course ${i + 1} turns`} value={c.side} onChange={(e) => put(i, { side: e.target.value as any })}>
                    <option value="R">Right</option><option value="L">Left</option>
                  </select>
                  <select aria-label={`Course ${i + 1} bearing is`} value={c.bt || "chord"} onChange={(e) => put(i, { bt: e.target.value as any })}>
                    <option value="chord">Chord bearing</option><option value="tangent">Tangent bearing</option><option value="radial">Radial (to centre)</option>
                  </select>
                  <input placeholder={i === 0 || !many ? "Bearing (needed)" : "Bearing (blank: tangent to the course before)"} aria-label={`Course ${i + 1} chord bearing`} value={c.chord || ""} onChange={(e) => put(i, { chord: e.target.value })} />
                </div>
              )}
              {c.kind === "curve" && res?.legs[i]?.kind === "curve" && !res.error && (() => { const l = res.legs[i]; return <small className="legsum">Δ {fmtDMS(l.delta!)} · chord {fmtQuadrant(l.chordAz)} {fmt((2 * l.radius! * Math.sin((l.delta! * Math.PI) / 360)) / k, 2)} · arc {fmt(l.length / k, 2)} {u}</small>; })()}
              {many && <button className="tb sm" title="Remove this course" aria-label={`Remove course ${i + 1}`} onClick={() => setCourses((cs) => (cs.length > 1 ? cs.filter((_, j) => j !== i) : cs))}><I n="x" size={14} /></button>}
            </div>
          ))}
          {many && (
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
              <button className={`btn sm${draw ? " pri" : ""}`} aria-pressed={!!draw} title="Click the map to add each course; right-click to switch between line and tangent curve, undo, close or finish" onClick={() => (draw ? stopDraw() : startDraw())}><I n="pen" size={14} /> {draw ? "Stop drawing" : "Draw by hand"}</button>
              <button className="btn sm" onClick={() => setCourses((cs) => [...cs, blankLine()])}><I n="plus" size={14} /> Line</button>
              <button className="btn sm" onClick={() => setCourses((cs) => [...cs, blankCurve()])}><I n="plus" size={14} /> Curve</button>
              <button className="btn sm" onClick={() => setPaste(paste == null ? "" : null)}>Paste courses…</button>
              <button className="btn sm" title="Read a traverse text file (SP, DT, DU, AD, DD, TC, NC, EP lines, or one course per line)" onClick={openFile}>Open traverse file…</button>
            </div>
          )}
          {paste != null && (
            <div style={{ marginTop: 8 }}>
              <textarea rows={5} style={{ width: "100%" }} aria-label="Courses to paste" placeholder={"One course per line, e.g.\nN 45-30-15 E 120.50\nS 44-29-45 E 80\nC R 200 A 50 R          (curve: radius, arc, right)\nC R 150 D 30-00-00 L CB N 10 W"} value={paste} onChange={(e) => setPaste(e.target.value)} />
              <button className="btn sm pri" onClick={() => {
                const { courses: cs, bad } = parseCourses(paste);
                if (!cs.length) { toast("No courses found in that text"); return; }
                setCourses(cs); setPaste(null);
                toast(bad.length ? `Read ${cs.length} courses; skipped ${bad.length} lines it couldn't read` : `Read ${cs.length} courses`);
              }}>Use these courses</button>
            </div>
          )}
          {many && (
            <>
              <label className="chk" style={{ marginTop: 8 }}><input type="checkbox" checked={close} onChange={(e) => setClose(e.target.checked)} /> Close the traverse (back to the start)</label>
              <label className="chk"><input type="checkbox" checked={adjust} disabled={!close} onChange={(e) => setAdjust(e.target.checked)} /> Adjust the misclosure (compass rule)</label>
            </>
          )}
          {res?.error && <p className="note err">{res.error}</p>}
          {res && !res.error && res.legs.length > 0 && (
            <div className="cogores">
              <div><span>Length</span><b>{fmt(res.length / k, 3)} {u}</b></div>
              {mode === "curve" && <div><span>Curve</span><b>{res.legs[0].label}</b></div>}
              {many && close && <>
                <div><span>Misclosure</span><b>{fmt(res.misclose / k, 3)} {u}{res.misclose > 0 ? ` · ${fmtQuadrant(res.miscloseAz)}` : ""}</b></div>
                <div><span>Precision</span><b>{res.precision ? `1 : ${fmt(res.precision)}` : "closes exactly"}</b></div>
                <div><span>Area</span><b>{fmt(res.area / (k * k), 2)} sq {u}{u !== "m" ? ` · ${fmt((res.area * (UNIT_M[fr.unit] || 1) ** 2) / 4046.8564224, 3)} acres` : ` · ${fmt(res.area / 10000, 4)} ha`}</b></div>
              </>}
              {!close && <div><span>Ends at</span><b>{(() => { const e = res.corners[res.corners.length - 1]; return fr.projected ? `${fmt(e[0], 3)}, ${fmt(e[1], 3)}` : (() => { const q = fr.from(e); return `${q[1].toFixed(6)}, ${q[0].toFixed(6)}`; })(); })()}</b></div>}
            </div>
          )}
        </div>
      )}

      {mode !== "inverse" && (
        <div className="card">
          <h3>Create</h3>
          <p className="note" style={{ marginTop: 0 }}>{tl ? <>Into <b>{tl.name}</b> ({tl.geometry}s), chosen at the top of this tab.</> : "Choose or make a layer at the top of this tab first."}</p>
          {tl?.geometry === "point" && mode === "traverse" && <p className="note">Makes a point at every corner of the traverse.</p>}
          {tl?.geometry === "polygon" && <p className="note">Polygons need the traverse closed.</p>}
          {tl?.geometry === "line" && (
            <label className="chk"><input type="checkbox" checked={perCourse} onChange={(e) => setPerCourse(e.target.checked)} /> One feature per course, with its COGO dimensions in fields (Direction, Distance, Radius, ArcLength, Delta, Side, Course)</label>
          )}
          <button className="btn pri" style={{ marginTop: 8 }} disabled={!tl || !res || !!res.error || !res.legs.length} onClick={save}>Create {mode === "point" ? "point" : tl?.geometry === "polygon" ? "polygon" : tl?.geometry === "point" ? "points" : mode === "curve" ? "curve" : "line"}</button>
          <p className="note" style={{ margin: "6px 0 0" }}>Uses the attribute values from the Create tab. Undo takes it back.</p>
        </div>
      )}
    </div>
  );
}
