// Keeps the main window and popped-out panel windows (attribute table, Contents, side pane) in step.
// The engine holds the project; each window has its own store, so when one window changes the project
// (selection, edits, symbology) or a shared bit of the interface, it tells the others.
import { inTauri } from "./engine";
import { get, set, watch, type PanelId, type State } from "./store";

export type BusMsg = { t: string; [k: string]: any };
export type WindowPanel = "sheet" | "left" | "right";
const ME = Math.random().toString(36).slice(2);
const CH = "gispro-bus";
let sendRaw: ((m: any) => void) | null = null;
let remote = false;
const handlers = new Set<(m: BusMsg) => void>();

/** Interface state every window shares. Dialogs are not here: panel windows hand those to the main window. */
const SHARED = ["sheet", "current", "feature", "view", "right", "units", "jobs", "history", "chat", "georef", "mapTool"] as const;
type SharedKey = (typeof SHARED)[number];

/** Which panel this window shows, or null for the main window. */
export function panelWindow(): WindowPanel | null {
  const m = location.hash.match(/(?:^|[#&])panel=(sheet|left|right)/);
  return (m?.[1] as WindowPanel) ?? null;
}
export const panelWindowLayer = () => decodeURIComponent((location.hash.match(/layer=([^&]+)/) || [])[1] || "");

export function post(m: BusMsg) { sendRaw?.({ ...m, from: ME }); }
export function onBus(f: (m: BusMsg) => void) { handlers.add(f); return () => { handlers.delete(f); }; }

export function sharedState(s: State = get()) {
  return Object.fromEntries(SHARED.map((k) => [k, s[k]])) as Pick<State, SharedKey>;
}
function applyRemote(patch: Partial<State>) { remote = true; try { set(patch); } finally { remote = false; } }

function receive(m: any) {
  if (!m || m.from === ME) return;
  if (m.t === "project" && m.project) applyRemote({ project: m.project });
  else if (m.t === "ui" && m.patch) applyRemote(m.patch);
  else if (m.t === "dv" && m.ids) {
    const dv = { ...get().dataVersion };
    for (const i of m.ids) dv[i] = (dv[i] || 0) + 1;
    applyRemote({ dataVersion: dv });
  }
  handlers.forEach((f) => f(m));
}

let started = false;
export async function startBus() {
  if (started) return;
  started = true;
  if (inTauri) {
    const ev = await import("@tauri-apps/api/event");
    sendRaw = (m) => { ev.emit(CH, m); };
    await ev.listen<any>(CH, (e) => receive(e.payload));
  } else {
    const bc = new BroadcastChannel(CH);
    sendRaw = (m) => bc.postMessage(m);
    bc.onmessage = (e) => receive(e.data);
  }
  const panel = panelWindow();
  let prev = get();
  watch(() => {
    const s = get();
    const p = prev;
    prev = s;
    if (remote) return;
    if (s.project !== p.project && s.project) post({ t: "project", project: s.project });
    if (s.dataVersion !== p.dataVersion) {
      const changed = Object.keys(s.dataVersion).filter((k) => s.dataVersion[k] !== p.dataVersion[k]);
      if (changed.length) post({ t: "dv", ids: changed });
    }
    const patch: any = {};
    for (const k of SHARED) if (s[k] !== p[k]) patch[k] = s[k];
    if (Object.keys(patch).length) post({ t: "ui", patch });
    // a panel window has no room for dialogs: the main window shows them beside the map
    if (panel && (s.modal !== p.modal || s.dialog !== p.dialog) && (s.modal || s.dialog)) {
      post({ t: "dialogs", modal: s.modal, dialog: s.dialog });
      queueMicrotask(() => set({ modal: null, dialog: null }));
    }
  });
}

const SIZES: Record<WindowPanel, [number, number]> = { sheet: [1040, 520], left: [360, 760], right: [400, 780] };
const TITLES: Record<WindowPanel, string> = { sheet: "Attribute table", left: "Contents", right: "Toolbox and agent" };

/** Move a panel into its own window. */
export async function popOut(panel: WindowPanel) {
  const s = get();
  if (panel === "sheet" && !s.sheet) return;
  const { setDock } = await import("./dock");
  const hash = `#panel=${panel}${panel === "sheet" ? `&layer=${encodeURIComponent(s.sheet!.layer)}` : ""}`;
  setDock(panel, "window");
  if (panel === "right" && !s.right) set({ right: "tools" });
  if (panel === "left") set({ leftOpen: true });
  const [width, height] = SIZES[panel];
  if (inTauri) {
    const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const open = await WebviewWindow.getByLabel(panel);
    if (open) { await open.setFocus(); return; }
    const w = new WebviewWindow(panel, { url: `index.html${hash}`, title: `${TITLES[panel]} · GIS Pro`, width, height, minWidth: 300, minHeight: 240 });
    w.once("tauri://error", (e: any) => { setDock(panel, "docked"); console.error(e); });
  } else {
    const w = window.open(`${location.pathname}${hash}`, `gispro-${panel}`, `popup,width=${width},height=${height}`);
    if (!w) { setDock(panel, "docked"); const { toast } = await import("./store"); toast("The browser blocked the new window"); }
  }
}

/** From a panel window: put the panel back into the main window and close this one. */
export async function dockBack() {
  const panel = panelWindow();
  if (!panel) return;
  post({ t: "dock-back", panel, shared: sharedState() });
  docking = true;
  await closeThisWindow();
}
let docking = false;
export const isDockingBack = () => docking;

export async function closeThisWindow() {
  if (inTauri) {
    const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    await getCurrentWebviewWindow().destroy();
  } else window.close();
}

/** Bring a panel window to the front (from the main window's toolbar). */
export function focusPanel(panel: PanelId) { post({ t: "focus", panel }); }

export async function focusThisWindow() {
  if (inTauri) {
    const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    await getCurrentWebviewWindow().setFocus();
  } else window.focus();
}
