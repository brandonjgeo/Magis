// Selection commands, as in ArcGIS Pro's Map > Selection group: select by attribute or location, select all,
// switch, clear, zoom to the selection and export the selected features. Used by the toolbar's Selection menu
// and the Selection submenu of each layer.
import { call } from "../engine";
import { fitBounds } from "../mapctl";
import { get, refreshState, set, toast, useStore, layerById } from "../store";
import { openToolByName } from "./ToolDialog";
import { I } from "../icons";
import type { Item } from "./CatalogMenus";

let anchorX = 300;
export const setSelectionAnchor = (x: number) => { anchorX = x; };

const vectorLayers = () => (get().project?.layers || []).filter((l) => l.kind === "vector");
const selCount = (id?: string) => {
  const s = get().project?.selection || {};
  return id ? (s[id]?.length || 0) : Object.values(s).reduce((n, f) => n + f.length, 0);
};

async function run(fn: () => Promise<any>, msg?: (r: any) => string) {
  try { const r = await fn(); await refreshState(); if (msg) toast(msg(r)); } catch (e: any) { toast(e.message); }
}

export async function zoomToSelection(layer?: string) {
  try {
    const b = await call<number[] | null>("select.extent", { layer: layer || null });
    if (!b) { toast("Nothing is selected"); return; }
    fitBounds(b, { maxZoom: 19 });
  } catch (e: any) { toast(e.message); }
}

export function exportSelection(layer: string) {
  const l = layerById(layer);
  if (!selCount(layer)) { toast(`Nothing is selected in ${l?.name || "that layer"}`); return; }
  set({ modal: { kind: "export", data: { selection: layer, name: `${l?.name || "selection"} selection`, kind: "vector", driver: "GPKG" } } });
}

/** The Selection commands for one layer (layer menu), or for the current layer (toolbar). */
export function selectionItems(layer?: string): Item[] {
  const id = layer || get().current || vectorLayers()[0]?.id;
  const l = id ? layerById(id) : null;
  const n = id ? selCount(id) : 0;
  const vec = l?.kind === "vector";
  return [
    { label: "Select by attribute…", fn: () => openToolByName("select_by_attribute", vec ? { input: id } : {}), hint: "Select features with an expression, such as zoning = 'R-1'" },
    { label: "Select by location…", fn: () => openToolByName("select_by_location", vec ? { input: id } : {}), hint: "Select features that intersect, are within, or are near another layer" },
    { label: "", sep: true },
    { label: "Select all", disabled: !vec, fn: () => run(() => call("select.all", { layer: id }), (r) => `Selected ${r.fids} in ${l!.name}`) },
    { label: "Switch selection", disabled: !vec, fn: () => run(() => call("select.switch", { layer: id }), (r) => `${r.fids} selected in ${l!.name}`) },
    { label: "Clear selection", disabled: !n, fn: () => run(() => call("select.clear", { layer: id })) },
    { label: "", sep: true },
    { label: "Zoom to selection", disabled: !n, fn: () => zoomToSelection(id) },
    { label: "Open table of selected", disabled: !n, fn: () => set({ sheet: { layer: id!, selectedOnly: true } as any }) },
    { label: "Export selected features…", disabled: !n, fn: () => exportSelection(id!), hint: "Write the selected features to a new feature table or file, in any format" },
  ];
}

