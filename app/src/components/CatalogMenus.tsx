// Right-click menus for every kind of Catalog item, and the dialogs they open:
// new feature table / table / feature dataset (file geodatabases), database connections (PostGIS, SQL Server, SpatiaLite, any GDAL
// connection string) and export to any format GDAL/OGR can write.
import { useEffect, useMemo, useState } from "react";
import { call, pickFile } from "../engine";
import { addData } from "../actions";
import { applyState, get, set, toast, useStore } from "../store";
import { catalogRef } from "./LeftPane";
import { openToolByName } from "./ToolDialog";
import { Dlg } from "./Modals";
import { CrsSelect } from "./CrsPicker";

export type Item = { label: string; fn?: () => void; sub?: Item[]; danger?: boolean; sep?: boolean; disabled?: boolean; hint?: string };
export type CatNode = { id: string; name: string; type: string; root?: string; children?: boolean; service?: string; listed?: boolean };

const close = () => set({ modal: null });
const layerName = (id: string) => get().project?.layers.find((l) => l.id === id)?.name || id;
const sep: Item = { label: "", sep: true };
export const isDefault = (p: string) => !!p && (get().project?.default_gdb || "").toLowerCase() === p.toLowerCase();
const isFc = (t: string) => ["polygon", "line", "point", "table", "vector"].includes(t);
const isDb = (id: string) => /^(PG|MSSQL):/.test(id);
const join = (a: string, b: string) => `${a.replace(/[\\/]+$/, "")}\\${b}`;

let driverCache: Promise<any> | null = null;
export const drivers = () => (driverCache ??= call<any>("catalog.drivers"));

async function act(label: string, fn: () => Promise<any>, reload = true) {
  try {
    const r = await fn();
    if (r?.state) applyState(r.state);
    if (reload) catalogRef.reload();
    if (label) toast(label);
    return r;
  } catch (e: any) { toast(e.message); }
}

function ask(title: string, value = ""): string | null {
  const v = window.prompt(title, value);
  return v && v.trim() ? v.trim() : null;
}

async function copy(text: string) {
  try { await navigator.clipboard.writeText(text); toast("Copied"); } catch { window.prompt("Copy this", text); }
}

const newIn = (parent: string, kind: "folder" | "gdb" | "gpkg" | "sqlite", label: string) => () => {
  const name = ask(`Name of the new ${label}`, kind === "folder" ? "New folder" : kind === "gdb" ? "New.gdb" : kind === "gpkg" ? "new.gpkg" : "new.sqlite");
  if (name) act(`Created ${name}`, () => call("catalog.create", { kind, parent, name }));
};

const dbMenu = (): Item[] => [
  { label: "PostgreSQL / PostGIS…", fn: () => set({ modal: { kind: "dbconn", data: { engine: "postgis" } } }) },
  { label: "SQL Server…", fn: () => set({ modal: { kind: "dbconn", data: { engine: "mssql" } } }) },
  { label: "SpatiaLite or SQLite…", fn: () => set({ modal: { kind: "dbconn", data: { engine: "sqlite" } } }) },
  { label: "Other GDAL connection…", fn: () => set({ modal: { kind: "dbconn", data: { engine: "other" } } }) },
];
// ---------------------------------------------------------------- file databases (listed under Databases)
const FILE_DB: Record<"gpkg" | "gdb" | "sqlite", { label: string; ext: string; dflt: string }> = {
  gpkg: { label: "GeoPackage", ext: "gpkg", dflt: "new.gpkg" },
  gdb: { label: "File geodatabase", ext: "gdb", dflt: "New.gdb" },
  sqlite: { label: "SpatiaLite database", ext: "sqlite", dflt: "new.sqlite" },
};
/** Make a GeoPackage, file geodatabase or SpatiaLite database where the user chooses (the project folder to start). */
export async function newFileDb(kind: "gpkg" | "gdb" | "sqlite", dir?: string) {
  const k = FILE_DB[kind], home = dir || get().project?.home || "";
  const f = await pickFile({ title: `New ${k.label.toLowerCase()}`, save: true, defaultPath: home ? join(home, k.dflt) : k.dflt, filters: [{ name: k.label, extensions: [k.ext] }] });
  if (!f) return;
  const parts = f.replace(/[\\/]+$/, "").split(/[\\/]/), name = parts.pop() || k.dflt;
  act(`Created ${name}. It's under Databases.`, () => call("catalog.create", { kind, parent: parts.join("\\"), name }));
}
/** List an existing GeoPackage, file geodatabase or SpatiaLite database under Databases. */
export async function addFileDb() {
  const f = await pickFile({ title: "Add a GeoPackage, file geodatabase or SpatiaLite database", filters: [{ name: "File databases", extensions: ["gpkg", "sqlite", "db", "gdbtable", "gdb"] }] });
  if (!f) return;
  // a file geodatabase is a folder: picking any file inside it (or its .gdb folder) adds the geodatabase
  const gdb = f.match(/^(.*?\.gdb)(?:[\\/]|$)/i);
  act("Added to Databases", () => call("catalog.add_file_database", { path: gdb ? gdb[1] : f }));
}
export const openDbConnection = (engine = "postgis") => set({ modal: { kind: "dbconn", data: { engine } } });
const fileDbMenu = (): Item[] => [
  { label: "GeoPackage…", fn: () => newFileDb("gpkg") },
  { label: "File geodatabase…", fn: () => newFileDb("gdb") },
  { label: "SpatiaLite database…", fn: () => newFileDb("sqlite") },
];
const serverMenu = (): Item[] => [
  { label: "ArcGIS REST service…", fn: () => set({ modal: { kind: "add", data: { tab: "rest" } } }) },
  { label: "WFS or OGC API…", fn: () => set({ modal: { kind: "add", data: { tab: "server" } } }) },
  { label: "Tile service (XYZ)…", fn: () => set({ modal: { kind: "add", data: { tab: "tiles" } } }) },
];
const pathItems = (n: CatNode, root: boolean): Item[] => [
  { label: "Open in File Explorer", fn: () => act("", () => call("catalog.reveal", { path: n.id.split("|")[0].split("#")[0] }), false) },
  { label: "Copy path", fn: () => copy(n.id.split("#")[0]) },
  ...(root ? [] : [sep,
    { label: "Rename…", fn: () => { const v = ask(`Rename ${n.name}`, n.name); if (v && v !== n.name) act(`Renamed to ${v}`, () => call("catalog.rename", { ref: n.id, name: v })); } },
    { label: "Delete", danger: true, fn: () => deleteItem(n) }]),
];

