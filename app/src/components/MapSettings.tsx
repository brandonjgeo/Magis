// Map settings, on the globe button: the map's coordinate reference system, its datum and the datum
// transformations used for layers in other systems, and the units for measuring and the cursor position.
import { useEffect, useState } from "react";
import { call } from "../engine";
import { applyState, set, toast, useStore } from "../store";
import { setMeasureSettings, setUnits } from "../actions";
import { AREAS, UNIT_ORDER, UNITS } from "../geo";
import { pickCrs } from "./CrsPicker";
import { openToolByName } from "./ToolDialog";

const KIND: Record<string, string> = { projected: "Projected", geographic: "Geographic", compound: "Compound (horizontal + vertical)", vertical: "Vertical", other: "Other" };

/** MapLibre draws only Web Mercator and the globe: say so wherever the map's system is chosen. */
export const MAP_DRAWN = "The map is drawn in Web Mercator, or on the globe when zoomed out, whatever system you choose. The map's system is used for coordinates, measurements, tools, new layers and layout text.";

export async function changeMapCrs(current?: string) {
  const c = await pickCrs({ value: current, title: "Map coordinate reference system", note: MAP_DRAWN });
  if (!c) return;
  try {
    applyState(await call("project.set", { crs: c.code }));
    const ci = await call<any>("crs.info");
    const { applyCrsInfo } = await import("../geo");
    applyCrsInfo(ci); set({ crsInfo: ci });
  } catch (e: any) { toast(e.message); }
}

export function MapSettings() {
  const p = useStore((s) => s.project);
  const units = useStore((s) => s.units);
  const areaUnits = useStore((s) => s.areaUnits);
  const coordFmt = useStore((s) => s.coordFmt);
  const [d, setD] = useState<any>(null);
  const [wkt, setWkt] = useState(false);
  const [grids, setGrids] = useState<boolean | null>(null);
  useEffect(() => { setD(null); if (p?.crs) call<any>("crs.details", { code: p.crs }).then(setD).catch(() => setD({ name: p.crs })); }, [p?.crs]);
  useEffect(() => { call<any>("crs.lists").then((l) => setGrids(!!l.grid_download)).catch(() => setGrids(false)); }, []);
  if (!p) return null;
  // layers stored in another system are reprojected to the map's on the fly
  const others = Array.from(new Set(p.layers.map((l) => l.crs).filter((c): c is string => !!c && c !== p.crs)));
  return (
    <div className="pb mapset">
      <section className="card">
        <h3>Coordinate reference system</h3>
        <div className="crsname">
          <b>{d?.name || p.crs}</b>
          <small>{[p.crs, d?.kind ? KIND[d.kind] : ""].filter(Boolean).join(" · ")}</small>
        </div>
        {d && <dl className="crsdl">
          {d.method && <><dt>Projection</dt><dd>{d.method}</dd></>}
          {d.units?.length > 0 && <><dt>Map units</dt><dd>{d.units.join(", ")}</dd></>}
          {d.area && <><dt>Area of use</dt><dd className="one" title={d.area}>{d.area}</dd></>}
          {d.vertical && <><dt>Vertical</dt><dd>{d.vertical.name}{d.vertical.datum ? ` · ${d.vertical.datum}` : ""}</dd></>}
          {d.body && d.body !== "Earth" && <><dt>Body</dt><dd>{d.body}</dd></>}
        </dl>}
        <div className="acts" style={{ justifyContent: "space-between", marginTop: 6 }}>
          <button className="btn sm" onClick={() => setWkt(!wkt)} disabled={!d?.wkt}>{wkt ? "Hide WKT" : "Show WKT"}</button>
          <button className="btn pri sm" onClick={() => changeMapCrs(p.crs)}>Change…</button>
        </div>
        {wkt && d?.wkt && <pre className="wkt">{d.wkt}</pre>}
        <p className="note" style={{ margin: "8px 0 0" }}>{MAP_DRAWN}</p>
      </section>

      <section className="card">
        <h3>Datum</h3>
        <dl className="crsdl">
          <dt>Datum</dt><dd>{d?.datum || "—"}</dd>
          <dt>Ellipsoid</dt><dd>{d?.ellipsoid || "—"}{d?.semi_major ? <small><br />a = {d.semi_major.toLocaleString()} m{d.inverse_flattening ? `, 1/f = ${(+d.inverse_flattening).toFixed(6)}` : ""}</small> : null}</dd>
          {d?.prime_meridian && <><dt>Prime meridian</dt><dd>{d.prime_meridian}</dd></>}
        </dl>
        <div className="grp" style={{ padding: "8px 0 4px" }}>Transformations for layers in other systems</div>
        {others.length === 0
          ? <p className="note" style={{ margin: 0 }}>Every layer is in the map's coordinate reference system, so no datum transformation is needed.</p>
          : others.map((c) => <Transform key={c} source={c} target={p.crs} layers={p.layers.filter((l) => l.crs === c).map((l) => ({ id: l.id, name: l.name, kind: l.kind }))} />)}
        <label className="chk" style={{ marginTop: 8 }}>
          <input type="checkbox" checked={!!grids} disabled={grids === null} onChange={async (e) => { const on = e.target.checked; setGrids(on); try { await call("crs.grid_download", { on }); } catch (er: any) { toast(er.message); } }} />
          <span>Download datum grids when needed<small className="note" style={{ display: "block", margin: 0 }}>From cdn.proj.org, for the most accurate transformations (NADCON, NTv2, geoid models).</small></span>
        </label>
      </section>

      <section className="card">
        <h3>Units</h3>
        <div className="g2">
          <label className="fl">Distance<select value={units} onChange={(e) => setUnits(e.target.value)}>{UNIT_ORDER.map((u) => <option key={u} value={u}>{u[0].toUpperCase() + u.slice(1)} ({UNITS[u].short})</option>)}</select></label>
          <label className="fl">Area<select value={areaUnits} onChange={(e) => setMeasureSettings({ areaUnits: e.target.value })}>{Object.entries(AREAS).map(([k, a]) => <option key={k} value={k}>{k === "auto" ? `Auto (${UNITS[units]?.area})` : a.label}</option>)}</select></label>
        </div>
        <label className="fl">Cursor position
          <select value={coordFmt} onChange={(e) => setMeasureSettings({ coordFmt: e.target.value })}>
            <option value="map">Map units{d?.units?.length ? ` (${d.units[0]})` : ""}</option>
            <option value="dd">Decimal degrees (latitude, longitude)</option>
            <option value="dms">Degrees, minutes, seconds</option>
          </select>
        </label>
        <p className="note" style={{ margin: "4px 0 0" }}>Measuring, sketching and the scale bar use these. Click the scale at the bottom right to switch distance units quickly.</p>
      </section>
    </div>
  );
}

