import { Component, useEffect, useState, type ReactNode } from "react";
import { RoleSelect } from "./Role";
import { call, inTauri, pickFile, setBrowserPicker, type PickOpts } from "../engine";
import { addData } from "../actions";
import { applyState, bump, get, layerById, set, toast, useStore } from "../store";
import { I } from "../icons";
import { SymbologyDialog } from "./Symbology";
import { About, DbConnection, ExportDlg, NewFeatureClass } from "./CatalogMenus";
import { CrsField } from "./CrsPicker";
import { PortalAdd, PortalSignIn, PublishDialog } from "./Portal";

export function Dlg({ title, children, wide, onClose }: { title: string; children: any; wide?: boolean; onClose?: () => void }) {
  const close = onClose || (() => set({ modal: null }));
  return (
    <div className="modal" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className={`dlg${wide ? " wide" : ""}`} role="dialog" aria-modal="true" aria-label={title}>
        <form onSubmit={(e) => e.preventDefault()}>
          <h3>{title}</h3>
          {children}
        </form>
      </div>
    </div>
  );
}
const close = () => set({ modal: null });

export function Modals() {
  const m = useStore((s) => s.modal);
  if (!m) return null;
  return <DialogGuard key={m.kind + String(m.data ?? "")}><ModalBody /></DialogGuard>;
}

/** Keeps one broken dialog from blanking the whole window. */
class DialogGuard extends Component<{ children: ReactNode }, { err: string | null }> {
  state = { err: null as string | null };
  static getDerivedStateFromError(e: any) { return { err: String(e?.message || e) }; }
  render() {
    if (!this.state.err) return this.props.children;
    return (
      <div className="modal" onMouseDown={(e) => { if (e.target === e.currentTarget) set({ modal: null }); }}>
        <div className="dlg" role="alertdialog" aria-label="This dialog could not open"><form onSubmit={(e) => e.preventDefault()}>
          <h3>This dialog could not open</h3><p className="desc">{this.state.err}</p>
          <div className="acts"><button type="button" className="btn pri" onClick={() => set({ modal: null })}>Close</button></div>
        </form></div>
      </div>
    );
  }
}

function ModalBody() {
  const m = useStore((s) => s.modal);
  if (!m) return null;
  switch (m.kind) {
    case "add": return <AddData />;
    case "share": return <Share />;
    case "publish": return <PublishDialog layer={m.data?.layer} />;
    case "portal": return <PortalSignIn then={m.data?.then} />;
    case "result": return <Result r={m.data} />;
    case "account": return <Account />;
    case "settings": return <ProjectSettings />;
    case "symbology": return <SymbologyDialog id={m.data} />;
    case "labels": return <SymbologyDialog id={m.data} tab="labels" />;
    case "definition": return <Definition id={m.data} />;
    case "properties": return <Properties id={m.data} />;
    case "describe": return <Describe ref_={m.data} />;
    case "newfc": return <NewFeatureClass d={m.data} />;
    case "dbconn": return <DbConnection d={m.data || {}} />;
    case "export": return <ExportDlg d={m.data} />;
    case "about": return <About />;
    default: return null;
  }
}

// ------------------------------------------------------------- add data
// "Add data" opens the Add data pane now; the modal kind stays so every caller (and a tab to open) still works.
const ADD_TAB: Record<string, string> = { files: "files", url: "url", rest: "rest", tiles: "tiles", db: "db", server: "server", portal: "portal" };
function AddData() {
  useEffect(() => { set({ modal: null, right: "add", addSrc: ADD_TAB[get().modal?.data?.tab] || get().addSrc || "files" }); }, []);
  return null;
}

