import { useEffect, useRef, useState } from "react";
import { PipelinesPane } from "./PipelinesPane";
import { createPortal } from "react-dom";
import { insets, panelStyle, rightWidth, setDock, startPanelDrag, startPanelResize } from "../dock";
import { dockBack, popOut } from "../bus";
import { I, NorthArrow } from "../icons";
import { ctl, onView } from "../mapctl";
import { crsUnit, fmt, fmtLonLat, lonLat, scaleText, UNIT_ORDER } from "../geo";
import { setUnits } from "../actions";
import { set, setRight, useStore } from "../store";
import { Agent } from "./Agent";
import { Toolbox } from "./Toolbox";
import { InfoPane } from "./InfoPane";
import { LayoutPane } from "./Layout";
import { GeorefPane } from "./GeorefPane";
import { EditPane } from "./EditPane";
import { AddPane } from "./AddPane";
import { MapSettings } from "./MapSettings";
import { Extensions } from "./Extensions";
import { Teams } from "./Teams";

const TITLES: Record<string, string> = { ai: "Agent", tools: "Toolbox", info: "Feature details", layout: "Layout", georef: "Georeference", edit: "Edit", web: "Add data", add: "Add data", map: "Map settings", ext: "Extensions", team: "Share with team", pipelines: "Pipelines" };

export function RightPane({ windowed = false }: { windowed?: boolean }) {
  const right0 = useStore((s) => s.right);
  const right = windowed ? right0 || "ai" : right0;
  const away = useStore((s) => s.docks.right.mode === "window");
  const [shown, setShown] = useState(right);
  const agentSet = useStore((s) => s.agentSettings);
  const laySet = useStore((s) => s.layoutSettings);
  useEffect(() => { if (right) setShown(right); }, [right]);
  const floating = useStore((s) => s.docks.right.mode === "float");
  const box = useStore((s) => panelStyle(s, "right"));
  const ref = useRef<HTMLElement>(null);
  if (away && !windowed) return null;
  return (
    <aside id="right" ref={ref} className={`pane glass${right ? "" : " closed"}${shown === "add" || shown === "web" ? " wide" : ""}${floating && !windowed ? " floating" : ""}${windowed ? " windowed" : ""}`} aria-label="Side pane" style={windowed ? undefined : box}>
      {windowed && <div className="wtabs" role="tablist" aria-label="Show">
        {(["ai", "tools", "info"] as const).map((k) => <button key={k} role="tab" aria-selected={shown === k} onClick={() => set({ right: k })}>{TITLES[k]}</button>)}
      </div>}
      <div className={`ph${windowed ? "" : " drag"}`} onPointerDown={windowed ? undefined : (e) => startPanelDrag("right", e, ref.current)} title={windowed ? undefined : "Drag to move. Drag to the right edge to dock it again."}>
        <h2>{shown === "ai" && agentSet ? "Agent settings" : shown === "layout" && laySet ? "Page setup" : TITLES[shown || "ai"]}</h2>
        {shown === "ai" && <button className="x" aria-label={agentSet ? "Back to the agent" : "Agent settings"} title={agentSet ? "Back to chat" : "Agent settings"} aria-pressed={agentSet} onClick={() => set({ agentSettings: !agentSet })}><I n={agentSet ? "chev" : "gear"} size={15} style={agentSet ? { transform: "rotate(180deg)" } : undefined} /></button>}
        {shown === "layout" && <button className="x" aria-label={laySet ? "Back to the layout" : "Page setup and map series"} title={laySet ? "Back" : "Page setup and map series"} aria-pressed={laySet} onClick={() => set({ layoutSettings: !laySet })}><I n={laySet ? "chev" : "gear"} size={15} style={laySet ? { transform: "rotate(180deg)" } : undefined} /></button>}
        {windowed
          ? <button className="x" title="Put this pane back in the main window" aria-label="Dock in the main window" onClick={dockBack}><I n="dockr" size={14} /></button>
          : <>
            <button className="x" title={floating ? "Dock on the right" : "Float this pane"} aria-label={floating ? "Dock the pane on the right" : "Float the pane"} onClick={() => (floating ? setDock("right", "docked") : setDock("right", "float", { x: innerWidth - rightWidth() - 90, y: 110, w: rightWidth(), h: Math.min(680, innerHeight - 160) }))}><I n={floating ? "dockr" : "float"} size={14} /></button>
            <button className="x" title="Open this pane in its own window" aria-label="Open the pane in a new window" onClick={() => popOut("right")}><I n="popout" size={14} /></button>
            <button className="x" aria-label="Close pane" onClick={() => set({ right: null })}><I n="x" size={14} /></button>
          </>}
      </div>
      <div style={{ display: shown === "ai" ? "flex" : "none", flexDirection: "column", flex: 1, minHeight: 0 }}><Agent /></div>
      {shown === "tools" && <Toolbox />}
      {shown === "info" && <div className="pb"><InfoPane /></div>}
      {shown === "layout" && <div className="pb"><LayoutPane /></div>}
      {shown === "georef" && <div className="pb"><GeorefPane /></div>}
      {shown === "edit" && <EditPane />}
      {(shown === "web" || shown === "add") && <AddPane />}
      {shown === "map" && <MapSettings />}
      {shown === "ext" && <Extensions />}
      {shown === "team" && <Teams />}
      {shown === "pipelines" && <PipelinesPane />}
      {floating && !windowed && <div className="rgrip" title="Drag to resize" onPointerDown={(e) => startPanelResize("right", e)} />}
    </aside>
  );
}

