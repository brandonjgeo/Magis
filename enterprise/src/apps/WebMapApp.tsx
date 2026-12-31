// Web map viewer and designer: layers, legend, bookmarks, basemaps, search, symbology and pop-ups.
import { useEffect, useRef, useState } from "react";
import { AskAI, useAI } from "../ai";
import type maplibregl from "maplibre-gl";
import { api, can, type Item } from "../api";
import { err, toast, useApp } from "../state";
import { go, href, openPath } from "../router";
import { I, ItemPicker, Modal, Spinner, Empty, Segmented, AccessBadge, Views } from "../ui";
import MapView from "../map/MapView";
import { MapWidgets, WidgetPanel, widgetFilters, type WFilter } from "../map/MapWidgets";
import Legend, { Patch } from "../map/Legend";
import StyleEditor from "../map/StyleEditor";
import { BASEMAPS, basemapKey, boundsOf, defaultStyle, emptyMap, tidyGroups, type View, type WebGroup, type WebLayer, type WebMap } from "../map/style";

/** The list as people see it: ungrouped layers, and groups with their layers. */
function units(wm: WebMap): { g?: WebGroup; layers: WebLayer[] }[] {
  const gs = new Map((wm.groups || []).map((g) => [g.id, g]));
  const out: { g?: WebGroup; layers: WebLayer[] }[] = [];
  const seen = new Set<string>();
  for (const l of wm.layers) {
    const g = l.group ? gs.get(l.group) : undefined;
    if (!g) out.push({ layers: [l] });
    else if (!seen.has(g.id)) { seen.add(g.id); out.push({ g, layers: wm.layers.filter((x) => x.group === g.id) }); }
  }
  return out;
}
import { bid } from "../pages/Create";
import { ShareDialog } from "../pages/ItemPage";
import { Brand } from "../App";

export function layerFromItem(it: Item, i = 0): WebLayer {
  const d = it.data || {};
  if (d.kind === "image") return { id: bid(), title: it.title, kind: "image", item: it.id, url: d.url, coordinates: d.coordinates, elevation: d.elevation, visible: true, opacity: d.opacity ?? 1,
    style: d.surface?.on && d.elevation ? { surface: true, surface_exag: d.surface.exaggeration ?? 1 } : {} };
  return { id: bid(), title: it.title, kind: "vector", item: it.id, geometry: d.geometry, fields: d.fields, visible: true, opacity: 1, style: d.style || defaultStyle(d.geometry, i), popup: { enabled: true, ...(d.popup || {}) } };
}

/** Small JPEG of the map for the item's card. */
export function captureThumb(m: maplibregl.Map | null): string {
  if (!m) return "";
  try {
    const src = m.getCanvas();
    const c = document.createElement("canvas");
    c.width = 480; c.height = 300;
    const g = c.getContext("2d")!;
    const s = Math.max(c.width / src.width, c.height / src.height);
    g.drawImage(src, (c.width - src.width * s) / 2, (c.height - src.height * s) / 2, src.width * s, src.height * s);
    return c.toDataURL("image/jpeg", 0.72);
  } catch { return ""; }
}