export function AddFiles() {
  return (
    <>
      <p className="desc">GeoPackage, GeoJSON, FlatGeobuf, GeoParquet, KML, CSV, GeoTIFF and COG, LAS/LAZ point clouds, PDF maps, shapefiles, Esri file geodatabases and the other formats GDAL reads. You can also drop files on the window.</p>
      <div className="acts" style={{ justifyContent: "flex-start", marginTop: 0 }}>
        <button className="btn pri" onClick={() => addData()}>Browse files</button>
        <button className="btn" onClick={() => set({ leftOpen: true, leftTab: "catalog" })}>Pick from the Catalog</button>
      </div>
    </>
  );
}

export function AddTiles() {
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const conns = useStore((s) => s.project?.connections || []);
  return (
    <>
      <p className="desc">An XYZ tile URL with {"{z}"}, {"{x}"} and {"{y}"} (OGC API - Tiles and WMTS servers are under OGC server), from OpenStreetMap, a national mapping agency or your own tile server.</p>
      <label className="f">Tile URL<input placeholder="https://tile.example.com/{z}/{x}/{y}.png" value={url} onChange={(e) => setUrl(e.target.value)} /></label>
      <label className="f">Layer name<input placeholder="Tile layer" value={name} onChange={(e) => setName(e.target.value)} /></label>
      {conns.filter((c) => c.kind === "server").length > 0 && (
        <div className="f" style={{ display: "grid", gap: 4, fontSize: 12.5, color: "var(--mute)", fontWeight: 500 }}>Saved servers
          {conns.filter((c) => c.kind === "server").map((c) => <button key={c.url} type="button" className="row" style={{ minHeight: 36 }} onClick={() => addData(c.url, null, c.name)}><span><b>{c.name}</b><small>{c.info}</small></span></button>)}
        </div>
      )}
      <div className="acts"><button className="btn pri" disabled={!/\{z\}/.test(url)} onClick={() => addData(url, null, name || "Tile layer")}>Add tile layer</button></div>
    </>
  );
}

const GEOM_LABEL: Record<string, string> = { point: "Points", line: "Lines", polygon: "Polygons", table: "Table" };
const REST_KEY = "magis.rest.recent";

