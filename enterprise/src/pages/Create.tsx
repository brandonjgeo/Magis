// Making new content: the Create menu, starting points for each app, and uploading a layer.
import { useEffect, useState } from "react";
import { api, isGitHub, isStatic, type ItemType } from "../api";
import { closeModal, err, get, openModal, toast } from "../state";
import { go, openPath } from "../router";
import { I, Modal, AccessPicker, Segmented } from "../ui";
import { defaultStyle } from "../map/style";

export const STARTERS: Record<Exclude<ItemType, "webmap" | "layer" | "project">, () => any> = {
  story: () => ({
    theme: { preset: "paper" },
    blocks: [
      { id: bid(), type: "cover", title: "Untitled story", subtitle: "A short line on what this story is about", image: "", layout: "full", overlay: 0.35 },
      { id: bid(), type: "text", html: "<p>Start writing. Add maps, images, a guided map tour, a swipe comparison or a dashboard with the + buttons between blocks.</p>" },
    ],
  }),
  dashboard: () => ({ theme: { preset: "light" }, columns: 12, row: 56, widgets: [] }),
  field: () => ({
    geometry: "point",
    questions: [
      { id: bid(), name: "what", label: "What did you find?", type: "text", required: true },
      { id: bid(), name: "category", label: "Category", type: "choice", choices: ["Observation", "Issue", "Asset", "Other"], required: true },
      { id: bid(), name: "condition", label: "Condition", type: "rating" },
      { id: bid(), name: "notes", label: "Notes", type: "textarea" },
      { id: bid(), name: "photos", label: "Photos", type: "photo" },
      { id: bid(), name: "documents", label: "Documents", type: "file", hint: "Reports, permits, forms" },
    ],
    settings: { collectors_see: "own", edit_own: true, location_required: true },
  }),
  portfolio: () => {
    const u = get().user!;
    return {
      theme: { preset: "minimal", accent: "" },
      profile: { name: u.name, headline: "GIS analyst", location: "", bio: u.bio || "", avatar: u.avatar || "", email: "", website: "", linkedin: "", github: "" },
      sections: [
        { id: bid(), type: "projects", title: "Selected work", layout: "grid", projects: [] },
        { id: bid(), type: "skills", title: "Skills", skills: ["Spatial analysis", "Cartography", "Python", "SQL"] },
        { id: bid(), type: "experience", title: "Experience", entries: [] },
      ],
    };
  },
};
export const bid = () => Math.random().toString(36).slice(2, 10);

const TITLES: Record<string, string> = { story: "Untitled story", dashboard: "Untitled dashboard", portfolio: "My portfolio", field: "Untitled field app" };

export async function createNew(type: ItemType) {
  if (type === "webmap") return go("/new/map");
  if (type === "layer") return openModal("newlayer");
  if (type === "field" && (isStatic() || isGitHub())) return toast("Field apps collect data on the portal server, so they can't be made on a GitHub Pages site.");
  if (type === "project") return toast("Share GIS Pro projects from GIS Pro desktop: Profile, then Share with team.");
  try {
    const it = await api.createItem({ type, title: type === "portfolio" ? `${get().user!.name} · Portfolio` : TITLES[type], data: STARTERS[type]() });
    go(openPath(type, it.id, true));
  } catch (e) { err(e); }
}

export function CreateMenu() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const c = () => setOpen(false);
    window.addEventListener("click", c);
    return () => window.removeEventListener("click", c);
  }, []);
  const opts: [ItemType, string, string, string][] = [
    ["webmap", "map", "Web map", "Layers, symbology, pop-ups and bookmarks"],
    ["story", "story", "Story", "Narrative with maps, media and guided tours"],
    ["dashboard", "dashboard", "Dashboard", "Indicators, charts and maps that filter together"],
    ["portfolio", "portfolio", "Portfolio", "Show your projects, skills and experience"],
    ["field", "field", "Field app", "Collect data, photos and documents on a phone"],
    ["layer", "layer", "Layer", "Upload GeoJSON or CSV as a hosted layer"],
  ];
  return (
    <div className="menuwrap" onClick={(e) => e.stopPropagation()}>
      <button className="btn pri sm createbtn" aria-label="Create" aria-expanded={open} onClick={() => setOpen(!open)}><I n="plus" size={16} /><span className="lbl">Create</span></button>
      {open && (
        <div className="menu right wide" role="menu">
          {opts.map(([t, ic, label, d]) => (
            <button role="menuitem" key={t} onClick={() => { setOpen(false); createNew(t); }}>
              <span className={"ticon t-" + t}><I n={ic} /></span><span><b>{label}</b><small>{d}</small></span>
            </button>
          ))}
          <div className="msep" />
          <div className="mnote"><I n="desktop" size={15} />From GIS Pro desktop: Share, then Publish to GIS Pro Enterprise.</div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- data files
export function parseCSV(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cur = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cur); cur = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cur); rows.push(row); row = []; cur = "";
    } else cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}