export default function WebMapApp({ id, edit }: { id: string; edit: boolean }) {
  const user = useApp((s) => s.user);
  const [item, setItem] = useState<Item | null>(null);
  const [wm, setWm] = useState<WebMap | null>(null);
  const [missing, setMissing] = useState("");
  const [dirty, setDirty] = useState(false);
  const [tab, setTab] = useState<"layers" | "legend" | "bookmarks" | "widgets">("layers");
  const [chosen, setChosen] = useState<Record<string, WFilter | undefined>>({});
  const [extent, setExtent] = useState<number[] | null>(null);
  const [exOpen, setExOpen] = useState(false);
  const [panel, setPanel] = useState(() => window.innerWidth > 760);
  const [sel, setSel] = useState<string | null>(null);
  const [selG, setSelG] = useState<string | null>(null);
  const [fly, setFly] = useState<View | null>(null);
  const [pick, setPick] = useState(false);
  const [addUrl, setAddUrl] = useState(false);
  const [bmOpen, setBmOpen] = useState(false);
  const [share, setShare] = useState(false);
  const [data, setData] = useState<Map<string, any>>(new Map());
  const askOn = useAI("ask");
  const [ask, setAsk] = useState(false);
  const view = useRef<View | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);

  useEffect(() => {
    setMissing(""); setDirty(false); setSel(null);
    if (!id) {
      const it = { id: "", type: "webmap", title: "Untitled map", summary: "", description: "", tags: [], thumbnail: "", access: "private", owner: user?.id || "", owner_name: user?.name || "", created: "", modified: "", views: 0, can_edit: true } as Item;
      setItem(it);
      const m = emptyMap();
      const first = sessionStorage.getItem("gispro.newmap.layer");
      sessionStorage.removeItem("gispro.newmap.layer");
      setWm(m);
      if (first) api.item(first).then((li) => {
        const l = layerFromItem(li);
        setWm({ ...m, layers: [l] });
        setItem({ ...it, title: li.title });
        const b = li.layer?.bounds || li.data?.bounds;
        if (b) setTimeout(() => mapRef.current?.fitBounds(b as any, { padding: 50, duration: 0 }), 300);
      }).catch(err);
      return;
    }
    api.item(id, !edit).then((it) => { setItem(it); setWm(tidyGroups({ ...emptyMap(), ...it.data, basemap: basemapKey(it.data?.basemap) })); }).catch((e) => setMissing(e.message));
  }, [id, user?.id]);

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  if (missing) return <main className="page narrow"><Empty icon="lock" title="This map isn't available">{missing}</Empty></main>;
  if (!item || !wm) return <div className="boot"><Spinner /></div>;
  const editing = edit && !!item.can_edit;
  const change = (p: Partial<WebMap>) => { setWm({ ...wm, ...p }); setDirty(true); };
  const setLayer = (l: WebLayer) => change({ layers: wm.layers.map((x) => (x.id === l.id ? l : x)) });
  const selected = wm.layers.find((l) => l.id === sel) || null;

  async function save(asCopy = false) {
    const thumb = captureThumb(mapRef.current);
    const body: any = { type: "webmap", title: item!.title, data: { ...wm, view: view.current || wm!.view }, ...(thumb ? { thumbnail: thumb } : {}) };
    try {
      if (!item!.id || asCopy) {
        const it = await api.createItem({ ...body, title: asCopy ? `${item!.title} (copy)` : item!.title });
        setDirty(false);
        toast("Map saved");
        go(openPath("webmap", it.id, true));
      } else {
        const it = await api.updateItem(item!.id, body);
        setItem(it); setWm({ ...emptyMap(), ...it.data }); setDirty(false);
        toast("Map saved");
      }
    } catch (e) { err(e); }
  }
  function zoomTo(l: WebLayer) {
    const fc = data.get(l.item || l.url || "");
    const b = l.kind === "image" && l.coordinates ? [Math.min(...l.coordinates.map((c) => c[0])), Math.min(...l.coordinates.map((c) => c[1])), Math.max(...l.coordinates.map((c) => c[0])), Math.max(...l.coordinates.map((c) => c[1]))] : boundsOf(fc);
    if (b) mapRef.current?.fitBounds(b as any, { padding: 60, maxZoom: 17 });
  }
  // viewers can turn layers and groups on and off for themselves; only editors save it
  const mapEdit = (p: Partial<WebMap>) => (editing ? change(p) : setWm({ ...wm!, ...p }));
  const setGroup = (gid: string, patch: Partial<WebGroup>) => mapEdit({ groups: (wm!.groups || []).map((g) => (g.id === gid ? { ...g, ...patch } : g)) });
  function zoomToMany(ls: WebLayer[]) {
    const bs = ls.map((l) => (l.kind === "image" && l.coordinates ? [Math.min(...l.coordinates.map((c) => c[0])), Math.min(...l.coordinates.map((c) => c[1])), Math.max(...l.coordinates.map((c) => c[0])), Math.max(...l.coordinates.map((c) => c[1]))] : boundsOf(data.get(l.item || l.url || "")))).filter(Boolean) as number[][];
    if (bs.length) mapRef.current?.fitBounds([Math.min(...bs.map((b) => b[0])), Math.min(...bs.map((b) => b[1])), Math.max(...bs.map((b) => b[2])), Math.max(...bs.map((b) => b[3]))] as any, { padding: 60, maxZoom: 17 });
  }
  function setLayerGroup(l: WebLayer, v: string) {
    let groups = wm!.groups || [];
    let gid: string | undefined = v || undefined;
    if (v === "__new") {
      let n = groups.length + 1;
      while (groups.some((g) => g.title === `Group ${n}`)) n++;
      gid = "g" + Math.random().toString(36).slice(2, 9);
      groups = [...groups, { id: gid, title: `Group ${n}`, visible: true, open: true }];
      setSelG(null);
    }
    change(tidyGroups({ ...wm!, groups, layers: wm!.layers.map((x) => (x.id === l.id ? { ...x, group: gid } : x)) }));
  }
  // up and down: a grouped layer moves among its group; other layers and groups move past each other
  function moveLayer(l: WebLayer, d: number) {
    if (!l.group) { const us = units(wm!); moveUnit(us.findIndex((u) => !u.g && u.layers[0].id === l.id), d); return; }
    const ls = [...wm!.layers];
    const mem = ls.map((x, i) => (x.group === l.group ? i : -1)).filter((i) => i >= 0);
    const k = mem.indexOf(ls.indexOf(l)), j = k + d;
    if (j < 0 || j >= mem.length) return;
    [ls[mem[k]], ls[mem[j]]] = [ls[mem[j]], ls[mem[k]]];
    change({ layers: ls });
  }
  function moveUnit(i: number, d: number) {
    const us = units(wm!), j = i + d;
    if (i < 0 || j < 0 || j >= us.length) return;
    [us[i], us[j]] = [us[j], us[i]];
    change({ layers: us.flatMap((u) => u.layers) });
  }

  return (
    <div className="app mapapp">
      <header className="apphead">
        <a className="sback" href={href(!item.id ? "/content" : editing ? `/item/${item.id}` : "/gallery")} aria-label="Back" title="Back"><I n="left" /></a>
        <Brand />
        <span className="sep" />
        {editing ? <input className="titlein" value={item.title} onChange={(e) => { setItem({ ...item, title: e.target.value }); setDirty(true); }} aria-label="Map title" />
          : <div className="apptitle"><b>{item.title}</b><small>{item.owner_name} <Views n={item.views} /></small></div>}
        {item.id && <AccessBadge a={item.access} />}
        <div className="grow" />
        {askOn && wm && <button className="aibtn" onClick={() => setAsk(!ask)} aria-pressed={ask} title="Ask AI about this map's layers and data"><I n="sparkle" size={14} />Ask</button>}
        {editing ? <>
          {dirty && <span className="mute small">Unsaved changes</span>}
          {item.id && <button className="btn sm ghost" onClick={() => setShare(true)}><I n="globe" size={15} />Share</button>}
          {item.id && <a className="btn sm ghost" href={href(openPath("webmap", item.id))}>View</a>}
          <button className="btn sm pri" onClick={() => save()}><I n="check" size={15} />Save</button>
        </> : <>
          {item.can_edit && <a className="btn sm" href={href(openPath("webmap", item.id, true))}><I n="edit" size={15} />Edit map</a>}
          {can.create(user) && !item.can_edit && <button className="btn sm ghost" onClick={() => save(true)}><I n="copy" size={15} />Save a copy</button>}
          <a className="btn sm ghost" href={href(`/item/${item.id}`)}><I n="info" size={15} />Details</a>
        </>}
      </header>
      <div className="appbody">
        {panel && (
          <aside className="panel">
            <div className="ptabs">
              <Segmented value={tab} onChange={setTab} options={editing ? [["layers", "Layers"], ["widgets", "Widgets"], ["legend", "Legend"], ["bookmarks", "Marks"]] : [["layers", "Layers"], ["legend", "Legend"], ["bookmarks", "Bookmarks"]]} />
              <button className="icon" aria-label="Hide panel" onClick={() => setPanel(false)}><I n="left" /></button>
            </div>
            {tab === "layers" && (
              <div className="pscroll">
                {editing && <div className="row gap"><button className="btn sm pri" onClick={() => setPick(true)}><I n="plus" size={15} />Add layer</button><button className="btn sm" onClick={() => setAddUrl(true)}><I n="link" size={15} />From URL</button></div>}
                {!wm.layers.length && <Empty icon="layer" title="No layers yet">{editing ? "Add hosted layers from the portal, or publish them from GIS Pro desktop." : ""}</Empty>}
                <ul className="layers">
                  {units(wm).map((u, ui) => {
                    const row = (l: WebLayer, inG?: WebGroup) => (
                      <li key={l.id} className={(sel === l.id ? "on" : "") + (inG ? " ing" : "")}>
                        <div className={"lrow" + (inG && !inG.visible ? " goff" : "")}>
                          <button className="icon sm" aria-label={l.visible ? "Hide layer" : "Show layer"} title={inG && !inG.visible ? "Its group is off" : undefined} onClick={() => mapEdit({ layers: wm.layers.map((x) => (x.id === l.id ? { ...x, visible: !x.visible } : x)) })}><I n={l.visible ? "eye" : "eyeoff"} size={16} /></button>
                          <Patch l={l} />
                          <button className="lname" onClick={() => { setSel(sel === l.id ? null : l.id); setSelG(null); }}>{l.title}</button>
                          <button className="icon sm" title="Zoom to layer" aria-label="Zoom to layer" onClick={() => zoomTo(l)}><I n="search" size={15} /></button>
                        </div>
                        {sel === l.id && (
                          <div className="lprops">
                            <label className="f">Transparency {Math.round((1 - (l.opacity ?? 1)) * 100)}%<input type="range" min={0} max={1} step={0.05} value={1 - (l.opacity ?? 1)} onChange={(e) => { const nl = { ...l, opacity: +(1 - +e.target.value).toFixed(2) }; editing ? setLayer(nl) : setWm({ ...wm, layers: wm.layers.map((x) => (x.id === l.id ? nl : x)) }); }} /></label>
                            {editing && <>
                              <label className="f">Name<input value={l.title} onChange={(e) => setLayer({ ...l, title: e.target.value })} /></label>
                              <label className="f">Group
                                <select value={l.group || ""} onChange={(e) => setLayerGroup(l, e.target.value)}>
                                  <option value="">Not in a group</option>
                                  {(wm.groups || []).map((g) => <option key={g.id} value={g.id}>{g.title}</option>)}
                                  <option value="__new">New group…</option>
                                </select>
                              </label>
                              <div className="row gap">
                                <button className="btn sm ghost" onClick={() => moveLayer(l, -1)}><I n="up" size={14} />Up</button>
                                <button className="btn sm ghost" onClick={() => moveLayer(l, 1)}><I n="down" size={14} />Down</button>
                                <button className="btn sm ghost danger" onClick={() => { change(tidyGroups({ ...wm, layers: wm.layers.filter((x) => x.id !== l.id) })); setSel(null); }}><I n="trash" size={14} />Remove</button>
                              </div>
                              {l.kind === "image" && l.elevation && <SurfaceProps l={l} onChange={(nl) => { setLayer(nl); if (nl.style?.surface && (wm.scene?.mode || "2d") === "2d") { change({ layers: wm.layers.map((x) => (x.id === nl.id ? nl : x)), scene: { ...(wm.scene || {}), mode: "3d" } }); mapRef.current?.easeTo({ pitch: 55, duration: 800 }); } }} />}
                              {l.kind === "vector" && <StyleEditor l={l} fc={data.get(l.item || l.url || "")} onChange={setLayer} />}
                            </>}
                            {l.item && <a className="small" href={href(`/item/${l.item}`)}>Layer details</a>}
                          </div>
                        )}
                      </li>
                    );
                    if (!u.g) return row(u.layers[0]);
                    const g = u.g, open = g.open !== false;
                    return (
                      <li key={"g" + g.id} className={"group" + (selG === g.id ? " on" : "")}>
                        <div className={"lrow ghead" + (g.visible ? "" : " goff")}>
                          <button className="icon sm caret" aria-expanded={open} aria-label={open ? `Collapse ${g.title}` : `Expand ${g.title}`} onClick={() => setGroup(g.id, { open: !open })}><I n="right" size={14} /></button>
                          <button className="icon sm" aria-label={g.visible ? `Hide ${g.title}` : `Show ${g.title}`} title={g.visible ? "Turn the group off" : "Turn the group on"} onClick={() => setGroup(g.id, { visible: !g.visible })}><I n={g.visible ? "eye" : "eyeoff"} size={16} /></button>
                          <span className="gico" aria-hidden><I n="folder" size={16} /></span>
                          <button className="lname" onClick={() => { setSelG(selG === g.id ? null : g.id); setSel(null); }}>{g.title}<small> · {u.layers.length}</small></button>
                          <button className="icon sm" title="Zoom to group" aria-label={`Zoom to ${g.title}`} onClick={() => zoomToMany(u.layers)}><I n="search" size={15} /></button>
                        </div>
                        {selG === g.id && editing && (
                          <div className="lprops">
                            <label className="f">Group name<input value={g.title} onChange={(e) => setGroup(g.id, { title: e.target.value })} /></label>
                            <div className="row gap">
                              <button className="btn sm ghost" disabled={ui === 0} onClick={() => moveUnit(ui, -1)}><I n="up" size={14} />Up</button>
                              <button className="btn sm ghost" disabled={ui === units(wm).length - 1} onClick={() => moveUnit(ui, 1)}><I n="down" size={14} />Down</button>
                              <button className="btn sm ghost" onClick={() => { change(tidyGroups({ ...wm, layers: wm.layers.map((x) => (x.group === g.id ? { ...x, group: undefined } : x)) })); setSelG(null); }}>Ungroup</button>
                            </div>
                          </div>
                        )}
                        {open && <ul className="layers">{u.layers.map((l) => row(l, g))}</ul>}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            {tab === "legend" && <div className="pscroll"><Legend layers={wm.layers} groups={wm.groups} /></div>}
            {tab === "widgets" && editing && <div className="pscroll"><WidgetPanel wm={wm} data={data} onChange={(widgets) => change({ widgets })} /></div>}
            {tab === "bookmarks" && (
              <div className="pscroll">
                {(wm.bookmarks || []).map((b, i) => (
                  <div key={i} className="bm">
                    <button className="lname" onClick={() => setFly({ ...b.view })}><I n="bookmark" size={15} />{b.name}</button>
                    {editing && <button className="icon sm" aria-label="Delete bookmark" onClick={() => change({ bookmarks: wm.bookmarks!.filter((_, j) => j !== i) })}><I n="x" size={14} /></button>}
                  </div>
                ))}
                {!wm.bookmarks?.length && <p className="mute small">No bookmarks.</p>}
                {editing && <button className="btn sm" onClick={() => { const name = prompt("Bookmark name"); if (name && view.current) change({ bookmarks: [...(wm.bookmarks || []), { name, view: view.current }] }); }}><I n="plus" size={15} />Bookmark this view</button>}
                {editing && <button className="btn sm ghost" onClick={() => { if (view.current) { change({ view: view.current }); toast("This is now the map's starting view"); } }}>Use this view as the start</button>}
              </div>
            )}
          </aside>
        )}
        <div className="mapwrap">
          {!panel && <button className="fab tl" aria-label="Show panel" onClick={() => setPanel(true)}><I n="layer" /></button>}
          <Search onPick={(v) => setFly(v)} />
          <button className="fab bl" aria-label="Basemap" title="Basemap" onClick={() => setBmOpen(!bmOpen)}><span className="bmthumb" style={{ background: BASEMAPS[basemapKey(wm.basemap)].thumb }} /></button>
          {bmOpen && (
            <div className="bmgal" role="listbox" aria-label="Basemaps">
              {Object.entries(BASEMAPS).map(([k, b]) => <button key={k} role="option" aria-selected={basemapKey(wm.basemap) === k} onClick={() => { editing ? change({ basemap: k }) : setWm({ ...wm, basemap: k }); setBmOpen(false); }}><span style={{ background: b.thumb }} />{b.name}</button>)}
            </div>
          )}
          <SceneBar wm={wm} set={(scene) => {
            mapEdit({ scene });
            const m = mapRef.current;
            if (m && scene.mode === "3d" && m.getPitch() < 20) m.easeTo({ pitch: 55, duration: 800 });
            if (m && scene.mode === "2d") m.easeTo({ pitch: 0, bearing: 0, duration: 600 });
            if (m && scene.mode === "globe" && m.getZoom() > 5) m.easeTo({ zoom: 2.5, pitch: 0, duration: 1200 });
          }} open={exOpen} setOpen={setExOpen} />
          <MapWidgets wm={wm} data={data} extent={extent} chosen={chosen} onChoose={(id, fl) => setChosen({ ...chosen, [id]: fl })} editing={editing}
            onRemove={(id) => change({ widgets: (wm.widgets || []).filter((w) => w.id !== id) })} onZoom={(b) => mapRef.current?.fitBounds(b as any, { padding: 80, maxZoom: 18 })} />
          <MapView map={wm} view={fly} keepBuffer filters={widgetFilters(wm, chosen)} onReady={(m) => (mapRef.current = m)} onMove={(v, b) => { view.current = v; setExtent(b); }} onData={setData} />
        </div>
      </div>
      {pick && <ItemPicker types={["layer"]} title="Add a layer" onClose={() => setPick(false)} onPick={(it) => {
        setPick(false);
        const l = layerFromItem(it, wm.layers.length);
        change({ layers: [l, ...wm.layers] });
        setSel(l.id);
        const b = it.layer?.bounds;
        if (b && wm.layers.length === 0) mapRef.current?.fitBounds(b as any, { padding: 60 });
      }} />}
      {addUrl && <AddUrl onClose={() => setAddUrl(false)} onAdd={(l) => { setAddUrl(false); change({ layers: [l, ...wm.layers] }); }} />}
      {share && item.id && <ShareDialog it={item} onClose={() => setShare(false)} onSave={async (p) => { try { setItem(await api.updateItem(item.id, p)); setShare(false); toast("Sharing updated"); } catch (e) { err(e); } }} />}
      {ask && wm && <AskAI title={item.title} about={`A web map with ${wm.layers.length} layer(s): ${wm.layers.map((l) => `${l.title}${l.kind !== "vector" ? ` (${l.kind})` : ""}`).join(", ")}.${item.summary ? ` Summary: ${item.summary}` : ""}`}
        load={async () => wm.layers.filter((l) => l.kind === "vector" && data.get(l.item || l.url || "")).map((l) => ({ name: l.title, fc: data.get(l.item || l.url || "") }))} onClose={() => setAsk(false)} />}
    </div>
  );
}

/** 2D, 3D and globe, and how much the land is raised. Viewers can switch for themselves. */
function SceneBar({ wm, set, open, setOpen }: { wm: WebMap; set: (s: NonNullable<WebMap["scene"]>) => void; open: boolean; setOpen: (o: boolean) => void }) {
  const sc = wm.scene || {}, mode = sc.mode || "2d";
  const surf = wm.layers.find((l) => l.visible && l.elevation && l.style?.surface);
  return (
    <div className="scenebar">
      <div className="seg3" role="group" aria-label="View">
        {(["2d", "3d", "globe"] as const).map((k) => <button key={k} aria-pressed={mode === k} onClick={() => set({ ...sc, mode: k })} title={k === "2d" ? "Flat map" : k === "3d" ? "Tilt the map and raise the land (right-drag or Ctrl-drag to tilt)" : "The whole Earth as a globe"}>{k === "globe" ? "Globe" : k.toUpperCase()}</button>)}
      </div>
      {mode !== "2d" && <button className="icon sm" aria-label="Elevation settings" aria-expanded={open} onClick={() => setOpen(!open)}><I n="gear" size={15} /></button>}
      {mode !== "2d" && open && (
        <div className="scenepop">
          <label className="chk"><input type="checkbox" checked={sc.terrain !== false} onChange={(e) => set({ ...sc, terrain: e.target.checked })} />World elevation</label>
          {surf ? <p className="mute small">The surface is <b>{surf.title}</b>, raised {surf.style.surface_exag ?? 1}× (change it in the layer's settings).</p>
            : <label className="f">Exaggeration {(sc.exaggeration ?? 1.5).toFixed(1)}×<input type="range" min={0.5} max={6} step={0.1} value={sc.exaggeration ?? 1.5} onChange={(e) => set({ ...sc, exaggeration: +e.target.value })} /></label>}
        </div>
      )}
    </div>
  );
}

/** A raster published with its values: raise it as a 3D surface, by as much as it needs. */
function SurfaceProps({ l, onChange }: { l: WebLayer; onChange: (l: WebLayer) => void }) {
  const on = !!l.style?.surface;
  return (
    <div className="surfprops">
      <label className="chk"><input type="checkbox" checked={on} onChange={(e) => onChange({ ...l, style: { ...l.style, surface: e.target.checked, surface_exag: l.style?.surface_exag ?? 1 } })} />Show as a 3D surface (raise it by its values)</label>
      {on && <label className="f">Height exaggeration {l.style.surface_exag ?? 1}×<input type="range" min={0.5} max={100} step={0.5} value={l.style.surface_exag ?? 1} onChange={(e) => onChange({ ...l, style: { ...l.style, surface_exag: +e.target.value } })} /></label>}
      {on && <p className="mute small">Seen in 3D. Turn it up for small heights such as trees or buildings over flat ground.</p>}
    </div>
  );
}

function AddUrl({ onClose, onAdd }: { onClose: () => void; onAdd: (l: WebLayer) => void }) {
  const [kind, setKind] = useState<"tiles" | "geojson">("tiles");
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  async function add() {
    if (kind === "tiles") return onAdd({ id: bid(), title: title || "Tile layer", kind: "tiles", url, visible: true, opacity: 1, style: {} });
    setBusy(true);
    try {
      const fc = await (await fetch(url)).json();
      const t = fc.features?.find((f: any) => f.geometry)?.geometry?.type || "";
      const geometry = /Polygon/.test(t) ? "polygon" : /Line/.test(t) ? "line" : "point";
      onAdd({ id: bid(), title: title || "GeoJSON layer", kind: "vector", url, geometry, visible: true, opacity: 1, style: defaultStyle(geometry), popup: { enabled: true } });
    } catch { toast("Couldn't read GeoJSON from that URL. It must allow cross-origin requests."); } finally { setBusy(false); }
  }
  const ok = /^https:\/\//.test(url) && (kind === "geojson" || /\{z\}/.test(url));
  return (
    <Modal title="Add a layer from a URL" onClose={onClose} actions={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={!ok || busy} onClick={add}>Add layer</button></>}>
      <Segmented value={kind} onChange={setKind} options={[["tiles", "Tile service (XYZ)"], ["geojson", "GeoJSON"]]} />
      <label className="f">URL<input placeholder={kind === "tiles" ? "https://…/{z}/{x}/{y}.png" : "https://…/data.geojson"} value={url} onChange={(e) => setUrl(e.target.value.trim())} /></label>
      <label className="f">Name<input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      <p className="mute small">{kind === "tiles" ? "ArcGIS map service tiles: add /tile/{z}/{y}/{x} to the service URL." : "The data stays at that address and is read each time the map opens."}</p>
    </Modal>
  );
}

/** Place search (OpenStreetMap Nominatim), like the desktop's Ctrl+F search. Nominatim's usage policy:
 * search only when asked (never as the visitor types), at most once a second, with its credit shown. */
const placeCache = new Map<string, any[]>();
let lastPlaceSearch = 0;
export function Search({ onPick }: { onPick: (v: View) => void }) {
  const [q, setQ] = useState("");
  const [res, setRes] = useState<any[]>([]);
  async function run() {
    const text = q.trim().replace(/\s+/g, " ").slice(0, 200);
    if (!text) return;
    const hit = placeCache.get(text.toLowerCase());
    if (hit) { setRes(hit); return; }
    const wait = lastPlaceSearch + 1050 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastPlaceSearch = Date.now();
    try {
      const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&q=${encodeURIComponent(text)}`, { headers: { Accept: "application/json" } });
      const j = await r.json();
      placeCache.set(text.toLowerCase(), j);
      setRes(j);
    } catch { toast("Place search isn't reachable right now."); }
  }
  const zoomFor = (r: any) => {
    const b = r.boundingbox?.map(Number);
    if (!b) return 12;
    const span = Math.max(Math.abs(b[1] - b[0]), Math.abs(b[3] - b[2]));
    return Math.max(2, Math.min(16, Math.log2(360 / Math.max(span, 1e-4)) - 0.3));
  };
  return (
    <div className="msearch">
      <form onSubmit={(e) => { e.preventDefault(); run(); }}><I n="search" size={16} /><input placeholder="Find a place" value={q} onChange={(e) => { setQ(e.target.value); if (!e.target.value) setRes([]); }} aria-label="Find a place" /></form>
      {res.length > 0 && <div className="mres">{res.map((r) => <button key={r.place_id} onClick={() => { onPick({ center: [+r.lon, +r.lat], zoom: zoomFor(r) }); setRes([]); }}>{r.display_name}</button>)}<small className="mute small" style={{ display: "block", padding: "4px 10px" }}>Search by OpenStreetMap Nominatim</small></div>}
    </div>
  );
}