function deleteItem(n: CatNode) {
  const inside = n.id.includes("|");
  const msg = inside
    ? `Delete ${n.name} from ${n.id.split("|")[0].split(/[\\/]/).pop()}? This can't be undone.`
    : `Move ${n.name} to the Recycle Bin?`;
  if (!window.confirm(msg)) return;
  act(inside ? `Deleted ${n.name}` : `${n.name} is in the Recycle Bin`, () => call("catalog.delete", { ref: n.id }));
}

const importMenu = (workspace: string): Item[] => {
  const layers = (get().project?.layers || []).filter((l) => l.kind === "vector");
  return [
    { label: "From a file…", fn: async () => {
      const f = await pickFile({ title: "Import into this workspace", filters: [{ name: "Vector data", extensions: ["gpkg", "shp", "geojson", "json", "fgb", "csv", "kml", "gpx", "parquet", "sqlite", "dxf", "gml", "tab"] }] });
      if (f) act("Imported", () => call("catalog.import", { workspace, refs: [f] }));
    } },
    ...(layers.length ? [{ label: "From a map layer", sub: layers.slice(0, 30).map((l) => ({ label: l.name, fn: () => act(`Imported ${l.name}`, () => call("catalog.import", { workspace, refs: [l.layer ? `${l.source}|${l.layer}` : l.source] })) })) }] : []),
  ];
};

const newFc = (workspace: string, extra: any = {}) => () => set({ modal: { kind: "newfc", data: { workspace, ...extra } } });

