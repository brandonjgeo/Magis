// Widgets on a web map: summaries, charts, histograms, category filters, a time slider and feature lists.
// They follow the map: what they count is what's in view, and a filter widget filters the map itself.
// suggestWidgets looks at a layer's fields and offers the widgets that make sense for its data.
import { useMemo, useState } from "react";
import { Chart, type Datum } from "../apps/charts";
import { I } from "../ui";
import { fmtNum } from "./symbols";
import type { MapWidgetDef, WebLayer, WebMap } from "./style";

const PAL = ["#0a84ff", "#ff9f0a", "#30d158", "#bf5af2", "#ff375f", "#64d2ff", "#ffd60a", "#ac8e68", "#5e5ce6", "#66d4cf"];
export const WIDGET_TYPES: [MapWidgetDef["type"], string, string][] = [
  ["summary", "Summary", "How many features are in view, and a total or average of a number field"],
  ["chart", "Chart by category", "Counts (or a sum) for each value of a category field; click a bar to filter"],
  ["histogram", "Histogram", "How a number field is spread across ranges; click a range to filter"],
  ["filter", "Category filter", "Show only the features with the values you pick"],
  ["time", "Time slider", "Show the features between two dates"],
  ["list", "Feature list", "The features in view, sorted by a field; click one to zoom to it"],
];

type FieldInfo = { name: string; kind: "number" | "category" | "date" | "text" | "id"; distinct: number };
const looksDate = (v: any) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) && !isNaN(Date.parse(v));

/** What each field holds, from a sample of features. */
export function profileFields(fc: any): FieldInfo[] {
  const fs = (fc?.features || []).slice(0, 2000);
  if (!fs.length) return [];
  const names = [...new Set<string>(fs.flatMap((f: any) => Object.keys(f.properties || {})))].filter((k: string) => !k.startsWith("__") && k !== "_attachments") as string[];
  return names.map((name) => {
    const vals = fs.map((f: any) => f.properties?.[name]).filter((v: any) => v !== null && v !== undefined && v !== "");
    const distinct = new Set(vals.map(String)).size;
    const nums = vals.filter((v: any) => typeof v === "number" || (typeof v === "string" && v.trim() !== "" && isFinite(+v)));
    let kind: FieldInfo["kind"] = "text";
    if (vals.length && vals.filter(looksDate).length / vals.length > 0.8) kind = "date";
    else if (vals.length && nums.length / vals.length > 0.9) kind = /(^|_)(id|fid|objectid|gid|oid)$/i.test(name) || (distinct === vals.length && distinct > 20 && nums.every((v: any) => Number.isInteger(+v))) ? "id" : distinct <= 12 && distinct < vals.length / 3 ? "category" : "number";
    else if (distinct >= 2 && distinct <= 25 && distinct < Math.max(3, vals.length / 2)) kind = "category";
    return { name, kind, distinct };
  });
}

const nice = (s: string) => s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

/** The widgets that make sense for a layer's data, best first. */
export function suggestWidgets(l: WebLayer, fc: any): (MapWidgetDef & { why: string })[] {
  const fs = profileFields(fc);
  const id = () => "w" + Math.random().toString(36).slice(2, 9);
  const nums = fs.filter((f) => f.kind === "number"), cats = fs.filter((f) => f.kind === "category"), dates = fs.filter((f) => f.kind === "date");
  const name = fs.find((f) => /name|title|label|address/i.test(f.name) && f.kind === "text");
  const out: (MapWidgetDef & { why: string })[] = [];
  out.push({ id: id(), type: "summary", layer: l.id, ...(nums[0] ? { agg: "sum", vfield: nums[0].name } : {}), title: `${l.title} in view`, why: nums[0] ? `Counts features in view and totals ${nums[0].name}` : "Counts the features in view" });
  for (const c of cats.slice(0, 2)) out.push({ id: id(), type: "chart", layer: l.id, field: c.name, agg: "count", title: `${l.title} by ${nice(c.name)}`, why: `${c.name} has ${c.distinct} values: a chart shows how many of each` });
  if (cats[0]) out.push({ id: id(), type: "filter", layer: l.id, field: cats[0].name, title: `Filter by ${nice(cats[0].name)}`, why: `Pick ${cats[0].name} values to filter the map` });
  for (const n of nums.slice(0, 2)) out.push({ id: id(), type: "histogram", layer: l.id, field: n.name, title: `${nice(n.name)} ranges`, why: `${n.name} is a measurement: see how it's spread` });
  if (dates[0]) out.push({ id: id(), type: "time", layer: l.id, field: dates[0].name, title: `${nice(dates[0].name)}`, why: `${dates[0].name} holds dates: slide through time` });
  if (fc?.features?.length > 3) out.push({ id: id(), type: "list", layer: l.id, field: name?.name || fs.find((f) => f.kind === "text")?.name, vfield: nums[0]?.name, title: `${l.title} list`, why: "Lists features in view; click to zoom" });
  return out;
}

