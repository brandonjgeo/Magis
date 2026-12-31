// Organization administration, part two: the activity dashboard, adding members in bulk,
// the username convention, and the home page's sections.
import { useEffect, useMemo, useState } from "react";
import { api, ROLE_LABEL, TYPE_LABEL, type HomeSection, type Item, type ItemType, type Role, type User } from "../api";
import { err, get, set, toast, useApp } from "../state";
import { go, href, openPath } from "../router";
import { I, Modal, ImageField, ItemPicker, Spinner, Segmented, timeAgo, AccessBadge, TYPE_ICON, saveFile } from "../ui";
import { RichEdit } from "../rich";
import { parseCSV } from "./Create";
import { APPS, SECTION_TYPES, homeSections, newSection } from "./Home";
import { PATTERNS, applyPattern, usernameFor } from "../../shared/naming.mjs";

const fmtBytes = (n: number) => (n >= 1073741824 ? (n / 1073741824).toFixed(1) + " GB" : n >= 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.round(n / 1024) + " KB");
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);

// ------------------------------------------------------------------ activity dashboard
export function Dashboard() {
  const [days, setDays] = useState<"7" | "30" | "90" | "365">("30");
  const [d, setD] = useState<any>(null);
  const load = () => { setD(null); api.dashboard(Number(days)).then(setD).catch(err); };
  useEffect(load, [days]);
  return (
    <div className="dash">
      <div className="row gap wrap dashbar">
        <h2 className="grow">Activity dashboard</h2>
        <Segmented value={days} onChange={setDays} options={[["7", "7 days"], ["30", "30 days"], ["90", "90 days"], ["365", "Year"]]} label="Period" />
        <button className="btn sm" title="Every event in the activity log, oldest to newest, as a spreadsheet" onClick={exportAllActivity}><I n="download" size={14} />Export all activity (CSV)</button>
        <button className="icon" aria-label="Refresh" title="Refresh" onClick={load}><I n="refresh" /></button>
      </div>
      {!d ? <Spinner /> : <DashBody d={d} />}
      <AuditLog />
    </div>
  );
}