/** The menu for a Catalog item. */
export function catalogMenu(n: CatNode, activate: (n: CatNode) => void): Item[] {
  const t = n.type;
  const home = get().project?.home || "";
  const refresh: Item = { label: "Refresh", fn: () => catalogRef.reload(n.id) };
  const props: Item = { label: "Properties", fn: () => set({ modal: { kind: "describe", data: n.id } }) };
  if (n.id === "project:maps") return [{ label: "New map…", fn: async () => (await import("../projmaps")).newMap() }, refresh];
  if (n.id === "project:layouts") return [{ label: "New layout…", fn: async () => (await import("../projmaps")).newLayout() }, refresh];
  if (n.id === "project:pipelines") return [
    { label: "New pipeline…", fn: async () => (await import("./PipelinesPane")).openPipeline({ name: "", steps: [], schedule: { kind: "off" }, enabled: true, replace: true }) },
    { label: "Open the Pipelines pane", fn: async () => (await import("./PipelinesPane")).openPipeline() },
    refresh,
  ];
  if (n.id.startsWith("pipeline:")) {
    const id = n.id.slice(9);
    const pp = () => import("./PipelinesPane");
    return [
      { label: "Open", fn: async () => (await pp()).openPipeline(null, id) },
      { label: "Run now", fn: async () => { try { const r = await call<any>("pipelines.run", { id }); if (r.state) applyState(r.state); toast(r.log.ok ? `${n.name} finished in ${r.log.seconds} s` : r.log.error); } catch (e: any) { toast(e.message); } } },
      { label: "Delete", danger: true, fn: async () => { if (!confirm(`Delete the pipeline ${n.name}? Its layers stay on the map.`)) return; try { await call("pipelines.delete", { id }); const st = await call<any>("project.state"); applyState(st); } catch (e: any) { toast(e.message); } } },
    ];
  }
  if (n.id.startsWith("map:")) {
    const id = n.id.slice(4);
    const pm = () => import("../projmaps");
    return [
      { label: "Open", fn: async () => (await pm()).openMap(id) },
      { label: "New layout of this map", fn: async () => { const m = await pm(); if (!(n as any).open) await m.openMap(id); m.newLayout(); } },
      sep,
      { label: "Rename…", fn: async () => (await pm()).renameMap(id) },
      { label: "Duplicate…", fn: async () => (await pm()).newMap(id) },
      { label: "Delete", danger: true, fn: async () => (await pm()).removeMap(id) },
    ];
  }
  if (n.id.startsWith("layout:")) {
    const id = n.id.slice(7);
    const pm = () => import("../projmaps");
    return [
      { label: "Open", fn: async () => (await pm()).openLayout(id) },
      sep,
      { label: "Rename…", fn: async () => (await pm()).renameLayout(id) },
      { label: "Duplicate…", fn: async () => (await pm()).newLayout(id) },
      { label: "Delete", danger: true, fn: async () => (await pm()).removeLayout(id) },
    ];
  }
  if (n.id === "connections:folders") return [{ label: "Add folder connection…", fn: async () => { const f = await pickFile({ title: "Add a folder to the catalog", directory: true }); if (f) act("Folder added", () => call("catalog.add_folder", { path: f })); } }, refresh];
  if (n.id === "connections:databases") return [
    { label: "New", sub: fileDbMenu() },
    { label: "Add existing…", hint: "A GeoPackage, file geodatabase or SpatiaLite database already on disk", fn: addFileDb },
    { label: "Add database connection", sub: dbMenu() },
    refresh,
  ];
  if (n.id === "connections:servers") return [{ label: "Add server connection", sub: serverMenu() }, refresh];
  if (t === "folder" && (n.root === "toolboxes" || n.root === "styles" || n.root === "locators")) return [
    ...(n.root === "toolboxes" ? [{ label: "Load toolbox…", fn: () => openToolbox(n.id) }] : []),
    ...(n.root === "locators" ? [{ label: "Geocode addresses…", fn: () => openToolByName("geocode", {}) }] : []),
    refresh, sep, ...pathItems(n, true),
  ];
  if (t === "folder") {
    const root = !!n.root;
    const isFolderRoot = n.root === "folder";
    return [
      { label: "New", sub: [
        { label: "Folder", fn: newIn(n.id, "folder", "folder") },
        { label: "GeoPackage", fn: newIn(n.id, "gpkg", "GeoPackage") },
        { label: "File geodatabase", fn: newIn(n.id, "gdb", "file geodatabase") },
        { label: "SpatiaLite database", fn: newIn(n.id, "sqlite", "SpatiaLite database") },
        sep,
        { label: "Shapefile…", fn: newFc(n.id, { driver: "ESRI Shapefile" }) },
        { label: "GeoJSON…", fn: newFc(n.id, { driver: "GeoJSON" }) },
        { label: "FlatGeobuf…", fn: newFc(n.id, { driver: "FlatGeobuf" }) },
        { label: "Other format…", fn: newFc(n.id, { driver: "" }), hint: "Any format GDAL/OGR can write" },
      ] },
      refresh, sep,
      ...pathItems(n, root),
      ...(isFolderRoot && n.id !== home ? [sep, { label: "Remove folder connection", fn: () => act("Removed the folder connection", () => call("catalog.remove_connection", { id: n.id })) }] : []),
      sep, props,
    ];
  }
  if (t === "gdb" || t === "gpkg" || t === "sqlite") return [
    { label: "New", sub: [
      { label: "Feature table…", fn: newFc(n.id) },
      { label: "Table…", fn: newFc(n.id, { geometry: "table" }) },
      ...(t === "gdb" ? [{ label: "Feature dataset…", fn: newFc(n.id, { dataset: true }) }] : []),
      ...(t !== "sqlite" ? [{ label: "Attribute domain…", fn: () => openToolByName("add_attribute_domain", { workspace: n.id }) }] : []),
    ] },
    { label: "Import", sub: importMenu(n.id) },
    ...(t !== "sqlite" ? [isDefault(n.id)
      ? { label: "Default for results ✓", hint: "Tool results and new layers go here. Choose to go back to the project's results.gpkg", fn: () => act("Tool results go to results.gpkg again", () => call("project.set_default_gdb", { path: null })) }
      : { label: "Make default for results", hint: "Tool results and new layers go here", fn: () => act(`${n.name} is where results go now`, () => call("project.set_default_gdb", { path: n.id })) }] : []),
    refresh, sep, ...pathItems(n, false),
    ...(n.listed ? [{ label: "Remove from Databases", hint: "The file stays where it is", fn: () => act("Removed from Databases", () => call("catalog.remove_connection", { id: n.id })) }] : []),
    sep, props,
  ];
  if (t === "fds") {
    const [gdb, ds] = n.id.split("#");
    return [{ label: "New feature table…", fn: newFc(gdb, { feature_dataset: ds }) }, { label: "Import", sub: importMenu(gdb) }, refresh];
  }
  if (t === "db") return [
    { label: "New", sub: [{ label: "Feature table…", fn: newFc(n.id) }, { label: "Table…", fn: newFc(n.id, { geometry: "table" }) }] },
    { label: "Import", sub: importMenu(n.id) },
    refresh, sep,
    { label: "Copy connection string", fn: () => copy(n.id) },
    { label: "Remove connection", fn: () => act("Removed the connection", () => call("catalog.remove_connection", { id: n.id })) },
  ];
  if (t === "srv") return [
    { label: "Add to map", fn: () => addData(n.id, null, n.name) },
    { label: "Copy URL", fn: () => copy(n.id) },
    { label: "Remove connection", fn: () => act("Removed the connection", () => call("catalog.remove_connection", { id: n.id })) },
  ];
  const [path, layer] = n.id.split("|");
  const onMap = () => get().project?.layers.find((x) => x.source === path && (x.layer || null) === (layer || null));
  const inDb = isDb(n.id);
  if (isFc(t)) {
    const fmt = (label: string, driver: string) => ({ label, fn: () => set({ modal: { kind: "export", data: { ref: n.id, name: layer || n.name.replace(/\.[^.]+$/, ""), driver, kind: "vector" } } }) });
    return [
      { label: onMap() ? "Show on map" : "Add to map", fn: () => activate(n) },
      { label: "Open attribute table", fn: async () => { let l = onMap(); if (!l) l = (await addData(path, layer))?.[0]; if (l) set({ sheet: { layer: l.id } }); } },
      ...(t !== "table" ? [sep, { label: "Create features", fn: async () => {
        let l = onMap();
        if (!l) l = (await addData(path, layer))?.[0];
        if (l) (await import("./EditPane")).startCreatingIn(l.id);
      } }] : []),
      sep,
      { label: "Export", sub: [fmt("GeoPackage…", "GPKG"), fmt("File geodatabase…", "OpenFileGDB"), fmt("Shapefile…", "ESRI Shapefile"), fmt("GeoJSON…", "GeoJSON"),
        fmt("FlatGeobuf…", "FlatGeobuf"), fmt("GeoParquet…", "Parquet"), fmt("CSV…", "CSV"), fmt("KML…", "KML"), fmt("Excel…", "XLSX"), sep, fmt("Other format…", "")] },
      ...(t !== "table" ? [{ label: "Project…", fn: () => openToolByName("project", { input: n.id }) }] : []),
      sep,
      ...(inDb ? [{ label: "Rename…", fn: () => { const v = ask(`Rename ${n.name}`, n.name); if (v) act(`Renamed to ${v}`, () => call("catalog.rename", { ref: n.id, name: v })); } }, { label: "Delete", danger: true, fn: () => deleteItem(n) }] : pathItems(n, false)),
      sep, props,
    ];
  }
  if (t === "raster") {
    const fmt = (label: string, driver: string) => ({ label, fn: () => set({ modal: { kind: "export", data: { ref: path, name: n.name.replace(/\.[^.]+$/, ""), driver, kind: "raster" } } }) });
    return [
      { label: onMap() ? "Show on map" : "Add to map", fn: () => activate(n) },
      sep,
      { label: "Build pyramids", fn: () => openToolByName("build_pyramids", { input: path }) },
      { label: "Calculate statistics", fn: () => openToolByName("calculate_statistics", { input: path }) },
      { label: "GRASS", sub: [
        { label: "Slope and aspect", fn: () => grassOn(path, "grass_slope_aspect") },
        { label: "Fill sinks", fn: () => grassOn(path, "grass_fill_sinks") },
        { label: "Watershed", fn: () => grassOn(path, "grass_watershed") },
        { label: "Extract streams", fn: () => grassOn(path, "grass_streams") },
        { label: "Landforms", fn: () => grassOn(path, "grass_geomorphon") },
      ] },
      sep,
      { label: "Export", sub: [fmt("GeoTIFF…", "GTiff"), fmt("Cloud optimized GeoTIFF…", "COG"), fmt("PNG…", "PNG"), fmt("ERDAS Imagine…", "HFA"), sep, fmt("Other format…", "")] },
      sep, ...pathItems(n, false), sep, props,
    ];
  }
  return [
    ...(["project", "layout", "lidar"].includes(t) || (t === "py" && n.id.includes("toolboxes")) ? [{ label: t === "project" ? "Open project" : t === "lidar" ? "LAS to DEM" : t === "py" ? "Load toolbox" : "Open layout", fn: () => (t === "py" ? openToolbox(n.id) : activate(n)) }] : []),
    ...pathItems(n, false), sep, props,
  ];
}