// ------------------------------------------------------------------------------------------------ filters
export type WFilter = { kind: "eq"; values: string[] } | { kind: "range"; min: number; max: number } | { kind: "time"; from: string; to: string };
/** The map filter (a MapLibre expression per layer) from every widget's choice. */
export function widgetFilters(wm: WebMap, chosen: Record<string, WFilter | undefined>): Record<string, any> {
  const byLayer: Record<string, any[]> = {};
  for (const w of wm.widgets || []) {
    const c = chosen[w.id];
    if (!c || !w.field) continue;
    const get = ["get", w.field];
    const e = c.kind === "eq" ? ["in", ["to-string", get], ["literal", c.values]]
      : c.kind === "range" ? ["all", [">=", ["to-number", get, -1e308], c.min], ["<", ["to-number", get, 1e308], c.max]]
      : ["all", [">=", ["to-string", get], c.from], ["<=", ["slice", ["to-string", get], 0, 10], c.to]];
    (byLayer[w.layer] ||= []).push(e);
  }
  return Object.fromEntries(Object.entries(byLayer).map(([k, es]) => [k, es.length === 1 ? es[0] : ["all", ...es]]));
}
function passes(f: any, w: MapWidgetDef, c?: WFilter) {
  if (!c || !w.field) return true;
  const v = f.properties?.[w.field];
  if (c.kind === "eq") return c.values.includes(String(v));
  if (c.kind === "range") { const n = Number(v); return isFinite(n) && n >= c.min && n < c.max; }
  const s = String(v ?? "");
  return s >= c.from && s.slice(0, 10) <= c.to;
}

function bbox(f: any): number[] {
  if (f.__bb) return f.__bb;
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  const walk = (x: any) => { if (typeof x[0] === "number") { a = Math.min(a, x[0]); c = Math.max(c, x[0]); b = Math.min(b, x[1]); d = Math.max(d, x[1]); } else x.forEach(walk); };
  if (f.geometry?.coordinates) walk(f.geometry.coordinates);
  Object.defineProperty(f, "__bb", { value: [a, b, c, d], enumerable: false });
  return f.__bb;
}

// ---------------------------------------------------------------------------------------------- the cards
export function MapWidgets({ wm, data, extent, chosen, onChoose, onZoom, editing, onRemove }: {
  wm: WebMap; data: Map<string, any>; extent: number[] | null; chosen: Record<string, WFilter | undefined>;
  onChoose: (id: string, f: WFilter | undefined) => void; onZoom: (b: number[]) => void; editing: boolean; onRemove: (id: string) => void;
}) {
  const [shut, setShut] = useState<Record<string, boolean>>({});
  const ws = wm.widgets || [];
  if (!ws.length) return null;
  return (
    <div className="mwidgets" aria-label="Map widgets">
      {ws.map((w) => {
        const l = wm.layers.find((x) => x.id === w.layer);
        const fc = l ? data.get(l.item || l.url || "") : null;
        // features in view, through every other widget's filter on the same layer (a widget doesn't filter itself)
        const others = ws.filter((o) => o.layer === w.layer && o.id !== w.id);
        const fs: any[] = (fc?.features || []).filter((f: any) => {
          if (extent) { const b = bbox(f); if (!(b[0] <= extent[2] && b[2] >= extent[0] && b[1] <= extent[3] && b[3] >= extent[1])) return false; }
          return others.every((o) => passes(f, o, chosen[o.id]));
        });
        return (
          <section key={w.id} className={"mw" + (shut[w.id] ? " shut" : "")}>
            <header>
              <button className="mwt" onClick={() => setShut({ ...shut, [w.id]: !shut[w.id] })} aria-expanded={!shut[w.id]}><b>{w.title || l?.title || "Widget"}</b></button>
              {chosen[w.id] && <button className="lnk small" onClick={() => onChoose(w.id, undefined)}>Clear</button>}
              {editing && <button className="icon sm" aria-label="Remove widget" title="Remove widget" onClick={() => onRemove(w.id)}><I n="x" size={13} /></button>}
            </header>
            {!shut[w.id] && (!l ? <p className="mute small">Its layer was removed.</p> : !fc ? <p className="mute small">Loading…</p> : <Body w={w} fs={fs} all={fc.features || []} c={chosen[w.id]} set={(f) => onChoose(w.id, f)} onZoom={onZoom} />)}
          </section>
        );
      })}
    </div>
  );
}

