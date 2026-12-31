import { useEffect, useState } from "react";
import { call, inTauri, on, startEvents } from "./engine";
import { afterProjectChange, addData, newProject, openProject } from "./actions";
import { bump, get, refreshHistory, refreshState, set, toast, useStore } from "./store";
import { focusThisWindow, onBus, post, sharedState, startBus } from "./bus";
import { setDock } from "./dock";
import { MapView } from "./components/MapView";
import { TopBar } from "./components/TopBar";
import { LeftPane } from "./components/LeftPane";
import { RightPane, ScalePill, ZoomControls } from "./components/Chrome";
import { AttributeSheet } from "./components/AttributeSheet";
import { LayoutView } from "./components/Layout";
import { BasemapPop, ContextMenu, ProfilePop, ProjectMenu, SearchPop, useGlobalKeys } from "./components/Popovers";
import { ToolDialog } from "./components/ToolDialog";
import { FileBrowser, Modals } from "./components/Modals";
import { CrsHost } from "./components/CrsPicker";
import { TeamWatch } from "./components/Teams";
import { Splash, SKIP_START, type Recent } from "./components/Splash";

export default function App() {
  const ready = useStore((s) => s.ready);
  const err = useStore((s) => s.engineError);
  const view = useStore((s) => s.view);
  const pop = useStore((s) => s.popover);
  const t = useStore((s) => s.toast);
  const [info, setInfo] = useState<any>(null);
  const [boot, setBoot] = useState<[number, string]>([0.02, "Starting…"]);
  // after loading, the splash asks which project to work on (unless that's turned off)
  const [started, setStarted] = useState(() => localStorage.getItem(SKIP_START) === "1");
  const [recent, setRecent] = useState<Recent[]>([]);
  const [choosing, setChoosing] = useState(false);
  const project = useStore((s) => s.project);
  useEffect(() => { if (ready && !started) call<Recent[]>("project.recent").then((r) => setRecent(r || [])).catch(() => setRecent([])); }, [ready]);
  const choose = (f: () => Promise<void>) => async () => {
    const before = get().project?.path;
    setChoosing(true);
    try { await f(); } finally { setChoosing(false); }
    if (get().project?.path !== before) setStarted(true);
  };
  useGlobalKeys();

  const theme = useStore((s) => s.theme);
  useEffect(() => { document.documentElement.dataset.theme = theme; localStorage.setItem("gispro.theme", theme); post({ t: "theme", theme }); }, [theme]);
  const toolbarDocked = useStore((s) => s.docks.toolbar.mode === "docked");
  const toolbarY = useStore((s) => s.docks.toolbar.geo?.y ?? 12);
  useEffect(() => {
    const st = document.documentElement.style;
    st.setProperty("--bar", toolbarDocked ? "64px" : "0px");
    st.setProperty("--popy", toolbarDocked ? "calc(var(--top) + 64px)" : `${Math.min(innerHeight - 300, toolbarY + 60)}px`);
  }, [toolbarDocked, toolbarY]);
  // the side pane's layout and georeference tools work on this window's map, so they come back in
  const rightView = useStore((s) => s.right);
  useEffect(() => {
    if ((rightView === "layout" || rightView === "georef" || rightView === "edit") && get().docks.right.mode === "window") {
      post({ t: "close-panel", panel: "right" });
      setDock("right", "docked");
    }
  }, [rightView]);
  useEffect(() => {
    startBus();
    const off = onBus(async (m) => {
      if (m.t === "hello") post({ t: "ui", patch: sharedState() });
      else if (m.t === "zoom" && m.bounds) { const { fitBounds } = await import("./mapctl"); fitBounds(m.bounds, m.opts || { maxZoom: 19 }); }
      else if (m.t === "dialogs") { set({ modal: m.modal ?? get().modal, dialog: m.dialog ?? get().dialog }); focusThisWindow(); }
      else if (m.t === "dock-back") { setDock(m.panel, "docked"); if (m.panel === "sheet") set({ view: "map" }); if (m.panel === "left") set({ leftOpen: true }); }
      else if (m.t === "panel-closed") {
        if (get().docks[m.panel as "sheet"].mode !== "window") return;
        setDock(m.panel, "docked");
        if (m.panel === "sheet") set({ sheet: null });
      }
    });
    // panel windows left over from before a reload have no main window to dock into
    for (const p of ["sheet", "left", "right"] as const) if (get().docks[p].mode === "window") setDock(p, "docked");
    const bye = () => post({ t: "main-closed" });
    addEventListener("pagehide", bye);
    return () => { off(); removeEventListener("pagehide", bye); };
  }, []);
  useEffect(() => {
    let alive = true;
    (async function boot() {
      setBoot([0.06, "Starting the GIS Pro engine…"]);
      await startEvents();
      for (let i = 0; alive; i++) {
        try {
          const inf = await call("engine.info");
          setInfo(inf);
          break;
        } catch (e: any) {
          // the engine is starting (GDAL and Python take a few seconds): creep towards 45%
          setBoot([Math.min(0.45, 0.08 + i * 0.05), i > 5 ? `Still starting the engine… ${e.message || ""}` : "Starting the GIS Pro engine…"]);
          set({ engineError: inTauri ? `Starting the GIS Pro engine… ${i > 5 ? e.message : ""}` : e.message });
          await new Promise((r) => setTimeout(r, 1500));
        }
      }
      setBoot([0.55, "Loading your settings and tools…"]);
      const [st, org, tools] = await Promise.all([call("project.state"), call("org.get"), call("tools.list")]);
      set({ org, tools, units: org.units || "feet", areaUnits: org.area_units || "auto", coordFmt: org.coord_format || "map", engineError: null });
      setBoot([0.75, st?.name ? `Opening ${st.name}…` : "Opening the project…"]);
      await afterProjectChange(st);
      setBoot([1, "Ready"]);
      set({ ready: true, current: st.layers.find((l: any) => l.kind === "vector")?.id ?? null });
      refreshHistory();
    })();
    const offs = [
      on("job.progress", (j) => set((s) => ({ jobs: s.jobs.some((x) => x.id === j.id) ? s.jobs.map((x) => (x.id === j.id ? { ...x, ...j } : x)) : [{ ...j, status: "running", label: j.tool, who: "", started: new Date().toISOString() }, ...s.jobs] }))),
      on("job.done", async (j) => {
        await refreshState();
        bump(j.result?.outputs?.length ? j.result.outputs.map((o: any) => o.id) : "all");
        if (j.result?.table) set({ modal: { kind: "result", data: j.result } });
        refreshHistory();
        toast(j.status === "done" ? j.message || `${j.label} finished` : `${j.label} ${j.status}: ${j.error || j.message || ""}`);
      }),
      on("files.dropped", async (paths: string[]) => { for (const p of paths) await addData(p); }),
      on("engine.status", (s: any) => {
        if (s?.status === "restarted") { toast("The engine restarted. Your saved project is reloaded."); refreshState().then(() => bump("all")); }
        if (s?.status === "stopped") set({ engineError: "The GIS Pro engine stopped. Restarting…" });
        if (s?.status === "ready") set({ engineError: null });
      }),
    ];
    const close = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest(".pop")) set({ popover: null, ctxMenu: null });
    };
    document.addEventListener("click", close);
    // browser-mode drag and drop has no file paths, so only the shell supports dropping files
    return () => { alive = false; offs.forEach((f) => f()); document.removeEventListener("click", close); };
  }, []);

  const start = ready && !started ? {
    current: project ? { name: project.name, path: project.path } : null, recent, busy: choosing,
    onContinue: () => setStarted(true), onNew: choose(newProject), onOpen: (p?: string) => choose(() => openProject(p))(),
  } : null;
  const splash = <Splash progress={boot[0]} status={boot[1]} error={!ready && err && !inTauri ? err : null} done={ready && started} start={start}
    hint={!ready && err && !inTauri ? <pre>cd engine{"\n"}pixi run http</pre> : null} />;
  if (!ready) return splash;
  return (
    <>
      {splash}
      <MapView />
      {view === "layout" && <LayoutView />}
      <TopBar />
      <LeftPane />
      <RightPane />
      <ZoomControls />
      <ScalePill />
      {view === "map" && <AttributeSheet />}
      {pop === "profile" && <ProfilePop />}
      {pop === "basemap" && <BasemapPop />}
      {pop === "project" && <ProjectMenu />}
      {pop === "search" && <SearchPop />}
      <SnapHint />
      <ContextMenu />
      <ToolDialog />
      <Modals />
      <CrsHost />
      <TeamWatch />
      <FileBrowser />
      {err && <div className="banner glass" style={{ top: "auto", bottom: 70 }}>{err}</div>}
      <div className={`toast glass${t ? " on" : ""}`} role="status">{t?.text}</div>
    </>
  );
}

/** Outline of the docked position a dragged panel will snap into. */
function SnapHint() {
  const snap = useStore((s) => s.snap);
  if (!snap) return null;
  const g = snap.geo;
  return <div className="snaphint" style={{ left: g.x, top: g.y, width: g.w, height: g.h }}><span>Release to dock</span></div>;
}
