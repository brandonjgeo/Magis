// Dashboards: indicators, charts, gauges, tables, lists, category selectors, maps, text and images
// on a grid. Selecting a category or a chart bar filters every widget that uses the same layer,
// and widgets can follow the map's extent. The same component shows a dashboard and builds it.
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { AskAI, useAI } from "../ai";
import { api, can, fileUrl, type Item } from "../api";
import { err, toast, useApp } from "../state";
import { go, href, openPath } from "../router";
import { I, ItemPicker, Modal, Spinner, Empty, ColorField, Segmented, AccessBadge, ImageField, Views } from "../ui";
import { RichEdit, RichView } from "../rich";
import MapView, { useLayerData, fmtValue } from "../map/MapView";
import Legend from "../map/Legend";
import { useWebMap } from "../map/useWebMap";
import type { View, WebLayer } from "../map/style";
import { PALETTES, fmtNum } from "../map/symbols";
import { bid } from "../pages/Create";
import { ShareDialog } from "../pages/ItemPage";
import { Chart, Gauge, type Datum } from "./charts";
import { FONTS } from "../theme";

type Widget = { id: string; type: string; x: number; y: number; w: number; h: number; title: string; cfg: any };
type Dash = { theme: any; columns: number; row: number; widgets: Widget[]; header?: { show?: boolean; title?: string; subtitle?: string } };
type Filter = { source: string; field: string; value: string };

export const DASH_THEMES: Record<string, { label: string; bg: string; panel: string; text: string; accent: string; palette: string }> = {
  light: { label: "Light", bg: "#eef1f5", panel: "#ffffff", text: "#1c2430", accent: "#0a6cff", palette: "Cool" },
  dark: { label: "Dark", bg: "#0f1318", panel: "#1a2028", text: "#e6ebf0", accent: "#4cc3ff", palette: "Cool" },
  midnight: { label: "Midnight", bg: "#0b1026", panel: "#141b3a", text: "#e7e9ff", accent: "#ffb547", palette: "Bold" },
  sand: { label: "Sand", bg: "#f4efe6", panel: "#fffdf8", text: "#2c261d", accent: "#b85c2c", palette: "Earth" },
  ops: { label: "Operations", bg: "#121212", panel: "#1e1e1e", text: "#f0f0f0", accent: "#39d98a", palette: "Bold" },
};
function dashVars(t: any): CSSProperties {
  const p = DASH_THEMES[t?.preset] || DASH_THEMES.light;
  const v = { ...p, ...Object.fromEntries(Object.entries(t || {}).filter(([, x]) => x)) } as any;
  return { "--d-bg": v.bg, "--d-panel": v.panel, "--d-text": v.text, "--d-accent": v.accent, "--d-font": FONTS[v.font || "system"]?.css } as any;
}
const paletteOf = (t: any) => PALETTES[t?.palette || (DASH_THEMES[t?.preset] || DASH_THEMES.light).palette] || PALETTES.Cool;

const WIDGETS: [string, string, string, number, number][] = [
  ["map", "map", "Map", 6, 8], ["indicator", "number", "Indicator", 3, 3], ["chart", "chart", "Chart", 6, 6], ["gauge", "gauge", "Gauge", 3, 4],
  ["selector", "filter", "Category selector", 3, 3], ["list", "list", "List", 3, 7], ["table", "table", "Table", 6, 6], ["legend", "legend", "Legend", 3, 5],
  ["text", "text", "Text", 4, 3], ["image", "image", "Image", 3, 4],
];

// ------------------------------------------------------------------ data
export function aggregate(fs: any[], agg: string, field?: string): number {
  if (agg === "count" || !field) return fs.length;
  const v = fs.map((f) => Number(f.properties?.[field])).filter((x) => isFinite(x));
  if (agg === "distinct") return new Set(fs.map((f) => f.properties?.[field])).size;
  if (!v.length) return 0;
  if (agg === "sum") return v.reduce((a, b) => a + b, 0);
  if (agg === "avg") return v.reduce((a, b) => a + b, 0) / v.length;
  if (agg === "min") return Math.min(...v);
  if (agg === "max") return Math.max(...v);
  return fs.length;
}
const AGGS: [string, string][] = [["count", "Count of features"], ["sum", "Sum"], ["avg", "Average"], ["min", "Minimum"], ["max", "Maximum"], ["distinct", "Count of distinct values"]];

