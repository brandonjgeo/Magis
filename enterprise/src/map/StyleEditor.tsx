// Symbology, labels and pop-ups for one web map layer. Writes the same style format as GIS Pro desktop.
import { useMemo } from "react";
import { MARKERS, PALETTES, RAMPS, rampN } from "./symbols";
import type { WebLayer } from "./style";
import { ColorField, Segmented } from "../ui";

export function fieldsOf(l: WebLayer, fc: any): { name: string; type: string }[] {
  if (l.fields?.length) return l.fields;
  const p = fc?.features?.[0]?.properties || {};
  return Object.keys(p).filter((k) => !k.startsWith("__")).map((k) => ({ name: k, type: typeof p[k] === "number" ? "number" : "string" }));
}

export function quantiles(vals: number[], k: number) {
  const v = vals.filter((x) => isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return [0];
  const out: number[] = [v[0]];
  for (let i = 1; i < k; i++) out.push(v[Math.min(v.length - 1, Math.floor((i / k) * v.length))]);
  return [...new Set(out)];
}
function equal(vals: number[], k: number) {
  const v = vals.filter((x) => isFinite(x));
  if (!v.length) return [0];
  const lo = Math.min(...v), hi = Math.max(...v);
  return Array.from({ length: k }, (_, i) => +(lo + ((hi - lo) * i) / k).toPrecision(6));
}

export default function StyleEditor({ l, fc, onChange }: { l: WebLayer; fc: any; onChange: (l: WebLayer) => void }) {
  const s = l.style || {};
  const set = (p: any) => onChange({ ...l, style: { ...s, ...p } });
  const fields = useMemo(() => fieldsOf(l, fc), [l.fields, fc]);
  const numeric = fields.filter((f) => f.type === "number");
  const values = (field: string) => (fc?.features || []).map((f: any) => f.properties?.[field]);
  const geom = l.geometry || "point";
  const colorKey = geom === "line" ? "stroke" : "fill";

  function categorize(field: string, palette = "Bold") {
    const counts = new Map<string, number>();
    for (const v of values(field)) counts.set(String(v ?? ""), (counts.get(String(v ?? "")) || 0) + 1);
    const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k]) => k);
    const pal = PALETTES[palette];
    set({ type: "categorized", field, palette, colors: Object.fromEntries(top.map((k, i) => [k, pal[i % pal.length]])), show_other: counts.size > top.length, other: "#9aa0a6" });
  }
  function graduate(field: string, ramp = s.ramp || "Yellow to red", n = s.classes || 5, method = s.method || "quantile") {
    const v = values(field).map(Number);
    const breaks = method === "equal" ? equal(v, n) : quantiles(v, n);
    set({ type: "graduated", field, ramp, classes: n, method, breaks, colors: rampN(ramp, breaks.length) });
  }
  function proportional(field: string) {
    const v = values(field).map(Number).filter(isFinite);
    set({ type: "proportional", field, min: v.length ? Math.min(...v) : 0, max: v.length ? Math.max(...v) : 1 });
  }
  function changeType(t: string) {
    if (t === "single") set({ type: "single" });
    else if (t === "categorized") categorize(s.field && fields.some((f) => f.name === s.field) ? s.field : fields.find((f) => f.type === "string")?.name || fields[0]?.name);
    else if (t === "graduated") graduate(numeric.some((f) => f.name === s.field) ? s.field : numeric[0]?.name);
    else if (t === "proportional") proportional(numeric.some((f) => f.name === s.field) ? s.field : numeric[0]?.name);
    else set({ type: t });
  }
  const types: [string, string][] = [["single", "Single symbol"], ["categorized", "Unique values"], ["graduated", "Graduated colors"], ["proportional", "Proportional size"]];
  if (geom === "point") types.push(["heatmap", "Heat map"], ["cluster", "Clusters"]);

  return (
    <div className="styled">
      <label className="f">Draw with
        <select value={s.type || "single"} onChange={(e) => changeType(e.target.value)}>{types.map(([k, t]) => <option key={k} value={k} disabled={(k === "graduated" || k === "proportional") && !numeric.length}>{t}</option>)}</select>
      </label>
      {s.type === "categorized" && <>
        <label className="f">Field<select value={s.field} onChange={(e) => categorize(e.target.value, s.palette)}>{fields.map((f) => <option key={f.name}>{f.name}</option>)}</select></label>
        <label className="f">Colors<select value={s.palette || "Bold"} onChange={(e) => categorize(s.field, e.target.value)}>{Object.keys(PALETTES).map((p) => <option key={p}>{p}</option>)}</select></label>
        <div className="cats">{Object.entries(s.colors || {}).map(([k, c]) => (
          <label key={k} className="cat"><input type="color" value={c as string} onChange={(e) => set({ colors: { ...s.colors, [k]: e.target.value } })} aria-label={`Color for ${k}`} /><input value={s.labels?.[k] ?? k} onChange={(e) => set({ labels: { ...(s.labels || {}), [k]: e.target.value } })} aria-label={`Label for ${k}`} /></label>
        ))}</div>
        <label className="chk"><input type="checkbox" checked={s.show_other !== false} onChange={(e) => set({ show_other: e.target.checked })} />Show all other values</label>
      </>}
      {s.type === "graduated" && <>
        <label className="f">Field<select value={s.field} onChange={(e) => graduate(e.target.value)}>{numeric.map((f) => <option key={f.name}>{f.name}</option>)}</select></label>
        <div className="two">
          <label className="f">Classes<select value={s.classes || 5} onChange={(e) => graduate(s.field, s.ramp, +e.target.value)}>{[3, 4, 5, 6, 7].map((n) => <option key={n}>{n}</option>)}</select></label>
          <label className="f">Method<select value={s.method || "quantile"} onChange={(e) => graduate(s.field, s.ramp, s.classes, e.target.value)}><option value="quantile">Quantile</option><option value="equal">Equal interval</option></select></label>
        </div>
        <label className="f">Color ramp<select value={s.ramp || "Yellow to red"} onChange={(e) => graduate(s.field, e.target.value)}>{Object.keys(RAMPS).map((r) => <option key={r}>{r}</option>)}</select></label>
        <div className="ramp" style={{ background: `linear-gradient(90deg,${(s.colors || []).join(",")})` }} />
      </>}
      {s.type === "proportional" && <>
        <label className="f">Size by<select value={s.field} onChange={(e) => proportional(e.target.value)}>{numeric.map((f) => <option key={f.name}>{f.name}</option>)}</select></label>
        <ColorField label="Color" value={s[colorKey] || "#0a84ff"} onChange={(c) => set({ [colorKey]: c })} />
      </>}
      {s.type === "heatmap" && <>
        <label className="f">Weight by<select value={s.field || ""} onChange={(e) => { const f = e.target.value; const v = f ? values(f).map(Number).filter(isFinite) : []; set({ field: f || undefined, min: v.length ? Math.min(...v) : 0, max: v.length ? Math.max(...v) : 1 }); }}><option value="">Nothing (count)</option>{numeric.map((f) => <option key={f.name}>{f.name}</option>)}</select></label>
        <label className="f">Colors<select value={s.ramp || "Heat"} onChange={(e) => set({ ramp: e.target.value })}>{Object.keys(RAMPS).map((r) => <option key={r}>{r}</option>)}</select></label>
        <label className="f">Radius {s.heat_radius ?? 24} px<input type="range" min={6} max={60} value={s.heat_radius ?? 24} onChange={(e) => set({ heat_radius: +e.target.value })} /></label>
      </>}
      {(!s.type || s.type === "single" || s.type === "cluster") && (
        <ColorField label={geom === "line" ? "Line color" : "Fill color"} value={s[colorKey] || "#0a84ff"} onChange={(c) => set({ [colorKey]: c })} />
      )}
      {geom === "point" && s.type !== "heatmap" && <>
        <label className="f">Marker<select value={s.marker || "circle"} onChange={(e) => set({ marker: e.target.value })}>{MARKERS.map((m) => <option key={m}>{m}</option>)}</select></label>
        {s.type !== "proportional" && <label className="f">Size {s.radius ?? 5}<input type="range" min={2} max={20} value={s.radius ?? 5} onChange={(e) => set({ radius: +e.target.value })} /></label>}
        <ColorField label="Outline" value={s.stroke || "#ffffff"} onChange={(stroke) => set({ stroke })} />
      </>}
      {geom === "polygon" && <>
        <ColorField label="Outline" value={s.stroke || "#ffffff"} onChange={(stroke) => set({ stroke })} />
        <label className="f">Fill transparency {Math.round((1 - (s.fill_opacity ?? 0.6)) * 100)}%<input type="range" min={0} max={1} step={0.05} value={1 - (s.fill_opacity ?? 0.6)} onChange={(e) => set({ fill_opacity: +(1 - +e.target.value).toFixed(2) })} /></label>
      </>}
      {geom !== "point" && s.type !== "proportional" && <label className="f">{geom === "line" ? "Line width" : "Outline width"} {s.width ?? (geom === "line" ? 2 : 1.2)}<input type="range" min={0} max={10} step={0.5} value={s.width ?? (geom === "line" ? 2 : 1.2)} onChange={(e) => set({ width: +e.target.value })} /></label>}
      {geom === "line" && <label className="f">Pattern<select value={s.dash || "solid"} onChange={(e) => set({ dash: e.target.value })}><option value="solid">Solid</option><option value="dash">Dashed</option><option value="dot">Dotted</option><option value="dashdot">Dash dot</option><option value="long">Long dash</option></select></label>}

      <h4>Labels</h4>
      <label className="chk"><input type="checkbox" checked={!!s.label?.on} onChange={(e) => set({ label: { size: 11, color: "#3a3a3c", ...(s.label || {}), on: e.target.checked, field: s.label?.field || fields.find((f) => f.type === "string")?.name || fields[0]?.name } })} />Label features</label>
      {s.label?.on && <>
        <label className="f">Label field<select value={s.label.field} onChange={(e) => set({ label: { ...s.label, field: e.target.value } })}>{fields.map((f) => <option key={f.name}>{f.name}</option>)}</select></label>
        <div className="two">
          <label className="f">Size<input type="number" min={6} max={40} value={s.label.size ?? 11} onChange={(e) => set({ label: { ...s.label, size: +e.target.value } })} /></label>
          <ColorField label="Color" value={s.label.color || "#3a3a3c"} onChange={(color) => set({ label: { ...s.label, color } })} />
        </div>
        <label className="chk"><input type="checkbox" checked={!!s.label.bold} onChange={(e) => set({ label: { ...s.label, bold: e.target.checked } })} />Bold</label>
      </>}

      <h4>Pop-ups</h4>
      <label className="chk"><input type="checkbox" checked={l.popup?.enabled !== false} onChange={(e) => onChange({ ...l, popup: { ...(l.popup || {}), enabled: e.target.checked } })} />Show a pop-up when a feature is clicked</label>
      {l.popup?.enabled !== false && <>
        <label className="f">Title<input value={l.popup?.title || ""} placeholder={`{${fields[0]?.name || "name"}}`} onChange={(e) => onChange({ ...l, popup: { ...(l.popup || { enabled: true }), title: e.target.value } })} /></label>
        <small className="mute">Use {"{field}"} to put a value in the title.</small>
        <div className="fieldchecks">{fields.map((f) => {
          const on = !l.popup?.fields?.length || l.popup.fields.includes(f.name);
          return <label key={f.name} className="chk"><input type="checkbox" checked={on} onChange={(e) => {
            const cur = l.popup?.fields?.length ? l.popup.fields : fields.map((x) => x.name);
            const next = e.target.checked ? [...cur, f.name] : cur.filter((x) => x !== f.name);
            onChange({ ...l, popup: { ...(l.popup || { enabled: true }), fields: next } });
          }} />{f.name}</label>;
        })}</div>
      </>}

      <h4>Visible range</h4>
      <Segmented value={l.minzoom != null ? "range" : "all"} onChange={(v) => onChange({ ...l, minzoom: v === "range" ? 12 : undefined, maxzoom: v === "range" ? 22 : undefined })} options={[["all", "At all scales"], ["range", "Zoomed in only"]]} />
      {l.minzoom != null && <label className="f">Show from zoom {l.minzoom}<input type="range" min={0} max={20} value={l.minzoom} onChange={(e) => onChange({ ...l, minzoom: +e.target.value })} /></label>}
    </div>
  );
}