function Body({ w, fs, all, c, set, onZoom }: { w: MapWidgetDef; fs: any[]; all: any[]; c?: WFilter; set: (f: WFilter | undefined) => void; onZoom: (b: number[]) => void }) {
  const vals = (f: string) => fs.map((x) => x.properties?.[f]);
  switch (w.type) {
    case "summary": {
      const shown = fs.filter((f) => passes(f, w, c));
      const nums = w.vfield ? vals(w.vfield).map(Number).filter(isFinite) : [];
      const tot = nums.reduce((a, b) => a + b, 0);
      return (
        <div className="mwsum">
          <div><b>{shown.length.toLocaleString()}</b><small>in view of {all.length.toLocaleString()}</small></div>
          {w.vfield && <div><b>{fmtNum(w.agg === "avg" ? tot / (nums.length || 1) : tot)}</b><small>{w.agg === "avg" ? "average" : "total"} {w.vfield}</small></div>}
        </div>
      );
    }
    case "chart": case "filter": {
      if (!w.field) return null;
      const m = new Map<string, number>();
      for (const f of fs) {
        const k = String(f.properties?.[w.field] ?? "(blank)");
        const add = w.agg === "sum" && w.vfield ? Number(f.properties?.[w.vfield]) || 0 : 1;
        m.set(k, (m.get(k) || 0) + add);
      }
      const d: Datum[] = [...m].map(([key, value]) => ({ key, value })).sort((a, b) => b.value - a.value).slice(0, 15);
      const picked = c?.kind === "eq" ? c.values : [];
      if (w.type === "chart") return <div className="mwchart"><Chart kind="bar" data={d} colors={PAL} active={picked[0] || null} onPick={(k) => set(picked[0] === k ? undefined : { kind: "eq", values: [k] })} valueLabel={w.title} /></div>;
      return (
        <div className="mwfilter">
          {d.map((x) => (
            <label key={x.key} className="chk"><input type="checkbox" checked={picked.includes(x.key)} onChange={(e) => {
              const v = e.target.checked ? [...picked, x.key] : picked.filter((p) => p !== x.key);
              set(v.length ? { kind: "eq", values: v } : undefined);
            }} />{x.key}<small>{x.value}</small></label>
          ))}
        </div>
      );
    }
    case "histogram": {
      if (!w.field) return null;
      const src = all.map((f) => Number(f.properties?.[w.field!])).filter(isFinite);
      if (!src.length) return <p className="mute small">No numbers in {w.field}.</p>;
      const lo = Math.min(...src), hi = Math.max(...src), n = 8, step = (hi - lo) / n || 1;
      const inView = vals(w.field).map(Number).filter(isFinite);
      const d: Datum[] = Array.from({ length: n }, (_, i) => {
        const a = lo + i * step, b = i === n - 1 ? hi + 1e-9 : a + step;
        return { key: `${fmtNum(a)}–${fmtNum(i === n - 1 ? hi : b)}`, value: inView.filter((v) => v >= a && v < b).length };
      });
      const act = c?.kind === "range" ? d[Math.round((c.min - lo) / step)]?.key : null;
      return <div className="mwchart"><Chart kind="column" data={d} colors={["#0a84ff"]} active={act} onPick={(k) => {
        const i = d.findIndex((x) => x.key === k);
        set(act === k ? undefined : { kind: "range", min: lo + i * step, max: i === n - 1 ? hi + 1e-9 : lo + (i + 1) * step });
      }} valueLabel="features" /></div>;
    }
    case "time": {
      if (!w.field) return null;
      const ds = all.map((f) => String(f.properties?.[w.field!] ?? "").slice(0, 10)).filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s)).sort();
      if (!ds.length) return <p className="mute small">No dates in {w.field}.</p>;
      const first = ds[0], last = ds[ds.length - 1];
      const day = (s: string) => Math.round(Date.parse(s) / 864e5), iso = (d: number) => new Date(d * 864e5).toISOString().slice(0, 10);
      const from = c?.kind === "time" ? c.from : first, to = c?.kind === "time" ? c.to : last;
      return (
        <div className="mwtime">
          <div className="row"><span>{from}</span><span className="grow" /><span>{to}</span></div>
          <input type="range" aria-label="From" min={day(first)} max={day(last)} value={day(from)} onChange={(e) => set({ kind: "time", from: iso(Math.min(+e.target.value, day(to))), to })} />
          <input type="range" aria-label="To" min={day(first)} max={day(last)} value={day(to)} onChange={(e) => set({ kind: "time", from, to: iso(Math.max(+e.target.value, day(from))) })} />
        </div>
      );
    }
    case "list": {
      const rows = fs.filter((f) => passes(f, w, c)).slice();
      if (w.vfield) rows.sort((a, b) => (Number(b.properties?.[w.vfield!]) || 0) - (Number(a.properties?.[w.vfield!]) || 0));
      return (
        <div className="mwlist">
          {rows.slice(0, 60).map((f, i) => (
            <button key={i} onClick={() => { const b = bbox(f); onZoom(b); }}>
              <b>{String(f.properties?.[w.field || ""] ?? `Feature ${i + 1}`)}</b>{w.vfield && <span>{fmtNum(Number(f.properties?.[w.vfield]) || 0)}</span>}
            </button>
          ))}
          {!rows.length && <p className="mute small">Nothing in view.</p>}
        </div>
      );
    }
  }
}

