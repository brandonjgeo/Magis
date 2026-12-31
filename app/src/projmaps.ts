// SPDX-License-Identifier: Apache-2.0
// Several maps and layouts in one project: open, add, rename, copy and delete them.
import { call } from "./engine";
import { applyState, bump, get, refreshHistory, set, toast } from "./store";

async function keepView() {
  // the open map remembers where it was looking
  const { ctl } = await import("./mapctl");
  const m = ctl.map;
  if (!m) return;
  const c = m.getCenter();
  await call("project.set", { view: { center: [c.lng, c.lat], zoom: m.getZoom(), bearing: m.getBearing(), pitch: m.getPitch() } }).catch(() => undefined);
}

async function after(st: any, moved: boolean) {
  applyState(st);
  bump("all");
  refreshHistory();
  set({ sheet: null, feature: null });
  const { catalogRef } = await import("./components/LeftPane");
  catalogRef.reload();
  if (!moved) return;
  const { ctl } = await import("./mapctl");
  const v = st.view;
  if (v?.center && ctl.map) ctl.map.jumpTo({ center: v.center, zoom: v.zoom ?? 14, pitch: v.pitch ?? 0, bearing: v.bearing ?? 0 });
}

async function run(method: string, params: any, done?: (st: any) => string | null) {
  try {
    const before = get().project?.map_id;
    if (method.startsWith("map.") || method === "layout.open" || method === "layout.new" || method === "layout.remove" || method === "layout.update") await keepView();
    if (method.startsWith("layout.")) { const { flushLayout } = await import("./components/Layout"); await flushLayout(method !== "layout.update" || !!params.map); }
    const st = await call<any>(method, params);
    await after(st, st.map_id !== before);
    const msg = done?.(st);
    if (msg) toast(msg);
    return st;
  } catch (e: any) { toast(e.message); return null; }
}

const mapName = (id: string) => get().project?.maps?.find((m) => m.id === id)?.name || "map";
const layoutName = (id: string) => get().project?.layouts?.find((l) => l.id === id)?.name || "layout";

export const openMap = (id: string) => run("map.open", { id }, (st) => `Opened ${mapName(st.map_id)}`).then((st) => { if (st) set({ view: "map" }); return st; });
export function newMap(copy?: string) {
  const name = window.prompt(copy ? "Name of the copy" : "Name of the new map", copy ? `${mapName(copy)} copy` : "Map");
  if (name == null) return;
  return run("map.new", { name, copy: copy || null }, (st) => `${st.map.name} is open${copy ? "" : ". Add data to it from the + in the toolbar"}`).then((st) => { if (st) set({ view: "map" }); });
}
export function renameMap(id: string) {
  const name = window.prompt("Map name", mapName(id));
  if (name) run("map.rename", { id, name });
}
export function removeMap(id: string) {
  if (!window.confirm(`Delete the map "${mapName(id)}" from this project? Its data stays where it is.`)) return;
  run("map.remove", { id }, () => "Map deleted");
}

export const openLayout = (id: string) => run("layout.open", { id }).then((st) => { if (st) set({ view: "layout", right: "layout" }); });
export function newLayout(copy?: string) {
  const name = window.prompt(copy ? "Name of the copy" : "Name of the new layout", copy ? `${layoutName(copy)} copy` : "Layout");
  if (name == null) return;
  return run("layout.new", { name, copy: copy || null, map: copy ? null : get().project?.map_id }, (st) => `${st.layout_item.name} shows ${mapName(st.map_id)}`).then((st) => { if (st) set({ view: "layout", right: "layout" }); });
}
export function renameLayout(id: string) {
  const name = window.prompt("Layout name", layoutName(id));
  if (name) run("layout.update", { id, name });
}
export const setLayoutMap = (id: string, map: string) => run("layout.update", { id, map }, () => `The layout shows ${mapName(map)}`);
export function removeLayout(id: string) {
  if (!window.confirm(`Delete the layout "${layoutName(id)}" from this project?`)) return;
  run("layout.remove", { id }, () => "Layout deleted");
}
