import { useEffect, useState } from "react";
import { call, pickFile } from "../engine";
import { runTool, startGeoref, dataFilters } from "../actions";
import { get, set, toast, useStore, type ToolDef, type ToolParam } from "../store";
import { CrsField } from "./CrsPicker";
import { fmt } from "../geo";

export function findTool(name: string): ToolDef | undefined {
  for (const c of get().tools) for (const t of c.tools) if (t.name === name) return t;
}

export function openToolByName(name: string, values: Record<string, any> = {}) {
  const t = findTool(name);
  if (!t) { toast(`No tool named ${name}`); return; }
  openTool(t, values);
}

export function openTool(t: ToolDef, values: Record<string, any> = {}) {
  if (t.ui_only && t.name === "georeference") {
    const s = get();
    const img = values.input || s.project?.layers.find((l) => l.kind === "image")?.id;
    if (img) startGeoref(img);
    else { toast("Add a scanned image without a coordinate system first, then georeference it"); set({ leftOpen: true, leftTab: "catalog" }); }
    return;
  }
  set({ dialog: { tool: t, values: { ...defaults(t), ...values } } });
}

function defaults(t: ToolDef) {
  const s = get();
  const v: Record<string, any> = {};
  const cur = s.project?.layers.find((l) => l.id === s.current);
  for (const p of t.params) {
    if (p.default !== undefined && p.default !== null) v[p.name] = p.default;
    else if (["vector", "raster", "layer"].includes(p.type)) {
      const ok = (s.project?.layers || []).filter((l) => layerFits(l, p));
      const pick = cur && layerFits(cur, p) && !Object.values(v).includes(cur.id) ? cur : ok.find((l) => !Object.values(v).includes(l.id));
      if (pick && p.required) v[p.name] = pick.id;
    }
  }
  return v;
}

function layerFits(l: any, p: ToolParam) {
  if (p.type === "vector") return l.kind === "vector" && (!p.geom?.length || !l.geometry || p.geom.includes(l.geometry));
  if (p.type === "raster") return l.kind === "raster" || l.kind === "image";
  return l.kind !== "tiles";
}

