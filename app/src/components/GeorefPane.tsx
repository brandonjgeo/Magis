import { useEffect, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import { call } from "../engine";
import { ctl, currentView } from "../mapctl";
import { lonLat, fmt, crsUnit, metersPerPixel } from "../geo";
import { previewFor } from "../mapsync";
import { handleResult } from "../actions";
import { applyState, bump, get, layerById, set, toast, useStore } from "../store";

const TRANSFORMS = ["1st order polynomial", "2nd order polynomial", "3rd order polynomial", "Spline"];

function affineCorners(aff: number[], w: number, h: number) {
  const [a1, a2, a3, b1, b2, b3] = aff;
  const xy = (px: number, py: number) => [a1 + a2 * px + a3 * py, b1 + b2 * px + b3 * py];
  const c = [xy(0, 0), xy(w, 0), xy(w, h), xy(0, h)].map(([x, y]) => lonLat(x, y));
  return c.every(Boolean) ? (c as [number, number][]) : null;
}

export function GeorefPane() {
  const g = useStore((s) => s.georef);
  const layer = useStore((s) => (s.georef ? s.project?.layers.find((l) => l.id === s.georef!.layer) : undefined));
  const [img, setImg] = useState<string | null>(null);
  const [fit, setFit] = useState<any>(null);
  const [transform, setTransform] = useState("1st order polynomial");
  const [resampling, setResampling] = useState("bilinear");
  const [output, setOutput] = useState("");
  const [done, setDone] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const markers = useRef<maplibregl.Marker[]>([]);
  const ge = layer?.georef || {};
  const gcps: number[][] = ge.gcps || [];
  const W = ge.width || 1, H = ge.height || 1;

  useEffect(() => {
    setDone(null);
    if (!g) return;
    previewFor(g.layer).then(setImg);
    if (layer) setOutput(layer.name.replace(/\.[^.]+$/, "") + "_georef");
    if (ge.transform) setTransform(ge.transform);
  }, [g?.layer]);

  const saveGeoref = async (patch: any) => {
    if (!layer) return;
    try {
      await call("layer.update", { id: layer.id, georef: { ...layer.georef, ...patch } });
      applyState(await call("project.state"));
    } catch (e: any) { toast(e.message); }
  };

  // fit whenever points or the transformation change; move the preview to the fitted place
  useEffect(() => {
    if (!layer || gcps.length === 0) { setFit(null); return; }
    call<any>("georef.fit", { gcps, transform }).then(async (r) => {
      setFit(r);
      const aff = r.affine || (transform !== "1st order polynomial" && gcps.length >= 3 ? (await call<any>("georef.fit", { gcps, transform: "1st order polynomial" })).affine : null);
      if (aff) {
        const c = affineCorners(aff, W, H);
        if (c && JSON.stringify(c) !== JSON.stringify(ge.corners)) await saveGeoref({ corners: c, transform });
      }
    }).catch((e) => toast(e.message));
  }, [JSON.stringify(gcps), transform]);

  // map click while a scan point is waiting
  useEffect(() => {
    const h = (e: any) => {
      const st = get().georef;
      if (!st?.pending?.scan || !layer) return;
      const [sx, sy] = st.pending.scan;
      const [mx, my] = e.detail;
      set({ georef: { ...st, pending: null } });
      saveGeoref({ gcps: [...(get().project?.layers.find((l) => l.id === layer.id)?.georef?.gcps || []), [sx, sy, mx, my]] });
    };
    addEventListener("georef-map-point", h);
    return () => removeEventListener("georef-map-point", h);
  }, [layer?.id, layer?.georef]);

  // green markers on the map for the map side of each control point
  useEffect(() => {
    markers.current.forEach((m) => m.remove());
    markers.current = [];
    const map = ctl.map;
    if (!map || !g || done) return;
    gcps.forEach((p, i) => {
      const ll = lonLat(p[2], p[3]);
      if (!ll) return;
      const d = document.createElement("div");
      d.style.cssText = `width:14px;height:14px;border-radius:50%;background:#34c759;border:2px solid #fff;box-shadow:0 1px 3px rgba(0,0,0,.3);font:700 11px/1 sans-serif;position:relative${g.selected === i ? ";outline:2px solid #007aff" : ""}`;
      const lab = document.createElement("span");
      lab.textContent = String(i + 1);
      lab.style.cssText = "position:absolute;left:15px;top:-10px;color:#1d1d1f;text-shadow:0 0 3px #fff,0 0 3px #fff";
      d.appendChild(lab);
      markers.current.push(new maplibregl.Marker({ element: d }).setLngLat(ll).addTo(map));
    });
    return () => { markers.current.forEach((m) => m.remove()); markers.current = []; };
  }, [JSON.stringify(gcps), g?.selected, done, !!g]);

  if (!g || !layer) return <p className="note" style={{ padding: 8 }}>Pick a scanned image in the Catalog and choose Georeference.</p>;

  function fitToDisplay() {
    const m = ctl.map;
    if (!m) return;
    const v = currentView();
    const mpp = metersPerPixel(v.lat, v.zoom);
    const el = m.getContainer();
    const wpx = el.clientWidth * 0.45, hpx = wpx * (H / W);
    const dLng = (wpx * mpp) / (111320 * Math.cos((v.lat * Math.PI) / 180)) / 2, dLat = (hpx * mpp) / 110540 / 2;
    const c: [number, number][] = [[v.lng - dLng, v.lat + dLat], [v.lng + dLng, v.lat + dLat], [v.lng + dLng, v.lat - dLat], [v.lng - dLng, v.lat - dLat]];
    saveGeoref({ corners: c });
    bump([layer!.id]);
  }

  function onScanClick(e: React.MouseEvent<HTMLDivElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    const sx = ((e.clientX - r.left) / r.width) * W, sy = ((e.clientY - r.top) / r.height) * H;
    set({ georef: { ...g!, pending: { scan: [Math.round(sx * 10) / 10, Math.round(sy * 10) / 10] } } });
    toast("Now click the same place on the map");
  }

  async function loadPoints() {
    try {
      const pts = await call<number[][]>("georef.load_points", { id: layer!.id });
      await saveGeoref({ gcps: pts });
      toast(`Loaded ${pts.length} control points`);
    } catch (e: any) { toast(e.message); }
  }

  async function rectify() {
    setBusy(true);
    try {
      const r = await call<any>("tools.run", { name: "georeference", params: { input: layer!.id, gcps, transform, resampling, output: output || "Georeferenced" } });
      await call("layer.update", { id: layer!.id, visible: false });
      await handleResult(r);
      setDone({ ...r.data, out: r.outputs?.[0]?.name, transform, n: gcps.length });
    } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }

  const unit = crsUnit();
  const need = fit?.need ?? { "1st order polynomial": 3, "2nd order polynomial": 6, "3rd order polynomial": 10, Spline: 3 }[transform];
  if (done) return (
    <div className="card">
      <h3>{layer.name} is georeferenced</h3>
      <div className="kv">
        <span>Transformation</span><span>{done.transform}</span>
        <span>Control points</span><span>{done.n}</span>
        <span>Total RMS error</span><span>{done.rms != null ? `${fmt(done.rms, 2)} ${unit}` : "—"}</span>
        <span>Output</span><span>{done.out} (GeoTIFF in results)</span>
        <span>Coordinate system</span><span>{get().project?.crs}</span>
      </div>
      <div className="acts"><button className="btn" onClick={() => set({ georef: null, right: null })}>Close</button><button className="btn" onClick={() => setDone(null)}>Adjust and redo</button></div>
    </div>
  );
  return (
    <>
      <div className="card">
        <h3>{layer.name}</h3>
        <p className="note" style={{ margin: "0 0 8px" }}>{ge.pdf ? "A PDF page with no coordinate system." : "Scanned image with no coordinate system."} Click a spot on the {ge.pdf ? "page" : "scan"}, then the same spot on the map. Red marks the {ge.pdf ? "page" : "scan"}, green marks the map.</p>
        {ge.pdf?.pages > 1 && (
          <label className="fl" style={{ marginBottom: 8 }}>Page of {String(ge.pdf.path).split(/[\\/]/).pop()}
            <select value={ge.pdf.page} onChange={async (e) => { const { addData } = await import("../actions"); await addData(ge.pdf.path, String(e.target.value)); }}>
              {Array.from({ length: ge.pdf.pages }, (_, i) => <option key={i} value={i + 1}>Page {i + 1} of {ge.pdf.pages}{i + 1 === ge.pdf.page ? " (this one)" : ""}</option>)}
            </select>
          </label>
        )}
        <div className="acts" style={{ margin: 0 }}>
          <button className="btn" onClick={fitToDisplay}>Fit to display</button>
          <button className="btn" onClick={loadPoints}>Load points file</button>
          <button className="btn" onClick={() => saveGeoref({ gcps: [] })} disabled={!gcps.length}>Clear points</button>
        </div>
        <div className="scan" onClick={onScanClick} title="Click to place a control point on the scan">
          {img ? <img src={img} alt="Scan preview" /> : <div style={{ height: 120 }} />}
          {gcps.map((p, i) => <div key={i} className="pt" style={{ left: `${(p[0] / W) * 100}%`, top: `${(p[1] / H) * 100}%`, outline: g.selected === i ? "2px solid #007aff" : undefined }}><span>{i + 1}</span></div>)}
          {g.pending?.scan && <div className="pt new" style={{ left: `${(g.pending.scan[0] / W) * 100}%`, top: `${(g.pending.scan[1] / H) * 100}%` }}><span>{gcps.length + 1}</span></div>}
        </div>
        {g.pending?.scan && <p className="note">Point {gcps.length + 1} on the scan is set. Click the map to match it, or <button className="btn sm" onClick={() => set({ georef: { ...g, pending: null } })}>cancel</button></p>}
      </div>
      <div className="card">
        <h3>Control points</h3>
        {gcps.length ? (
          <div className="gp">
            <span className="h">#</span><span className="h">Scan X, Y</span><span className="h">Map X, Y</span><span className="h">Residual</span><span />
            {gcps.map((p, i) => [
              <span key={i + "a"} className={g.selected === i ? "on" : ""} style={{ cursor: "pointer" }} onClick={() => set({ georef: { ...g, selected: g.selected === i ? null : i } })}>{i + 1}</span>,
              <span key={i + "b"}>{fmt(p[0])}, {fmt(p[1])}</span>,
              <span key={i + "c"}>{fmt(p[2])}, {fmt(p[3])}</span>,
              <span key={i + "d"}>{fit?.residuals?.[i] != null ? `${fmt(fit.residuals[i], 1)} ${unit}` : "—"}</span>,
              <button key={i + "e"} className="more" style={{ width: 18, minHeight: 18 }} aria-label={`Delete point ${i + 1}`} onClick={() => saveGeoref({ gcps: gcps.filter((_, k) => k !== i) })}>×</button>,
            ])}
          </div>
        ) : <p className="note" style={{ margin: 0 }}>No control points yet.</p>}
        <div className="rms"><span className="note" style={{ margin: 0 }}>Total RMS error</span><b>{fit?.rms != null ? `${fmt(fit.rms, 2)} ${unit}` : "—"}</b></div>
        {gcps.length > 0 && gcps.length < need && <p className="note">{transform} needs at least {need} points.</p>}
      </div>
      <div className="card">
        <label className="fl" style={{ margin: "0 0 8px" }}>Transformation<select value={transform} onChange={(e) => setTransform(e.target.value)}>{TRANSFORMS.map((t) => <option key={t}>{t}</option>)}</select></label>
        <label className="fl" style={{ margin: "0 0 8px" }}>Resampling<select value={resampling} onChange={(e) => setResampling(e.target.value)}><option value="nearest">Nearest neighbor</option><option value="bilinear">Bilinear</option><option value="cubic">Cubic</option></select></label>
        <label className="fl" style={{ margin: 0 }}>Output name<input value={output} onChange={(e) => setOutput(e.target.value)} /></label>
        <div className="acts">
          <button className="btn pri" disabled={!fit?.ok || busy} onClick={rectify}>{busy ? "Rectifying…" : "Rectify and save"}</button>
          <button className="btn" onClick={() => set({ georef: null, right: null })}>Close</button>
        </div>
      </div>
    </>
  );
}
export { layerById };
