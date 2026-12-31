// A hosted layer: its features on a map and in a table, with its default symbology.
import { useEffect, useMemo, useRef, useState } from "react";
import type maplibregl from "maplibre-gl";
import { api, can, fileUrl, type Item } from "../api";
import { attachmentsOf } from "./FieldApp";
import { err, toast, useApp } from "../state";
import { href } from "../router";
import { I, Spinner, Empty, AccessBadge, Views } from "../ui";
import MapView, { fmtValue } from "../map/MapView";
import StyleEditor from "../map/StyleEditor";
import { boundsOf, emptyMap, type WebLayer } from "../map/style";
import { layerFromItem, captureThumb } from "./WebMapApp";
import { newMapFrom } from "../pages/ItemPage";
import { csvToGeoJSON } from "../pages/Create";

/** A field submission's photos and documents, in a table cell. */
function Files({ p }: { p: any }) {
  const a = attachmentsOf(p);
  if (!a.length) return <>—</>;
  return <span className="tfiles">{a.slice(0, 4).map((x) => <a key={x.url} href={fileUrl(x.url)} target="_blank" rel="noopener noreferrer" title={x.name} onClick={(e) => e.stopPropagation()}>{/^image\//.test(x.type) ? <img src={fileUrl(x.url)} alt="" loading="lazy" /> : <I n="file" size={15} />}</a>)}{a.length > 4 && <small>+{a.length - 4}</small>}</span>;
}

export default function LayerApp({ id }: { id: string }) {
  const user = useApp((s) => s.user);
  const [it, setIt] = useState<Item | null>(null);
  const [l, setL] = useState<WebLayer | null>(null);
  const [fc, setFc] = useState<any>(null);
  const [q, setQ] = useState("");
  const [hl, setHl] = useState<number | string | null>(null);
  const [styling, setStyling] = useState(false);
  const [missing, setMissing] = useState("");
  const mapRef = useRef<maplibregl.Map | null>(null);
  const fitted = useRef(false);
  const pendingFit = useRef<number[] | null>(null);
  useEffect(() => {
    api.item(id, true).then((x) => { setIt(x); setL(layerFromItem(x)); }).catch((e) => setMissing(e.message));
  }, [id]);
  const rows = useMemo(() => {
    const fs = fc?.features || [];
    if (!q) return fs;
    const k = q.toLowerCase();
    return fs.filter((f: any) => Object.values(f.properties || {}).some((v) => String(v).toLowerCase().includes(k)));
  }, [fc, q]);
  if (missing) return <main className="page narrow"><Empty icon="lock" title="This layer isn't available">{missing}</Empty></main>;
  if (!it || !l) return <main className="page"><Spinner /></main>;
  const wm = { ...emptyMap(), layers: [l] };
  const cols = (it.data?.fields || []).map((f: any) => f.name).slice(0, 30);
  return (
    <main className="layerapp">
      <div className="lahead">
        <div><a className="crumb" href={href(`/item/${it.id}`)}><I n="left" size={14} />Details</a><h1>{it.title}</h1>
          <p className="mute">{it.data?.kind === "image" ? "Image layer" : `${(it.data?.count ?? 0).toLocaleString()} ${it.data?.geometry || ""} features`} · {it.owner_name} <AccessBadge a={it.access} /> <Views n={it.views} /></p></div>
        <div className="row gap">
          {can.create(user) && <button className="btn" onClick={() => newMapFrom(it)}><I n="map" size={16} />Make a web map</button>}
          {it.can_edit && l.kind === "vector" && <button className="btn" onClick={() => setStyling(!styling)}><I n="palette" size={16} />Default style</button>}
          {it.can_edit && l.kind === "vector" && <label className="btn"><I n="upload" size={16} />Replace data<input type="file" hidden accept=".geojson,.json,.csv" onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            try {
              const t = await f.text();
              const data = /\.csv$/i.test(f.name) ? csvToGeoJSON(t) : JSON.parse(t);
              const r = await api.putLayerData(it.id, data);
              toast(`Replaced with ${r.layer?.count ?? data.features.length} features`);
              location.reload();
            } catch (x) { err(x); }
          }} /></label>}
        </div>
      </div>
      <div className="lacols">
        <div className="lamap">
          <MapView map={wm} keepBuffer highlight={hl != null ? { [l.id]: [hl] } : undefined} onReady={(m) => {
              mapRef.current = m;
              const pending = pendingFit.current;
              if (pending) { pendingFit.current = null; m.fitBounds(pending as any, { padding: 40, duration: 0, maxZoom: 16 }); }
              const c = it.data?.coordinates;
              if (l.kind === "image" && c) m.fitBounds([Math.min(...c.map((p: number[]) => p[0])), Math.min(...c.map((p: number[]) => p[1])), Math.max(...c.map((p: number[]) => p[0])), Math.max(...c.map((p: number[]) => p[1]))], { padding: 40, duration: 0 });
            }}
            onData={(d) => {
              const x = d.get(it.id);
              if (!x) return;
              setFc(x);
              const b = boundsOf(x);
              if (b && !fitted.current) {
                fitted.current = true;
                if (mapRef.current) mapRef.current.fitBounds(b as any, { padding: 40, duration: 0, maxZoom: 16 });
                else pendingFit.current = b;
              }
            }}
            onPick={(_, f) => setHl(f.properties.__hid)} />
        </div>
        {styling && it.can_edit ? (
          <aside className="card pad lastyle">
            <h3>Default style</h3>
            <p className="mute small">Used when someone adds this layer to a new web map.</p>
            <StyleEditor l={l} fc={fc} onChange={setL} />
            <button className="btn pri" onClick={async () => {
              try { await api.updateItem(it.id, { data: { ...it.data, style: l.style, popup: l.popup }, thumbnail: captureThumb(mapRef.current) || it.thumbnail }); toast("Default style saved"); setStyling(false); } catch (e) { err(e); }
            }}>Save default style</button>
          </aside>
        ) : l.kind === "vector" && (
          <section className="card latable">
            <div className="row gap pad8"><label className="search grow"><I n="search" size={16} /><input placeholder="Filter rows" value={q} onChange={(e) => setQ(e.target.value)} /></label><span className="mute small">{rows.length.toLocaleString()} of {(fc?.features?.length ?? 0).toLocaleString()}</span></div>
            {!fc ? <Spinner /> : (
              <div className="tscroll">
                <table className="list compact data">
                  <thead><tr>{cols.map((c: string) => <th key={c}>{c}</th>)}</tr></thead>
                  <tbody>{rows.slice(0, 2000).map((f: any) => (
                    <tr key={f.properties.__hid} className={hl === f.properties.__hid ? "on" : ""} onClick={() => {
                      setHl(f.properties.__hid);
                      const b = boundsOf({ features: [f] });
                      if (b) mapRef.current?.fitBounds(b as any, { padding: 80, maxZoom: 17 });
                    }}>{cols.map((c: string) => <td key={c} className={typeof f.properties[c] === "number" ? "n" : ""}>{c === "_attachments" ? <Files p={f.properties} /> : fmtValue(f.properties[c])}</td>)}</tr>
                  ))}</tbody>
                </table>
                {rows.length > 2000 && <p className="mute small pad8">Showing the first 2,000 rows. Filter to narrow them down.</p>}
              </div>
            )}
          </section>
        )}
      </div>
    </main>
  );
}
