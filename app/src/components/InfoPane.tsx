import { useEffect, useState } from "react";
import { call } from "../engine";
import { fitBounds } from "../mapctl";
import { boundsOf } from "../geo";
import { bump, layerById, refreshState, set, toast, useStore } from "../store";
import { ask } from "./Agent";

export function InfoPane() {
  const f = useStore((s) => s.feature);
  const dv = useStore((s) => (s.feature ? s.dataVersion[s.feature.layer] : 0));
  const sel = useStore((s) => s.project?.selection);
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [edit, setEdit] = useState<Record<string, any> | null>(null);
  const [fields, setFields] = useState<any[]>([]);
  useEffect(() => {
    setEdit(null);
    if (!f) { setD(null); return; }
    call("layer.feature", { id: f.layer, fid: f.fid }).then((r) => { setD(r); setErr(null); }).catch((e) => { setD(null); setErr(e.message); });
    call<any[]>("layer.fields", { id: f.layer }).then(setFields).catch(() => setFields([]));
  }, [f?.layer, f?.fid, dv]);
  const selCount = Object.values(sel || {}).reduce((n, a) => n + a.length, 0);
  if (!f) return <p className="note" style={{ padding: 8 }}>Select a feature on the map to see its details. Shift-click adds to the selection.</p>;
  if (err) return <p className="note err" style={{ padding: 8 }}>{err}</p>;
  if (!d) return <p className="note" style={{ padding: 8 }}>Loading…</p>;
  const l = layerById(f.layer);
  const props = Object.entries(d.properties).filter(([k]) => !k.startsWith("__"));
  const titleField = ["name", "parcel_id", "id", "full_addr", "site_no", "bridge_id"].find((k) => d.properties[k] != null);
  const title = titleField ? String(d.properties[titleField]) : `Feature ${d.fid}`;
  async function saveAttrs() {
    const values: Record<string, any> = {};
    for (const [k, v] of Object.entries(edit!)) if (String(v ?? "") !== String(d.properties[k] ?? "")) values[k] = v;
    if (!Object.keys(values).length) { setEdit(null); return; }
    try {
      await call("edit.attributes", { layer: f!.layer, fid: f!.fid, values });
      bump([f!.layer]);
      await refreshState();
      setEdit(null);
      toast("Attributes saved. Undo takes them back.");
    } catch (e: any) { toast(e.message); }
  }
  const ftype = (k: string) => fields.find((x) => x.name === k)?.type;
  return (
    <>
      <div className="card">
        <h3 style={{ fontSize: 17 }}>{title}</h3>
        <div className="note" style={{ margin: "-4px 0 8px" }}>{l?.name} · feature {d.fid}{selCount > 1 ? ` · ${selCount} selected` : ""}</div>
        <div className="kv">
          {props.map(([k, v]) => [
            <span key={k + "k"}>{k}</span>,
            <span key={k + "v"}>{edit ? <input type={ftype(k) === "number" ? "number" : "text"} step="any" value={edit[k] ?? ""} onChange={(e) => setEdit({ ...edit, [k]: e.target.value })} /> : v === null || v === "" ? <span style={{ color: "var(--mute)" }}>—</span> : String(v)}</span>,
          ])}
        </div>
      </div>
      {Object.keys(d.measures || {}).length > 0 && (
        <div className="card"><h3>Measurements</h3><div className="kv">{Object.entries(d.measures).map(([k, v]) => [<span key={k + "k"}>{k}</span>, <span key={k + "v"}>{String(v)}</span>])}</div></div>
      )}
      <div className="acts" style={{ padding: "0 4px" }}>
        {edit ? (
          <>
            <button className="btn pri" onClick={saveAttrs}>Save</button>
            <button className="btn" onClick={() => setEdit(null)}>Cancel</button>
          </>
        ) : (
          <>
            <button className="btn" onClick={() => { set({ right: "ai" }); ask(`What should I know about ${title} in ${l?.name}?`); }}>Ask the agent</button>
            <button className="btn" onClick={() => setEdit(Object.fromEntries(props.map(([k, v]) => [k, v ?? ""])))}>Edit attributes</button>
            <button className="btn" onClick={() => d.geometry && fitBounds(boundsOf({ type: "Feature", geometry: d.geometry }), { maxZoom: 19 })}>Zoom to</button>
            <button className="btn" onClick={() => set({ sheet: { layer: f.layer } })}>Open table</button>
          </>
        )}
      </div>
    </>
  );
}
