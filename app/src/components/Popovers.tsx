import { useEffect, useState } from "react";
import { layerGroupItem } from "./Groups";
import { RoleBadge } from "./Role";
import { I } from "../icons";
import type { Item } from "./CatalogMenus";
import { selectionItems } from "./Selection";
import { call, inTauri } from "../engine";
import { BASEMAPS, WORLDS, basemapsFor } from "../mapsync";
import { clearSearchPin, goToPlace, type PlaceHit, showUS48, zoomToLayer } from "../mapctl";
import { layoutUndo } from "./Layout";
import { addData, collectData, newProject, openProject, saveProject, setBasemap, setWorld, startGeoref } from "../actions";
import { applyState, bump, get, layerById, set, toast, useStore, openRight } from "../store";

export function ProfilePop() {
  const org = useStore((s) => s.org);
  const theme = useStore((s) => s.theme);
  if (!org) return null;
  const u = org.user || {};
  const initials = u.initials || (u.name ? u.name.split(/\s+/).map((w: string) => w[0]).join("").slice(0, 2).toUpperCase() : "");
  const open = (kind: string) => set({ popover: null, modal: { kind } });
  const team = useStore((s) => s.project?.team);
  const cached = useStore((s) => (s as any).portal);
  const [ps, setPs] = useState<any>(cached || null);
  useEffect(() => { call<any>("portal.status").then((x) => { setPs(x); set({ portal: x } as any); }).catch(() => undefined); }, []);
  const st = cached || ps;
  const inPortal = st?.signed_in;
  const gh = st?.kind === "github";
  const base = gh ? (st?.pages || "").replace(/\/$/, "") : st?.url;
  const go = (hash: string) => { set({ popover: null }); call("portal.open", { link: `${base}/${hash}` }).catch((e) => toast(e.message)); };
  const ROLE: Record<string, string> = { viewer: "Viewer", creator: "Creator", admin: "Administrator" };
  const role = st?.user?.role;
  // GIS Pro Enterprise installed on this computer (setup's "GIS Pro Enterprise" option)
  const [local, setLocal] = useState<{ installed: boolean; running: boolean; url: string } | null>(null);
  useEffect(() => {
    if (!inTauri) return;
    import("@tauri-apps/api/core").then(({ invoke }) => invoke<any>("local_enterprise")).then(setLocal).catch(() => undefined);
  }, []);
  const openLocal = async () => {
    set({ popover: null });
    try { const { invoke } = await import("@tauri-apps/api/core"); await invoke("open_local_enterprise"); toast("Opening GIS Pro Enterprise on this computer…"); }
    catch (e: any) { toast(String(e?.message || e)); }
  };
  return (
    <div className="pop glass" id="prof" onClick={(e) => e.stopPropagation()}>
      <button className="who" onClick={() => open("account")} title="Edit profile">
        <span className="av big">{u.avatar ? <img src={u.avatar} alt="" /> : initials || <I n="user" size={20} />}</span>
        <div style={{ textAlign: "left" }}><b>{u.name || "Your name"}</b><div style={{ color: "var(--mute)", fontSize: 12.5 }}>{(inPortal && role) || u.role ? <RoleBadge role={(inPortal && role) || u.role} /> : "Add a name, picture and role"}</div></div>
      </button>
      <button className="row" onClick={() => open("account")}><I n="user" /><span><b>Edit profile</b><small>Name, picture and role</small></span></button>
      <button className="row" onClick={async () => { set({ popover: null }); const { resetDocks } = await import("../dock"); resetDocks(); }}><I n="side" /><span><b>Reset panel positions</b><small>Dock the toolbar, Contents, side pane and table back in place</small></span></button>
      <button className="row" onClick={() => { set({ popover: null, right: "ai", agentSettings: true }); }}><I n="spark" /><span><b>Agent settings</b><small>Model, MCP connections, what the agent can see</small></span></button>
      <button className="row" onClick={() => { set({ popover: null, right: "ext" }); }}><I n="box" /><span><b>Extensions</b><small>Turn parts of GIS Pro on or off, add toolboxes</small></span></button>
      <div className="row" style={{ cursor: "default" }}><I n={theme === "dark" ? "moon" : "sun"} /><span><b>Appearance</b></span>
        <div className="seg" role="group" aria-label="Appearance" style={{ marginLeft: "auto" }}>
          <button aria-pressed={theme !== "dark"} onClick={() => set({ theme: "light" })}>Light</button>
          <button aria-pressed={theme === "dark"} onClick={() => set({ theme: "dark" })}>Dark</button>
        </div>
      </div>
      <hr />
      <div className="grp">GIS Pro Enterprise</div>
      {inPortal ? (
        <>
          <button className="row" onClick={() => go("#/")} title="Open the portal in your browser"><I n="globe" /><span><b>{st.org || (gh ? st.github_repo : "GIS Pro Enterprise")}</b><small>{gh ? `GitHub Pages site · ${st.github_repo}` : `${st.user?.name} · ${ROLE[role] || role} · ${String(st.url).replace(/^https?:\/\//, "")}`}</small></span><I n="popout" size={13} /></button>
          {role !== "viewer" && <button className="row" onClick={() => open("publish")}><I n="stack" /><span><b>Publish to the portal</b><small>This map as a web map, with hosted layers, for stories and dashboards</small></span></button>}
          <button className="row" onClick={() => go(role !== "viewer" ? "#/content" : "#/gallery")}><I n="mapf" /><span><b>Web maps and apps</b><small>{role !== "viewer" ? "Make stories, dashboards and portfolios from what you publish" : "Maps, stories and dashboards shared with you"}</small></span><I n="popout" size={13} /></button>
          {!gh && <button className="row" onClick={() => go(role === "admin" ? "#/org/members" : "#/account")}><I n="lock" /><span><b>{role === "admin" ? "Accounts and roles" : "Your account"}</b><small>{role === "admin" ? "Add members, set Viewer, Creator or Administrator, reset passwords" : "Name, picture and password on the portal"}</small></span><I n="popout" size={13} /></button>}
        </>
      ) : (
        <button className="row" onClick={() => open("portal")}><I n="lock" /><span><b>Sign in to GIS Pro Enterprise</b><small>Your organization's portal, or a GitHub Pages site: publish, accounts and roles</small></span></button>
      )}
      {/* once signed in to a portal, starting the local one is beside the point */}
      {local?.installed && !inPortal && <button className="row" onClick={openLocal}><I n="stack" /><span><b>GIS Pro Enterprise on this computer</b><small>{local.running ? `Running at ${local.url.replace(/^https?:\/\//, "").replace(/\/$/, "")}` : "Start the local portal: accounts, roles, teams, web maps and apps"}</small></span><I n="popout" size={13} /></button>}
      <button className="row" onClick={() => set({ popover: null, right: "team" })}><I n="people" /><span><b>Share with team</b><small>{team ? `${team.title} · ${team.editing ? "you're editing" : "read-only"}` : inPortal && !gh ? "Publish this project to the portal as a shared project your team can open and edit" : "Share this project with your team, in a shared folder or on the portal"}</small></span></button>
      {inPortal && <button className="row" onClick={async () => { const x = await call<any>("portal.sign_out").catch(() => null); if (x) { setPs(x); set({ portal: x } as any); } toast("Signed out of GIS Pro Enterprise"); }}><I n="x" /><span><b>Sign out</b><small>{gh ? "Forget the GitHub token" : "End this portal sign-in on this computer"}</small></span></button>}
      <p className="note" style={{ padding: "0 8px 4px" }}>GIS Pro is open source. Nothing leaves this computer until you publish or share with a team.</p>
    </div>
  );
}