/** The toolbar's one selection menu (point at Select): the Select tool, the commands for a layer, and one Clear selection for everything. */
export function SelectMenu() {
  const layers = useStore((s) => s.project?.layers || []).filter((l) => l.kind === "vector");
  const current = useStore((s) => s.current);
  const selection = useStore((s) => s.project?.selection || {});
  const cur = layers.find((l) => l.id === current) || layers[0];
  const total = Object.values(selection).reduce((n, f) => n + f.length, 0);
  const nLayers = Object.values(selection).filter((f) => f.length).length;
  const done = (e: React.MouseEvent) => (e.currentTarget as HTMLElement).blur();
  const ICON: Record<string, string> = { "Select by attribute…": "table", "Select by location…": "loc", "Select all": "stack", "Switch selection": "rotr", "Zoom to selection": "fit", "Open table of selected": "table", "Export selected features…": "share" };
  return (
    <div className="tbdrop glass selmenu" role="menu" aria-label="Select">
      <button role="menuitem" className="row" onClick={(e) => { set({ mapTool: "select" }); done(e); }}>
        <I n="cursor" /><span><b>Select</b><small>Click a feature; Shift-click to add or remove more</small></span>
      </button>
      {!layers.length ? <p className="note" style={{ margin: 8 }}>Add a feature layer to select from.</p> : <>
        <hr />
        <label className="f selin">Layer
          <select value={cur?.id} onChange={(e) => set({ current: e.target.value })}>
            {layers.map((l) => <option key={l.id} value={l.id}>{l.name}{selection[l.id]?.length ? ` (${selection[l.id].length} selected)` : ""}</option>)}
          </select>
        </label>
        {selectionItems(cur?.id).filter((it) => it.label !== "Clear selection").map((it, i) => it.sep ? <hr key={i} /> : (
          <button key={i} role="menuitem" className="row" disabled={it.disabled} title={it.hint} onClick={(e) => { done(e); it.fn?.(); }}><I n={ICON[it.label] || "dots"} /><span><b>{it.label}</b></span></button>
        ))}
        <hr />
        <button role="menuitem" className="row" disabled={!total} onClick={(e) => { done(e); run(() => call("select.clear"), () => "Selection cleared"); set({ feature: null }); }}>
          <I n="x" /><span><b>Clear selection</b><small>{total ? `${total.toLocaleString()} selected feature${total === 1 ? "" : "s"} in ${nLayers} layer${nLayers === 1 ? "" : "s"}` : "Nothing is selected"}</small></span>
        </button>
        {total > 0 && nLayers > 1 && <button role="menuitem" className="row" onClick={(e) => { done(e); zoomToSelection(); }}><I n="fit" /><span><b>Zoom to everything selected</b></span></button>}
      </>}
    </div>
  );
}

/** The old toolbar Selection popover (kept for the layer menus' shared commands). */
export function SelectionPop() {
  const layers = useStore((s) => s.project?.layers || []).filter((l) => l.kind === "vector");
  const current = useStore((s) => s.current);
  const selection = useStore((s) => s.project?.selection || {});
  const cur = layers.find((l) => l.id === current) || layers[0];
  const total = Object.values(selection).reduce((n, f) => n + f.length, 0);
  const close = () => set({ popover: null });
  return (
    <div className="pop glass" id="selpop" style={{ left: Math.max(8, Math.min(anchorX - 20, innerWidth - 300)) }} onClick={(e) => e.stopPropagation()}>
      {!layers.length ? <p className="note" style={{ margin: 8 }}>Add a feature layer to select from.</p> : <>
        <label className="f" style={{ margin: "4px 6px 6px" }}>Layer
          <select value={cur?.id} onChange={(e) => set({ current: e.target.value })}>
            {layers.map((l) => <option key={l.id} value={l.id}>{l.name}{selection[l.id]?.length ? ` (${selection[l.id].length} selected)` : ""}</option>)}
          </select>
        </label>
        {selectionItems(cur?.id).map((it, i) => it.sep ? <hr key={i} /> : (
          <button key={i} className="row" disabled={it.disabled} title={it.hint} onClick={() => { close(); it.fn?.(); }}><span><b>{it.label}</b></span></button>
        ))}
        {total > 0 && <>
          <hr />
          <button className="row" onClick={() => { close(); zoomToSelection(); }}><I n="fit" /><span><b>Zoom to everything selected</b><small>{total} feature{total === 1 ? "" : "s"} in {Object.values(selection).filter((f) => f.length).length} layer(s)</small></span></button>
          <button className="row" onClick={() => { close(); run(() => call("select.clear")); set({ feature: null }); }}><I n="x" /><span><b>Clear all selections</b></span></button>
        </>}
      </>}
    </div>
  );
}
