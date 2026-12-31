// The Edit pane: Create features from templates (one per editable layer), and Modify the selected features.
import { useEffect, useMemo, useState } from "react";
import { call } from "../engine";
import { applyState, bump, get, layerById, openRight, refreshState, set, toast, useStore, type Layer } from "../store";
import { I } from "../icons";
import { fmt, lonLat, crsUnit, UNITS, unitOf } from "../geo";
import { SHAPES, dragTransform, getEdit, setEdit, sketchMeasure, useEdit, writable, type Kind, type Shape } from "../editctl";
import { addPointXY, addTyped, cancelSketch, finishSketch, saveVertices, segmented, selectionByLayer, sketchMenu, startMove, startSketch, startSplit, startVertices, stopModify, undoSegment } from "../editmap";
import { byDirection, describe, SEG_TOOLS } from "../segments";
import { parseBearing } from "../cogo";
import { catalogRef } from "./LeftPane";
import { CogoTab } from "./CogoPane";

const NONE: Record<string, any> = {};
const GLYPH: Record<Kind, string> = { point: "●", line: "╱", polygon: "▰" };
const SHAPE_ICON: Record<Shape, string> = { point: "●", xy: "XY", line: "╱", polygon: "⬠", rectangle: "▭", circle: "◯", freehand: "〰" };

export function EditPane() {
  const tab = useEdit((s) => s.tab);
  const snap = useEdit((s) => s.snap);
  const edges = useEdit((s) => s.snapEdges);
  useEffect(() => { if (get().mapTool !== "edit") set({ mapTool: "edit" }); }, []);
  return (
    <div className="pb editpane">
      <div className="pseg" role="tablist" style={{ marginBottom: 10 }}>
        <button role="tab" aria-selected={tab !== "modify"} aria-pressed={tab !== "modify"} onClick={() => tab === "modify" && setEdit({ tab: "create" })}>Create</button>
        <button role="tab" aria-selected={tab === "modify"} aria-pressed={tab === "modify"} onClick={() => { cancelSketch(); setEdit({ tab: "modify", cogoDraw: null }); }}>Modify</button>
      </div>
      {tab !== "modify" && (
        <div className="pseg sub" role="tablist" aria-label="Create by" style={{ marginBottom: 10 }}>
          <button role="tab" aria-selected={tab === "create"} aria-pressed={tab === "create"} title="Click on the map: points, lines with arcs and tangent curves, polygons, rectangles, circles" onClick={() => setEdit({ tab: "create", cogoDraw: null })}>Draw</button>
          <button role="tab" aria-selected={tab === "cogo"} aria-pressed={tab === "cogo"} title="Coordinate geometry: lines, curves and traverses from bearings and distances" onClick={() => { cancelSketch(); stopModify(); setEdit({ tab: "cogo" }); }}>COGO</button>
        </div>
      )}
      {tab === "create" ? <CreateTab /> : tab === "modify" ? <ModifyTab /> : <CogoTab />}
      <div className="card" style={{ marginTop: 10 }}>
        <h3>Snapping</h3>
        <label className="chk"><input type="checkbox" checked={snap} onChange={(e) => setEdit({ snap: e.target.checked })} /> Snap to vertices of visible layers</label>
        <label className="chk"><input type="checkbox" checked={edges} disabled={!snap} onChange={(e) => setEdit({ snapEdges: e.target.checked })} /> Also snap to edges</label>
        <p className="note" style={{ margin: "6px 0 0" }}>Hold Alt to place a vertex without snapping.</p>
      </div>
    </div>
  );
}

