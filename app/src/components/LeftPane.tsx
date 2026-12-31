import { ElementsList } from "./Layout";
import { ColorPick, swatchBg } from "./ColorPick";
import { useEffect, useMemo, useRef, useState } from "react";
import { panelStyle, setDock, startPanelDrag, startPanelResize } from "../dock";
import { dockBack, popOut } from "../bus";
import { I } from "../icons";
import { call } from "../engine";
import { DASHES, MARKERS, PALETTE, PATTERNS, classSymbol, classes, layerPatchSVG, patchSVG, rampN } from "../symbols";
import { fitBounds, mapBounds, zoomToLayer } from "../mapctl";
import { addData, openProject, startGeoref } from "../actions";
import { applyState, get, layerById, set, toast, useStore, type Group, type Layer, type Project } from "../store";
import { groupLayers, groupMenu, renameGroup, reorder, updateGroup } from "./Groups";
import { openToolByName } from "./ToolDialog";

const GEOM: Record<string, string> = { polygon: "Polygons", line: "Lines", point: "Points" };

export function layerSub(l: Layer) {
  if (l.kind === "vector") return l.geometry ? `${GEOM[l.geometry]} · ${(l.count ?? 0).toLocaleString()} features${l.style?.field && l.style?.type !== "single" ? ` · by ${l.style.field}` : ""}${l.definition ? " · filtered" : ""}` : `Table · ${(l.count ?? 0).toLocaleString()} rows`;
  if (l.kind === "raster") return `Raster · ${l.style?.type === "rgb" ? "RGB" : l.style?.hillshade ? "elevation, hillshade" : l.style?.type === "unique" ? "classes" : "stretched"}`;
  if (l.kind === "image") return l.georef?.corners ? "Image · placed, not rectified" : "Image · not georeferenced";
  return "Tile service";
}

export function LeftPane({ windowed = false }: { windowed?: boolean }) {
  const open = useStore((s) => s.leftOpen) || windowed;
  const away = useStore((s) => s.docks.left.mode === "window");
  const tab0 = useStore((s) => s.leftTab);
  const view = useStore((s) => s.view);
  const tabs = view === "layout" ? (["elements", "layers"] as const) : (["layers", "catalog", "bookmarks"] as const);
  const tab = (tabs as readonly string[]).includes(tab0) ? tab0 : tabs[0];
  const floating = useStore((s) => s.docks.left.mode === "float");
  const box = useStore((s) => panelStyle(s, "left"));
  const ref = useRef<HTMLElement>(null);
  if (away && !windowed) return null;
  return (
    <aside id="left" ref={ref} className={`pane glass${open ? "" : " closed"}${floating && !windowed ? " floating" : ""}${windowed ? " windowed" : ""}`} aria-label="Contents" style={windowed ? undefined : box}>
      <div className={`ph${windowed ? "" : " drag"}`} onPointerDown={windowed ? undefined : (e) => startPanelDrag("left", e, ref.current)} title={windowed ? undefined : "Drag to move. Drag to the left edge to dock it again."}>
        <h2>Contents</h2>
        <button className="tb" title="Add data" aria-label="Add data" onClick={() => set({ modal: { kind: "add" } })}><I n="plus" /></button>
        {windowed
          ? <button className="x" title="Put Contents back in the main window" aria-label="Dock in the main window" onClick={dockBack}><I n="dockl" size={14} /></button>
          : <>
            <button className="x" title={floating ? "Dock on the left" : "Float this pane"} aria-label={floating ? "Dock Contents on the left" : "Float Contents"} onClick={() => (floating ? setDock("left", "docked") : setDock("left", "float", { x: 90, y: 110, w: 310, h: Math.min(620, innerHeight - 160) }))}><I n={floating ? "dockl" : "float"} size={14} /></button>
            <button className="x" title="Open Contents in its own window" aria-label="Open Contents in a new window" onClick={() => popOut("left")}><I n="popout" size={14} /></button>
            <button className="x" aria-label="Close contents" onClick={() => set({ leftOpen: false })}><I n="x" size={14} /></button>
          </>}
      </div>
      <div className="pseg" role="group">
        {tabs.map((t) => (
          <button key={t} aria-pressed={tab === t} onClick={() => set({ leftTab: t })}>{t[0].toUpperCase() + t.slice(1)}</button>
        ))}
      </div>
      <div className="pb">{tab === "elements" ? <ElementsList /> : tab === "layers" ? <Layers /> : tab === "catalog" ? <Catalog /> : <Bookmarks />}</div>
      {floating && !windowed && <div className="rgrip" title="Drag to resize" onPointerDown={(e) => startPanelResize("left", e)} />}
    </aside>
  );
}

// ------------------------------------------------------------------ layers
function LayerPatch({ l, w = 26, h = 18 }: { l: Layer; w?: number; h?: number }) {
  return <svg className="lpatch" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden dangerouslySetInnerHTML={{ __html: layerPatchSVG(l, w, h) }} />;
}

// The rows of Contents: group headers, and layers (indented when in a group; hidden when it's collapsed).
type Row = { kind: "layer"; l: Layer; g?: Group } | { kind: "group"; g: Group; members: Layer[] };
type Drag = { layer?: string; group?: string };

function contentRows(p: Project): Row[] {
  const groups = new Map((p.groups || []).map((g) => [g.id, g]));
  const rows: Row[] = [];
  const seen = new Set<string>();
  for (const l of p.layers) {
    const g = l.group ? groups.get(l.group) : undefined;
    if (g && !seen.has(g.id)) { seen.add(g.id); rows.push({ kind: "group", g, members: p.layers.filter((x) => x.group === g.id) }); }
    if (!g || g.open) rows.push({ kind: "layer", l, g });
  }
  return rows;
}