function fbox(f: any): number[] {
  if (f.__bbox) return f.__bbox;
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  const walk = (x: any) => { if (typeof x[0] === "number") { a = Math.min(a, x[0]); c = Math.max(c, x[0]); b = Math.min(b, x[1]); d = Math.max(d, x[1]); } else x.forEach(walk); };
  if (f.geometry?.coordinates) walk(f.geometry.coordinates);
  Object.defineProperty(f, "__bbox", { value: [a, b, c, d], enumerable: false });
  return f.__bbox;
}
const inExtent = (f: any, e: number[]) => { const b = fbox(f); return b[0] <= e[2] && b[2] >= e[0] && b[1] <= e[3] && b[3] >= e[1]; };

function groups(fs: any[], field: string, agg: string, vfield?: string, sort = "value", limit = 12): Datum[] {
  const m = new Map<string, any[]>();
  for (const f of fs) { const k = String(f.properties?.[field] ?? "(blank)"); if (!m.has(k)) m.set(k, []); m.get(k)!.push(f); }
  let out = [...m].map(([key, g]) => ({ key, value: aggregate(g, agg, vfield) }));
  if (sort === "value") out.sort((a, b) => b.value - a.value);
  else out.sort((a, b) => (isFinite(+a.key) && isFinite(+b.key) ? +a.key - +b.key : a.key.localeCompare(b.key)));
  return limit ? out.slice(0, limit) : out;
}

// ------------------------------------------------------------------ app
export default function DashboardApp({ id, edit }: { id: string; edit: boolean }) {
  const user = useApp((s) => s.user);
  const [item, setItem] = useState<Item | null>(null);
  const [dash, setDash] = useState<Dash | null>(null);
  const [missing, setMissing] = useState("");
  const [dirty, setDirty] = useState(false);
  const [share, setShare] = useState(false);
  const [themeOpen, setThemeOpen] = useState(false);
  const askOn = useAI("ask");
  const [ask, setAsk] = useState(false);
  useEffect(() => { api.item(id, !edit).then((it) => { setItem(it); setDash({ theme: { preset: "light" }, columns: 12, row: 56, widgets: [], ...it.data }); }).catch((e) => setMissing(e.message)); }, [id]);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  if (missing) return <main className="page narrow"><Empty icon="lock" title="This dashboard isn't available">{missing}</Empty></main>;
  if (!item || !dash) return <div className="boot"><Spinner /></div>;
  const editing = edit && !!item.can_edit;
  const save = async () => { try { setItem(await api.updateItem(item.id, { data: dash })); setDirty(false); toast("Dashboard saved"); } catch (e) { err(e); } };
  return (
    <div className="dashapp" style={dashVars(dash.theme)}>
      <header className="dhead">
        <a className="sback" href={href(editing ? `/item/${item.id}` : "/gallery")} aria-label="Back"><I n="left" /></a>
        <div className="dtitle">
          {editing ? <input value={dash.header?.title ?? item.title} onChange={(e) => { setDash({ ...dash, header: { ...dash.header, title: e.target.value } }); setDirty(true); }} aria-label="Dashboard title" />
            : <b>{dash.header?.title || item.title} <Views n={item.views} /></b>}
          {editing ? <input className="dsub" value={dash.header?.subtitle || ""} placeholder="Subtitle (optional)" onChange={(e) => { setDash({ ...dash, header: { ...dash.header, subtitle: e.target.value } }); setDirty(true); }} />
            : dash.header?.subtitle && <small>{dash.header.subtitle}</small>}
        </div>
        <div className="grow" />
        {askOn && <button className="sbtn" onClick={() => setAsk(!ask)} aria-pressed={ask} title="Ask AI about this dashboard's data"><I n="sparkle" size={15} />Ask</button>}
        {editing ? <>
          {dirty && <span className="small op">Unsaved</span>}
          <button className="sbtn" onClick={() => setThemeOpen(true)}><I n="palette" size={15} />Theme</button>
          <button className="sbtn" onClick={() => setShare(true)}><I n="globe" size={15} />Share <AccessBadge a={item.access} /></button>
          <a className="sbtn" href={href(openPath("dashboard", item.id))} onClick={(e) => { if (dirty && !confirm("Leave without saving?")) e.preventDefault(); }}>Preview</a>
          <button className="sbtn pri" onClick={save}><I n="check" size={15} />Save</button>
        </> : <>
          {item.can_edit && <a className="sbtn" href={href(openPath("dashboard", item.id, true))}><I n="edit" size={15} />Edit</a>}
          {can.create(user) && !item.can_edit && <button className="sbtn" onClick={async () => { try { const c = await api.copyItem(item.id); go(openPath("dashboard", c.id, true)); } catch (e) { err(e); } }}><I n="copy" size={15} />Copy</button>}
        </>}
      </header>
      <DashboardView data={dash} edit={editing} onChange={(d) => { setDash(d); setDirty(true); }} />
      {share && <ShareDialog it={item} onClose={() => setShare(false)} onSave={async (p) => { try { setItem(await api.updateItem(item.id, p)); setShare(false); toast("Sharing updated"); } catch (e) { err(e); } }} />}
      {ask && <AskAI title={dash.header?.title || item.title} about={`A dashboard with widgets: ${dash.widgets.map((w) => `${w.type}${w.title ? ` "${w.title}"` : ""}${w.cfg?.field ? ` of ${w.cfg.field}` : ""}`).join(", ")}.`}
        load={async () => Promise.all([...new Set(dash.widgets.map((w) => w.cfg?.source).filter(Boolean) as string[])].slice(0, 10).map(async (s) => ({ name: await api.item(s).then((i) => i.title).catch(() => "layer"), fc: await api.layerData(s).catch(() => ({ features: [] })) })))} onClose={() => setAsk(false)} />}
      {themeOpen && <DashTheme t={dash.theme} onClose={() => setThemeOpen(false)} onChange={(theme) => { setDash({ ...dash, theme }); setDirty(true); }} />}
    </div>
  );
}

