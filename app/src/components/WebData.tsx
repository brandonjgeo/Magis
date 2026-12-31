import { useEffect, useState } from "react";
import { I } from "../icons";
import { call } from "../engine";
import { ctl, fitBounds, mapBounds, zoomToLayer } from "../mapctl";
import { applyState, bump, set, toast, useStore } from "../store";

// Web data: open catalogs and services you can search from the map, no sign-in needed.

type Tab = "imagery" | "features" | "elevation" | "url";
const TABS: [Tab, string][] = [["imagery", "Imagery"], ["features", "Features"], ["elevation", "Elevation"], ["url", "Any URL"]];

async function added(r: any, zoom = true) {
  applyState(r.state);
  bump(r.added.map((l: any) => l.id));
  const l = r.added[0];
  if (l) {
    set({ current: l.id });
    toast(r.summary || `Added ${r.added.map((x: any) => x.name).join(", ")}`);
    if (zoom && l.kind !== "tiles") zoomToLayer(l.id);
  }
}

function viewBox(): number[] | null {
  const b = mapBounds();
  if (!b) { toast("The map isn't ready yet"); return null; }
  return b;
}

// footprints of search results, drawn on the map while the pane is open
const FP = "webdata-footprints";
function drawFootprints(items: any[], hover: string | null) {
  const m = ctl.map;
  if (!m || !m.isStyleLoaded()) return;
  const fc: any = { type: "FeatureCollection", features: items.filter((i) => i.geometry).map((i) => ({ type: "Feature", geometry: i.geometry, properties: { id: i.id, on: i.id === hover ? 1 : 0 } })) };
  const src = m.getSource(FP) as any;
  if (src) src.setData(fc);
  else {
    m.addSource(FP, { type: "geojson", data: fc });
    m.addLayer({ id: FP + "-fill", type: "fill", source: FP, paint: { "fill-color": "#0a84ff", "fill-opacity": ["case", ["==", ["get", "on"], 1], 0.18, 0.03] } });
    m.addLayer({ id: FP + "-line", type: "line", source: FP, paint: { "line-color": "#0a84ff", "line-width": ["case", ["==", ["get", "on"], 1], 2.5, 1], "line-opacity": 0.85 } });
  }
}
function clearFootprints() {
  const m = ctl.map;
  if (!m) return;
  for (const id of [FP + "-fill", FP + "-line"]) if (m.getLayer(id)) m.removeLayer(id);
  if (m.getSource(FP)) m.removeSource(FP);
}

/** The web catalogs (STAC, OpenStreetMap presets, Overture themes), and footprints cleared on leaving. */
export function useWebCats() {
  const [cats, setCats] = useState<any>(null);
  useEffect(() => { call("web.catalogs").then(setCats).catch((e) => toast(e.message)); return clearFootprints; }, []);
  return cats;
}

export function WebData() {
  const world = useStore((s) => (s.project as any)?.world || "Earth");
  const [tab, setTab] = useState<Tab>("imagery");
  const [cats, setCats] = useState<any>(null);
  useEffect(() => { call("web.catalogs").then(setCats).catch((e) => toast(e.message)); return clearFootprints; }, []);
  return (
    <div className="pb webdata">
      {world !== "Earth" && <p className="warn" style={{ marginTop: 0 }}>These sources cover Earth. Switch the world back to Earth in the basemap menu to use them; Any URL works everywhere.</p>}
      <div className="seg full" role="tablist">{TABS.map(([k, t]) => <button key={k} role="tab" aria-pressed={tab === k} onClick={() => setTab(k)}>{t}</button>)}</div>
      {tab === "imagery" && <Imagery cats={cats} />}
      {tab === "features" && <Features cats={cats} />}
      {tab === "elevation" && <Elevation />}
      {tab === "url" && <AnyUrl />}
    </div>
  );
}