/** The editor's list: widgets on the map, and the ones that suit each layer. */
export function WidgetPanel({ wm, data, onChange }: { wm: WebMap; data: Map<string, any>; onChange: (ws: MapWidgetDef[]) => void }) {
  const vec = wm.layers.filter((l) => l.kind === "vector");
  const [layer, setLayer] = useState(vec[0]?.id || "");
  const l = vec.find((x) => x.id === layer) || vec[0];
  const fc = l ? data.get(l.item || l.url || "") : null;
  const sug = useMemo(() => (l && fc ? suggestWidgets(l, fc) : []), [l?.id, fc]);
  const ws = wm.widgets || [];
  const fields = useMemo(() => profileFields(fc), [fc]);
  const [type, setType] = useState<MapWidgetDef["type"]>("chart");
  const [field, setField] = useState("");
  const has = (s: MapWidgetDef) => ws.some((w) => w.type === s.type && w.layer === s.layer && w.field === s.field);
  if (!vec.length) return <p className="mute small">Add a feature layer first: widgets summarize and filter its features.</p>;
  return (
    <div className="wpanel">
      {ws.length > 0 && <>
        <h4>On this map</h4>
        {ws.map((w, i) => (
          <div key={w.id} className="wrow">
            <span className="grow"><b>{w.title}</b><small>{WIDGET_TYPES.find((t) => t[0] === w.type)?.[1]}{w.field ? ` · ${w.field}` : ""}</small></span>
            <button className="icon sm" disabled={i === 0} aria-label="Move up" onClick={() => { const a = [...ws]; [a[i - 1], a[i]] = [a[i], a[i - 1]]; onChange(a); }}><I n="up" size={13} /></button>
            <button className="icon sm" aria-label="Remove" onClick={() => onChange(ws.filter((x) => x.id !== w.id))}><I n="x" size={13} /></button>
          </div>
        ))}
      </>}
      <h4>Suggested for</h4>
      <select value={l?.id} onChange={(e) => setLayer(e.target.value)} aria-label="Layer">{vec.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}</select>
      {!fc && <p className="mute small">Loading its features…</p>}
      {sug.map((s) => (
        <div key={s.id} className="wrow">
          <span className="grow"><b>{s.title}</b><small>{s.why}</small></span>
          <button className="btn sm" disabled={has(s)} onClick={() => { const { why, ...w } = s; void why; onChange([...ws, w]); }}>{has(s) ? "Added" : "Add"}</button>
        </div>
      ))}
      <details className="wcustom">
        <summary>Make your own</summary>
        <select value={type} onChange={(e) => setType(e.target.value as any)} aria-label="Widget type">{WIDGET_TYPES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select>
        <select value={field} onChange={(e) => setField(e.target.value)} aria-label="Field">
          <option value="">{type === "summary" ? "No number field" : "Choose a field"}</option>
          {fields.filter((f) => type === "histogram" || type === "summary" ? f.kind === "number" : type === "time" ? f.kind === "date" : f.kind !== "id").map((f) => <option key={f.name} value={f.name}>{f.name} ({f.kind})</option>)}
        </select>
        <button className="btn sm pri" disabled={!l || (type !== "summary" && !field)} onClick={() => {
          const id = "w" + Math.random().toString(36).slice(2, 9);
          const t = WIDGET_TYPES.find((x) => x[0] === type)![1];
          onChange([...ws, type === "summary" ? { id, type, layer: l!.id, agg: "sum", vfield: field || undefined, title: `${l!.title} in view` } : { id, type, layer: l!.id, field, agg: "count", title: `${t}: ${nice(field)}` }]);
        }}>Add widget</button>
      </details>
      <p className="mute small">Widgets count what's in view and update as you pan. Chart, histogram, filter and time widgets filter the map for everyone looking at it.</p>
    </div>
  );
}
