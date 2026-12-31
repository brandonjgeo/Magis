// Field app: a form plus a location that people fill in on a phone in the field, with photos and documents.
// Each submission is a feature in the app's hosted layer. Submissions made without a connection wait on the
// device (IndexedDB) and are sent when it comes back.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AiWrite, useAI } from "../ai";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { api, fileUrl, isGitHub, isStatic, ApiError, type Attachment, type Item } from "../api";
import { err, toast, useApp } from "../state";
import { go, href } from "../router";
import { I, Spinner, Empty, AccessBadge, AccessPicker, Segmented, shrink, Views, timeAgo, saveFile } from "../ui";
import { BASEMAPS, buildStyle, boundsOf } from "../map/style";
import { bid } from "../pages/Create";
import { RichView } from "../rich";

// ------------------------------------------------------------------ questions
export type QType = "text" | "textarea" | "number" | "integer" | "choice" | "multichoice" | "yesno" | "date" | "time" | "datetime" | "rating" | "photo" | "file" | "signature" | "note" | "section";
export type Question = {
  id: string; name: string; label: string; type: QType; required?: boolean; hint?: string;
  choices?: string[]; min?: number | ""; max?: number | ""; default?: any; show_if?: { q: string; eq: string } | null;
};
export const QTYPES: [QType, string, string][] = [
  ["text", "Short answer", "text"], ["textarea", "Paragraph", "list"], ["number", "Number", "number"], ["integer", "Whole number", "number"],
  ["choice", "One choice", "check"], ["multichoice", "Several choices", "list"], ["yesno", "Yes or no", "check"], ["rating", "Rating (1 to 5)", "star"],
  ["date", "Date", "activity"], ["time", "Time", "activity"], ["datetime", "Date and time", "activity"],
  ["photo", "Photos", "camera"], ["file", "Documents", "clip"], ["signature", "Signature", "edit"],
  ["note", "Note (text only)", "info"], ["section", "Section heading", "heading"],
];
const ATTACH_Q = new Set<QType>(["photo", "file", "signature"]);
const DISPLAY_Q = new Set<QType>(["note", "section"]);
const DOC_ACCEPT = ".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.zip,audio/*,video/*,image/*";
const EXT_TYPE: Record<string, string> = {
  pdf: "application/pdf", txt: "text/plain", csv: "text/csv", doc: "application/msword", zip: "application/zip",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation", heic: "image/heic", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png",
  mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", mp4: "video/mp4", mov: "video/quicktime", webp: "image/webp", gif: "image/gif",
};
const MAX_FILE = 25 * 1024 * 1024;

/** Field names for the layer: lower case, letters, numbers and underscores, unique. */
export function fieldName(label: string, taken: string[]) {
  let b = label.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30) || "question";
  if (/^\d/.test(b)) b = "q_" + b;
  if (/^(objectid|_submitted_by|_submitted_at|_attachments)$/.test(b)) b += "_1";
  let n = b, i = 2;
  while (taken.includes(n)) n = `${b}_${i++}`;
  return n;
}
const norm = (v: any) => (v === true ? "yes" : v === false ? "no" : v ?? "");
/** Whether a question shows, given the answers so far (its "show only when" rule). */
export function shown(q: Question, a: Record<string, any>) {
  if (!q.show_if?.q) return true;
  const v = a[q.show_if.q];
  return Array.isArray(v) ? v.includes(q.show_if.eq) : String(norm(v)) === String(q.show_if.eq ?? "");
}
export const fmtBytes = (n: number) => (n >= 1048576 ? (n / 1048576).toFixed(1) + " MB" : n >= 1024 ? Math.round(n / 1024) + " KB" : n + " B");
const isImage = (t: string) => /^image\/(png|jpeg|gif|webp)/.test(t);
export const attachmentsOf = (p: any): Attachment[] => { try { return JSON.parse(p?._attachments || "[]") || []; } catch { return []; } };

