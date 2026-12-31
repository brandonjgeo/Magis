// SPDX-License-Identifier: Apache-2.0
// Pipelines: saved chains of toolbox steps (a spatial analytics workflow), made here or proposed by the agent,
// run now or on a schedule. Each run replaces the layers the last run made and keeps a log.
import { useEffect, useState } from "react";
import { I } from "../icons";
import { call, on } from "../engine";
import { applyState, get, set, toast, useStore } from "../store";
import { copyText } from "../actions";
import { findTool, openToolByName } from "./ToolDialog";

export type Pipeline = {
  id?: string; name: string; description?: string; enabled?: boolean; replace?: boolean; created_by?: string;
  steps: { title?: string; tool: string; params: any; label?: string; writes?: boolean }[];
  schedule: { kind: "off" | "interval" | "daily" | "weekly" | "on_open"; minutes?: number; at?: string; days?: number[] };
  schedule_text?: string; next_run?: string | null; last_run?: any; runs?: any[];
};
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const when = (s?: string | null) => (s ? new Date(s).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "");

/** Open the Pipelines pane, optionally with a new pipeline to review (from the agent or a plan). */
export function openPipeline(draft?: Pipeline | null, id?: string) {
  set({ right: "pipelines", pipelineDraft: draft || null, pipelineOpen: id || null } as any);
}

export function PipelinesPane() {
  const draft = useStore((s) => (s as any).pipelineDraft as Pipeline | null);
  const openId = useStore((s) => (s as any).pipelineOpen as string | null);
  const sig = useStore((s) => JSON.stringify(s.project?.pipelines || []));
  const [list, setList] = useState<Pipeline[]>([]);
  const [edit, setEdit] = useState<Pipeline | null>(null);
  const [running, setRunning] = useState<Record<string, boolean>>({});
  const load = () => call<Pipeline[]>("pipelines.list").then(setList).catch(() => setList([]));
  useEffect(() => { load(); }, [sig]);
  useEffect(() => { if (draft) { setEdit(draft); set({ pipelineDraft: null } as any); } }, [draft]);
  useEffect(() => { if (openId && list.length) { const p = list.find((x) => x.id === openId); if (p) setEdit(p); set({ pipelineOpen: null } as any); } }, [openId, list.length]);
  useEffect(() => on("pipeline.run", (ev: any) => {
    setRunning((r) => ({ ...r, [ev.id]: ev.status === "running" }));
    if (ev.status !== "running") {
      load();
      call<any>("project.state").then(applyState).catch(() => undefined);
      toast(ev.status === "done" ? `Pipeline ${ev.name} finished` : `Pipeline ${ev.name}: ${ev.error}`);
    }
  }), []);

  async function run(p: Pipeline) {
    if (!p.id) return;
    setRunning((r) => ({ ...r, [p.id!]: true }));
    try {
      const r = await call<any>("pipelines.run", { id: p.id });
      if (r.state) applyState(r.state);
      if (!r.log.ok) toast(r.log.error);
      load();
      if (edit?.id === p.id) setEdit(r.pipeline);
    } catch (e: any) { toast(e.message); } finally { setRunning((r) => ({ ...r, [p.id!]: false })); }
  }

  if (edit) return <Editor p={edit} running={!!(edit.id && running[edit.id])} onRun={run} onClose={() => { setEdit(null); load(); }} onSaved={(p) => { setEdit(p); load(); }} />;
  return (
    <div className="pb pipes">
      <p className="note" style={{ marginTop: 0 }}>A pipeline is a chain of toolbox steps you can run again, by hand or on a schedule: a nightly update, a weekly report, the same analysis on new data. The agent can build them too: ask it to "make this a pipeline that runs every Monday".</p>
      <div className="acts" style={{ marginBottom: 8 }}>
        <button className="btn pri" onClick={() => setEdit({ name: "", steps: [], schedule: { kind: "off" }, enabled: true, replace: true })}><I n="plus" size={14} /> New pipeline</button>
        <button className="btn" onClick={() => fromHistory().then((p) => p && setEdit(p))} title="Start from the tools you've run in this session">From History</button>
      </div>
      {!list.length && <p className="note">No pipelines yet.</p>}
      {list.map((p) => (
        <div key={p.id} className="card pipe">
          <div className="phead">
            <button className="lnk ttl" onClick={() => setEdit(p)}><b>{p.name}</b></button>
            {p.created_by === "Agent" && <span className="ent">agent</span>}
            <span className="sp" />
            <button className="btn sm" disabled={running[p.id!]} onClick={() => run(p)}>{running[p.id!] ? "Running…" : "Run"}</button>
          </div>
          <small className="mute">{p.steps.length} step{p.steps.length === 1 ? "" : "s"} · {p.enabled === false ? "schedule paused" : p.schedule_text}{p.next_run && p.enabled !== false ? ` · next ${when(p.next_run)}` : ""}</small>
          {p.last_run && <small className={p.last_run.ok ? "ok" : "err"}>{p.last_run.ok ? "✓" : "!"} Last run {when(p.last_run.at)} · {p.last_run.ok ? `${p.last_run.seconds} s` : p.last_run.error}</small>}
        </div>
      ))}
    </div>
  );
}

