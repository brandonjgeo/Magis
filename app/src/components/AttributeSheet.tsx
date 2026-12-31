import { useEffect, useRef, useState } from "react";
import { I } from "../icons";
import { call } from "../engine";
import { fitBounds } from "../mapctl";
import { boundsOf } from "../geo";
import { bump, get, layerById, refreshState, set, toast, useStore } from "../store";
import { insets, panelStyle, setDock, startPanelDrag, startPanelResize, startSheetHeight } from "../dock";
import { dockBack, popOut, post } from "../bus";
import { selectFeature } from "./MapView";
import { openToolByName } from "./ToolDialog";

const PAGE = 200;

export function AttributeSheet({ windowed = false }: { windowed?: boolean }) {
  const sheet = useStore((s) => s.sheet);
  const layer = useStore((s) => (s.sheet ? s.project?.layers.find((l) => l.id === s.sheet!.layer) : undefined));
  const selection = useStore((s) => (s.sheet ? s.project?.selection[s.sheet.layer] : undefined));
  const dv = useStore((s) => (s.sheet ? s.dataVersion[s.sheet.layer] : 0));
  const dock = useStore((s) => s.docks.sheet);
  const box = useStore((s) => (windowed ? undefined : s.docks.sheet.mode === "float" ? panelStyle(s, "sheet") : (() => { const i = insets(s); return { left: i.left, right: i.right, height: s.sheetH }; })()));
  const secRef = useRef<HTMLElement>(null);
  const [data, setData] = useState<{ columns: string[]; rows: any[][]; total: number; count: number } | null>(null);
  const [filter, setFilter] = useState(sheet?.filter || "");
  const [sort, setSort] = useState<{ col: string; desc: boolean } | null>(null);
  const [selOnly, setSelOnly] = useState(!!sheet?.selectedOnly);
  const [types, setTypes] = useState<Record<string, string>>({});
  const [cell, setCell] = useState<{ fid: number; col: string; v: string } | null>(null);
  const sb = useRef<HTMLDivElement>(null);
  const selKey = (selection || []).join(",");

  const load = async (offset = 0) => {
    if (!sheet) return;
    try {
      const r = await call<any>("layer.table", { id: sheet.layer, offset, limit: PAGE, filter, sort: sort?.col, desc: sort?.desc, selected_only: selOnly });
      setData((d) => (offset && d ? { ...r, rows: [...d.rows, ...r.rows] } : r));
    } catch (e: any) { toast(e.message); setData(null); }
  };
  useEffect(() => { setFilter(sheet?.filter || ""); setSelOnly(!!sheet?.selectedOnly); setSort(null); }, [sheet?.layer]);
  useEffect(() => {
    if (!sheet) return;
    call<any[]>("layer.fields", { id: sheet.layer }).then((f) => setTypes(Object.fromEntries(f.map((x) => [x.name, x.type])))).catch(() => setTypes({}));
  }, [sheet?.layer, dv]);
  useEffect(() => { const t = setTimeout(() => load(0), 150); return () => clearTimeout(t); }, [sheet?.layer, filter, sort?.col, sort?.desc, selOnly, dv, selOnly ? selKey : ""]);
  if (!sheet || (!windowed && dock.mode === "window")) return null;
  const sel = new Set(selection || []);
  const floating = !windowed && dock.mode === "float";
  const onScroll = () => {
    const el = sb.current;
    if (el && data && data.rows.length < data.total && el.scrollTop + el.clientHeight > el.scrollHeight - 120) load(data.rows.length);
  };
  async function saveCell() {
    if (!cell) return;
    const c = cell;
    setCell(null);
    try {
      await call("edit.attributes", { layer: sheet!.layer, fid: c.fid, values: { [c.col]: c.v } });
      bump([sheet!.layer]);
      await refreshState();
    } catch (e: any) { toast(e.message); }
  }
  async function zoomSelected() {
    if (!sel.size) return;
    const gj = await call<any>("layer.geojson", { id: sheet!.layer });
    const fs = gj.features.filter((f: any) => sel.has(f.properties.__fid));
    const b = boundsOf({ type: "FeatureCollection", features: fs });
    if (windowed) post({ t: "zoom", bounds: b }); else fitBounds(b, { maxZoom: 19 });
  }
  return (
    <section id="sheet" ref={secRef} className={`glass${floating ? " floating" : ""}${windowed ? " windowed" : ""}`} aria-label="Attribute table" style={box}>
      {!windowed && !floating && <div className="vgrip" title="Drag to make the table taller or shorter" onPointerDown={startSheetHeight} />}
      <div className="sh" onPointerDown={windowed ? undefined : (e) => startPanelDrag("sheet", e, secRef.current)} title={windowed ? undefined : "Drag to move the table. Drag it to the bottom edge to dock it again."}>
        <I n="table" style={{ color: "var(--mute)", flex: "none" }} />
        <div className="shtitle">
          <b>{layer?.name || "Table"}</b>
          <small>{data ? `${data.total.toLocaleString()}${data.total !== data.count ? ` of ${data.count.toLocaleString()}` : ""} rows` : "Loading"}{sel.size ? ` · ${sel.size} selected` : ""}</small>
        </div>
        <div className="pseg" role="group" aria-label="Rows to show">
          <button aria-pressed={!selOnly} onClick={() => setSelOnly(false)}>All</button>
          <button aria-pressed={selOnly} onClick={() => setSelOnly(true)}>Selected</button>
        </div>
        {sel.size > 0 && <button className="btn sm ib" title="Zoom to selected" onClick={zoomSelected}><I n="fit" size={14} /><span>Zoom to</span></button>}
        {sel.size > 0 && <button className="btn sm ib" title="Clear selection" onClick={async () => { await call("select.clear", { layer: sheet.layer }); await refreshState(); }}><I n="x" size={13} /><span>Clear</span></button>}
        <button className="btn sm ib" title="Add or calculate a field" onClick={() => (windowed ? post({ t: "tool", name: "calculate_field", params: { input: sheet.layer } }) : openToolByName("calculate_field", { input: sheet.layer }))}><I n="plus" size={14} /><span>Calculate</span></button>
        <input type="search" placeholder="Filter rows" aria-label="Filter rows" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <span className="shdiv" />
        {windowed
          ? <button className="tb sq" title="Put the table back in the main window" aria-label="Dock in the main window" onClick={dockBack}><I n="dockb" size={16} /></button>
          : <>
            <button className="tb sq" title={floating ? "Dock at the bottom of the map" : "Float the table over the map"} aria-label={floating ? "Dock the table" : "Float the table"} onClick={() => (floating ? setDock("sheet", "docked") : setDock("sheet", "float", { x: innerWidth / 2 - 380, y: innerHeight - 420, w: 760, h: 340 }))}><I n={floating ? "dockb" : "float"} size={16} /></button>
            <button className="tb sq" title="Open the table in its own window" aria-label="Open in a new window" onClick={() => popOut("sheet")}><I n="popout" size={16} /></button>
          </>}
        {!windowed && <button className="tb sq" aria-label="Close attribute table" title="Close" onClick={() => set({ sheet: null })}><I n="x" size={14} /></button>}
      </div>
      <div className="sb" ref={sb} onScroll={onScroll}>
        {data && (
          <table>
            <thead>
              <tr>
                <th className="n" style={{ width: 50 }}>FID</th>
                {data.columns.map((c) => (
                  <th key={c} className={types[c] === "number" ? "n" : ""} onClick={() => setSort((s) => (s?.col === c ? (s.desc ? null : { col: c, desc: true }) : { col: c, desc: false }))}>
                    {c}{sort?.col === c ? (sort.desc ? " ↓" : " ↑") : ""}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => {
                const fid = r[0];
                return (
                  <tr key={fid} className={sel.has(fid) ? "sel" : ""} onClick={(e) => { if (layer?.geometry) selectFeature(sheet.layer, fid, e.shiftKey || e.ctrlKey || e.metaKey).then(() => { if (windowed) post({ t: "feature", layer: sheet.layer, fid }); }); }}>
                    <td className="n" style={{ color: "var(--mute)" }}>{fid}</td>
                    {r.slice(1).map((v, i) => {
                      const col = data.columns[i];
                      const editing = cell && cell.fid === fid && cell.col === col;
                      return (
                        <td key={i} className={types[col] === "number" ? "n" : ""} onDoubleClick={(e) => { e.stopPropagation(); setCell({ fid, col, v: v == null ? "" : String(v) }); }} title="Double-click to edit">
                          {editing ? (
                            <input autoFocus value={cell!.v} onClick={(e) => e.stopPropagation()} onChange={(e) => setCell({ ...cell!, v: e.target.value })} onBlur={saveCell} onKeyDown={(e) => { if (e.key === "Enter") saveCell(); if (e.key === "Escape") setCell(null); }} />
                          ) : v == null ? <span style={{ color: "var(--mute)" }}>—</span> : typeof v === "number" ? v.toLocaleString(undefined, { maximumFractionDigits: 3 }) : String(v)}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
              {!data.rows.length && <tr><td colSpan={data.columns.length + 1} style={{ color: "var(--mute)" }}>{selOnly ? "Nothing selected in this layer." : "No rows match."}</td></tr>}
            </tbody>
          </table>
        )}
      </div>
      {floating && <div className="rgrip" title="Drag to resize" onPointerDown={(e) => startPanelResize("sheet", e)} />}
    </section>
  );
}