async function grassOn(path: string, tool: string) {
  let l = get().project?.layers.find((x) => x.source === path);
  if (!l) l = (await addData(path))?.[0];
  if (l) openToolByName(tool, { input: l.id });
}

async function openToolbox(dir: string) {
  const f = dir.endsWith(".py") ? dir : await pickFile({ title: "Load a Python toolbox", filters: [{ name: "Python toolbox", extensions: ["py"] }], defaultPath: dir });
  if (!f) return;
  if (!window.confirm(`Load the Python toolbox ${f.split(/[\\/]/).pop()}? It runs code on this computer. Load only toolboxes you trust.`)) return;
  try { await call("toolbox.load", { path: f }); const tools = await call("tools.list"); set({ tools } as any); toast("Toolbox loaded"); } catch (e: any) { toast(e.message); }
}

// ------------------------------------------------------------------------------- new feature table
const GEOMS: [string, string][] = [["polygon", "Polygon"], ["line", "Line"], ["point", "Point"], ["multipoint", "Multipoint"], ["table", "No shape (table)"]];
const FTYPES: [string, string][] = [["text", "Text"], ["integer", "Long integer"], ["short", "Short integer"], ["double", "Double"], ["date", "Date"], ["datetime", "Date and time"], ["boolean", "Yes / no"]];