// --------------------------------------------------------------------------------------- create
function CreateTab() {
  const layers = useStore((s) => s.project?.layers || []);
  const home = useStore((s) => s.project?.home || "");
  const template = useEdit((s) => s.template);
  const shape = useEdit((s) => s.shape);
  const sketch = useEdit((s) => s.sketch);
  const [q, setQ] = useState("");
  const feats = layers.filter((l) => l.kind === "vector" && l.geometry);
  const shown = feats.filter((l) => l.name.toLowerCase().includes(q.trim().toLowerCase()));
  const cur = template ? layerById(template) : null;
  useEffect(() => { if (template && !layerById(template)) setEdit({ template: null, sketch: null }); }, [layers]);
  const pick = (l: Layer) => {
    if (!writable(l.source)) return;
    const shapes = SHAPES[l.geometry as Kind];
    const sh = shapes.some(([k]) => k === shape) ? shape : shapes[0][0];
    if (sh === "xy") { setEdit({ template: l.id, shape: sh, sketch: { purpose: "create", shape: "xy", kind: l.geometry as Kind, layer: l.id, pts: [], cursor: null } }); set({ mapTool: "edit" }); }
    else startSketch(l.id, sh);
  };
  const newLayer = () => set({ modal: { kind: "newfc", data: { workspace: get().project?.default_gdb || `${home}\\edits.gpkg`, add: true, template: true } } });
  return (
    <>
      <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
        <input type="search" placeholder="Search templates" aria-label="Search templates" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1, minWidth: 0 }} />
        <button className="btn sm" onClick={newLayer} title="Create a new point, line or polygon layer to draw into"><I n="plus" size={14} /> New layer</button>
      </div>
      {!feats.length && <p className="note">No feature layers yet. Choose <b>New layer</b> to make one, then draw into it.</p>}
      <div className="tpl" role="listbox" aria-label="Feature templates">
        {shown.map((l) => {
          const ok = writable(l.source);
          return (
            <div key={l.id}>
              <button role="option" aria-selected={template === l.id} className={`row${ok ? "" : " ro"}`} disabled={!ok} title={ok ? `Draw ${l.geometry}s into ${l.name}` : "This layer can't be edited here: make an editable copy"} onClick={() => pick(l)}>
                <span className={`g ${l.geometry}`}>{GLYPH[l.geometry as Kind]}</span>
                <span><b>{l.name}</b><small>{l.geometry}s{ok ? "" : " · read-only"}</small></span>
              </button>
              {!ok && <button className="lnk" style={{ marginLeft: 34 }} onClick={() => editableCopy(l, home)}>Make an editable copy</button>}
            </div>
          );
        })}
      </div>
      {cur && cur.geometry && writable(cur.source) && (
        <div className="card" style={{ marginTop: 10 }}>
          <h3>{cur.name}</h3>
          <div className="shapes" role="group" aria-label="Construction tool">
            {SHAPES[cur.geometry as Kind].map(([k, label, hint]) => (
              <button key={k} className="tb sq" aria-pressed={shape === k && !!sketch} title={`${label}: ${hint}`} onClick={() => {
                setEdit({ shape: k });
                if (k === "xy") setEdit({ sketch: { purpose: "create", shape: "xy", kind: cur.geometry as Kind, layer: cur.id, pts: [], cursor: null } });
                else startSketch(cur.id, k);
              }}><span className="sh">{SHAPE_ICON[k]}</span><small>{label}</small></button>
            ))}
          </div>
          <p className="note" style={{ margin: "6px 0" }}>{SHAPES[cur.geometry as Kind].find(([k]) => k === shape)?.[2]}. {segmented(sketch) ? "Use the segment tools along the bottom of the map (or right-click) for right angles, arcs, tangent curves and typed bearings. " : ""}Enter or double-click finishes, Backspace undoes, Esc stops.</p>
          <SegmentList />
          {shape === "xy" && sketch && <XYEntry kind={cur.geometry as Kind} />}
          <TemplateAttributes layer={cur} />
        </div>
      )}
    </>
  );
}

async function editableCopy(l: Layer, home: string) {
  try {
    const r = await call<any>("catalog.export", { ref: l.layer ? `${l.source}|${l.layer}` : l.source, driver: "GPKG", out: `${home}\\edits.gpkg`, name: `${l.name} edits`, add: true });
    if (r.state) applyState(r.state);
    catalogRef.reload();
    toast(`Copied ${l.name} into edits.gpkg. Draw into the copy.`);
  } catch (e: any) { toast(e.message); }
}

