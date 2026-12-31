// Symbology: how a layer draws, with options that fit its geometry (points, lines, polygons) or raster.
// Changes preview live on the map; Apply keeps them (one Undo step), Cancel puts the old symbol back.
import { useEffect, useMemo, useRef, useState } from "react";
import { call } from "../engine";
import { applyState, get, layerById, set, toast, type Layer } from "../store";
import { ColorField, ColorPick, swatchBg } from "./ColorPick";
import { DASHES, MARKERS, PALETTES, PATTERNS, RAMPS, classSymbol, classes, fmtNum, markerPath, layerPatchSVG, patchSVG, rampN, rasterGradient, type Cls } from "../symbols";

const close = () => set({ modal: null });

/** Show a style on the map without saving it (the engine still has the old one). */
function preview(id: string, style: any) {
  set((s) => (s.project ? { project: { ...s.project, layers: s.project.layers.map((l) => (l.id === id ? { ...l, style } : l)) } } : {}));
}

export function Patch({ geom, sym, w = 24, h = 16, title }: { geom: string; sym: any; w?: number; h?: number; title?: string }) {
  const id = useMemo(() => "pt" + Math.random().toString(36).slice(2, 8), []);
  return <svg className="patch" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden={!title} role={title ? "img" : undefined} aria-label={title} dangerouslySetInnerHTML={{ __html: patchSVG(geom, sym, w, h, id) }} />;
}

// [style, name, group]: no field, one field (univariate), two (bivariate), several (multivariate)
const DRAW: Record<string, [string, string, string][]> = {
  point: [["single", "Single symbol", ""], ["cluster", "Clusters", ""], ["categorized", "Unique values", "uni"], ["graduated", "Graduated colors", "uni"], ["proportional", "Proportional size", "uni"], ["heatmap", "Heat map", "uni"],
    ["bivariate", "Bivariate colors", "bi"], ["multivariate", "Multivariate color mix", "multi"], ["chart", "Charts", "multi"]],
  line: [["single", "Single symbol", ""], ["categorized", "Unique values", "uni"], ["graduated", "Graduated colors", "uni"], ["proportional", "Proportional width", "uni"],
    ["bivariate", "Bivariate colors", "bi"], ["multivariate", "Multivariate color mix", "multi"]],
  polygon: [["single", "Single symbol", ""], ["categorized", "Unique values", "uni"], ["graduated", "Graduated colors", "uni"], ["dots", "Dot density", "uni"],
    ["bivariate", "Bivariate colors", "bi"], ["multivariate", "Multivariate color mix", "multi"], ["chart", "Charts", "multi"]],
};
const GROUPS: [string, string][] = [["", "No field"], ["uni", "Univariate · one field"], ["bi", "Bivariate · two fields"], ["multi", "Multivariate · several fields"]];
// 3 x 3 bivariate schemes (after Joshua Stevens), low-low first, the first field across
const BIVARIATE: Record<string, string[]> = {
  "Teal and pink": ["#e8e8e8", "#ace4e4", "#5ac8c8", "#dfb0d6", "#a5add3", "#5698b9", "#be64ac", "#8c62aa", "#3b4994"],
  "Green and purple": ["#e8e8e8", "#b5c0da", "#6c83b5", "#b8d6be", "#90b2b3", "#567994", "#73ae80", "#5a9178", "#2a5a5b"],
  "Blue and orange": ["#e8e8e8", "#e4acac", "#c85a5a", "#b0d5df", "#ad9ea5", "#985356", "#64acbe", "#627f8c", "#574249"],
  "Yellow and blue": ["#e8e6f2", "#b5d3e7", "#4fadd0", "#e5b4d9", "#b8b3d8", "#3983bb", "#de4fa6", "#b03598", "#2a1a8a"],
};
const METHODS: [string, string][] = [["natural", "Natural breaks"], ["quantile", "Quantile"], ["equal", "Equal interval"], ["stddev", "Standard deviation"], ["pretty", "Round numbers"], ["manual", "Manual"]];
const MARKER_NAMES: Record<string, string> = { circle: "Circle", square: "Square", triangle: "Triangle", diamond: "Diamond", pentagon: "Pentagon", hexagon: "Hexagon", star: "Star", cross: "Cross", x: "X", pin: "Pin" };

export function SymbologyDialog({ id, tab: tab0 = "symbol" }: { id: string; tab?: string }) {
  const l0 = layerById(id);
  const orig = useRef<any>(l0?.style);
  const [st, setSt] = useState<any>(() => JSON.parse(JSON.stringify(l0?.style || {})));
  const [tab, setTab] = useState(tab0);
  const [fields, setFields] = useState<{ name: string; type: string }[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (l0?.kind === "vector") call<any[]>("layer.fields", { id }).then((f) => setFields(f.filter((x) => !x.name.startsWith("__")))).catch(() => undefined); }, [id]);
  useEffect(() => { if (l0) preview(id, st); }, [st]);
  if (!l0) return null;
  const l: Layer = { ...l0, style: st };
  const geom = l.kind === "raster" ? "raster" : l.geometry || "polygon";
  const up = (patch: any) => setSt((s: any) => ({ ...s, ...patch }));
  const cancel = () => { preview(id, orig.current); close(); };
  async function apply(andClose: boolean) {
    try {
      await call("layer.update", { id, style: st });
      orig.current = st;
      applyState(await call("project.state"));
      if (andClose) close(); else toast("Symbology applied");
    } catch (e: any) { toast(e.message); }
  }
  const tabs = l.kind === "vector" ? [["symbol", "Symbology"], ["labels", "Labels"], ["visibility", "Visibility"]] : [["symbol", "Symbology"], ["visibility", "Visibility"]];
  return (
    <div className="modal" onMouseDown={(e) => { if (e.target === e.currentTarget) cancel(); }}>
      <div className="dlg wide symdlg" role="dialog" aria-modal="true" aria-label={`Symbology · ${l.name}`}>
        <form onSubmit={(e) => e.preventDefault()}>
          <h3><span className="symhead"><svg width="24" height="18" viewBox="0 0 24 18" aria-hidden dangerouslySetInnerHTML={{ __html: layerPatchSVG(l, 24, 18) }} /></span>{l.name}<small className="geomtag">{geom === "raster" ? "Raster" : geom === "point" ? "Points" : geom === "line" ? "Lines" : "Polygons"}</small></h3>
          <div className="pseg" role="group" style={{ margin: "0 0 10px" }}>
            {tabs.map(([k, t]) => <button key={k} type="button" aria-pressed={tab === k} onClick={() => setTab(k)}>{t}</button>)}
          </div>
          <div className="symbody">
            {tab === "symbol" && (l.kind === "vector" ? <VectorSym l={l} st={st} up={up} setSt={setSt} fields={fields} busy={busy} setBusy={setBusy} /> : <RasterSym l={l} st={st} up={up} />)}
            {tab === "labels" && <LabelsTab l={l} st={st} up={up} fields={fields} />}
            {tab === "visibility" && <VisibilityTab l={l} st={st} up={up} />}
          </div>
          <div className="acts">
            <button type="button" className="btn" onClick={cancel}>Cancel</button>
            <button type="button" className="btn" onClick={() => apply(false)}>Apply</button>
            <button type="button" className="btn pri" onClick={() => apply(true)}>OK</button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ----------------------------------------------------------- small inputs
function Num({ label, value, onChange, step = 0.5, min, max, unit }: { label: string; value: number | undefined; onChange: (v: number) => void; step?: number; min?: number; max?: number; unit?: string }) {
  return <label className="fl">{label}<span className="nfw"><input type="number" step={step} min={min} max={max} value={value ?? ""} onChange={(e) => e.target.value !== "" && onChange(+e.target.value)} />{unit && <i>{unit}</i>}</span></label>;
}
function Col({ label, value, onChange }: { label: string; value: string | undefined; onChange: (v: string) => void }) {
  return <ColorField label={label} value={value} onChange={onChange} />;
}
function Seg({ value, options, onChange }: { value: string; options: [string, any][]; onChange: (v: string) => void }) {
  return <div className="seg3" role="group">{options.map(([k, t]) => <button key={k} type="button" aria-pressed={value === k} onClick={() => onChange(k)}>{t}</button>)}</div>;
}
function Slider({ label, value, onChange, min = 0, max = 1, step = 0.05, fmt = (v: number) => `${Math.round(v * 100)}%` }: { label: string; value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number; fmt?: (v: number) => string }) {
  return <label className="fl">{label} <small style={{ color: "var(--mute)" }}>{fmt(value)}</small><input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(+e.target.value)} /></label>;
}