export function ToolDialog() {
  const d = useStore((s) => s.dialog);
  const layers = useStore((s) => s.project?.layers || []);
  const crs = useStore((s) => s.project?.crs);
  const [vals, setVals] = useState<Record<string, any>>({});
  const [fields, setFields] = useState<Record<string, { name: string; type: string }[]>>({});
  const [busy, setBusy] = useState(false);
  const [hidden, setHidden] = useState(false);
  useEffect(() => { if (d) { setVals(d.values || {}); setHidden(false); } }, [d]);
  const t = d?.tool;
  // load fields for any layer a field parameter depends on
  const deps = t ? t.params.filter((p) => (p.type === "field" || p.type === "fields") && p.of).map((p) => vals[p.of!]).join("|") : "";
  useEffect(() => {
    if (!t) return;
    for (const p of t.params) {
      if ((p.type !== "field" && p.type !== "fields") || !p.of) continue;
      const ref = vals[p.of];
      if (!ref || fields[ref]) continue;
      const isLayer = layers.some((l) => l.id === ref);
      (isLayer ? call<any[]>("layer.fields", { id: ref }) : call<any>("catalog.describe", { ref }).then((r) => (r.fields || []).map((f: string, i: number) => ({ name: f, type: /int|float/.test(r.dtypes?.[i] || "") ? "number" : "text" }))))
        .then((f) => setFields((m) => ({ ...m, [ref]: f }))).catch(() => undefined);
    }
  }, [deps, t]);
  if (!d || !t) return null;
  const upd = (k: string, v: any) => setVals((s) => ({ ...s, [k]: v }));
  const close = () => set({ dialog: null });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const params: Record<string, any> = {};
    for (const p of t!.params) {
      let v = vals[p.name];
      if (v === "" || v === undefined) continue;
      if (p.type === "number") v = Number(v);
      if (p.type === "integer") v = Math.round(Number(v));
      params[p.name] = v;
    }
    setBusy(true);
    try {
      await runTool(t!, params);
      close();
    } catch { /* toast shown */ } finally { setBusy(false); }
  }

  function pickOnMap(p: ToolParam) {
    setHidden(true);
    set({
      pick: {
        kind: p.type === "points" ? "points" : "point", label: `${t!.label}: click the map for ${p.label.toLowerCase()}`, points: p.type === "points" ? vals[p.name] || [] : [],
        onDone: (v: any) => { upd(p.name, v); setHidden(false); },
      },
    });
  }

  const field = (p: ToolParam) => {
    const v = vals[p.name] ?? "";
    const id = `tp-${p.name}`;
    const lab = <>{p.label}{!p.required || p.default != null ? "" : " *"}</>;
    switch (p.type) {
      case "vector": case "raster": case "layer": {
        const opts = layers.filter((l) => layerFits(l, p));
        const external = v && !opts.some((l) => l.id === v);
        return (
          <label className="f" htmlFor={id} key={p.name}>{lab}
            <div className="inrow">
              <select id={id} value={v} onChange={(e) => upd(p.name, e.target.value)} style={{ flex: 1 }}>
                {!p.required && <option value="">(none)</option>}
                {p.required && !v && <option value="">Choose a layer</option>}
                {opts.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                {external && <option value={v}>{String(v).split(/[\\/]/).pop()}</option>}
              </select>
              <button type="button" className="btn sm" onClick={async () => { const f = await pickFile({ title: p.label, filters: await dataFilters() }); if (f) upd(p.name, f); }}>Browse</button>
            </div>
          </label>
        );
      }
      case "layers": {
        const sel: string[] = Array.isArray(v) ? v : [];
        return (
          <div className="f" key={p.name} style={{ display: "grid", gap: 4, fontSize: 12.5, fontWeight: 500, color: "var(--mute)" }}>{lab}
            <div className="multi">
              {layers.filter((l) => l.kind !== "tiles").map((l) => (
                <label key={l.id} className="chk" style={{ minHeight: 30, color: "var(--ink)" }}>
                  <input type="checkbox" checked={sel.includes(l.id)} onChange={(e) => upd(p.name, e.target.checked ? [...sel, l.id] : sel.filter((x) => x !== l.id))} />{l.name}
                </label>
              ))}
            </div>
          </div>
        );
      }
      case "field": {
        const fl = (fields[vals[p.of || ""]] || []).filter((f) => !f.name.startsWith("__"));
        return (
          <label className="f" htmlFor={id} key={p.name}>{lab}
            <select id={id} value={v} onChange={(e) => upd(p.name, e.target.value)}>
              <option value="">{p.required && p.default == null ? "Choose a field" : "(none)"}</option>
              {fl.map((f) => <option key={f.name} value={f.name}>{f.name}{f.type === "number" ? " · number" : ""}</option>)}
            </select>
          </label>
        );
      }
      case "fields": {
        const fl = (fields[vals[p.of || ""]] || []).filter((f) => !f.name.startsWith("__"));
        const sel: string[] = Array.isArray(v) ? v : typeof v === "string" && v ? v.split(",").map((x) => x.trim()) : [];
        return (
          <div className="f" key={p.name} style={{ display: "grid", gap: 4, fontSize: 12.5, fontWeight: 500, color: "var(--mute)" }}>{lab}{p.help && <small style={{ fontWeight: 400 }}> · {p.help}</small>}
            <div className="multi">
              {!fl.length && <span className="note" style={{ margin: 0 }}>Choose {p.of ? `the ${t!.params.find((x) => x.name === p.of)?.label.toLowerCase() || "layer"}` : "a layer"} first</span>}
              {fl.map((f) => (
                <label key={f.name} className="chk" style={{ minHeight: 30, color: "var(--ink)" }}>
                  <input type="checkbox" checked={sel.includes(f.name)} onChange={(e) => upd(p.name, e.target.checked ? [...sel, f.name] : sel.filter((x) => x !== f.name))} />{f.name}{f.type === "number" ? <small style={{ color: "var(--mute)" }}> · number</small> : null}
                </label>
              ))}
            </div>
          </div>
        );
      }
      case "bool":
        return <label className="chk" key={p.name} style={{ paddingLeft: 0 }}><input type="checkbox" checked={!!v} onChange={(e) => upd(p.name, e.target.checked)} />{p.label}</label>;
      case "enum":
        return (
          <label className="f" htmlFor={id} key={p.name}>{lab}
            <select id={id} value={v} onChange={(e) => upd(p.name, e.target.value)}>{(p.options || []).map((o) => <option key={o}>{o}</option>)}</select>
          </label>
        );
      case "number": case "integer":
        return <label className="f" htmlFor={id} key={p.name}>{lab}<input id={id} type="number" step={p.type === "integer" ? 1 : "any"} value={v} onChange={(e) => upd(p.name, e.target.value)} /></label>;
      case "expression":
        return <label className="f" htmlFor={id} key={p.name}>{lab}<textarea id={id} rows={2} value={v} onChange={(e) => upd(p.name, e.target.value)} placeholder={t!.name === "raster_calculator" ? '("Lidar DEM, 1 m" - 480) * 0.3048' : "zoning = 'R-1' and acres > 2"} /></label>;
      case "path": {
        const save = /^(create_|export_|feature_class_to)/.test(t!.name);
        const dir = p.name === "folder";
        return (
          <label className="f" htmlFor={id} key={p.name}>{lab}
            <div className="inrow">
              <input id={id} value={v} onChange={(e) => upd(p.name, e.target.value)} />
              <button type="button" className="btn sm" onClick={async () => { const f = await pickFile({ title: p.label, save: save && !dir, directory: dir || (p.name === "workspace" && false), defaultPath: v || get().project?.home }); if (f) upd(p.name, f); }}>Browse</button>
            </div>
          </label>
        );
      }
      case "crs": {
        const hasTf = t.params.some((x) => x.type === "transformation");
        const inp = t.params.find((x) => x.type === "vector" || x.type === "raster" || x.type === "layer");
        const src = hasTf && inp ? layers.find((l) => l.id === vals[inp.name])?.crs : null;
        return (
          <div className="f" key={p.name} style={{ display: "grid", gap: 4, fontSize: 12.5, fontWeight: 500, color: "var(--mute)" }}>{lab}
            <CrsField value={v || ""} placeholder={crs ? `Project: ${crs}` : "Choose a coordinate system"} source={src} title={p.label}
              onChange={(c) => setVals((s) => ({ ...s, [p.name]: c.code, ...(hasTf ? { transformation: c.transformation || "", _transformation_name: c.transformation_name || "" } : {}) }))} />
          </div>
        );
      }
      case "transformation":
        return (
          <div className="f" key={p.name} style={{ display: "grid", gap: 4, fontSize: 12.5, fontWeight: 500, color: "var(--mute)" }}>{lab}
            <div className="inrow" style={{ alignItems: "center" }}>
              <span style={{ flex: 1, color: "var(--ink)", fontWeight: 400 }}>{v ? vals._transformation_name || "Chosen transformation" : "Most accurate available (automatic)"}</span>
              {v && <button type="button" className="btn sm" onClick={() => upd(p.name, "")}>Use automatic</button>}
            </div>
            <small style={{ fontWeight: 400 }}>Choose another in the output coordinate system picker.</small>
          </div>
        );
      case "point": case "points": {
        const pts: number[][] = p.type === "point" ? (Array.isArray(v) && v.length === 2 ? [v] : []) : Array.isArray(v) ? v : [];
        return (
          <div key={p.name} style={{ display: "grid", gap: 4, fontSize: 12.5, fontWeight: 500, color: "var(--mute)" }}>{lab}
            <div className="inrow" style={{ alignItems: "center" }}>
              <span style={{ flex: 1, color: "var(--ink)", fontFamily: "ui-monospace,Consolas,monospace", fontSize: 12 }}>
                {pts.length ? pts.slice(0, 3).map((q) => `${fmt(q[0], 5)}, ${fmt(q[1], 5)}`).join(" · ") + (pts.length > 3 ? ` +${pts.length - 3}` : "") : "None yet"}
              </span>
              <button type="button" className="btn sm" onClick={() => pickOnMap(p)}>Pick on map</button>
              {pts.length > 0 && <button type="button" className="btn sm" onClick={() => upd(p.name, p.type === "point" ? "" : [])}>Clear</button>}
            </div>
          </div>
        );
      }
      default:
        return <label className="f" htmlFor={id} key={p.name}>{lab}<input id={id} value={v} onChange={(e) => upd(p.name, e.target.value)} placeholder={p.help || ""} /></label>;
    }
  };

  if (hidden) return null;
  return (
    <div className="modal" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="dlg" role="dialog" aria-modal="true" aria-label={t.label}>
        <form onSubmit={submit}>
          <h3>{t.label}</h3>
          <p className="desc">{t.description}</p>
          {t.writes && <div className="warn">This tool changes existing data. Undo can take it back.</div>}
          {t.params.map(field)}
          <p className="note">{t.background ? "Runs in the background in the GIS Pro engine. Progress shows under History." : "Runs locally in the GIS Pro engine. Results arrive as new layers. The agent calls this same tool."}</p>
          <div className="acts">
            <button type="button" className="btn" onClick={close}>Cancel</button>
            <button className="btn pri" type="submit" disabled={busy}>{busy ? "Running…" : "Run"}</button>
          </div>
        </form>
      </div>
    </div>
  );
}