export function RestService() {
  const [url, setUrl] = useState("");
  const [stack, setStack] = useState<any[]>([]);
  const [busy, setBusy] = useState("");
  const [recent, setRecent] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem(REST_KEY) || "[]"); } catch { return []; } });
  const node = stack[stack.length - 1];
  async function open(u: string, replace = false) {
    setBusy("open");
    try {
      const d = await call<any>("rest.describe", { url: u });
      setStack((s) => (replace ? [d] : [...s, d]));
      setUrl(d.url);
      const r = [d.url, ...recent.filter((x) => x !== d.url)].slice(0, 6);
      setRecent(r); localStorage.setItem(REST_KEY, JSON.stringify(r));
    } catch (e: any) { toast(e.message); } finally { setBusy(""); }
  }
  async function add(key: string, p: { url: string; mode: "features" | "image" | "tiles"; name: string; layers?: number[]; extent?: number[] | null }) {
    setBusy(key);
    try {
      const r = await call<any>("rest.add", p);
      applyState(r.state);
      bump(r.added.map((l: any) => l.id));
      const l = r.added[0];
      set({ current: l.id });
      toast(r.note || `Added ${l.name}`);
      const { zoomToLayer, fitBounds } = await import("../mapctl");
      if (l.kind === "tiles") { if (p.extent) fitBounds(p.extent, { maxZoom: 16 }); } else zoomToLayer(l.id);
    } catch (e: any) { toast(e.message); } finally { setBusy(""); }
  }
  const mapImage = (d: any) => ({ url: d.url, mode: d.cached ? "tiles" as const : "image" as const, name: d.name, extent: d.extent });
  return (
    <>
      <p className="desc">An ArcGIS REST services directory, or a MapServer, FeatureServer or ImageServer URL. Feature layers are downloaded into the project; map and image services draw live from the server. Public services only for now.</p>
      <div className="restf">
        <input value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (url.trim() && !busy) open(url.trim(), true); } }} placeholder="https://server/arcgis/rest/services" aria-label="REST service URL" />
        <button type="button" className="btn pri" disabled={!url.trim() || !!busy} onClick={() => open(url.trim(), true)}>{busy === "open" ? "Connecting…" : "Connect"}</button>
      </div>
      {!node && recent.length > 0 && (
        <div className="restl"><div className="grp">Recent</div>
          {recent.map((u) => <button key={u} className="row" onClick={() => open(u, true)}><I n="server" /><span><b>{u.replace(/^https?:\/\//, "").split("/")[0]}</b><small>{u}</small></span></button>)}
        </div>
      )}
      {node && (
        <div className="restl">
          <div className="restcrumb">
            {stack.length > 1 && <button className="btn sm" onClick={() => { const s = stack.slice(0, -1); setStack(s); setUrl(s[s.length - 1].url); }}><I n="chev" size={12} style={{ transform: "rotate(180deg)" }} />Back</button>}
            <b>{node.name}</b><small>{node.kind === "directory" ? "Services" : node.type || (node.kind === "image" ? "ImageServer" : "Layer")}</small>
          </div>
          {node.description && <p className="desc" style={{ margin: "0 0 6px" }}>{node.description.replace(/<[^>]+>/g, " ")}</p>}
          {node.kind === "directory" && (node.items.length ? node.items.map((it: any) => (
            <button key={it.url} className="row" onClick={() => open(it.url)}><I n={it.type === "folder" ? "folder" : it.type === "ImageServer" ? "image" : it.type === "FeatureServer" ? "pen" : "mapf"} /><span><b>{it.name}</b><small>{it.type === "folder" ? "Folder" : it.type}</small></span><I n="chev" size={12} /></button>
          )) : <p className="desc">No public map, feature or image services here.</p>)}
          {node.kind === "service" && (
            <>
              {node.type === "MapServer" && (
                <div className="row restall"><I n="mapf" /><span><b>Whole service as a map image</b><small>{node.cached ? "Cached tiles, fast" : "Drawn by the server as you pan"} · all layers</small></span>
                  <button className="btn sm pri" disabled={!!busy} onClick={() => add("all", mapImage(node))}>{busy === "all" ? "Adding…" : "Add"}</button></div>
              )}
              <div className="grp">{node.type === "MapServer" ? "Or one layer as features" : "Layers"}</div>
              {node.layers.map((l: any) => l.group
                ? <div key={l.id} className="restgrp">{l.name}</div>
                : (
                  <div key={l.id} className="row" style={{ paddingLeft: l.parent >= 0 ? 22 : undefined }}><I n={l.geometry === "table" ? "table" : "stack"} /><span><b>{l.name}</b><small>{GEOM_LABEL[l.geometry] || "Layer"}</small></span>
                    {node.type === "MapServer" && <button className="btn sm" disabled={!!busy} title="Live map image of this layer only" onClick={() => add("i" + l.id, { url: node.url, mode: "image", name: l.name, layers: [l.id], extent: node.extent })}>{busy === "i" + l.id ? "…" : "Image"}</button>}
                    {node.can_query && <button className="btn sm pri" disabled={!!busy} title="Download the features into the project" onClick={() => add("f" + l.id, { url: l.url, mode: "features", name: l.name })}>{busy === "f" + l.id ? "Downloading…" : "Add"}</button>}
                  </div>
                ))}
            </>
          )}
          {node.kind === "image" && (
            <div className="row restall"><I n="image" /><span><b>{node.name}</b><small>Imagery drawn by the server as you pan</small></span>
              <button className="btn sm pri" disabled={!!busy} onClick={() => add("img", { url: node.url, mode: "image", name: node.name, extent: node.extent })}>{busy === "img" ? "Adding…" : "Add"}</button></div>
          )}
          {node.kind === "layer" && (
            <div className="row restall"><I n="stack" /><span><b>{node.name}</b><small>{GEOM_LABEL[node.geometry] || "Layer"} · downloaded into the project</small></span>
              <button className="btn sm pri" disabled={!!busy || !node.can_query} onClick={() => add("lyr", { url: node.url, mode: "features", name: node.name })}>{busy === "lyr" ? "Downloading…" : "Add"}</button></div>
          )}
        </div>
      )}
    </>
  );
}

export function Connections({ kind }: { kind: "database" | "server" }) {
  const conns = useStore((s) => (s.project?.connections || []).filter((c) => c.kind === kind));
  const [name, setName] = useState("");
  const [conn, setConn] = useState("");
  const [busy, setBusy] = useState(false);
  async function add() {
    setBusy(true);
    try {
      await call("catalog.add_connection", kind === "database" ? { kind, name, connection: conn } : { kind, name, url: conn, service: /\{z\}/.test(conn) ? "xyz" : /wfs/i.test(conn) ? "wfs" : "ogcapi" });
      applyState(await call("project.state"));
      setName(""); setConn("");
      toast(`Added ${name}. It is in the Catalog under ${kind === "database" ? "Databases" : "Servers"}.`);
    } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  return (
    <>
      <p className="desc">{kind === "database"
        ? <>PostGIS, SpatiaLite, SQL Server or any GDAL database, as a connection string such as <code>PG:host=db.local dbname=gis user=analyst</code>. Keep passwords in a pg_service file or environment variable, not here.</>
        : <>A WFS or OGC API Features URL (prefix it with WFS: or OAPIF:), or an XYZ tile URL. The connection shows in the Catalog, where you add its layers.</>}</p>
      {conns.map((c, i) => <div key={i} className="row" style={{ minHeight: 36 }}><I n={kind === "database" ? "db" : "globe"} /><span><b>{c.name}</b><small>{c.kind === "database" ? c.connection : c.url} · {c.info}</small></span></div>)}
      <div className="g2">
        <label className="f">Name<input value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === "database" ? "County PostGIS" : "State WFS"} /></label>
        <label className="f">{kind === "database" ? "Connection string" : "URL"}<input value={conn} onChange={(e) => setConn(e.target.value)} placeholder={kind === "database" ? "PG:host=... dbname=..." : "WFS:https://.../wfs"} /></label>
      </div>
      <div className="acts">
        <button className="btn" onClick={() => { close(); set({ leftOpen: true, leftTab: "catalog" }); }}>Open the Catalog</button>
        <button className="btn pri" disabled={!name || !conn || busy} onClick={add}>{busy ? "Connecting…" : "Add connection"}</button>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- share
function Share() {
  const [busy, setBusy] = useState(false);
  async function pkg() {
    setBusy(true);
    try { const r = await call<any>("project.package"); toast(`Packaged to ${r.path.split(/[\\/]/).pop()} · ${r.size_mb ?? ""} MB`); close(); } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  return (
    <Dlg title="Share">
      <button className="row big" disabled={busy} onClick={pkg}><I n="box" /><span><b>{busy ? "Packaging…" : "Package the project"}</b><small>Project, data and layouts in one .magisx file anyone with Magis can open. Send it or put it on a shared drive.</small></span></button>
      <button className="row big" onClick={() => { close(); set({ view: "layout", right: "layout" }); }}><I n="mapf" /><span><b>Export a map</b><small>Make a layout and export it as PDF, PNG, SVG or TIFF.</small></span></button>
      <button className="row big" onClick={() => { close(); set({ right: "team" }); }}><I n="people" /><span><b>Work on it with a team</b><small>Share the project with a team in a shared folder or on Magis Enterprise. One person edits at a time, everyone else sees a read-only copy, and every share is a version.</small></span></button>
      <button className="row big" onClick={() => set({ modal: { kind: "publish" } })}><I n="globe" /><span><b>Publish to GitHub Pages or Magis Enterprise</b><small>The map as a web map with hosted layers, on a public GitHub Pages site or your organization's portal, ready for stories and dashboards.</small></span></button>
      <div className="acts"><button className="btn pri" onClick={close}>Done</button></div>
    </Dlg>
  );
}

function Result({ r }: { r: any }) {
  const t = r.table;
  const ch = t?.chart;
  const max = ch ? Math.max(...t.rows.map((x: any[]) => Math.abs(Number(x[ch.value])) || 0), 1e-9) : 1;
  return (
    <Dlg title={r.label} wide>
      <p className="desc">{r.summary}</p>
      {ch && (
        <div className="bars">
          {t.rows.slice(0, 20).map((x: any[], i: number) => (
            <div className="brow" key={i}><span>{String(x[ch.label])}</span><div style={{ width: `${Math.max(2, (Math.abs(Number(x[ch.value])) / max) * 100)}%` }} /><span>{Number(x[ch.value]).toLocaleString(undefined, { maximumFractionDigits: 2 })}</span></div>
          ))}
        </div>
      )}
      <div style={{ maxHeight: 320, overflow: "auto", borderRadius: 10, border: "1px solid var(--sep)" }}>
        <table>
          <thead><tr>{t.columns.map((c: string) => <th key={c}>{c}</th>)}</tr></thead>
          <tbody>{t.rows.map((x: any[], i: number) => <tr key={i}>{x.map((v, j) => <td key={j} className={typeof v === "number" ? "n" : ""}>{typeof v === "number" ? v.toLocaleString(undefined, { maximumFractionDigits: 4 }) : String(v ?? "")}</td>)}</tr>)}</tbody>
        </table>
      </div>
      <div className="acts">
        <button className="btn" onClick={() => navigator.clipboard.writeText([t.columns.join("\t"), ...t.rows.map((x: any[]) => x.join("\t"))].join("\n")).then(() => toast("Table copied"))}>Copy table</button>
        <button className="btn pri" onClick={close}>Done</button>
      </div>
    </Dlg>
  );
}

// -------------------------------------------------------------- profile
async function saveOrg(patch: any) {
  try { const org = await call("org.set", { patch }); set({ org: { ...get().org, ...org } }); toast("Saved"); } catch (e: any) { toast(e.message); }
}

function shrinkImage(file: File, size = 192): Promise<string> {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = c.height = size;
      const g = c.getContext("2d")!;
      const s = Math.min(img.width, img.height);
      g.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
      URL.revokeObjectURL(img.src);
      res(c.toDataURL("image/jpeg", 0.88));
    };
    img.onerror = () => rej(new Error("That file is not an image"));
    img.src = URL.createObjectURL(file);
  });
}

function Account() {
  const org = useStore((s) => s.org);
  const [u, setU] = useState<any>({ name: "", initials: "", avatar: "", ...(org?.user || {}) });
  const portalRole = useStore((s) => !!(s as any).portal?.signed_in && !!org?.user?.role_from); // signed in: the portal decides
  const auto = (n: string) => n.split(/\s+/).filter(Boolean).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  return (
    <Dlg title="Profile">
      <div className="profedit">
        <label className="avpick" title="Choose a picture">
          <span className="av big">{u.avatar ? <img src={u.avatar} alt="" /> : u.initials || auto(u.name) || <I n="user" size={22} />}</span>
          <input type="file" accept="image/*" hidden onChange={async (e) => { const f = e.target.files?.[0]; if (f) { try { setU({ ...u, avatar: await shrinkImage(f) }); } catch (er: any) { toast(er.message); } } }} />
          <small>Change picture</small>
        </label>
        {u.avatar && <button className="btn sm" onClick={() => setU({ ...u, avatar: "" })}>Remove picture</button>}
      </div>
      <div className="g2">
        <label className="f">Name<input value={u.name} onChange={(e) => setU({ ...u, name: e.target.value, initials: auto(e.target.value) })} /></label>
        <label className="f">Initials<input value={u.initials} maxLength={3} onChange={(e) => setU({ ...u, initials: e.target.value.toUpperCase() })} /></label>
      </div>
      <label className="f">Role
        <RoleSelect value={u.role} disabled={!!portalRole} onChange={(role) => setU({ ...u, role, role_from: undefined })} />
      </label>
      <p className="note">{portalRole ? `Your role comes from your account on ${u.role_from || "the portal"}; an administrator changes it there.` : "Signing in to Magis Enterprise fills in your name, picture and role from your portal account."} Your name goes on History entries and layouts. It stays on this computer.</p>
      <div className="acts"><button className="btn" onClick={close}>Cancel</button><button className="btn pri" onClick={async () => { await saveOrg({ user: u }); close(); }}>Save</button></div>
    </Dlg>
  );
}

export function AddUrl({ close = () => undefined }: { close?: () => void }) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  async function go() {
    if (!url.trim()) return;
    setBusy(true);
    try {
      const r = await call<any>("web.add_url", { url: url.trim() });
      applyState(r.state);
      const { bump } = await import("../store");
      bump(r.added.map((l: any) => l.id));
      toast(`Added ${r.added.map((l: any) => l.name).join(", ")}`);
      close();
      const { zoomToLayer } = await import("../mapctl");
      if (r.added[0]?.kind !== "tiles") zoomToLayer(r.added[0].id);
    } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  return (
    <>
      <p className="desc">Stream data from the web or a public cloud bucket without downloading it: Cloud Optimized GeoTIFF, GeoParquet, FlatGeobuf, GeoJSON, PMTiles, Zarr, KML, CSV, zipped shapefiles and STAC items.</p>
      <label className="f">URL<input autoFocus value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); go(); } }} placeholder="https://…/buildings.parquet  or  s3://bucket/scene.tif" /></label>
      <div className="acts" style={{ justifyContent: "space-between", marginTop: 0 }}>
        <button className="btn" type="button" onClick={() => { close(); set({ right: "add", addSrc: "imagery" }); }}>Search web imagery…</button>
        <button className="btn pri" type="button" disabled={busy || !url.trim()} onClick={go}>{busy ? "Opening…" : "Add"}</button>
      </div>
    </>
  );
}