export function BasemapPop() {
  const cur = useStore((s) => s.project?.basemap || "auto");
  const world = useStore((s) => (s.project as any)?.world || "Earth");
  const worldsOn = useStore((s) => !(s.org as any)?.extensions?.disabled?.includes("worlds"));
  const list = basemapsFor(world);
  return (
    <div className="pop glass" id="bm" onClick={(e) => e.stopPropagation()}>
      {(worldsOn || world !== "Earth") && (
        <>
          <div className="grp">World</div>
          <div className="worlds">
            {WORLDS.map((w) => (
              <button key={w} aria-pressed={world === w} onClick={() => setWorld(w)} title={w}>
                <span className="orb" style={{ background: w === "Earth" ? "radial-gradient(circle at 35% 35%,#7cc0f0,#1d5d8f 70%)" : BASEMAPS[basemapsFor(w).find(([k]) => k !== "none")?.[0] || "none"]?.thumb || "radial-gradient(circle at 35% 35%,#8a8a8a,#222 140%)" }} />
                <small>{w}</small>
              </button>
            ))}
          </div>
        </>
      )}
      <div className="grp">Basemap</div>
      <div className="bms">
        {list.map(([k, b]) => (
          <button key={k} aria-pressed={cur === k} onClick={() => setBasemap(k)}><span style={{ background: b.thumb }} /><b>{b.name}</b></button>
        ))}
      </div>
      <p className="note" style={{ padding: "0 8px 4px" }}>{world === "Earth" ? "Online basemaps need a network connection. None works offline." : `Maps of ${world} use its own coordinate system and radius, so measurements are in real ${world} distances. Tiles you've seen are kept for offline use.`}</p>
    </div>
  );
}

