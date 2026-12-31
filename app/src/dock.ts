// Docking for the four movable panels: the toolbar, Contents (left), the side pane (right) and the
// attribute table. A docked panel sits in its home position; dragging its header pulls it out into a
// floating panel, and dragging it back over its home edge snaps it in again.
import { get, saveDocks, set, type Geo, type PanelId, type State } from "./store";

const GAP = 12;
const BAR_H = 52;
const SNAP_EDGE = 72; // how close to the home edge the pointer must come to snap back

export const isDocked = (s: State, id: PanelId) => s.docks[id].mode === "docked";
// the Add data pane is wider: its source list sits beside the source
export const WIDE_PANES = ["add"];
export const rightWidth = (s: State = get()) => (WIDE_PANES.includes(s.right || "") ? (innerWidth <= 1180 ? 520 : 580) : innerWidth <= 1180 ? 330 : 360);

/** Space the docked panels take from each edge of the window, for fitting the map and placing controls. */
export function insets(s: State = get()) {
  const top = isDocked(s, "toolbar") ? GAP + BAR_H + GAP : GAP;
  const left = s.leftOpen && isDocked(s, "left") ? GAP + 310 + GAP : GAP;
  const right = s.right && isDocked(s, "right") ? GAP + rightWidth(s) + GAP : GAP;
  const bottom = s.sheet && s.view === "map" && isDocked(s, "sheet") ? GAP + s.sheetH + GAP : GAP;
  return { top, left, right, bottom };
}

/** Where a panel sits when docked. */
export function homeGeo(id: PanelId, s: State = get()): Geo {
  const W = innerWidth, H = innerHeight;
  const top = isDocked(s, "toolbar") ? GAP + BAR_H + GAP : GAP;
  if (id === "toolbar") return { x: GAP, y: GAP, w: W - 2 * GAP, h: BAR_H };
  if (id === "left") return { x: GAP, y: top, w: 310, h: H - top - GAP };
  if (id === "right") return { x: W - GAP - rightWidth(s), y: top, w: rightWidth(s), h: H - top - GAP };
  const ins = insets(s);
  return { x: ins.left, y: H - GAP - s.sheetH, w: W - ins.left - ins.right, h: s.sheetH };
}

function nearHome(id: PanelId, x: number, y: number) {
  if (id === "toolbar") return y < SNAP_EDGE;
  if (id === "left") return x < SNAP_EDGE && y > 60;
  if (id === "right") return x > innerWidth - SNAP_EDGE && y > 60;
  return y > innerHeight - SNAP_EDGE;
}

const MIN: Record<PanelId, [number, number]> = { left: [260, 240], right: [300, 260], sheet: [360, 150], toolbar: [200, BAR_H] };

function clampGeo(g: Geo): Geo {
  const w = Math.min(g.w, innerWidth - 2 * GAP), h = Math.min(g.h, innerHeight - 2 * GAP);
  return { w, h, x: Math.max(GAP - w + 80, Math.min(innerWidth - 80, g.x)), y: Math.max(GAP, Math.min(innerHeight - 40, g.y)) };
}

export function setDock(id: PanelId, mode: "docked" | "float" | "window", geo?: Geo) {
  set((s) => ({ docks: { ...s.docks, [id]: { mode, geo: geo ?? s.docks[id].geo } }, snap: null }));
  saveDocks();
  window.dispatchEvent(new Event("resize")); // let the map and controls refit
}

/** Put every panel back where it started. */
export function resetDocks() {
  for (const id of ["toolbar", "left", "right", "sheet"] as PanelId[]) if (get().docks[id].mode === "float") setDock(id, "docked");
  set({ sheetH: 260 });
  saveDocks();
}

const INTERACTIVE = "button,input,select,textarea,a,label,[contenteditable],[data-nodrag],.pseg,.seg,.tgrp";