// -------------------------------------------------------------- project
function ProjectSettings() {
  const p = useStore((s) => s.project);
  const [name, setName] = useState(p?.name || "");
  const [crs, setCrs] = useState(p?.crs || "");
  const results = p ? `${p.home}\\results.gpkg` : "";
  const [gdb, setGdb] = useState(p?.default_gdb && p.default_gdb.toLowerCase() !== results.toLowerCase() ? p.default_gdb : "");
  if (!p) return null;
  const browse = async (dir: boolean) => {
    const f = dir
      ? await pickFile({ title: "File geodatabase (.gdb folder) to use as the default", directory: true, defaultPath: p.home })
      : await pickFile({ title: "GeoPackage to use as the default", filters: [{ name: "GeoPackage", extensions: ["gpkg"] }], defaultPath: p.home });
    if (f) setGdb(f);
  };
  return (
    <Dlg title="Project settings">
      <label className="f">Name<input value={name} onChange={(e) => setName(e.target.value)} /></label>
      <div className="f" style={{ display: "grid", gap: 4, fontSize: 12.5, fontWeight: 500, color: "var(--mute)" }}>Coordinate system for measurements and coordinates
        <CrsField value={crs} onChange={(c) => setCrs(c.code)} title="Project coordinate system" />
      </div>
      <label className="f">Default GeoPackage: tool results and new layers go here
        <div style={{ display: "flex", gap: 6 }}>
          <input value={gdb} onChange={(e) => setGdb(e.target.value)} placeholder={results} style={{ flex: 1, minWidth: 0 }} />
          <button type="button" className="btn sm" onClick={() => browse(false)}>GeoPackage…</button>
          <button type="button" className="btn sm" onClick={() => browse(true)} title="An Esri file geodatabase (.gdb folder) also works">File geodatabase…</button>
        </div>
      </label>
      <p className="note" style={{ marginTop: -4 }}>Leave it empty for results.gpkg in the home folder. You can also right-click a GeoPackage (or file geodatabase) in the Catalog and choose Make default for results geodatabase. A new .gdb name is created for you.</p>
      <div className="kv">
        <span>Home folder</span><span>{p.home}</span>
        <span>Project file</span><span>{p.path || "Not saved yet"}</span>
        <span>Raster results</span><span>results\ in the home folder</span>
        <span>Catalog folders</span><span>{p.folders.join(", ")}</span>
      </div>
      <div className="acts">
        <button className="btn" onClick={close}>Cancel</button>
        <button className="btn pri" onClick={async () => {
          try {
            await call("project.set_default_gdb", { path: gdb.trim() || null });
            applyState(await call("project.set", { name, crs }));
            const ci = await call<any>("crs.info");
            const { applyCrsInfo } = await import("../geo");
            applyCrsInfo(ci); set({ crsInfo: ci });
            close();
          } catch (e: any) { toast(e.message); }
        }}>Save</button>
      </div>
    </Dlg>
  );
}

