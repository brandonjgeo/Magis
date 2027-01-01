// The loading screen: Magis's logo over quiet contour lines, and a progress bar that follows the
// real start-up steps. When everything is ready it asks what to work on: a new project, the one that
// was open last time, another project, or one of the recent ones.
import { useEffect, useState } from "react";
import { I } from "../icons";
import { About } from "./CatalogMenus";

export type Recent = { path: string; name: string; opened?: string };
export type Start = {
  current: { name: string; path?: string | null } | null;
  recent: Recent[];
  busy?: boolean;
  onContinue: () => void;
  onNew: () => void;
  onOpen: (path?: string) => void;
};
type Props = { progress: number; status: string; error?: string | null; done: boolean; hint?: React.ReactNode; start?: Start | null };

export const SKIP_START = "magis.start.skip";

export function Splash({ progress, status, error, done, hint, start }: Props) {
  const [about, setAbout] = useState(false);
  const [skip, setSkip] = useState(() => localStorage.getItem(SKIP_START) === "1");
  useEffect(() => { localStorage.setItem(SKIP_START, skip ? "1" : "0"); }, [skip]);
  useEffect(() => {
    if (!start || start.busy) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector(".splash-about")) start.onContinue(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [start]);
  if (done) return null;
  const pct = Math.round(Math.max(0, Math.min(1, progress)) * 100);
  const recent = (start?.recent || []).filter((r) => r.path !== start?.current?.path).slice(0, 5);
  return (
    <div className={"splash" + (start ? " choosing" : "")} role={start ? "dialog" : "status"} aria-live="polite" aria-label={start ? "Choose a project" : "Magis is starting"}>
      <div className="contours" aria-hidden="true" />
      <div className="splash-center">
        <img className="logo" src="./logo.svg" width={72} height={72} alt="" />
        <h1>Magis Desktop</h1>
        {!start ? (
          <>
            <div className="sbar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
              <i style={{ width: `${pct}%` }} />
            </div>
            <p className="st">{error || status}</p>
            {hint}
          </>
        ) : (
          <div className="start" aria-busy={start.busy}>
            <div className="start-main">
              <button className="sbtn" disabled={start.busy} onClick={start.onNew}><I n="plus" /><span><b>New project</b><small>An empty map, saved in a folder you choose</small></span></button>
              <button className="sbtn" disabled={start.busy} onClick={() => start.onOpen()}><I n="folder" /><span><b>Open a project…</b><small>A .magis project or a .magisx package</small></span></button>
            </div>
            <div className="start-recent">
              <div className="sgrp">Previous projects</div>
              {start.current && (
                <button className="srow on" autoFocus disabled={start.busy} onClick={start.onContinue}>
                  <span><b>{start.current.name}</b><small>{start.current.path ? `Open last time · ${start.current.path}` : "Open last time"}</small></span><span className="kbd">Enter</span>
                </button>
              )}
              {recent.map((r) => (
                <button key={r.path} className="srow" disabled={start.busy} onClick={() => start.onOpen(r.path)} title={r.path}>
                  <span><b>{r.name}</b><small>{r.opened ? new Date(r.opened).toLocaleDateString() + " · " : ""}{r.path}</small></span>
                </button>
              ))}
              {!start.current && !recent.length && <p className="st">No projects yet. Start a new one, or open one you have.</p>}
            </div>
            <div className="sfootrow">
              <label className="sskip"><input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} />Next time, open the last project without asking</label>
              <button type="button" className="sabout" onClick={() => setAbout(true)}><I n="info" size={14} />About Magis</button>
            </div>
          </div>
        )}
      </div>
      {about && <div className="splash-about"><About onClose={() => setAbout(false)} /></div>}
      <p className="splash-quote">There's more to every place.</p>
      <footer className="splash-foot">
        Developed with <span className="heart" aria-label="love">❤️</span> in Sacramento, California by Brandon George
      </footer>
    </div>
  );
}