/** Where a drop lands: slot counts the gaps between rows (0 above the first); into is a group header dropped on. */
function planDrop(p: Project, rows: Row[], d: Drag, slot: number, into?: string): { ids: string[]; groups?: Record<string, string | null> } | null {
  const order = p.layers.map((l) => l.id);
  const moving = d.group ? p.layers.filter((l) => l.group === d.group).map((l) => l.id) : [d.layer!];
  const first = (gid: string) => p.layers.find((l) => l.group === gid)?.id ?? null;
  let gid: string | null = null;
  let before: string | null;
  if (into && d.layer) { gid = into; before = first(into); }
  else {
    const prev = rows[slot - 1], next = rows[slot];
    if (next?.kind === "layer" && next.g && ((prev?.kind === "group" && prev.g.id === next.g.id) || (prev?.kind === "layer" && prev.g?.id === next.g.id))) gid = next.g.id;
    before = next ? (next.kind === "layer" ? next.l.id : first(next.g.id)) : null;
    if (d.group && gid) { before = first(gid); gid = null; } // a group doesn't go inside another
  }
  const rest = order.filter((i) => !moving.includes(i));
  let at = before == null ? rest.length : rest.indexOf(before);
  if (at < 0) { const nx = order.slice(order.indexOf(before!)).find((i) => !moving.includes(i)); at = nx ? rest.indexOf(nx) : rest.length; }
  rest.splice(at, 0, ...moving);
  const was = d.layer ? p.layers.find((l) => l.id === d.layer)?.group ?? null : null;
  if (rest.join() === order.join() && (!d.layer || was === gid)) return null;
  return { ids: rest, groups: d.layer ? { [d.layer]: gid } : undefined };
}