export function ZoomControls() {
  const ins = useStore((s) => insets(s));
  const scene = useStore((s) => s.scene);
  const exag = useStore((s) => s.exaggeration);
  const globe = useStore((s) => s.globe);
  const [sceneOpts, setSceneOpts] = useState(false);
  const view = useStore((s) => s.view);
  const right = useStore((s) => !!s.right);
  const [v, setV] = useState<any>(null);
  useEffect(() => onView(setV), []);
  if (view === "layout") return null;
  const bearing = v?.bearing || 0;
  // drag the dial: sideways rotates, up and down tilts
  function dial(e: React.PointerEvent<HTMLButtonElement>) {
    const m = ctl.map;
    if (!m) return;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const x0 = e.clientX, y0 = e.clientY, b0 = m.getBearing(), p0 = m.getPitch();
    let moved = false;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - x0, dy = ev.clientY - y0;
      if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
      if (moved) m.jumpTo({ bearing: b0 - dx * 1.2, pitch: Math.max(0, Math.min(80, p0 - dy * 0.6)) });
    };
    const upH = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", upH);
      if (!moved) m.easeTo({ bearing: 0, pitch: scene ? m.getPitch() : 0, duration: 400 });
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", upH);
  }
  return (
    <div className="mc glass" id="zoomc" style={{ right: ins.right }}>
      <button className="dial" aria-label={`Rotation ${Math.round(((bearing % 360) + 360) % 360)} degrees. Drag to rotate and tilt, click to face north`} title="Drag to rotate (sideways) and tilt (up and down). Click to face north." onPointerDown={dial}>
        <svg width="22" height="22" viewBox="0 0 22 22" style={{ transform: `rotate(${-bearing}deg)` }}>
          <circle cx="11" cy="11" r="9.5" fill="none" stroke="currentColor" strokeOpacity=".25" />
          <path d="M11 2.5l3.2 8.5H7.8z" fill="#ff3b30" /><path d="M11 19.5l3.2-8.5H7.8z" fill="currentColor" fillOpacity=".45" />
        </svg>
      </button>
      <button aria-pressed={globe} aria-label="Globe" title="Show the world as a globe" onClick={() => set({ globe: !globe })}><I n="globe" size={16} /></button>
      <button aria-pressed={scene} aria-label="3D view" title="3D view on terrain. Right-click for terrain options." style={{ fontSize: 12, fontWeight: 700 }} onClick={() => { set({ scene: !scene }); setSceneOpts(!scene); }} onContextMenu={(e) => { e.preventDefault(); setSceneOpts(!sceneOpts); }}>3D</button>
      {sceneOpts && scene && createPortal(
        <div className="sceneopts glass" style={{ right: ins.right + 58 }} onMouseLeave={() => setSceneOpts(false)}>
          <label className="fl" style={{ margin: 0 }}>Terrain exaggeration · {exag.toFixed(1)}×
            <input type="range" min={0.5} max={6} step={0.1} value={exag} onChange={(e) => set({ exaggeration: +e.target.value })} />
          </label>
          <p className="note" style={{ margin: "4px 0 0" }}>Uses the project's elevation raster if it has one, otherwise world terrain.</p>
        </div>, document.body
      )}
      <button aria-label="Zoom in" title="Zoom in" onClick={() => ctl.map?.zoomIn()}>+</button>
      <button aria-label="Zoom out" title="Zoom out" onClick={() => ctl.map?.zoomOut()}>−</button>
    </div>
  );
}

export function ScalePill() {
  const units = useStore((s) => s.units);
  const view = useStore((s) => s.view);
  const ins = useStore((s) => insets(s));
  const crs = useStore((s) => s.crsInfo);
  const coordFmt = useStore((s) => s.coordFmt);
  const [v, setV] = useState<any>(null);
  const [w, setW] = useState(innerWidth);
  useEffect(() => onView(setV), []);
  useEffect(() => { const f = () => setW(innerWidth); addEventListener("resize", f); return () => removeEventListener("resize", f); }, []);
  if (view === "layout" || !v) return null;
  const room = w - ins.right - ins.left;
  const sc = scaleText(v.lat, v.zoom, units);
  const unit = crs ? crsUnit() : "°";
  const ll = v.cursor && coordFmt !== "map" ? (unit === "°" ? v.cursor : lonLat(v.cursor[0], v.cursor[1])) : null;
  const xy = !v.cursor ? "" : ll ? fmtLonLat(ll[0], ll[1], coordFmt)
    : unit === "°" ? `${fmt(v.cursor[0], 5)}, ${fmt(v.cursor[1], 5)}` : `X ${fmt(v.cursor[0])} · Y ${fmt(v.cursor[1])} ${unit}`;
  const next = UNIT_ORDER[(UNIT_ORDER.indexOf(units) + 1) % UNIT_ORDER.length];
  return (
    <div className="glass" id="nscale" style={{ right: ins.right, bottom: ins.bottom > 12 ? ins.bottom - 2 : 24 }}>
      <button title="Reset north" aria-label="North arrow, click to face north" style={{ padding: 0 }} onClick={() => ctl.map?.easeTo({ bearing: 0, pitch: ctl.map.getPitch() })}><NorthArrow rotate={-v.bearing} /></button>
      <button title={`Show distances in ${next}`} onClick={() => setUnits(next)}>{sc.ratio} · {sc.dist}</button>
      {xy && room > 400 && <><span className="dv x" /><span className="xy">{xy}</span></>}
    </div>
  );
}

export { setRight };
