import { useRef, useSyncExternalStore } from "react";
import { call } from "./engine";

export type Layer = {
  id: string; name: string; kind: "vector" | "raster" | "image" | "tiles"; source: string; layer?: string | null;
  geometry?: "point" | "line" | "polygon" | null; visible: boolean; opacity: number; style: any; crs?: string | null;
  count?: number | null; is_new?: boolean; georef?: any; definition?: string | null;
  /** The group layer it's in. */
  group?: string | null;
  attribution?: string | null;  // the data credit its source requires
};
/** A group layer in Contents: its layers are the ones whose `group` is this id, kept together in the drawing order. */
export type Group = { id: string; name: string; visible: boolean; open: boolean };
export type Project = {
  name: string; path: string | null; home: string; container?: boolean; crs: string; dirty: boolean; layers: Layer[]; groups?: Group[];
  selection: Record<string, number[]>; bookmarks: { name: string; bounds: number[]; scale?: string }[];
  view: any; layout: any; basemap: string; can_undo: boolean; can_redo: boolean; undo_label: string | null;
  /** The project's maps and layouts; one of each is open. */
  maps?: MapItem[]; map_id?: string; layouts?: LayoutItem[]; layout_id?: string;
  folders: string[]; connections: any[]; default_gdb?: string; world?: string;
  /** Analytics pipelines saved in the project (the Pipelines pane has the details). */
  pipelines?: { id: string; name: string; steps: number; schedule: string; enabled: boolean; ok?: boolean | null; created_by: string }[];
  /** A team project: where it's shared, which version this copy is, and whether you hold the edit lock. */
  team?: { kind: "folder" | "enterprise"; space: string; space_name: string; id: string; title: string; version: number; latest?: number;
    editing: boolean; unshared?: boolean; restored?: number | null } | null;
};
export type ToolParam = { name: string; type: string; label: string; default?: any; required: boolean; options?: string[]; of?: string; geom?: string[]; help?: string };
export type ToolDef = { name: string; label: string; category: string; description: string; params: ToolParam[]; writes: boolean; background: boolean; ui_only: boolean };
export type Job = { id: string; tool: string; label: string; who: string; status: string; progress: number; message: string; started: string; finished?: string; error?: string };
export type Msg =
  | { kind: "user"; text: string }
  | { kind: "assistant"; text: string; context?: string[]; note?: string | null; model?: string; chart?: any; table?: any; setup?: boolean; external?: { label: string; text: string }[]; looked?: string[]; repaired?: string[] }
  | { kind: "plan"; id: number; steps: any[]; problems: string[]; status: ("todo" | "run" | "done" | "fail")[]; ran: boolean; app_action?: string; action_layer?: string; error?: string; pipeline?: any };

export type PanelId = "left" | "right" | "sheet" | "toolbar";
export type Geo = { x: number; y: number; w: number; h: number };
export type DockState = { mode: "docked" | "float" | "window"; geo?: Geo };
const DOCK_KEY = "gispro.docks";
function loadDocks(): { docks: Record<PanelId, DockState>; sheetH: number } {
  const d: Record<PanelId, DockState> = { left: { mode: "docked" }, right: { mode: "docked" }, sheet: { mode: "docked" }, toolbar: { mode: "docked" } };
  try {
    const j = JSON.parse(localStorage.getItem(DOCK_KEY) || "{}");
    for (const k of Object.keys(d) as PanelId[]) if (j.docks?.[k]?.mode === "float" && j.docks[k].geo) d[k] = j.docks[k];
    return { docks: d, sheetH: Math.max(140, Math.min(900, +j.sheetH || 260)) };
  } catch { return { docks: d, sheetH: 260 }; }
}
export function saveDocks() { localStorage.setItem(DOCK_KEY, JSON.stringify({ docks: state.docks, sheetH: state.sheetH })); }

export type MapItem = { id: string; name: string; layers: number; open: boolean };
export type LayoutItem = { id: string; name: string; map: string; map_name: string; open: boolean };
export type MeasureMode = "distance" | "area" | "radius" | "bearing" | "point" | "feature";
export const MEASURES: [MeasureMode, string, string, string][] = [
  ["distance", "Distance", "ruler", "Length of a path: click points, double-click to finish"],
  ["area", "Area and perimeter", "area", "Click the corners of a shape, double-click to finish"],
  ["radius", "Radius (circle)", "radius", "Click the center, then the edge: radius, diameter, area"],
  ["bearing", "Direction and distance", "bearing", "Click two points: bearing (azimuth and quadrant) and distance"],
  ["point", "Location", "pin", "Click a point for its latitude, longitude and project X/Y"],
  ["feature", "Feature", "target", "Click a feature for its length, perimeter or area"],
];
export type RightPane = null | "ai" | "tools" | "info" | "layout" | "georef" | "edit" | "web" | "ext" | "team" | "add" | "map" | "pipelines";