function Layers() {
  const p = useStore((s) => s.project);
  const current = useStore((s) => s.current);
  const picked = useStore((s) => s.picked);
  const crs = useStore((s) => s.crsInfo);
  const [drag, setDrag] = useState<{ d: Drag; at: number; into?: string; x: number; y: number } | null>(null);
  const [shut, setShut] = useState<Set<string>>(new Set());
  const list = useRef<HTMLDivElement>(null);
  const swallowClick = useRef(false);
  if (!p) return null;
  const rows = contentRows(p);
  const toggle = async (l: Layer) => {
    try { await call("layer.update", { id: l.id, visible: !l.visible }); applyState(await call("project.state")); } catch (e: any) { toast(e.message); }
  };
  const drop = (d: Drag, slot: number, into?: string) => { const plan = planDrop(p, rows, d, slot, into); if (plan) reorder(plan.ids, plan.groups); };
  const startDrag = (e: React.PointerEvent, d: Drag) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button, input, select")) return;
    const y0 = e.clientY, x0 = e.clientX;
    let live = false, at = -1, into: string | undefined;
    const scroller = scrollParent(list.current);
    let auto = 0;
    const where = (y: number) => {
      const els = [...(list.current?.querySelectorAll<HTMLElement>("[data-row]") || [])];
      let i = 0;
      into = undefined;
      for (const r of els) {
        const b = r.getBoundingClientRect();
        // the middle of a group header: drop into the group
        if (d.layer && r.dataset.gid && y > b.top + b.height * 0.25 && y < b.bottom - b.height * 0.25) into = r.dataset.gid;
        if (y > b.top + b.height / 2) i++;
      }
      return i;
    };
    const move = (ev: PointerEvent) => {
      if (!live && Math.abs(ev.clientY - y0) + Math.abs(ev.clientX - x0) < 6) return;
      live = true;
      at = where(ev.clientY);
      setDrag({ d, at, into, x: ev.clientX, y: ev.clientY });
      cancelAnimationFrame(auto);
      if (scroller) {
        const b = scroller.getBoundingClientRect();
        const v = ev.clientY < b.top + 30 ? -8 : ev.clientY > b.bottom - 30 ? 8 : 0;
        if (v) { const tick = () => { scroller.scrollTop += v; at = where(ev.clientY); setDrag((dd) => dd && { ...dd, at, into }); auto = requestAnimationFrame(tick); }; auto = requestAnimationFrame(tick); }
      }
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", esc, true);
      cancelAnimationFrame(auto);
      setDrag(null);
      if (!live) return;
      swallowClick.current = true;
      setTimeout(() => (swallowClick.current = false), 0);
      if (at >= 0) drop(d, at, into);
    };
    const esc = (ev: KeyboardEvent) => { if (ev.key === "Escape") { live = false; at = -1; setDrag(null); up(); ev.stopPropagation(); } };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", esc, true);
  };
  // Alt and the arrow keys: one row up or down, in and out of groups on the way
  const nudge = (e: React.KeyboardEvent, d: Drag, r: number) => {
    if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return false;
    e.preventDefault();
    const row = rows[r];
    let end = r + 1 + (row.kind === "group" && row.g.open ? row.members.length : 0);
    if (e.key === "ArrowUp") { if (r > 0) drop(d, r - 1); return true; }
    const nx = rows[end];
    if (d.group && nx?.kind === "group") end += nx.g.open ? nx.members.length : 0;
    drop(d, Math.min(rows.length, end + 1));
    return true;
  };
  const pick = (e: React.MouseEvent, l: Layer) => {
    if (swallowClick.current) return;
    if (e.ctrlKey || e.metaKey) { set({ picked: picked.includes(l.id) ? picked.filter((x) => x !== l.id) : [...(picked.length ? picked : current && current !== l.id ? [current] : []), l.id], current: l.id }); return; }
    if (e.shiftKey && current) {
      const ids = p.layers.map((x) => x.id), a = ids.indexOf(current), b = ids.indexOf(l.id);
      if (a >= 0 && b >= 0) { set({ picked: ids.slice(Math.min(a, b), Math.max(a, b) + 1) }); return; }
    }
    set({ current: l.id, picked: [] });
  };
  const many = picked.filter((i) => p.layers.some((l) => l.id === i));
  const cur = p.layers.find((l) => l.id === current);
  const dragName = drag?.d.group ? (p.groups || []).find((g) => g.id === drag.d.group)?.name : p.layers.find((x) => x.id === drag?.d.layer)?.name;
  return (
    <>
      <MapSwitch />
      <button className="grp mapcrs" title="Map settings: coordinate reference system, datum, units" onClick={() => set({ right: get().right === "map" ? null : "map" })}>{crs?.name || p.crs}</button>
      {p.layers.length === 0 && <p className="note" style={{ padding: "0 8px" }}>No layers yet. Add data, drop files on the window, or pick something in the Catalog.</p>}
      {many.length > 1 && (
        <div className="pickbar">
          <span>{many.length} layers selected</span>
          <button className="btn sm pri" onClick={() => groupLayers(many)} title="Group them (Ctrl+G)"><I n="folder" size={14} />Group</button>
          <button className="btn sm" onClick={() => set({ picked: [] })}>Clear</button>
        </div>
      )}
      <div ref={list} className={drag ? "ldrag" : undefined} role="tree" aria-label="Layers" aria-multiselectable
        onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "g") { e.preventDefault(); groupLayers(many.length ? many : current ? [current] : []); } }}>
      {rows.map((row, r) => {
        const line = drag && drag.at === r && !drag.into ? <div className="dropline" aria-hidden style={row.kind === "layer" && row.g ? { marginLeft: 22 } : undefined} /> : null;
        if (row.kind === "group") {
          const g = row.g;
          const on = row.members.filter((l) => l.visible).length;
          return (
            <div key={"g" + g.id} data-row={r} data-gid={g.id} className={drag?.d.group === g.id ? "dragging" : undefined}>
              {line}
              <div className={`row lrow lgroup${drag?.into === g.id ? " dropin" : ""}${g.visible ? "" : " off"}`} role="treeitem" tabIndex={0} aria-expanded={g.open}
                aria-roledescription="Group layer. Drag, or press Alt and the arrow keys, to move it with its layers"
                onPointerDown={(e) => startDrag(e, { group: g.id })}
                onKeyDown={(e) => { if (nudge(e, { group: g.id }, r)) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); updateGroup(g.id, { open: !g.open }); } if (e.key === "F2") renameGroup(g); }}
                onDoubleClick={() => renameGroup(g)}
                onContextMenu={(e) => { e.preventDefault(); set({ ctxMenu: { x: e.clientX, y: e.clientY, items: groupMenu(g) }, popover: null }); }}>
                <button className="caret" aria-expanded={g.open} aria-label={g.open ? `Collapse ${g.name}` : `Expand ${g.name}`} onClick={(e) => { e.stopPropagation(); updateGroup(g.id, { open: !g.open }); }}><I n="chev" size={12} /></button>
                <span className="gicon" aria-hidden><I n="folder" size={18} /></span>
                <span style={{ flex: 1, minWidth: 0 }}><b>{g.name}</b><small>Group · {row.members.length} layer{row.members.length === 1 ? "" : "s"}{on < row.members.length ? ` · ${on} on` : ""}</small></span>
                <button className="eye" aria-pressed={g.visible} aria-label={`Show ${g.name}`} title={g.visible ? "Turn the group off (its layers keep their own on and off)" : "Turn the group on"} onClick={(e) => { e.stopPropagation(); updateGroup(g.id, { visible: !g.visible }); }}><I n="eye" /></button>
                <button className="more" aria-label={`More for ${g.name}`} title="More (or right-click)" onClick={(e) => { e.stopPropagation(); const b = (e.currentTarget as HTMLElement).getBoundingClientRect(); set({ ctxMenu: { x: b.left, y: b.bottom + 4, items: groupMenu(g) }, popover: null }); }}><I n="dots" /></button>
              </div>
            </div>
          );
        }
        const l = row.l;
        const cls = l.kind === "vector" && l.geometry ? classes(l) : [];
        const expandable = cls.length > 1;
        const open = expandable && !shut.has(l.id);
        const dim = row.g && !row.g.visible;
        return (
          <div key={l.id} data-row={r} data-lid={l.id} className={[drag?.d.layer === l.id ? "dragging" : "", row.g ? "ingroup" : ""].filter(Boolean).join(" ") || undefined}>
            {line}
            <div className={`row lrow${many.includes(l.id) ? " picked" : ""}${dim ? " off" : ""}`} role="treeitem" tabIndex={0} aria-current={l.id === current} aria-selected={many.includes(l.id)}
              aria-roledescription="Layer. Drag, or press Alt and the arrow keys, to change the drawing order. Ctrl-click to select several"
              onPointerDown={(e) => startDrag(e, { layer: l.id })}
              onKeyDown={(e) => nudge(e, { layer: l.id }, r)}
              onClick={(e) => pick(e, l)}
              onDoubleClick={() => zoomToLayer(l.id)}
              onContextMenu={(e) => { e.preventDefault(); set({ ctxMenu: { x: e.clientX, y: e.clientY, layer: l.id }, popover: null, current: l.id, ...(many.includes(l.id) ? {} : { picked: [] }) }); }}>
              {expandable
                ? <button className="caret" aria-expanded={open} aria-label={open ? "Hide the legend" : "Show the legend"} onClick={(e) => { e.stopPropagation(); setShut((s) => { const n = new Set(s); if (n.has(l.id)) n.delete(l.id); else n.add(l.id); return n; }); }}><I n="chev" size={12} /></button>
                : <span className="caret" />}
              <button className="lpb" title="Symbology" aria-label={`Symbology of ${l.name}`} onClick={(e) => { e.stopPropagation(); if (l.kind === "vector" && l.geometry || l.kind === "raster") set({ current: l.id, modal: { kind: "symbology", data: l.id } }); }}><LayerPatch l={l} /></button>
              <span style={{ flex: 1, minWidth: 0 }}><b>{l.name}</b><small>{layerSub(l)}{l.is_new && <> · <span className="badge">New</span></>}</small></span>
              <button className="eye" aria-pressed={l.visible} aria-label={`Show ${l.name}`} title={dim ? "Its group is off" : undefined} onClick={(e) => { e.stopPropagation(); toggle(l); }}><I n="eye" /></button>
              <button className="more" aria-label={`More for ${l.name}`} title="More (or right-click)" onClick={(e) => { e.stopPropagation(); const b = (e.currentTarget as HTMLElement).getBoundingClientRect(); set({ ctxMenu: { x: b.left, y: b.bottom + 4, layer: l.id }, popover: null }); }}><I n="dots" /></button>
            </div>
            {open && (
              <div className="legend-rows" onClick={() => set({ current: l.id, modal: { kind: "symbology", data: l.id } })} title="Open symbology">
                {l.style?.field && <div className="lgf">{l.style.field}</div>}
                {cls.slice(0, 14).map((c, i) => (
                  <div key={i} className="lg"><svg width="22" height="14" aria-hidden dangerouslySetInnerHTML={{ __html: patchSVG(l.geometry!, { ...classSymbol(l, c), radius: Math.min(c.size ?? l.style?.radius ?? 5, 6) }, 22, 14, `lg${l.id}${i}`, 0.8) }} /><span>{c.label}</span></div>
                ))}
                {cls.length > 14 && <div className="lg more">and {cls.length - 14} more</div>}
              </div>
            )}
          </div>
        );
      })}
      {drag && drag.at === rows.length && !drag.into && <div className="dropline" aria-hidden />}
      </div>
      {drag && <div className="lghost glass" style={{ left: drag.x + 12, top: drag.y - 14 }}>{dragName}{drag.into ? ` → ${(p.groups || []).find((g) => g.id === drag.into)?.name}` : ""}</div>}
      {p.layers.length > 1 && <p className="note" style={{ padding: "2px 8px 0", margin: 0 }}>Layers higher in the list draw on top. Drag to reorder, or onto a group to put it in. Ctrl-click several layers, then Group (Ctrl+G).</p>}
      {cur && many.length < 2 && <LayerCard l={cur} />}
    </>
  );
}