export function Imagery({ cats }: { cats: any }) {
  const [catalog, setCatalog] = useState("earth-search");
  const [cols, setCols] = useState<any[] | null>(null);
  const [col, setCol] = useState("sentinel-2-l2a");
  const [start, setStart] = useState(() => new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10));
  const [end, setEnd] = useState("");
  const [cloud, setCloud] = useState(20);
  const [res, setRes] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [hover, setHover] = useState<string | null>(null);
  const [adding, setAdding] = useState("");
  const [showAll, setShowAll] = useState(false);
  useEffect(() => {
    setCols(null);
    call<any[]>("web.stac_collections", { catalog }).then((c) => { setCols(c); if (!c.some((x) => x.id === col)) setCol(c[0]?.id || ""); }).catch((e) => { setCols([]); toast(e.message); });
  }, [catalog]);
  useEffect(() => { drawFootprints(res?.items || [], hover); }, [res, hover]);
  const cur = cols?.find((c) => c.id === col);
  async function search() {
    const bbox = viewBox();
    if (!bbox) return;
    setBusy(true); setRes(null);
    try { setRes(await call("web.stac_search", { catalog, collection: col, bbox, start, end, cloud: cur?.cloud ? cloud : null, limit: 30 })); }
    catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  async function add(it: any, asset: string) {
    setAdding(it.id);
    try { await added(await call("web.stac_add", { catalog, collection: it.collection, item: it.id, asset }), false); if (it.bbox) fitBounds(it.bbox, { padding: 30 }); }
    catch (e: any) { toast(e.message); } finally { setAdding(""); }
  }
  const list = (cols || []).filter((c) => showAll || c.featured);
  return (
    <>
      <div className="card">
        <div className="seg full" style={{ marginBottom: 8 }}>{(cats?.stac || [{ id: "earth-search", name: "Earth Search" }, { id: "planetary-computer", name: "Planetary Computer" }]).map((c: any) => <button key={c.id} aria-pressed={catalog === c.id} onClick={() => setCatalog(c.id)} title={c.by}>{c.name}</button>)}</div>
        <label className="fl">Collection
          <select value={col} onChange={(e) => setCol(e.target.value)} disabled={!cols}>
            {!cols && <option>Loading…</option>}
            {list.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
          </select>
        </label>
        <label className="chk" style={{ marginTop: -2 }}><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />Show all {cols?.length || ""} collections</label>
        {cur?.description && <p className="note" style={{ marginTop: 2 }}>{cur.description.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").slice(0, 180)}{cur.description.length > 180 ? "…" : ""}</p>}
        <div className="g2">
          <label className="fl">From<input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></label>
          <label className="fl">To<input type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></label>
        </div>
        {cur?.cloud && <label className="fl">Cloud cover up to {cloud}%<input type="range" min={0} max={100} step={5} value={cloud} onChange={(e) => setCloud(+e.target.value)} /></label>}
        <div className="acts" style={{ justifyContent: "flex-end" }}><button className="btn pri" disabled={busy || !col} onClick={search}>{busy ? "Searching…" : "Search the map view"}</button></div>
      </div>
      {res && (
        <>
          <div className="grp" style={{ padding: "2px 2px 6px" }}>{res.items.length ? `${res.matched ? res.matched.toLocaleString() + " scenes · newest " + res.items.length : res.items.length + " scenes"}` : "No scenes in the map view. Try other dates or more cloud cover."}</div>
          <div className="scenes">
            {res.items.map((it: any) => (
              <div key={it.id} className="scene" onMouseEnter={() => setHover(it.id)} onMouseLeave={() => setHover(null)}>
                <div className="thumb">{it.thumbnail ? <img src={it.thumbnail} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <I n="image" />}</div>
                <div className="sm">
                  <b>{it.datetime ? new Date(it.datetime).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : it.id}</b>
                  <small>{[it.platform, it.cloud != null ? `${Math.round(it.cloud)}% cloud` : ""].filter(Boolean).join(" · ")}</small>
                  <div className="inrow" style={{ marginTop: 4 }}>
                    {it.assets.length > 1 ? (
                      <select className="sm" defaultValue={it.assets[0].key} id={`as-${it.id}`} aria-label="Image to add">{it.assets.map((a: any) => <option key={a.key} value={a.key}>{a.title}</option>)}</select>
                    ) : null}
                    <button className="btn sm" disabled={adding === it.id || !it.assets.length} onClick={() => add(it, (document.getElementById(`as-${it.id}`) as HTMLSelectElement | null)?.value || it.assets[0]?.key)}>{adding === it.id ? "Adding…" : "Add"}</button>
                  </div>
                </div>
              </div>
            ))}
          </div>
          <p className="note">Images stream from the cloud as Cloud Optimized GeoTIFFs, so only the part you look at is read.{catalog === "planetary-computer" ? " Planetary Computer links are signed for an hour." : ""}</p>
        </>
      )}
    </>
  );
}

export function Features({ cats }: { cats: any }) {
  const [preset, setPreset] = useState("buildings");
  const [tag, setTag] = useState("");
  const [theme, setTheme] = useState("buildings");
  const [iso, setIso] = useState("USA");
  const [lvl, setLvl] = useState("1");
  const [busy, setBusy] = useState("");
  async function run(key: string, method: string, params: any) {
    setBusy(key);
    try { await added(await call(method, params)); } catch (e: any) { toast(e.message); } finally { setBusy(""); }
  }
  return (
    <>
      <div className="card">
        <h3>OpenStreetMap</h3>
        <div className="chips" style={{ padding: 0 }}>{(cats?.osm || []).map((o: any) => <button key={o.id} className="chip" aria-pressed={!tag && preset === o.id} onClick={() => { setPreset(o.id); setTag(""); }}>{o.label}</button>)}</div>
        <label className="fl">Or any tag<input value={tag} onChange={(e) => setTag(e.target.value)} placeholder="amenity=school, shop, natural=tree" /></label>
        <div className="acts" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <span className="note" style={{ margin: 0 }}>Up to 400 km² · © OpenStreetMap contributors (ODbL)</span>
          <button className="btn pri sm" disabled={!!busy} onClick={() => { const b = viewBox(); if (b) run("osm", "web.osm", { bbox: b, preset, tag: tag.trim() }); }}>{busy === "osm" ? "Getting…" : "Get for the map view"}</button>
        </div>
      </div>
      <div className="card">
        <h3>Overture Maps</h3>
        <div className="chips" style={{ padding: 0 }}>{(cats?.overture || ["buildings", "places", "roads", "addresses"]).map((t: string) => <button key={t} className="chip" aria-pressed={theme === t} onClick={() => setTheme(t)}>{t[0].toUpperCase() + t.slice(1)}</button>)}</div>
        <div className="acts" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <span className="note" style={{ margin: 0 }}>Latest release, read from GeoParquet in the cloud · up to 100 km²</span>
          <button className="btn pri sm" disabled={!!busy} onClick={() => { const b = viewBox(); if (b) run("ov", "web.overture", { bbox: b, theme }); }}>{busy === "ov" ? "Getting…" : "Get for the map view"}</button>
        </div>
      </div>
      <div className="card">
        <h3>Boundaries</h3>
        <div className="g2">
          <label className="fl">Country code<input value={iso} maxLength={3} onChange={(e) => setIso(e.target.value.toUpperCase())} placeholder="USA" /></label>
          <label className="fl">Level<select value={lvl} onChange={(e) => setLvl(e.target.value)}><option value="0">Country</option><option value="1">States or provinces</option><option value="2">Counties or districts</option><option value="3">Level 3</option></select></label>
        </div>
        <div className="acts" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <span className="note" style={{ margin: 0 }}>geoBoundaries (open license)</span>
          <button className="btn pri sm" disabled={!!busy || iso.length !== 3} onClick={() => run("gb", "web.boundaries", { iso3: iso, level: +lvl })}>{busy === "gb" ? "Getting…" : "Add boundaries"}</button>
        </div>
      </div>
    </>
  );
}

export function Elevation() {
  const [busy, setBusy] = useState(false);
  return (
    <div className="card">
      <h3>Copernicus DEM, 30 m</h3>
      <p className="note" style={{ marginTop: 0 }}>Worldwide elevation from ESA's Copernicus GLO-30, cropped to the map view and saved in the project's results so it works offline. Use it with Hillshade, Slope, Contour and Viewshed, or for 3D terrain.</p>
      <div className="acts" style={{ justifyContent: "flex-end" }}>
        <button className="btn pri" disabled={busy} onClick={async () => {
          const b = viewBox(); if (!b) return;
          setBusy(true);
          try { await added(await call("web.elevation", { bbox: b })); } catch (e: any) { toast(e.message); } finally { setBusy(false); }
        }}>{busy ? "Downloading…" : "Get elevation for the map view"}</button>
      </div>
      <p className="note">© DLR e.V. 2010–2014 and © Airbus Defence and Space GmbH 2014–2018, provided under COPERNICUS by the European Union and ESA.</p>
    </div>
  );
}

function AnyUrl() {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  async function go() {
    if (!url.trim()) return;
    setBusy(true);
    try { await added(await call("web.add_url", { url: url.trim() })); setUrl(""); } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  return (
    <div className="card">
      <h3>Add from a URL</h3>
      <label className="fl">URL<input value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") go(); }} placeholder="https://…/data.parquet, s3://bucket/image.tif, …/{z}/{x}/{y}.png" /></label>
      <div className="acts" style={{ justifyContent: "flex-end" }}><button className="btn pri" disabled={busy || !url.trim()} onClick={go}>{busy ? "Opening…" : "Add to map"}</button></div>
      <p className="note">Streams Cloud Optimized GeoTIFF, GeoParquet, FlatGeobuf, GeoJSON, PMTiles, Zarr, KML, CSV, zipped shapefiles and STAC items without downloading the whole file. Tile templates with {"{z}/{x}/{y}"} become tile layers. Public cloud buckets (s3://, gs://) work too.</p>
    </div>
  );
}