export function NewFeatureClass({ d }: { d: any }) {
  const crs0 = useStore((s) => s.project?.crs || "EPSG:4326");
  const inFolder = !/\.(gdb|gpkg|sqlite)$/i.test(d.workspace) && !isDb(d.workspace);
  const [name, setName] = useState(d.name || "");
  const [ds, setDs] = useState(d.feature_dataset || "");
  const [geometry, setGeometry] = useState<string>(d.geometry || d.shape || "polygon");
  const [hasZ, setHasZ] = useState(false);
  const [crs, setCrs] = useState(crs0);
  const [driver, setDriver] = useState<string>(d.driver ?? "ESRI Shapefile");
  const [fields, setFields] = useState<{ name: string; type: string; length?: string }[]>([{ name: "name", type: "text", length: "80" }]);
  const [add, setAdd] = useState(d.add ?? true);
  const [busy, setBusy] = useState(false);
  const [drv, setDrv] = useState<any[]>([]);
  useEffect(() => { if (inFolder) drivers().then((x) => setDrv(x.vector.filter((v: any) => !v.dir))).catch(() => undefined); }, []);
  const table = geometry === "table";
  const title = d.dataset ? "New feature dataset" : table ? "New table" : "New feature table";
  const where = isDb(d.workspace) ? "the database" : d.workspace.split(/[\\/]/).pop();
  async function create() {
    if (!name.trim()) { toast("Give it a name"); return; }
    if (inFolder && !driver) { toast("Pick a format"); return; }
    setBusy(true);
    const fl = fields.filter((f) => f.name.trim()).map((f) => ({ name: f.name.trim(), type: f.type, length: f.length ? +f.length : undefined }));
    try {
      const r = d.dataset
        ? await call<any>("catalog.new_feature_dataset", { gdb: d.workspace, name: ds || name, crs, first: { name, geometry, fields: fl, has_z: hasZ }, add })
        : await call<any>("catalog.new_feature_class", { workspace: d.workspace, name, geometry, crs: table ? null : crs, fields: fl, driver: inFolder ? driver : null, has_z: hasZ, feature_dataset: ds || null, add: add && !table });
      if (r.state) applyState(r.state);
      catalogRef.reload();
      close();
      toast(`Created ${r.layer || name}${add && !table ? ". It's on the map, ready to draw into." : ""}`);
      if (d.template && r.layer_id) (await import("./EditPane")).startCreatingIn(r.layer_id);
    } catch (e: any) { toast(e.message); setBusy(false); }
  }
  return (
    <Dlg title={title} wide>
      <p className="desc">In <b>{where}</b>{d.workspace.endsWith("edits.gpkg") ? " (made if it doesn't exist yet)" : ""}.</p>
      {d.dataset && <label className="f">Feature dataset name<input value={ds} onChange={(e) => setDs(e.target.value)} placeholder="Transportation" /></label>}
      <div className="g2">
        <label className="f">{d.dataset ? "First feature table" : "Name"}<input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={table ? "inspections" : "parcels"} /></label>
        {!d.geometry && <label className="f">Shape<select value={geometry} onChange={(e) => setGeometry(e.target.value)}>{GEOMS.filter(([k]) => !(d.dataset && k === "table")).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>}
      </div>
      {inFolder && <label className="f">Format<select value={driver} onChange={(e) => setDriver(e.target.value)}>
        {!driver && <option value="">Choose a format…</option>}
        {(drv.length ? drv : [{ driver: driver || "ESRI Shapefile", label: driver || "ESRI Shapefile" }]).map((x: any) => <option key={x.driver} value={x.driver}>{x.label}{x.ext ? ` (.${x.ext})` : ""}</option>)}
      </select></label>}
      {!table && <>
        <CrsSelect value={crs} onChange={(c) => setCrs(c)} label="Coordinate system" />
        <label className="chk" style={{ margin: "2px 0 10px" }}><input type="checkbox" checked={hasZ} onChange={(e) => setHasZ(e.target.checked)} /> Store Z values (elevation)</label>
      </>}
      <h4 style={{ margin: "8px 0 4px" }}>Fields</h4>
      <div className="fields">
        {fields.map((f, i) => (
          <div key={i} className="frow">
            <input value={f.name} placeholder="field name" aria-label="Field name" onChange={(e) => setFields(fields.map((x, k) => (k === i ? { ...x, name: e.target.value } : x)))} />
            <select value={f.type} aria-label="Field type" onChange={(e) => setFields(fields.map((x, k) => (k === i ? { ...x, type: e.target.value } : x)))}>{FTYPES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            <input value={f.length || ""} disabled={f.type !== "text"} placeholder="length" aria-label="Text length" inputMode="numeric" style={{ width: 70 }} onChange={(e) => setFields(fields.map((x, k) => (k === i ? { ...x, length: e.target.value } : x)))} />
            <button type="button" className="x" aria-label="Remove field" onClick={() => setFields(fields.filter((_, k) => k !== i))}>×</button>
          </div>
        ))}
        <button type="button" className="lnk" onClick={() => setFields([...fields, { name: "", type: "text", length: "" }])}>+ Add field</button>
      </div>
      {inFolder && driver === "ESRI Shapefile" && <p className="note">Shapefile field names are cut to 10 characters.</p>}
      {!table && <label className="chk"><input type="checkbox" checked={add} onChange={(e) => setAdd(e.target.checked)} /> Add it to the map</label>}
      <div className="acts"><button type="button" className="btn" onClick={close}>Cancel</button><button type="button" className="btn pri" disabled={busy} onClick={create}>{busy ? "Creating…" : "Create"}</button></div>
    </Dlg>
  );
}

// ------------------------------------------------------------------------------- database connection
export function DbConnection({ d }: { d: any }) {
  const [engine, setEngine] = useState<string>(d.engine || "postgis");
  const [p, setP] = useState<any>({ host: "localhost", port: "5432", database: "", user: "", schemas: "", sslmode: "", service: "", odbc: "ODBC Driver 18 for SQL Server", path: "", connection: "" });
  const [useService, setUseService] = useState(false);
  const [name, setName] = useState("");
  const [pwEnv, setPwEnv] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [avail, setAvail] = useState<any[]>([]);
  useEffect(() => { drivers().then((x) => setAvail(x.databases)).catch(() => undefined); }, []);
  const put = (k: string) => (e: any) => setP({ ...p, [k]: e.target.value });
  const params = useMemo(() => (engine === "postgis" && useService ? { service: p.service, schemas: p.schemas } : p), [engine, p, useService]);
  const ok = avail.find((a) => a.engine === engine)?.available !== false;
  const label = name || (engine === "sqlite" ? p.path.split(/[\\/]/).pop() : p.database || p.service) || "Database";
  async function test() {
    setBusy(true); setMsg(null);
    try { const r = await call<any>("catalog.test_connection", { engine, params, password_env: pwEnv || null }); setMsg(`Connected. ${r.tables} table${r.tables === 1 ? "" : "s"}${r.sample?.length ? `: ${r.sample.join(", ")}${r.tables > r.sample.length ? "…" : ""}` : ""}`); }
    catch (e: any) { setMsg(e.message); } finally { setBusy(false); }
  }
  async function save() {
    setBusy(true);
    try {
      const roots = await call("catalog.add_connection", { kind: "database", name: label, engine, params, password_env: pwEnv || null });
      void roots;
      applyState(await call("project.state"));
      catalogRef.reload();
      close();
      toast(`Added ${label}. It's in the Catalog under Databases.`);
    } catch (e: any) { setMsg(e.message); setBusy(false); }
  }
  const tabs: [string, string][] = [["postgis", "PostGIS"], ["mssql", "SQL Server"], ["sqlite", "SpatiaLite"], ["other", "Other"]];
  return (
    <Dlg title="New database connection" wide>
      <div className="pseg" role="tablist" style={{ marginBottom: 10 }}>{tabs.map(([k, v]) => <button key={k} type="button" role="tab" aria-selected={engine === k} aria-pressed={engine === k} onClick={() => { setEngine(k); setMsg(null); if (k === "mssql" && p.port === "5432") setP({ ...p, port: "" }); }}>{v}</button>)}</div>
      {!ok && <p className="note" style={{ color: "var(--red)" }}>This GDAL build has no driver for this database.</p>}
      <label className="f">Connection name<input value={name} onChange={(e) => setName(e.target.value)} placeholder={label} /></label>
      {engine === "postgis" && <>
        <label className="chk"><input type="checkbox" checked={useService} onChange={(e) => setUseService(e.target.checked)} /> Use a service from pg_service.conf</label>
        {useService ? <label className="f">Service<input value={p.service} onChange={put("service")} placeholder="county_gis" /></label> : <>
          <div className="g2"><label className="f">Host<input value={p.host} onChange={put("host")} /></label><label className="f">Port<input value={p.port} onChange={put("port")} inputMode="numeric" /></label></div>
          <div className="g2"><label className="f">Database<input value={p.database} onChange={put("database")} placeholder="gis" /></label><label className="f">User<input value={p.user} onChange={put("user")} autoComplete="off" /></label></div>
          <label className="f">SSL<select value={p.sslmode} onChange={put("sslmode")}><option value="">Default (prefer)</option><option value="require">Require</option><option value="verify-full">Verify full</option><option value="disable">Disable</option></select></label>
        </>}
        <label className="f">Schemas (optional, comma separated)<input value={p.schemas} onChange={put("schemas")} placeholder="public, roads" /></label>
      </>}
      {engine === "mssql" && <>
        <div className="g2"><label className="f">Server<input value={p.host} onChange={put("host")} placeholder="sql01\\GIS" /></label><label className="f">Database<input value={p.database} onChange={put("database")} /></label></div>
        <div className="g2"><label className="f">User (blank for Windows sign-in)<input value={p.user} onChange={put("user")} autoComplete="off" /></label><label className="f">ODBC driver<input value={p.odbc} onChange={put("odbc")} /></label></div>
      </>}
      {engine === "sqlite" && <label className="f">Database file<div style={{ display: "flex", gap: 6 }}><input value={p.path} onChange={put("path")} style={{ flex: 1 }} placeholder="C:\\data\\city.sqlite" /><button type="button" className="btn sm" onClick={async () => { const f = await pickFile({ title: "SpatiaLite or SQLite database", filters: [{ name: "SQLite", extensions: ["sqlite", "db", "spatialite"] }] }); if (f) setP({ ...p, path: f }); }}>Browse</button></div></label>}
      {engine === "other" && <label className="f">GDAL connection string<input value={p.connection} onChange={put("connection")} placeholder="OCI:user@tns or MySQL:db,host=..." /></label>}
      {engine !== "sqlite" && <label className="f">Password environment variable (optional)<input value={pwEnv} onChange={(e) => setPwEnv(e.target.value.trim())} placeholder="GIS_DB_PASSWORD" autoComplete="off" /></label>}
      <p className="note">Magis never stores database passwords. Put the password in an environment variable and name it here, or use a pg_service / pgpass file{engine === "mssql" ? " or Windows sign-in" : ""}.</p>
      {msg && <p className="note" role="status" style={{ color: msg.startsWith("Connected") ? "var(--green, #34c759)" : "var(--red)" }}>{msg}</p>}
      <div className="acts"><button type="button" className="btn" onClick={close}>Cancel</button><button type="button" className="btn" disabled={busy || !ok} onClick={test}>Test</button><button type="button" className="btn pri" disabled={busy || !ok} onClick={save}>Add connection</button></div>
    </Dlg>
  );
}

// --------------------------------------------------------------------------------------- export
export function ExportDlg({ d }: { d: any }) {
  const home = useStore((s) => s.project?.home || "");
  const [all, setAll] = useState<any[]>([]);
  const [showAll, setShowAll] = useState(!d.driver);
  const [driver, setDriver] = useState<string>(d.driver || "");
  const [name, setName] = useState<string>(String(d.name || "export").replace(/\W+/g, "_"));
  const [out, setOut] = useState("");
  const [add, setAdd] = useState(true);
  const [busy, setBusy] = useState(false);
  useEffect(() => { drivers().then((x) => { const list = d.kind === "raster" ? x.raster : x.vector; setAll(list); if (!driver) setDriver(list[0]?.driver || ""); }).catch((e) => toast(e.message)); }, []);
  const info = all.find((x) => x.driver === driver);
  const multi = !!info?.multi;
  useEffect(() => {
    if (!info) return;
    const base = join(home, "exports");
    const dflt = get().project?.default_gdb || "";
    const ext = dflt.split(".").pop()?.toLowerCase();
    setOut(multi ? ((info.dir && ext === "gdb") || (!info.dir && ext === (info.ext || "gpkg")) ? dflt : info.dir ? `${base}.gdb` : `${base}.${info.ext || "gpkg"}`) : join(base, `${name}${info.ext ? "." + info.ext : ""}`));
  }, [driver, name, info?.ext]);
  const list = showAll ? all : all.filter((x) => x.common);
  async function go() {
    if (!driver || !out) return;
    setBusy(true);
    try {
      const r = d.selection
        ? await call<any>("select.export", { layer: d.selection, driver, out, name: multi ? name : null, add })
        : await call<any>("catalog.export", { ref: d.ref, driver, out, name: multi ? name : null, kind: d.kind, add });
      if (r.state) applyState(r.state);
      catalogRef.reload();
      close();
      toast(`Exported to ${r.path.split(/[\\/]/).pop()}${r.layer ? ` · ${r.layer}` : ""}`);
    } catch (e: any) { toast(e.message); setBusy(false); }
  }
  return (
    <Dlg title={d.selection ? "Export selected features" : `Export ${d.name}`}>
      {d.selection && <p className="desc">{get().project?.selection?.[d.selection]?.length ?? 0} selected feature(s) of <b>{layerName(d.selection)}</b> to a new dataset.</p>}
      <label className="f">Format<select value={driver} onChange={(e) => setDriver(e.target.value)}>{list.map((x) => <option key={x.driver} value={x.driver}>{x.label}{x.ext ? ` (.${x.ext})` : ""}</option>)}</select></label>
      <label className="chk"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show all {all.length} formats GDAL can write</label>
      {(multi || d.kind !== "raster") && <label className="f">{multi ? "Name inside it" : "File name"}<input value={name} onChange={(e) => setName(e.target.value)} /></label>}
      <label className="f">{multi ? "Into" : "Save as"}<div style={{ display: "flex", gap: 6 }}><input value={out} onChange={(e) => setOut(e.target.value)} style={{ flex: 1 }} />
        <button type="button" className="btn sm" onClick={async () => {
          const f = info?.dir ? await pickFile({ title: "Folder for the geodatabase", directory: true }) : await pickFile({ title: "Save as", save: true, defaultPath: out, filters: info?.ext ? [{ name: info.label, extensions: [info.ext] }] : undefined });
          if (f) setOut(info?.dir && !/\.gdb$/i.test(f) ? join(f, "exports.gdb") : f);
        }}>Browse</button></div></label>
      {multi && <p className="note">Added as a new layer; the file is made if it doesn't exist.</p>}
      <label className="chk"><input type="checkbox" checked={add} onChange={(e) => setAdd(e.target.checked)} /> Add the result to the map</label>
      <div className="acts"><button type="button" className="btn" onClick={close}>Cancel</button><button type="button" className="btn pri" disabled={busy || !driver} onClick={go}>{busy ? "Exporting…" : "Export"}</button></div>
    </Dlg>
  );
}

// --------------------------------------------------------------------------------------- about
export function About({ onClose }: { onClose?: () => void } = {}) {
  const [a, setA] = useState<any>(null);
  useEffect(() => { call<any>("app.about").then(setA).catch(() => setA({})); }, []);
  const show = (p?: string) => p && call("catalog.reveal", { path: p }).catch((e: any) => toast(e.message));
  return (
    <Dlg title="About Magis" onClose={onClose}>
      <p className="desc"><b>Magis {a?.version || ""}</b>{a?.gdal ? ` · GDAL ${a.gdal}` : ""}</p>
      <p className="about-what">Magis is an open source desktop GIS for making maps and doing spatial analysis. Open almost any vector, raster, lidar or database format; edit features, including COGO from survey bearings and distances; run more than a hundred geoprocessing tools and pipelines on a schedule; design print layouts; and work in 2D, 3D or on the globe. A built-in agent can plan and carry out the work for you, using the model you choose. Share with your team through a Magis Enterprise portal, or publish to the web. Free to use, with no licences or seats.</p>
      <p>Copyright (c) 2026 Magis contributors. Released under the MIT License: you may use, copy, change, merge, publish, distribute, sublicense and sell copies of Magis, as long as the copyright notice and this permission notice are included in all copies or substantial portions of it.</p>
      <p>THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.</p>
      <p className="note">It is built on open source software, including GDAL, PROJ, GEOS, MapLibre, React and Tauri, each under its own license. GRASS GIS is not included: it is downloaded only if you install it from the Toolbox, and runs as a separate program (Magis's small GRASS session script is GPL-2.0-or-later, like GRASS).</p>
      <div className="acts">
        <button type="button" className="btn" disabled={!a?.files?.LICENSE} onClick={() => show(a.files.LICENSE)}>Show license</button>
        {a?.files?.NOTICE && <button type="button" className="btn" onClick={() => show(a.files.NOTICE)}>Show notice</button>}
        <button type="button" className="btn" disabled={!a?.files?.["THIRD_PARTY_NOTICES.md"]} onClick={() => show(a.files["THIRD_PARTY_NOTICES.md"])}>Show third-party notices</button>
        <button type="button" className="btn pri" onClick={onClose || close}>Close</button>
      </div>
    </Dlg>
  );
}