function isDefaultGdb(p: string) {
  return (get().project?.default_gdb || "").toLowerCase() === p.toLowerCase();
}

function scrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let e = el?.parentElement; e; e = e.parentElement) { const o = getComputedStyle(e).overflowY; if ((o === "auto" || o === "scroll") && e.scrollHeight > e.clientHeight) return e; }
  return null;
}

export async function reorderLayers(ids: string[]) {
  try { applyState(await call("layer.reorder", { ids })); } catch (e: any) { toast(e.message); }
}

async function patchStyle(l: Layer, patch: any) {
  try { await call("layer.update", { id: l.id, style: { ...(l.style || {}), ...patch } }); applyState(await call("project.state")); } catch (e: any) { toast(e.message); }
}

function Swatch({ label, value, onChange }: { label: string; value?: string; onChange: (v: string) => void }) {
  return <div className="qsw"><ColorPick className="qsw-b" label={label} value={value} onChange={onChange}><span style={{ background: swatchBg(value) }} /></ColorPick><small>{label}</small></div>;
}

function QuickNum({ label, value, onChange, step = 0.5, min = 0, max = 40 }: { label: string; value: number; onChange: (v: number) => void; step?: number; min?: number; max?: number }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return <label className="qnum"><small>{label}</small><input type="number" step={step} min={min} max={max} value={v} onChange={(e) => setV(+e.target.value)} onBlur={() => v !== value && onChange(v)} onKeyDown={(e) => e.key === "Enter" && onChange(v)} /></label>;
}

