// A panel (attribute table, Contents or the side pane) on its own in a separate window.
// It has its own store, kept in step with the main window over the bus; anything that needs the map
// (zooming, dialogs, georeferencing) is handed to the main window.
import { useEffect } from "react";
import { call } from "../engine";
import { get, set, toast, useStore } from "../store";
import { closeThisWindow, dockBack, focusThisWindow, isDockingBack, onBus, post, startBus, type WindowPanel } from "../bus";
import { AttributeSheet } from "./AttributeSheet";
import { LeftPane } from "./LeftPane";
import { RightPane } from "./Chrome";
import { ContextMenu } from "./Popovers";

const NAMES: Record<WindowPanel, string> = { sheet: "Attribute table", left: "Contents", right: "Toolbox and agent" };

export function PanelWindow({ panel, layer }: { panel: WindowPanel; layer?: string }) {
  const ready = useStore((s) => s.ready);
  const t = useStore((s) => s.toast);
  const title = useStore((s) => (panel === "sheet" ? s.project?.layers.find((l) => l.id === s.sheet?.layer)?.name : null));
  useEffect(() => {
    document.documentElement.dataset.theme = get().theme;
    document.body.classList.add("panel-window");
    (async () => {
      await startBus();
      onBus((m) => {
        if (m.t === "theme") document.documentElement.dataset.theme = m.theme;
        else if (m.t === "focus" && m.panel === panel) focusThisWindow();
        else if (m.t === "main-closed") closeThisWindow();
        else if (m.t === "close-panel" && m.panel === panel) dockBack();
      });
      const [st, org, tools, ci] = await Promise.all([call<any>("project.state"), call("org.get"), call("tools.list"), call<any>("crs.info").catch(() => null)]);
      const { applyCrsInfo } = await import("../geo");
      applyCrsInfo(ci);
      set({ project: st, org, tools, crsInfo: ci, units: org.units || "feet", areaUnits: org.area_units || "auto", coordFmt: org.coord_format || "map", ready: true, leftOpen: true, ...(panel === "sheet" && layer ? { sheet: { layer } } : {}) });
      post({ t: "hello", panel }); // the main window answers with the shared interface state
      const bye = () => { if (!isDockingBack()) post({ t: "panel-closed", panel }); };
      addEventListener("pagehide", bye);
      const { inTauri } = await import("../engine");
      if (inTauri) {
        const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
        await getCurrentWebviewWindow().onCloseRequested(() => { bye(); });
      }
    })().catch((e) => toast(e.message));
    const close = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest(".pop")) set({ ctxMenu: null }); };
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, []);
  useEffect(() => { document.title = `${title || NAMES[panel]} · Magis`; }, [title]);
  if (!ready) return <div className="boot"><div className="card"><p className="note" style={{ margin: 0 }}>Opening {NAMES[panel].toLowerCase()}…</p></div></div>;
  return (
    <>
      {panel === "sheet" && <AttributeSheet windowed />}
      {panel === "left" && <LeftPane windowed />}
      {panel === "right" && <RightPane windowed />}
      <ContextMenu />
      <div className={`toast glass${t ? " on" : ""}`} role="status">{t?.text}</div>
    </>
  );
}
