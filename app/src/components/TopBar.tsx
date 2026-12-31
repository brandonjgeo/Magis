import { useEffect, useRef } from "react";
import { I } from "../icons";
import { fitFloatingToolbar, panelStyle, setDock, startPanelDrag } from "../dock";
import { focusPanel } from "../bus";
import { call } from "../engine";
import { applyState, bump, get, MEASURES, refreshHistory, refreshState, set, setRight, toast, useStore, openRight } from "../store";
import { SelectMenu } from "./Selection";
import { saveProject } from "../actions";
import { layoutUndo } from "./Layout";
import { setEdit } from "../editctl";

/** Toolbox and Agent buttons: toggle the docked pane, or switch and bring forward a popped-out one. */
function showRight(k: "tools" | "ai" | "add" | "map") {
  if (get().docks.right.mode === "window") { set({ right: k }); focusPanel("right"); }
  else setRight(k);
}

export function TopBar() {
  const p = useStore((s) => s.project);
  const org = useStore((s) => s.org);
  const floating = useStore((st) => st.docks.toolbar.mode === "float");
  const box = useStore((st) => panelStyle(st, "toolbar"));
  const ref = useRef<HTMLElement>(null);
  useEffect(() => { fitFloatingToolbar(); const f = () => fitFloatingToolbar(); addEventListener("resize", f); return () => removeEventListener("resize", f); }, [floating]);
  const mmode = useStore((st) => st.measureMode);
  // a hover menu closes once an item is chosen, and opens again after the pointer leaves it
  useEffect(() => {
    const click = (e: MouseEvent) => { const r = (e.target as HTMLElement).closest?.(".tbdrop .row"); if (r) r.closest(".tbhover")?.classList.add("shut"); };
    const move = (e: PointerEvent) => document.querySelectorAll(".tbhover.shut").forEach((h) => { if (!h.contains(e.target as Node)) h.classList.remove("shut"); });
    document.addEventListener("click", click, true); document.addEventListener("pointermove", move, true);
    return () => { document.removeEventListener("click", click, true); document.removeEventListener("pointermove", move, true); };
  }, []);
  const s = useStore((st) => ({ leftOpen: st.leftOpen, leftTab: st.leftTab, view: st.view, tool: st.mapTool, right: st.right, pop: st.popover }));
  const off: string[] = useStore((st) => (st.org as any)?.extensions?.disabled || []);
  const u = org?.user || {};
  const initials = u.initials || (u.name ? u.name.split(/\s+/).map((w: string) => w[0]).join("").slice(0, 2).toUpperCase() : "");
  const pop = (k: "profile" | "basemap" | "project" | "search" | "selection") => (e: React.MouseEvent) => { e.stopPropagation(); set({ popover: s.pop === k ? null : k, ctxMenu: null }); };
  const saved = p?.team
    ? (p.team.editing ? (p.dirty ? "Team · editing · not saved" : p.team.unshared ? "Team · editing · not shared" : "Team · editing") : `Team · read-only · version ${p.team.version}`)
    : p?.dirty ? "Edited · not saved" : p?.path ? "Saved" : "Not saved yet";

  async function undo(redo = false) {
    if (get().view === "layout") { layoutUndo(redo); return; }
    try {
      const r = await call<any>(redo ? "redo" : "undo");
      const label = redo ? r.redone : r.undone;
      if (!label) { toast(redo ? "Nothing to redo" : "Nothing to undo"); return; }
      applyState(r.state);
      bump("all");
      refreshHistory();
      toast(`${redo ? "Redid" : "Undid"} ${label}`);
    } catch (e: any) { toast(e.message); }
  }

  return (
    <header ref={ref} className={`bar glass${floating ? " floating" : ""}`} style={box} onPointerDown={(e) => startPanelDrag("toolbar", e, ref.current)}>
      <span className="grip" title={floating ? "Drag to move the toolbar. Drag it to the top edge to dock it." : "Drag to pull the toolbar off the top edge"} aria-hidden="true"><I n="grip" size={14} /></span>
      <button className="tb" aria-pressed={s.leftOpen} title="Contents" aria-label="Show contents" onClick={() => (get().docks.left.mode === "window" ? focusPanel("left") : set({ leftOpen: !s.leftOpen }))}><I n="side" /></button>
      <button className="tbtn" aria-expanded={s.pop === "project"} aria-label="Project menu" title="Project menu. Double-click for project settings (name, coordinate system)." onClick={pop("project")} onDoubleClick={() => set({ popover: null, modal: { kind: "settings" } })}>
        <b>{p?.name ?? "GIS Pro"} <I n="chev" size={12} style={{ transform: "rotate(90deg)" }} /></b>
        <small className={p?.dirty ? "dirty" : ""}>{saved}</small>
      </button>
      <div className="tgrp hide-p" role="group" aria-label="Project">
        <button className="tb" title="Save project (Ctrl S)" aria-label="Save project" onClick={() => saveProject()}><I n="save" /></button>
        <button className="tb" title={p?.undo_label ? `Undo ${p.undo_label} (Ctrl Z)` : "Undo (Ctrl Z)"} aria-label="Undo" onClick={() => undo()} disabled={s.view !== "layout" && !p?.can_undo}><I n="undo" /></button>
        <button className="tb" title="Redo (Ctrl Y)" aria-label="Redo" onClick={() => undo(true)} disabled={s.view !== "layout" && !p?.can_redo}><I n="redo" /></button>
      </div>
      <div className="seg" role="group" aria-label="View">
        <button aria-pressed={s.view === "map"} onClick={() => set({ view: "map", right: get().right === "layout" ? null : get().right })}>Map</button>
        <button aria-pressed={s.view === "layout"} onClick={() => set({ view: "layout", right: "layout" })}>Layout</button>
      </div>
      <div className="div d2" />
      <div className="tgrp" role="group" aria-label="Map tools">
        <div className="tbhover">
          <button className="tb" aria-pressed={s.tool === "select"} title="Select (S). Point at it for selection by attribute or location, Select all, Clear and Export." aria-label="Select" aria-haspopup="menu" onClick={() => set({ mapTool: "select" })}><I n="cursor" /></button>
          <SelectMenu />
        </div>
        <div className="tbhover">
          <button className="tb" aria-pressed={s.tool === "measure"} title="Measure (M). Point at it for distance, area, radius, direction, location or a feature." aria-label="Measure" aria-haspopup="menu" onClick={() => set({ mapTool: s.tool === "measure" ? "select" : "measure" })}><I n={MEASURES.find((m) => m[0] === mmode)?.[2] || "ruler"} /></button>
          <div className="tbdrop glass" role="menu" aria-label="Measure">
            {MEASURES.map(([k, t, icon, hint]) => (
              <button key={k} role="menuitemradio" aria-checked={s.tool === "measure" && mmode === k} className="row" onClick={(e) => { set({ measureMode: k, mapTool: "measure" }); (e.currentTarget as HTMLElement).blur(); }}>
                <I n={icon} /><span><b>{t}</b><small>{hint}</small></span>
              </button>
            ))}
          </div>
        </div>
        <div className="tbhover">
          <button className="tb" aria-pressed={s.tool === "edit"} title="Edit features (E). Point at it for Create (with COGO) and Modify." aria-label="Edit features" aria-haspopup="menu" onClick={() => { if (s.tool === "edit") { set({ mapTool: "select" }); if (s.right === "edit") set({ right: null }); } else { set({ mapTool: "edit" }); openRight("edit"); } }}><I n="pen" /></button>
          <div className="tbdrop glass" role="menu" aria-label="Edit">
            <button role="menuitem" className="row" onClick={(e) => { setEdit({ tab: "create", cogoDraw: null }); set({ mapTool: "edit" }); openRight("edit"); (e.currentTarget as HTMLElement).blur(); }}>
              <I n="plus" /><span><b>Create</b><small>Draw points, lines and polygons with arcs, tangent curves and right angles, or build them with COGO</small></span>
            </button>
            <button role="menuitem" className="row" onClick={(e) => { setEdit({ tab: "modify", cogoDraw: null }); set({ mapTool: "edit" }); openRight("edit"); (e.currentTarget as HTMLElement).blur(); }}>
              <I n="pen" /><span><b>Modify</b><small>Reshape, move, rotate, split, merge or delete the selection</small></span>
            </button>
          </div>
        </div>
      </div>
      <span className="sp" />
      <button className="tb" aria-pressed={s.pop === "search"} title="Search places (Ctrl F)" aria-label="Search places" onClick={pop("search")}><I n="search" /></button>
      <button className="tb hide-p" aria-pressed={s.right === "add" || s.right === "web"} title="Add data: create new point, line or polygon data, or add files, web imagery and features, services, databases" aria-label="Add data" onClick={() => showRight("add")}><I n="plus" /></button>
      <button className="tb hide-p" aria-pressed={s.pop === "basemap"} title="Basemap" aria-label="Basemap" onClick={pop("basemap")}><I n="stack" /></button>
      <button className="tb hide-p" aria-pressed={s.right === "map"} title="Map settings: coordinate reference system, datum, units" aria-label="Map settings" onClick={() => showRight("map")}><I n="globe" /></button>
      <div className="div hide-p" />
      <button className="tb lab" aria-pressed={s.right === "tools"} title="Toolbox" aria-label="Toolbox" onClick={() => showRight("tools")}><I n="box" /><span>Toolbox</span></button>
      {!off.includes("agent") && <button className="tb ai lab" aria-pressed={s.right === "ai"} title="Agent (Ctrl K)" aria-label="Agent" onClick={() => showRight("ai")}><I n="spark" /><span>Agent</span></button>}
      <button className="tb hide-p" title="Share or package the project" aria-label="Share" onClick={() => set({ modal: { kind: "share" } })}><I n="share" /></button>
      {floating && <button className="tb" title="Dock the toolbar at the top" aria-label="Dock the toolbar" onClick={() => setDock("toolbar", "docked")}><I n="dockt" /></button>}
      <button className="av" aria-expanded={s.pop === "profile"} aria-label="Profile" title={u.name || "Profile"} onClick={pop("profile")}>{u.avatar ? <img src={u.avatar} alt="" /> : initials || <I n="user" size={16} />}</button>
    </header>
  );
}

export async function reloadAll() {
  await refreshState();
  bump("all");
}