export function ProjectMenu() {
  const p = useStore((s) => s.project);
  const [recent, setRecent] = useState<any[]>([]);
  useEffect(() => { call<any[]>("project.recent").then(setRecent).catch(() => setRecent([])); }, []);
  const close = () => set({ popover: null });
  const fileName = p?.path ? p.path.split(/[\\/]/).pop() : "Not saved yet";
  async function pkg() {
    close();
    try { const r = await call<any>("project.package"); toast(`Packaged to ${r.path.split(/[\\/]/).pop()} · ${r.size_mb ?? ""} MB`); } catch (e: any) { toast(e.message); }
  }
  async function template() {
    close();
    const { pickFile } = await import("../engine");
    const path = await pickFile({ title: "Save template as", save: true, filters: [{ name: "GIS Pro project", extensions: ["gispro"] }] });
    if (!path) return;
    try { await call("project.template", { path: /\.gispro$/i.test(path) ? path : path + ".gispro" }); toast("Saved as a project template"); } catch (e: any) { toast(e.message); }
  }
  return (
    <div className="pop glass" id="projm" onClick={(e) => e.stopPropagation()}>
      <div className="grp">{fileName}</div>
      <button className="row" onClick={() => { close(); saveProject(); }}><I n="save" /><span><b>Save</b></span><span className="kbd">Ctrl S</span></button>
      <button className="row" onClick={() => { close(); saveProject(true); }}><I n="save" /><span><b>Save as</b><small>New name or folder</small></span></button>
      <button className="row" onClick={pkg}><I n="box" /><span><b>Package project</b><small>The project folder and all its data in one .gisprox file</small></span></button>
      <button className="row" onClick={() => { close(); collectData(); }}><I n="folder" /><span><b>Collect data into project folder</b><small>Copy data from elsewhere into the folder, for offline use</small></span></button>
      <button className="row" onClick={template}><I n="stack" /><span><b>Save as template</b></span></button>
      <hr />
      <button className="row" onClick={() => { close(); newProject(); }}><I n="plus" /><span><b>New project</b></span><span className="kbd">Ctrl N</span></button>
      <button className="row" onClick={() => { close(); openProject(); }}><I n="folder" /><span><b>Open project</b></span><span className="kbd">Ctrl O</span></button>
      <button className="row" onClick={() => { close(); set({ modal: { kind: "settings" } }); }}><I n="folder" /><span><b>Project settings</b><small>Name, coordinate reference system, default GeoPackage</small></span></button>
      {recent.length > 0 && <div className="grp">Recent</div>}
      {recent.slice(0, 6).map((r) => (
        <button key={r.path} className="row" onClick={() => { close(); openProject(r.path); }}><span><b>{r.name}</b><small>{r.opened ? new Date(r.opened).toLocaleDateString() : r.path}</small></span></button>
      ))}
    </div>
  );
}