function Transform({ source, target, layers }: { source: string; target: string; layers: { id: string; name: string; kind: string }[] }) {
  const [t, setT] = useState<any>(null);
  const [pick, setPick] = useState(0);
  useEffect(() => { call<any>("crs.transformations", { source, target }).then(setT).catch(() => setT({ operations: [] })); }, [source, target]);
  const ops: any[] = t?.operations || [];
  const op = ops[pick];
  const vec = layers.filter((l) => l.kind === "vector");
  return (
    <div className="xform">
      <div><b>{t?.source || source}</b> → {t?.target || target}</div>
      <small className="note" style={{ margin: 0 }}>{layers.map((l) => l.name).join(", ")}</small>
      {!t ? <small className="note">Looking up transformations…</small> : ops.length === 0 ? <small className="note">No transformation needed between these systems.</small> : (
        <>
          <select value={pick} onChange={(e) => setPick(+e.target.value)} aria-label="Datum transformation">
            {ops.map((o, i) => <option key={i} value={i} disabled={!o.available}>{o.name}{o.accuracy != null ? ` · about ${o.accuracy} m` : ""}{o.available ? "" : " (grid not downloaded)"}</option>)}
          </select>
          <small className="note" style={{ margin: 0 }}>The map draws these layers with the most accurate available transformation. To store them in the map's system with the one you choose, reproject them.</small>
          {vec.length > 0 && <div className="acts" style={{ justifyContent: "flex-end", marginTop: 4 }}>
            <button className="btn sm" onClick={() => openToolByName("project", { input: vec[0].id, crs: target, ...(pick > 0 && op?.pipeline ? { transformation: op.pipeline, _transformation_name: op.name } : {}) })}>Reproject {vec.length > 1 ? `${vec[0].name}…` : "…"}</button>
          </div>}
        </>
      )}
    </div>
  );
}