function RampPick({ value, invert, onChange, onInvert, ramps }: { value: string; invert?: boolean; onChange: (r: string) => void; onInvert: () => void; ramps: Record<string, string[]> }) {
  return (
    <div className="ramps">
      {Object.entries(ramps).map(([k, cs]) => (
        <button key={k} type="button" title={k} aria-label={k} aria-pressed={value === k} onClick={() => onChange(k)} style={{ background: `linear-gradient(90deg,${(invert ? [...cs].reverse() : cs).join(",")})` }} />
      ))}
      <button type="button" className="btn sm" onClick={onInvert}>{invert ? "Reverse ↺" : "Reverse"}</button>
    </div>
  );
}

// ----------------------------------------------------------------- vector
function VectorSym({ l, st, up, setSt, fields, busy, setBusy }: any) {
  const geom: string = l.geometry || "polygon";
  const type = st.type || "single";
  const numeric = fields.filter((f: any) => f.type === "number");
  const cls: Cls[] = classes(l);
  async function setType(t: string) {
    if (t === "categorized") {
      const field = st.field && fields.find((f: any) => f.name === st.field) ? st.field : fields.find((f: any) => f.type !== "number")?.name || fields[0]?.name;
      if (!field) return;
      await categorize(field, { type: t });
    } else if (t === "graduated" || t === "proportional" || (t === "heatmap" && st.field)) {
      const field = numeric.find((f: any) => f.name === st.field)?.name || numeric[0]?.name;
      if (!field && t !== "heatmap") { toast("This layer has no numeric fields"); return; }
      await graduate(field, { type: t });
    } else if (t === "chart") {
      const f = (st.fields?.length ? st.fields : numeric.slice(0, 3).map((x: any) => x.name)) as string[];
      if (!f.length) { toast("Charts need numeric fields"); return; }
      up({ type: t, fields: f, colors: f.map((_, i) => st.colors?.[i] || PALETTES.Tableau[i % 12]), chart: st.chart || "pie", size: st.size ?? 36 });
    } else if (t === "bivariate") {
      if (numeric.length < 2) { toast("Bivariate colors need two numeric fields"); return; }
      const f1 = numeric.find((f: any) => f.name === st.field)?.name || numeric[0].name;
      const f2 = numeric.find((f: any) => f.name === st.field2 && f.name !== f1)?.name || numeric.find((f: any) => f.name !== f1).name;
      await bivariate(f1, f2, st.scheme && BIVARIATE[st.scheme] ? st.scheme : "Teal and pink");
    } else if (t === "multivariate") {
      const f = (st.fields?.length ? st.fields : numeric.slice(0, 3).map((x: any) => x.name)).slice(0, 3) as string[];
      if (!f.length) { toast("A color mix needs numeric fields"); return; }
      await multivariate(f);
    } else if (t === "dots") {
      const field = numeric.find((f: any) => f.name === st.field)?.name || numeric[0]?.name;
      if (!field) { toast("Dot density needs a numeric field"); return; }
      const s = await call<any>("layer.field_stats", { id: l.id, field, method: "quantile", classes: 5 }).catch(() => null);
      const per = s ? Math.max(1, +(Number((s.max || 1) / 60).toPrecision(1))) : 1;
      up({ type: t, field, per, dot_color: st.dot_color || "#1d1d1f", dot_size: 1.6 });
    } else up({ type: t, ...(t === "single" ? {} : {}) });
  }
  async function bivariate(f1: string, f2: string, scheme: string) {
    setBusy(true);
    try {
      const [a, b] = await Promise.all([f1, f2].map((f) => call<any>("layer.field_stats", { id: l.id, field: f, method: "quantile", classes: 3 })));
      if (!a?.breaks || !b?.breaks) { toast("Those fields have no numbers"); return; }
      up({ type: "bivariate", field: f1, field2: f2, breaks: a.breaks, breaks2: b.breaks, scheme, colors: [...BIVARIATE[scheme]], labels: {} });
    } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  async function multivariate(fs: string[]) {
    setBusy(true);
    try {
      const stats = await Promise.all(fs.map((f) => call<any>("layer.field_stats", { id: l.id, field: f, method: "equal", classes: 2 })));
      up({ type: "multivariate", fields: fs, mins: stats.map((s) => s?.min ?? 0), maxs: stats.map((s) => s?.max ?? 1) });
    } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  async function categorize(field: string, extra: any = {}) {
    setBusy(true);
    try {
      const cats = await call<any[]>("layer.categories", { id: l.id, field });
      const pal = PALETTES[st.palette || "Pastel"] || PALETTES.Pastel;
      const colors: Record<string, string> = {};
      const fromRamp = st.cat_ramp ? rampN(st.cat_ramp, Math.max(2, Math.min(40, cats.length)), st.invert) : null;
      cats.slice(0, 40).forEach((c, i) => { colors[c.value] = (st.field === field && st.colors?.[c.value]) || (fromRamp ? fromRamp[i] : pal[i % pal.length]); });
      up({ ...extra, field, colors, labels: {}, other: st.other || "#9aa0a6" });
    } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  async function graduate(field: string | undefined, extra: any = {}, opts: { method?: string; classes?: number; ramp?: string; invert?: boolean } = {}) {
    const t = extra.type || type;
    if (!field) { up({ ...extra, field: undefined }); return; }
    setBusy(true);
    try {
      const method = opts.method ?? st.method ?? "natural";
      const n = opts.classes ?? st.classes ?? 5;
      const s = await call<any>("layer.field_stats", { id: l.id, field, method: method === "manual" ? "quantile" : method, classes: n });
      if (!s) { toast("That field has no numbers"); return; }
      const patch: any = { ...extra, field, min: s.min, max: s.max };
      if (t === "graduated") {
        const breaks = method === "manual" && st.field === field && st.breaks?.length ? st.breaks : s.breaks;
        Object.assign(patch, { method, classes: n, breaks, colors: rampN(opts.ramp ?? st.ramp ?? "Yellow to red", Math.max(1, breaks.length - 1), opts.invert ?? st.invert), labels: {} });
      }
      up(patch);
    } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  const setClassColor = (c: Cls, i: number, color: string) => {
    if (type === "categorized") { if (c.value == null) up({ other: color }); else up({ colors: { ...st.colors, [c.value]: color } }); }
    else if (type === "graduated") up({ colors: st.colors.map((x: string, k: number) => (k === i ? color : x)) });
  };
  const setClassLabel = (c: Cls, i: number, label: string) => {
    if (type === "categorized" && c.value != null) up({ labels: { ...(st.labels || {}), [c.value]: label } });
    else if (type === "graduated") up({ labels: { ...(st.labels || {}), [i]: label } });
  };
  return (
    <div className="symgrid">
      <div>
        <div className="g2">
          <label className="fl">Draw with<select value={type} onChange={(e) => setType(e.target.value)}>
            {GROUPS.map(([g, gt]) => {
              const opts = (DRAW[geom] || DRAW.polygon).filter((d) => d[2] === g);
              return opts.length ? <optgroup key={g} label={gt}>{opts.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</optgroup> : null;
            })}
          </select></label>
          {type !== "single" && type !== "cluster" && type !== "chart" && type !== "bivariate" && type !== "multivariate" && (
            <label className="fl">{type === "heatmap" ? "Weight by" : "Field"}
              <select value={st.field || ""} onChange={(e) => (type === "categorized" ? categorize(e.target.value) : graduate(e.target.value || undefined))}>
                {type === "heatmap" && <option value="">Each point counts once</option>}
                {(type === "categorized" ? fields : numeric).map((f: any) => <option key={f.name} value={f.name}>{f.name}</option>)}
              </select>
            </label>
          )}
        </div>
        {type === "graduated" && (
          <>
            <div className="g2">
              <label className="fl">Method<select value={st.method || "natural"} onChange={(e) => graduate(st.field, {}, { method: e.target.value })}>{METHODS.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></label>
              <label className="fl">Classes<select value={st.classes || Math.max(1, (st.breaks?.length || 6) - 1)} onChange={(e) => graduate(st.field, {}, { classes: +e.target.value })}>{[2, 3, 4, 5, 6, 7, 8, 9].map((n) => <option key={n}>{n}</option>)}</select></label>
            </div>
            <div className="fl">Color ramp</div>
            <RampPick ramps={RAMPS} value={st.ramp || "Yellow to red"} invert={st.invert} onChange={(r) => up({ ramp: r, colors: rampN(r, st.colors?.length || 5, st.invert) })} onInvert={() => up({ invert: !st.invert, colors: [...(st.colors || [])].reverse() })} />
          </>
        )}
        {type === "categorized" && (
          <div className="g2">
            <label className="fl">Colors<select value={st.cat_ramp ? `ramp:${st.cat_ramp}` : st.palette || "Pastel"} onChange={(e) => {
              const v = e.target.value, keys = Object.keys(st.colors || {});
              if (v.startsWith("ramp:")) { const r = v.slice(5), cs = rampN(r, Math.max(2, keys.length), st.invert); up({ cat_ramp: r, palette: undefined, colors: Object.fromEntries(keys.map((k, i) => [k, cs[i]])) }); }
              else { const pal = PALETTES[v]; up({ palette: v, cat_ramp: undefined, colors: Object.fromEntries(keys.map((k, i) => [k, pal[i % pal.length]])) }); }
            }}>
              <optgroup label="Color schemes">{Object.keys(PALETTES).map((p) => <option key={p} value={p}>{p}</option>)}</optgroup>
              <optgroup label="Color ramps">{Object.keys(RAMPS).map((r) => <option key={r} value={`ramp:${r}`}>{r}</option>)}</optgroup>
            </select></label>
            <label className="chk" style={{ alignSelf: "end" }}><input type="checkbox" checked={st.show_other !== false} onChange={(e) => up({ show_other: e.target.checked })} />Show all other values</label>
          </div>
        )}
        {type === "categorized" && st.cat_ramp && (
          <>
            <div className="fl">Color ramp, in the order of the values</div>
            <RampPick ramps={RAMPS} value={st.cat_ramp} invert={st.invert} onChange={(r) => { const keys = Object.keys(st.colors || {}), cs = rampN(r, Math.max(2, keys.length), st.invert); up({ cat_ramp: r, colors: Object.fromEntries(keys.map((k, i) => [k, cs[i]])) }); }}
              onInvert={() => { const keys = Object.keys(st.colors || {}), cs = rampN(st.cat_ramp, Math.max(2, keys.length), !st.invert); up({ invert: !st.invert, colors: Object.fromEntries(keys.map((k, i) => [k, cs[i]])) }); }} />
          </>
        )}
        {type === "bivariate" && <BivariateSym st={st} up={up} numeric={numeric} busy={busy} onFields={(a: string, b: string) => bivariate(a, b, st.scheme || "Teal and pink")} onScheme={(s: string) => up({ scheme: s, colors: [...BIVARIATE[s]] })} />}
        {type === "multivariate" && <MultiSym st={st} numeric={numeric} onFields={multivariate} />}
        {cls.length > 0 && type !== "heatmap" && type !== "cluster" && type !== "bivariate" && type !== "multivariate" && (
          <div className="classes">
            <div className="clh"><span>Symbol</span><span>{type === "graduated" ? "From" : type === "categorized" ? "Value" : "Size"}</span><span>Label</span></div>
            {cls.map((c, i) => (
              <div key={i} className="clr">
                {type !== "proportional"
                  ? <ColorPick className="clsw" label={`Color of ${c.label}`} value={c.color} onChange={(v) => setClassColor(c, i, v)}><Patch geom={geom} sym={classSymbol(l, c)} w={28} h={18} /></ColorPick>
                  : <span className="clsw"><Patch geom={geom} sym={classSymbol(l, c)} w={28} h={18} /></span>}
                {type === "graduated"
                  ? <input type="number" step="any" value={st.breaks?.[i] == null ? "" : +(+st.breaks[i]).toFixed(2)} aria-label="Class starts at" onChange={(e) => up({ method: "manual", breaks: st.breaks.map((x: number, k: number) => (k === i ? +e.target.value : x)) })} />
                  : <span className="clv" title={c.value ?? c.label}>{type === "proportional" ? `${fmtNum(c.size || 0)} px` : c.value ?? "—"}</span>}
                <input value={c.label} aria-label="Label in the legend" disabled={type === "proportional"} onChange={(e) => setClassLabel(c, i, e.target.value)} />
                {type === "categorized" && c.value != null && <button type="button" className="x" aria-label={`Remove ${c.value}`} onClick={() => { const colors = { ...st.colors }; delete colors[c.value!]; up({ colors }); }}>×</button>}
              </div>
            ))}
            {type === "graduated" && st.breaks?.length > 0 && <p className="note" style={{ margin: "4px 0 0" }}>Highest value {fmtNum(st.breaks[st.breaks.length - 1])}. Edit a class start to set breaks by hand.</p>}
            {type === "categorized" && <div className="acts" style={{ justifyContent: "flex-start" }}><button type="button" className="btn sm" disabled={busy} onClick={() => categorize(st.field)}>Add all values</button></div>}
          </div>
        )}
      </div>
      <div className="symcol">
        <div className="grp">{type === "single" ? "Symbol" : type === "heatmap" ? "Heat map" : type === "cluster" ? "Clusters" : "Symbol for every class"}</div>
        {type === "chart" && <ChartSym st={st} up={up} fields={numeric} geom={geom} />}
        {type === "dots" && <DotSym st={st} up={up} />}
        {geom === "point" && type !== "chart" && <PointSym st={st} up={up} type={type} sample={cls[0]?.color} fields={numeric} lid={l.id} />}
        {geom === "line" && <LineSym st={st} up={up} type={type} sample={cls[0]?.color} />}
        {geom === "polygon" && type !== "chart" && <PolySym st={st} up={up} type={type} sample={cls[0]?.color} fields={numeric} />}
      </div>
    </div>
  );
}

function BivariateSym({ st, up, numeric, busy, onFields, onScheme }: any) {
  const n = Math.max(1, (st.breaks?.length || 4) - 1), cols: string[] = st.colors || [];
  return (
    <div className="bivar">
      <div className="g2">
        <label className="fl">Across (first field)<select value={st.field} disabled={busy} onChange={(e) => onFields(e.target.value, st.field2)}>{numeric.map((f: any) => <option key={f.name} disabled={f.name === st.field2}>{f.name}</option>)}</select></label>
        <label className="fl">Up (second field)<select value={st.field2} disabled={busy} onChange={(e) => onFields(st.field, e.target.value)}>{numeric.map((f: any) => <option key={f.name} disabled={f.name === st.field}>{f.name}</option>)}</select></label>
      </div>
      <label className="fl">Colors<select value={st.scheme || "Teal and pink"} onChange={(e) => onScheme(e.target.value)}>{Object.keys(BIVARIATE).map((k) => <option key={k}>{k}</option>)}</select></label>
      <div className="bivgrid" aria-label="Bivariate legend: click a square to change its color">
        <span className="bv-y">{st.field2} →</span>
        <div className="bv-cells" style={{ gridTemplateColumns: `repeat(${n}, 34px)` }}>
          {Array.from({ length: n }, (_, r) => n - 1 - r).flatMap((j) => Array.from({ length: n }, (_, i) => (
            <ColorPick key={`${i}-${j}`} className="bv-cell" label={`${st.field} class ${i + 1}, ${st.field2} class ${j + 1}`} value={cols[j * n + i]}
              onChange={(v) => up({ colors: cols.map((c, k) => (k === j * n + i ? v : c)) })}><span style={{ background: swatchBg(cols[j * n + i]) }} /></ColorPick>
          )))}
        </div>
        <span className="bv-x">{st.field} →</span>
      </div>
      <p className="note" style={{ margin: "4px 0 0" }}>Each field is split into thirds (quantiles). The corner squares show where both are low, both high, or one high and the other low.</p>
    </div>
  );
}

function MultiSym({ st, numeric, onFields }: any) {
  const fs: string[] = st.fields || [];
  const CH = [["Red", "#ff3b30"], ["Green", "#34c759"], ["Blue", "#0a84ff"]];
  return (
    <div>
      {CH.map(([name, c], i) => (
        <label key={name} className="fl"><span><i className="mvdot" style={{ background: c }} />{name}: more of</span>
          <select value={fs[i] || ""} onChange={(e) => { const nf = [...fs]; nf[i] = e.target.value; onFields(nf.filter(Boolean)); }}>
            {i > 0 && <option value="">(none)</option>}
            {numeric.map((f: any) => <option key={f.name} value={f.name}>{f.name}</option>)}
          </select>
        </label>
      ))}
      <p className="note" style={{ margin: "4px 0 0" }}>Each feature mixes red, green and blue by how high its values are (from the field's lowest to highest), so similar features get similar colors.</p>
    </div>
  );
}

function ChartSym({ st, up, fields, geom }: any) {
  const on: string[] = st.fields || [];
  const cols: string[] = st.colors || [];
  const toggle = (name: string, yes: boolean) => {
    const f = yes ? [...on, name] : on.filter((x) => x !== name);
    up({ fields: f, colors: f.map((x) => cols[on.indexOf(x)] || PALETTES.Tableau[f.indexOf(x) % 12]) });
  };
  return (
    <>
      <div className="seg full" style={{ margin: "4px 0 8px" }}>{[["pie", "Pie"], ["donut", "Donut"], ["bar", "Bars"]].map(([k, t]) => <button key={k} type="button" aria-pressed={(st.chart || "pie") === k} onClick={() => up({ chart: k })}>{t}</button>)}</div>
      <div className="fl">Fields in the chart</div>
      <div className="chartf">
        {fields.map((f: any) => {
          const i = on.indexOf(f.name);
          return (
            <label key={f.name} className="chk">
              <input type="checkbox" checked={i >= 0} onChange={(e) => toggle(f.name, e.target.checked)} />
              {i >= 0 && <ColorPick label={`Color for ${f.name}`} value={cols[i] || "#888888"} onChange={(v) => up({ colors: cols.map((c, k) => (k === i ? v : c)) })} />}
              {f.name}
            </label>
          );
        })}
      </div>
      <Num label="Size" value={st.size ?? 36} min={10} max={120} step={2} onChange={(v) => up({ size: v })} unit="px" />
      <label className="chk"><input type="checkbox" checked={st.scale_by_total !== false} onChange={(e) => up({ scale_by_total: e.target.checked })} />Size by the total of the fields</label>
      {geom === "polygon" && <Col label="Polygon fill" value={st.fill || "#f2f2f7"} onChange={(v) => up({ fill: v })} />}
      <p className="note">Charts show the fields' values for each feature{geom === "polygon" ? ", at the middle of each polygon" : ""}. Bars are scaled to each field's largest value.</p>
    </>
  );
}

function DotSym({ st, up }: any) {
  return (
    <>
      <div className="g2">
        <Num label="One dot equals" value={st.per ?? 1} min={0} step={1} onChange={(v) => up({ per: Math.max(1e-6, v) })} />
        <Num label="Dot size" value={st.dot_size ?? 1.6} min={0.5} max={6} step={0.2} onChange={(v) => up({ dot_size: v })} unit="px" />
        <Col label="Dot color" value={st.dot_color || "#1d1d1f"} onChange={(v) => up({ dot_color: v })} />
        <Col label="Polygon fill" value={st.fill || "#f2f2f7"} onChange={(v) => up({ fill: v })} />
      </div>
      <p className="note">Dots are placed at random inside each polygon, one for every {st.per ?? 1} of {st.field}. They show density, not exact locations.</p>
    </>
  );
}

function PointSym({ st, up, type, fields, lid, sample }: any) {
  const file = useRef<HTMLInputElement>(null);
  if (type === "heatmap") return (
    <>
      <div className="fl">Colors</div>
      <RampPick ramps={RAMPS} value={st.ramp || "Heat"} onChange={(r) => up({ ramp: r })} onInvert={() => undefined} />
      <Slider label="Radius" value={st.heat_radius ?? 24} min={4} max={80} step={1} fmt={(v) => `${v} px`} onChange={(v) => up({ heat_radius: v })} />
      <Slider label="Intensity" value={st.intensity ?? 1} min={0.2} max={4} step={0.1} fmt={(v) => v.toFixed(1)} onChange={(v) => up({ intensity: v })} />
      <p className="note">The points appear when you zoom in close, so you can still pick them.</p>
    </>
  );
  const marker = st.marker || "circle";
  return (
    <>
      <div className="markers" role="group" aria-label="Shape">
        {MARKERS.map((m) => (
          <button key={m} type="button" title={MARKER_NAMES[m]} aria-label={MARKER_NAMES[m]} aria-pressed={marker === m} onClick={() => up({ marker: m })}>
            <svg width="22" height="22" viewBox="0 0 22 22"><path d={markerPath(m, 11, m === "pin" ? 10 : 11, m === "pin" ? 6.5 : 8)} fill={type === "single" ? st.fill || "#9aa0a6" : "#8e8e93"} stroke={st.stroke || "#fff"} strokeWidth="1.2" /></svg>
          </button>
        ))}
        <button type="button" title="Your own picture" aria-label="Your own picture" aria-pressed={marker === "image"} onClick={() => (st.marker_src && marker !== "image" ? up({ marker: "image" }) : file.current?.click())}>
          {st.marker_src ? <img src={st.marker_src} alt="" width={20} height={20} /> : <span style={{ fontSize: 11 }}>Img</span>}
        </button>
        <input ref={file} type="file" accept="image/png,image/svg+xml,image/jpeg,image/webp" hidden onChange={async (e) => {
          const f = e.target.files?.[0]; e.target.value = "";
          if (!f) return;
          try { up({ marker: "image", marker_src: await shrinkIcon(f) }); } catch { toast("That picture could not be read"); }
        }} />
      </div>
      {marker === "image" && <p className="note" style={{ marginTop: 0 }}>Pictures keep their own colors. <button type="button" className="lnk" style={{ display: "inline" }} onClick={() => file.current?.click()}>Replace picture</button></p>}
      <div className="g2">
        {type === "proportional"
          ? <><Num label="Smallest size" value={(st.sizes || [3, 16])[0]} onChange={(v) => up({ sizes: [v, (st.sizes || [3, 16])[1]] })} unit="px" /><Num label="Largest size" value={(st.sizes || [3, 16])[1]} onChange={(v) => up({ sizes: [(st.sizes || [3, 16])[0], v] })} unit="px" /></>
          : <Num label="Size" value={st.radius ?? 5} min={1} max={60} onChange={(v) => up({ radius: v })} unit="px" />}
        {(type === "single" || type === "proportional" || type === "cluster") && marker !== "image" && <Col label="Color" value={st.fill} onChange={(v) => up({ fill: v })} />}
        {marker !== "image" && <Col label="Outline" value={st.stroke || "#ffffff"} onChange={(v) => up({ stroke: v })} />}
        {marker !== "image" && <Num label="Outline width" value={st.stroke_width ?? 1.5} min={0} max={6} onChange={(v) => up({ stroke_width: v })} unit="px" />}
        {marker !== "circle" && <Num label="Rotation" value={st.rotation ?? 0} step={5} onChange={(v) => up({ rotation: v })} unit="°" />}
        {marker !== "circle" && <label className="fl">Rotate by field<select value={st.rotation_field || ""} onChange={(e) => up({ rotation_field: e.target.value || undefined })}><option value="">None</option>{fields.map((f: any) => <option key={f.name}>{f.name}</option>)}</select></label>}
      </div>
      {type === "cluster" && (
        <div className="g2">
          <Col label="Cluster color" value={st.cluster_color || st.fill} onChange={(v) => up({ cluster_color: v })} />
          <Num label="Cluster distance" value={st.cluster_radius ?? 50} step={5} min={10} max={200} onChange={(v) => up({ cluster_radius: v })} unit="px" />
        </div>
      )}
      <Slider label="Opacity" value={st.opacity ?? 1} onChange={(v) => up({ opacity: v })} />
      <div className="symprev" key={lid}><Patch geom="point" sym={{ ...st, fill: (type !== "single" && type !== "proportional" && sample) || st.fill || "#9aa0a6" }} w={64} h={44} /></div>
    </>
  );
}

function LineSym({ st, up, type, sample }: any) {
  const dash = st.dash === true ? "dash" : st.dash || "solid";
  return (
    <>
      <div className="dashes" role="group" aria-label="Line style">
        {Object.keys(DASHES).map((k) => (
          <button key={k} type="button" aria-pressed={dash === k} title={k} onClick={() => up({ dash: k })}>
            <svg width="44" height="10"><line x1="2" y1="5" x2="42" y2="5" stroke="currentColor" strokeWidth="2.2" strokeDasharray={DASHES[k]?.map((x) => x * 2.2).join(" ")} /></svg>
          </button>
        ))}
      </div>
      <div className="g2">
        {(type === "single" || type === "proportional") && <Col label="Color" value={st.stroke} onChange={(v) => up({ stroke: v })} />}
        {type === "proportional"
          ? <><Num label="Thinnest" value={(st.sizes || [1, 8])[0]} onChange={(v) => up({ sizes: [v, (st.sizes || [1, 8])[1]] })} unit="px" /><Num label="Thickest" value={(st.sizes || [1, 8])[1]} onChange={(v) => up({ sizes: [(st.sizes || [1, 8])[0], v] })} unit="px" /></>
          : <Num label="Width" value={st.width ?? 2} min={0.25} max={30} step={0.25} onChange={(v) => up({ width: v })} unit="px" />}
        <label className="fl">Ends<select value={st.cap || "round"} onChange={(e) => up({ cap: e.target.value })}><option value="round">Round</option><option value="butt">Flat</option><option value="square">Square</option></select></label>
        <Num label="Offset" value={st.offset ?? 0} step={0.5} onChange={(v) => up({ offset: v || undefined })} unit="px" />
      </div>
      <label className="chk"><input type="checkbox" checked={!!st.casing} onChange={(e) => up({ casing: e.target.checked ? "#ffffff" : undefined })} />Casing (an outline around the line)</label>
      {st.casing && <div className="g2"><Col label="Casing color" value={st.casing} onChange={(v) => up({ casing: v })} /><Num label="Casing width" value={st.casing_width ?? 1} min={0.25} step={0.25} onChange={(v) => up({ casing_width: v })} unit="px" /></div>}
      <label className="chk"><input type="checkbox" checked={!!st.arrows} onChange={(e) => up({ arrows: e.target.checked })} />Direction arrows</label>
      {st.arrows && <Num label="Arrow spacing" value={st.arrow_spacing ?? 90} step={10} min={20} onChange={(v) => up({ arrow_spacing: v })} unit="px" />}
      <Slider label="Opacity" value={st.opacity ?? 1} onChange={(v) => up({ opacity: v })} />
      <div className="symprev"><Patch geom="line" sym={{ ...st, stroke: (type !== "single" && type !== "proportional" && sample) || st.stroke || "#5aa9e6" }} w={96} h={36} /></div>
    </>
  );
}

function PolySym({ st, up, type, fields, sample }: any) {
  return (
    <>
      <div className="g2">
        {type === "single" && <Col label="Fill" value={st.fill} onChange={(v) => up({ fill: v })} />}
        <Col label="Outline" value={st.stroke} onChange={(v) => up({ stroke: v })} />
        <Num label="Outline width" value={st.width ?? 1.2} min={0} max={12} step={0.25} onChange={(v) => up({ width: v })} unit="px" />
        <label className="fl">Outline style<select value={st.outline_dash || "solid"} onChange={(e) => up({ outline_dash: e.target.value })}><option value="solid">Solid</option><option value="dash">Dashed</option><option value="dot">Dotted</option><option value="dashdot">Dash dot</option><option value="long">Long dash</option></select></label>
      </div>
      <Slider label="Fill opacity" value={st.fill_opacity ?? 0.6} onChange={(v) => up({ fill_opacity: v })} />
      <label className="chk"><input type="checkbox" checked={!!st.no_fill} onChange={(e) => up({ no_fill: e.target.checked })} />Outline only (no fill)</label>
      <div className="fl">Hatch</div>
      <div className="hatches" role="group" aria-label="Hatch">
        {PATTERNS.map((p) => (
          <button key={p} type="button" title={p} aria-label={p} aria-pressed={(st.pattern || "none") === p} onClick={() => up({ pattern: p })}>
            <svg width="26" height="18" dangerouslySetInnerHTML={{ __html: patchSVG("polygon", { fill: "#ffffff", fill_opacity: 1, stroke: "#8e8e93", width: 1, pattern: p, pattern_color: "#3a3a3c" }, 26, 18, "h" + p) }} />
          </button>
        ))}
      </div>
      {st.pattern && st.pattern !== "none" && <Col label="Hatch color" value={st.pattern_color || st.stroke} onChange={(v) => up({ pattern_color: v })} />}
      <div className="grp" style={{ paddingTop: 8 }}>3D</div>
      <label className="chk"><input type="checkbox" checked={!!st.extrude?.on} onChange={(e) => up({ extrude: { ...(st.extrude || {}), on: e.target.checked, field: st.extrude?.field || fields[0]?.name } })} />Extrude in 3D by a field</label>
      {st.extrude?.on && (
        <div className="g2">
          <label className="fl">Height field<select value={st.extrude.field || ""} onChange={(e) => up({ extrude: { ...st.extrude, field: e.target.value } })}>{fields.map((f: any) => <option key={f.name}>{f.name}</option>)}</select></label>
          <Num label="Multiply by" value={st.extrude.scale ?? 1} step={0.1} onChange={(v) => up({ extrude: { ...st.extrude, scale: v } })} />
        </div>
      )}
      <div className="symprev"><Patch geom="polygon" sym={{ ...st, fill: (type !== "single" && sample) || st.fill || "#9fd0f5" }} w={72} h={44} /></div>
    </>
  );
}

async function shrinkIcon(f: File): Promise<string> {
  const url = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = rej; r.readAsDataURL(f); });
  if (/svg/.test(f.type)) return url;
  const img = new Image();
  await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
  const n = 64, c = document.createElement("canvas");
  c.width = c.height = n;
  const k = Math.min(n / img.width, n / img.height);
  c.getContext("2d")!.drawImage(img, (n - img.width * k) / 2, (n - img.height * k) / 2, img.width * k, img.height * k);
  return c.toDataURL("image/png");
}

// ----------------------------------------------------------------- labels
function LabelsTab({ l, st, up, fields }: any) {
  const lab = { on: false, size: 11, color: "#3a3a3c", halo: true, ...(st.label || {}) };
  const setL = (patch: any) => up({ label: { ...lab, ...patch } });
  useEffect(() => { if (!lab.field && fields.length) setL({ field: fields.find((f: any) => /name|label|id/i.test(f.name))?.name || fields[0].name }); }, [fields.length]);
  const geom = l.geometry;
  return (
    <div className="symgrid">
      <div>
        <label className="chk"><input type="checkbox" checked={!!lab.on} onChange={(e) => setL({ on: e.target.checked })} />Label features</label>
        <div className="g2">
          <label className="fl">Field<select value={lab.field || ""} onChange={(e) => setL({ field: e.target.value })}>{fields.map((f: any) => <option key={f.name}>{f.name}</option>)}</select></label>
          <Num label="Size" value={lab.size} min={6} max={48} step={1} onChange={(v) => setL({ size: v })} unit="px" />
          <label className="fl">Before<input value={lab.prefix || ""} onChange={(e) => setL({ prefix: e.target.value })} placeholder="e.g. Lot " /></label>
          <label className="fl">After<input value={lab.suffix || ""} onChange={(e) => setL({ suffix: e.target.value })} placeholder="e.g.  ac" /></label>
          <Col label="Color" value={lab.color} onChange={(v) => setL({ color: v })} />
          <Num label="Letter spacing" value={lab.spacing ?? 0} step={0.05} onChange={(v) => setL({ spacing: v })} unit="em" />
        </div>
        <div className="g2">
          <label className="chk"><input type="checkbox" checked={!!lab.bold} onChange={(e) => setL({ bold: e.target.checked, italic: e.target.checked ? false : lab.italic })} />Bold</label>
          <label className="chk"><input type="checkbox" checked={!!lab.italic} onChange={(e) => setL({ italic: e.target.checked, bold: e.target.checked ? false : lab.bold })} />Italic</label>
          <label className="chk"><input type="checkbox" checked={!!lab.uppercase} onChange={(e) => setL({ uppercase: e.target.checked })} />All capitals</label>
          <label className="chk"><input type="checkbox" checked={!!lab.overlap} onChange={(e) => setL({ overlap: e.target.checked })} />Allow overlapping labels</label>
        </div>
      </div>
      <div className="symcol">
        <div className="grp">Halo</div>
        <label className="chk"><input type="checkbox" checked={lab.halo !== false} onChange={(e) => setL({ halo: e.target.checked })} />Halo around the text</label>
        {lab.halo !== false && <div className="g2"><Col label="Halo color" value={lab.halo_color || "#ffffff"} onChange={(v) => setL({ halo_color: v })} /><Num label="Halo width" value={lab.halo_width ?? 1.4} step={0.2} min={0} onChange={(v) => setL({ halo_width: v })} unit="px" /></div>}
        <div className="grp" style={{ paddingTop: 8 }}>Placement</div>
        {geom === "point" && <label className="fl">Position<select value={lab.position || "top"} onChange={(e) => setL({ position: e.target.value })}>{[["center", "On the point"], ["top", "Above"], ["bottom", "Below"], ["left", "Left"], ["right", "Right"], ["top-right", "Above right"], ["top-left", "Above left"], ["bottom-right", "Below right"], ["bottom-left", "Below left"]].map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></label>}
        {geom === "line" && <p className="note">Labels follow the lines.</p>}
        {geom === "polygon" && <p className="note">Labels sit inside the polygons.</p>}
        <Num label="Wrap after" value={lab.max_width ?? 10} step={1} min={2} onChange={(v) => setL({ max_width: v })} unit="em" />
        <ZoomRange label="Show labels from" value={lab.min_zoom} onChange={(v) => setL({ min_zoom: v })} />
        <ZoomRange label="Hide labels past" value={lab.max_zoom} onChange={(v) => setL({ max_zoom: v })} max />
        <div className="labprev" style={{ fontSize: lab.size, color: lab.color, fontWeight: lab.bold ? 600 : 400, fontStyle: lab.italic ? "italic" : "normal", letterSpacing: `${lab.spacing ?? 0}em`, textTransform: lab.uppercase ? "uppercase" : "none", textShadow: lab.halo !== false ? `0 0 ${lab.halo_width ?? 1.4}px ${lab.halo_color || "#fff"}, 0 0 ${lab.halo_width ?? 1.4}px ${lab.halo_color || "#fff"}` : "none" }}>{lab.prefix || ""}Sample{lab.suffix || ""}</div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------- visibility
function scaleAt(z: number) {
  const lat = get().project?.view?.center?.[1] ?? 30;
  return Math.round((40075016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** z) * 96 / 0.0254 / 100) * 100;
}
/** The zoom at which the map shows 1:den (the inverse of scaleAt). */
function zoomAt(den: number) {
  const lat = get().project?.view?.center?.[1] ?? 30;
  return Math.log2(((40075016.686 * Math.cos((lat * Math.PI) / 180)) / 512) * (96 / 0.0254) / den);
}
function ZoomRange({ label, value, onChange, max }: { label: string; value?: number; onChange: (v: number | undefined) => void; max?: boolean }) {
  const custom = value != null && !Number.isInteger(value);
  return (
    <label className="fl">{label}
      <select value={value ?? ""} onChange={(e) => {
        const v = e.target.value;
        if (v === "custom") {
          const t = window.prompt("Scale, 1:", value != null ? String(scaleAt(value)) : "2400");
          const den = Number(String(t || "").replace(/[^0-9.]/g, ""));
          if (den > 0) onChange(Math.round(zoomAt(den) * 1000) / 1000);
          return;
        }
        onChange(v === "" ? undefined : +v);
      }}>
        <option value="">{max ? "No limit (all the way in)" : "Any scale"}</option>
        {custom && <option value={value}>1:{scaleAt(value!).toLocaleString()}</option>}
        {Array.from({ length: 20 }, (_, i) => i + 3).map((z) => <option key={z} value={z}>1:{scaleAt(z).toLocaleString()} (zoom {z})</option>)}
        <option value="custom">Type a scale…</option>
      </select>
    </label>
  );
}
function VisibilityTab({ l, st, up }: any) {
  return (
    <div className="symgrid">
      <div>
        <p className="note" style={{ marginTop: 0 }}>Hide this layer when the map is zoomed out or in past a scale, so busy layers only draw where they make sense. Layout map frames follow these too, so each page of a map series shows what suits its scale; choose <i>Type a scale…</i> for an exact 1:N.</p>
        <div className="g2">
          <ZoomRange label="Draw when zoomed in past" value={st.min_zoom} onChange={(v) => up({ min_zoom: v })} />
          <ZoomRange label="Stop drawing past" value={st.max_zoom} onChange={(v) => up({ max_zoom: v })} max />
        </div>
        {l.kind === "raster" && <p className="note">Scale limits apply to vector layers. Use transparency for rasters.</p>}
      </div>
      <div className="symcol"><p className="note">Layer transparency is in the Contents pane, under the layer.</p></div>
    </div>
  );
}

// ----------------------------------------------------------------- raster
const RRAMPS = ["terrain", "hypsometric", "gray", "viridis", "magma", "inferno", "plasma", "cividis", "turbo", "mako", "spectral", "blues", "greens", "ice", "bathymetry", "red-green", "brown-teal", "purple-orange", "slope", "aspect", "mars"];
function RasterSym({ l, st, up }: any) {
  const [info, setInfo] = useState<any>(null);
  useEffect(() => { call<any>("raster.info", { id: l.id }).then(setInfo).catch(() => undefined); }, [l.id]);
  const band = st.band || 1;
  const bs = info?.stats?.[band - 1];
  const type = st.type || "stretch";
  async function classify(patch: any = {}) {
    const method = patch.method ?? st.method ?? "equal", n = patch.classes ?? st.classes ?? 5;
    try {
      const r = await call<any>("raster.class_breaks", { id: l.id, method: method === "manual" ? "equal" : method, classes: n, band });
      if (!r) return;
      const breaks = method === "manual" && st.breaks?.length ? st.breaks : r.breaks;
      up({ type: "classified", method, classes: n, breaks, colors: rampN(gradientOf(patch.ramp ?? st.ramp ?? "terrain"), breaks.length - 1, patch.invert ?? st.invert), ramp: patch.ramp ?? st.ramp ?? "terrain", ...patch });
    } catch (e: any) { toast(e.message); }
  }
  const gradientOf = (r: string) => rasterGradient({ ...l, style: { ramp: r } } as Layer);
  const stretch = (how: string) => {
    if (!bs) return;
    if (how === "minmax") up({ min: bs.min, max: bs.max, stretch: how });
    else if (how === "clip") up({ min: bs.p2 ?? bs.min, max: bs.p98 ?? bs.max, stretch: how });
    else if (how === "stddev") up({ min: Math.max(bs.min, bs.mean - 2 * bs.std), max: Math.min(bs.max, bs.mean + 2 * bs.std), stretch: how });
  };
  const rampObj = Object.fromEntries(RRAMPS.map((r) => [r, gradientOf(r)]));
  return (
    <div className="symgrid">
      <div>
        <div className="g2">
          <label className="fl">Draw as<select value={type} onChange={(e) => (e.target.value === "classified" ? classify() : up({ type: e.target.value }))}>
            <option value="stretch">Stretched color ramp</option><option value="classified">Classified</option><option value="unique">Unique values</option>{(info?.count || 0) >= 3 && <option value="rgb">RGB composite</option>}
          </select></label>
          {info?.count > 1 && type !== "rgb" && <label className="fl">Band<select value={band} onChange={(e) => up({ band: +e.target.value })}>{Array.from({ length: info.count }, (_, i) => <option key={i} value={i + 1}>Band {i + 1}</option>)}</select></label>}
        </div>
        {(type === "stretch" || type === "classified") && (
          <>
            <div className="fl">Color ramp</div>
            <RampPick ramps={rampObj} value={st.ramp || "terrain"} invert={st.invert}
              onChange={(r) => (type === "classified" ? classify({ ramp: r }) : up({ ramp: r }))}
              onInvert={() => (type === "classified" ? up({ invert: !st.invert, colors: [...(st.colors || [])].reverse() }) : up({ invert: !st.invert }))} />
          </>
        )}
        {type === "stretch" && (
          <>
            <label className="fl">Stretch</label>
            <Seg value={st.stretch || "custom"} options={[["minmax", "Min–max"], ["clip", "2–98%"], ["stddev", "2 std dev"], ["custom", "Custom"]]} onChange={(v) => (v === "custom" ? up({ stretch: v }) : stretch(v))} />
            <div className="g2">
              <Num label="Low value" value={st.min} step={0.1} onChange={(v) => up({ min: v, stretch: "custom" })} />
              <Num label="High value" value={st.max} step={0.1} onChange={(v) => up({ max: v, stretch: "custom" })} />
            </div>
            <Slider label="Gamma" value={st.gamma ?? 1} min={0.2} max={3} step={0.05} fmt={(v) => v.toFixed(2)} onChange={(v) => up({ gamma: v })} />
            {bs && <p className="note">Band values {fmtNum(bs.min)} to {fmtNum(bs.max)}, mean {fmtNum(bs.mean)}.</p>}
          </>
        )}
        {type === "classified" && (
          <>
            <div className="g2">
              <label className="fl">Method<select value={st.method || "equal"} onChange={(e) => classify({ method: e.target.value })}>{METHODS.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></label>
              <label className="fl">Classes<select value={st.classes || 5} onChange={(e) => classify({ classes: +e.target.value })}>{[2, 3, 4, 5, 6, 7, 8, 9, 10, 12].map((n) => <option key={n}>{n}</option>)}</select></label>
            </div>
            <div className="classes">
              {(st.colors || []).map((c: string, i: number) => (
                <div key={i} className="clr">
                  <ColorPick className="clsw" label={`Class ${i + 1} color`} value={c} onChange={(v) => up({ colors: st.colors.map((x: string, k: number) => (k === i ? v : x)) })}><span className="rsw" style={{ background: swatchBg(c) }} /></ColorPick>
                  <input type="number" step="any" value={st.breaks?.[i] == null ? "" : +(+st.breaks[i]).toFixed(2)} aria-label="Class starts at" onChange={(e) => up({ method: "manual", breaks: st.breaks.map((x: number, k: number) => (k === i ? +e.target.value : x)) })} />
                  <span className="clv">to {fmtNum(st.breaks?.[i + 1] ?? 0)}</span>
                </div>
              ))}
            </div>
          </>
        )}
        {type === "rgb" && <label className="fl">Bands (red, green, blue)<input value={(st.bands || [1, 2, 3]).join(", ")} onChange={(e) => up({ bands: e.target.value.split(/[ ,]+/).map(Number).filter(Boolean) })} /></label>}
        {type === "unique" && <p className="note">Each value gets its own color.</p>}
      </div>
      <div className="symcol">
        {(type === "stretch" || type === "classified") && (
          <>
            <div className="grp">Hillshade</div>
            <label className="chk"><input type="checkbox" checked={!!st.hillshade} onChange={(e) => up({ hillshade: e.target.checked })} />Blend with hillshade</label>
            {st.hillshade && (
              <>
                <Slider label="Sun direction" value={st.hs_azimuth ?? 315} min={0} max={360} step={5} fmt={(v) => `${v}°`} onChange={(v) => up({ hs_azimuth: v })} />
                <Slider label="Sun height" value={st.hs_altitude ?? 45} min={5} max={90} step={1} fmt={(v) => `${v}°`} onChange={(v) => up({ hs_altitude: v })} />
                <Slider label="Exaggeration" value={st.hs_exaggeration ?? 1} min={0.2} max={6} step={0.1} fmt={(v) => `${v.toFixed(1)}×`} onChange={(v) => up({ hs_exaggeration: v })} />
              </>
            )}
          </>
        )}
        {type !== "rgb" && (
          <>
            <div className="grp">3D surface</div>
            <label className="chk" title="Raise the map by this raster's values in 3D: a DEM, a canopy height model, a population surface…">
              <input type="checkbox" checked={!!st.surface} onChange={(e) => { up({ surface: e.target.checked, surface_exag: st.surface_exag ?? 1 }); if (e.target.checked) set({ scene: true }); }} />Show as a 3D surface (raise it by its values)
            </label>
            {st.surface && (
              <>
                <Slider label="Height exaggeration" value={st.surface_exag ?? 1} min={0.5} max={100} step={0.5} fmt={(v) => `${v}×`} onChange={(v) => up({ surface_exag: v })} />
                <p className="note">Shown in 3D (the 3D button on the map). Turn exaggeration up for small heights such as trees or buildings over flat ground. Only one raster is the surface at a time: the top one with this on.</p>
              </>
            )}
          </>
        )}
        <div className="symprev"><span className="rprev" style={{ background: `linear-gradient(90deg,${(type === "classified" ? st.colors || [] : rasterGradient(l)).join(",")})` }} /></div>
      </div>
    </div>
  );
}