export function ContextMenu() {
  const m = useStore((s) => s.ctxMenu);
  if (!m) return null;
  const close = () => set({ ctxMenu: null });
  const l = m.layer ? layerById(m.layer) : null;
  const cat = m.catalog;
  const isTable = (t: string) => ["polygon", "line", "point", "table"].includes(t);
  let items: [string, () => void, boolean?][] = [];
  let menu: Item[] | null = m.items || null;
  if (l) {
    const st = l.style || {};
    const restyle = (patch: any) => async () => { try { await call("layer.update", { id: l.id, style: { ...st, ...patch } }); applyState(await call("project.state")); } catch (e: any) { toast(e.message); } };
    type It = [string, () => void, boolean?];
    const shapes = l.kind === "vector" && !!l.geometry;
    const byType: It[] = l.geometry === "point"
      ? [[st.type === "heatmap" ? "Show as points" : "Show as heat map", restyle({ type: st.type === "heatmap" ? "single" : "heatmap" })], [st.type === "cluster" ? "Stop clustering" : "Cluster points", restyle({ type: st.type === "cluster" ? "single" : "cluster" })]]
      : l.geometry === "line"
        ? [[st.arrows ? "Hide direction arrows" : "Show direction arrows", restyle({ arrows: !st.arrows })]]
        : l.geometry === "polygon"
          ? [[st.no_fill ? "Fill polygons" : "Outline only", restyle({ no_fill: !st.no_fill })]]
          : l.kind === "raster" && st.type !== "rgb"
            ? [[st.hillshade ? "Turn hillshade off" : "Blend with hillshade", restyle({ hillshade: !st.hillshade })]]
            : [];
    // grouped the way people work: look at it, change how it draws, work with its data, arrange, share, remove
    const sep: It = ["__sep", () => undefined];
    items = [
      ...(l.kind !== "vector" || shapes ? [["Zoom to layer", () => zoomToLayer(l.id)] as It] : []),
      ...(l.kind === "vector" ? [["Open attribute table", () => set({ sheet: { layer: l.id } })] as It] : []),
      sep,
      ...(shapes || l.kind === "raster" ? [["Symbology", () => set({ modal: { kind: "symbology", data: l.id } })] as It] : []),
      ...(shapes ? [["Labels", () => set({ modal: { kind: "labels", data: l.id } })] as It] : []),
      ...(l.kind === "vector" ? [["Definition query", () => set({ modal: { kind: "definition", data: l.id } })] as It] : []),
      ...byType,
      sep,
      ...(l.kind === "vector" ? [["__selection", () => undefined] as It] : []),
      ...(shapes ? [["Create features", () => import("./EditPane").then((m) => m.startCreatingIn(l.id))] as It] : []),
      ...(l.kind === "image" ? [["Georeference", () => startGeoref(l.id)] as It] : []),
      ...(l.kind === "vector" ? [["__joins", () => undefined] as It] : []),
      ...(shapes || l.kind === "raster" || l.kind === "image" ? [["__geoai", () => undefined] as It] : []),
      sep,
      ["__order", () => undefined],
      ["__group", () => undefined],
      sep,
      ...(shapes || l.kind === "raster" ? [["Share as hosted layer", () => set({ modal: { kind: "publish", data: { layer: l.id } } })] as It] : []),
      ["Properties", () => set({ modal: { kind: "properties", data: l.id } })],
      sep,
      ["Remove from map", async () => {
        try { const st = await call<any>("layer.remove", { id: l.id }); applyState(st); toast(`Removed ${l.name}. Undo brings it back.`); if (get().sheet?.layer === l.id) set({ sheet: null }); } catch (e: any) { toast(e.message); }
      }, true],
    ];
  } else if (cat) {
    const onMap = () => get().project?.layers.find((x) => x.source === cat.path && (x.layer || null) === (cat.layer || null));
    items = [
      ...(cat.addable ? [["Add to map", () => addData(cat.path, cat.layer)] as [string, () => void]] : []),
      ...(isTable(cat.type) ? [["Open attribute table", async () => {
        let lyr = onMap();
        if (!lyr) { const added = await addData(cat.path, cat.layer); lyr = added?.[0]; }
        if (lyr) set({ sheet: { layer: lyr.id } });
      }] as [string, () => void]] : []),
      ["__sep", () => undefined],
      ["Properties", () => set({ modal: { kind: "describe", data: cat.id } })],
    ];
  }
  const special: Record<string, (id: string) => Item> = { __order: orderItem, __selection: (id) => ({ label: "Selection", sub: selectionItems(id) }), __joins: joinItems, __geoai: geoaiItems, __group: (id) => layerGroupItem(layerById(id)!) };
  if (!menu) menu = items.map(([label, fn, danger]) => (label === "__sep" ? { label: "", sep: true } : special[label] && m.layer ? special[label](m.layer) : { label, fn, danger }))
    // no separator first, last or twice in a row
    .filter((it, i, a) => !it.sep || (i > 0 && i < a.length - 1 && !a[i - 1].sep));
  const rows = menu.filter((it) => !it.sep).length;
  const x = Math.min(m.x, innerWidth - 240), y = Math.max(8, Math.min(m.y, innerHeight - rows * 34 - 20));
  return (
    <div className="pop glass" id="ctx" role="menu" style={{ left: x, top: y }} onClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.preventDefault()}
      ref={(el) => {
        // keep the whole menu on screen, measured once it has drawn
        if (!el) return;
        const r = el.getBoundingClientRect();
        if (r.bottom > innerHeight - 8) el.style.top = `${Math.max(8, innerHeight - 8 - r.height)}px`;
      }}>
      <MenuRows items={menu} close={close} />
    </div>
  );
}