function LayerCard({ l }: { l: Layer }) {
  const [fields, setFields] = useState<{ name: string; type: string }[]>([]);
  const [opacity, setOpacity] = useState(l.opacity);
  useEffect(() => { setOpacity(l.opacity); }, [l.id, l.opacity]);
  useEffect(() => {
    if (l.kind === "vector") call<any[]>("layer.fields", { id: l.id }).then(setFields).catch(() => setFields([]));
    else setFields([]);
  }, [l.id, l.kind]);
  const s = l.style || {};
  const single = !s.type || s.type === "single";
  const SPECIAL: Record<string, string> = { chart: "Charts", dots: "Dot density", heatmap: "Heat map", cluster: "Clusters" };
  const by = SPECIAL[s.type] ? "@" + s.type : ["categorized", "graduated", "proportional"].includes(s.type) ? s.field : "";
  async function symbolize(field: string) {
    const st = { ...s };
    if (!field) {
      Object.assign(st, { type: "single", fill: st.fill || PALETTE[1], stroke: l.geometry === "polygon" ? st.stroke || "#ffffff" : st.stroke || "#5aa9e6" });
      delete st.field; delete st.colors; delete st.breaks;
    } else if (fields.find((f) => f.name === field)?.type === "number") {
      const r = await call<any>("layer.field_stats", { id: l.id, field, method: "natural", classes: 5 });
      if (!r) { toast("That field has no numbers"); return; }
      Object.assign(st, { type: "graduated", field, method: "natural", classes: 5, breaks: r.breaks, colors: rampN(st.ramp || "Yellow to red", r.breaks.length - 1), labels: {} });
    } else {
      const cats = await call<any[]>("layer.categories", { id: l.id, field });
      const colors: Record<string, string> = {};
      cats.slice(0, 40).forEach((c, i) => { colors[c.value] = st.colors?.[c.value] || PALETTE[i % PALETTE.length]; });
      Object.assign(st, { type: "categorized", field, colors, labels: {} });
      if (l.geometry === "polygon") st.stroke = st.stroke || "#ffffff";
    }
    try { await call("layer.update", { id: l.id, style: st }); applyState(await call("project.state")); } catch (e: any) { toast(e.message); }
  }
  async function commitOpacity(v: number) {
    try { await call("layer.update", { id: l.id, opacity: v }); applyState(await call("project.state")); } catch (e: any) { toast(e.message); }
  }
  const geomName = l.kind === "raster" ? "Raster" : l.kind === "image" ? "Image" : l.kind === "tiles" ? "Tile service" : l.geometry === "point" ? "Points" : l.geometry === "line" ? "Lines" : l.geometry === "polygon" ? "Polygons" : "Table";
  return (
    <div className="card">
      <h3 className="lch"><LayerPatch l={l} w={22} h={16} /><span>{l.name}</span><small className="geomtag">{geomName}</small></h3>
      {l.kind === "vector" && l.geometry && (
        <label className="fl" style={{ margin: "0 0 8px" }}>Symbolize by
          <select value={by} onChange={(e) => { if (!e.target.value.startsWith("@")) symbolize(e.target.value); }}>
            {by.startsWith("@") && <option value={by}>{SPECIAL[s.type]}{s.field ? ` of ${s.field}` : ""}</option>}
            <option value="">Single symbol</option>
            {fields.filter((f) => !f.name.startsWith("__")).map((f) => <option key={f.name} value={f.name}>{f.name}{f.type === "number" ? " (graduated)" : " (unique values)"}</option>)}
          </select>
        </label>
      )}
      {l.geometry === "point" && (
        <div className="quick">
          <label className="qnum"><small>Shape</small>
            <select value={s.marker || "circle"} onChange={(e) => patchStyle(l, { marker: e.target.value })}>{MARKERS.map((m) => <option key={m} value={m}>{m[0].toUpperCase() + m.slice(1)}</option>)}{s.marker_src && <option value="image">Picture</option>}</select>
          </label>
          <QuickNum label="Size" value={s.radius ?? 5} min={1} onChange={(v) => patchStyle(l, { radius: v })} />
          {single && <Swatch label="Color" value={s.fill} onChange={(v) => patchStyle(l, { fill: v })} />}
          <Swatch label="Outline" value={s.stroke || "#ffffff"} onChange={(v) => patchStyle(l, { stroke: v })} />
        </div>
      )}
      {l.geometry === "line" && (
        <div className="quick">
          {single && <Swatch label="Color" value={s.stroke} onChange={(v) => patchStyle(l, { stroke: v })} />}
          <QuickNum label="Width" value={s.width ?? 2} step={0.25} onChange={(v) => patchStyle(l, { width: v })} />
          <label className="qnum"><small>Style</small>
            <select value={s.dash === true ? "dash" : s.dash || "solid"} onChange={(e) => patchStyle(l, { dash: e.target.value })}>{Object.keys(DASHES).map((d) => <option key={d} value={d}>{d === "dashdot" ? "Dash dot" : d === "long" ? "Long dash" : d[0].toUpperCase() + d.slice(1)}</option>)}</select>
          </label>
        </div>
      )}
      {l.geometry === "polygon" && (
        <div className="quick">
          {single && <Swatch label="Fill" value={s.fill} onChange={(v) => patchStyle(l, { fill: v })} />}
          <Swatch label="Outline" value={s.stroke} onChange={(v) => patchStyle(l, { stroke: v })} />
          <QuickNum label="Outline" value={s.width ?? 1.2} step={0.25} onChange={(v) => patchStyle(l, { width: v })} />
          <label className="qnum"><small>Hatch</small>
            <select value={s.pattern || "none"} onChange={(e) => patchStyle(l, { pattern: e.target.value })}>{PATTERNS.map((p) => <option key={p} value={p}>{p === "backdiagonal" ? "Back diagonal" : p[0].toUpperCase() + p.slice(1)}</option>)}</select>
          </label>
        </div>
      )}
      {l.kind === "raster" && s.type !== "rgb" && (
        <div className="quick">
          <label className="qnum" style={{ flex: 2 }}><small>Color ramp</small>
            <select value={s.ramp || "terrain"} onChange={(e) => patchStyle(l, { ramp: e.target.value })}>{["terrain", "gray", "viridis", "magma", "inferno", "cividis", "spectral", "blues", "greens", "bathymetry", "red-green", "slope", "aspect"].map((r) => <option key={r}>{r}</option>)}</select>
          </label>
          {(s.type === "stretch" || s.type === "classified") && <label className="chk" style={{ alignSelf: "end", minHeight: 30 }}><input type="checkbox" checked={!!s.hillshade} onChange={(e) => patchStyle(l, { hillshade: e.target.checked })} />Hillshade</label>}
        </div>
      )}
      {l.kind !== "vector" || l.geometry ? (
        <label className="fl" style={{ margin: "0 0 4px" }}>Transparency {Math.round((1 - opacity) * 100)}%
          <input type="range" min={0} max={90} value={Math.round((1 - opacity) * 100)} onChange={(e) => setOpacity(1 - +e.target.value / 100)} onPointerUp={() => commitOpacity(opacity)} onKeyUp={() => commitOpacity(opacity)} />
        </label>
      ) : <p className="note" style={{ marginTop: 0 }}>A table without shapes. Join it to a layer, or open it to see the rows.</p>}
      <div className="acts" style={{ marginTop: 8 }}>
        {(l.kind !== "vector" || l.geometry) && <button className="btn" onClick={() => zoomToLayer(l.id)}>Zoom to layer</button>}
        {l.kind === "vector" && <button className="btn" onClick={() => set({ sheet: { layer: l.id } })}>Open table</button>}
        {l.kind === "image" && <button className="btn pri" onClick={() => startGeoref(l.id)}>Georeference</button>}
        {((l.kind === "vector" && l.geometry) || l.kind === "raster") && <button className="btn" onClick={() => set({ modal: { kind: "symbology", data: l.id } })}>Symbology</button>}
        {l.kind === "vector" && l.geometry && <button className="btn" onClick={() => set({ modal: { kind: "labels", data: l.id } })}>Labels</button>}
      </div>
    </div>
  );
}

// ----------------------------------------------------------------- catalog
const TY: Record<string, [string, string]> = { map: ["#34c759", "MAP"], folder: ["#8e8e93", "DIR"], gpkg: ["#0a84ff", "GPKG"], gdb: ["#5e5ce6", "GDB"], fds: ["#7d7aff", "FDS"], polygon: ["#f56300", "POLY"], line: ["#30b0c7", "LINE"], point: ["#34c759", "PT"], table: ["#8e8e93", "TBL"], raster: ["#bf5af2", "RAS"], db: ["#ff375f", "DB"], schema: ["#ff6482", "SCH"], tbx: ["#ff9f0a", "TBX"], style: ["#ffd60a", "STY"], layout: ["#64d2ff", "LYT"], py: ["#3a7bd5", "PY"], loc: ["#30d158", "LOC"], dom: ["#a2845e", "DOM"], srv: ["#0a84ff", "SRV"], project: ["#007aff", "GIS"], lidar: ["#5e5ce6", "LAS"], doc: ["#8e8e93", "DOC"], pipe: ["#ff9f0a", "PIPE"], vector: ["#f56300", "VEC"] };
const KIND: Record<string, string> = { map: "Map", folder: "Folder", gpkg: "GeoPackage", gdb: "File geodatabase", fds: "Feature dataset", polygon: "Polygon feature table", line: "Line feature table", point: "Point feature table", table: "Table", raster: "Raster", db: "Database connection", schema: "Schema", tbx: "Toolbox", style: "Style", layout: "Layout", py: "Python script", loc: "Address locator", dom: "Domains", srv: "Service", project: "Magis project", lidar: "Lidar point cloud", doc: "Document", pipe: "Analytics pipeline" };