export type State = {
  ready: boolean;
  engineError: string | null;
  project: Project | null;
  org: any;
  crsInfo: { proj4: string; unit: string; name: string } | null;
  tools: { name: string; tools: ToolDef[] }[];
  leftOpen: boolean;
  theme: "light" | "dark";
  leftTab: "layers" | "catalog" | "bookmarks" | "elements";
  agentSettings: boolean;
  layoutSettings: boolean;
  right: RightPane;
  addSrc: string; // the source shown in the Add data pane
  toolTab: "tools" | "history";
  view: "map" | "layout";
  scene: boolean;
  teamStatus: any;
  exaggeration: number;
  globe: boolean;
  mapTool: "select" | "measure" | "edit";
  /** What the measure tool measures. */
  measureMode: MeasureMode;
  sheet: { layer: string; filter?: string; selectedOnly?: boolean } | null;
  current: string | null;
  /** Layers picked in Contents with Ctrl-click or Shift-click, to group them. */
  picked: string[];
  feature: { layer: string; fid: number } | null;
  popover: null | "profile" | "basemap" | "project" | "search" | "selection";
  ctxMenu: null | { x: number; y: number; layer?: string; catalog?: any; items?: any[] };
  dialog: null | { tool: ToolDef; values?: Record<string, any> };
  pick: null | { kind: "point" | "points"; onDone: (v: any) => void; label: string; points: number[][] };
  georef: null | { layer: string; pending: null | { scan?: [number, number] }; selected: number | null };
  toast: { text: string; n: number } | null;
  jobs: Job[];
  history: any[];
  chat: Msg[];
  chips: string[];
  dataVersion: Record<string, number>;
  units: string;
  areaUnits: string; // "auto" follows units
  coordFmt: string; // "map" (map units), "dd" or "dms"
  modal: null | { kind: string; data?: any };
  docks: Record<PanelId, DockState>;
  sheetH: number;
  snap: null | { id: PanelId; geo: Geo };
};

let state: State = {
  ready: false, engineError: null, project: null, org: null, crsInfo: null, tools: [],
  theme: (localStorage.getItem("gispro.theme") as "light" | "dark") || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"),
  leftOpen: true, leftTab: "layers", right: "tools", toolTab: "tools", view: "map", scene: false, teamStatus: null, exaggeration: 1.5, globe: false, mapTool: "select", measureMode: "distance",
  sheet: null, current: null, picked: [], feature: null, popover: null, ctxMenu: null, dialog: null, pick: null, georef: null,
  agentSettings: false,
  layoutSettings: false,
  addSrc: "files",
  toast: null, jobs: [], history: [], chat: [], chips: [], dataVersion: {}, units: "feet", areaUnits: "auto", coordFmt: "map", modal: null,
  ...loadDocks(), snap: null,
};

const subs = new Set<() => void>();
export const get = () => state;
export function set(patch: Partial<State> | ((s: State) => Partial<State>)) {
  const p = typeof patch === "function" ? patch(state) : patch;
  state = { ...state, ...p };
  subs.forEach((f) => f());
}
export const watch = (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; };
const subscribe = (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; };
function shallowEq(a: any, b: any) {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.is(a[k], b[k]));
}
// Selectors may return new objects; they are compared shallowly so React sees a stable snapshot.
export function useStore<T>(sel: (s: State) => T): T {
  const ref = useRef<{ v: T } | null>(null);
  const snap = () => {
    const v = sel(state);
    if (ref.current && shallowEq(ref.current.v, v)) return ref.current.v;
    ref.current = { v };
    return v;
  };
  return useSyncExternalStore(subscribe, snap);
}

let toastN = 0;
export function toast(text: string) {
  const n = ++toastN;
  set({ toast: { text, n } });
  setTimeout(() => { if (get().toast?.n === n) set({ toast: null }); }, 3200);
}

export const layerById = (id?: string | null) => state.project?.layers.find((l) => l.id === id);
export const groupOf = (l?: Layer | null, p: Project | null = state.project) => (l?.group ? p?.groups?.find((g) => g.id === l.group) : undefined);
/** Whether a layer draws: it's on, and so is its group. */
export const isShown = (l: Layer, p: Project | null = state.project) => l.visible && groupOf(l, p)?.visible !== false;
/** The layer as the map should draw it (visible is false when its group is off). */
export const asDrawn = (l: Layer, p: Project | null = state.project): Layer => (l.visible && !isShown(l, p) ? { ...l, visible: false } : l);

export function bump(ids: string[] | "all") {
  set((s) => {
    const dv = { ...s.dataVersion };
    const list = ids === "all" ? (s.project?.layers.map((l) => l.id) ?? []) : ids;
    for (const i of list) dv[i] = (dv[i] || 0) + 1;
    return { dataVersion: dv };
  });
}

export async function refreshState() {
  const project = await call<Project>("project.state");
  set({ project });
  return project;
}

export async function refreshHistory() {
  const [history, jobs] = await Promise.all([call("history.list"), call("jobs.list")]);
  set({ history, jobs });
}

export function applyState(p: Project | undefined) {
  if (p) set({ project: p });
}

export async function run<T = any>(method: string, params: any = {}, ok?: string): Promise<T | undefined> {
  try {
    const r = await call<T>(method, params);
    if (ok) toast(ok);
    return r;
  } catch (e: any) {
    toast(e.message || String(e));
    return undefined;
  }
}

export function setRight(k: RightPane) {
  set((s) => ({ right: s.right === k ? null : k }));
}
export function openRight(k: RightPane) {
  set({ right: k });
}
