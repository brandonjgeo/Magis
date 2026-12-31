// SPDX-License-Identifier: Apache-2.0
// The portal's AI helpers, shown only when an administrator has turned AI on (Organization → AI),
// a key is set up and that part is on. The server makes every call; the browser never sees the key.
import { useEffect, useRef, useState } from "react";
import { api, isStatic, type AIFeature, type Item } from "./api";
import { err, toast, useApp } from "./state";
import { I } from "./ui";
import { sanitize, plain } from "./rich";

/** Whether this AI feature is available to the person signed in. */
export function useAI(feature: AIFeature) {
  const org = useApp((s) => s.org);
  const user = useApp((s) => s.user);
  // shown once an administrator turns AI on, set up or not: if it isn't set up yet, asking says what's missing
  return !!(user && !isStatic() && org?.ai?.enabled && org.ai.features?.[feature]);
}

export const TONES: [string, string][] = [["professional", "Professional"], ["friendly", "Friendly"], ["plain", "Plain language"], ["technical", "Technical"], ["persuasive", "Engaging, for the public"]];
const HOWS: [string, string, string][] = [["improve", "Improve the writing", "Clearer, smoother, correct"], ["shorten", "Make it shorter", "About half as long"], ["expand", "Make it longer", "Fuller, without new facts"], ["fix", "Fix spelling and grammar", "Nothing else changes"]];