async function updateLayer(id: string, patch: any) {
  try { await call("layer.update", { id, ...patch }); applyState(await call("project.state")); } catch (e: any) { toast(e.message); }
}

function Definition({ id }: { id: string }) {
  const l = layerById(id);
  const [q, setQ] = useState(l?.definition || "");
  if (!l) return null;
  return (
    <Dlg title={`Definition query · ${l.name}`}>
      <p className="desc">Show only features that match. Use SQL like <code>zoning = 'R-1' and acres &gt; 2</code>. Leave empty to show everything.</p>
      <textarea rows={3} value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="acts"><button className="btn" onClick={close}>Cancel</button><button className="btn pri" onClick={async () => { await updateLayer(id, { definition: q.trim() || null }); const { bump } = await import("../store"); bump([id]); close(); }}>Apply</button></div>
    </Dlg>
  );
}

function Properties({ id }: { id: string }) {
  const l = layerById(id);
  const [name, setName] = useState(l?.name || "");
  const [fields, setFields] = useState<any[]>([]);
  const [info, setInfo] = useState<any>(null);
  useEffect(() => {
    if (l?.kind === "vector") call<any[]>("layer.fields", { id }).then(setFields).catch(() => undefined);
    if (l?.kind === "raster" || l?.kind === "image") call("raster.info", { id }).then(setInfo).catch(() => undefined);
  }, [id]);
  if (!l) return null;
  return (
    <Dlg title="Layer properties" wide>
      <label className="f">Name<input value={name} onChange={(e) => setName(e.target.value)} /></label>
      <div className="kv">
        <span>Type</span><span>{l.kind}{l.geometry ? ` · ${l.geometry}` : ""}</span>
        <span>Source</span><span>{l.source}{l.layer ? ` | ${l.layer}` : ""}</span>
        <span>Coordinate system</span><span>{l.crs || "None"}</span>
        {l.count != null && <><span>Features</span><span>{l.count.toLocaleString()}</span></>}
        {l.definition && <><span>Definition query</span><span>{l.definition}</span></>}
        {info && <><span>Raster</span><span>{info.width} × {info.height} · {info.count} band{info.count > 1 ? "s" : ""} · {info.dtype} · {info.driver}</span><span>Cell size</span><span>{info.res?.map((r: number) => +r.toFixed(4)).join(" × ")}</span><span>NoData</span><span>{String(info.nodata ?? "none")}</span><span>Pyramids</span><span>{info.overviews?.length ? info.overviews.join(", ") : "none"}</span></>}
      </div>
      {fields.length > 0 && <div className="flds">{fields.filter((f) => !f.name.startsWith("__")).map((f) => <span key={f.name}>{f.name}: {f.dtype}</span>)}</div>}
      <div className="acts"><button className="btn" onClick={close}>Cancel</button><button className="btn pri" onClick={async () => { if (name !== l.name) await updateLayer(id, { name }); close(); }}>Save</button></div>
    </Dlg>
  );
}