function DashBody({ d }: { d: any }) {
  const m = d.members, si = d.sign_ins;
  const kpi = (label: string, value: string | number, sub: string, ic: string, tone = "", to?: string) => (
    <a className={"kpi " + tone} href={to ? href(to) : undefined}><span className="kic"><I n={ic} size={18} /></span><b>{typeof value === "number" ? value.toLocaleString() : value}</b><span>{label}</span><small>{sub}</small></a>
  );
  const attention: [string, string, string, any[]?][] = [];
  if (si.failed) attention.push(["shield", `${si.failed} failed sign-in${si.failed === 1 ? "" : "s"}`, si.failed_by_user.map(([u, n]: [string, number]) => `${u} (${n})`).join(", "), undefined]);
  if (m.temporary.length) attention.push(["lock", `${m.temporary.length} member${m.temporary.length === 1 ? " hasn't" : "s haven't"} replaced a temporary password`, "They were added or reset and haven't signed in since.", m.temporary]);
  if (m.never.length) attention.push(["user", `${m.never.length} never signed in`, "Send them their sign-in details again, or remove the accounts.", m.never]);
  if (m.dormant.length) attention.push(["eyeoff", `${m.dormant.length} inactive for 90+ days`, "Consider disabling accounts no one uses.", m.dormant]);
  if (m.admins < 2) attention.push(["gear", "Only one administrator", "Make a second member an administrator so the organization isn't locked out if that account is lost."]);
  if (d.content.stale) attention.push(["activity", `${d.content.stale} item${d.content.stale === 1 ? "" : "s"} not updated or viewed in a year`, "Candidates to archive or delete."]);
  if (d.projects.editing.length) attention.push(["desktop", `${d.projects.editing.length} team project${d.projects.editing.length === 1 ? " is" : "s are"} checked out`, d.projects.editing.map((p: any) => `${p.title} (${p.name || p.user}, ${timeAgo(p.since)})`).join(" · ")]);
  return (
    <>
      <div className="kpis">
        {kpi("Active members", `${m.active} of ${m.total}`, `${pct(m.active, m.total)}% signed in during the period`, "users", "", "/org/members")}
        {kpi("Sign-ins", si.total, `${si.desktop} from GIS Pro desktop`, "logout")}
        {kpi("Failed sign-ins", si.failed, si.failed ? "Check for guessing below" : "None", "shield", si.failed ? "warn" : "")}
        {kpi("Views", d.views.total, `${d.views.all_time.toLocaleString()} all time`, "eye")}
        {kpi("New content", d.content.created, `${d.content.total} items · ${d.content.deleted} deleted`, "plus", "", "/gallery")}
        {kpi("Field submissions", d.field.submissions, `${d.field.apps} field app${d.field.apps === 1 ? "" : "s"}`, "field")}
        {kpi("Public items", d.content.public, "Visible to anyone with the link", "globe", "", "/org/site")}
        {kpi("Storage", fmtBytes(d.storage.total), `Layers ${fmtBytes(d.storage.layers)} · files ${fmtBytes(d.storage.files)}`, "cloud")}
      </div>
      <div className="dgrid">
        <section className="card pad"><h3>Views per day</h3><Spark data={d.views.by_day} color="var(--brand)" /></section>
        <section className="card pad"><h3>Sign-ins per day</h3><Spark data={d.sign_ins.by_day} color="var(--accent)" /></section>
        <section className="card pad"><h3>Field submissions per day</h3><Spark data={d.field.by_day} color="#ff6b35" /></section>
        <section className="card pad"><h3>Content created per day</h3><Spark data={d.content.created_by_day} color="#7b61ff" /></section>
      </div>
      <div className="dgrid two-one">
        <section className="card pad">
          <h3>Most viewed in the period</h3>
          {!d.views.top.length ? <p className="mute">No views yet in this period.</p> : (
            <div className="tscroll"><table className="list compact">
              <thead><tr><th>Item</th><th>Owner</th><th className="n">Views</th><th className="n">All time</th></tr></thead>
              <tbody>{d.views.top.map((t: any) => (
                <tr key={t.id}><td><a href={href(openPath(t.type, t.id))} className="lt"><I n={TYPE_ICON[t.type as ItemType]} size={15} /><span><b>{t.title}</b><small>{TYPE_LABEL[t.type as ItemType]} <AccessBadge a={t.access} /></small></span></a></td>
                  <td>{t.owner_name}</td><td className="n"><b>{t.views.toLocaleString()}</b></td><td className="n">{t.all_time.toLocaleString()}</td></tr>
              ))}</tbody>
            </table></div>
          )}
        </section>
        <section className="card pad">
          <h3>Needs attention</h3>
          {!attention.length ? <p className="ok"><I n="check" size={16} />Nothing needs attention.</p> : attention.map(([ic, t, sub, who], i) => (
            <details key={i} className="attn">
              <summary><I n={ic} size={16} /><span><b>{t}</b><small>{sub}</small></span></summary>
              {who && <ul>{who.slice(0, 20).map((u: User) => <li key={u.id}><a href={href("/org/members")}>{u.name}</a> <small className="mute">@{u.username} · {ROLE_LABEL[u.role]}{u.last_login ? ` · last ${timeAgo(u.last_login)}` : ""}</small></li>)}</ul>}
            </details>
          ))}
        </section>
      </div>
      <div className="dgrid">
        <section className="card pad"><h3>Most active creators</h3>
          {!d.creators.length ? <p className="mute">No content made or changed in this period.</p> : d.creators.map((c: any) => <Bar key={c.username} label={c.name} n={c.n} max={d.creators[0].n} />)}
        </section>
        <section className="card pad"><h3>Content by type</h3>
          {Object.entries(TYPE_LABEL).map(([k, l]) => <Bar key={k} label={l} n={d.content.by_type[k] || 0} max={d.content.total} />)}
        </section>
        <section className="card pad"><h3>Who can see content</h3>
          {[["private", "Only the owner"], ["org", "Organization"], ["public", "Everyone"]].map(([k, l]) => <Bar key={k} label={l} n={d.content.by_access[k] || 0} max={d.content.total} />)}
          {d.content.recently_public.length > 0 && <><h4>Recently made public</h4><ul className="plain">{d.content.recently_public.map((a: any, i: number) => <li key={i}><b>{a.title || a.item}</b> <small className="mute">by {a.user} · {timeAgo(a.at)}</small></li>)}</ul></>}
        </section>
        <section className="card pad"><h3>Members by role</h3>
          {(["admin", "creator", "viewer"] as Role[]).map((r) => <Bar key={r} label={ROLE_LABEL[r]} n={m.by_role[r] || 0} max={m.total} />)}
          {m.disabled > 0 && <p className="small mute">{m.disabled} disabled account{m.disabled === 1 ? "" : "s"}.</p>}
        </section>
      </div>
    </>
  );
}

export const Bar = ({ label, n, max }: { label: string; n: number; max: number }) => (
  <div className="hbar"><span>{label}</span><div><i style={{ width: `${max ? (n / max) * 100 : 0}%` }} /></div><b>{n.toLocaleString()}</b></div>
);

function Spark({ data, color }: { data: [string, number][]; color: string }) {
  const max = Math.max(1, ...data.map((x) => x[1]));
  const total = data.reduce((a, x) => a + x[1], 0);
  const w = 100 / data.length;
  return (
    <div className="spark">
      <b>{total.toLocaleString()}</b>
      <svg viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label={`${total} in the period`}>
        {data.map(([day, v], i) => <rect key={day} x={i * w + w * 0.12} width={w * 0.76} y={40 - (v / max) * 38} height={Math.max(v ? 1.2 : 0.4, (v / max) * 38)} fill={color} opacity={v ? 1 : 0.25}><title>{`${new Date(day + "T12:00").toLocaleDateString()}: ${v}`}</title></rect>)}
      </svg>
      <div className="sparkx"><small>{new Date(data[0][0] + "T12:00").toLocaleDateString()}</small><small>Today</small></div>
    </div>
  );
}