// joins and GeoAI on a layer: open the tool with this layer already filled in
const tool = (name: string, values: Record<string, any>) => () => import("./ToolDialog").then((m) => m.openToolByName(name, values));

function joinItems(id: string): Item {
  const l = layerById(id);
  const poly = l?.geometry === "polygon", spatial = !!l?.geometry;
  return { label: "Joins", sub: [
    { label: "Join attributes from a table…", fn: tool("join_field", { target: id }), hint: "Match a key field to a table or layer and attach its fields" },
    ...(spatial ? [
      { label: "Spatial join…", fn: tool("spatial_join", { target: id }), hint: "Attach the attributes of features this layer touches, contains or is near" },
      { label: "Join to nearest (Near)…", fn: tool("near", { input: id }) },
      ...(poly ? [{ label: "Summarize within…", fn: tool("summarize_within", { polygons: id }), hint: "Count and total the features inside each polygon" }] : []),
      { label: "Intersect…", fn: tool("intersect", { input: id }) },
      { label: "Union…", fn: tool("union", { input: id }) },
    ] : []),
  ] };
}

function geoaiItems(id: string): Item {
  const l = layerById(id);
  if (l?.kind === "raster" || l?.kind === "image") return { label: "Classify (GeoAI)", sub: [
    { label: "Supervised classification…", fn: tool("supervised_classification", { input: id }), hint: "From training polygons or points that name each class" },
    { label: "Unsupervised classification…", fn: tool("classify_pixels", { input: id }), hint: "k-means, ISO cluster or a Gaussian mixture, no training data" },
    { label: "Segment image…", fn: tool("segment_image", { input: id }) },
    { label: "Principal components…", fn: tool("principal_components", { input: id }) },
    { label: "Accuracy assessment…", fn: tool("accuracy_assessment", { classified: id }) },
  ] };
  return { label: "Classify (GeoAI)", sub: [
    { label: "Forest-based classification and regression…", fn: tool("classify_features", { input: id }), hint: "Predict a field from other fields" },
    { label: "Multivariate clustering…", fn: tool("cluster_features", { input: id }), hint: "Group features with similar values" },
    ...(l?.geometry === "point" ? [{ label: "Density-based clustering…", fn: tool("density_clustering", { input: id }) }] : []),
    { label: "Find outliers…", fn: tool("detect_outliers", { input: id }) },
    { label: "Train a raster classifier with these features…", fn: tool("supervised_classification", { training: id }) },
  ] };
}

function orderItem(id: string): Item {
  const all = (get().project?.layers || []);
  const grp = all.find((l) => l.id === id)?.group;
  // a layer in a group moves among the group's layers; the group itself moves by dragging its header
  const ids = all.filter((l) => !grp || l.group === grp).map((l) => l.id);
  const i = ids.indexOf(id), n = ids.length;
  const to = (j: number) => () => {
    const o = ids.filter((x) => x !== id); o.splice(j, 0, id);
    const full = grp ? (() => { const out: string[] = []; let put = false; for (const l of all) { if (l.group === grp) { if (!put) { out.push(...o); put = true; } } else out.push(l.id); } return out; })() : o;
    import("./LeftPane").then((m) => m.reorderLayers(full));
  };
  return { label: "Drawing order", sub: [
    { label: "Bring to front", fn: to(0), disabled: i === 0 },
    { label: "Bring forward", fn: to(Math.max(0, i - 1)), disabled: i === 0 },
    { label: "Send backward", fn: to(Math.min(n - 1, i + 1)), disabled: i === n - 1 },
    { label: "Send to back", fn: to(n - 1), disabled: i === n - 1 },
  ] };
}

