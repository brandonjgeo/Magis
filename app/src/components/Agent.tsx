import { useEffect, useRef, useState } from "react";
import { I } from "../icons";
import { call, on } from "../engine";
import { handleResult, copyText } from "../actions";
import { zoomToLayer } from "../mapctl";
import { get, layerById, set, toast, useStore, type Msg } from "../store";
import { findTool, openToolByName } from "./ToolDialog";
import { openPipeline } from "./PipelinesPane";
import { exportLayoutNow } from "./Layout";

let planSeq = 1;
const push = (m: Msg) => set((s) => ({ chat: [...s.chat, m] }));
const patchPlan = (id: number, f: (m: any) => any) => set((s) => ({ chat: s.chat.map((m) => (m.kind === "plan" && m.id === id ? f(m) : m)) }));

// Connection presets come from the engine (providers.py), so the app and the engine agree on them.
export type Preset = { id: string; kind: string; label: string; by: string; group: "cloud" | "local"; defaults: any; fields?: string[]; auth_options?: string[]; help?: string; model_label?: string; model_placeholder?: string; key_url?: string; paste_key?: boolean; key_env?: string };
let presetCache: { presets: Preset[]; tool_categories: { name: string; count: number; writes: number }[]; claude_ready: boolean } | null = null;
let presetPromise: Promise<any> | null = null;
export function loadPresets() {
  presetPromise ||= call<any>("agent.providers").then((r) => (presetCache = r)).catch(() => { presetPromise = null; return null; });
  return presetPromise;
}
function usePresets() {
  const [v, setV] = useState(presetCache);
  useEffect(() => { if (!v) loadPresets().then(setV); }, []);
  return v;
}
export const presetById = (id: string) => presetCache?.presets.find((p) => p.id === id);

export function modelLabel(ai: any) {
  const p = ai?.provider;
  if (!p) return "Not set up";
  const pr = presetById(p);
  if (p === "rules") return "Built-in planner";
  const m = ai?.[p]?.model;
  const name = pr?.label || p;
  return m ? `${name} · ${m}` : name;
}

export async function ask(question: string, followup = false, round = 0, failed?: { step: number; error: string }) {
  if (!followup) { push({ kind: "user", text: question }); set({ chips: [] }); }
  try {
    const r = await call<any>("assistant.plan", { question, followup, failed });
    if (r.needs_setup) {
      push({ kind: "assistant", text: r.reply, setup: true });
      return;
    }
    if (r.reply || !followup) push({ kind: "assistant", text: r.reply || (r.steps.length ? "Here is the plan." : "I don't have a plan for that."), context: followup ? undefined : r.context, note: r.note, model: r.provider === "rules" ? "Built-in planner" : r.model, looked: r.looked?.length ? r.looked : undefined, repaired: r.repaired?.length ? r.repaired : undefined });
    if (r.steps.length || r.problems?.length) {
      const m = { kind: "plan" as const, id: planSeq++, steps: r.steps, problems: r.problems || [], status: r.steps.map(() => "todo" as const), ran: false, app_action: r.app_action, action_layer: r.action_layer, more: !!r.more, round, pipeline: r.pipeline || undefined };
      push(m);
      if (r.auto_run && r.steps.length) await runPlan(m);
    } else if (r.app_action && r.app_action !== "none") doAppAction(r.app_action, r.action_layer);
  } catch (e: any) {
    push({ kind: "assistant", text: e.message, note: null });
  }
}

// rounds the agent works on its own before it stops for the user to check (each round: plan, run, read the results)
const MAX_ROUNDS = 8;
const FIXES = 2; // tries at fixing a failed step on its own
async function continueAgent(round: number, failed?: { step: number; error: string }) {
  if (round >= MAX_ROUNDS) { push({ kind: "assistant", text: `I stopped after ${MAX_ROUNDS} rounds so you can check the results. Ask me to keep going if you want more.` }); return; }
  await ask("", true, round + 1, failed);
}

async function doAppAction(a: string, layer?: string) {
  const l = layer && (layerById(layer) || get().project?.layers.find((x) => x.name === layer));
  if (a === "open_layout") set({ view: "layout", right: "layout" });
  else if (a === "export_layout") {
    set({ view: "layout", right: "layout" });
    try { const r = await exportLayoutNow(); push({ kind: "assistant", text: `Exported the layout to ${r.path}.`, note: "Open it from the layouts folder in the project." }); }
    catch (e: any) { push({ kind: "assistant", text: `The layout is open, but exporting it didn't work: ${e.message}. Use Export in the layout pane.` }); }
  }
  else if (a === "open_table" && l) set({ sheet: { layer: l.id } });
  else if (a === "zoom_to_layer" && l) zoomToLayer(l.id);
  else if (a === "share") set({ modal: { kind: "share" } });
}

async function runPlan(m: any) {
  patchPlan(m.id, (p) => ({ ...p, ran: true, status: p.steps.map(() => "todo") }));
  const off = on("plan.step", (ev: any) => {
    patchPlan(m.id, (p) => { const st = [...p.status]; st[ev.index] = ev.status === "running" ? "run" : ev.status === "done" ? "done" : "fail"; return { ...p, status: st }; });
  });
  try {
    const r = await call<any>("assistant.run", { steps: m.steps.map((s: any) => ({ tool: s.tool, params: s.params, label: s.label })) });
    off();
    const results: any[] = r.results || [];
    patchPlan(m.id, (p) => ({ ...p, status: p.steps.map((_: any, i: number) => (i < results.length ? "done" : i === r.failed ? "fail" : "todo")), error: r.error }));
    for (const res of results) if (!res.external || res.outputs?.length) await handleResult({ ...res, state: r.state }, true);
    const tbl = results.slice().reverse().find((x) => x.table)?.table;
    const external = results.filter((x) => x.external && x.text).map((x) => ({ label: x.label, text: x.text }));
    const lines = results.map((x) => x.summary).filter(Boolean).map((s: string) => (/[.!?]$/.test(s) ? s : s + "."));
    const fixes = m.fixes || 0;
    if (r.error) {
      push({ kind: "assistant", text: `Step ${r.failed + 1} failed: ${r.error}. The steps before it are done; Undo takes them back.` });
      // the agent reads the error and tries again: on its own when it may run plans, or when you press Fix it
      const failed = { step: r.failed + 1, error: String(r.error) };
      if (get().org?.ai?.auto_run && fixes < FIXES) await fixAgent(m, failed);
      else if (fixes < FIXES) patchPlan(m.id, (p) => ({ ...p, canFix: failed }));
    }
    else push({ kind: "assistant", text: lines.join(" "), table: tbl, external, note: "Saved to History as Python. Undo takes it back." });
    if (!r.error && m.app_action && m.app_action !== "none") await doAppAction(m.app_action, m.action_layer);
    if (!r.error && m.more) {
      if (get().org?.ai?.auto_run) await continueAgent(m.round || 0);
      else patchPlan(m.id, (p) => ({ ...p, canContinue: true }));
    } else if (!r.error && results.length) set({ chips: followUps() });
  } catch (e: any) {
    off();
    patchPlan(m.id, (p) => ({ ...p, status: p.status.map((s: string) => (s === "run" ? "fail" : s)), error: e.message }));
    toast(e.message);
  }
}