/** A pipeline from this session's History: every tool run, in order (results of one used by the next become $stepN). */
async function fromHistory(): Promise<Pipeline | null> {
  const h = (await call<any[]>("history.list").catch(() => [])).filter((x) => x.tool !== "edit" && findTool(x.tool));
  if (!h.length) { toast("Run some tools first: History is empty"); return null; }
  const made = new Map<string, number>();
  const steps = h.map((x, i) => {
    const params: any = {};
    for (const [k, v] of Object.entries(x.params || {})) params[k] = typeof v === "string" && made.has(v) ? `$step${made.get(v)}` : v;
    (x.outputs || []).slice(0, 1).forEach((o: string) => made.set(o, i + 1));
    return { title: x.title, tool: x.tool, params };
  });
  return { name: `${get().project?.name || "Project"} workflow`, steps, schedule: { kind: "off" }, enabled: true, replace: true };
}

function Editor({ p, running, onRun, onClose, onSaved }: { p: Pipeline; running: boolean; onRun: (p: Pipeline) => void; onClose: () => void; onSaved: (p: Pipeline) => void }) {
  const [d, setD] = useState<Pipeline>(p);
  const [texts, setTexts] = useState<string[]>(() => p.steps.map((s) => JSON.stringify(s.params, null, 1)));
  const [busy, setBusy] = useState(false);
  const [cmd, setCmd] = useState("");
  const [addTool, setAddTool] = useState("");
  useEffect(() => { setD(p); setTexts(p.steps.map((s) => JSON.stringify(s.params, null, 1))); }, [p]);
  const toolsByCat = useStore((s) => s.tools);
  const tools: any[] = [...new Map(toolsByCat.flatMap((c) => c.tools).map((t) => [t.name, t])).values()];  // a tool can sit in two categories
  const sch = d.schedule || { kind: "off" };
  const setSch = (x: Partial<Pipeline["schedule"]>) => setD({ ...d, schedule: { ...sch, ...x } as any });
  const move = (i: number, k: number) => {
    const j = i + k;
    if (j < 0 || j >= d.steps.length) return;
    const st = [...d.steps], tx = [...texts];
    [st[i], st[j]] = [st[j], st[i]]; [tx[i], tx[j]] = [tx[j], tx[i]];
    setD({ ...d, steps: st }); setTexts(tx);
  };
  async function save() {
    let steps;
    try { steps = d.steps.map((s, i) => ({ title: s.title, tool: s.tool, params: JSON.parse(texts[i] || "{}") })); } catch { toast("A step's parameters are not valid JSON"); return; }
    setBusy(true);
    try {
      const r = await call<Pipeline>("pipelines.save", { pipeline: { ...d, steps }, who: d.created_by || "You" });
      toast(`Saved ${r.name}${r.schedule.kind !== "off" ? `: ${r.schedule_text}` : ""}`);
      onSaved(r);
    } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  async function remove() {
    if (!d.id || !confirm(`Delete the pipeline ${d.name}? Its layers stay on the map.`)) return;
    try { await call("pipelines.delete", { id: d.id }); toast(`Deleted ${d.name}`); onClose(); } catch (e: any) { toast(e.message); }
  }
  return (
    <div className="pb pipes">
      <button className="lnk" onClick={onClose}>‹ All pipelines</button>
      {!d.id && p.created_by === "Agent" && <p className="note">The agent drafted this pipeline. Check the steps and the schedule, then save it.</p>}
      <label className="fl">Name<input value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} placeholder="Weekly floodplain parcels" autoFocus={!d.id} /></label>
      <label className="fl">What it does<textarea rows={2} value={d.description || ""} onChange={(e) => setD({ ...d, description: e.target.value })} /></label>
      <div className="grp">Steps</div>
      <p className="note" style={{ marginTop: 0 }}>Each step is a toolbox tool. Write <code>$step1</code>, <code>$step2</code>… as a layer to use an earlier step's result.</p>
      {d.steps.map((s, i) => (
        <div key={i} className="step pstep">
          <i>{i + 1}</i>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="phead"><b>{s.title || findTool(s.tool)?.label || s.tool}</b><span className="sp" />
              <button className="tb sm" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}><I n="up" size={13} /></button>
              <button className="tb sm" aria-label="Move down" style={{ transform: "rotate(180deg)" }} disabled={i === d.steps.length - 1} onClick={() => move(i, 1)}><I n="up" size={13} /></button>
              <button className="tb sm" aria-label="Remove step" onClick={() => { setD({ ...d, steps: d.steps.filter((_, k) => k !== i) }); setTexts(texts.filter((_, k) => k !== i)); }}><I n="x" size={13} /></button>
            </div>
            <textarea className="mono" rows={Math.min(6, (texts[i] || "").split("\n").length)} value={texts[i] || ""} onChange={(e) => setTexts(texts.map((t, k) => (k === i ? e.target.value : t)))} aria-label={`Step ${i + 1} parameters`} />
            {findTool(s.tool) && <button className="lnk" onClick={() => { try { openToolByName(s.tool, JSON.parse(texts[i] || "{}")); } catch { openToolByName(s.tool, {}); } }}>Open in tool dialog</button>}
          </div>
        </div>
      ))}
      <div className="acts">
        <select value={addTool} onChange={(e) => setAddTool(e.target.value)} aria-label="Tool to add" style={{ flex: 1, minWidth: 0 }}>
          <option value="">Add a step…</option>
          {tools.slice().sort((a, b) => a.label.localeCompare(b.label)).map((t) => <option key={t.name} value={t.name}>{t.label}</option>)}
        </select>
        <button className="btn sm" disabled={!addTool} onClick={() => {
          const t = tools.find((x) => x.name === addTool);
          const params = Object.fromEntries((t?.params || []).filter((x: any) => x.default !== undefined).map((x: any) => [x.name, x.default]));
          setD({ ...d, steps: [...d.steps, { tool: addTool, title: t?.label, params }] }); setTexts([...texts, JSON.stringify(params, null, 1)]); setAddTool("");
        }}>Add</button>
      </div>

      <div className="grp">Schedule</div>
      <select value={sch.kind} onChange={(e) => setSch({ kind: e.target.value as any, ...(e.target.value === "interval" ? { minutes: sch.minutes || 60 } : {}), ...(e.target.value === "daily" || e.target.value === "weekly" ? { at: sch.at || "06:00" } : {}), ...(e.target.value === "weekly" ? { days: sch.days || [0] } : {}) })} aria-label="Schedule">
        <option value="off">Only when I run it</option>
        <option value="interval">Every few minutes or hours</option>
        <option value="daily">Every day</option>
        <option value="weekly">Some days of the week</option>
        <option value="on_open">When the project opens</option>
      </select>
      {sch.kind === "interval" && <label className="fl">Every<select value={sch.minutes || 60} onChange={(e) => setSch({ minutes: +e.target.value })}>{[15, 30, 60, 120, 360, 720].map((m) => <option key={m} value={m}>{m < 60 ? `${m} minutes` : m === 60 ? "hour" : `${m / 60} hours`}</option>)}</select></label>}
      {(sch.kind === "daily" || sch.kind === "weekly") && <label className="fl">At<input type="time" value={sch.at || "06:00"} onChange={(e) => setSch({ at: e.target.value })} /></label>}
      {sch.kind === "weekly" && (
        <div className="days" role="group" aria-label="Days">
          {DAYS.map((n, i) => <button key={n} className="btn sm" aria-pressed={(sch.days || []).includes(i)} onClick={() => setSch({ days: (sch.days || []).includes(i) ? (sch.days || []).filter((x) => x !== i) : [...(sch.days || []), i] })}>{n}</button>)}
        </div>
      )}
      {sch.kind !== "off" && <label className="chk"><input type="checkbox" checked={d.enabled !== false} onChange={(e) => setD({ ...d, enabled: e.target.checked })} />Schedule on (untick to pause it)</label>}
      <label className="chk"><input type="checkbox" checked={d.replace !== false} onChange={(e) => setD({ ...d, replace: e.target.checked })} />Each run replaces the layers the last run made</label>
      {sch.kind !== "off" && <p className="note">Scheduled pipelines run while GIS Pro has this project open. To run one with GIS Pro closed, save the project and add the command below to Windows Task Scheduler, or to cron or launchd on a Mac.</p>}

      <div className="acts">
        <button className="btn pri" disabled={busy || !d.name.trim() || !d.steps.length} onClick={save}>{d.id ? "Save" : "Save pipeline"}</button>
        {d.id && <button className="btn" disabled={running} onClick={() => onRun(d)}>{running ? "Running…" : "Run now"}</button>}
        {d.id && <button className="btn" onClick={() => call<any>("pipelines.command", { id: d.id }).then((r) => setCmd(r.command)).catch((e) => toast(e.message))}>Command</button>}
        {d.id && <button className="btn danger" onClick={remove}>Delete</button>}
      </div>
      {cmd && <div className="cmdbox"><code>{cmd}</code><button className="tb sm" aria-label="Copy the command" onClick={() => copyText(cmd, "Command copied")}><I n="copy" size={13} /></button></div>}

      {(d.runs || []).length > 0 && <>
        <div className="grp">Runs</div>
        {(d.runs || []).slice().reverse().map((r: any, i: number) => (
          <details key={i} className="run">
            <summary><span className={r.ok ? "ok" : "err"}>{r.ok ? "✓" : "!"}</span> {when(r.at)} · {r.trigger} · {r.seconds} s</summary>
            {(r.steps || []).map((s: any, k: number) => <p key={k} className={`note${s.error ? " err" : ""}`}>{k + 1}. {s.title}: {s.error || s.summary}</p>)}
          </details>
        ))}
      </>}
    </div>
  );
}