// ------------------------------------------------------------------ the device's queue (IndexedDB)
type LocalFile = { key: string; blob: Blob; name: string; type: string; question: string };
type Pending = {
  id: string; app: string; app_title: string; geometry: any; answers: Record<string, any>; files: LocalFile[]; uploaded: Attachment[];
  keep?: Attachment[]; edit?: number; accuracy?: number | null; collected_at: string; error?: string;
};
function idb(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open("gispro-field", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("queue", { keyPath: "id" });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function qdo<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await idb();
  return new Promise((res, rej) => {
    const r = f(db.transaction("queue", mode).objectStore("queue"));
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
const queue = {
  all: () => qdo<Pending[]>("readonly", (s) => s.getAll() as IDBRequest<Pending[]>).catch(() => [] as Pending[]),
  put: (p: Pending) => qdo("readwrite", (s) => s.put(p)),
  del: (id: string) => qdo("readwrite", (s) => s.delete(id)),
};

/** Send one submission: its files first (remembering each as it goes, so a dropped connection doesn't resend them), then the answers. */
async function send(p: Pending): Promise<string> {
  while (p.files.length) {
    const f = p.files[0];
    const a = await api.fieldAttach(p.app, f.blob, f.name);
    p.uploaded.push({ ...a, question: f.question });
    p.files.shift();
    await queue.put(p).catch(() => {});
  }
  const attachments = [...(p.keep || []), ...p.uploaded];
  if (p.edit) { await api.editSubmission(p.app, p.edit, { answers: p.answers, geometry: p.geometry, attachments }); return "Changes saved."; }
  return (await api.fieldSubmit(p.app, { geometry: p.geometry, answers: p.answers, attachments, accuracy: p.accuracy, collected_at: p.collected_at })).message;
}
const offlineErr = (e: any) => e instanceof ApiError ? e.status === 0 || e.status >= 500 || e.status === 429 : true;

/** Send everything waiting on this device. Returns how many went. */
let syncing = false;
export async function syncQueue(onChange?: () => void): Promise<number> {
  if (syncing || !navigator.onLine) return 0;
  syncing = true;
  let n = 0;
  try {
    for (const p of await queue.all()) {
      if (p.error) continue;
      try { await send(p); await queue.del(p.id); n++; }
      catch (e: any) {
        if (offlineErr(e)) break;
        p.error = e.message; await queue.put(p);
      }
      onChange?.();
    }
  } finally { syncing = false; }
  return n;
}

// ------------------------------------------------------------------ the app
type Tab = "collect" | "list" | "design";

export default function FieldApp({ id, edit }: { id: string; edit?: boolean }) {
  const user = useApp((s) => s.user);
  const [it, setIt] = useState<Item | null>(null);
  const [missing, setMissing] = useState("");
  const [tab, setTab] = useState<Tab>(edit ? "design" : "collect");
  const [subs, setSubs] = useState<any>(null);
  const [pending, setPending] = useState<Pending[]>([]);
  const [online, setOnline] = useState(navigator.onLine);
  const [editing, setEditing] = useState<any>(null);
  const [sel, setSel] = useState<number | null>(null);
  const readOnly = isStatic() || isGitHub();

  const load = () => api.item(id, !edit).then(setIt).catch((e) => setMissing(e.message));
  const loadSubs = () => api.submissions(id).then(setSubs).catch(() => setSubs({ type: "FeatureCollection", features: [], scope: "none" }));
  const loadQueue = () => queue.all().then((q) => setPending(q.filter((p) => p.app === id)));
  useEffect(() => { load(); }, [id]);
  useEffect(() => { if (it && !readOnly) loadSubs(); }, [it?.id]);
  useEffect(() => { setTab(edit ? "design" : "collect"); }, [edit]);
  useEffect(() => {
    loadQueue();
    const sync = async () => { const n = await syncQueue(loadQueue); if (n) { toast(`Sent ${n} saved submission${n === 1 ? "" : "s"}`); loadSubs(); } };
    const on = () => { setOnline(true); sync(); };
    const off = () => setOnline(false);
    window.addEventListener("online", on); window.addEventListener("offline", off);
    sync();
    const t = setInterval(sync, 60000);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); clearInterval(t); };
  }, [id]);

  if (missing) return <main className="page narrow"><Empty icon="lock" title="This field app isn't available">{missing}{!user && <p><a href={href("/signin")}>Sign in</a> if it's shared with your organization.</p>}</Empty></main>;
  if (!it) return <main className="page"><Spinner /></main>;
  const d = it.data || {};
  const canDesign = !!it.can_edit && !readOnly;
  const scope = subs?.scope || "none";
  const tabs: [Tab, string, string][] = [["collect", "Collect", "plus"]];
  if (scope !== "none" || pending.length) tabs.push(["list", scope === "all" ? "Submissions" : "My submissions", "list"]);
  if (canDesign) tabs.push(["design", "Design", "edit"]);

  return (
    <main className={"fieldapp " + tab}>
      <header className="fahead">
        <a className="icon" href={href(it.can_edit ? `/item/${it.id}` : "/")} aria-label="Back"><I n="left" /></a>
        <div className="grow fatitle"><b>{it.title}</b><small>{d.settings?.closed ? "Not taking submissions" : `${it.field?.submissions ?? subs?.features?.length ?? 0} submissions`}<Views n={it.views} /></small></div>
        {!online && <span className="pill warn" title="Submissions are saved on this device and sent when you're back online"><I n="offline" size={14} />Offline</span>}
        {pending.length > 0 && <button className="pill" onClick={() => setTab("list")} title="Saved on this device, not sent yet"><I n="upload" size={14} />{pending.length} waiting</button>}
        <nav className="fatabs" role="tablist">
          {tabs.map(([k, t, ic]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => { setTab(k); if (k === "design") go(`/field/${id}/edit`); else if (edit) go(`/field/${id}`); }}><I n={ic} size={16} /><span>{t}</span></button>)}
        </nav>
      </header>
      {tab === "design" && canDesign ? (
        <Designer it={it} subs={subs} onSaved={(x) => { setIt(x); loadSubs(); }} />
      ) : tab === "list" ? (
        <Submissions it={it} subs={subs} pending={pending} sel={sel} setSel={setSel} reload={() => { loadSubs(); loadQueue(); }}
          onEdit={(f) => { setEditing(f); setTab("collect"); }} />
      ) : (
        <Collect it={it} subs={subs} readOnly={readOnly} editing={editing} sel={sel} setSel={(n) => { setSel(n); if (n != null) setTab("list"); }}
          done={(queued) => { setEditing(null); loadQueue(); if (!queued) { loadSubs(); load(); } }} cancelEdit={() => setEditing(null)} />
      )}
    </main>
  );
}

// ------------------------------------------------------------------ the map
type MapApi = { center: () => [number, number]; fly: (c: [number, number], z?: number) => void; fit: (b: number[]) => void; map: maplibregl.Map | null };
function FieldMap({ geometry, fc, draft, gps, crosshair, basemap, onTap, onPick, onPan, apiRef, children }: {
  geometry: string; fc: any; draft: number[][]; gps: { c: [number, number]; acc: number } | null; crosshair: boolean; basemap: string;
  onTap?: (c: [number, number]) => void; onPick?: (oid: number) => void; onPan?: () => void; apiRef: { current: MapApi | null }; children?: ReactNode;
}) {
  const el = useRef<HTMLDivElement>(null);
  const m = useRef<maplibregl.Map | null>(null);
  const ready = useRef(false);
  const cb = useRef({ onTap, onPick, onPan, fc });
  cb.current = { onTap, onPick, onPan, fc };
  const gpsMarker = useRef<maplibregl.Marker | null>(null);
  const fitted = useRef(false);
  const fitOnce = (map: maplibregl.Map, data: any) => {
    const b = !fitted.current && data?.features?.length && boundsOf(data);
    if (b) { fitted.current = true; map.fitBounds(b as any, { padding: 50, maxZoom: 16, duration: 0 }); }
  };
  const empty = { type: "FeatureCollection", features: [] };
  const draftFc = () => {
    if (!draft.length) return empty;
    const pts = draft.map((c) => ({ type: "Feature", geometry: { type: "Point", coordinates: c }, properties: {} }));
    const shape = geometry === "polygon" && draft.length >= 3 ? [{ type: "Feature", geometry: { type: "Polygon", coordinates: [[...draft, draft[0]]] }, properties: {} }]
      : draft.length >= 2 ? [{ type: "Feature", geometry: { type: "LineString", coordinates: draft }, properties: {} }] : [];
    return { type: "FeatureCollection", features: [...shape, ...pts] };
  };
  useEffect(() => {
    const map = new maplibregl.Map({ container: el.current!, style: buildStyle({ basemap, view: { center: [-98.5, 39.5], zoom: 3 }, layers: [] }, { data: new Map() }),
      center: [-98.5, 39.5], zoom: 3, attributionControl: { compact: true }, maxPitch: 0, dragRotate: false });
    m.current = map;
    map.touchZoomRotate.disableRotation();
    map.addControl(new maplibregl.ScaleControl({ unit: "imperial" }), "bottom-left");
    map.on("load", () => {
      ready.current = true;
      addLayers(map);
      fitOnce(map, cb.current.fc);
    });
    map.on("dragstart", () => cb.current.onPan?.());
    map.on("click", (e) => {
      const hits = map.getLayer("subs-pt") ? map.queryRenderedFeatures(e.point, { layers: ["subs-pt", "subs-line", "subs-fill"].filter((x) => map.getLayer(x)) }) : [];
      if (hits.length && cb.current.onPick) return cb.current.onPick(Number(hits[0].properties?.OBJECTID));
      cb.current.onTap?.([+e.lngLat.lng.toFixed(7), +e.lngLat.lat.toFixed(7)]);
    });
    apiRef.current = {
      map,
      center: () => { const c = map.getCenter(); return [+c.lng.toFixed(7), +c.lat.toFixed(7)]; },
      fly: (c, z) => map.easeTo({ center: c, zoom: z ?? Math.max(map.getZoom(), 17), duration: 600 }),
      fit: (b) => map.fitBounds(b as any, { padding: 60, maxZoom: 18 }),
    };
    const ro = new ResizeObserver(() => map.resize());
    ro.observe(el.current!);
    return () => { ro.disconnect(); map.remove(); m.current = null; ready.current = false; apiRef.current = null; };
  }, []);
  function addLayers(map: maplibregl.Map) {
    if (!map.getSource("subs")) map.addSource("subs", { type: "geojson", data: cb.current.fc || empty });
    if (!map.getSource("draft")) map.addSource("draft", { type: "geojson", data: draftFc() as any });
    const add = (l: any) => { if (!map.getLayer(l.id)) map.addLayer(l); };
    add({ id: "subs-fill", type: "fill", source: "subs", filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": "#ff6b35", "fill-opacity": 0.25 } });
    add({ id: "subs-line", type: "line", source: "subs", filter: ["!=", ["geometry-type"], "Point"], paint: { "line-color": "#ff6b35", "line-width": 2.5 } });
    add({ id: "subs-pt", type: "circle", source: "subs", filter: ["==", ["geometry-type"], "Point"], paint: { "circle-radius": 7, "circle-color": "#ff6b35", "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });
    add({ id: "draft-fill", type: "fill", source: "draft", filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": "#0a84ff", "fill-opacity": 0.2 } });
    add({ id: "draft-line", type: "line", source: "draft", filter: ["!=", ["geometry-type"], "Point"], paint: { "line-color": "#0a84ff", "line-width": 3, "line-dasharray": [2, 1] } });
    add({ id: "draft-pt", type: "circle", source: "draft", filter: ["==", ["geometry-type"], "Point"], paint: { "circle-radius": 6, "circle-color": "#fff", "circle-stroke-color": "#0a84ff", "circle-stroke-width": 3 } });
  }
  useEffect(() => {
    const map = m.current;
    const s = map?.getSource("subs") as maplibregl.GeoJSONSource | undefined;
    s?.setData(fc || empty);
    if (map && ready.current) fitOnce(map, fc);
  }, [fc]);
  useEffect(() => { const s = m.current?.getSource("draft") as maplibregl.GeoJSONSource | undefined; s?.setData(draftFc() as any); }, [draft, geometry]);
  useEffect(() => {
    const map = m.current;
    if (!map || !ready.current) return;
    map.setStyle(buildStyle({ basemap, view: { center: [0, 0], zoom: 1 }, layers: [] }, { data: new Map() }), { diff: false });
    map.once("styledata", () => { addLayers(map); (map.getSource("subs") as maplibregl.GeoJSONSource | undefined)?.setData(cb.current.fc || empty); });
  }, [basemap]);
  useEffect(() => {
    const map = m.current;
    if (!map) return;
    if (!gps) { gpsMarker.current?.remove(); gpsMarker.current = null; return; }
    if (!gpsMarker.current) {
      const dot = document.createElement("div");
      dot.className = "gpsdot";
      gpsMarker.current = new maplibregl.Marker({ element: dot }).setLngLat(gps.c).addTo(map);
    } else gpsMarker.current.setLngLat(gps.c);
  }, [gps]);
  return (
    <div className="famap">
      <div ref={el} className="mapview" />
      {crosshair && <div className="crosshair" aria-hidden="true"><span /></div>}
      {children}
    </div>
  );
}

// ------------------------------------------------------------------ collecting
function Collect({ it, subs, readOnly, editing, done, cancelEdit, setSel }: {
  it: Item; subs: any; readOnly: boolean; editing: any; done: (queued: boolean) => void; cancelEdit: () => void; sel: number | null; setSel: (n: number | null) => void;
}) {
  const d = it.data || {};
  const qs: Question[] = d.questions || [];
  const geometry: string = d.geometry || "point";
  const st = d.settings || {};
  const user = useApp((s) => s.user);
  const blank = () => Object.fromEntries(qs.filter((q) => !DISPLAY_Q.has(q.type) && !ATTACH_Q.has(q.type)).map((q) => [q.name, defaultOf(q)]));
  const [a, setA] = useState<Record<string, any>>(blank);
  const [files, setFiles] = useState<LocalFile[]>([]);
  const [keep, setKeep] = useState<Attachment[]>([]);
  const [draft, setDraft] = useState<number[][]>([]);
  const [placed, setPlaced] = useState(false);
  const [gps, setGps] = useState<{ c: [number, number]; acc: number } | null>(null);
  const [fromGps, setFromGps] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [thanks, setThanks] = useState("");
  const [basemap, setBasemap] = useState("streets");
  const [follow, setFollow] = useState(false);
  const mapApi = useRef<MapApi | null>(null);
  const watch = useRef<number | null>(null);
  const formRef = useRef<HTMLDivElement>(null);

  // editing a submission that was already sent: load its answers, files and location
  useEffect(() => {
    if (!editing) return;
    const p = editing.properties || {};
    setA(Object.fromEntries(qs.filter((q) => !DISPLAY_Q.has(q.type) && !ATTACH_Q.has(q.type)).map((q) => [q.name, q.type === "multichoice" ? String(p[q.name] || "").split("; ").filter(Boolean) : p[q.name] ?? ""])));
    setKeep(attachmentsOf(p)); setFiles([]);
    const g = editing.geometry;
    if (g?.type === "Point") { setDraft([g.coordinates]); setTimeout(() => mapApi.current?.fly(g.coordinates), 200); }
    else if (g?.type === "LineString") setDraft(g.coordinates);
    else if (g?.type === "Polygon") setDraft(g.coordinates[0].slice(0, -1));
    setPlaced(true);
  }, [editing?.properties?.OBJECTID]);
  useEffect(() => () => { if (watch.current != null) navigator.geolocation?.clearWatch(watch.current); }, []);

  function locate(keepFollowing = false) {
    if (!navigator.geolocation) return toast("This browser can't share its location. Tap the map to place it instead.");
    const ok = (pos: GeolocationPosition) => {
      const c: [number, number] = [+pos.coords.longitude.toFixed(7), +pos.coords.latitude.toFixed(7)];
      setGps({ c, acc: pos.coords.accuracy });
      if (geometry === "point") { setDraft([c]); setPlaced(true); setFromGps(true); }
      mapApi.current?.fly(c, 18);
    };
    const bad = (e: GeolocationPositionError) => toast(e.code === 1 ? "Location is blocked for this site. Allow it in the browser's settings, or tap the map." : !window.isSecureContext ? "The browser shares location only over HTTPS. Tap the map to place it." : "Couldn't get a location fix. Try again outside, or tap the map.");
    if (keepFollowing) {
      if (watch.current != null) { navigator.geolocation.clearWatch(watch.current); watch.current = null; setFollow(false); return; }
      watch.current = navigator.geolocation.watchPosition(ok, bad, { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
      setFollow(true);
    } else navigator.geolocation.getCurrentPosition(ok, bad, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
  }
  const addVertex = (c?: [number, number]) => { const p = c || mapApi.current?.center(); if (p) { setDraft((x) => [...x, p]); setPlaced(true); setFromGps(false); } };
  const geom = () => {
    if (!placed || !draft.length) return null;
    if (geometry === "point") return { type: "Point", coordinates: draft[0] };
    if (geometry === "line") return draft.length >= 2 ? { type: "LineString", coordinates: draft } : null;
    return draft.length >= 3 ? { type: "Polygon", coordinates: [[...draft, draft[0]]] } : null;
  };

  async function addFiles(list: FileList | null, q: Question) {
    if (!list) return;
    const out: LocalFile[] = [];
    for (const f of Array.from(list)) {
      const ext = (f.name.split(".").pop() || "").toLowerCase();
      let type = f.type || EXT_TYPE[ext] || "";
      if (!type || !Object.values(EXT_TYPE).includes(type)) { toast(`${f.name}: attach photos, PDFs, Office documents, text, audio or video.`); continue; }
      let blob: Blob = f;
      if (/^image\/(jpeg|png|webp)$/.test(type) && f.size > 600_000) { try { blob = await shrink(f, 2400, 0.85); type = blob.type || type; } catch { /* keep the original */ } }
      if (blob.size > MAX_FILE) { toast(`${f.name} is over 25 MB.`); continue; }
      out.push({ key: bid(), blob, name: f.name, type, question: q.name });
    }
    setFiles((x) => [...x, ...out]);
  }

  function validate() {
    const e: Record<string, string> = {};
    for (const q of qs) {
      if (DISPLAY_Q.has(q.type) || !shown(q, a)) continue;
      const v = a[q.name];
      const has = ATTACH_Q.has(q.type) ? files.some((f) => f.question === q.name) || keep.some((f) => f.question === q.name) : !(v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length));
      if (q.required && !has) e[q.name] = q.type === "photo" ? "Add a photo." : ATTACH_Q.has(q.type) ? "Add a file." : "This one is required.";
      if (has && (q.type === "number" || q.type === "integer")) {
        const n = Number(v);
        if (!isFinite(n)) e[q.name] = "Enter a number.";
        else if (q.type === "integer" && !Number.isInteger(n)) e[q.name] = "Enter a whole number.";
        else if (q.min !== undefined && q.min !== "" && n < Number(q.min)) e[q.name] = `At least ${q.min}.`;
        else if (q.max !== undefined && q.max !== "" && n > Number(q.max)) e[q.name] = `At most ${q.max}.`;
      }
    }
    if (!geom() && st.location_required !== false) e._loc = geometry === "point" ? "Place the location: use GPS or tap the map." : geometry === "line" ? "Add at least two points to the line." : "Add at least three points to the area.";
    setErrs(e);
    if (Object.keys(e).length) {
      const first = formRef.current?.querySelector(`[data-q="${Object.keys(e)[0]}"]`);
      first?.scrollIntoView({ behavior: "smooth", block: "center" });
      return false;
    }
    return true;
  }

  async function submit() {
    if (!validate()) return;
    const answers: Record<string, any> = {};
    for (const q of qs) if (!DISPLAY_Q.has(q.type) && !ATTACH_Q.has(q.type)) answers[q.name] = shown(q, a) ? (q.type === "number" || q.type === "integer" || q.type === "rating") && a[q.name] !== "" && a[q.name] != null ? Number(a[q.name]) : a[q.name] : null;
    const p: Pending = { id: bid() + Date.now().toString(36), app: it.id, app_title: it.title, geometry: geom(), answers, files: files.filter((f) => qs.some((q) => q.name === f.question && shown(q, a))),
      uploaded: [], keep: editing ? keep : undefined, edit: editing?.properties?.OBJECTID, accuracy: fromGps && gps ? gps.acc : null, collected_at: new Date().toISOString() };
    setBusy(true);
    let queued = false;
    try {
      await queue.put(p).catch(() => {});
      const msg = await send(p);
      await queue.del(p.id).catch(() => {});
      setThanks(msg);
    } catch (e: any) {
      if (offlineErr(e) && !editing) { queued = true; setThanks("Saved on this device. It will be sent when you're back online."); }
      else { await queue.del(p.id).catch(() => {}); setBusy(false); return err(e); }
    }
    setBusy(false);
    setA(blank()); setFiles([]); setKeep([]); setErrs({});
    if (geometry !== "point" || !follow) { setDraft([]); setPlaced(false); }
    done(queued);
    window.scrollTo({ top: 0 });
  }

  if (thanks) return (
    <div className="fathanks">
      <div className="card pad center">
        <span className="okmark"><I n="check" size={30} /></span>
        <h2>{thanks}</h2>
        <button className="btn pri" onClick={() => setThanks("")}><I n="plus" size={16} />Collect another</button>
      </div>
    </div>
  );
  const closed = !!st.closed;
  const canSubmit = !readOnly && !closed && (!!user || (it.access === "public" && st.public_submit));
  const crosshair = geometry !== "point" || !placed || !fromGps;
  return (
    <div className="facollect">
      <FieldMap geometry={geometry} fc={subs} draft={placed || geometry !== "point" ? draft : []} gps={gps} crosshair={crosshair} basemap={basemap} apiRef={mapApi}
        onPan={() => { if (geometry === "point" && watch.current == null) setFromGps(false); }}
        onPick={(oid) => setSel(oid)}
        onTap={(c) => { if (geometry === "point") { setDraft([c]); setPlaced(true); setFromGps(false); mapApi.current?.fly(c, mapApi.current.map?.getZoom()); } else addVertex(c); }}>
        <div className="fatools">
          <button className="mapbtn" onClick={() => locate()} title="Go to my location"><I n="gps" /></button>
          <button className={"mapbtn" + (follow ? " on" : "")} onClick={() => locate(true)} title={follow ? "Stop following GPS" : "Follow GPS as I move"}><I n="refresh" /></button>
          <button className="mapbtn" onClick={() => setBasemap(basemap === "imagery" ? "streets" : "imagery")} title={basemap === "imagery" ? "Street map" : "Imagery"}><I n={basemap === "imagery" ? "map" : "image"} /></button>
        </div>
        <div className="faloc">
          {geometry === "point" ? (
            <>
              <button className="btn sm pri" onClick={() => { const c = mapApi.current?.center(); if (c) { setDraft([c]); setPlaced(true); setFromGps(false); } }}><I n="pin" size={15} />{placed ? "Move here" : "Place here"}</button>
              <span className="small">{placed && draft[0] ? `${draft[0][1].toFixed(6)}, ${draft[0][0].toFixed(6)}${fromGps && gps ? ` · ±${Math.round(gps.acc)} m` : ""}` : "Use GPS, tap the map, or move it under the cross"}</span>
            </>
          ) : (
            <>
              <button className="btn sm pri" onClick={() => addVertex()}><I n="plus" size={15} />Add point</button>
              <button className="btn sm" disabled={!draft.length} onClick={() => setDraft((x) => x.slice(0, -1))}>Undo</button>
              <button className="btn sm ghost" disabled={!draft.length} onClick={() => { setDraft([]); setPlaced(false); }}>Clear</button>
              <span className="small">{draft.length} point{draft.length === 1 ? "" : "s"}</span>
            </>
          )}
        </div>
      </FieldMap>
      <div className="faform" ref={formRef}>
        {editing && <div className="note row gap"><I n="edit" size={16} /><span className="grow">Changing submission {editing.properties.OBJECTID}</span><button className="btn sm ghost" onClick={() => { cancelEdit(); setA(blank()); setDraft([]); setPlaced(false); setKeep([]); }}>Cancel</button></div>}
        {!editing && it.summary && <p className="fadesc">{it.summary}</p>}
        {!editing && it.description && <div className="fadesc"><RichView html={it.description} /></div>}
        {closed && <div className="note warn"><I n="lock" size={16} />{st.closed_message || "This field app isn't taking submissions right now."}</div>}
        {readOnly && <div className="note"><I n="info" size={16} />This copy of the site is read-only. Collect data on the portal server.</div>}
        {!user && !canSubmit && !readOnly && !closed && <div className="note"><I n="lock" size={16} /><span><a href={href("/signin")}>Sign in</a> to send submissions.</span></div>}
        {errs._loc && <p className="error" data-q="_loc">{errs._loc}</p>}
        {qs.map((q) => shown(q, a) && (
          <QuestionField key={q.id || q.name} q={q} value={a[q.name]} error={errs[q.name]} onChange={(v) => setA((x) => ({ ...x, [q.name]: v }))}
            files={files.filter((f) => f.question === q.name)} kept={keep.filter((f) => f.question === q.name)}
            onFiles={(l) => addFiles(l, q)} onRemove={(k) => setFiles((x) => x.filter((f) => f.key !== k))} onUnkeep={(u) => setKeep((x) => x.filter((f) => f.url !== u))}
            onSignature={(b) => setFiles((x) => [...x.filter((f) => f.question !== q.name), { key: bid(), blob: b, name: `${q.name}.png`, type: "image/png", question: q.name }])} />
        ))}
        {!qs.length && <Empty icon="field" title="No questions yet">{it.can_edit ? "Open Design to add questions." : "The owner hasn't added questions yet."}</Empty>}
        <div className="fasubmit">
          <button className="btn pri wide big" disabled={busy || !canSubmit || !qs.length} onClick={submit}><I n="send" size={17} />{busy ? "Sending…" : editing ? "Save changes" : "Submit"}</button>
        </div>
      </div>
    </div>
  );
}

function defaultOf(q: Question) {
  const v = q.default;
  if (q.type === "multichoice") return v ? String(v).split(/;\s*/) : [];
  const now = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString();
  if (v === "today" && (q.type === "date" || q.type === "datetime")) return q.type === "date" ? now.slice(0, 10) : now.slice(0, 16);
  if (v === "now" && (q.type === "time" || q.type === "datetime")) return q.type === "time" ? now.slice(11, 16) : now.slice(0, 16);
  if (q.type === "yesno") return v === "yes" ? true : v === "no" ? false : null;
  return v ?? "";
}

/** Turn rough notes typed on a phone into clear sentences, keeping every observation. */
function NotesHelp({ q, value, onChange }: { q: Question; value: any; onChange: (v: any) => void }) {
  const on = useAI("field");
  const [busy, setBusy] = useState(false);
  if (!on || !String(value || "").trim()) return null;
  return (
    <button type="button" className="aibtn notesai" disabled={busy} title="Rewrites your notes as clear sentences, keeping every observation and number"
      onClick={async () => { setBusy(true); try { onChange(await api.ai<string>("notes", { text: value, question: q.label })); toast("Notes tidied: check them before you submit"); } catch (e) { err(e); } finally { setBusy(false); } }}>
      <I n="sparkle" size={14} />{busy ? "Tidying…" : "Tidy my notes"}
    </button>
  );
}

/** Describe what crews collect, and AI drafts the questions. */
function DraftSurvey({ count, onDraft }: { count: number; onDraft: (d: { title: string; instructions: string; questions: { label: string; type: QType; required: boolean; choices: string[]; hint: string }[] }) => void }) {
  const on = useAI("field");
  const [purpose, setPurpose] = useState("");
  const [busy, setBusy] = useState(false);
  if (!on) return null;
  return (
    <section className="card pad">
      <h3><I n="sparkle" size={16} /> Draft the form with AI</h3>
      <label className="f"><span>What will people collect?</span><textarea rows={3} value={purpose} onChange={(e) => setPurpose(e.target.value)} placeholder="For example: culvert inspections after storms: condition, blockage, size and material, and a photo" /></label>
      <button className="btn" disabled={busy || purpose.trim().length < 8} onClick={async () => { setBusy(true); try { onDraft(await api.ai("survey", { purpose })); } catch (e) { err(e); } finally { setBusy(false); } }}><I n="sparkle" size={15} />{busy ? "Drafting…" : "Draft questions"}</button>
      <p className="mute small">{count ? "The questions are added after the ones there; existing submissions keep their answers." : "The draft replaces the starter questions. Change anything before you save."}</p>
    </section>
  );
}

function QuestionField({ q, value, error, onChange, files, kept, onFiles, onRemove, onUnkeep, onSignature }: {
  q: Question; value: any; error?: string; onChange: (v: any) => void; files: LocalFile[]; kept: Attachment[];
  onFiles: (l: FileList | null) => void; onRemove: (k: string) => void; onUnkeep: (url: string) => void; onSignature: (b: Blob) => void;
}) {
  if (q.type === "section") return <h3 className="fasection">{q.label}</h3>;
  if (q.type === "note") return <div className="fanote"><b>{q.label}</b>{q.hint && <p>{q.hint}</p>}</div>;
  const label = <span className="qlabel">{q.label}{q.required && <i className="req" aria-label="required">*</i>}</span>;
  let input: ReactNode;
  switch (q.type) {
    case "textarea": input = <><textarea rows={4} value={value ?? ""} onChange={(e) => onChange(e.target.value)} /><NotesHelp q={q} value={value} onChange={onChange} /></>; break;
    case "number": case "integer":
      input = <input type="number" inputMode={q.type === "integer" ? "numeric" : "decimal"} step={q.type === "integer" ? 1 : "any"} min={q.min === "" ? undefined : q.min} max={q.max === "" ? undefined : q.max} value={value ?? ""} onChange={(e) => onChange(e.target.value)} />; break;
    case "date": input = <input type="date" value={value ?? ""} onChange={(e) => onChange(e.target.value)} />; break;
    case "time": input = <input type="time" value={value ?? ""} onChange={(e) => onChange(e.target.value)} />; break;
    case "datetime": input = <input type="datetime-local" value={value ?? ""} onChange={(e) => onChange(e.target.value)} />; break;
    case "yesno": input = <div className="chips">{[["Yes", true], ["No", false]].map(([t, v]) => <button key={String(t)} type="button" className={value === v ? "on" : ""} aria-pressed={value === v} onClick={() => onChange(value === v ? null : v)}>{t as string}</button>)}</div>; break;
    case "rating": input = <div className="stars" role="radiogroup">{[1, 2, 3, 4, 5].map((n) => <button key={n} type="button" role="radio" aria-checked={Number(value) === n} aria-label={`${n} of 5`} className={Number(value) >= n ? "on" : ""} onClick={() => onChange(Number(value) === n ? "" : n)}><I n="star" size={26} /></button>)}</div>; break;
    case "choice":
      input = (q.choices || []).length > 6
        ? <select value={value ?? ""} onChange={(e) => onChange(e.target.value)}><option value="">Choose…</option>{q.choices!.map((c) => <option key={c}>{c}</option>)}</select>
        : <div className="chips">{(q.choices || []).map((c) => <button key={c} type="button" className={value === c ? "on" : ""} aria-pressed={value === c} onClick={() => onChange(value === c ? "" : c)}>{c}</button>)}</div>;
      break;
    case "multichoice": {
      const v: string[] = Array.isArray(value) ? value : [];
      input = <div className="chips">{(q.choices || []).map((c) => <button key={c} type="button" className={v.includes(c) ? "on" : ""} aria-pressed={v.includes(c)} onClick={() => onChange(v.includes(c) ? v.filter((x) => x !== c) : [...v, c])}>{v.includes(c) && <I n="check" size={14} />}{c}</button>)}</div>;
      break;
    }
    case "photo": case "file":
      input = (
        <div className="fafiles">
          <div className="row gap wrap">
            {q.type === "photo" && <label className="btn"><I n="camera" size={16} />Take photo<input type="file" accept="image/*" capture="environment" hidden onChange={(e) => { onFiles(e.target.files); e.target.value = ""; }} /></label>}
            <label className="btn"><I n={q.type === "photo" ? "image" : "clip"} size={16} />{q.type === "photo" ? "Choose photos" : "Attach files"}<input type="file" multiple accept={q.type === "photo" ? "image/*" : DOC_ACCEPT} hidden onChange={(e) => { onFiles(e.target.files); e.target.value = ""; }} /></label>
          </div>
          {(files.length > 0 || kept.length > 0) && (
            <div className="thumbs">
              {kept.map((f) => <AttachmentChip key={f.url} a={f} onRemove={() => onUnkeep(f.url)} />)}
              {files.map((f) => <LocalChip key={f.key} f={f} onRemove={() => onRemove(f.key)} />)}
            </div>
          )}
        </div>
      );
      break;
    case "signature": input = <SignaturePad has={files.length > 0 || kept.length > 0} onDone={onSignature} onClear={() => { files.forEach((f) => onRemove(f.key)); kept.forEach((k) => onUnkeep(k.url)); }} />; break;
    default: input = <input value={value ?? ""} onChange={(e) => onChange(e.target.value)} />;
  }
  return (
    <div className={"faq" + (error ? " bad" : "")} data-q={q.name}>
      {label}
      {q.hint && <small className="mute">{q.hint}</small>}
      {input}
      {error && <small className="error">{error}</small>}
    </div>
  );
}

function LocalChip({ f, onRemove }: { f: LocalFile; onRemove: () => void }) {
  const url = useMemo(() => (isImage(f.type) ? URL.createObjectURL(f.blob) : ""), [f.blob]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  return (
    <div className="achip">
      {url ? <img src={url} alt="" /> : <span className="afile"><I n="file" size={22} /><small>{f.name.split(".").pop()?.toUpperCase()}</small></span>}
      <span className="aname">{f.name}<small>{fmtBytes(f.blob.size)}</small></span>
      <button className="icon sm" aria-label={`Remove ${f.name}`} onClick={onRemove}><I n="x" size={14} /></button>
    </div>
  );
}
export function AttachmentChip({ a, onRemove }: { a: Attachment; onRemove?: () => void }) {
  return (
    <div className="achip">
      <a href={fileUrl(a.url)} target="_blank" rel="noopener noreferrer" title={`Open ${a.name}`}>
        {isImage(a.type) ? <img src={fileUrl(a.url)} alt="" loading="lazy" /> : <span className="afile"><I n="file" size={22} /><small>{(a.name.split(".").pop() || "").toUpperCase()}</small></span>}
      </a>
      <span className="aname">{a.name}<small>{a.size ? fmtBytes(a.size) : ""}</small></span>
      {onRemove && <button className="icon sm" aria-label={`Remove ${a.name}`} onClick={onRemove}><I n="x" size={14} /></button>}
    </div>
  );
}

function SignaturePad({ has, onDone, onClear }: { has: boolean; onDone: (b: Blob) => void; onClear: () => void }) {
  const c = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [dirty, setDirty] = useState(false);
  const pos = (e: React.PointerEvent) => { const r = c.current!.getBoundingClientRect(); return [(e.clientX - r.left) * (c.current!.width / r.width), (e.clientY - r.top) * (c.current!.height / r.height)]; };
  useEffect(() => { const g = c.current!.getContext("2d")!; g.lineWidth = 3; g.lineCap = "round"; g.lineJoin = "round"; g.strokeStyle = "#111"; }, []);
  return (
    <div className="sigpad">
      <canvas ref={c} width={600} height={200} aria-label="Sign here" style={{ touchAction: "none" }}
        onPointerDown={(e) => { drawing.current = true; c.current!.setPointerCapture(e.pointerId); const g = c.current!.getContext("2d")!; const [x, y] = pos(e); g.beginPath(); g.moveTo(x, y); }}
        onPointerMove={(e) => { if (!drawing.current) return; const g = c.current!.getContext("2d")!; const [x, y] = pos(e); g.lineTo(x, y); g.stroke(); setDirty(true); }}
        onPointerUp={() => { drawing.current = false; if (dirty) c.current!.toBlob((b) => b && onDone(b), "image/png"); }} />
      <div className="row gap"><small className="mute grow">{has ? "Signed" : "Sign with your finger or mouse"}</small>
        <button className="btn sm ghost" onClick={() => { c.current!.getContext("2d")!.clearRect(0, 0, 600, 200); setDirty(false); onClear(); }}>Clear</button></div>
    </div>
  );
}

// ------------------------------------------------------------------ submissions
function titleOf(qs: Question[], p: any) {
  const q = qs.find((x) => x.type === "text" || x.type === "choice") || qs.find((x) => !DISPLAY_Q.has(x.type) && !ATTACH_Q.has(x.type));
  return (q && p[q.name] != null && p[q.name] !== "" ? String(p[q.name]) : "") || `Submission ${p.OBJECTID}`;
}
function Submissions({ it, subs, pending, sel, setSel, reload, onEdit }: { it: Item; subs: any; pending: Pending[]; sel: number | null; setSel: (n: number | null) => void; reload: () => void; onEdit: (f: any) => void }) {
  const user = useApp((s) => s.user);
  const d = it.data || {};
  const qs: Question[] = d.questions || [];
  const [q, setQ] = useState("");
  const mapApi = useRef<MapApi | null>(null);
  const list = useMemo(() => {
    const fs = [...(subs?.features || [])].reverse();
    if (!q) return fs;
    const k = q.toLowerCase();
    return fs.filter((f: any) => Object.values(f.properties || {}).some((v) => String(v).toLowerCase().includes(k)));
  }, [subs, q]);
  useEffect(() => {
    if (sel == null) return;
    const f = subs?.features?.find((x: any) => x.properties.OBJECTID === sel);
    const b = f && boundsOf({ features: [f] });
    if (b) setTimeout(() => mapApi.current?.fit(b), 100);
    document.getElementById(`sub-${sel}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [sel]);
  const mine = (f: any) => !!user && String(f.properties._submitted_by).toLowerCase() === user.username.toLowerCase();
  const canChange = (f: any) => it.can_edit || (mine(f) && d.settings?.edit_own);
  return (
    <div className="fasubs">
      <FieldMap geometry={d.geometry || "point"} fc={subs} draft={[]} gps={null} crosshair={false} basemap="streets" apiRef={mapApi} onPick={setSel} />
      <div className="falist">
        {pending.length > 0 && (
          <section className="card pad">
            <h3><I n="upload" size={16} />Waiting on this device</h3>
            {pending.map((p) => (
              <div key={p.id} className="pendrow">
                <span className="grow"><b>{titleOf(qs, p.answers)}</b><small className="mute">{timeAgo(p.collected_at)} · {p.files.length + p.uploaded.length} file{p.files.length + p.uploaded.length === 1 ? "" : "s"}</small>
                  {p.error && <small className="error">{p.error}</small>}</span>
                {p.error && <button className="btn sm" onClick={async () => { delete p.error; await queue.put(p); await syncQueue(reload); reload(); }}>Retry</button>}
                <button className="btn sm ghost danger" onClick={async () => { if (confirm("Delete this submission from the device? It hasn't been sent.")) { await queue.del(p.id); reload(); } }}>Discard</button>
              </div>
            ))}
            <button className="btn sm" disabled={!navigator.onLine} onClick={async () => { const n = await syncQueue(reload); toast(n ? `Sent ${n}` : navigator.onLine ? "Nothing could be sent. Check the errors above." : "You're offline."); reload(); }}><I n="refresh" size={14} />Send now</button>
          </section>
        )}
        <div className="row gap wrap">
          <label className="search grow"><I n="search" size={16} /><input placeholder="Search submissions" value={q} onChange={(e) => setQ(e.target.value)} /></label>
          {it.can_edit && subs?.features?.length > 0 && <button className="btn sm" onClick={() => downloadCSV(it, subs)}><I n="download" size={14} />CSV</button>}
          {it.can_edit && d.layer && <a className="btn sm" href={href(`/layer/${d.layer}`)}><I n="table" size={14} />Layer</a>}
        </div>
        {!subs ? <Spinner /> : !list.length ? <Empty icon="field" title={q ? "No matches" : "No submissions yet"}>{q ? "Try another search." : "Submissions show here once they're sent."}</Empty> : list.map((f: any) => {
          const p = f.properties;
          const at = attachmentsOf(p);
          const open = sel === p.OBJECTID;
          return (
            <article key={p.OBJECTID} id={`sub-${p.OBJECTID}`} className={"card subcard" + (open ? " on" : "")} onClick={() => setSel(open ? null : p.OBJECTID)}>
              <div className="row gap">
                {at.find((x) => isImage(x.type)) ? <img className="subthumb" src={fileUrl(at.find((x) => isImage(x.type))!.url)} alt="" loading="lazy" /> : <span className="subthumb subph"><I n="pin" /></span>}
                <span className="grow"><b>{titleOf(qs, p)}</b><small className="mute">{p._submitted_by} · {timeAgo(p._submitted_at)}{at.length ? ` · ${at.length} file${at.length === 1 ? "" : "s"}` : ""}</small></span>
              </div>
              {open && (
                <div className="subdetail" onClick={(e) => e.stopPropagation()}>
                  <dl>
                    {qs.filter((x) => !DISPLAY_Q.has(x.type) && !ATTACH_Q.has(x.type)).map((x) => <div key={x.name}><dt>{x.label}</dt><dd>{p[x.name] === true ? "Yes" : p[x.name] === false ? "No" : p[x.name] ?? "—"}</dd></div>)}
                    {p._accuracy_m != null && <div><dt>GPS accuracy</dt><dd>±{p._accuracy_m} m</dd></div>}
                    <div><dt>Sent</dt><dd>{new Date(p._submitted_at).toLocaleString()}</dd></div>
                  </dl>
                  {at.length > 0 && <div className="thumbs">{at.map((x) => <AttachmentChip key={x.url} a={x} />)}</div>}
                  {canChange(f) && (
                    <div className="row gap">
                      <button className="btn sm" onClick={() => onEdit(f)}><I n="edit" size={14} />Change</button>
                      {it.can_edit && <button className="btn sm ghost danger" onClick={async () => {
                        if (!confirm(`Delete submission ${p.OBJECTID}? This can't be undone.`)) return;
                        try { await api.deleteSubmission(it.id, p.OBJECTID); toast("Deleted"); setSel(null); reload(); } catch (e) { err(e); }
                      }}><I n="trash" size={14} />Delete</button>}
                    </div>
                  )}
                </div>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );
}

function downloadCSV(it: Item, fc: any) {
  const qs: Question[] = (it.data?.questions || []).filter((q: Question) => !DISPLAY_Q.has(q.type) && !ATTACH_Q.has(q.type));
  const cols = ["OBJECTID", ...qs.map((q) => q.name), "longitude", "latitude", "_submitted_by", "_submitted_at", "_accuracy_m", "attachments"];
  const cell = (v: any) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const center = (g: any) => { const b = g && boundsOf({ features: [{ geometry: g }] }); return b ? [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2] : ["", ""]; };
  const rows = fc.features.map((f: any) => {
    const p = f.properties, [x, y] = center(f.geometry);
    return [p.OBJECTID, ...qs.map((q) => p[q.name]), x, y, p._submitted_by, p._submitted_at, p._accuracy_m, attachmentsOf(p).map((a) => new URL(fileUrl(a.url), location.href).href).join(" ")].map(cell).join(",");
  });
  saveFile(`${it.title.replace(/[^\w\- ]+/g, "").trim() || "submissions"}.csv`, "\ufeff" + [cols.join(","), ...rows].join("\r\n"), "text/csv", "CSV spreadsheet");
}

// ------------------------------------------------------------------ designing
function Designer({ it, subs, onSaved }: { it: Item; subs: any; onSaved: (it: Item) => void }) {
  const [title, setTitle] = useState(it.title);
  const [desc, setDesc] = useState(it.summary || "");
  const [access, setAccess] = useState(it.access);
  const [data, setData] = useState<any>(() => ({ geometry: "point", questions: [], settings: {}, ...(it.data || {}) }));
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const qs: Question[] = data.questions || [];
  const st = data.settings || {};
  const count = subs?.features?.length ?? it.field?.submissions ?? 0;
  const setQs = (f: (q: Question[]) => Question[]) => setData((d: any) => ({ ...d, questions: f(d.questions || []) }));
  const setSt = (p: any) => setData((d: any) => ({ ...d, settings: { ...(d.settings || {}), ...p } }));
  const upd = (id: string, p: Partial<Question>) => setQs((l) => l.map((q) => (q.id === id ? { ...q, ...p } : q)));
  const add = (type: QType) => {
    const label = QTYPES.find((t) => t[0] === type)![1];
    const q: Question = { id: bid(), type, label: DISPLAY_Q.has(type) ? (type === "section" ? "New section" : "Read this first") : label, name: fieldName(label, qs.map((x) => x.name)), required: false,
      ...(type === "choice" || type === "multichoice" ? { choices: ["Option 1", "Option 2", "Option 3"] } : {}) };
    setQs((l) => [...l, q]);
    setOpen(q.id);
  };
  const move = (i: number, dir: number) => setQs((l) => { const c = [...l]; const [x] = c.splice(i, 1); c.splice(Math.max(0, Math.min(c.length, i + dir)), 0, x); return c; });
  async function save() {
    const names = qs.filter((q) => !DISPLAY_Q.has(q.type)).map((q) => q.name);
    if (new Set(names).size !== names.length) return toast("Two questions have the same field name. Give each its own.");
    if (qs.some((q) => (q.type === "choice" || q.type === "multichoice") && !(q.choices || []).length)) return toast("Give every choice question at least one choice.");
    setBusy(true);
    try {
      const x = await api.updateItem(it.id, { title, summary: desc, access, data: { ...data, questions: qs.map((q) => ({ ...q, choices: q.choices?.map((c) => c.trim()).filter(Boolean) })) } });
      toast("Field app saved");
      onSaved(x);
    } catch (e) { err(e); } finally { setBusy(false); }
  }
  const link = new URL(`#/field/${it.id}`, location.href).href;
  return (
    <div className="fadesign">
      <div className="dcol">
        <section className="card pad">
          <label className="f"><span>Title</span><input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
          <label className="f"><span className="flabel">Instructions shown above the form<AiWrite compact get={() => desc} put={setDesc} context="instructions at the top of a field data collection form" /></span><textarea rows={2} value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="What to collect, and anything people should know first" /></label>
          <div className="f"><span>Location</span>
            <Segmented value={data.geometry} onChange={(g) => count ? toast("The location type can't change once there are submissions.") : setData({ ...data, geometry: g })} options={[["point", "Point"], ["line", "Line"], ["polygon", "Area"]]} label="Location type" />
            <small className="mute">{count ? `Fixed: the layer has ${count} submissions.` : "Each submission is one of these, on the map."}</small>
          </div>
        </section>
        <DraftSurvey count={count} onDraft={(d) => {
          const fresh = !count && qs.length <= 2;
          const names = fresh ? [] : qs.map((x) => x.name);
          const made: Question[] = d.questions.map((x) => { const n = fieldName(x.label, names); names.push(n); return { id: bid(), type: QTYPES.some((t) => t[0] === x.type) ? x.type : "text", label: x.label, name: n, required: !!x.required, ...(x.hint ? { hint: x.hint } : {}), ...((x.type === "choice" || x.type === "multichoice") ? { choices: x.choices?.length ? x.choices : ["Option 1", "Option 2"] } : {}) }; });
          setQs((l) => (fresh ? made : [...l, ...made]));
          if (!desc.trim() && d.instructions) setDesc(d.instructions);
          toast(`Drafted ${made.length} questions. Check them, then Save.`);
        }} />
        <h4>Questions</h4>
        {!qs.length && <Empty icon="field" title="Add the first question">Pick a kind of question below.</Empty>}
        {qs.map((q, i) => {
          const others = qs.filter((x) => x.id !== q.id && (x.type === "choice" || x.type === "yesno" || x.type === "multichoice"));
          const isOpen = open === q.id;
          return (
            <section key={q.id} className={"fq" + (isOpen ? " on" : "")}>
              <div className="row gap qhead" onClick={() => setOpen(isOpen ? null : q.id)}>
                <I n={QTYPES.find((t) => t[0] === q.type)?.[2] || "text"} size={16} />
                <b className="grow">{q.label || "Untitled"}{q.required && <i className="req">*</i>}</b>
                <small className="mute nowrap">{QTYPES.find((t) => t[0] === q.type)?.[1]}</small>
                <button className="icon sm" aria-label="Move up" disabled={i === 0} onClick={(e) => { e.stopPropagation(); move(i, -1); }}><I n="up" size={14} /></button>
                <button className="icon sm" aria-label="Move down" disabled={i === qs.length - 1} onClick={(e) => { e.stopPropagation(); move(i, 1); }}><I n="down" size={14} /></button>
                <button className="icon sm" aria-label="Delete question" onClick={(e) => { e.stopPropagation(); if (!count || confirm("Delete this question? Answers already sent stay in the layer.")) setQs((l) => l.filter((x) => x.id !== q.id)); }}><I n="trash" size={14} /></button>
              </div>
              {isOpen && (
                <div className="qbody">
                  <label className="f"><span>{q.type === "note" || q.type === "section" ? "Text" : "Question"}</span><input value={q.label} autoFocus onChange={(e) => upd(q.id, { label: e.target.value })}
                    onBlur={() => { if (!DISPLAY_Q.has(q.type) && /^(question|short_answer|paragraph|number|whole_number|one_choice|several_choices|yes_or_no|rating_1_to_5|date|time|date_and_time|photos|documents|signature)(_\d+)?$/.test(q.name)) upd(q.id, { name: fieldName(q.label, qs.filter((x) => x.id !== q.id).map((x) => x.name)) }); }} /></label>
                  <label className="f"><span>{q.type === "note" ? "More text" : "Hint"}</span><input value={q.hint || ""} onChange={(e) => upd(q.id, { hint: e.target.value })} placeholder="Optional" /></label>
                  {!DISPLAY_Q.has(q.type) && (
                    <div className="two">
                      <label className="f"><span>Field name in the layer</span><input value={q.name} spellCheck={false} onChange={(e) => upd(q.id, { name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 30) })} /></label>
                      <label className="chk f"><input type="checkbox" checked={!!q.required} onChange={(e) => upd(q.id, { required: e.target.checked })} />Required</label>
                    </div>
                  )}
                  {(q.type === "choice" || q.type === "multichoice") && <label className="f"><span>Choices, one per line</span><textarea rows={Math.min(8, (q.choices?.length || 1) + 1)} value={(q.choices || []).join("\n")} onChange={(e) => upd(q.id, { choices: e.target.value.split("\n") })} /></label>}
                  {(q.type === "number" || q.type === "integer") && <div className="two"><label className="f"><span>Smallest</span><input type="number" value={q.min ?? ""} onChange={(e) => upd(q.id, { min: e.target.value === "" ? "" : Number(e.target.value) })} /></label><label className="f"><span>Largest</span><input type="number" value={q.max ?? ""} onChange={(e) => upd(q.id, { max: e.target.value === "" ? "" : Number(e.target.value) })} /></label></div>}
                  {["text", "textarea", "number", "integer", "choice"].includes(q.type) && <label className="f"><span>Default answer</span><input value={q.default ?? ""} onChange={(e) => upd(q.id, { default: e.target.value })} placeholder="Optional" /></label>}
                  {(q.type === "date" || q.type === "time" || q.type === "datetime") && <label className="chk f"><input type="checkbox" checked={q.default === "today" || q.default === "now"} onChange={(e) => upd(q.id, { default: e.target.checked ? (q.type === "time" ? "now" : "today") : "" })} />Fill in the current {q.type === "time" ? "time" : "date"}</label>}
                  {others.length > 0 && (
                    <div className="f"><span>Show only when</span>
                      <div className="row gap">
                        <select value={q.show_if?.q || ""} onChange={(e) => upd(q.id, { show_if: e.target.value ? { q: e.target.value, eq: "" } : null })}><option value="">Always show</option>{others.map((o) => <option key={o.id} value={o.name}>{o.label}</option>)}</select>
                        {q.show_if?.q && (() => {
                          const o = qs.find((x) => x.name === q.show_if!.q);
                          const opts = o?.type === "yesno" ? ["yes", "no"] : o?.choices || [];
                          return <select value={q.show_if.eq} onChange={(e) => upd(q.id, { show_if: { q: q.show_if!.q, eq: e.target.value } })}><option value="">is…</option>{opts.map((c) => <option key={c} value={c}>is {c}</option>)}</select>;
                        })()}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>
          );
        })}
        <div className="qadd">
          {QTYPES.map(([t, label, ic]) => <button key={t} className="btn sm" onClick={() => add(t)}><I n={ic} size={14} />{label}</button>)}
        </div>
      </div>
      <aside className="dcol dside">
        <section className="card pad">
          <h3>Sharing</h3>
          <AccessPicker value={access} onChange={setAccess} />
          {access === "public" && <label className="chk f"><input type="checkbox" checked={!!st.public_submit} onChange={(e) => setSt({ public_submit: e.target.checked })} />Anyone with the link can submit, without signing in</label>}
          <div className="row gap"><input readOnly value={link} onFocus={(e) => e.target.select()} aria-label="Link to the field app" /><button className="btn sm" onClick={() => navigator.clipboard?.writeText(link).then(() => toast("Link copied"))}><I n="copy" size={14} /></button></div>
          <small className="mute">Open the link on a phone to collect. Add it to the home screen to use it like an app.</small>
        </section>
        <section className="card pad">
          <h3>Collecting</h3>
          <label className="f"><span>People who collect see</span>
            <select value={st.collectors_see || "own"} onChange={(e) => setSt({ collectors_see: e.target.value })}><option value="own">Only their own submissions</option><option value="all">Everyone's submissions</option><option value="none">No submissions</option></select></label>
          <label className="chk f"><input type="checkbox" checked={!!st.edit_own} onChange={(e) => setSt({ edit_own: e.target.checked })} />They can change their own submissions</label>
          <label className="chk f"><input type="checkbox" checked={st.location_required !== false} onChange={(e) => setSt({ location_required: e.target.checked })} />The location is required</label>
          <label className="f"><span>Message after sending</span><input value={st.thanks || ""} onChange={(e) => setSt({ thanks: e.target.value })} placeholder="Thanks, your submission was sent." /></label>
          <label className="chk f"><input type="checkbox" checked={!!st.closed} onChange={(e) => setSt({ closed: e.target.checked })} />Stop taking submissions</label>
          {st.closed && <label className="f"><span>Message while closed</span><input value={st.closed_message || ""} onChange={(e) => setSt({ closed_message: e.target.value })} placeholder="This field app isn't taking submissions right now." /></label>}
        </section>
        <section className="card pad">
          <h3>Data</h3>
          <p className="small mute">Submissions go to a hosted layer, one feature each, with photos and documents attached. Use it in web maps, dashboards and GIS Pro desktop.</p>
          {data.layer && <a className="btn sm" href={href(`/layer/${data.layer}`)}><I n="layer" size={14} />Open the layer ({count})</a>}
        </section>
        <div className="row gap sticky-save">
          <button className="btn pri wide" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save"}</button>
          <a className="btn" href={href(`/field/${it.id}`)}><I n="eye" size={15} />Try it</a>
        </div>
        <AccessBadge a={it.access} />
      </aside>
    </div>
  );
}
