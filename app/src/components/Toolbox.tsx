import { useMemo, useState } from "react";
import { I } from "../icons";
import { call } from "../engine";
import { copyText } from "../actions";
import { refreshHistory, set, toast, useStore } from "../store";
import { openTool } from "./ToolDialog";

export const CAT_COLOR: Record<string, string> = { Analysis: "#0a84ff", Raster: "#30b0c7", Network: "#ff9f0a", "3D and lidar": "#5e5ce6", Imagery: "#34c759", Data: "#8e8e93", Cartography: "#ff375f", Statistics: "#bf5af2", GeoAI: "#af52de" };

export function Toolbox() {
  const tab = useStore((s) => s.toolTab);
  return (
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      <div className="pseg" role="group">
        {(["tools", "history"] as const).map((t) => (
          <button key={t} aria-pressed={tab === t} onClick={() => { set({ toolTab: t }); if (t !== "tools") refreshHistory(); }}>{t[0].toUpperCase() + t.slice(1)}</button>
        ))}
      </div>
      {tab === "tools" ? <Tools /> : <History />}
    </div>
  );
}

function Tools() {
  const cats = useStore((s) => s.tools);
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("All");
  const unique = useMemo(() => new Set(cats.flatMap((c) => c.tools.map((t) => t.name))).size, [cats]);
  const ql = q.trim().toLowerCase();
  return (
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      <div style={{ padding: "0 12px 8px" }}><input type="search" placeholder={`Search ${unique} tools`} aria-label="Search tools" style={{ width: "100%" }} value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <div className="cats">
        {["All", ...cats.map((c) => c.name)].map((c) => <button key={c} aria-pressed={c === cat} onClick={() => setCat(c)}>{c}</button>)}
      </div>
      <div className="pb">
        {cats.filter((c) => cat === "All" || c.name === cat).map((c) => {
          const list = c.tools.filter((t) => !ql || `${t.label} ${t.name} ${t.description} ${c.name}`.toLowerCase().includes(ql));
          if (!list.length) return null;
          return (
            <div key={c.name}>
              <div className="grp">{c.name}</div>
              {list.map((t) => (
                <button key={c.name + t.name} className="row tool" title={t.description} onClick={() => openTool(t)}>
                  <span className="ic" style={{ background: CAT_COLOR[c.name] || "#8e8e93" }}><I n="box" size={16} /></span>
                  <span><b>{t.label}</b><small>{t.description}</small></span>
                </button>
              ))}
            </div>
          );
        })}
        {ql && !cats.some((c) => c.tools.some((t) => `${t.label} ${t.name} ${t.description}`.toLowerCase().includes(ql))) && (
          <p className="note" style={{ padding: 8 }}>No tools match. Ask the agent instead.</p>
        )}
      </div>
    </div>
  );
}

function History() {
  const hist = useStore((s) => s.history);
  const jobs = useStore((s) => s.jobs);
  // running and failed background tools show at the top; finished ones are already History entries
  const live = jobs.filter((j) => j.status !== "done").slice().reverse();
  async function copyAll() {
    try { copyText(await call<string>("history.python"), "Python copied"); } catch (e: any) { toast(e.message); }
  }
  async function saveScript() {
    try {
      const r = await call<any>("history.save");
      toast(`Saved ${String(r.path).split(/[\\/]/).pop()} to the scripts folder`);
    } catch (e: any) { toast(e.message); }
  }
  return (
    <div className="pb hist">
      {live.map((j) => (
        <div key={j.id} className="job">
          <h4>{j.label} <small>· {j.status === "running" ? `${Math.round(j.progress)}%` : j.status} · {j.who} · {new Date(j.started).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</small></h4>
          {j.status === "running" && <div className="prog"><div style={{ width: `${j.progress}%` }} /></div>}
          {j.message && <p className={`note${j.status === "failed" ? " err" : ""}`} style={{ margin: "4px 0 0" }}>{j.message}</p>}
          {j.status === "running" && <div className="acts" style={{ marginTop: 6 }}><button className="btn sm" onClick={() => call("jobs.cancel", { id: j.id }).then(() => toast("Cancelling…"))}>Cancel</button></div>}
        </div>
      ))}
      {hist.length ? (
        <>
          <div className="acts" style={{ margin: "6px 0" }}>
            <button className="btn" onClick={copyAll}>Copy as Python</button>
            <button className="btn" onClick={saveScript}>Save as script</button>
          </div>
          {hist.slice().reverse().map((h) => (
            <div key={h.id}>
              <h4>{h.title} <small>· {h.who} · {new Date(h.time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}{h.seconds != null ? ` · ${h.seconds}s` : ""}</small></h4>
              {h.summary && <p className="note" style={{ margin: "0 0 4px" }}>{h.summary}</p>}
              <pre>{h.python}</pre>
            </div>
          ))}
        </>
      ) : !live.length && <p className="note">Every step you or the agent take is saved here as Python you can rerun. Long tools show their progress here while they run.</p>}
    </div>
  );
}