async function fixAgent(m: any, failed: { step: number; error: string }) {
  const before = get().chat.length;
  await continueAgent(m.round || 0, failed);
  // the fix plan counts its tries, so a step that keeps failing stops after a couple of attempts
  set((s) => ({ chat: s.chat.map((x, i) => (i >= before && x.kind === "plan" ? { ...x, fixes: (m.fixes || 0) + 1 } as any : x)) }));
}

function followUps() {
  const names = (get().project?.layers || []).map((l) => l.name.toLowerCase());
  const out = [];
  if (names.some((n) => n.includes("flood"))) out.push("Which of these are also in the floodplain?");
  out.push("Make a print layout");
  return out;
}

function Chart({ table }: { table: any }) {
  if (!table?.rows?.length) return null;
  const ch = table.chart;
  if (ch) {
    const rows = table.rows.map((r: any[]) => [String(r[ch.label]), Number(r[ch.value])]).filter((r: any) => isFinite(r[1])).sort((a: any, b: any) => b[1] - a[1]).slice(0, 12);
    const max = Math.max(...rows.map((r: any) => Math.abs(r[1])), 1e-9);
    return (
      <div className="bars">
        {rows.map(([k, v]: any) => (
          <div className="brow" key={k}><span title={k}>{k}</span><div style={{ width: `${Math.max(2, (Math.abs(v) / max) * 100).toFixed(0)}%` }} /><span>{v.toLocaleString(undefined, { maximumFractionDigits: 1 })}</span></div>
        ))}
      </div>
    );
  }
  return (
    <table className="mini"><thead><tr>{table.columns.map((c: string) => <th key={c}>{c}</th>)}</tr></thead>
      <tbody>{table.rows.slice(0, 12).map((r: any[], i: number) => <tr key={i}>{r.map((v, j) => <td key={j}>{typeof v === "number" ? v.toLocaleString(undefined, { maximumFractionDigits: 3 }) : String(v ?? "")}</td>)}</tr>)}</tbody></table>
  );
}

function PlanCard({ m }: { m: any }) {
  const [editing, setEditing] = useState(false);
  const [texts, setTexts] = useState<string[]>([]);
  const n = m.steps.length;
  const okToRun = n > 0 && !m.problems.length;
  function startEdit() {
    setTexts(m.steps.map((s: any) => JSON.stringify(s.params, null, 1)));
    setEditing(true);
  }
  function saveEdit() {
    try {
      const steps = m.steps.map((s: any, i: number) => ({ ...s, params: JSON.parse(texts[i]) }));
      patchPlan(m.id, (p) => ({ ...p, steps, problems: [] }));
      setEditing(false);
    } catch { toast("One of the steps is not valid JSON"); }
  }
  const writes = m.steps.some((s: any) => findTool(s.tool)?.writes);
  const external = m.steps.some((s: any) => s.external);
  return (
    <div className="card plan">
      <h3>Plan · {n} step{n === 1 ? "" : "s"}{external ? " · uses MCP tools" : " · runs in your engine"}</h3>
      {m.steps.map((s: any, i: number) => {
        const st = m.status[i];
        return (
          <div key={i} className={`step${st === "done" ? " done" : st === "run" ? " run" : st === "fail" ? " fail" : ""}`}>
            <i>{st === "done" ? "✓" : st === "fail" ? "!" : st === "run" ? "" : i + 1}</i>
            <div>
              <b>{s.title || findTool(s.tool)?.label || s.tool}</b>
              {s.external && <span className="ent" style={{ marginLeft: 6 }}>{s.label?.split(" · ")[0]}</span>}
              {editing ? <textarea value={texts[i]} onChange={(e) => setTexts((t) => t.map((x, k) => (k === i ? e.target.value : x)))} /> : <code>{s.external ? s.label?.split(" · ")[1] : s.tool}({Object.entries(s.params).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(", ")})</code>}
              {!m.ran && !editing && !s.external && findTool(s.tool) && <button className="lnk" onClick={() => openToolByName(s.tool, s.params)}>Open in tool dialog</button>}
            </div>
          </div>
        );
      })}
      {m.problems.map((p: string, i: number) => <p key={i} className="note err">{p}</p>)}
      {writes && !m.ran && <p className="note">One step changes existing data. Undo can take it back.</p>}
      {external && !m.ran && <p className="note">MCP steps send their parameters to that server.</p>}
      {m.error && <p className="note err">{m.error}</p>}
      {m.canFix && (
        <div className="acts"><button className="btn pri" onClick={() => { const f = m.canFix; patchPlan(m.id, (p) => ({ ...p, canFix: undefined })); fixAgent(m, f); }}><I n="spark" size={14} />Fix it</button><span className="note" style={{ margin: 0, alignSelf: "center" }}>The agent reads the error and plans a fix.</span></div>
      )}
      {m.canContinue && (
        <div className="acts"><button className="btn pri" onClick={() => { patchPlan(m.id, (p) => ({ ...p, canContinue: false })); continueAgent(m.round || 0); }}>Continue</button><span className="note" style={{ margin: 0, alignSelf: "center" }}>The agent planned more steps after these.</span></div>
      )}
      {m.pipeline && (
        <div className="pipeoffer">
          <b>Make it a pipeline?</b>
          <span>The agent suggests saving these steps as <b>{m.pipeline.name}</b>{m.pipeline.schedule?.kind && m.pipeline.schedule.kind !== "off" ? <>, run {m.pipeline.schedule.kind === "interval" ? "every hour" : m.pipeline.schedule.kind === "daily" ? `every day at ${m.pipeline.schedule.at}` : m.pipeline.schedule.kind === "weekly" ? `weekly at ${m.pipeline.schedule.at}` : "when the project opens"}</> : null}. You review it before it's saved.</span>
          <button className="btn sm pri" onClick={() => openPipeline({ ...m.pipeline, steps: m.steps.filter((s: any) => !s.external).map((s: any) => ({ title: s.title, tool: s.tool, params: s.params })), created_by: "Agent" })}>Review the pipeline</button>
        </div>
      )}
      {!m.ran && (
        <div className="acts">
          {editing ? <button className="btn pri" onClick={saveEdit}>Done editing</button> : <button className="btn pri" disabled={!okToRun} onClick={() => runPlan(m)}>Run plan</button>}
          {!editing && <button className="btn" onClick={startEdit}>Edit</button>}
          <button className="btn" onClick={() => copyText(m.steps.map((s: any) => s.python || s.tool).join("\n"), "Plan copied as Python")}>Copy</button>
          {!editing && !m.pipeline && n > 0 && !external && <button className="btn" title="Save these steps to run again, by hand or on a schedule" onClick={() => openPipeline({ name: "", description: "", steps: m.steps.map((s: any) => ({ title: s.title, tool: s.tool, params: s.params })), schedule: { kind: "off" }, enabled: true, replace: true, created_by: "Agent" })}>Save as pipeline</button>}
        </div>
      )}
      {m.ran && !m.error && !external && n > 0 && !m.pipeline && <div className="acts"><button className="btn sm" onClick={() => openPipeline({ name: "", description: "", steps: m.steps.map((s: any) => ({ title: s.title, tool: s.tool, params: s.params })), schedule: { kind: "off" }, enabled: true, replace: true, created_by: "Agent" })}>Save as pipeline</button></div>}
    </div>
  );
}