/** The grid of widgets. Also embedded in stories. */
export function DashboardView({ data, edit = false, onChange }: { data: Partial<Dash>; edit?: boolean; onChange?: (d: Dash) => void }) {
  const d: Dash = { theme: { preset: "light" }, columns: 12, row: 56, widgets: [], ...data };
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1200);
  const [filters, setFilters] = useState<Record<string, Filter>>({});
  const [extent, setExtent] = useState<number[] | null>(null);
  const [selId, setSelId] = useState<string | null>(null); // the highlighted widget
  const [panelId, setPanelId] = useState<string | null>(null); // the widget whose settings are open (from its gear)
  const [palette, setPalette] = useState(false);
  useEffect(() => {
    const ro = new ResizeObserver(() => setWidth(box.current?.clientWidth || 1200));
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, []);
  const sources = [...new Set(d.widgets.map((w) => w.cfg?.source).filter(Boolean))];
  const pseudo = useMemo(() => sources.map((s) => ({ id: s, item: s, kind: "vector" } as WebLayer)), [sources.join()]);
  const data_ = useLayerData(pseudo);
  const stack = width < 720;
  const colW = width / d.columns;
  const rows = Math.max(8, ...d.widgets.map((w) => w.y + w.h));
  const setW = (w: Widget) => onChange?.({ ...d, widgets: d.widgets.map((x) => (x.id === w.id ? w : x)) });
  const pal = paletteOf(d.theme);

  /** Features of a source after the filters from other widgets (and the map extent if wanted). */
  const featuresFor = (w: Widget) => {
    const fc = data_.get(w.cfg?.source);
    if (!fc) return null;
    let fs: any[] = fc.features;
    const wh = w.cfg?.where;
    if (wh?.field && wh.value !== undefined && wh.value !== "") fs = fs.filter((x) => String(x.properties?.[wh.field] ?? "(blank)") === String(wh.value));
    for (const [wid, f] of Object.entries(filters)) if (wid !== w.id && f.source === w.cfg.source) fs = fs.filter((x) => String(x.properties?.[f.field] ?? "(blank)") === f.value);
    if (w.cfg?.extent && extent) fs = fs.filter((x) => inExtent(x, extent));
    return fs;
  };
  const pick = (w: Widget, field: string, value: string | null) => {
    setFilters((f) => {
      const n = { ...f };
      if (value === null || (n[w.id]?.value === value && n[w.id]?.field === field)) delete n[w.id];
      else n[w.id] = { source: w.cfg.source, field, value };
      return n;
    });
  };

  function startDrag(e: React.PointerEvent, w: Widget, mode: "move" | "size") {
    if (!edit || stack) return;
    e.preventDefault(); e.stopPropagation();
    const sx = e.clientX, sy = e.clientY, o = { ...w };
    const mv = (ev: PointerEvent) => {
      const dx = Math.round((ev.clientX - sx) / colW), dy = Math.round((ev.clientY - sy) / d.row);
      if (mode === "move") setW({ ...o, x: Math.max(0, Math.min(d.columns - o.w, o.x + dx)), y: Math.max(0, o.y + dy) });
      else setW({ ...o, w: Math.max(2, Math.min(d.columns - o.x, o.w + dx)), h: Math.max(2, o.h + dy) });
    };
    const up = () => { window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); };
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
  }
  function add(type: string) {
    const [, , label, w, h] = WIDGETS.find((x) => x[0] === type)!;
    const y = Math.max(0, ...d.widgets.map((x) => x.y + x.h));
    const firstSource = d.widgets.find((x) => x.cfg?.source)?.cfg.source;
    const cfg: any = { source: ["text", "image", "map", "legend"].includes(type) ? undefined : firstSource };
    if (type === "indicator") Object.assign(cfg, { agg: "count", decimals: 0 });
    if (type === "chart") Object.assign(cfg, { kind: "column", agg: "count", sort: "value", limit: 12, interact: true });
    if (type === "gauge") Object.assign(cfg, { agg: "count", min: 0, max: 100 });
    if (type === "text") cfg.html = "<h3>Heading</h3><p>Explain what the dashboard shows.</p>";
    if (type === "table") cfg.limit = 200;
    if (type === "list") cfg.limit = 50;
    const nw: Widget = { id: bid(), type, x: 0, y, w, h, title: type === "text" || type === "image" ? "" : label, cfg };
    onChange?.({ ...d, widgets: [...d.widgets, nw] });
    setSelId(nw.id);
  }
  const panel = d.widgets.find((w) => w.id === panelId) || null;
  const active = Object.values(filters);
  const ordered = stack ? [...d.widgets].sort((a, b) => a.y - b.y || a.x - b.x) : d.widgets;
  return (
    <div className={"dview" + (edit ? " editing" : "")} style={dashVars(d.theme)}>
      {(active.length > 0 || edit) && (
        <div className="dbar">
          {edit && <div className="menuwrap"><button className="sbtn pri" onClick={() => setPalette(!palette)}><I n="plus" size={15} />Add widget</button>
            {palette && <div className="palette" role="menu">{WIDGETS.map(([t, ic, l]) => <button key={t} role="menuitem" onClick={() => { setPalette(false); add(t); }}><I n={ic} /><span><b>{l}</b></span></button>)}</div>}</div>}
          {active.map((f, i) => <span key={i} className="fchip"><I n="filter" size={13} />{f.field} = {f.value}</span>)}
          {active.length > 0 && <button className="sbtn" onClick={() => setFilters({})}>Clear filters</button>}
          {edit && <span className="small op">Drag a widget's title bar to move it, and its corner to resize it.</span>}
        </div>
      )}
      <div ref={box} className={"dgrid" + (stack ? " stack" : "")} style={stack ? undefined : { height: rows * d.row + 8 }}>
        {edit && !stack && <div className="gridlines" style={{ backgroundSize: `${colW}px ${d.row}px`, height: rows * d.row }} />}
        {!d.widgets.length && <div className="dempty"><Empty icon="dashboard" title={edit ? "Add your first widget" : "This dashboard is empty"}>{edit ? "Start with a map or an indicator from Add widget." : ""}</Empty></div>}
        {ordered.map((w) => (
          <div key={w.id} className={`widget wt-${w.type} ${selId === w.id && edit ? "sel" : ""}`}
            style={stack ? { height: Math.max(3, w.h) * d.row } : { left: w.x * colW + 4, top: w.y * d.row + 4, width: w.w * colW - 8, height: w.h * d.row - 8 }}
            onClick={edit ? () => setSelId(w.id) : undefined}>
            {(w.title || edit) && (
              <div className="wtitle" onPointerDown={(e) => startDrag(e, w, "move")} style={edit ? { cursor: "move" } : undefined}>
                <span>{w.title}</span>
                {filters[w.id] && <button className="icon sm" aria-label="Clear this filter" onClick={(e) => { e.stopPropagation(); pick(w, filters[w.id].field, null); }}><I n="x" size={13} /></button>}
                {edit && <span className="wtools"><button className="icon sm" aria-label="Widget settings" aria-pressed={panelId === w.id} onClick={(e) => { e.stopPropagation(); setSelId(w.id); setPanelId(panelId === w.id ? null : w.id); }}><I n="gear" size={14} /></button>
                  <button className="icon sm" aria-label="Delete widget" onClick={(e) => { e.stopPropagation(); onChange?.({ ...d, widgets: d.widgets.filter((x) => x.id !== w.id) }); setSelId(null); if (panelId === w.id) setPanelId(null); }}><I n="trash" size={14} /></button></span>}
              </div>
            )}
            <div className="wbody"><WidgetBody w={w} fs={featuresFor(w)} filter={filters[w.id]} pal={pal} accent={(dashVars(d.theme) as any)["--d-accent"]} onPick={(f, v) => pick(w, f, v)} filters={filters} onExtent={w.cfg?.extent_source ? setExtent : undefined} widgets={d.widgets} /></div>
            {edit && !stack && <div className="wresize" onPointerDown={(e) => startDrag(e, w, "size")} aria-hidden="true" />}
          </div>
        ))}
      </div>
      {edit && panel && <WidgetSettings w={panel} data={data_.get(panel.cfg?.source)} onChange={setW} onClose={() => setPanelId(null)} />}
    </div>
  );
}