function XYEntry({ kind }: { kind: Kind }) {
  const [x, setX] = useState("");
  const [y, setY] = useState("");
  const [sys, setSys] = useState<"project" | "lonlat">("project");
  const crs = useStore((s) => s.project?.crs);
  const add = () => {
    const a = parseFloat(x), b = parseFloat(y);
    if (!isFinite(a) || !isFinite(b)) { toast("Enter two numbers"); return; }
    const p = sys === "lonlat" ? [a, b] : lonLat(a, b);
    if (!p) { toast("The project coordinate system isn't known yet. Use longitude and latitude."); return; }
    addPointXY(p);
    setX(""); setY("");
  };
  return (
    <div className="xy">
      <select value={sys} onChange={(e) => setSys(e.target.value as any)} aria-label="Coordinates in">
        <option value="project">Project ({crs}{crsUnit() ? `, ${crsUnit()}` : ""})</option>
        <option value="lonlat">Longitude, latitude</option>
      </select>
      <div style={{ display: "flex", gap: 6 }}>
        <input inputMode="decimal" placeholder={sys === "lonlat" ? "Longitude" : "X"} value={x} onChange={(e) => setX(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
        <input inputMode="decimal" placeholder={sys === "lonlat" ? "Latitude" : "Y"} value={y} onChange={(e) => setY(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
        <button className="btn sm pri" onClick={add}>{kind === "point" ? "Add point" : "Add vertex"}</button>
      </div>
    </div>
  );
}

function TemplateAttributes({ layer }: { layer: Layer }) {
  const [fields, setFields] = useState<any[] | null>(null);
  const values = useEdit((s) => s.values[layer.id]) || NONE;
  useEffect(() => { setFields(null); call<any[]>("layer.fields", { id: layer.id }).then(setFields).catch(() => setFields([])); }, [layer.id]);
  if (!fields) return null;
  const editable = fields.filter((f) => !/^(fid|objectid|ogc_fid|shape_length|shape_area|__fid)$/i.test(f.name));
  if (!editable.length) return <p className="note">This layer has no attribute fields.</p>;
  const put = (k: string, v: string) => setEdit((s) => ({ values: { ...s.values, [layer.id]: { ...(s.values[layer.id] || {}), [k]: v } } }));
  return (
    <details className="attrs" open>
      <summary>Attributes for new features</summary>
      {editable.slice(0, 40).map((f) => (
        <label key={f.name} className="fl">{f.name}
          <input value={values[f.name] ?? ""} inputMode={f.type === "number" ? "decimal" : undefined} type={f.type === "date" ? "date" : "text"} placeholder={f.type === "number" ? "number" : ""} onChange={(e) => put(f.name, e.target.value)} />
        </label>
      ))}
    </details>
  );
}

// --------------------------------------------------------------------------------------- modify
function ModifyTab() {
  const sel = useStore((s) => s.project?.selection || {});
  const mod = useEdit((s) => s.mod);
  const busy = useEdit((s) => s.busy);
  const [dx, setDx] = useState("");
  const [dy, setDy] = useState("");
  const groups = useMemo(() => Object.entries(sel).filter(([, f]) => f.length), [sel]);
  const n = groups.reduce((k, [, f]) => k + f.length, 0);
  const one = groups.length === 1 ? groups[0] : null;
  const lname = (id: string) => layerById(id)?.name || id;
  const editableSel = groups.every(([id]) => { const l = layerById(id); return !!l && writable(l.source); });
  const run = async (label: string, fn: () => Promise<any>) => {
    if (getEdit().busy) return;
    setEdit({ busy: true });
    try { await fn(); bump(groups.map(([id]) => id)); await refreshState(); toast(`${label}. Undo takes it back.`); }
    catch (e: any) { toast(e.message); } finally { setEdit({ busy: false }); }
  };
  const each = (op: string, params: any) => Promise.all(groups.map(([layer, fids]) => call("edit.transform", { layer, fids, op, params })));
  return (
    <>
      <div className="card">
        <h3>{n ? `${n} selected` : "Nothing selected"}</h3>
        {n ? <div className="kv">{groups.map(([id, f]) => [<span key={id + "k"}>{lname(id)}</span>, <span key={id + "v"}>{f.length}</span>])}</div>
          : <p className="note" style={{ margin: 0 }}>Click features on the map (Shift-click adds more), or use Select by attribute or location in the Toolbox.</p>}
        {n > 0 && !editableSel && <p className="note" style={{ color: "var(--red)" }}>Some selected layers are read-only here.</p>}
        {n > 0 && <div className="acts"><button className="btn sm" onClick={async () => { await call("select.clear"); await refreshState(); stopModify(); set({ feature: null }); }}>Clear selection</button>
          <button className="btn sm" onClick={() => openRight("info")}>Attributes</button></div>}
      </div>
      <fieldset className="card mods" disabled={!n || !editableSel || busy}>
        <h3>Reshape</h3>
        <div className="grid2">
          <button className="btn" aria-pressed={mod === "vertices"} disabled={!(one && one[1].length === 1)} title="Drag vertices, click the small dots to add, Alt-click to delete" onClick={() => (mod === "vertices" ? stopModify() : startVertices())}><I n="pen" size={14} /> Edit vertices</button>
          <button className="btn" disabled={!one || layerById(one[0])?.geometry === "point"} title="Draw a line across the features to cut them" onClick={startSplit}>✂ Split</button>
          <button className="btn" disabled={!(one && one[1].length > 1)} title="Combine the selected features into one; the first keeps its attributes" onClick={() => one && run("Merged", () => call("edit.merge", { layer: one[0], fids: one[1] }))}>⧉ Merge</button>
          <button className="btn" title="Make each part of a multipart feature its own feature" onClick={() => run("Exploded", () => Promise.all(groups.map(([layer, fids]) => call("edit.explode", { layer, fids }))))}>⁂ Explode</button>
        </div>
        <h3>Move and transform</h3>
        <p className="note" style={{ margin: "0 0 6px" }}>Drag on the map. Rotate and Scale turn about the middle of the selection; hold Shift to rotate in 15° steps.</p>
        <div className="grid3">
          <button className="btn" aria-pressed={mod === "move"} title="Drag on the map to move the selected features" onClick={() => (mod === "move" ? stopModify() : startMove("move"))}>✥ Move</button>
          <button className="btn" aria-pressed={mod === "rotate"} title="Drag around the selection to turn it" onClick={() => (mod === "rotate" ? stopModify() : startMove("rotate"))}>⟳ Rotate</button>
          <button className="btn" aria-pressed={mod === "scale"} title="Drag away from the middle to enlarge, toward it to shrink" onClick={() => (mod === "scale" ? stopModify() : startMove("scale"))}>⤢ Scale</button>
        </div>
        <div className="row3"><span>Move by</span><input inputMode="decimal" placeholder="dx" value={dx} onChange={(e) => setDx(e.target.value)} aria-label="Move east by" /><input inputMode="decimal" placeholder="dy" value={dy} onChange={(e) => setDy(e.target.value)} aria-label="Move north by" />
          <button className="btn sm" disabled={!(+dx || +dy)} onClick={() => run("Moved", () => each("move", { dx: +dx || 0, dy: +dy || 0 }))}>Apply</button></div>
        <p className="note" style={{ margin: "0 0 6px" }}>In each layer's map units{crsUnit() ? ` (the project uses ${crsUnit()})` : ""}.</p>
        <h3>Copy and delete</h3>
        <div className="grid2">
          <button className="btn" onClick={() => run("Duplicated", () => Promise.all(groups.map(([layer, fids]) => call("edit.copy", { layer, fids }))))}>⎘ Duplicate</button>
          <button className="btn danger" onClick={() => {
            if (!window.confirm(`Delete ${n} selected feature${n > 1 ? "s" : ""}? Undo can bring them back.`)) return;
            run("Deleted", async () => { for (const [layer, fids] of groups) await call("edit.delete", { layer, fids }); set({ feature: null }); });
          }}>Delete</button>
        </div>
      </fieldset>
    </>
  );
}

// --------------------------------------------------------------------------------------- banner
export function EditBanner() {
  const sketch = useEdit((s) => s.sketch);
  const vertices = useEdit((s) => s.vertices);
  const mod = useEdit((s) => s.mod);
  const moveN = useEdit((s) => s.moveGeoms?.length || 0);
  useEdit((s) => s.tab); // re-render when the tab changes
  const cogoDraw = useEdit((s) => s.cogoDraw);
  const dragKey = useEdit((s) => (s.moveFrom && s.moveTo ? JSON.stringify(dragTransform(s)) : "")); // a string, so the snapshot is stable
  const drag: ReturnType<typeof dragTransform> | null = dragKey ? JSON.parse(dragKey) : null;
  const busy = useEdit((s) => s.busy);
  const units = useStore((s) => s.units);
  const right = useStore((s) => s.right);
  const areaUnits = useStore((s) => s.areaUnits);
  const u = unitOf(units, areaUnits);
  if (sketch) {
    const m = sketchMeasure(sketch);
    const len = m.length * u.perMeter, area = m.area * u.areaPerSqM;
    const what = sketch.purpose === "split" ? "Drawing a split line" : `${SHAPES[sketch.kind].find(([k]) => k === sketch.shape)?.[1] || sketch.shape} · ${layerById(sketch.layer)?.name}`;
    return (
      <>
      <div className="banner glass" role="status">
        <span><b>{what}</b>{sketch.kind !== "point" && sketch.pts.length > 0 && <> · {fmt(len, len < 10 ? 2 : 0)} {u.short}{area > 0 && <> · {fmt(area, area < 10 ? 2 : 1)} {u.area}</>}</>}</span>
        {sketch.kind !== "point" && sketch.shape !== "freehand" && <button className="btn sm pri" disabled={busy} onClick={finishSketch} title="Enter">Finish</button>}
        {sketch.pts.length > 0 && <button className="btn sm" onClick={undoSegment} title="Backspace">Undo</button>}
        <button className="btn sm" onClick={cancelSketch} title="Esc">Stop</button>
      </div>
      {segmented(sketch) && <SegmentBar />}
      </>
    );
  }
  if (mod === "vertices") return (
    <div className="banner glass" role="status">
      <span>{vertices ? <><b>Reshaping</b> {layerById(vertices.layer)?.name} {vertices.fid} · drag vertices, click a dot to add, Alt-click to delete</> : "Click a feature to edit its vertices"}</span>
      {vertices && <button className="btn sm pri" disabled={!vertices.dirty} onClick={saveVertices}>Save</button>}
      <button className="btn sm" onClick={stopModify}>{vertices?.dirty ? "Discard" : "Done"}</button>
    </div>
  );
  if (mod === "move" || mod === "rotate" || mod === "scale") {
    const what = `${moveN} feature${moveN === 1 ? "" : "s"}`;
    const live = drag && mod === "rotate" ? ` · ${Math.round((-drag.angle * 180) / Math.PI)}° clockwise` : drag && mod === "scale" ? ` · ${drag.k.toFixed(2)}×` : "";
    const how = mod === "move" ? `drag on the map to move ${what}` : mod === "rotate" ? `drag around the middle to turn ${what} (Shift: 15° steps)` : `drag away from the middle to enlarge ${what}, toward it to shrink`;
    return (
      <div className="banner glass" role="status"><span><b>{mod[0].toUpperCase() + mod.slice(1)}</b> · {how}{live}</span><button className="btn sm" onClick={stopModify}>Done</button></div>
    );
  }
  if (cogoDraw) return (
    <div className="banner glass" role="status">
      <span><b>COGO by hand</b> · click to add a {cogoDraw === "line" ? "line" : "tangent curve"} · right-click to switch, undo, close or finish · L line, C curve, Backspace undo</span>
      <button className="btn sm" onClick={() => setEdit({ cogoDraw: cogoDraw === "line" ? "curve" : "line" })}>{cogoDraw === "line" ? "Curve" : "Line"}</button>
      <button className="btn sm" onClick={() => setEdit({ cogoDraw: null })}>Done</button>
    </div>
  );
  return (
    <div className="banner glass" role="status">
      <span>{getEdit().tab === "cogo" && right === "edit" ? "COGO: enter bearings and distances in the Edit pane; the preview is drawn in purple" : "Pick a template to draw, or select features to change them"}</span>
      {right !== "edit" && <button className="btn sm pri" onClick={() => openRight("edit")}>Open the Edit pane</button>}
    </div>
  );
}

/** The segment tools along the bottom of the map while drawing a line or polygon, like a CAD sketch toolbar. */
function SegmentBar() {
  const sketch = useEdit((s) => s.sketch)!;
  const seg = useEdit((s) => s.seg);
  const busy = useEdit((s) => s.busy);
  const [typed, setTyped] = useState(false);
  const [dir, setDir] = useState("");
  const [dist, setDist] = useState("");
  const unit = useMemo(() => (sketch.pts.length ? describe(sketch.pts.slice(0, 1), []).f.unit : crsUnit() || "m"), [sketch.pts.length > 0]);
  useEffect(() => {
    const open = () => setTyped(true);
    document.addEventListener("magis:typed-segment", open);
    return () => document.removeEventListener("magis:typed-segment", open);
  }, []);
  useEffect(() => { if (typed) setTimeout(() => (document.querySelector(".segbar .typed input") as HTMLInputElement | null)?.focus(), 30); }, [typed]);
  const n = sketch.pts.length;
  const add = () => {
    const b = parseBearing(dir), d = parseFloat(dist);
    if (b == null) return toast("Type a bearing such as N 45-30-15 E, or an azimuth such as 123.5");
    if (!(d > 0)) return toast("Type a distance");
    addTyped(byDirection(sketch.pts, b, d));
    setDist(""); setDir("");
    (document.querySelector(".segbar .typed input") as HTMLInputElement | null)?.focus();
  };
  return (
    <div className="segbar glass" role="toolbar" aria-label="Segment tools" onContextMenu={(e) => { e.preventDefault(); sketchMenu(e.clientX, e.clientY); }}>
      {SEG_TOOLS.map(([k, label, hint, icon]) => (
        <button key={k} className="tb" aria-pressed={seg === k} title={`${label}: ${hint}`} aria-label={label} disabled={(k === "right" || k === "tangent") && n < 2}
          onClick={() => setEdit({ seg: k, sketch: { ...getEdit().sketch!, through: null, ghost: null } })}><I n={icon} /></button>
      ))}
      <button className="tb" aria-pressed={typed} title="Direction and distance: type a bearing and distance for the next vertex (D)" aria-label="Direction and distance" disabled={!n} onClick={() => setTyped(!typed)}><I n="bearing" /></button>
      {typed && n > 0 && (
        <form className="typed" onSubmit={(e) => { e.preventDefault(); add(); }}>
          <input value={dir} onChange={(e) => setDir(e.target.value)} placeholder="N 45-30-15 E" aria-label="Direction" onKeyDown={(e) => e.key === "Escape" && setTyped(false)} />
          <input value={dist} onChange={(e) => setDist(e.target.value)} placeholder={`Distance (${unit})`} inputMode="decimal" aria-label="Distance" onKeyDown={(e) => e.key === "Escape" && setTyped(false)} />
          <button className="btn sm">Add</button>
        </form>
      )}
      <span className="sep" />
      <button className="tb" title="Undo the last segment (Backspace)" aria-label="Undo the last segment" disabled={!n} onClick={undoSegment}><I n="undo" /></button>
      <button className="tb ok" title="Finish (double-click, Enter or F2)" aria-label="Finish" disabled={busy} onClick={finishSketch}><I n="check" /></button>
      <button className="tb no" title="Discard the sketch (Esc)" aria-label="Discard the sketch" disabled={!n} onClick={() => setEdit({ sketch: { ...sketch, pts: [], segs: [], through: null, ghost: null } })}><I n="x" /></button>
    </div>
  );
}

/** Each segment of the sketch as it's drawn: bearing and distance, and radius, arc and delta for curves. */
export function SegmentList() {
  const sketch = useEdit((s) => s.sketch);
  if (!sketch || !segmented(sketch) || sketch.pts.length < 2) return null;
  const tracked = (sketch.segs || []).reduce((k, g) => k + g.n, 0) === sketch.pts.length - 1;
  const segs = tracked ? sketch.segs! : sketch.pts.slice(1).map(() => ({ kind: "line" as const, n: 1 }));
  const { f, rows } = describe(sketch.pts, segs);
  const close = sketch.kind === "polygon" && sketch.pts.length > 2 ? describe([sketch.pts[sketch.pts.length - 1], sketch.pts[0]], [{ kind: "line", n: 1 }]).rows[0] : null;
  const total = rows.reduce((k, r) => k + (r.arc ?? r.dist), 0) + (close?.dist || 0);
  const NAME: Record<string, string> = { line: "Line", right: "Right angle", arc: "Arc", tangent: "Tangent curve", typed: "Direction" };
  const text = () => [["#", "Segment", "Direction", `Distance (${f.unit})`, "Radius", "Arc", "Delta", "Side"].join("\t"),
    ...rows.map((r, i) => [i + 1, NAME[r.kind], r.dir, r.dist.toFixed(3), r.radius?.toFixed(3) ?? "", r.arc?.toFixed(3) ?? "", r.delta ?? "", r.side ?? ""].join("\t")),
    ...(close ? [[rows.length + 1, "Closing line", close.dir, close.dist.toFixed(3), "", "", "", ""].join("\t")] : [])].join("\n");
  return (
    <div className="seglist">
      <div className="seghead"><b>Segments</b><span className="mute">{fmt(total, 2)} {f.unit} in all</span>
        <button className="tb sm" title="Copy as a table (paste into Excel)" aria-label="Copy the segments" onClick={() => navigator.clipboard.writeText(text()).then(() => toast("Copied the segments as a table"))}><I n="clipboard" size={14} /></button></div>
      <table>
        <thead><tr><th>#</th><th>Direction</th><th>Distance</th><th>Curve</th></tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} title={NAME[r.kind]}><td>{i + 1}</td><td>{r.dir}</td><td>{fmt(r.dist, 2)}</td><td>{r.radius != null ? `R ${fmt(r.radius, 2)} · arc ${fmt(r.arc!, 2)} · Δ ${r.delta} ${r.side}` : ""}</td></tr>
          ))}
          {close && <tr className="mute" title="Closes the polygon"><td>{rows.length + 1}</td><td>{close.dir}</td><td>{fmt(close.dist, 2)}</td><td>closing</td></tr>}
        </tbody>
      </table>
      {!f.projected && <p className="note">Bearings are on a local plane: set a projected coordinate system in Project settings for grid bearings.</p>}
    </div>
  );
}

/** For the right pane title bar and the layer menu. */
export function startCreatingIn(layerId: string) {
  openRight("edit");
  setEdit({ tab: "create" });
  const l = layerById(layerId);
  if (l?.geometry && writable(l.source)) startSketch(l.id, SHAPES[l.geometry as Kind][0][0]);
}