function External({ items }: { items: { label: string; text: string }[] }) {
  return (
    <>
      {items.map((x, i) => (
        <details key={i} className="ext">
          <summary>{x.label}</summary>
          <pre>{x.text.length > 4000 ? x.text.slice(0, 4000) + "\n…" : x.text}</pre>
        </details>
      ))}
    </>
  );
}

export function Agent() {
  usePresets();
  const chat = useStore((s) => s.chat);
  const chips = useStore((s) => s.chips);
  const org = useStore((s) => s.org);
  const p = useStore((s) => s.project);
  const settings = useStore((s) => s.agentSettings);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const pb = useRef<HTMLDivElement>(null);
  const pol = org?.ai || {};
  const ready = !!pol.provider;
  useEffect(() => { pb.current?.scrollTo({ top: pb.current.scrollHeight }); }, [chat.length, busy]);
  useEffect(() => {
    if (!get().chat.length && p) {
      const name = org?.user?.name?.split(" ")[0];
      set({
        chat: [{ kind: "assistant", text: `Hi${name ? " " + name : ""}. I'm the GIS Pro agent. I can see the ${p.layers.length} layer${p.layers.length === 1 ? "" : "s"} in ${p.name}. Tell me what you need and I'll plan the steps and run them for you.` }],
        chips: p.layers.some((l) => /parcel/i.test(l.name)) && p.layers.some((l) => /creek|river|stream/i.test(l.name))
          ? ["Find parcels within 500 ft of the creek and total acres by zoning"]
          : ["What layers do I have?", "Summarize the first layer"],
      });
    }
  }, [p?.name, p?.path, chat.length === 0]);
  if (settings) return <AgentSettings />;
  const sees = [pol.share_names !== false && "layer names", pol.share_fields !== false && "fields", pol.share_rows && "sample rows", pol.share_selection !== false && "selection counts"].filter(Boolean).join(", ");
  const mcpN = (pol.mcp_servers || []).filter((s: any) => s.enabled !== false).length;
  async function submit(text: string) {
    const t = text.trim();
    if (!t || busy) return;
    setQ("");
    setBusy(true);
    await ask(t);
    setBusy(false);
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      <button className="pol" title="Agent settings" onClick={() => set({ agentSettings: true })}>
        <I n="lock" size={14} />
        <span>{ready ? <>{modelLabel(pol)} · sees {sees || "nothing from the project"}{mcpN ? ` · ${mcpN} MCP connection${mcpN > 1 ? "s" : ""}` : ""}{pol.auto_run ? " · runs plans without asking" : ""}</> : "No model set up yet. Choose one in the agent settings."}</span>
      </button>
      <div className="pb" ref={pb}>
        <div className="chat">
          {!ready && (
            <div className="card setup">
              <h3>Set up the agent</h3>
              <p className="note" style={{ margin: "0 0 8px" }}>Connect Claude, ChatGPT models, Gemini or a model on this computer. Paste a key and you're done.</p>
              <button className="btn pri" onClick={() => set({ agentSettings: true })}>Set up</button>
            </div>
          )}
          {chat.map((m, i) => m.kind === "user" ? <div key={i} className="m u">{m.text}</div>
            : m.kind === "plan" ? <PlanCard key={i} m={m} />
              : (
                <div key={i} className="m a">
                  {m.text.split("\n").map((t, k) => <p key={k}>{t}</p>)}
                  {m.looked && <details className="looked"><summary>Looked at the data first ({m.looked.length})</summary>{m.looked.map((t, k) => <p key={k}>{t}</p>)}</details>}
                  {m.repaired && <details className="looked"><summary>Checked the plan and fixed {m.repaired.length} problem{m.repaired.length === 1 ? "" : "s"} before running</summary>{m.repaired.map((t, k) => <p key={k}>{t}</p>)}</details>}
                  {m.setup && <button className="btn sm" style={{ marginTop: 6 }} onClick={() => set({ agentSettings: true })}>Open agent settings</button>}
                  {m.table && <Chart table={m.table} />}
                  {m.external && m.external.length > 0 && <External items={m.external} />}
                  {m.context && m.context.length > 0 && <div className="ctx">{m.context.map((c) => <span key={c}>{c}</span>)}</div>}
                  {m.note && <p className="note">{m.note}</p>}
                  {m.model && <p className="note" style={{ marginTop: 4 }}>{m.model}</p>}
                </div>
              ))}
          {busy && <div className="m a" style={{ color: "var(--mute)" }}>Working…</div>}
        </div>
      </div>
      <div className="chips">{chips.map((c) => <button key={c} onClick={() => submit(c)}>{c}</button>)}</div>
      <form className="ask" onSubmit={(e) => { e.preventDefault(); submit(q); }}>
        <input id="askq" placeholder="Ask the agent" aria-label="Message the agent" autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="send" type="submit" aria-label="Send" disabled={busy}><I n="up" /></button>
      </form>
    </div>
  );
}