const WORDS: Record<string, string> = {
  "sign-in": "signed in", "sign-in-failed": "failed to sign in as", setup: "set up the portal", "item-created": "created", "item-deleted": "deleted", "item-shared": "changed sharing of",
  "item-copied": "copied", "layer-updated": "updated the features of", "org-updated": "changed organization settings", "user-created": "added member", "user-updated": "changed member",
  "user-deleted": "deleted member", "users-bulk": "added members in bulk", "password-reset": "reset the password of", "password-changed": "changed their password", "pages-export": "exported the public site",
  "member-tags": "changed the member tags", "ai-use": "used AI", "ai-on": "turned AI on", "ai-off": "turned AI off", "ai-settings": "changed the AI settings", "ai-key": "set the AI key", "ai-key-removed": "removed the AI key", "field-submit": "sent a submission to", "field-edit": "changed a submission in", "field-delete": "deleted a submission in", "project-version": "saved a version of",
};
const csvCell = (c: any) => { const s = c == null ? "" : typeof c === "object" ? JSON.stringify(c) : String(c); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
/** Every event in the activity log as a CSV: time, member, action and a description, then a column for each detail recorded. */
async function exportAllActivity() {
  try {
    const all = (await api.activity(true)).slice().reverse();
    if (!all.length) return toast("The activity log is empty.");
    const fixed = ["at", "user", "action"];
    const extra = [...new Set(all.flatMap((x) => Object.keys(x)))].filter((k) => !fixed.includes(k)).sort();
    const rows = [["time", "member", "action", "description", ...extra], ...all.map((x) => [x.at, x.user || "", x.action, WORDS[x.action] || x.action, ...extra.map((k) => x[k])])];
    const s = "\ufeff" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n");
    if (await saveFile(`activity-${new Date().toISOString().slice(0, 10)}.csv`, s, "text/csv", "CSV spreadsheet")) toast(`Exported ${all.length.toLocaleString()} events`);
  } catch (e) { err(e); }
}
function AuditLog() {
  const [a, setA] = useState<any[] | null>(null);
  const [q, setQ] = useState("");
  const [kind, setKind] = useState("");
  const [open, setOpen] = useState(false);
  useEffect(() => { if (open && !a) api.activity().then(setA).catch(err); }, [open]);
  const text = (x: any) => `${x.user || "someone"} ${WORDS[x.action] || x.action} ${x.title ? `"${x.title}"` : ""}${x.target ? ` @${x.target}` : ""}${x.role ? ` (now ${x.role})` : ""}${x.access ? ` (now ${x.access})` : ""}${x.added != null ? ` (${x.added} added, ${x.failed} not)` : ""}${x.client === "gispro-desktop" ? " from GIS Pro desktop" : ""}`;
  const shown = (a || []).filter((x) => (!kind || x.action === kind) && (!q || text(x).toLowerCase().includes(q.toLowerCase())));
  const csv = () => {
    const rows = [["time", "user", "action", "item", "title", "target", "details"], ...shown.map((x) => [x.at, x.user || "", x.action, x.item || "", x.title || "", x.target || "", JSON.stringify(Object.fromEntries(Object.entries(x).filter(([k]) => !["at", "user", "action", "item", "title", "target"].includes(k))))])];
    const s = rows.map((r) => r.map((c) => (/[",\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c)).join(",")).join("\r\n");
    saveFile("audit-log.csv", "\ufeff" + s, "text/csv", "CSV spreadsheet");
  };
  return (
    <section className="card pad">
      <details open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
        <summary><h3 style={{ display: "inline" }}>Audit log</h3> <span className="mute small">Everything that happened, newest first</span></summary>
        <div className="row gap wrap" style={{ margin: "10px 0" }}>
          <label className="search grow"><I n="search" size={16} /><input placeholder="Search the log" value={q} onChange={(e) => setQ(e.target.value)} /></label>
          <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Kind of event"><option value="">Everything</option>{Object.entries(WORDS).map(([k, w]) => <option key={k} value={k}>{w[0].toUpperCase() + w.slice(1)}</option>)}</select>
          <button className="btn sm" disabled={!shown.length} onClick={csv}><I n="download" size={14} />CSV</button>
        </div>
        {!a ? <Spinner /> : !shown.length ? <p className="mute">Nothing matches.</p> : (
          <div className="tscroll"><table className="list compact"><tbody>{shown.slice(0, 500).map((x, i) => (
            <tr key={i} className={x.action === "sign-in-failed" ? "warnrow" : ""}><td className="nowrap" title={new Date(x.at).toLocaleString()}>{timeAgo(x.at)}</td><td>{text(x)}</td></tr>
          ))}</tbody></table></div>
        )}
      </details>
    </section>
  );
}

// ------------------------------------------------------------------ username convention
/** The organization's username for a name, unique against the given ones. */
export function suggestName(name: string, taken: Set<string>) {
  const s = get().org?.settings || ({} as any);
  return usernameFor(s.username_pattern || "{f}{last}", name, s.username_code || "", (c: string) => taken.has(c.toLowerCase()));
}

export function UsernameConvention() {
  const org = useApp((s) => s.org)!;
  const [s, setS] = useState({ username_pattern: org.settings.username_pattern || "", username_code: org.settings.username_code || "", enforce_username_pattern: !!org.settings.enforce_username_pattern });
  const sample = ["B. Goodenough", "María José Núñez", "Sam O'Neil"];
  return (
    <section className="card pad">
      <h3>Username convention</h3>
      <p className="mute small">New members get a username from this pattern. When you add members, it's filled in for you; a second person with the same name gets a number.</p>
      <div className="two">
        <label className="f"><span>Pattern</span>
          <select value={s.username_pattern} onChange={(e) => setS({ ...s, username_pattern: e.target.value })}>
            <option value="">No convention (type each username)</option>
            {PATTERNS.map(([p, l, ex]: string[]) => <option key={p} value={p}>{l} (like {ex})</option>)}
          </select></label>
        <label className="f"><span>Organization code</span><input value={s.username_code} maxLength={12} onChange={(e) => setS({ ...s, username_code: e.target.value.replace(/[^A-Za-z0-9]/g, "") })} placeholder="CA" />
          <small className="mute">Letters and numbers, used for {"{org}"}. Its case is kept.</small></label>
      </div>
      <label className="f"><span>Or write your own</span><input value={s.username_pattern} spellCheck={false} onChange={(e) => setS({ ...s, username_pattern: e.target.value })} placeholder="{f}{last}_{org}" />
        <small className="mute">{"{first} {last} {f} (first initial) {l} (last initial) {middle_initial} {org}"}, plus letters, numbers, dots, dashes and underscores.</small></label>
      {s.username_pattern && <div className="note"><I n="user" size={15} /><span>{sample.map((n) => `${n} → ${applyPattern(s.username_pattern, n, s.username_code) || "(nothing)"}`).join(" · ")}</span></div>}
      <label className="chk big"><input type="checkbox" checked={s.enforce_username_pattern} disabled={!s.username_pattern} onChange={(e) => setS({ ...s, enforce_username_pattern: e.target.checked })} />
        <span><b>Require the convention</b><small>Adding a member with a username that doesn't follow it is refused. Existing usernames don't change.</small></span></label>
      <button className="btn pri" onClick={async () => { try { set({ org: await api.setOrg({ settings: { ...org.settings, ...s } }) }); toast("Saved"); } catch (e) { err(e); } }}>Save</button>
    </section>
  );
}

// ------------------------------------------------------------------ bulk members
type Row = { name: string; email: string; role: Role; teams: string; username: string };
const blankRow = (role: Role = "viewer"): Row => ({ name: "", email: "", role, teams: "", username: "" });
const HEAD: Record<string, keyof Row | "first" | "last"> = {
  name: "name", "full name": "name", "display name": "name", member: "name", first: "first", "first name": "first", firstname: "first", given: "first", "given name": "first",
  last: "last", "last name": "last", lastname: "last", surname: "last", "family name": "last", email: "email", "e-mail": "email", "email address": "email", mail: "email",
  role: "role", "user type": "role", team: "teams", teams: "teams", group: "teams", groups: "teams", username: "username", "user name": "username", login: "username", user: "username",
};
const normRole = (r: string, fallback: Role): Role => { const x = r.trim().toLowerCase(); return x.startsWith("admin") ? "admin" : x.startsWith("creat") || x === "publisher" || x === "editor" ? "creator" : x.startsWith("view") || x === "user" || x === "reader" ? "viewer" : fallback; };
/** Rows from pasted spreadsheet cells or a CSV file, with or without a header row. */
export function rowsFrom(text: string, role: Role): Row[] {
  const tab = text.includes("\t");
  const grid = (tab ? text.split(/\r?\n/).map((l) => l.split("\t")) : parseCSV(text)).map((r) => r.map((c) => c.trim())).filter((r) => r.some(Boolean));
  if (!grid.length) return [];
  const h = grid[0].map((c) => HEAD[c.toLowerCase()]);
  const hasHead = h.filter(Boolean).length >= 1 && grid[0].every((c) => !c.includes("@"));
  const cols = hasHead ? h : ["name", "email", "role", "teams", "username"];
  return (hasHead ? grid.slice(1) : grid).map((r) => {
    const o: any = blankRow(role);
    let first = "", last = "";
    cols.forEach((k, i) => { const v = r[i] || ""; if (!k) return; if (k === "first") first = v; else if (k === "last") last = v; else o[k] = v; });
    if (!o.name) o.name = [first, last].filter(Boolean).join(" ");
    o.role = normRole(o.role || "", role);
    return o as Row;
  }).filter((r) => r.name || r.email);
}

export function BulkAdd({ users, onClose, onDone }: { users: User[]; onClose: () => void; onDone: () => void }) {
  const org = useApp((s) => s.org)!;
  const [role, setRole] = useState<Role>("viewer");
  const [rows, setRows] = useState<Row[]>([blankRow(), blankRow(), blankRow()]);
  const [paste, setPaste] = useState("");
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<any[] | null>(null);
  const [teams, setTeams] = useState<string[]>([]);
  useEffect(() => { api.teams().then((t) => setTeams(t.map((x) => x.name))).catch(() => {}); }, []);
  const conv = !!org.settings.username_pattern;
  // what each row's username will be: typed, or from the convention, unique across the list
  const preview = useMemo(() => {
    const taken = new Set(users.map((u) => u.username.toLowerCase()));
    return rows.map((r) => {
      const u = r.username.trim() || (r.name.trim() ? suggestName(r.name, taken) : "");
      if (u) taken.add(u.toLowerCase());
      return u;
    });
  }, [rows, users, org.settings.username_pattern, org.settings.username_code]);
  const filled = rows.filter((r) => r.name.trim());
  const upd = (i: number, p: Partial<Row>) => setRows((x) => x.map((r, j) => (j === i ? { ...r, ...p } : r)));
  const load = (text: string) => {
    const r = rowsFrom(text, role);
    if (!r.length) return toast("No members found. Put one per line: name, email, role, teams.");
    setRows((x) => [...x.filter((y) => y.name.trim() || y.email.trim()), ...r]);
    setPaste("");
    toast(`${r.length} member${r.length === 1 ? "" : "s"} added to the list`);
  };
  async function submit() {
    setBusy(true);
    try {
      const list = rows.map((r, i) => ({ ...r, username: r.username.trim() || preview[i] })).filter((r) => r.name.trim());
      const { results } = await api.bulkUsers(list);
      setRes(results); onDone();
    } catch (e) { err(e); } finally { setBusy(false); }
  }
  const portal = location.origin + location.pathname;
  const okRows = (res || []).filter((r) => r.ok);
  const credsCSV = () => {
    const s = [["name", "username", "email", "role", "temporary_password", "sign_in_at"], ...okRows.map((r) => [r.name, r.username, r.email || "", r.role, r.password, portal])].map((r) => r.map((c: string) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(",")).join("\r\n");
    saveFile("new-members.csv", s, "text/csv", "CSV spreadsheet");
  };
  const template = () => {
    saveFile("members-template.csv", "first_name,last_name,email,role,teams\r\nB.,Goodenough,b.goodenough@example.org,creator,Field crew\r\nSam,Ortiz,sam.ortiz@example.org,viewer,\r\n", "text/csv", "CSV spreadsheet");
  };
  if (res) return (
    <Modal title={`Added ${okRows.length} of ${res.length} members`} wide onClose={onClose} actions={<><button className="btn" disabled={!okRows.length} onClick={credsCSV}><I n="download" size={15} />Download sign-in details</button>
      <button className="btn" disabled={!okRows.length} onClick={() => navigator.clipboard.writeText(okRows.map((r) => `${r.name}\nUsername: ${r.username}\nTemporary password: ${r.password}`).join("\n\n") + `\n\nSign in at ${portal}`).then(() => toast("Copied"))}><I n="copy" size={15} />Copy</button>
      <button className="btn pri" onClick={onClose}>Done</button></>}>
      <div className="note warn"><I n="lock" size={15} /><span>These temporary passwords aren't shown again. Download or copy them now and send each person theirs by a channel you trust. Everyone chooses their own password when they first sign in.</span></div>
      <div className="tscroll"><table className="list compact">
        <thead><tr><th>#</th><th>Name</th><th>Username</th><th>Role</th><th>Temporary password</th></tr></thead>
        <tbody>{res.map((r) => (
          <tr key={r.row} className={r.ok ? "" : "warnrow"}><td>{r.row}</td><td>{r.name || "—"}</td>
            {r.ok ? <><td><code>{r.username}</code></td><td>{ROLE_LABEL[r.role as Role]}{r.teams?.length ? ` · ${r.teams.join(", ")}` : ""}</td><td><code>{r.password}</code></td></> : <td colSpan={3} className="error">{r.error}</td>}</tr>
        ))}</tbody>
      </table></div>
    </Modal>
  );
  return (
    <Modal title="Add members in bulk" wide onClose={onClose} actions={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy || !filled.length} onClick={submit}>{busy ? "Adding…" : `Add ${filled.length || ""} member${filled.length === 1 ? "" : "s"}`}</button></>}>
      <div className="row gap wrap bulkbar">
        <label className="f"><span>Role, when a row doesn't say</span><select value={role} onChange={(e) => setRole(e.target.value as Role)}>{(["viewer", "creator", "admin"] as Role[]).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</select></label>
        <label className="btn"><I n="upload" size={15} />Upload CSV<input type="file" accept=".csv,.txt,.tsv,text/csv" hidden onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) load(await f.text()); }} /></label>
        <button className="btn ghost" onClick={template}><I n="download" size={15} />CSV template</button>
      </div>
      <p className="small mute">Columns: <b>name</b> (or <b>first_name</b> and <b>last_name</b>), <b>email</b>, <b>role</b> (viewer, creator or administrator), <b>teams</b> (separate several with ;), and <b>username</b> if you don't want the {conv ? "convention's" : "suggested"} one. Up to 1,000 at a time.</p>
      <details className="pastebox"><summary>Paste from a spreadsheet</summary>
        <textarea rows={4} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={"Copy rows from Excel or Google Sheets and paste them here\nB. Goodenough\tb.goodenough@example.org\tcreator"} />
        <button className="btn sm" disabled={!paste.trim()} onClick={() => load(paste)}>Add to the list</button>
      </details>
      <div className="tscroll bulk">
        <table className="list compact edit">
          <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Teams</th><th>Username</th><th /></tr></thead>
          <tbody>{rows.map((r, i) => (
            <tr key={i}>
              <td><input value={r.name} onChange={(e) => upd(i, { name: e.target.value })} placeholder="B. Goodenough" aria-label={`Name, row ${i + 1}`} /></td>
              <td><input type="email" value={r.email} onChange={(e) => upd(i, { email: e.target.value })} aria-label={`Email, row ${i + 1}`} /></td>
              <td><select value={r.role} onChange={(e) => upd(i, { role: e.target.value as Role })} aria-label={`Role, row ${i + 1}`}>{(["viewer", "creator", "admin"] as Role[]).map((x) => <option key={x} value={x}>{ROLE_LABEL[x]}</option>)}</select></td>
              <td><input value={r.teams} list="bulk-teams" onChange={(e) => upd(i, { teams: e.target.value })} aria-label={`Teams, row ${i + 1}`} /></td>
              <td><input value={r.username} onChange={(e) => upd(i, { username: e.target.value.replace(/\s+/g, "") })} placeholder={preview[i] || ""} aria-label={`Username, row ${i + 1}`} /></td>
              <td><button className="icon sm" aria-label={`Remove row ${i + 1}`} onClick={() => setRows((x) => x.length > 1 ? x.filter((_, j) => j !== i) : [blankRow(role)])}><I n="x" size={14} /></button></td>
            </tr>
          ))}</tbody>
        </table>
        <datalist id="bulk-teams">{teams.map((t) => <option key={t} value={t} />)}</datalist>
      </div>
      <button className="btn sm" onClick={() => setRows((x) => [...x, blankRow(role), blankRow(role), blankRow(role)])}><I n="plus" size={14} />More rows</button>
      <p className="small mute">The server makes a temporary password for each member. You'll see them once, after adding.</p>
    </Modal>
  );
}

// ------------------------------------------------------------------ home page sections
export function HomeEditor() {
  const org = useApp((s) => s.org)!;
  const [secs, setSecs] = useState<HomeSection[]>(() => homeSections(org.home).map((s) => ({ ...s })));
  const [h, setH] = useState({ title: org.home.title, subtitle: org.home.subtitle, banner: org.home.banner });
  const [open, setOpen] = useState<string | null>(null);
  const [pick, setPick] = useState<string | null>(null);
  const [titles, setTitles] = useState<Record<string, Item>>({});
  const ids = secs.flatMap((s) => (s.type === "featured" ? s.items || [] : []));
  useEffect(() => { Promise.all(ids.filter((id) => !titles[id]).map((id) => api.item(id).catch(() => null))).then((r) => setTitles((t) => ({ ...t, ...Object.fromEntries(r.filter(Boolean).map((x) => [x!.id, x!])) }))); }, [ids.join()]);
  const upd = (id: string, p: Partial<HomeSection>) => setSecs((l) => l.map((s) => (s.id === id ? { ...s, ...p } : s)));
  const move = (i: number, d: number) => setSecs((l) => { const c = [...l]; const [x] = c.splice(i, 1); c.splice(Math.max(0, Math.min(c.length, i + d)), 0, x); return c; });
  async function save() {
    const featured = [...new Set(secs.flatMap((s) => (s.type === "featured" && !s.hidden ? s.items || [] : [])))];
    try { set({ org: await api.setOrg({ home: { ...org.home, ...h, featured, show_recent: secs.some((s) => s.type === "recent" && !s.hidden), sections: secs } }) }); toast("Home page saved"); } catch (e) { err(e); }
  }
  const label = (t: string) => SECTION_TYPES.find((x) => x[0] === t)?.[1] || t;
  return (
    <section className="card pad homeedit">
      <div className="row gap wrap"><h3 className="grow">Home page</h3><button className="btn ghost" onClick={() => go("/")}><I n="eye" size={15} />View</button><button className="btn pri" onClick={save}>Save home page</button></div>
      <p className="mute small">The home page is made of sections, shown top to bottom. Hide one to keep its settings for later.</p>
      {secs.map((s, i) => {
        const on = open === s.id;
        return (
          <div key={s.id} className={"hsedit" + (on ? " on" : "") + (s.hidden ? " off" : "")}>
            <div className="row gap qhead" onClick={() => setOpen(on ? null : s.id)}>
              <I n={SECTION_TYPES.find((x) => x[0] === s.type)?.[2] || "layout"} size={16} />
              <b className="grow">{label(s.type)}{s.title ? <small className="mute"> · {s.title}</small> : null}</b>
              <button className="icon sm" title={s.hidden ? "Show" : "Hide"} aria-label={s.hidden ? "Show section" : "Hide section"} onClick={(e) => { e.stopPropagation(); upd(s.id, { hidden: !s.hidden }); }}><I n={s.hidden ? "eyeoff" : "eye"} size={14} /></button>
              <button className="icon sm" aria-label="Move up" disabled={!i} onClick={(e) => { e.stopPropagation(); move(i, -1); }}><I n="up" size={14} /></button>
              <button className="icon sm" aria-label="Move down" disabled={i === secs.length - 1} onClick={(e) => { e.stopPropagation(); move(i, 1); }}><I n="down" size={14} /></button>
              <button className="icon sm" aria-label="Delete section" onClick={(e) => { e.stopPropagation(); setSecs((l) => l.filter((x) => x.id !== s.id)); }}><I n="trash" size={14} /></button>
            </div>
            {on && (
              <div className="qbody">
                {s.type !== "hero" && <label className="f"><span>Heading</span><input value={s.title || ""} onChange={(e) => upd(s.id, { title: e.target.value })} placeholder="No heading" /></label>}
                {s.type === "hero" && <>
                  <label className="f"><span>Heading</span><input value={h.title} onChange={(e) => setH({ ...h, title: e.target.value })} placeholder={org.name} /></label>
                  <label className="f"><span>Subheading</span><input value={h.subtitle} onChange={(e) => setH({ ...h, subtitle: e.target.value })} placeholder={org.tagline} /></label>
                  <ImageField label="Banner image" value={h.banner} onChange={(banner) => setH({ ...h, banner })} hint="A wide photo or map image, at least 1800 pixels across." />
                  <div className="two">
                    <div className="f"><span>Height</span><Segmented value={s.height || "tall"} onChange={(v) => upd(s.id, { height: v })} options={[["compact", "Compact"], ["tall", "Tall"], ["full", "Full screen"]]} /></div>
                    <div className="f"><span>Text</span><Segmented value={s.align || "left"} onChange={(v) => upd(s.id, { align: v })} options={[["left", "Left"], ["center", "Centered"]]} /></div>
                  </div>
                  <label className="f"><span>Darken the image</span><input type="range" min={0} max={0.85} step={0.05} value={s.overlay ?? 0.55} onChange={(e) => upd(s.id, { overlay: +e.target.value })} /></label>
                  <label className="chk"><input type="checkbox" checked={s.buttons !== false} onChange={(e) => upd(s.id, { buttons: e.target.checked })} />Show buttons</label>
                  {s.buttons !== false && <label className="f"><span>Create button makes a</span><select value={s.create || "story"} onChange={(e) => upd(s.id, { create: e.target.value })}>{APPS.map(([t]) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}</select></label>}
                </>}
                {s.type === "apps" && <div className="f"><span>Apps to show</span><div className="chips">{APPS.map(([t, l]) => { const v: string[] = s.apps || APPS.map((a) => a[0]); const has = v.includes(t); return <button key={t} className={has ? "on" : ""} aria-pressed={has} onClick={() => upd(s.id, { apps: has ? v.filter((x) => x !== t) : [...v, t] })}><I n={TYPE_ICON[t]} size={14} />{l}</button>; })}</div></div>}
                {s.type === "featured" && <div className="f"><span>Items</span>
                  <div className="feat">
                    {(s.items || []).map((id: string, j: number) => <div key={id} className="fitem"><b>{titles[id]?.title || "…"}</b><small>{titles[id] ? TYPE_LABEL[titles[id].type] : ""}{titles[id] && titles[id].access !== "public" ? " · not public, so hidden on the public site" : ""}</small>
                      <button className="icon sm" aria-label="Move up" disabled={!j} onClick={() => { const c = [...s.items]; [c[j - 1], c[j]] = [c[j], c[j - 1]]; upd(s.id, { items: c }); }}><I n="up" size={14} /></button>
                      <button className="icon sm" aria-label="Remove" onClick={() => upd(s.id, { items: s.items.filter((x: string) => x !== id) })}><I n="x" size={14} /></button></div>)}
                    <button className="btn sm" onClick={() => setPick(s.id)}><I n="plus" size={15} />Add an item</button>
                  </div></div>}
                {(s.type === "featured" || s.type === "recent" || s.type === "type") && <div className="f"><span>Layout</span><Segmented value={s.layout || "grid"} onChange={(v) => upd(s.id, { layout: v })} options={[["grid", "Grid"], ["row", "Scrolling row"], ["list", "List"], ["spotlight", "Spotlight"]]} /></div>}
                {s.type === "type" && <div className="two">
                  <label className="f"><span>Kind</span><select value={s.item_type} onChange={(e) => upd(s.id, { item_type: e.target.value })}>{(Object.keys(TYPE_LABEL) as ItemType[]).map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}s</option>)}</select></label>
                  <label className="f"><span>Order</span><select value={s.sort || "modified"} onChange={(e) => upd(s.id, { sort: e.target.value })}><option value="modified">Recently updated</option><option value="views">Most viewed</option></select></label>
                </div>}
                {(s.type === "recent" || s.type === "type" || s.type === "field") && <label className="f"><span>How many</span><input type="number" min={1} max={24} value={s.count || (s.type === "type" ? 4 : s.type === "field" ? 6 : 8)} onChange={(e) => upd(s.id, { count: Math.max(1, Math.min(24, +e.target.value || 1)) })} /></label>}
                {s.type === "field" && <p className="small mute">Shows the field apps each visitor can use, with a Collect button. Hidden for visitors with none.</p>}
                {s.type === "stats" && <p className="small mute">Counts of what each visitor can see: maps, stories, dashboards, layers, field submissions and views.</p>}
                {s.type === "links" && <div className="f"><span>Links</span>
                  {(s.links || []).map((l: any, j: number) => (
                    <div key={j} className="row gap linkedit">
                      <input value={l.label} onChange={(e) => upd(s.id, { links: s.links.map((x: any, k: number) => (k === j ? { ...x, label: e.target.value } : x)) })} placeholder="Label" aria-label="Link label" />
                      <input value={l.url} onChange={(e) => upd(s.id, { links: s.links.map((x: any, k: number) => (k === j ? { ...x, url: e.target.value.trim() } : x)) })} placeholder="https://" aria-label="Link address" />
                      <input value={l.note || ""} onChange={(e) => upd(s.id, { links: s.links.map((x: any, k: number) => (k === j ? { ...x, note: e.target.value } : x)) })} placeholder="Note (optional)" aria-label="Link note" />
                      <button className="icon sm" aria-label="Remove link" onClick={() => upd(s.id, { links: s.links.filter((_: any, k: number) => k !== j) })}><I n="x" size={14} /></button>
                    </div>
                  ))}
                  <button className="btn sm" onClick={() => upd(s.id, { links: [...(s.links || []), { label: "", url: "https://", note: "" }] })}><I n="plus" size={14} />Add a link</button>
                  <small className="mute">Web addresses (https://), email (mailto:), or pages of this portal (#/gallery).</small></div>}
                {s.type === "text" && <>
                  <div className="f"><span>Text</span><RichEdit html={s.html || ""} onChange={(html) => upd(s.id, { html })} placeholder="Write something" /></div>
                  <div className="f"><span>Alignment</span><Segmented value={s.align || "left"} onChange={(v) => upd(s.id, { align: v })} options={[["left", "Left"], ["center", "Centered"]]} /></div>
                </>}
                {s.type !== "hero" && <label className="chk"><input type="checkbox" checked={!!s.tint} onChange={(e) => upd(s.id, { tint: e.target.checked })} />Tinted background</label>}
              </div>
            )}
          </div>
        );
      })}
      <div className="qadd"><span className="small mute">Add a section:</span>{SECTION_TYPES.map(([t, l, ic]) => <button key={t} className="btn sm" onClick={() => { const n = newSection(t); setSecs((x) => [...x, n]); setOpen(n.id); }}><I n={ic} size={14} />{l}</button>)}</div>
      <div className="row gap"><button className="btn pri" onClick={save}>Save home page</button><button className="btn ghost" onClick={() => { setSecs(homeSections(org.home)); setH({ title: org.home.title, subtitle: org.home.subtitle, banner: org.home.banner }); }}>Undo changes</button></div>
      {pick && <ItemPicker types={["story", "webmap", "dashboard", "portfolio", "field", "layer"]} title="Feature an item" onClose={() => setPick(null)}
        onPick={(it) => { const s = secs.find((x) => x.id === pick)!; setPick(null); setTitles((t) => ({ ...t, [it.id]: it })); if (!(s.items || []).includes(it.id)) upd(s.id, { items: [...(s.items || []), it.id] }); }} />}
    </section>
  );
}