function MenuRows({ items, close }: { items: Item[]; close: () => void }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <>
      {items.map((it, i) => it.sep ? <div key={i} className="msep" role="separator" /> : (
        <div key={i} className="mitem" onMouseEnter={() => setOpen(it.sub ? i : null)}>
          <button className="row" role="menuitem" aria-haspopup={it.sub ? "menu" : undefined} aria-expanded={it.sub ? open === i : undefined} disabled={it.disabled} title={it.hint}
            style={it.danger ? { color: "var(--red)" } : undefined}
            onClick={() => { if (it.sub) { setOpen(open === i ? null : i); return; } close(); it.fn?.(); }}>
            <span><b>{it.label}</b></span>{it.sub && <span className="chev" aria-hidden>›</span>}
          </button>
          {it.sub && open === i && <SubMenu items={it.sub} close={close} />}
        </div>
      ))}
    </>
  );
}

function SubMenu({ items, close }: { items: Item[]; close: () => void }) {
  const [side, setSide] = useState<{ left: boolean; dy: number }>({ left: false, dy: 0 });
  return (
    <div className={`pop glass submenu${side.left ? " left" : ""}`} role="menu" style={{ top: side.dy }}
      ref={(el) => {
        if (!el) return;
        const r = el.getBoundingClientRect();
        const left = r.right > innerWidth - 4 && !side.left;
        const dy = r.bottom > innerHeight - 8 ? Math.min(0, innerHeight - 8 - r.bottom + side.dy) : side.dy;
        if (left !== side.left && left || dy !== side.dy) setSide({ left: side.left || left, dy });
      }}>
      <MenuRows items={items} close={close} />
    </div>
  );
}

export function useGlobalKeys() {
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      const typing = /INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement)?.tagName);
      if (e.ctrlKey || e.metaKey) {
        if (k === "s") { e.preventDefault(); saveProject(e.shiftKey); }
        else if (k === "o") { e.preventDefault(); openProject(); }
        else if (k === "n") { e.preventDefault(); newProject(); }
        else if (k === "f" && get().view === "map") { e.preventDefault(); set({ popover: "search", ctxMenu: null }); }
        else if (k === "k") { e.preventDefault(); set({ right: "ai", agentSettings: false }); setTimeout(() => document.getElementById("askq")?.focus(), 50); }
        else if (!typing && (k === "z" || k === "y")) {
          e.preventDefault();
          const redo = k === "y" || e.shiftKey;
          if (get().view === "layout") { layoutUndo(redo); return; }
          call<any>(redo ? "redo" : "undo").then((r) => { applyState(r.state); bump("all"); toast(r.undone || r.redone ? `${redo ? "Redid" : "Undid"} ${r.undone || r.redone}` : "Nothing to undo"); }).catch((er) => toast(er.message));
        }
        return;
      }
      if (typing) return;
      if (k === "escape") set({ popover: null, ctxMenu: null, pick: null, mapTool: "select" });
      else if (k === "s") set({ mapTool: "select" });
      else if (k === "m") set({ mapTool: "measure" });
      else if (k === "e") { set({ mapTool: "edit" }); openRight("edit"); }
    };
    addEventListener("keydown", h);
    return () => removeEventListener("keydown", h);
  }, []);
}