// ------------------------------------------------------------- simple setup
// The first screen of the agent settings: pick who runs the agent, paste a key, done.
const EASY = [
  { id: "anthropic", title: "Claude", by: "Anthropic", tint: "#d97757", ph: "sk-ant-…" },
  { id: "openai_platform", title: "OpenAI", by: "GPT models", tint: "#10a37f", ph: "sk-…" },
  { id: "gemini", title: "Gemini", by: "Google", tint: "#4285f4", ph: "AIza…" },
  { id: "local", title: "This computer", by: "Ollama, LM Studio", tint: "#8e8e93", ph: "" },
];
const LOCAL_IDS = ["ollama", "lmstudio", "llamacpp"];
const SRC: Record<string, string> = { session: "pasted this session", saved: "saved on this computer", env: "from an environment variable", signin: "your Claude sign-in" };

export function openUrl(url: string) {
  call("app.open_url", { url }).catch(() => window.open(url, "_blank", "noopener"));
}

function Mark({ tint, label }: { tint: string; label: string }) {
  return <span className="pmark" style={{ background: tint }} aria-hidden="true">{label.slice(0, 1)}</span>;
}

function Connect({ ai, onDone, onAdvanced }: { ai: any; onDone: (org: any) => void; onAdvanced: () => void }) {
  const P = usePresets();
  const [det, setDet] = useState<any>(null);
  const [pick, setPick] = useState<string>(() => (LOCAL_IDS.includes(ai.provider) ? "local" : EASY.some((e) => e.id === ai.provider) ? ai.provider : "anthropic"));
  const [key, setKey] = useState("");
  const [show, setShow] = useState(false);
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const refresh = () => call<any>("agent.detect").then(setDet).catch(() => setDet({ keys: {}, local: {} }));
  useEffect(() => { refresh(); }, []);
  const e = EASY.find((x) => x.id === pick)!;
  const pr = P?.presets.find((x) => x.id === pick) as any;
  const found = det?.keys?.[pick];
  const locals = Object.entries(det?.local || {}) as [string, string[]][];

  async function connect(provider = pick, model = "") {
    setBusy(true); setErr(null);
    try {
      const r = await call<any>("agent.connect", { provider, key: key.trim(), remember: remember && !!key.trim(), model });
      setKey("");
      onDone(r.org);
      toast(`Connected · ${r.model || presetById(provider)?.label || provider}`);
    } catch (x: any) { setErr(x.message); } finally { setBusy(false); }
  }

  return (
    <div className="card connect">
      <h3>Who runs the agent?</h3>
      <div className="easy" role="radiogroup" aria-label="Model provider">
        {EASY.map((x) => (
          <button key={x.id} role="radio" aria-checked={pick === x.id} className="prov big" onClick={() => { setPick(x.id); setErr(null); setKey(""); }}>
            <Mark tint={x.tint} label={x.title} />
            <span><b>{x.title}</b><small>{x.by}</small></span>
            {(det?.keys?.[x.id] || (x.id === "local" && locals.length > 0)) && <i className="dot ok" title="Ready on this computer" />}
          </button>
        ))}
      </div>

      {pick !== "local" ? (
        <>
          {found && !key && (
            <div className="found">
              <I n="lock" size={14} />
              <span>{found === "signin" ? "Found your Claude sign-in on this computer." : `Found your ${e.title} key (${SRC[found]}).`}</span>
              <button className="btn pri sm" disabled={busy} onClick={() => connect()}>{busy ? "Connecting…" : "Use it"}</button>
            </div>
          )}
          <label className="fl">{found && !key ? "Or paste a different API key" : "API key"}
            <span className="keyin">
              <input type={show ? "text" : "password"} value={key} placeholder={`Paste your key  ${e.ph}`} autoComplete="off" spellCheck={false}
                onChange={(ev) => setKey(ev.target.value)} onKeyDown={(ev) => { if (ev.key === "Enter" && key.trim()) connect(); }} aria-label={`${e.title} API key`} />
              <button className="lnk" type="button" onClick={() => setShow(!show)}>{show ? "Hide" : "Show"}</button>
            </span>
          </label>
          {det?.can_remember !== false && (
            <label className="chk"><input type="checkbox" checked={remember} onChange={(ev) => setRemember(ev.target.checked)} />Remember the key on this computer{det?.store ? ` (${det.store})` : ""}</label>
          )}
          <div className="acts" style={{ justifyContent: "space-between", alignItems: "center" }}>
            {pr?.key_url ? <button className="lnk" onClick={() => openUrl(pr.key_url)}>Get a key ↗</button> : <span />}
            <button className="btn pri" disabled={busy || !key.trim()} onClick={() => connect()}>{busy ? "Connecting…" : "Connect"}</button>
          </div>
          <p className="note">The key is checked with {e.by}, then kept {remember && det?.can_remember !== false ? "in your system's credential store" : "only until GIS Pro closes"}. It is never written to GIS Pro's settings or projects.</p>
        </>
      ) : (
        <>
          {!det ? <p className="note">Looking for model servers on this computer…</p> : locals.length ? (
            locals.map(([pid, models]) => (
              <div key={pid} className="localsrv">
                <b>{presetById(pid)?.label || pid}</b>
                {models.length ? (
                  <div className="chips" style={{ padding: "4px 0 0" }}>
                    {models.slice(0, 8).map((m) => <button key={m} className="chip" disabled={busy} onClick={() => connect(pid, m)}>{m}</button>)}
                  </div>
                ) : <p className="note" style={{ marginTop: 2 }}>Running, but no models are loaded yet.</p>}
              </div>
            ))
          ) : (
            <p className="note">No model server is running. Start Ollama or LM Studio (or llama.cpp's server), load a model, then look again. Nothing leaves this computer with a local model.</p>
          )}
          <div className="acts" style={{ justifyContent: "flex-start" }}><button className="btn sm" onClick={() => { setDet(null); refresh(); }}>Look again</button></div>
        </>
      )}
      {err && <p className="note err">{err}</p>}
      <div className="acts" style={{ justifyContent: "flex-start", marginTop: 4 }}>
        <button className="lnk" onClick={onAdvanced}>Azure, Bedrock, Vertex, GitHub Models, Mistral and others…</button>
      </div>
    </div>
  );
}

function Connected({ ai, onChange, setAi }: { ai: any; onChange: () => void; setAi: (a: any) => void }) {
  const prov = ai.provider;
  const pr = presetById(prov) as any;
  const cfg = ai[prov] || {};
  const [models, setModels] = useState<string[]>([]);
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    call<string[]>("agent.models", { provider: prov, config: cfg }).then(setModels).catch(() => setModels([]));
    call<any>("agent.detect").then((d) => setSrc(d.keys?.[prov] || null)).catch(() => {});
  }, [prov]);
  const e = EASY.find((x) => x.id === prov) || { title: pr?.label || prov, tint: LOCAL_IDS.includes(prov) ? "#8e8e93" : "#5e5ce6" };
  async function setModel(m: string) {
    const next = { ...ai, [prov]: { ...cfg, model: m } };
    setAi(next);
    const o = await call("org.set", { patch: { ai: next } });
    set({ org: { ...get().org, ...o } });
  }
  async function forget() {
    await call("agent.forget_key", { provider: prov });
    toast("Key forgotten");
    setSrc(null);
  }
  return (
    <div className="card connect">
      <div className="who">
        <Mark tint={(e as any).tint} label={(e as any).title} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <b>{(e as any).title}</b>
          <small><i className="dot ok" /> Ready{src && SRC[src] ? ` · key ${SRC[src].replace("your Claude sign-in", "from your Claude sign-in")}` : ""}</small>
        </div>
        <button className="btn sm" onClick={onChange}>Change</button>
      </div>
      {prov !== "rules" && (
        <div className="g2">
          <label className="fl">Model
            {models.length ? (
              <select value={cfg.model || ""} onChange={(ev) => setModel(ev.target.value)}>
                {!models.includes(cfg.model) && cfg.model && <option>{cfg.model}</option>}
                {models.map((m) => <option key={m}>{m}</option>)}
              </select>
            ) : <input value={cfg.model || ""} onChange={(ev) => setAi({ ...ai, [prov]: { ...cfg, model: ev.target.value } })} onBlur={(ev) => setModel(ev.target.value)} />}
          </label>
          {pr?.kind === "anthropic" && (
            <label className="fl">Effort<select value={cfg.effort || "medium"} onChange={async (ev) => { const next = { ...ai, [prov]: { ...cfg, effort: ev.target.value } }; setAi(next); const o = await call("org.set", { patch: { ai: next } }); set({ org: { ...get().org, ...o } }); }}>{["low", "medium", "high", "xhigh", "max"].map((x) => <option key={x}>{x}</option>)}</select></label>
          )}
        </div>
      )}
      {(src === "saved" || src === "session") && <div className="acts" style={{ justifyContent: "flex-start" }}><button className="lnk" onClick={forget}>Forget the key</button></div>}
    </div>
  );
}