type Node = { id: string; name: string; type: string; children?: boolean; kids?: Node[]; count?: number; crs?: string; info?: string; root?: string; service?: string };

export const catalogRef: { reload: (id?: string) => void } = { reload: () => {} };

function Catalog() {
  const home = useStore((s) => s.project?.home);
  const folders = useStore((s) => s.project?.folders?.join("|"));
  const conns = useStore((s) => s.project?.connections?.length);
  const mapsSig = useStore((s) => JSON.stringify([s.project?.maps, s.project?.layouts, s.project?.pipelines]));
  const [roots, setRoots] = useState<Node[]>([]);
  const [kids, setKids] = useState<Record<string, Node[]>>({});
  const [openSet, setOpen] = useState<Set<string>>(new Set());
  const [sel, setSel] = useState<Node | null>(null);
  const [gen, setGen] = useState(0); // counts refreshes, so the details below the tree are read again too
  const [q, setQ] = useState("");
  const [nonce, setNonce] = useState(0);
  const openRef = useRef(openSet); openRef.current = openSet;
  const busy = useRef(new Set<string>()); // children being fetched, so a folder isn't asked twice at once
  // Refresh: fetch again what's open (all of it, or one item and what's open inside it), all at once. The old
  // children stay on screen until the new ones arrive; closed items are forgotten and fetched when opened.
  catalogRef.reload = (id?: string) => {
    const open = [...openRef.current];
    const ids = id ? open.filter((x) => x === id || x.startsWith(id + "|") || x.startsWith(id + "\\") || x.startsWith(id + "/")) : open;
    if (id && !ids.includes(id)) ids.push(id);
    setKids((m) => Object.fromEntries(Object.entries(m).filter(([k]) => openRef.current.has(k))));
    if (!id) setNonce((n) => n + 1);
    setGen((g) => g + 1);
    for (const k of ids) fetchKids(k, true);
  };
  const fetchKids = async (path: string, again = false) => {
    if (busy.current.has(path)) return;
    busy.current.add(path);
    try {
      const k = await call<Node[]>("catalog.children", { path });
      setKids((m) => ({ ...m, [path]: k }));
    } catch (e: any) {
      setKids((m) => ({ ...m, [path]: [] }));
      if (!again) toast(e.message);
    } finally { busy.current.delete(path); }
  };
  useEffect(() => {
    call<Node[]>("catalog.roots").then((r) => {
      setRoots(r);
      // open Maps, Layouts, Folders and the project folder in it
      const fold = r.find((x) => x.id === "connections:folders"), first = fold?.kids?.[0];
      setOpen((o) => { const n = new Set(o); r.filter((x) => x.kids).forEach((x) => n.add(x.id)); if (first) n.add(first.id); return n; });
      if (first) loadKids(first);
    }).catch((e) => toast(e.message));
  }, [home, folders, conns, nonce, mapsSig]);
  const loadKids = async (n: Node) => {
    if (n.kids || kids[n.id]) return;
    await fetchKids(n.id);
  };
  const childrenOf = (n: Node) => n.kids || kids[n.id];
  const toggle = (n: Node) => {
    setSel(n);
    if (!(n.children || n.kids)) return;
    setOpen((o) => { const x = new Set(o); if (x.has(n.id)) x.delete(n.id); else { x.add(n.id); loadKids(n); } return x; });
  };
  const ql = q.trim().toLowerCase();
  const matches = (n: Node): boolean => n.name.toLowerCase().includes(ql) || (childrenOf(n) || []).some(matches);
  const tree = (list: Node[], d: number): any[] =>
    list.filter((n) => !ql || matches(n)).map((n) => {
      const isOpen = openSet.has(n.id) || (!!ql && (childrenOf(n) || []).some(matches));
      const [c, lab] = TY[n.type] || TY.table;
      const k = childrenOf(n);
      return (
        <div key={n.id}>
          <button className="tn" role="treeitem" style={{ paddingLeft: 6 + d * 14 }} aria-expanded={n.children || n.kids ? isOpen : undefined} aria-current={sel?.id === n.id}
            onClick={() => toggle(n)}
            onDoubleClick={() => activate(n)}
            onContextMenu={async (e) => {
              e.preventDefault();
              e.stopPropagation();
              setSel(n);
              const x = e.clientX, y = e.clientY;
              const { catalogMenu } = await import("./CatalogMenus");
              set({ ctxMenu: { x, y, items: catalogMenu(n, activate) }, popover: null });
            }}>
            {n.children || n.kids ? <I n="chev" style={{ width: 14, height: 14, color: "var(--mute)", transform: isOpen ? "rotate(90deg)" : undefined, transition: "transform .15s" }} /> : <span style={{ width: 14, flex: "none" }} />}
            <span className="ty" style={{ background: c }}>{lab.slice(0, 4)}</span>
            <span className="nm">{n.name}</span>
            {(n as any).open && <span className="badge" title="This is the open one">Open</span>}
            {(n.type === "gdb" || n.type === "gpkg") && isDefaultGdb(n.id) && <span className="badge" title="Default for results: tool results and new layers go here">Default</span>}
            {n.count != null && <small>{n.count.toLocaleString()}</small>}
          </button>
          {isOpen && k && tree(k, d + 1)}
          {isOpen && !k && (n.children) && <Pending onShow={() => fetchKids(n.id)} pad={26 + d * 14} />}
          {isOpen && k && !k.length && n.children && <div className="note" style={{ paddingLeft: 26 + d * 14, margin: 2 }}>Empty</div>}
        </div>
      );
    });

  async function activate(n: Node) {
    const [path, layer] = n.id.split("|");
    if (["polygon", "line", "point", "table", "vector", "raster", "lidar"].includes(n.type)) {
      if (n.type === "lidar") { openToolByName("las_to_dem", { input: path }); return; }
      await addData(path, layer);
    } else if (n.type === "project") openProject(n.id);
    else if (n.type === "srv") addData(n.id, null, n.name);
    else if (n.id.startsWith("map:")) { const { openMap } = await import("../projmaps"); openMap(n.id.slice(4)); }
    else if (n.id.startsWith("layout:")) { const { openLayout } = await import("../projmaps"); openLayout(n.id.slice(7)); }
    else if (n.type === "layout") set({ view: "layout", right: "layout" });
    else if (n.id.startsWith("pipeline:")) { const { openPipeline } = await import("./PipelinesPane"); openPipeline(null, n.id.slice(9)); }
    else if (n.id === "project:pipelines") { const { openPipeline } = await import("./PipelinesPane"); openPipeline(); }
  }

  return (
    <>
      <div style={{ padding: "4px 4px 8px" }}><input type="search" placeholder="Search project data" aria-label="Search project data" style={{ width: "100%" }} value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <div className="tree" role="tree">{tree(roots, 0)}</div>
      <div className="acts" style={{ padding: "0 4px" }}>
        <button className="btn sm" onClick={async () => { const { pickFile } = await import("../engine"); const f = await pickFile({ title: "Add a folder to the catalog", directory: true }); if (f) { try { setRoots(await call("catalog.add_folder", { path: f })); } catch (e: any) { toast(e.message); } } }}>Add folder</button>
        <button className="btn sm" onClick={() => set({ modal: { kind: "add" } })}>Add data</button>
        <button className="btn sm" onClick={() => catalogRef.reload()}>Refresh</button>
      </div>
      {sel ? <CatalogDetail n={sel} activate={activate} gen={gen} /> : <p className="note" style={{ padding: "0 8px" }}>Select an item to see its properties. Folders, GeoPackages, file geodatabases, shapefiles, rasters, databases and services all show here. Right-click any item for everything you can do with it: new geodatabases and feature classes, connections, import, export and more.</p>}
    </>
  );
}