type Place = PlaceHit & { name: string; detail: string };
type BBox = [number, number, number, number];
const ringBox = (r: number[][]): BBox => r.reduce<BBox>((b, [x, y]) => [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)], [Infinity, Infinity, -Infinity, -Infinity] as BBox);
function inRing(r: number[][], x: number, y: number) {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
/** Bounds of the main part of a place: the polygon holding its center, so overseas islands don't widen the view. */
function mainPartBounds(g: any, x: number, y: number): BBox | undefined {
  if (!g || (g.type !== "Polygon" && g.type !== "MultiPolygon")) return undefined;
  const polys: number[][][] = g.type === "Polygon" ? [g.coordinates[0]] : g.coordinates.map((p: any) => p[0]);
  if (polys.length === 1) return ringBox(polys[0]);
  const hit = polys.find((r) => inRing(r, x, y));
  const area = (b: BBox) => (b[2] - b[0]) * (b[3] - b[1]);
  return ringBox(hit ?? polys.reduce((a, r) => (area(ringBox(r)) > area(ringBox(a)) ? r : a)));
}
const KIND_LABEL: Record<string, string> = { country: "Country", state: "State", province: "Province", region: "Region", county: "County", city: "City", town: "Town", village: "Village", municipality: "City", suburb: "Neighborhood", neighbourhood: "Neighborhood", road: "Street", postcode: "Postal code" };
/** "38.58, -121.49" or "-121.49 38.58"; latitude first unless it can't be. */
function parseCoords(q: string): Place | null {
  const m = q.trim().match(/^(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)$/);
  if (!m) return null;
  let a = +m[1], b = +m[2];
  if (Math.abs(a) > 90 && Math.abs(b) <= 90) [a, b] = [b, a];
  if (Math.abs(a) > 90 || Math.abs(b) > 180) return null;
  return { name: `${a.toFixed(5)}, ${b.toFixed(5)}`, detail: "Latitude, longitude", lat: a, lng: b };
}

export function SearchPop() {
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<Place[] | null>(null);
  const [err, setErr] = useState("");
  const go = (p: Place) => { goToPlace(p); set({ popover: null }); };
  async function search() {
    const text = q.trim();
    if (!text) return;
    const c = parseCoords(text);
    if (c) { go(c); return; }
    setBusy(true); setErr(""); setRes(null);
    try {
      const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&polygon_geojson=1&polygon_threshold=0.01&limit=8&q=${encodeURIComponent(text)}`, { headers: { Accept: "application/json" } });
      if (!r.ok) throw new Error(`Search service answered ${r.status}`);
      const j: any[] = await r.json();
      const places = j.map((x) => {
        const parts = String(x.display_name || "").split(", ");
        const kind = String(x.addresstype || x.type || "");
        const bb = (x.boundingbox || []).map(Number);
        const bbox = mainPartBounds(x.geojson, +x.lon, +x.lat) ?? (bb.length === 4 && bb.every(isFinite) ? [bb[2], bb[0], bb[3], bb[1]] as [number, number, number, number] : undefined);
        const detail = [KIND_LABEL[kind], parts.slice(1).join(", ")].filter(Boolean).join(" · ");
        return { name: x.name || parts[0], detail, lng: +x.lon, lat: +x.lat, kind: kind || "place", bbox, country: x.address?.country_code };
      });
      setRes(places);
      if (places.length === 1) go(places[0]);
    } catch (e: any) { setErr(e.message?.includes("fetch") ? "Can't reach the place search. Check the internet connection." : e.message); }
    finally { setBusy(false); }
  }
  return (
    <div className="pop glass" id="srch" onClick={(e) => e.stopPropagation()}>
      <form className="srchf" onSubmit={(e) => { e.preventDefault(); search(); }}>
        <I n="search" size={16} />
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Place, address or lat, long" aria-label="Search places" />
        <button type="submit" className="btn sm" disabled={busy || !q.trim()}>{busy ? "Searching" : "Go"}</button>
      </form>
      <small className="srchn">Countries, states and cities are zoomed to fit. Coordinates keep the zoom you have.</small>
      {err && <div className="srchn err">{err}</div>}
      {res && res.length === 0 && <div className="srchn">No places found for "{q}".</div>}
      {res?.map((p, i) => (
        <button key={i} className="row" onClick={() => go(p)}><I n="loc" /><span><b>{p.name}</b><small>{p.detail}</small></span></button>
      ))}
      <hr />
      <button className="row" onClick={() => { clearSearchPin(); showUS48(true); set({ popover: null }); }}><I n="globe" /><span><b>Lower 48 United States</b><small>Zoom out to the whole country</small></span></button>
      <button className="row" onClick={() => { clearSearchPin(); set({ popover: null }); }}><I n="x" /><span><b>Clear the search pin</b></span></button>
    </div>
  );
}