// ------------------------------------------------------------- settings
const blankServer = () => ({ id: "", name: "", transport: "stdio", command: "", args: "", url: "", token_env: "", enabled: true });

function AgentSettings() {
  const org = useStore((s) => s.org);
  const P = usePresets();
  const [ai, setAi] = useState<any>(() => JSON.parse(JSON.stringify(org?.ai || {})));
  const [models, setModels] = useState<Record<string, string[]>>({});
  const [finding, setFinding] = useState(false);
  const [modelErr, setModelErr] = useState<string | null>(null);
  const [editing, setEditing] = useState<any>(null);
  const [tests, setTests] = useState<Record<string, any>>({});
  const [audit, setAudit] = useState<any[] | null>(null);
  const [saved, setSaved] = useState(true);
  const [view, setView] = useState<"simple" | "change" | "advanced">("simple");
  const [advKey, setAdvKey] = useState("");
  const [advRemember, setAdvRemember] = useState(true);
  const [advBusy, setAdvBusy] = useState(false);
  function connected(o: any) {
    set({ org: { ...get().org, ...o } });
    setAi(JSON.parse(JSON.stringify(o.ai || {})));
    setSaved(true);
    setView("simple");
  }
  async function advConnect() {
    setAdvBusy(true); setModelErr(null);
    try {
      const r = await call<any>("agent.connect", { provider: prov, key: advKey.trim(), remember: advRemember && !!advKey.trim(), model: cfg.model || "", config: cfg });
      setAdvKey("");
      setModels((m) => ({ ...m, [prov]: r.models || [] }));
      connected(r.org);
      toast(`Connected · ${r.model || pr?.label}`);
    } catch (e: any) { setModelErr(e.message); } finally { setAdvBusy(false); }
  }
  const up = (patch: any) => { setAi((a: any) => ({ ...a, ...patch })); setSaved(false); };
  const upP = (prov: string, patch: any) => up({ [prov]: { ...(ai[prov] || {}), ...patch } });
  const prov = ai.provider || "";

  async function save(next = ai, quiet = false) {
    try {
      const o = await call("org.set", { patch: { ai: next } });
      set({ org: { ...get().org, ...o } });
      setSaved(true);
      if (!quiet) toast("Agent settings saved");
    } catch (e: any) { toast(e.message); }
  }
  async function findModels() {
    setFinding(true); setModelErr(null);
    try {
      const list = await call<string[]>("agent.models", { provider: prov, config: cfg });
      setModels((m) => ({ ...m, [prov]: list }));
      if (!list.length) setModelErr("The server is reachable but lists no models.");
      else if (!ai[prov]?.model) upP(prov, { model: list[0] });
    } catch (e: any) { setModelErr(e.message); } finally { setFinding(false); }
  }
  async function testServer(s: any) {
    const key = s.id || s.name;
    setTests((t) => ({ ...t, [key]: { busy: true } }));
    try {
      const r = await call<any>("agent.mcp_test", { server: s });
      setTests((t) => ({ ...t, [key]: r }));
    } catch (e: any) { setTests((t) => ({ ...t, [key]: { error: e.message } })); }
  }
  function saveServer() {
    const s = { ...editing }; delete s.note;
    if (!s.name.trim()) { toast("Give the connection a name"); return; }
    if (s.transport === "stdio" ? !s.command.trim() : !/^https?:\/\//.test(s.url)) { toast(s.transport === "stdio" ? "Enter the command that starts the server" : "Enter the server's http(s) URL"); return; }
    s.id = s.id || s.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "server";
    const list = [...(ai.mcp_servers || [])];
    const i = list.findIndex((x: any) => x.id === s.id);
    if (i >= 0) list[i] = s; else list.push(s);
    const next = { ...ai, mcp_servers: list };
    setAi(next); setEditing(null); save(next, true); testServer(s);
  }
  const removeServer = (id: string) => { const next = { ...ai, mcp_servers: (ai.mcp_servers || []).filter((x: any) => x.id !== id) }; setAi(next); save(next, true); };
  const toggleServer = (id: string, on: boolean) => { const next = { ...ai, mcp_servers: (ai.mcp_servers || []).map((x: any) => (x.id === id ? { ...x, enabled: on } : x)) }; setAi(next); save(next, true); };
  const pr = P?.presets.find((x) => x.id === prov);
  const cfg = { ...(pr?.defaults || {}), ...(ai[prov] || {}) };
  const tools = ai.tools || {};
  const upTools = (patch: any) => up({ tools: { ...tools, ...patch } });
  function choose(x: Preset) {
    setModelErr(null);
    up({ provider: x.id, [x.id]: { ...(x.defaults || {}), ...(ai[x.id] || {}) } });
  }
  const list = models[prov] || [];
  const selfCmd = `pixi run --manifest-path <GIS Pro folder>\\engine\\pixi.toml mcp`;

  return (
    <div className="pb agentset">
      {view !== "advanced" && (ai.provider && view === "simple"
        ? <Connected ai={ai} setAi={setAi} onChange={() => setView("change")} />
        : <Connect ai={ai} onDone={connected} onAdvanced={() => setView("advanced")} />)}
      {view === "advanced" && <div className="card">
        <div className="acts" style={{ justifyContent: "flex-start", marginTop: 0 }}><button className="lnk" onClick={() => setView(ai.provider ? "simple" : "change")}>‹ Back</button></div>
        <h3>All connections</h3>
        {!P ? <p className="note">Loading connections…</p> : (
          <>
            {(["cloud", "local"] as const).map((g) => (
              <div key={g}>
                <div className="grp" style={{ padding: "4px 0 4px" }}>{g === "cloud" ? "Cloud and company accounts" : "On this computer or your own server"}</div>
                <div className="provs">
                  {P.presets.filter((x) => x.group === g).map((x) => (
                    <button key={x.id} className="prov" aria-pressed={prov === x.id} onClick={() => choose(x)}>
                      <b>{x.label}</b><small>{x.by}</small>
                    </button>
                  ))}
                </div>
              </div>
            ))}
            <details className="ext" style={{ marginTop: 8 }}>
              <summary>Microsoft 365 Copilot and GitHub Copilot</summary>
              <p className="note" style={{ margin: "6px 0 0" }}>Copilot doesn't let other apps use its models directly. For Microsoft-hosted models, connect <b>Azure OpenAI and AI Foundry</b> with your organization's Azure resource; with a GitHub account, use <b>GitHub Models</b>. To work with Microsoft 365, AWS, Azure or GitHub data, add their MCP servers below. To use GIS Pro from Copilot, add GIS Pro's MCP server to GitHub Copilot in VS Code (agent mode).</p>
            </details>
          </>
        )}
        {!prov && <p className="note">No model is chosen. Nothing leaves this computer until you pick one.</p>}
        {pr && pr.help && <p className="note">{pr.help}</p>}
        {pr?.kind === "anthropic" && (
          <>
            <div className="g2">
              <label className="fl">Model<input list="agent-models" value={cfg.model || ""} onChange={(e) => upP(prov, { model: e.target.value })} placeholder="claude-opus-5-5" /></label>
              <label className="fl">Effort<select value={cfg.effort || "medium"} onChange={(e) => upP(prov, { effort: e.target.value })}>{["low", "medium", "high", "xhigh", "max"].map((x) => <option key={x}>{x}</option>)}</select></label>
            </div>
            <p className={P?.claude_ready || org?.claude_ready ? "note" : "warn"} style={{ marginTop: 8 }}>
              {P?.claude_ready || org?.claude_ready ? "Claude credentials found on this computer." : <>No Claude sign-in found. In a terminal run <code>ant auth login</code> (or set <code>ANTHROPIC_API_KEY</code>), then restart GIS Pro.</>}
            </p>
          </>
        )}
        {pr && pr.kind !== "anthropic" && pr.kind !== "rules" && (
          <div className="g2">
            {(pr.fields || []).map((f) => <Field key={f} f={f} pr={pr} cfg={cfg} set={(patch: any) => upP(prov, patch)} />)}
          </div>
        )}
        <datalist id="agent-models">{[...(pr?.kind === "anthropic" ? ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2"] : []), ...list].map((m) => <option key={m} value={m} />)}</datalist>
        {pr && pr.kind !== "rules" && (
          <>
            {(pr as any).paste_key && (
              <>
                <label className="fl">API key<span className="keyin"><input type="password" value={advKey} onChange={(e) => setAdvKey(e.target.value)} placeholder="Paste your key, or leave empty to use the variable" autoComplete="off" spellCheck={false} /></span></label>
                <label className="chk"><input type="checkbox" checked={advRemember} onChange={(e) => setAdvRemember(e.target.checked)} />Remember the key on this computer</label>
              </>
            )}
            <p className="note">Keys are never written to GIS Pro's settings. A pasted key stays in memory or in your system's credential store; a key variable is read from the environment.</p>
            <div className="acts" style={{ justifyContent: "flex-start" }}>
              <button className="btn pri sm" disabled={advBusy} onClick={advConnect}>{advBusy ? "Connecting…" : "Connect"}</button>
              {(pr as any).key_url && <button className="lnk" onClick={() => openUrl((pr as any).key_url)}>Get a key ↗</button>}
              <button className="btn sm" disabled={finding} onClick={findModels}>{finding ? "Connecting…" : "Test and list models"}</button>
              {list.length > 0 && !modelErr && <span className="note" style={{ margin: 0, alignSelf: "center" }}>Connected · {list.length} model{list.length > 1 ? "s" : ""}</span>}
            </div>
          </>
        )}
        {modelErr && <p className="note err">{modelErr}</p>}
      </div>}

      <details className="moreset">
      <summary>More settings</summary>
      <div className="card">
        <h3>How the agent works</h3>
        <label className="chk"><input type="checkbox" checked={!!ai.auto_run} onChange={(e) => up({ auto_run: e.target.checked })} />Carry out the whole job without asking</label>
        <p className="note" style={{ marginTop: 0 }}>{ai.auto_run
          ? `The agent runs its plans straight away, checks each result, plans the next steps and fixes failed steps on its own, up to ${MAX_ROUNDS} rounds. Plans that change data still wait for you while "Always ask before steps that change existing data" is on. Every step lands in History and Undo takes it back.`
          : "The agent shows each plan and waits for Run plan, Continue or Fix it."}</p>
        <div className="grp" style={{ padding: "6px 0 2px" }}>What the model can see</div>
        <label className="chk"><input type="checkbox" checked={ai.share_names !== false} onChange={(e) => up({ share_names: e.target.checked })} />Layer names</label>
        <label className="chk"><input type="checkbox" checked={ai.share_fields !== false} onChange={(e) => up({ share_fields: e.target.checked })} />Field names and types</label>
        <label className="chk"><input type="checkbox" checked={ai.share_selection !== false} onChange={(e) => up({ share_selection: e.target.checked })} />Selection counts</label>
        <label className="chk"><input type="checkbox" checked={!!ai.share_rows} onChange={(e) => up({ share_rows: e.target.checked })} />A few sample rows (attribute values)</label>
        <label className="chk" title="Before planning, the agent can ask for a layer's fields, a field's statistics or its most common values. Read-only; the results go to the model."><input type="checkbox" checked={ai.lookups !== false} onChange={(e) => up({ lookups: e.target.checked })} />Field statistics and common values, when the agent asks to look</label>
        <label className="chk"><input type="checkbox" checked={ai.audit_log !== false} onChange={(e) => up({ audit_log: e.target.checked })} />Keep an activity log of plans</label>
      </div>

      <div className="card">
        <h3>GIS Pro tools the agent can use</h3>
        <p className="note" style={{ marginTop: 0 }}>The agent runs the same toolbox tools you do, with the same dialogs, History and Undo.</p>
        {[["all", "All toolbox tools"], ["safe", "Tools that only make new layers (none that change existing data)"], ["custom", "Only the categories I choose"], ["none", "None (MCP tools only)"]].map(([k, t]) => (
          <label key={k} className="chk"><input type="radio" name="toolmode" checked={(tools.mode || "all") === k} onChange={() => upTools({ mode: k })} />{t}</label>
        ))}
        {tools.mode === "custom" && P && (
          <div className="catpick">
            {P.tool_categories.map((c) => {
              const on = (tools.categories || []).includes(c.name);
              return (
                <label key={c.name} className="chk"><input type="checkbox" checked={on} onChange={(e) => upTools({ categories: e.target.checked ? [...(tools.categories || []), c.name] : (tools.categories || []).filter((x: string) => x !== c.name) })} />{c.name}<small style={{ color: "var(--mute)", marginLeft: 4 }}>{c.count}</small></label>
              );
            })}
          </div>
        )}
        <label className="chk"><input type="checkbox" checked={tools.ask_writes !== false} onChange={(e) => upTools({ ask_writes: e.target.checked })} />Always ask before steps that change existing data</label>
      </div>

      <div className="card">
        <h3>MCP connections</h3>
        <p className="note" style={{ marginTop: 0 }}>Connect MCP servers to give the agent more tools: data catalogs, geocoders, web search, your own services. Local servers start from a command; remote ones use a URL.</p>
        {(ai.mcp_servers || []).map((s: any) => {
          const t = tests[s.id];
          return (
            <div key={s.id} className="mcp">
              <label className="sw2" title={s.enabled !== false ? "On" : "Off"}><input type="checkbox" checked={s.enabled !== false} onChange={(e) => toggleServer(s.id, e.target.checked)} /></label>
              <div style={{ flex: 1, minWidth: 0 }}>
                <b>{s.name}</b>
                <small>{s.transport === "http" ? s.url : `${s.command} ${s.args || ""}`}</small>
                {t?.busy && <small>Connecting…</small>}
                {t?.tools && <small style={{ color: "var(--green)" }}>Connected · {t.tools.length} tools{t.server?.name ? ` · ${t.server.name}` : ""}</small>}
                {t?.error && <small style={{ color: "var(--red)" }}>{t.error}</small>}
              </div>
              <button className="btn sm" onClick={() => testServer(s)}>Test</button>
              <button className="btn sm" onClick={() => setEditing({ ...blankServer(), ...s })}>Edit</button>
              <button className="x" aria-label={`Remove ${s.name}`} onClick={() => removeServer(s.id)}><I n="x" size={12} /></button>
            </div>
          );
        })}
        {editing ? (
          <div className="mcpedit">
            {!editing.id && (
              <div className="presets" style={{ marginBottom: 6 }}>
                <span className="note" style={{ margin: 0, alignSelf: "center" }}>Start from</span>
                {MCP_PRESETS.map((x) => <button key={x.name} className="chip" title={x.note} aria-pressed={editing.name === x.name} onClick={() => setEditing({ ...blankServer(), ...x })}>{x.name}</button>)}
              </div>
            )}
            {editing.note && <p className="note" style={{ marginTop: 0 }}>{editing.note}</p>}
            <div className="g2">
              <label className="fl">Name<input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder="Geocoder" /></label>
              <label className="fl">Transport<select value={editing.transport} onChange={(e) => setEditing({ ...editing, transport: e.target.value })}><option value="stdio">Local command (stdio)</option><option value="http">Remote URL (HTTP)</option></select></label>
            </div>
            {editing.transport === "stdio" ? (
              <div className="g2">
                <label className="fl">Command<input value={editing.command} onChange={(e) => setEditing({ ...editing, command: e.target.value })} placeholder="npx, uvx, python…" /></label>
                <label className="fl">Arguments<input value={editing.args} onChange={(e) => setEditing({ ...editing, args: e.target.value })} placeholder="-y @scope/server" /></label>
              </div>
            ) : (
              <div className="g2">
                <label className="fl">URL<input value={editing.url} onChange={(e) => setEditing({ ...editing, url: e.target.value })} placeholder="https://example.com/mcp" /></label>
                <label className="fl">Token variable<input value={editing.token_env} onChange={(e) => setEditing({ ...editing, token_env: e.target.value.trim() })} placeholder="optional, e.g. MY_MCP_TOKEN" /></label>
              </div>
            )}
            <p className="note">Only connect servers you trust: the agent sends them the parameters of its steps. Tokens stay in environment variables, never in GIS Pro's settings.</p>
            <div className="acts"><button className="btn" onClick={() => setEditing(null)}>Cancel</button><button className="btn pri" onClick={saveServer}>Save and test</button></div>
          </div>
        ) : (
          <div className="acts" style={{ justifyContent: "flex-start" }}><button className="btn sm" onClick={() => setEditing(blankServer())}>Add MCP connection</button></div>
        )}
      </div>

      <div className="card">
        <h3>Use GIS Pro from other agents</h3>
        <p className="note" style={{ marginTop: 0 }}>GIS Pro is also an MCP server. Add it to Claude Code, Claude Desktop, or any MCP client with this command:</p>
        <pre className="code">{selfCmd}</pre>
        <div className="acts" style={{ justifyContent: "flex-start" }}><button className="btn sm" onClick={() => copyText(selfCmd, "Command copied")}>Copy</button></div>
      </div>

      <div className="card">
        <h3>Activity log</h3>
        {audit ? (
          audit.length ? (
            <div style={{ maxHeight: 200, overflow: "auto" }}>
              <table className="mini"><tbody>{audit.map((a, i) => <tr key={i}><td>{new Date(a.time).toLocaleString()}</td><td>{a.question || a.event}</td></tr>)}</tbody></table>
            </div>
          ) : <p className="note" style={{ margin: 0 }}>Nothing logged yet.</p>
        ) : <button className="btn sm" onClick={async () => setAudit(await call("org.audit", { limit: 100 }))}>Show activity</button>}
      </div>
      </details>

      <div className="acts setfoot">
        <button className={saved && ai.provider ? "btn pri" : "btn"} onClick={() => set({ agentSettings: false })}>{saved ? (ai.provider ? "Done" : "Back to chat") : "Close without saving"}</button>
        {!saved && <button className="btn pri" onClick={async () => { await save(); set({ agentSettings: false }); }}>Save</button>}
      </div>
    </div>
  );
}

const AUTH: Record<string, string> = { bearer: "API key", "api-key": "API key (api-key header)", command: "Sign-in command", none: "No key" };
const FIELD: Record<string, { label: string; ph?: string }> = {
  base_url: { label: "Endpoint URL", ph: "https://…/v1" }, endpoint: { label: "Endpoint", ph: "http://localhost:11434" },
  api_key_env: { label: "API key variable", ph: "e.g. OPENAI_API_KEY" }, project: { label: "Google Cloud project ID", ph: "my-project" },
  region: { label: "Region", ph: "us-east-1" }, profile: { label: "AWS profile", ph: "default" }, model: { label: "Model", ph: "model name" },
};

function Field({ f, pr, cfg, set: setCfg }: { f: string; pr: Preset; cfg: any; set: (patch: any) => void }) {
  if (f === "auth") {
    const opts = pr.auth_options || ["bearer", "command", "none"];
    const auth = cfg.auth || opts[0];
    return (
      <>
        <label className="fl">Sign in with<select value={auth} onChange={(e) => setCfg({ auth: e.target.value })}>{opts.map((o) => <option key={o} value={o}>{AUTH[o] || o}</option>)}</select></label>
        {(auth === "bearer" || auth === "api-key") && <label className="fl">API key variable<input value={cfg.api_key_env || ""} onChange={(e) => setCfg({ api_key_env: e.target.value.trim() })} placeholder="e.g. AZURE_OPENAI_API_KEY" /></label>}
        {auth === "command" && <label className="fl wide">Sign-in command<input value={cfg.token_command || ""} onChange={(e) => setCfg({ token_command: e.target.value })} placeholder="gcloud auth print-access-token" /></label>}
      </>
    );
  }
  const d = FIELD[f] || { label: f };
  const label = f === "model" ? pr.model_label || "Model" : f === "api_key_env" && pr.kind === "bedrock" ? "Bedrock API key variable (optional)" : d.label;
  const ph = f === "model" ? pr.model_placeholder || "Test to list models, or type one" : f === "profile" ? "default, or your SSO profile" : d.ph;
  return (
    <label className={`fl${f === "base_url" ? " wide" : ""}`}>{label}
      <input list={f === "model" ? "agent-models" : undefined} value={cfg[f] || ""} placeholder={ph}
        onChange={(e) => setCfg({ [f]: f === "api_key_env" ? e.target.value.trim() : e.target.value })} />
    </label>
  );
}

export const MCP_PRESETS = [
  { name: "Azure", transport: "stdio", command: "npx", args: "-y @azure/mcp@latest server start", note: "Azure MCP Server. Signs in with your Azure CLI account (az login)." },
  { name: "AWS", transport: "stdio", command: "uvx", args: "awslabs.aws-api-mcp-server@latest", note: "AWS API MCP Server. Uses your AWS credentials or profile." },
  { name: "GitHub", transport: "http", url: "https://api.githubcopilot.com/mcp/", token_env: "GITHUB_TOKEN", note: "GitHub's remote MCP server, with a GitHub token." },
  { name: "Microsoft Learn", transport: "http", url: "https://learn.microsoft.com/api/mcp", note: "Microsoft's documentation search. No sign-in." },
];
