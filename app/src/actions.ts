import { call, pickFile } from "./engine";
import { mapViewState, zoomToLayer } from "./mapctl";
import { applyState, bump, get, openRight, refreshHistory, refreshState, set, toast, type ToolDef } from "./store";

export const DATA_FILTERS = [
  { name: "GIS data", extensions: ["gpkg", "shp", "geojson", "json", "csv", "gdb", "tif", "tiff", "jp2", "img", "vrt", "las", "laz", "parquet", "kml", "fgb", "magis", "magisx", "gispro", "gisprox", "dem", "asc", "hgt", "nc", "sqlite", "gpx", "dxf", "tab", "gml", "png", "jpg", "jpeg", "pdf", "bil", "flt", "dt0", "dt1", "dt2", "ecw", "sid", "kmz", "geoparquet"] },
  { name: "All files", extensions: ["*"] },
];

export async function saveProject(as = false) {
  const p = get().project;
  if (!p) return;
  let path: string | null | undefined = p.path;
  if (as || !path) {
    // the project goes in a folder of its own name, next to this one's
    const parent = p.container && p.home ? p.home.replace(/[\\/][^\\/]+$/, "") : p.home;
    path = await pickFile({ title: "Save project as (it gets a folder of its own)", save: true, filters: [{ name: "Magis project", extensions: ["magis"] }], defaultPath: `${parent}\\${p.name}.magis` });
    if (!path) return;
    if (!/\.magis$/i.test(path)) path += ".magis";
  }
  try {
    const view = mapViewState();
    if (view) await call("project.set", { view });
    const st = await call<any>("project.save", { path });
    applyState(st);
    const saved = (st.path || path) as string;
    toast(as ? `Saved in the ${saved.split(/[\\/]/).slice(-2, -1)[0]} folder` : `Saved ${saved.split(/[\\/]/).pop()}`);
  } catch (e: any) { toast(e.message); }
}

export async function openProject(path?: string | null) {
  path = path || (await pickFile({ title: "Open project", filters: [{ name: "Magis project", extensions: ["magis", "magisx", "gispro", "gisprox"] }] }));
  if (!path) return;
  try {
    const st = await call<any>("project.open", { path });
    await afterProjectChange(st);
    toast(`Opened ${st.name}`);
  } catch (e: any) { toast(e.message); }
}

export async function newProject() {
  const folder = await pickFile({ title: "Where to put the new project's folder", directory: true });
  if (!folder) return;
  const name = window.prompt("Project name (Magis makes a folder with this name for the project and its data)", "Untitled project") || "Untitled project";
  try {
    const st = await call<any>("project.new", { name, folder });
    await afterProjectChange(st);
    toast(`Made the ${st.home.split(/[\\/]/).pop()} folder for ${st.name}`);
  } catch (e: any) { toast(e.message); }
}

/** Copy data the project uses from elsewhere into its folder, so the folder (and its package) holds everything. */
export async function collectData() {
  try {
    if (!get().project?.path) await saveProject();
    if (!get().project?.path) return;
    const r = await call<any>("project.collect");
    applyState(r.state);
    bump("all");
    const miss = r.missing?.length ? ` ${r.missing.length} source${r.missing.length > 1 ? "s" : ""} couldn't be found.` : "";
    toast(r.files ? `Copied ${r.files} file${r.files > 1 ? "s" : ""} (${r.size_mb} MB) into the project's data folder.${miss}` : `Everything is already in the project folder.${miss}`);
  } catch (e: any) { toast(e.message); }
}

export async function afterProjectChange(st: any) {
  applyState(st);
  set({ sheet: null, feature: null, georef: null, chat: [], dataVersion: {} });
  const ci = await call<any>("crs.info").catch(() => null);
  const { applyCrsInfo } = await import("./geo");
  applyCrsInfo(ci);
  set({ crsInfo: ci });
  bump("all");
  refreshHistory();
  const v = st.view;
  const { ctl, fitBounds, showUS48, clearSearchPin } = await import("./mapctl");
  clearSearchPin();
  if (v?.center && ctl.map) ctl.map.jumpTo({ center: v.center, zoom: v.zoom ?? 14, pitch: v.pitch ?? 0, bearing: v.bearing ?? 0 });
  else if (st.bookmarks?.[0]) fitBounds(st.bookmarks[0].bounds);
  else showUS48();
  call("assistant.reset").catch(() => undefined);
}