function Describe({ ref_ }: { ref_: string }) {
  const [d, setD] = useState<any>(null);
  useEffect(() => { call("catalog.describe", { ref: ref_ }).then(setD).catch((e) => setD({ error: e.message })); }, [ref_]);
  return (
    <Dlg title="Properties" wide>
      {!d ? <p className="note">Loading…</p> : d.error ? <p className="note err">{d.error}</p> : (
        <div className="kv">{Object.entries(d).filter(([k]) => !["stats", "fields", "dtypes"].includes(k)).map(([k, v]) => [<span key={k + "k"}>{k}</span>, <span key={k + "v"}>{typeof v === "object" ? JSON.stringify(v) : String(v)}</span>])}</div>
      )}
      {d?.fields && <div className="flds">{d.fields.map((f: string, i: number) => <span key={f}>{f}: {d.dtypes?.[i]}</span>)}</div>}
      <div className="acts"><button className="btn pri" onClick={close}>Done</button></div>
    </Dlg>
  );
}

// ---------------------------------------------- file browser (browser mode)
export function FileBrowser() {
  const [req, setReq] = useState<null | { opts: NonNullable<PickOpts>; resolve: (v: string | null) => void }>(null);
  const [dir, setDir] = useState<any>(null);
  const [name, setName] = useState("");
  useEffect(() => {
    if (inTauri) return;
    setBrowserPicker((opts) => new Promise((resolve) => {
      setReq({ opts, resolve });
      const start = opts.defaultPath && !/\.\w+$/.test(opts.defaultPath) ? opts.defaultPath : get().project?.home;
      setName(opts.defaultPath && /\.\w+$/.test(opts.defaultPath) ? opts.defaultPath.split(/[\\/]/).pop()! : "");
      call("fs.list", { path: start }).then(setDir).catch(() => call("fs.list").then(setDir));
    }));
  }, []);
  if (!req) return null;
  const done = (v: string | null) => { req.resolve(v); setReq(null); };
  const go = (p: string) => call("fs.list", { path: p }).then(setDir).catch((e) => toast(e.message));
  const sep = dir?.path?.includes("\\") ? "\\" : "/";
  return (
    <Dlg title={req.opts.title || "Choose a file"} wide onClose={() => done(null)}>
      <div className="inrow"><input value={dir?.path || ""} onChange={(e) => setDir({ ...dir, path: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); go(dir.path); } }} /><button type="button" className="btn sm" onClick={() => go(dir.parent)}>Up</button></div>
      <div className="multi" style={{ maxHeight: 300, background: "var(--fill)" }}>
        {dir?.items?.map((it: any) => (
          <button type="button" key={it.path} className="row" style={{ minHeight: 32 }} onClick={() => (it.dir ? go(it.path) : req.opts.save ? setName(it.name) : done(it.path))} onDoubleClick={() => !it.dir && done(it.path)}>
            <span className="ty" style={{ background: it.dir ? "#8e8e93" : "#0a84ff", width: 24, height: 16, borderRadius: 4, color: "#fff", fontSize: 8, fontWeight: 700, display: "grid", placeItems: "center" }}>{it.dir ? "DIR" : (it.name.split(".").pop() || "").slice(0, 4).toUpperCase()}</span>
            <span className="nm" style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{it.name}</span>
          </button>
        ))}
      </div>
      {req.opts.save && <label className="f">File name<input value={name} onChange={(e) => setName(e.target.value)} /></label>}
      <div className="acts">
        <button className="btn" onClick={() => done(null)}>Cancel</button>
        {req.opts.directory && <button className="btn pri" onClick={() => done(dir.path)}>Choose this folder</button>}
        {req.opts.save && <button className="btn pri" disabled={!name} onClick={() => done(dir.path.replace(/[\\/]$/, "") + sep + name)}>Save</button>}
        {!req.opts.save && !req.opts.directory && <span className="note" style={{ margin: 0, alignSelf: "center" }}>Click a file to choose it</span>}
      </div>
    </Dlg>
  );
}