/** A small menu of rewrites. `get` returns the text (or HTML); `put` receives the rewrite. */
export function AiWrite({ get, put, html = false, context = "", compact = false, label = "AI" }: { get: () => string; put: (t: string) => void; html?: boolean; context?: string; compact?: boolean; label?: string }) {
  const on = useAI("write");
  const [open, setOpen] = useState<null | React.CSSProperties>(null);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  // the menu floats over the page, so a dialog or table around the button can't cut it off
  const toggle = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (open) return setOpen(null);
    const r = e.currentTarget.getBoundingClientRect();
    const left = Math.max(8, Math.min(r.right - 250, window.innerWidth - 258));
    setOpen(window.innerHeight - r.bottom > 380 ? { left, top: r.bottom + 4 } : { left, bottom: window.innerHeight - r.top + 4 });
  };
  useEffect(() => {
    if (!open) return;
    const gone = (e: Event) => { if (!(e.target instanceof Node && box.current?.contains(e.target))) setOpen(null); };
    window.addEventListener("resize", gone); window.addEventListener("scroll", gone, true);
    return () => { window.removeEventListener("resize", gone); window.removeEventListener("scroll", gone, true); };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(null); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  if (!on) return null;
  async function run(how: string, tone?: string) {
    setOpen(null);
    const text = get();
    if (!(html ? plain(text) : text).trim()) return toast("Write something first, then ask the AI to work on it.");
    setBusy(true);
    try {
      const out = await api.ai<string>("rewrite", { how, tone, text, html, context });
      put(html ? sanitize(out) : out);
      toast("Rewritten. Undo (Ctrl+Z) or edit it as you like.");
    } catch (e) { err(e); } finally { setBusy(false); }
  }
  return (
    <span className="aiw" ref={box} onMouseDown={(e) => e.preventDefault()}>
      <button type="button" className={compact ? "aibtn sm" : "aibtn"} title="Help with writing (AI)" aria-expanded={!!open} disabled={busy} onClick={toggle}>
        <I n="sparkle" size={14} />{busy ? "Writing…" : compact ? "" : label}
      </button>
      {open && (
        <div className="aimenu card" role="menu" style={open}>
          {HOWS.map(([k, l, s]) => <button key={k} role="menuitem" onClick={() => run(k)}><b>{l}</b><small>{s}</small></button>)}
          <div className="aisep">Change the tone</div>
          {TONES.map(([k, l]) => <button key={k} role="menuitem" onClick={() => run("tone", k)}>{l}</button>)}
          <p className="mute small">The text is sent to the AI service the organization set up.</p>
        </div>
      )}
    </span>
  );
}

/** What an item is about, for suggesting its details: its layers, fields, blocks and text. */
export async function itemContext(it: Item): Promise<string> {
  const parts: string[] = [`Existing summary: ${it.summary || "(none)"}`, `Existing tags: ${(it.tags || []).join(", ") || "(none)"}`, `Existing description: ${plain(it.description || "").slice(0, 3000) || "(none)"}`];
  const d = it.data || {};
  const names = async (ids: string[]) => (await Promise.all(ids.slice(0, 20).map((x) => api.item(x).then((i) => i.title).catch(() => null)))).filter(Boolean);
  try {
    if (it.type === "layer") {
      const fc = await api.layerData(it.id).catch(() => null);
      if (fc) parts.push(summarizeLayer(it.title, fc, 6));
    } else if (it.type === "webmap") {
      parts.push(`Layers: ${(d.layers || []).map((l: any) => l.title || l.name).filter(Boolean).join(", ")}`);
      for (const l of (d.layers || []).filter((l: any) => l.item).slice(0, 6)) { const fc = await api.layerData(l.item).catch(() => null); if (fc) parts.push(summarizeLayer(l.title || "layer", fc, 3)); }
    } else if (it.type === "story") {
      const text = (d.blocks || []).map((b: any) => [b.title, b.subtitle, b.text, b.html && plain(b.html), b.caption].filter(Boolean).join(" ")).join("\n");
      parts.push(`Story text:\n${text.slice(0, 20000)}`);
    } else if (it.type === "dashboard") {
      parts.push(`Widgets: ${(d.widgets || []).map((w: any) => `${w.type} "${w.title || ""}"`).join(", ")}`);
      parts.push(`Data: ${(await names([...new Set<string>((d.widgets || []).map((w: any) => w.cfg?.source).filter(Boolean))])).join(", ")}`);
    } else if (it.type === "field") {
      parts.push(`Form questions: ${(d.questions || []).map((q: any) => q.label).join("; ")}`, `Instructions: ${d.description || ""}`);
    } else if (it.type === "portfolio") {
      parts.push(`Portfolio: ${JSON.stringify(d).replace(/"(thumbnail|image|avatar|cover)":"[^"]*"/g, "").slice(0, 12000)}`);
    } else if (it.type === "project") {
      parts.push(`A GIS Pro desktop project. ${JSON.stringify(it.project || {}).slice(0, 2000)}`);
    }
  } catch { /* suggest from what there is */ }
  return parts.join("\n\n");
}

export type Suggestion = { summary: string; tags: string[]; description: string };
export async function suggestDetails(it: Item): Promise<Suggestion> {
  return api.ai<Suggestion>("describe", { title: it.title, type: it.type, context: await itemContext(it) });
}

/** A short description of a layer for the AI: fields, statistics, common values and a few records. */
export function summarizeLayer(name: string, fc: any, sample = 12): string {
  const feats: any[] = fc?.features || [];
  const geom = feats.find((f) => f.geometry)?.geometry?.type || "none";
  const fields = new Map<string, any[]>();
  for (const f of feats.slice(0, 5000)) for (const [k, v] of Object.entries(f.properties || {})) { if (k.startsWith("_")) continue; if (!fields.has(k)) fields.set(k, []); fields.get(k)!.push(v); }
  const out = [`Layer "${name}": ${feats.length.toLocaleString()} ${geom} features${feats.length > 5000 ? " (statistics from the first 5,000)" : ""}.`];
  for (const [k, vs] of [...fields.entries()].slice(0, 40)) {
    const nn = vs.filter((v) => v !== null && v !== undefined && v !== "");
    const nums = nn.map(Number).filter((n) => Number.isFinite(n));
    if (nn.length && nums.length === nn.length) {
      const sum = nums.reduce((a, b) => a + b, 0);
      out.push(`- ${k} (number): ${nn.length} values, min ${Math.min(...nums)}, max ${Math.max(...nums)}, mean ${+(sum / nums.length).toFixed(3)}, total ${+sum.toFixed(3)}`);
    } else {
      const c = new Map<string, number>(); for (const v of nn) { const s = String(v).slice(0, 60); c.set(s, (c.get(s) || 0) + 1); }
      const top = [...c.entries()].sort((a, b) => b[1] - a[1]);
      out.push(`- ${k} (text): ${nn.length} values, ${c.size} different${top.length ? `; most common: ${top.slice(0, 10).map(([v, n]) => `${v} (${n})`).join(", ")}` : ""}`);
    }
  }
  if (sample) out.push(`Sample records: ${JSON.stringify(feats.slice(0, sample).map((f) => Object.fromEntries(Object.entries(f.properties || {}).filter(([k]) => !k.startsWith("_")).map(([k, v]) => [k, typeof v === "string" ? v.slice(0, 120) : v]))))}`);
  return out.join("\n");
}

/** Ask the AI about a web map or dashboard. `load` gathers its layers when the panel opens. */
export function AskAI({ title, about, load, onClose }: { title: string; about: string; load: () => Promise<{ name: string; fc: any }[]>; onClose: () => void }) {
  const [ctx, setCtx] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<{ role: "user" | "assistant"; text: string }[]>([]);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    load().then((ls) => setCtx([`Title: ${title}`, about, ...ls.map((l) => summarizeLayer(l.name, l.fc))].filter(Boolean).join("\n\n").slice(0, 78000))).catch(() => setCtx(`Title: ${title}\n${about}`));
  }, []);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [msgs, busy]);
  async function ask(text = q) {
    text = text.trim();
    if (!text || busy || ctx == null) return;
    setQ(""); setMsgs((m) => [...m, { role: "user", text }]); setBusy(true);
    try {
      const a = await api.ai<string>("ask", { question: text, context: ctx, history: msgs });
      setMsgs((m) => [...m, { role: "assistant", text: a }]);
    } catch (e: any) { setMsgs((m) => [...m, { role: "assistant", text: `⚠ ${e.message}` }]); } finally { setBusy(false); }
  }
  const starters = ["What does this map show?", "Summarize the data in each layer", "What stands out in this data?"];
  return (
    <aside className="askai card" aria-label="Ask AI">
      <header><I n="sparkle" size={16} /><b>Ask about this {about.startsWith("A dashboard") ? "dashboard" : "map"}</b><div className="grow" /><button className="icon" aria-label="Close" onClick={onClose}><I n="x" /></button></header>
      <div className="askmsgs">
        {!msgs.length && <div className="askhello"><p className="mute small">Answers come from the layers' fields, counts, statistics and a sample of records{ctx == null ? " (loading…)" : ""}. They can be wrong, so check what matters.</p>
          {starters.map((s) => <button key={s} className="chip" disabled={ctx == null} onClick={() => ask(s)}>{s}</button>)}</div>}
        {msgs.map((m, i) => <div key={i} className={"askmsg " + m.role}>{m.text}</div>)}
        {busy && <div className="askmsg assistant mute">Thinking…</div>}
        <div ref={end} />
      </div>
      <form className="askin" onSubmit={(e) => { e.preventDefault(); ask(); }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ask a question" aria-label="Question" disabled={ctx == null} />
        <button className="btn pri sm" disabled={busy || !q.trim() || ctx == null} aria-label="Ask"><I n="send" size={15} /></button>
      </form>
    </aside>
  );
}
