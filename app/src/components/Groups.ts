// Group layers in Contents: create, rename, turn on and off, move layers in and out, ungroup.
import { call } from "../engine";
import { fitBounds } from "../mapctl";
import { applyState, get, set, toast, type Group, type Layer } from "../store";
import type { Item } from "./CatalogMenus";

async function go(method: string, params: any, ok?: string) {
  try {
    const st = await call<any>(method, params);
    applyState(st);
    if (ok) toast(ok);
    return st;
  } catch (e: any) { toast(e.message || String(e)); return undefined; }
}

const membersOf = (gid: string) => (get().project?.layers || []).filter((l) => l.group === gid);
export const groupById = (gid?: string | null) => get().project?.groups?.find((g) => g.id === gid);

/** Put layers in a new group. With one layer, the group is named after nothing in particular: rename it after. */
export async function groupLayers(ids: string[], name?: string) {
  const order = (get().project?.layers || []).map((l) => l.id);
  const list = ids.filter((i) => order.includes(i));
  if (!list.length) { toast("Pick the layers to group: Ctrl-click or Shift-click them in Contents"); return; }
  const st = await go("group.create", { ids: list, name }, `Grouped ${list.length} layer${list.length > 1 ? "s" : ""}. Double-click the group to rename it.`);
  if (st?.group) set({ picked: [] });
}

export const updateGroup = (gid: string, patch: Partial<Pick<Group, "name" | "visible" | "open">>) => go("group.update", { id: gid, ...patch });

export function renameGroup(g: Group) {
  const n = window.prompt("Group name", g.name);
  if (n && n.trim() && n.trim() !== g.name) updateGroup(g.id, { name: n.trim() });
}

export async function zoomToGroup(gid: string) {
  const b: number[][] = [];
  await Promise.all(membersOf(gid).filter((l) => l.kind !== "tiles").map(async (l) => {
    try { const x = await call<number[] | null>("layer.extent", { id: l.id }); if (x) b.push(x); } catch { /* no extent */ }
  }));
  if (!b.length) { toast("Nothing in this group to zoom to"); return; }
  fitBounds([Math.min(...b.map((x) => x[0])), Math.min(...b.map((x) => x[1])), Math.max(...b.map((x) => x[2])), Math.max(...b.map((x) => x[3]))], { padding: 30 });
}

/** Reorder, optionally moving layers into (a group id) or out of (null) groups. */
export const reorder = (ids: string[], groups?: Record<string, string | null>) => go("layer.reorder", { ids, groups });

/** Move one layer to the top of a group, or just below its group when gid is null. */
export function moveToGroup(l: Layer, gid: string | null) {
  const layers = get().project?.layers || [];
  const rest = layers.map((x) => x.id).filter((x) => x !== l.id);
  let at: number;
  if (gid) at = rest.indexOf(membersOf(gid).find((x) => x.id !== l.id)?.id ?? "");
  else { const m = l.group ? membersOf(l.group).filter((x) => x.id !== l.id) : []; at = m.length ? rest.indexOf(m[m.length - 1].id) + 1 : rest.length; }
  rest.splice(at < 0 ? 0 : at, 0, l.id);
  return reorder(rest, { [l.id]: gid });
}

/** The "Group" submenu on a layer. */
export function layerGroupItem(l: Layer): Item {
  const p = get().project;
  const picked = (get().picked || []).filter((i) => p?.layers.some((x) => x.id === i));
  const others = (p?.groups || []).filter((g) => g.id !== l.group);
  const g = groupById(l.group);
  const sub: Item[] = [];
  if (picked.length > 1 && picked.includes(l.id)) sub.push({ label: `Group the ${picked.length} selected layers`, fn: () => groupLayers(picked) });
  sub.push({ label: "New group with this layer", fn: () => groupLayers([l.id]) });
  if (others.length) { sub.push({ label: "", sep: true }); for (const o of others) sub.push({ label: `Move into ${o.name}`, fn: () => moveToGroup(l, o.id) }); }
  if (g) { sub.push({ label: "", sep: true }); sub.push({ label: `Take out of ${g.name}`, fn: () => moveToGroup(l, null) }); }
  return { label: "Group", sub };
}

/** The menu on a group header. */
export function groupMenu(g: Group): Item[] {
  const n = membersOf(g.id).length;
  return [
    { label: "Zoom to group", fn: () => zoomToGroup(g.id) },
    { label: "", sep: true },
    { label: g.visible ? "Turn group off" : "Turn group on", fn: () => updateGroup(g.id, { visible: !g.visible }) },
    { label: g.open ? "Collapse" : "Expand", fn: () => updateGroup(g.id, { open: !g.open }) },
    { label: "Rename…", fn: () => renameGroup(g) },
    { label: "", sep: true },
    { label: "Ungroup", hint: "The layers stay on the map, where they are in the drawing order", fn: () => go("group.ungroup", { id: g.id }, `Ungrouped ${g.name}`) },
    { label: "Remove group and its layers", danger: true, fn: () => {
      if (window.confirm(`Remove ${g.name} and its ${n} layer${n === 1 ? "" : "s"} from the map? Undo brings them back.`)) go("group.remove", { id: g.id }, `Removed ${g.name}. Undo brings it back.`);
    } },
  ];
}