function WidgetBody({ w, fs, filter, pal, accent, onPick, filters, onExtent }: { w: Widget; fs: any[] | null; filter?: Filter; pal: string[]; accent: string; onPick: (field: string, v: string | null) => void; filters: Record<string, Filter>; onExtent?: (e: number[]) => void; widgets: Widget[] }) {
  const c = w.cfg || {};
  const needsSource = !["text", "image", "map", "legend"].includes(w.type);
  if (needsSource && !c.source) return <div className="wph">Choose a layer in the widget settings</div>;
  if (needsSource && !fs) return <Spinner label="" />;
  switch (w.type) {
    case "indicator": {
      const v = aggregate(fs!, c.agg, c.field);
      const ref = c.ref != null && c.ref !== "" ? Number(c.ref) : null;
      const delta = ref ? ((v - ref) / Math.abs(ref || 1)) * 100 : null;
      const num = c.compact
        ? new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: Math.max(1, c.decimals ?? 1) }).format(v)
        : v.toLocaleString(undefined, { maximumFractionDigits: c.decimals ?? 0, minimumFractionDigits: c.decimals ?? 0 });
      const txt = `${c.prefix || ""}${num}${c.suffix || ""}`;
      return (
        <div className="ind" style={{ color: c.color || "var(--d-text)" }}>
          <b style={{ fontSize: `min(56px, 42cqh, ${Math.round(165 / Math.max(4, txt.length))}cqw)` }}>{txt}</b>
          {c.label && <span>{c.label}</span>}
          {delta !== null && <small className={delta >= 0 ? "up" : "down"}>{delta >= 0 ? "▲" : "▼"} {Math.abs(delta).toFixed(1)}% vs {fmtNum(ref!)}</small>}
        </div>
      );
    }
    case "gauge": return <Gauge value={aggregate(fs!, c.agg, c.field)} min={Number(c.min ?? 0)} max={Number(c.max ?? 100)} color={c.color || accent} label={w.title} />;
    case "chart": {
      if (!c.category) return <div className="wph">Choose a category field in the widget settings</div>;
      const data = groups(fs!, c.category, c.agg, c.field, c.kind === "line" ? "key" : c.sort, c.kind === "line" ? 0 : c.limit);
      const colors = c.single_color ? [c.color || accent] : pal;
      return <Chart kind={c.kind} data={c.single_color ? data.map((x) => ({ ...x, color: c.color || accent })) : data} colors={colors} active={filter?.value} onPick={c.interact !== false ? (k) => onPick(c.category, k) : undefined} valueLabel={w.title} />;
    }
    case "selector": {
      if (!c.field) return <div className="wph">Choose a field in the widget settings</div>;
      const opts = groups(fs!, c.field, "count", undefined, "key", 0);
      if (c.style === "dropdown") return (
        <select className="wsel" value={filter?.value || ""} onChange={(e) => onPick(c.field, e.target.value || null)} aria-label={w.title || c.field}>
          <option value="">All ({fs!.length})</option>{opts.map((o) => <option key={o.key} value={o.key}>{o.key} ({o.value})</option>)}
        </select>
      );
      return <div className="wbtns">{opts.map((o) => <button key={o.key} className={filter?.value === o.key ? "on" : ""} onClick={() => onPick(c.field, o.key)}>{o.key}<small>{o.value}</small></button>)}</div>;
    }
    case "list": {
      let rows = [...fs!];
      if (c.sort) rows.sort((a, b) => (Number(b.properties?.[c.sort]) || 0) - (Number(a.properties?.[c.sort]) || 0));
      rows = rows.slice(0, c.limit || 50);
      return <div className="wlist">{rows.map((f, i) => (
        <div key={i} className="wli"><b>{fmtValue(f.properties?.[c.title_field || Object.keys(f.properties || {})[0]])}</b>{c.sub_field && <small>{c.sub_field}: {fmtValue(f.properties?.[c.sub_field])}</small>}{c.value_field && <span>{fmtValue(f.properties?.[c.value_field])}</span>}</div>
      ))}{!rows.length && <p className="wph">No features</p>}</div>;
    }
    case "table": {
      const cols: string[] = c.fields?.length ? c.fields : Object.keys(fs![0]?.properties || {}).filter((k) => !k.startsWith("__")).slice(0, 8);
      return <div className="wtable"><table><thead><tr>{cols.map((k) => <th key={k}>{k}</th>)}</tr></thead><tbody>{fs!.slice(0, c.limit || 200).map((f, i) => <tr key={i}>{cols.map((k) => <td key={k} className={typeof f.properties?.[k] === "number" ? "n" : ""}>{fmtValue(f.properties?.[k])}</td>)}</tr>)}</tbody></table></div>;
    }
    case "text": return <RichView html={c.html || ""} className="wtext" />;
    case "image": return c.url ? <img className="wimg" src={fileUrl(c.url)} alt={w.title || ""} style={{ objectFit: c.fit || "cover" }} /> : <div className="wph">Choose an image in the widget settings</div>;
    case "map": return <MapWidget w={w} filters={filters} onExtent={onExtent} />;
    case "legend": return <LegendWidget w={w} />;
    default: return null;
  }
}