/** Pointer handler for a panel's drag area (its header). Docked panels lift out once the pointer moves. */
export function startPanelDrag(id: PanelId, e: React.PointerEvent, el: HTMLElement | null) {
  if (e.button !== 0 || !el || (e.target as HTMLElement).closest(INTERACTIVE)) return;
  const r = el.getBoundingClientRect();
  const sx = e.clientX, sy = e.clientY;
  let moved = false;
  let geo: Geo = { x: r.left, y: r.top, w: r.width, h: r.height };
  const fromDock = isDocked(get(), id);
  const move = (ev: PointerEvent) => {
    const dx = ev.clientX - sx, dy = ev.clientY - sy;
    if (!moved && Math.hypot(dx, dy) < 6) return;
    if (!moved) {
      moved = true;
      document.body.classList.add("dragging-panel");
      if (fromDock) {
        // lift out at a comfortable floating size, under the pointer
        const w = id === "sheet" ? Math.min(r.width, 760) : id === "toolbar" ? r.width : r.width;
        const h = id === "sheet" ? Math.min(r.height, 320) : id === "toolbar" ? BAR_H : Math.min(r.height, innerHeight * 0.72);
        const fx = Math.min(1, Math.max(0, (sx - r.left) / r.width));
        geo = { x: sx - fx * w, y: sy - Math.min(20, sy - r.top), w, h };
      }
    }
    let g = clampGeo({ ...geo, x: geo.x + dx, y: geo.y + dy });
    if (id === "toolbar") g = keepToolbarOnScreen(g, el);
    set((s) => ({ docks: { ...s.docks, [id]: { mode: "float", geo: g } }, snap: nearHome(id, ev.clientX, ev.clientY) ? { id, geo: homeGeo(id, { ...s, docks: { ...s.docks, [id]: { mode: "docked" } } }) } : null }));
  };
  const up = () => {
    removeEventListener("pointermove", move);
    removeEventListener("pointerup", up);
    document.body.classList.remove("dragging-panel");
    if (!moved) return;
    const snap = get().snap;
    if (snap && snap.id === id) setDock(id, "docked");
    else { set({ snap: null }); if (id === "toolbar") fitFloatingToolbar(); saveDocks(); window.dispatchEvent(new Event("resize")); }
  };
  addEventListener("pointermove", move);
  addEventListener("pointerup", up);
}

/** The floating toolbar always stays wholly on screen, so none of its buttons can be lost. */
function keepToolbarOnScreen(g: Geo, el: HTMLElement | null): Geo {
  const w = el && el.classList.contains("floating") ? el.offsetWidth : g.w;
  return { ...g, w, x: Math.max(GAP, Math.min(innerWidth - w - GAP, g.x)), y: Math.max(GAP, Math.min(innerHeight - BAR_H - GAP, g.y)) };
}
/** After the window changes size, bring a floating toolbar back on screen. */
export function fitFloatingToolbar() {
  const d = get().docks.toolbar;
  if (d.mode !== "float" || !d.geo) return;
  const g = keepToolbarOnScreen(d.geo, document.querySelector("header.bar"));
  if (g.x !== d.geo.x || g.y !== d.geo.y) { set((s) => ({ docks: { ...s.docks, toolbar: { mode: "float", geo: g } } })); saveDocks(); }
}

/** Bottom-right grip on a floating panel. */
export function startPanelResize(id: PanelId, e: React.PointerEvent) {
  e.preventDefault();
  e.stopPropagation();
  const g0 = get().docks[id].geo;
  if (!g0) return;
  const sx = e.clientX, sy = e.clientY;
  const [mw, mh] = MIN[id];
  const move = (ev: PointerEvent) => {
    const g = { ...g0, w: Math.max(mw, g0.w + ev.clientX - sx), h: id === "toolbar" ? BAR_H : Math.max(mh, g0.h + ev.clientY - sy) };
    set((s) => ({ docks: { ...s.docks, [id]: { mode: "float", geo: g } } }));
  };
  const up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); saveDocks(); };
  addEventListener("pointermove", move);
  addEventListener("pointerup", up);
}

/** Top edge of the docked attribute table: drag to make it taller or shorter. */
export function startSheetHeight(e: React.PointerEvent) {
  e.preventDefault();
  const sy = e.clientY, h0 = get().sheetH;
  document.body.classList.add("dragging-panel", "resizing-v");
  const move = (ev: PointerEvent) => set({ sheetH: Math.round(Math.max(140, Math.min(innerHeight - 200, h0 + sy - ev.clientY))) });
  const up = () => {
    removeEventListener("pointermove", move);
    removeEventListener("pointerup", up);
    document.body.classList.remove("dragging-panel", "resizing-v");
    saveDocks();
    window.dispatchEvent(new Event("resize"));
  };
  addEventListener("pointermove", move);
  addEventListener("pointerup", up);
}

/** Inline style for a panel: nothing when docked (CSS places it), its own box when floating. */
export function panelStyle(s: State, id: PanelId): React.CSSProperties | undefined {
  const d = s.docks[id];
  if (d.mode !== "float" || !d.geo) return undefined;
  const g = d.geo;
  return { left: g.x, top: g.y, width: id === "toolbar" ? undefined : g.w, height: id === "toolbar" ? BAR_H : g.h, right: "auto", bottom: "auto" };
}