const LAT = /^(lat|latitude|y|lat_dd|point_y)$/i, LON = /^(lon|lng|long|longitude|x|lon_dd|point_x)$/i;

export function csvToGeoJSON(text: string, latField?: string, lonField?: string) {
  const rows = parseCSV(text);
  if (rows.length < 2) throw new Error("The CSV needs a header row and at least one row of data.");
  const head = rows[0].map((h) => h.trim());
  const la = latField ?? head.find((h) => LAT.test(h)), lo = lonField ?? head.find((h) => LON.test(h));
  if (!la || !lo) throw new Error("Couldn't find latitude and longitude columns. Name them lat and lon (or latitude and longitude).");
  const iLa = head.indexOf(la), iLo = head.indexOf(lo);
  const features = [];
  for (const r of rows.slice(1)) {
    const y = Number(r[iLa]), x = Number(r[iLo]);
    if (!isFinite(x) || !isFinite(y) || Math.abs(y) > 90 || Math.abs(x) > 180) continue;
    const props: any = {};
    head.forEach((h, i) => { if (i !== iLa && i !== iLo) { const v = r[i]?.trim() ?? ""; props[h] = v !== "" && isFinite(Number(v)) ? Number(v) : v; } });
    features.push({ type: "Feature", geometry: { type: "Point", coordinates: [x, y] }, properties: props });
  }
  if (!features.length) throw new Error("No rows had valid latitude and longitude values.");
  return { type: "FeatureCollection", features };
}

export function geomOf(fc: any): string | null {
  const t = fc.features.find((f: any) => f.geometry)?.geometry?.type || "";
  return /Polygon/.test(t) ? "polygon" : /Line/.test(t) ? "line" : t ? "point" : null;
}

export function NewLayerDialog() {
  const [src, setSrc] = useState<"file" | "url">("file");
  const [fc, setFc] = useState<any>(null);
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [access, setAccess] = useState(get().org?.settings.default_access || "private");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  async function read(f: File) {
    setMsg("");
    try {
      const text = await f.text();
      const data = /\.csv$/i.test(f.name) ? csvToGeoJSON(text) : JSON.parse(text);
      const coll = data.type === "FeatureCollection" ? data : data.type === "Feature" ? { type: "FeatureCollection", features: [data] } : null;
      if (!coll) throw new Error("That file isn't GeoJSON.");
      setFc(coll);
      if (!title) setTitle(f.name.replace(/\.(geo)?json$|\.csv$/i, "").replace(/[_-]+/g, " "));
    } catch (e: any) { setFc(null); setMsg(e.message.includes("JSON") ? "That file isn't valid GeoJSON." : e.message); }
  }
  async function save() {
    setBusy(true);
    try {
      let data = fc;
      if (src === "url") {
        const r = await fetch(url);
        if (!r.ok) throw new Error(`The URL answered ${r.status}.`);
        data = await r.json();
      }
      const it = await api.createItem({ type: "layer", title: title || "Untitled layer", access: access as any, geojson: data, data: { style: defaultStyle(geomOf(data)) } as any, source: src === "url" ? { url } : { upload: true } });
      closeModal();
      toast("Layer published");
      go(openPath("layer", it.id));
    } catch (e: any) { setMsg(e.message); } finally { setBusy(false); }
  }
  return (
    <Modal title="New hosted layer" actions={<><button className="btn" onClick={closeModal}>Cancel</button><button className="btn pri" disabled={busy || (src === "file" ? !fc : !/^https?:\/\//.test(url))} onClick={save}>{busy ? "Publishing…" : "Publish layer"}</button></>}>
      <Segmented value={src} onChange={setSrc} options={[["file", "Upload a file"], ["url", "Copy from a GeoJSON URL"]]} />
      {src === "file" ? (
        <label className="drop">
          <I n="upload" size={26} />
          <b>{fc ? `${fc.features.length.toLocaleString()} ${geomOf(fc) || ""} features ready` : "Choose a GeoJSON or CSV file"}</b>
          <small>GeoJSON in longitude and latitude (WGS 84), or CSV with lat and lon columns. For shapefiles, geodatabases and everything else, publish from GIS Pro desktop.</small>
          <input type="file" accept=".geojson,.json,.csv,application/geo+json,text/csv" onChange={(e) => e.target.files?.[0] && read(e.target.files[0])} />
        </label>
      ) : (
        <label className="f">GeoJSON URL<input placeholder="https://example.com/data.geojson" value={url} onChange={(e) => setUrl(e.target.value)} /></label>
      )}
      <label className="f">Title<input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Parcels" /></label>
      <div className="f"><span>Who can see it</span><AccessPicker value={access as any} onChange={setAccess as any} /></div>
      {msg && <p className="error" role="alert">{msg}</p>}
    </Modal>
  );
}