function MapWidget({ w, filters, onExtent }: { w: Widget; filters: Record<string, Filter>; onExtent?: (e: number[]) => void }) {
  const wm = useWebMap(w.cfg?.map);
  const fexp = useMemo(() => {
    if (!wm.map) return {};
    const out: Record<string, any> = {};
    for (const l of wm.map.layers) {
      const fs = Object.values(filters).filter((f) => f.source === l.item);
      if (fs.length) out[l.id] = ["all", ...fs.map((f) => ["==", ["coalesce", ["to-string", ["get", f.field]], "(blank)"], f.value])];
    }
    return out;
  }, [wm.map, filters]);
  if (!w.cfg?.map) return <div className="wph">Choose a web map in the widget settings</div>;
  if (wm.error) return <div className="wph">{wm.error}</div>;
  if (!wm.map) return <Spinner label="" />;
  return <MapView map={wm.map} view={w.cfg.view || null} fly={false} filters={fexp} onMove={(_v: View, b) => onExtent?.(b)} />;
}
function LegendWidget({ w }: { w: Widget }) {
  const wm = useWebMap(w.cfg?.map);
  if (!w.cfg?.map) return <div className="wph">Choose a web map in the widget settings</div>;
  return wm.map ? <div className="wpad"><Legend layers={wm.map.layers} groups={wm.map.groups} /></div> : <Spinner label="" />;
}