/** "Loading…" for an open item with no children yet: it asks for them, so an open item never waits for nothing. */
function Pending({ onShow, pad }: { onShow: () => void; pad: number }) {
  useEffect(() => { onShow(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return <div className="note" style={{ paddingLeft: pad, margin: 2 }}>Loading…</div>;
}

function CatalogDetail({ n, activate, gen = 0 }: { n: Node; activate: (n: Node) => void; gen?: number }) {
  const [d, setD] = useState<any>(null);
  const [path, layer] = n.id.split("|");
  useEffect(() => {
    setD(null);
    if (["folder", "gpkg", "gdb", "polygon", "line", "point", "table", "raster"].includes(n.type) && !/^(connections|project):/.test(n.id) && !n.id.includes("#"))
      call("catalog.describe", { ref: n.id }).then(setD).catch(() => setD(null));
  }, [n.id, gen]);
  const onMap = get().project?.layers.find((x) => x.source === path && (x.layer || null) === (layer || null));
  const acts: [string, () => void, boolean?][] = [];
  const t = n.type;
  if (["polygon", "line", "point", "table"].includes(t)) {
    acts.push([onMap ? "Show on map" : "Add to map", () => (onMap ? zoomToLayer(onMap.id) : activate(n)), true]);
    acts.push(["Open table", async () => { let l = onMap; if (!l) { const a = await addData(path, layer); l = a?.[0]; } if (l) set({ sheet: { layer: l.id } }); }]);
    acts.push(["Export", () => openToolByName("export_geopackage", { input: n.id })]);
    if (t !== "table") acts.push(["Reproject", () => openToolByName("project", { input: n.id })]);
  } else if (t === "raster") {
    const noCrs = d && !d.crs;
    if (noCrs) acts.push(["Georeference", async () => { const a = onMap ? [onMap] : await addData(path); if (a?.[0]) startGeoref(a[0].id); }, true]);
    else acts.push([onMap ? "Show on map" : "Add to map", () => (onMap ? zoomToLayer(onMap.id) : activate(n)), true]);
    acts.push(["Build pyramids", () => openToolByName("build_pyramids", { input: path })]);
    acts.push(["Calculate statistics", () => openToolByName("calculate_statistics", { input: path })]);
  } else if (t === "gpkg" || t === "gdb") {
    acts.push(["New feature table", () => openToolByName("create_feature_class", { workspace: path }), true]);
    acts.push(["Import", () => openToolByName("import_to_geodatabase", { workspace: path })]);
    acts.push(["Domains", () => openToolByName("add_attribute_domain", { workspace: path })]);
  } else if (n.id === "project:maps") acts.push(["New map", async () => (await import("../projmaps")).newMap(), true]);
  else if (n.id === "project:layouts") acts.push(["New layout", async () => (await import("../projmaps")).newLayout(), true]);
  else if (n.id === "project:pipelines") acts.push(["New pipeline", async () => (await import("./PipelinesPane")).openPipeline({ name: "", steps: [], schedule: { kind: "off" }, enabled: true, replace: true }), true],
    ["Open the Pipelines pane", async () => (await import("./PipelinesPane")).openPipeline()]);
  else if (n.id === "connections:folders") acts.push(["Add folder", async () => { const { pickFile } = await import("../engine"); const f = await pickFile({ title: "Add a folder to the catalog", directory: true }); if (f) { try { await call("catalog.add_folder", { path: f }); catalogRef.reload(); } catch (e: any) { toast(e.message); } } }, true]);
  else if (n.id === "connections:databases") {
    acts.push(["New GeoPackage", async () => (await import("./CatalogMenus")).newFileDb("gpkg"), true]);
    acts.push(["New file geodatabase", async () => (await import("./CatalogMenus")).newFileDb("gdb")]);
    acts.push(["Add existing", async () => (await import("./CatalogMenus")).addFileDb()]);
    acts.push(["Add database connection", async () => (await import("./CatalogMenus")).openDbConnection()]);
  } else if (n.id === "connections:servers") acts.push(["Add server connection", () => set({ modal: { kind: "add", data: { tab: "server" } } }), true]);
  else if (t === "folder" && n.root === "toolboxes") {
    acts.push(["Load toolbox", async () => { const { pickFile } = await import("../engine"); const f = await pickFile({ title: "Load a Python toolbox", filters: [{ name: "Python toolbox", extensions: ["py"] }], defaultPath: n.id }); if (f) loadToolbox(f); }, true]);
  } else if (t === "folder" && n.root === "locators") acts.push(["Geocode addresses", () => openToolByName("geocode", {}), true]);
  else if (t === "folder" && n.root !== "styles") {
    acts.push(["New GeoPackage", async () => (await import("./CatalogMenus")).newFileDb("gpkg", n.id)]);
    acts.push(["New file geodatabase", async () => (await import("./CatalogMenus")).newFileDb("gdb", n.id)]);
  } else if (t === "py" && n.id.includes("toolboxes")) {
    acts.push(["Load toolbox", () => loadToolbox(n.id), true]);
  } else if (t === "project") acts.push(["Open project", () => openProject(n.id), true]);
  else if (t === "srv") acts.push(["Add to map", () => addData(n.id, null, n.name), true]);
  else if (t === "loc") acts.push(["Geocode addresses", () => openToolByName("geocode", { locator: n.id }), true]);
  else if (t === "lidar") acts.push(["LAS to DEM", () => openToolByName("las_to_dem", { input: n.id }), true], ["Classify ground", () => openToolByName("classify_ground", { input: n.id })]);
  else if (t === "layout") acts.push(["Open layout", () => set({ view: "layout", right: "layout" }), true]);
  const kv: [string, any][] = [["Type", KIND[t] || t]];
  if (n.count != null) kv.push([t === "table" ? "Rows" : "Features", n.count.toLocaleString()]);
  if (d?.crs || n.crs) kv.push(["Coordinate system", d?.crs || n.crs]);
  if (d?.kind === "raster") { kv.push(["Size", `${d.width} × ${d.height} · ${d.count} band${d.count > 1 ? "s" : ""} · ${d.dtype}`]); if (d.res) kv.push(["Cell size", d.res.map((r: number) => +r.toFixed(3)).join(" × ")]); kv.push(["Format", d.driver]); if (!d.crs) kv.push(["Note", "No coordinate system. Georeference it to place it on the map."]); }
  if (d?.size_mb != null) kv.push(["Size on disk", `${d.size_mb} MB`]);
  if (d?.layers != null) kv.push(["Contents", `${d.layers} layers`]);
  if (d?.driver && d.kind === "vector") kv.push(["Format", d.driver]);
  if (n.info) kv.push(["Details", n.info]);
  const flds = d?.fields as string[] | undefined;
  return (
    <div className="card">
      <h3>{n.name}</h3>
      <div className="kv">{kv.map(([k, v]) => [<span key={k + "k"}>{k}</span>, <span key={k + "v"}>{v}</span>])}</div>
      {flds && flds.length > 0 && <div className="flds">{flds.slice(0, 30).map((f) => <span key={f}>{f}</span>)}</div>}
      {acts.length > 0 && <div className="acts">{acts.map(([a, fn, pri]) => <button key={a} className={`btn${pri ? " pri" : ""}`} onClick={fn}>{a}</button>)}</div>}
    </div>
  );
}

async function loadToolbox(path: string) {
  if (!window.confirm(`Load the Python toolbox ${path.split(/[\\/]/).pop()}? It runs code on this computer. Load only toolboxes you trust.`)) return;
  try {
    const r = await call<any>("toolbox.load", { path });
    set({ tools: r.tools });
    toast(r.added?.length ? `Loaded ${r.added.length} tool${r.added.length > 1 ? "s" : ""}: ${r.added.join(", ")}` : "Toolbox loaded, no new tools");
  } catch (e: any) { toast(e.message); }
}

// --------------------------------------------------------------- bookmarks
function Bookmarks() {
  const bms = useStore((s) => s.project?.bookmarks || []);
  async function save(list: any[]) {
    try { applyState(await call("project.set", { bookmarks: list })); } catch (e: any) { toast(e.message); }
  }
  function add() {
    const b = mapBounds();
    if (!b) { toast("Move the map once, then add the bookmark"); return; }
    const name = window.prompt("Bookmark name", `Bookmark ${bms.length + 1}`);
    if (!name) return;
    save([...bms, { name, bounds: b, scale: "" }]);
  }
  return (
    <>
      {bms.map((b, i) => (
        <div key={i} className="row" role="button" tabIndex={0} onClick={() => fitBounds(b.bounds, { padding: 10 })}>
          <I n="loc" /><span style={{ flex: 1 }}><b>{b.name}</b><small>{b.scale || "Saved view"}</small></span>
          <button className="more" aria-label={`Delete ${b.name}`} title="Delete bookmark" onClick={(e) => { e.stopPropagation(); save(bms.filter((_, k) => k !== i)); }}><I n="x" size={14} /></button>
        </div>
      ))}
      {!bms.length && <p className="note" style={{ padding: "0 8px" }}>No bookmarks yet.</p>}
      <div className="acts" style={{ padding: "0 8px" }}><button className="btn" onClick={add}>Add bookmark for this view</button></div>
    </>
  );
}

export function useLayerOptions(kinds: string[], geoms?: string[]) {
  const layers = useStore((s) => s.project?.layers || []);
  return useMemo(() => layers.filter((l) => kinds.includes(l.kind === "image" ? "raster" : l.kind) && (!geoms?.length || !l.geometry || geoms.includes(l.geometry))), [layers, kinds.join(), geoms?.join()]);
}
export { layerById };

/** Which of the project's maps is open, with New, Rename, Duplicate and Delete. */
function MapSwitch() {
  const maps = useStore((s) => s.project?.maps) || [];
  const cur = useStore((s) => s.project?.map_id) || "";
  const pm = () => import("../projmaps");
  return (
    <div className="mapsw">
      <select aria-label="Open map" title="The project's maps. Each has its own layers, basemap and view." value={cur} onChange={async (e) => {
        const v = e.target.value;
        if (v === "__new") { (await pm()).newMap(); return; }
        (await pm()).openMap(v);
      }}>
        {maps.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        <option value="__new">New map…</option>
      </select>
      <button className="ib" title="Map options" aria-label="Map options" onClick={(e) => {
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        set({ popover: null, ctxMenu: { x: r.left, y: r.bottom + 4, items: [
          { label: "New map…", fn: async () => (await pm()).newMap() },
          { label: "Rename…", fn: async () => (await pm()).renameMap(cur) },
          { label: "Duplicate…", fn: async () => (await pm()).newMap(cur) },
          { label: "New layout of this map", fn: async () => (await pm()).newLayout() },
          { label: "", sep: true },
          { label: "Delete", fn: async () => (await pm()).removeMap(cur), disabled: maps.length < 2 } as any,
        ] } });
      }}><I n="dots" size={15} /></button>
    </div>
  );
}