let fileTypes: Promise<any> | null = null;
/** File dialog filters from every format the engine's GDAL can read (raster .dem, .hgt, .asc, ... included). */
export async function dataFilters() {
  try {
    const t = await (fileTypes ??= call<any>("catalog.file_types"));
    const all = [...new Set([...t.raster, ...t.vector, ...t.pointcloud.map((e: string) => e.split(".").pop()), ...t.project])];
    return [
      { name: "All GIS data", extensions: all },
      { name: "Raster and elevation", extensions: t.raster },
      { name: "Vector", extensions: t.vector },
      { name: "Point clouds (LAS, LAZ)", extensions: ["las", "laz"] },
      { name: "Magis projects", extensions: t.project },
      { name: "All files", extensions: ["*"] },
    ];
  } catch { fileTypes = null; return DATA_FILTERS; }
}

export async function addData(path?: string | null, layer?: string | null, name?: string) {
  if (!path) path = await pickFile({ title: "Add data", filters: await dataFilters() });
  if (!path) return;
  if (/\.(magis|gispro)x?$/i.test(path)) return openProject(path);
  try {
    const r = await call<any>("layer.add", { path, layer: layer || undefined, name });
    applyState(r.state);
    bump(r.added.map((l: any) => l.id));
    const first = r.added[0];
    if (first) {
      set({ current: first.id });
      toast(`Added ${r.added.map((l: any) => l.name).join(", ")}`);
      if (first.kind === "image") startGeoref(first.id);
      else if (first.kind !== "tiles") zoomToLayer(first.id);
    }
    return r.added;
  } catch (e: any) { toast(e.message); }
}

export function startGeoref(id: string) {
  set({ georef: { layer: id, pending: null, selected: null }, view: "map", mapTool: "select" });
  openRight("georef");
}

export async function runTool(tool: ToolDef | string, params: Record<string, any>, who = "You") {
  const name = typeof tool === "string" ? tool : tool.name;
  try {
    const r = await call<any>("tools.run", { name, params, who });
    if (r.job) {
      toast(`${typeof tool === "string" ? name : tool.label} is running in the background`);
      set({ toolTab: "history", right: "tools" });
      refreshHistory();
      return r;
    }
    await handleResult(r);
    return r;
  } catch (e: any) {
    toast(e.message);
    refreshHistory();
    throw e;
  }
}

export async function handleResult(r: any, quiet = false) {
  if (r.state) applyState(r.state);
  else await refreshState();
  const ids = (r.outputs || []).map((o: any) => o.id);
  // tools may change any layer (field edits, styles), so refresh what they touched and their inputs
  bump(ids.length ? ids : "all");
  if (r.tool && ["calculate_field", "add_field", "append", "define_projection", "add_attribute_domain", "extrude_features", "label_placement", "georeference"].includes(r.tool)) bump("all");
  refreshHistory();
  if (!quiet) toast(r.summary || `${r.label} finished`);
  if (r.table && !quiet) set({ modal: { kind: "result", data: r } });
  if (r.select && r.select.layer) {
    set({ sheet: get().sheet ? { ...get().sheet!, layer: r.select.layer } : get().sheet });
  }
  return r;
}

export async function shareProject(audience: string) {
  try {
    const r = await call<any>("share.publish", { audience });
    toast(`Shared to the organization portal · ${String(r.path).split(/[\\/]/).pop()}`);
    set({ modal: null });
    return r;
  } catch (e: any) { toast(e.message); }
}

export async function setBasemap(b: string) {
  try {
    const st = await call<any>("project.set", { basemap: b });
    applyState(st);
  } catch (e: any) { toast(e.message); }
}

export async function setWorld(w: string) {
  try {
    const st = await call<any>("project.set", { world: w });
    await afterProjectChange(st);
    const { fitBounds } = await import("./mapctl");
    fitBounds(w === "Earth" ? [-130, 20, -60, 52] : [-180, -60, 180, 60], { padding: 20 });
    set({ popover: null });
    if (w !== "Earth") toast(`Now mapping ${w}`);
  } catch (e: any) { toast(e.message); }
}

export async function setUnits(u: string) {
  set({ units: u });
  try { const org = await call("org.set", { patch: { units: u } }); set({ org }); } catch { /* local only */ }
}
/** Area units ("auto" follows the distance units) and how the cursor position shows. */
export async function setMeasureSettings(p: { areaUnits?: string; coordFmt?: string }) {
  set(p as any);
  const patch: any = {};
  if (p.areaUnits) patch.area_units = p.areaUnits;
  if (p.coordFmt) patch.coord_format = p.coordFmt;
  try { const org = await call("org.set", { patch }); set({ org }); } catch { /* local only */ }
}

export async function copyText(t: string, ok = "Copied") {
  try { await navigator.clipboard.writeText(t); toast(ok); } catch { toast("Copy is blocked here"); }
}