// ------------------------------------------------------------------ settings
function WidgetSettings({ w, data, onChange, onClose }: { w: Widget; data: any; onChange: (w: Widget) => void; onClose: () => void }) {
  const c = w.cfg || {};
  const set = (p: any) => onChange({ ...w, cfg: { ...c, ...p } });
  const [pick, setPick] = useState<null | "layer" | "map">(null);
  const [srcTitle, setSrcTitle] = useState("");
  useEffect(() => { if (c.source) api.item(c.source).then((i) => setSrcTitle(i.title)).catch(() => setSrcTitle("(not available)")); }, [c.source]);
  const wm = useWebMap(w.type === "map" || w.type === "legend" ? c.map : null);
  const fields: { name: string; type: string }[] = useMemo(() => {
    const p = data?.features?.[0]?.properties || {};
    return Object.keys(p).filter((k) => !k.startsWith("__")).map((k) => ({ name: k, type: typeof p[k] === "number" ? "number" : "string" }));
  }, [data]);
  const numeric = fields.filter((f) => f.type === "number");
  const F = ({ label, k, only }: { label: string; k: string; only?: "number" }) => (
    <label className="f">{label}<select value={c[k] || ""} onChange={(e) => set({ [k]: e.target.value || undefined })}><option value="">—</option>{(only ? numeric : fields).map((f) => <option key={f.name}>{f.name}</option>)}</select></label>
  );
  const Agg = () => <>
    <label className="f">Statistic<select value={c.agg || "count"} onChange={(e) => set({ agg: e.target.value })}>{AGGS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
    {c.agg && c.agg !== "count" && <F label="Of field" k="field" only={c.agg === "distinct" ? undefined : "number"} />}
  </>;
  const usesSource = !["text", "image", "map", "legend"].includes(w.type);
  return (
    <aside className="drawer" aria-label="Widget settings">
      <header><b>{WIDGETS.find((x) => x[0] === w.type)?.[2]} settings</b><button className="icon" aria-label="Close" onClick={onClose}><I n="x" /></button></header>
      <div className="dbody">
        <label className="f">Title<input value={w.title} onChange={(e) => onChange({ ...w, title: e.target.value })} /></label>
        {usesSource && <div className="f"><span>Layer</span><button className="btn sm" onClick={() => setPick("layer")}><I n="layer" size={15} />{c.source ? srcTitle || "…" : "Choose a hosted layer"}</button></div>}
        {(w.type === "map" || w.type === "legend") && <div className="f"><span>Web map</span><button className="btn sm" onClick={() => setPick("map")}><I n="map" size={15} />{c.map ? wm.title || "…" : "Choose a web map"}</button></div>}
        {w.type === "map" && <>
          <label className="chk"><input type="checkbox" checked={!!c.extent_source} onChange={(e) => set({ extent_source: e.target.checked })} />Other widgets can follow this map's extent</label>
          <p className="mute small">Selections in charts and selectors filter this map's layers that use the same hosted layer.</p>
        </>}
        {usesSource && <label className="chk"><input type="checkbox" checked={!!c.extent} onChange={(e) => set({ extent: e.target.checked })} />Only count features in the map's extent</label>}
        {usesSource && <div className="two">
          <label className="f">Only where<select value={c.where?.field || ""} onChange={(e) => set({ where: e.target.value ? { field: e.target.value, value: c.where?.value ?? "" } : undefined })}><option value="">All features</option>{fields.map((f) => <option key={f.name}>{f.name}</option>)}</select></label>
          {c.where?.field && <label className="f">equals<input value={c.where.value ?? ""} onChange={(e) => set({ where: { ...c.where, value: e.target.value } })} /></label>}
        </div>}
        {w.type === "indicator" && <>
          <Agg />
          <div className="two">
            <label className="f">Before the number<input value={c.prefix || ""} onChange={(e) => set({ prefix: e.target.value })} placeholder="$" /></label>
            <label className="f">After the number<input value={c.suffix || ""} onChange={(e) => set({ suffix: e.target.value })} placeholder=" acres" /></label>
          </div>
          <label className="chk"><input type="checkbox" checked={!!c.compact} onChange={(e) => set({ compact: e.target.checked })} />Short numbers (1.2K, 3.4M)</label>
          <label className="f">Label under the number<input value={c.label || ""} onChange={(e) => set({ label: e.target.value })} /></label>
          <div className="two">
            <label className="f">Decimal places<input type="number" min={0} max={6} value={c.decimals ?? 0} onChange={(e) => set({ decimals: +e.target.value })} /></label>
            <label className="f">Compare with<input type="number" value={c.ref ?? ""} onChange={(e) => set({ ref: e.target.value })} placeholder="target or last year" /></label>
          </div>
          <ColorField label="Color" value={c.color || "#1c2430"} onChange={(color) => set({ color })} />
        </>}
        {w.type === "gauge" && <>
          <Agg />
          <div className="two">
            <label className="f">Minimum<input type="number" value={c.min ?? 0} onChange={(e) => set({ min: +e.target.value })} /></label>
            <label className="f">Maximum<input type="number" value={c.max ?? 100} onChange={(e) => set({ max: +e.target.value })} /></label>
          </div>
          <ColorField label="Color" value={c.color || "#0a6cff"} onChange={(color) => set({ color })} />
        </>}
        {w.type === "chart" && <>
          <div className="f"><span>Chart</span><Segmented value={c.kind || "column"} onChange={(kind) => set({ kind })} options={[["column", "Column"], ["bar", "Bar"], ["pie", "Pie"], ["donut", "Donut"], ["line", "Line"]]} /></div>
          <F label="Category (one bar per value)" k="category" />
          <Agg />
          {c.kind !== "line" && <div className="two">
            <label className="f">Order<select value={c.sort || "value"} onChange={(e) => set({ sort: e.target.value })}><option value="value">Largest first</option><option value="key">By category</option></select></label>
            <label className="f">Show at most<input type="number" min={1} max={50} value={c.limit ?? 12} onChange={(e) => set({ limit: +e.target.value })} /></label>
          </div>}
          <label className="chk"><input type="checkbox" checked={!!c.single_color} onChange={(e) => set({ single_color: e.target.checked })} />One color</label>
          {c.single_color && <ColorField label="Color" value={c.color || "#0a6cff"} onChange={(color) => set({ color })} />}
          <label className="chk"><input type="checkbox" checked={c.interact !== false} onChange={(e) => set({ interact: e.target.checked })} />Clicking a bar or slice filters the other widgets</label>
        </>}
        {w.type === "selector" && <>
          <F label="Field" k="field" />
          <div className="f"><span>Style</span><Segmented value={c.style || "buttons"} onChange={(style) => set({ style })} options={[["buttons", "Buttons"], ["dropdown", "Drop-down"]]} /></div>
        </>}
        {w.type === "list" && <>
          <F label="Title field" k="title_field" />
          <F label="Second line" k="sub_field" />
          <F label="Value on the right" k="value_field" />
          <F label="Sort by (largest first)" k="sort" only="number" />
          <label className="f">Show at most<input type="number" min={1} max={500} value={c.limit ?? 50} onChange={(e) => set({ limit: +e.target.value })} /></label>
        </>}
        {w.type === "table" && <>
          <div className="f"><span>Columns</span><div className="fieldchecks">{fields.map((f) => {
            const on = !c.fields?.length || c.fields.includes(f.name);
            return <label key={f.name} className="chk"><input type="checkbox" checked={on} onChange={(e) => { const cur = c.fields?.length ? c.fields : fields.map((x) => x.name); set({ fields: e.target.checked ? [...cur, f.name] : cur.filter((x: string) => x !== f.name) }); }} />{f.name}</label>;
          })}</div></div>
          <label className="f">Rows at most<input type="number" min={1} max={2000} value={c.limit ?? 200} onChange={(e) => set({ limit: +e.target.value })} /></label>
        </>}
        {w.type === "text" && <div className="f"><span>Text</span><RichEdit html={c.html || ""} onChange={(html) => set({ html })} /></div>}
        {w.type === "image" && <>
          <ImageField label="Image" value={c.url || ""} onChange={(url) => set({ url })} />
          <div className="f"><span>Fit</span><Segmented value={c.fit || "cover"} onChange={(fit) => set({ fit })} options={[["cover", "Fill"], ["contain", "Fit inside"]]} /></div>
        </>}
        <div className="two">
          <label className="f">Width (of 12)<input type="number" min={2} max={12} value={w.w} onChange={(e) => onChange({ ...w, w: Math.max(2, Math.min(12 - w.x, +e.target.value)) })} /></label>
          <label className="f">Height (rows)<input type="number" min={2} max={30} value={w.h} onChange={(e) => onChange({ ...w, h: Math.max(2, +e.target.value) })} /></label>
        </div>
      </div>
      {pick && <ItemPicker types={[pick === "layer" ? "layer" : "webmap"]} onClose={() => setPick(null)} onPick={(it) => { set(pick === "layer" ? { source: it.id } : { map: it.id }); setPick(null); }} />}
    </aside>
  );
}

function DashTheme({ t, onChange, onClose }: { t: any; onChange: (t: any) => void; onClose: () => void }) {
  const p = DASH_THEMES[t?.preset] || DASH_THEMES.light;
  const v = { ...p, ...Object.fromEntries(Object.entries(t || {}).filter(([, x]) => x)) } as any;
  const set = (x: any) => onChange({ ...t, ...x });
  return (
    <Modal title="Dashboard theme" onClose={onClose} actions={<button className="btn pri" onClick={onClose}>Done</button>}>
      <div className="presets">{Object.entries(DASH_THEMES).map(([k, x]) => (
        <button key={k} className={t?.preset === k ? "on" : ""} aria-pressed={t?.preset === k} onClick={() => onChange({ preset: k })}>
          <span style={{ background: `linear-gradient(135deg, ${x.bg} 0 45%, ${x.panel} 45% 75%, ${x.accent} 75%)` }} />{x.label}
        </button>
      ))}</div>
      <div className="two">
        <ColorField label="Background" value={v.bg} onChange={(bg) => set({ bg })} />
        <ColorField label="Panels" value={v.panel} onChange={(panel) => set({ panel })} />
        <ColorField label="Text" value={v.text} onChange={(text) => set({ text })} />
        <ColorField label="Accent" value={v.accent} onChange={(accent) => set({ accent })} />
      </div>
      <div className="two">
        <label className="f">Chart colors<select value={v.palette} onChange={(e) => set({ palette: e.target.value })}>{Object.keys(PALETTES).map((k) => <option key={k}>{k}</option>)}</select></label>
        <label className="f">Typeface<select value={v.font || "system"} onChange={(e) => set({ font: e.target.value })}>{Object.entries(FONTS).map(([k, f]) => <option key={k} value={k}>{f.label}</option>)}</select></label>
      </div>
    </Modal>
  );
}
