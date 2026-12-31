// Organization administration: members and roles, theme and branding, home page, sharing rules,
// the public GitHub Pages site and the activity dashboard (OrgAdmin.tsx).
import { useEffect, useMemo, useState } from "react";
import { api, ROLE_INFO, ROLE_LABEL, TYPE_LABEL, type Item, type Org as OrgT, type Role, type Team, type User } from "../api";
import { err, set, toast, useApp } from "../state";
import { go, href } from "../router";
import { I, Modal, ColorField, ImageField, ItemPicker, Spinner, Segmented, timeAgo } from "../ui";
import { FONTS, PRESETS, themeVars } from "../theme";
import { initials } from "../App";
import { fileUrl, isGitHub, type AISettings, type AIFeature, type Hosting as HostingT } from "../api";
import { GitHubMembers, GitHubSitePanel, PublishToGitHub } from "./GitHub";
import { BulkAdd, Dashboard, HomeEditor, UsernameConvention, suggestName } from "./OrgAdmin";

type Tab = "overview" | "members" | "theme" | "home" | "settings" | "ai" | "site";

export default function Org({ tab = "overview" }: { tab?: string }) {
  const t = (tab === "activity" ? "overview" : (tab as Tab)) || "overview";
  // in groups, in the order an administrator sets up and then looks after an organization
  const gh = isGitHub();
  const groups: [string, [Tab, string, string][]][] = [
    ["Overview", [["overview", gh ? "Overview" : "Activity dashboard", "chart"]]],
    ["People", [["members", "Members", "users"], ...(gh ? [] : [["settings", "Security and sharing", "lock"] as [Tab, string, string]])]],
    ["Look and feel", [["theme", "Theme and branding", "palette"], ["home", "Home page", "home"]]],
    ["Publishing", [["site", gh ? "GitHub Pages site" : "Public site", "globe"]]],
    ...(gh ? [] : [["Features", [["ai", "AI", "sparkle"]]] as [string, [Tab, string, string][]]]),
  ];
  return (
    <main className="page wide">
      <div className="pagehead"><div><h1>Organization</h1><p className="mute">Members, roles, branding and the public site.</p></div></div>
      <div className="orgcols">
        <nav className="side" aria-label="Organization">{groups.map(([g, tabs]) => (
          <div key={g} className="sidegrp" role="group" aria-label={g}>
            <span className="sidehd">{g}</span>
            {tabs.map(([k, l, ic]) => <a key={k} href={href(`/org/${k}`)} className={t === k ? "on" : ""} aria-current={t === k ? "page" : undefined}><I n={ic} size={16} />{l}</a>)}
          </div>
        ))}</nav>
        <div className="grow">
          {t === "overview" && (isGitHub() ? <GitHubSitePanel /> : <Dashboard />)}
          {t === "members" && (isGitHub() ? <GitHubMembers /> : <Members />)}
          {t === "theme" && <ThemeEditor />}
          {t === "home" && <HomeEditor />}
          {t === "settings" && !isGitHub() && <><Settings /><UsernameConvention /></>}
          {t === "ai" && !isGitHub() && <AISettingsPage />}
          {t === "site" && (isGitHub() ? <GitHubSitePanel /> : <Hosting />)}
        </div>
      </div>
    </main>
  );
}

async function saveOrg(patch: any) {
  try { const org = await api.setOrg(patch); set({ org }); toast("Saved"); } catch (e) { err(e); }
}

// ------------------------------------------------------------------ members
const tempPassword = () => {
  const a = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  const r = crypto.getRandomValues(new Uint32Array(14));
  return Array.from(r, (x) => a[x % a.length]).join("");
};

function Members() {
  const me = useApp((s) => s.user)!;
  const [users, setUsers] = useState<User[] | null>(null);
  const [q, setQ] = useState("");
  const [role, setRole] = useState<"" | Role>("");
  const [tag, setTag] = useState("");
  const [team, setTeam] = useState("");
  const [teams, setTeams] = useState<Team[]>([]);
  const tagList = useApp((s) => s.org?.member_tags) || [];
  const [dlg, setDlg] = useState<null | { kind: "add" | "bulk" | "tags" } | { kind: "reset" | "delete"; u: User }>(null);
  const load = () => api.users().then(setUsers).catch(err);
  useEffect(() => { load(); api.teams().then(setTeams).catch(() => setTeams([])); }, []);
  const inTeam = useMemo(() => new Set(teams.find((t) => t.id === team)?.members.map((m) => m.id) || []), [teams, team]);
  const teamsOf = (u: User) => teams.filter((t) => t.members.some((m) => m.id === u.id)).map((t) => t.name);
  const shown = (users || []).filter((u) => (!role || u.role === role) && (!tag || (tag === "__none" ? !u.tags?.length : u.tags?.includes(tag))) && (!team || inTeam.has(u.id))
    && (!q || `${u.name} ${u.username} ${u.email} ${(u.tags || []).join(" ")} ${teamsOf(u).join(" ")}`.toLowerCase().includes(q.toLowerCase())));
  async function patch(u: User, p: Partial<User>) {
    try { await api.updateUser(u.id, p); toast("Saved"); load(); } catch (e) { err(e); }
  }
  return (
    <section className="card pad">
      <div className="row gap wrap">
        <h3 className="grow">Members</h3>
        <button className="btn" onClick={() => setDlg({ kind: "tags" })}><I n="tag" size={16} />Manage tags</button>
        <button className="btn" onClick={() => setDlg({ kind: "bulk" })}><I n="users" size={16} />Add in bulk</button>
        <button className="btn pri" onClick={() => setDlg({ kind: "add" })}><I n="plus" size={16} />Add member</button>
      </div>
      <div className="row gap wrap memberfilters">
        <label className="search grow"><I n="search" size={16} /><input placeholder="Search names, usernames, emails, tags and teams" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search members" /></label>
        <select value={role} onChange={(e) => setRole(e.target.value as any)} aria-label="Filter by role"><option value="">All roles</option>{(["viewer", "creator", "admin"] as Role[]).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</select>
        <select value={tag} onChange={(e) => setTag(e.target.value)} aria-label="Filter by tag"><option value="">All tags</option>{tagList.map((t) => <option key={t} value={t}>{t}</option>)}<option value="__none">No tags</option></select>
        <select value={team} onChange={(e) => setTeam(e.target.value)} aria-label="Filter by team"><option value="">All teams</option>{teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
        {(q || role || tag || team) && <button className="btn sm ghost" onClick={() => { setQ(""); setRole(""); setTag(""); setTeam(""); }}>Clear</button>}
      </div>
      <div className="roles">{(["viewer", "creator", "admin"] as Role[]).map((r) => <div key={r}><b>{ROLE_LABEL[r]}</b><small>{ROLE_INFO[r]}</small></div>)}</div>
      {!users ? <Spinner /> : (
        <div className="tscroll"><table className="list memberlist">
          <thead><tr><th>Member</th><th>Role</th><th>Tags</th><th>Teams</th><th>Status</th><th>Last sign-in</th><th /></tr></thead>
          <tbody>{shown.map((u) => (
            <tr key={u.id} className={u.disabled ? "dim" : ""}>
              <td><div className="who"><span className="avatar sm">{u.avatar ? <img src={fileUrl(u.avatar)} alt="" /> : initials(u.name)}</span><span><b>{u.name}{u.id === me.id && " (you)"}</b><small>@{u.username}{u.email ? ` · ${u.email}` : ""}</small></span></div></td>
              <td><select value={u.role} disabled={u.id === me.id} onChange={(e) => patch(u, { role: e.target.value as Role })} aria-label={`Role for ${u.name}`}>{(["viewer", "creator", "admin"] as Role[]).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</select></td>
              <td><MemberTags u={u} all={tagList} onChange={(tags) => patch(u, { tags })} onManage={() => setDlg({ kind: "tags" })} /></td>
              <td className="small">{teamsOf(u).join(", ") || <span className="mute">None</span>}</td>
              <td>{u.disabled ? <span className="badge">Disabled</span> : u.must_change_password ? <span className="badge">Temporary password</span> : <span className="badge acc-public">Active</span>}</td>
              <td>{timeAgo(u.last_login)}</td>
              <td className="acts">
                {u.id !== me.id && <>
                  <button className="btn sm ghost" onClick={() => setDlg({ kind: "reset", u })}>Reset password</button>
                  <button className="btn sm ghost" onClick={() => patch(u, { disabled: !u.disabled })}>{u.disabled ? "Enable" : "Disable"}</button>
                  <button className="btn sm ghost danger" aria-label={`Delete ${u.name}`} onClick={() => setDlg({ kind: "delete", u })}><I n="trash" size={15} /></button>
                </>}
              </td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {dlg?.kind === "add" && <AddMember users={users || []} onClose={() => setDlg(null)} onDone={load} />}
      {users && !shown.length && <p className="mute" style={{ padding: "8px 2px" }}>No members match{tag || team ? " these filters" : ""}.</p>}
      {dlg?.kind === "tags" && <ManageTags users={users || []} onClose={() => setDlg(null)} onDone={load} />}
      {dlg?.kind === "bulk" && <BulkAdd users={users || []} onClose={() => setDlg(null)} onDone={load} />}
      {dlg?.kind === "reset" && <ResetPassword u={dlg.u} onClose={() => setDlg(null)} onDone={load} />}
      {dlg?.kind === "delete" && <DeleteMember u={dlg.u} users={users || []} onClose={() => setDlg(null)} onDone={load} />}
    </section>
  );
}

/** A member's tags as chips, with a menu to add or remove the organization's tags. */
function MemberTags({ u, all, onChange, onManage }: { u: User; all: string[]; onChange: (t: string[]) => void; onManage: () => void }) {
  const [open, setOpen] = useState<null | { left: number; top?: number; bottom?: number }>(null);
  const mine = u.tags || [];
  // the menu floats over the page (the member table clips anything inside it), below the button or above it near the bottom
  const toggleMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (open) return setOpen(null);
    const r = e.currentTarget.getBoundingClientRect();
    const room = window.innerHeight - r.bottom;
    setOpen(room > 300 ? { left: r.left, top: r.bottom + 4 } : { left: r.left, bottom: window.innerHeight - r.top + 4 });
  };
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => { if (!(e.target as HTMLElement).closest?.(".mtmenu, .mtadd")) setOpen(null); };
    const gone = () => setOpen(null);
    document.addEventListener("mousedown", close); window.addEventListener("scroll", gone, true); window.addEventListener("resize", gone);
    return () => { document.removeEventListener("mousedown", close); window.removeEventListener("scroll", gone, true); window.removeEventListener("resize", gone); };
  }, [open]);
  const toggle = (t: string) => onChange(mine.includes(t) ? mine.filter((x) => x !== t) : [...mine, t]);
  return (
    <div className="mtags">
      {mine.map((t) => <span key={t} className="chip">{t}<button aria-label={`Remove the tag ${t} from ${u.name}`} onClick={() => toggle(t)}>×</button></span>)}
      <span className="mtadd">
        <button className="btn sm ghost" aria-label={`Tags for ${u.name}`} aria-expanded={!!open} onClick={toggleMenu}><I n="plus" size={13} />{mine.length ? "" : "Tag"}</button>
        {open && (
          <div className="mtmenu card" role="menu" style={open}>
            {!all.length && <p className="mute small">No tags yet.</p>}
            {all.map((t) => <label key={t} className="chk"><input type="checkbox" checked={mine.includes(t)} onChange={() => toggle(t)} /> {t}</label>)}
            <button className="btn sm ghost" onClick={() => { setOpen(null); onManage(); }}>Manage tags…</button>
          </div>
        )}
      </span>
    </div>
  );
}

/** Make, rename and delete the organization's member tags. */
function ManageTags({ users, onClose, onDone }: { users: User[]; onClose: () => void; onDone: () => void }) {
  const org = useApp((s) => s.org)!;
  const [rows, setRows] = useState(() => (org.member_tags || []).map((t) => ({ from: t, name: t })));
  const [nw, setNw] = useState("");
  const [busy, setBusy] = useState(false);
  const count = (t: string) => users.filter((u) => u.tags?.includes(t)).length;
  const add = () => { const t = nw.trim(); if (!t) return; if (rows.some((r) => r.name.toLowerCase() === t.toLowerCase())) return toast(`There's already a tag ${t}`); setRows([...rows, { from: "", name: t }]); setNw(""); };
  async function save() {
    setBusy(true);
    try {
      const tags = rows.map((r) => r.name.trim()).filter(Boolean);
      const renames = Object.fromEntries(rows.filter((r) => r.from && r.name.trim() && r.name.trim() !== r.from).map((r) => [r.from, r.name.trim()]));
      const r = await api.setMemberTags(tags, renames);
      set({ org: r.org }); toast("Tags saved"); onDone(); onClose();
    } catch (e) { err(e); } finally { setBusy(false); }
  }
  return (
    <Modal title="Member tags" onClose={onClose} actions={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save tags"}</button></>}>
      <p className="mute small">Tags group members across teams, for example by department, office or certification. Filter the member list by tag; renaming or deleting a tag changes it for every member.</p>
      <div className="tagrows">
        {rows.map((r, i) => (
          <div key={i} className="row gap">
            <input className="grow" value={r.name} aria-label={`Tag ${i + 1}`} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
            <span className="mute small nowrap">{r.from ? `${count(r.from)} member${count(r.from) === 1 ? "" : "s"}` : "new"}</span>
            <button className="btn sm ghost danger" aria-label={`Delete the tag ${r.name}`} onClick={() => setRows(rows.filter((_, j) => j !== i))}><I n="trash" size={14} /></button>
          </div>
        ))}
        {!rows.length && <p className="mute">No tags yet.</p>}
      </div>
      <div className="row gap" style={{ marginTop: 10 }}>
        <input className="grow" placeholder="New tag, e.g. Field crew" value={nw} onChange={(e) => setNw(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} aria-label="New tag" />
        <button className="btn" onClick={add}><I n="plus" size={15} />Add</button>
      </div>
    </Modal>
  );
}

function AddMember({ users, onClose, onDone }: { users: User[]; onClose: () => void; onDone: () => void }) {
  const org = useApp((s) => s.org)!;
  const [f, setF] = useState({ name: "", username: "", email: "", role: "viewer" as Role, password: tempPassword() });
  const [typed, setTyped] = useState(false);
  const taken = useMemo(() => new Set(users.map((u) => u.username.toLowerCase())), [users]);
  // the username follows the organization's convention until someone types their own
  const auto = org.settings.username_pattern ? suggestName(f.name, taken) : f.name.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, ".").replace(/^\.|\.$/g, "");
  const username = typed ? f.username : auto;
  const [made, setMade] = useState<User | null>(null);
  const [msg, setMsg] = useState("");
  async function add() {
    try { setMade(await api.createUser({ ...f, username })); onDone(); } catch (e: any) { setMsg(e.message); }
  }
  if (made) return (
    <Modal title="Member added" onClose={onClose} actions={<button className="btn pri" onClick={onClose}>Done</button>}>
      <p>Send {made.name} these sign-in details by a channel you trust. They'll choose their own password when they first sign in.</p>
      <div className="copyrow"><code>{location.origin + location.pathname}{"\n"}Username: {made.username}{"\n"}Temporary password: {f.password}</code>
        <button className="btn sm" onClick={() => navigator.clipboard.writeText(`${location.origin + location.pathname}\nUsername: ${made.username}\nTemporary password: ${f.password}`).then(() => toast("Copied"))}>Copy</button></div>
      <p className="mute small">The temporary password isn't shown again.</p>
    </Modal>
  );
  return (
    <Modal title="Add a member" onClose={onClose} actions={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={!username || !f.name} onClick={add}>Add member</button></>}>
      <div className="two">
        <label className="f">Name<input autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label className="f">Username<input value={username} onChange={(e) => { setTyped(true); setF({ ...f, username: e.target.value.replace(/\s+/g, "") }); }} placeholder="bgoodenough" />
          <small className="mute">{org.settings.username_pattern ? `From the convention ${org.settings.username_pattern}${typed ? " (changed by hand)" : ""}` : "Letters, numbers, dots, dashes and underscores"}</small></label>
      </div>
      <label className="f">Email (optional)<input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
      <div className="f"><span>Role</span>
        <div className="access">{(["viewer", "creator", "admin"] as Role[]).map((r) => (
          <button key={r} role="radio" aria-checked={f.role === r} className={f.role === r ? "on" : ""} onClick={() => setF({ ...f, role: r })}><I n={r === "admin" ? "gear" : r === "creator" ? "edit" : "eye"} /><span><b>{ROLE_LABEL[r]}</b><small>{ROLE_INFO[r]}</small></span></button>
        ))}</div>
      </div>
      <label className="f">Temporary password<span className="cf"><input value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /><button className="btn sm" onClick={() => setF({ ...f, password: tempPassword() })}>New</button></span></label>
      {msg && <p className="error" role="alert">{msg}</p>}
    </Modal>
  );
}

function ResetPassword({ u, onClose, onDone }: { u: User; onClose: () => void; onDone: () => void }) {
  const [pw] = useState(tempPassword());
  const [done, setDone] = useState(false);
  return (
    <Modal title={`Reset ${u.name}'s password`} onClose={onClose} actions={done ? <button className="btn pri" onClick={onClose}>Done</button> : <><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" onClick={async () => { try { await api.resetPassword(u.id, pw); setDone(true); onDone(); } catch (e) { err(e); } }}>Reset password</button></>}>
      {done ? <>
        <p>Their sessions were signed out. Send them this temporary password; they'll pick a new one when they sign in.</p>
        <div className="copyrow"><code>{pw}</code><button className="btn sm" onClick={() => navigator.clipboard.writeText(pw).then(() => toast("Copied"))}>Copy</button></div>
      </> : <p>This signs {u.name} out everywhere and sets a temporary password they must change.</p>}
    </Modal>
  );
}

function DeleteMember({ u, users, onClose, onDone }: { u: User; users: User[]; onClose: () => void; onDone: () => void }) {
  const owners = users.filter((x) => x.id !== u.id && x.role !== "viewer" && !x.disabled);
  const [to, setTo] = useState(owners[0]?.id || "");
  const [n, setN] = useState<number | null>(null);
  useEffect(() => { api.items({ owner: u.id }).then((r) => setN(r.length)).catch(() => setN(0)); }, []);
  return (
    <Modal title={`Delete ${u.name}?`} onClose={onClose} actions={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn danger" onClick={async () => { try { await api.deleteUser(u.id, to || undefined); toast("Member deleted"); onClose(); onDone(); } catch (e) { err(e); } }}>Delete member</button></>}>
      <p>Their account is removed and they're signed out. This can't be undone. To keep them out for now instead, disable the account.</p>
      {n ? <label className="f">Their {n} item(s)
        <select value={to} onChange={(e) => setTo(e.target.value)}>
          {owners.map((o) => <option key={o.id} value={o.id}>Give them to {o.name}</option>)}
          <option value="">Delete them too</option>
        </select></label> : null}
    </Modal>
  );
}

// ------------------------------------------------------------------ theme
function ThemeEditor() {
  const org = useApp((s) => s.org)!;
  const [o, setO] = useState<OrgT>(org);
  const th = o.theme;
  const setT = (p: Partial<OrgT["theme"]>) => setO({ ...o, theme: { ...o.theme, ...p } });
  const vars = useMemo(() => themeVars(th), [th]);
  return (
    <div className="themecols">
      <section className="card pad">
        <h3>Branding</h3>
        <label className="f">Organization name<input value={o.name} onChange={(e) => setO({ ...o, name: e.target.value })} /></label>
        <label className="f">Tagline<input value={o.tagline} onChange={(e) => setO({ ...o, tagline: e.target.value })} /></label>
        <label className="chk"><input type="checkbox" checked={o.show_logo !== false} onChange={(e) => setO({ ...o, show_logo: e.target.checked })} /> Show a logo in the header</label>
        {o.show_logo !== false ? <ImageField label="Logo" value={o.logo} max={400} onChange={(logo) => setO({ ...o, logo })} hint="A square PNG with a transparent background works best. With none, a globe mark stands in." />
          : <p className="mute small">The header shows the organization's name alone.</p>}
        <h3>Theme</h3>
        <div className="presets">{Object.entries(PRESETS).map(([k, p]) => (
          <button key={k} className={th.preset === k ? "on" : ""} onClick={() => setT({ ...(p as any), preset: k, mode: (p as any).mode || "light" })} aria-pressed={th.preset === k}>
            <span style={{ background: `linear-gradient(135deg, ${p.header} 0 40%, ${p.brand} 40% 70%, ${p.accent} 70%)` }} />{p.label}
          </button>
        ))}</div>
        <div className="two">
          <ColorField label="Brand (buttons, links)" value={th.brand} onChange={(brand) => setT({ brand, preset: "custom" })} />
          <ColorField label="Accent" value={th.accent} onChange={(accent) => setT({ accent, preset: "custom" })} />
          <ColorField label="Header" value={th.header} onChange={(header) => setT({ header, preset: "custom" })} />
          <ColorField label="Header text" value={th.header_text} onChange={(header_text) => setT({ header_text, preset: "custom" })} />
          <ColorField label="Page background" value={th.bg} onChange={(bg) => setT({ bg, preset: "custom" })} />
          <ColorField label="Panels and cards" value={th.surface} onChange={(surface) => setT({ surface, preset: "custom" })} />
          <ColorField label="Text" value={th.text} onChange={(text) => setT({ text, preset: "custom" })} />
          <label className="f">Corner roundness<input type="range" min={0} max={22} value={th.radius} onChange={(e) => setT({ radius: +e.target.value })} /></label>
        </div>
        <label className="f">Typeface<select value={th.font} onChange={(e) => setT({ font: e.target.value })}>{Object.entries(FONTS).map(([k, f]) => <option key={k} value={k}>{f.label}</option>)}</select></label>
        <div className="f"><span>Appearance</span><Segmented value={th.mode} onChange={(mode) => setT({ mode })} options={[["light", "Light"], ["dark", "Dark"], ["auto", "Follow the device"]]} /></div>
        <p className="mute small">Members can still switch to dark mode for themselves with the moon button. Stories and dashboards can also have their own theme.</p>
        <div className="row gap"><button className="btn pri" onClick={() => saveOrg(o)}>Save theme</button><button className="btn ghost" onClick={() => setO(org)}>Undo changes</button></div>
      </section>
      <section className="preview" style={vars as any} aria-label="Preview">
        <div className="pv-head" style={{ background: th.header, color: th.header_text }}>{o.show_logo !== false && (o.logo ? <img src={fileUrl(o.logo)} alt="" /> : <span className="mark"><I n="globe" size={15} /></span>)}<b>{o.name}</b><span className="grow" /><span>Home</span><span>Gallery</span></div>
        <div className="pv-body">
          <h2>{o.tagline || "Your tagline"}</h2>
          <p style={{ color: "var(--mute)" }}>This is how pages, cards and buttons look.</p>
          <div className="pv-card"><div className="pv-thumb" /><div><span className="badge acc-org">Organization</span><b>Floodplain review 2026</b><small>Story · Updated today</small></div></div>
          <div className="row gap"><span className="btn pri">Primary</span><span className="btn">Secondary</span><span className="btn" style={{ background: "var(--accent)", color: "var(--accent-on)", borderColor: "transparent" }}>Accent</span></div>
          <p><a style={{ color: "var(--brand)" }}>A link</a> · <span className="tag">tag</span></p>
        </div>
      </section>
    </div>
  );
}

function Settings() {
  const org = useApp((s) => s.org)!;
  const [s, setS] = useState(org.settings);
  return (
    <section className="card pad">
      <h3>Security and sharing</h3>
      <label className="chk big"><input type="checkbox" checked={s.anonymous_access} onChange={(e) => setS({ ...s, anonymous_access: e.target.checked })} /><span><b>Let people who aren't signed in see public content</b><small>Turn off to make the portal members-only. The GitHub Pages site always shows only public content.</small></span></label>
      <label className="chk big"><input type="checkbox" checked={s.allow_public} onChange={(e) => setS({ ...s, allow_public: e.target.checked })} /><span><b>Let creators share with everyone (public)</b><small>Turn off to keep all content inside the organization.</small></span></label>
      <label className="f">New content is shared with<select value={s.default_access} onChange={(e) => setS({ ...s, default_access: e.target.value as any })}><option value="private">Only the owner</option><option value="org">The organization</option>{s.allow_public && <option value="public">Everyone (public)</option>}</select></label>
      <div className="note"><I n="lock" size={15} /><span>Passwords are stored as salted scrypt hashes. Sign-ins expire after 14 days, and repeated failed sign-ins are slowed down. Run the server behind HTTPS when people sign in over a network.</span></div>
      <button className="btn pri" onClick={() => saveOrg({ settings: s })}>Save</button>
    </section>
  );
}

type Where = "github" | "s3" | "azure" | "folder" | "server";
const WHERE: [Where, string, string, string][] = [
  ["github", "GitHub Pages", "share", "Easiest: free hosting from a GitHub repository. Needs a GitHub account and a token."],
  ["s3", "Amazon S3", "globe", "An S3 bucket's static website, optionally behind CloudFront. Also MinIO, Cloudflare R2, Wasabi and other S3-compatible storage."],
  ["azure", "Azure Storage", "globe", "A storage account's static website ($web container), optionally behind Azure Front Door or a CDN."],
  ["folder", "Your own web server", "download", "Export to a folder and serve it with IIS, nginx, Apache or any static host, inside or outside your network."],
  ["server", "Run the whole portal on a server", "gear", "Not a read-only copy: this portal itself on a server (Windows, Linux, a VM, a container) that members sign in to."],
];

/** The public site: where it's hosted, and publishing to it. Keys and tokens are used once and never kept. */
function Hosting() {
  const [h, setH] = useState<HostingT | null>(null);
  const [where, setWhere] = useState<Where>("github");
  const [n, setN] = useState<number | null>(null);
  useEffect(() => {
    api.hosting().then((x) => { setH(x); setWhere(x.target || "github"); }).catch(() => setH({ target: "github" }));
    api.items({ access: "public" }).then((x) => setN(x.length)).catch(() => setN(null));
  }, []);
  const choose = (w: Where) => { setWhere(w); api.setHosting({ target: w }).then(setH).catch(() => undefined); };
  if (!h) return <Spinner />;
  return (
    <>
      <section className="card pad">
        <h3>Public site</h3>
        <p>A read-only copy of everything shared with <b>Everyone (public)</b> ({n ?? "…"} item{n === 1 ? "" : "s"} right now), with their layers and images, that anyone can browse without signing in. Members keep making and editing content here, then publish again to update it.</p>
        {h.last && <p className="mute small"><I n="check" size={13} /> Last published {timeAgo(h.last.at)} to <b>{h.last.to}</b> ({h.last.items} item{h.last.items === 1 ? "" : "s"}){h.last.site && <> · <a href={h.last.site} target="_blank" rel="noopener noreferrer">open the site</a></>}</p>}
        <div className="wheres" role="radiogroup" aria-label="Where to host">
          {WHERE.map(([k, l, ic, d]) => (
            <button key={k} role="radio" aria-checked={where === k} className={where === k ? "on" : ""} onClick={() => choose(k)}>
              <I n={ic} size={18} /><span><b>{l}</b><small>{d}</small></span>
            </button>
          ))}
        </div>
      </section>
      {where === "github" && <PublishToGitHub />}
      {where === "s3" && <PublishS3 saved={h.s3} onDone={setH} />}
      {where === "azure" && <PublishAzure saved={h.azure} onDone={setH} />}
      {where === "folder" && <ExportFolder saved={h.folder} />}
      {where === "server" && <RunOnServer proxy={!!h.trust_proxy} />}
    </>
  );
}

function Published({ r }: { r: any }) {
  return (
    <div className="ok"><I n="check" size={16} /><div>
      <b>Published {r.items} item(s) to {r.to}</b>
      <span>{r.uploaded} file(s) uploaded{r.removed ? `, ${r.removed} old file(s) removed` : ""}.{r.cdn ? " The CDN is refreshing: changes show within a few minutes." : ""}</span>
      {r.site ? <span>The site: <a href={r.site} target="_blank" rel="noopener noreferrer">{r.site}</a></span> : <span>Open it at the storage account's static website address (Storage account → Static website → Primary endpoint).</span>}
      {r.warnings?.length > 0 && <ul>{r.warnings.map((w: string) => <li key={w}>{w}</li>)}</ul>}
    </div></div>
  );
}

function PublishS3({ saved, onDone }: { saved?: HostingT["s3"]; onDone: (h: HostingT) => void }) {
  const [f, setF] = useState({ bucket: "", region: "us-east-1", endpoint: "", prefix: "", distribution: "", site_url: "", ...(saved || {}), key: "", secret: "", session: "" });
  const [busy, setBusy] = useState(false);
  const [r, setR] = useState<any>(null);
  const [more, setMore] = useState(!!(saved?.endpoint || saved?.prefix || saved?.site_url));
  const p = (k: keyof typeof f) => ({ value: f[k], onChange: (e: any) => setF({ ...f, [k]: e.target.value }) });
  async function go() {
    setBusy(true); setR(null);
    try { setR(await api.publishCloud({ kind: "s3", ...f })); setF((x) => ({ ...x, key: "", secret: "", session: "" })); onDone(await api.hosting()); } catch (e) { err(e); } finally { setBusy(false); }
  }
  return (
    <section className="card pad">
      <h3><I n="globe" size={17} /> Publish to Amazon S3</h3>
      <div className="two">
        <label className="f">Bucket<input {...p("bucket")} placeholder="maps.example.org" /></label>
        <label className="f">Region<input {...p("region")} placeholder="us-east-1" /></label>
        <label className="f">Access key ID<input {...p("key")} autoComplete="off" placeholder="AKIA…" /></label>
        <label className="f">Secret access key<input {...p("secret")} type="password" autoComplete="off" /></label>
        <label className="f">CloudFront distribution ID <small className="mute">optional: refreshes the CDN after publishing</small><input {...p("distribution")} placeholder="E1ABCDEF2GHIJ" /></label>
        <label className="f">Session token <small className="mute">only for temporary keys</small><input {...p("session")} type="password" autoComplete="off" /></label>
      </div>
      <button className="btn sm ghost" onClick={() => setMore(!more)}><I n="chev" size={14} />{more ? "Fewer options" : "More options: a folder, S3-compatible storage, the site's address"}</button>
      {more && <div className="two">
        <label className="f">Folder in the bucket <small className="mute">optional</small><input {...p("prefix")} placeholder="portal" /></label>
        <label className="f">S3-compatible endpoint <small className="mute">leave empty for Amazon</small><input {...p("endpoint")} placeholder="https://<account>.r2.cloudflarestorage.com" /></label>
        <label className="f">The site's address <small className="mute">optional, for example your CloudFront or custom domain</small><input {...p("site_url")} placeholder="https://maps.example.org" /></label>
      </div>}
      <button className="btn pri" disabled={busy || !f.bucket || !f.key || !f.secret} onClick={go}><I n="share" size={16} />{busy ? "Publishing…" : "Publish to S3"}</button>
      {r && <Published r={r} />}
      <p className="mute small">The keys are used for this publish only; the portal doesn't keep them. The bucket, region and the other settings are remembered.</p>
      <details className="steps"><summary>Setting up the bucket</summary><ol>
        <li>Create a bucket. For a website straight from S3, turn on <b>Properties → Static website hosting</b> with index document <code>index.html</code> and error document <code>404.html</code>, and allow public reads of the bucket. With CloudFront, keep the bucket private and give the distribution access to it (origin access control), with <code>404.html</code> as its error page.</li>
        <li>Make an IAM user or role whose policy allows <code>s3:PutObject</code>, <code>s3:DeleteObject</code> and <code>s3:ListBucket</code> on that bucket only, and <code>cloudfront:CreateInvalidation</code> if you use CloudFront. Create an access key for it.</li>
        <li>To publish on a schedule instead, run <code>node server/export.mjs --s3 &lt;bucket&gt; --region &lt;region&gt;</code> with <code>AWS_ACCESS_KEY_ID</code> and <code>AWS_SECRET_ACCESS_KEY</code> set (add <code>--cloudfront &lt;id&gt;</code>, <code>--prefix</code> or <code>--endpoint</code> as needed).</li>
      </ol></details>
    </section>
  );
}

function PublishAzure({ saved, onDone }: { saved?: HostingT["azure"]; onDone: (h: HostingT) => void }) {
  const [sas, setSas] = useState("");
  const [prefix, setPrefix] = useState(saved?.prefix || "");
  const [site, setSite] = useState(saved?.site_url || "");
  const [busy, setBusy] = useState(false);
  const [r, setR] = useState<any>(null);
  async function go() {
    setBusy(true); setR(null);
    try { setR(await api.publishCloud({ kind: "azure", sas: sas.trim(), prefix, site_url: site })); setSas(""); onDone(await api.hosting()); } catch (e) { err(e); } finally { setBusy(false); }
  }
  return (
    <section className="card pad">
      <h3><I n="globe" size={17} /> Publish to Azure Storage</h3>
      <label className="f">Container SAS URL<input type="password" autoComplete="off" value={sas} onChange={(e) => setSas(e.target.value)} placeholder={saved?.account_url ? `${saved.account_url}?sv=…&sig=…` : "https://<account>.blob.core.windows.net/$web?sv=…&sig=…"} /></label>
      <div className="two">
        <label className="f">Folder in the container <small className="mute">optional</small><input value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder="portal" /></label>
        <label className="f">The site's address <small className="mute">optional: the static website endpoint or your domain</small><input value={site} onChange={(e) => setSite(e.target.value)} placeholder="https://<account>.z13.web.core.windows.net" /></label>
      </div>
      <button className="btn pri" disabled={busy || !sas.trim()} onClick={go}><I n="share" size={16} />{busy ? "Publishing…" : "Publish to Azure"}</button>
      {r && <Published r={r} />}
      <p className="mute small">The SAS URL is used for this publish only; the portal doesn't keep it. Make it short-lived.</p>
      <details className="steps"><summary>Setting up the storage account</summary><ol>
        <li>In the storage account, turn on <b>Data management → Static website</b> with index document <code>index.html</code> and error document <code>404.html</code>. That makes the <code>$web</code> container and shows the site's primary endpoint.</li>
        <li>On the <code>$web</code> container choose <b>Shared access tokens</b>, tick <b>Read, Write, Delete and List</b>, set an expiry, and copy the <b>Blob SAS URL</b>.</li>
        <li>To publish on a schedule instead, run <code>node server/export.mjs --azure env</code> with <code>AZURE_STORAGE_SAS_URL</code> set.</li>
      </ol></details>
    </section>
  );
}

function ExportFolder({ saved }: { saved?: { out: string } }) {
  const [out, setOut] = useState(saved?.out || "");
  const [busy, setBusy] = useState(false);
  const [r, setR] = useState<any>(null);
  return (
    <section className="card pad">
      <h3><I n="download" size={17} /> Export to a folder for your own web server</h3>
      <p>Writes the public site to a folder on the portal's computer. Point a web server at it, or copy it to one.</p>
      <label className="f">Folder<input value={out} onChange={(e) => setOut(e.target.value)} placeholder="enterprise\pages (default), or a share such as \\webserver\wwwroot\maps" /></label>
      <button className="btn pri" disabled={busy} onClick={async () => { setBusy(true); try { setR(await api.exportPages(out || undefined)); } catch (e) { err(e); } finally { setBusy(false); } }}><I n="download" size={16} />{busy ? "Exporting…" : "Export the public site"}</button>
      {r && <div className="ok"><I n="check" size={16} /><div><b>Exported {r.items} item(s) and {r.files} file(s)</b><code>{r.out}</code>{r.warnings?.length > 0 && <ul>{r.warnings.map((w: string) => <li key={w}>{w}</li>)}</ul>}</div></div>}
      <details className="steps"><summary>Serving the folder</summary><ol>
        <li><b>IIS</b>: add a site (or application) whose physical path is the folder. Set <code>404.html</code> as the custom error page for 404 so links into the site work.</li>
        <li><b>nginx</b>: <code>root /var/www/maps; try_files $uri $uri/ /index.html;</code>. <b>Apache</b>: <code>FallbackResource /index.html</code>.</li>
        <li>Any static host works (Netlify, Cloudflare Pages, an intranet file server). From a terminal, <code>npm run pages</code> in the enterprise folder builds the app and exports to <code>enterprise/pages</code>, for scheduled jobs.</li>
      </ol></details>
    </section>
  );
}

function RunOnServer({ proxy }: { proxy: boolean }) {
  return (
    <section className="card pad">
      <h3><I n="gear" size={17} /> Run the whole portal on a server</h3>
      <p>For a portal everyone in the organization signs in to, like a traditional GIS portal, run this portal on a server instead of a desktop: an on-premises Windows or Linux server, an Azure or AWS virtual machine, or a container service (Azure Container Apps, Amazon ECS, Kubernetes). It needs Node.js 20 or newer and one folder for its data; the <code>enterprise/deploy</code> folder has ready-made files.</p>
      <ol className="steps">
        <li><b>Copy</b> the <code>enterprise</code> folder to the server and build it once: <code>npm ci && npm run build</code>.</li>
        <li><b>Start it</b> with a data folder on storage that's backed up: <code>node server/server.mjs --host 0.0.0.0 --port 8790 --data /srv/gispro-data</code>. To keep it running, use the systemd service (Linux), the Windows service script, or the Dockerfile and docker-compose file in <code>enterprise/deploy</code>.</li>
        <li><b>Put HTTPS in front</b>: IIS with URL Rewrite and ARR, nginx, Caddy, an Azure Application Gateway or an AWS load balancer, forwarding to port 8790. Samples for IIS and nginx are in <code>enterprise/deploy</code>. Start the portal with <code>--trust-proxy</code> (or <code>GISPRO_TRUST_PROXY=1</code>) so sign-in limits see each visitor's address{proxy ? <b> (on for this portal)</b> : ""}.</li>
        <li><b>Move content</b> from a desktop portal by copying its data folder (by default <code>%USERPROFILE%\.gispro\enterprise</code>) to the server's data folder while both portals are stopped.</li>
        <li><b>Connect</b> GIS Pro desktop with <b>Sign in to GIS Pro Enterprise</b> and the server's address (for example <code>https://gis.example.org</code>); members sign in there and in their browsers.</li>
      </ol>
      <p className="mute small">The public site options above still work from a server portal, and can be run on a schedule with <code>node server/export.mjs</code>.</p>
    </section>
  );
}

/** AI: on or off for everyone, which parts, which model, and the API key (never shown back). */
function AISettingsPage() {
  const [s, setS] = useState<AISettings | null>(null);
  const [draft, setDraft] = useState<AISettings | null>(null); // changes not saved yet
  const [key, setKey] = useState("");
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState("");
  const [test, setTest] = useState<string | null>(null);
  const [models, setModels] = useState<string[] | null>(null);
  useEffect(() => { api.aiSettings().then((r) => { setS(r); setDraft(r); }).catch(err); }, []);
  const refreshOrg = () => api.org().then((org) => set({ org })).catch(() => undefined);
  if (!s || !draft) return <Spinner />;
  const d = draft;
  const up = (p: Partial<AISettings>) => setDraft({ ...d, ...p });
  const providers = s.providers || {};
  const pr = providers[d.provider] || providers.anthropic;
  const fields = pr?.fields || [];
  const dirty = JSON.stringify([d.enabled, d.provider, d.model, d.base_url, d.region, d.features]) !== JSON.stringify([s.enabled, s.provider, s.model, s.base_url, s.region, s.features]);
  const saved = (r: AISettings) => { setS(r); setDraft(r); refreshOrg(); };
  // one Save for the settings and the key: the key belongs to the provider chosen above
  const save = async () => {
    setBusy("save");
    try {
      let r = s;
      if (key.trim()) { r = await api.setAiKey(key.trim(), remember, d.provider); setKey(""); }
      if (dirty) r = await api.setAiSettings({ enabled: d.enabled, provider: d.provider, model: d.model, base_url: d.base_url, region: d.region, features: d.features });
      else if (r === s) r = await api.aiSettings();
      saved(r); setTest(null); toast("AI settings saved");
    } catch (e) { err(e); } finally { setBusy(""); }
  };
  const pick = (id: string) => { const p = providers[id]; setModels(null); setTest(null); up({ provider: id, model: id === s.provider ? s.model : p?.model || "", base_url: id === s.provider ? s.base_url : "", region: id === s.provider ? s.region : "" }); };
  // where the chosen provider's key comes from (each provider has its own)
  const keyState = (s.keys?.[d.provider] || (d.provider === s.provider ? s.key : "none")) as string;
  const envName = pr?.key_env || "GISPRO_AI_KEY";
  const keyText: Record<string, string> = {
    env: `From the ${envName} environment variable on the portal's server.`, saved: `Kept on this server, ${s.kept_as || "encrypted"}.`,
    memory: "In the portal's memory until it restarts. Enter it again after a restart, or save it.", none: "Not set up yet.", test: "A test stand-in.",
    aws: "Uses the server's AWS credentials (AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY).", keyless: "No key needed for a server of your own; add one if yours asks for it.",
  };
  const groups: [string, string][] = [["cloud", "Cloud services"], ["local", "Your own servers"]];
  return (
    <>
      <section className="card pad">
        <h3><I n="sparkle" size={17} /> AI</h3>
        <p>Light AI help across the portal: suggested summaries and tags, help with writing, questions about maps and dashboards, and field survey drafts. Use any model provider: a cloud service, or a model on your own servers so nothing leaves your network. The portal's server makes every request; browsers never see the key. What's sent is the text or data the person asks about.</p>
        <label className="chk big"><input type="checkbox" checked={d.enabled} onChange={(e) => up({ enabled: e.target.checked })} /><span><b>Turn on AI for the organization</b><small>Off hides every AI button for everyone, and nothing is sent to an AI service. On shows them even before a provider is set up; until then they say what's missing.</small></span></label>
        <div className={d.enabled ? "" : "dim"}>
          <h4>What it helps with</h4>
          {(Object.entries(s.all_features || {}) as [AIFeature, string][]).map(([k, l]) => (
            <label key={k} className="chk"><input type="checkbox" disabled={!d.enabled} checked={d.features[k]} onChange={(e) => up({ features: { ...d.features, [k]: e.target.checked } })} /> {l}</label>
          ))}
        </div>
      </section>

      <section className="card pad">
        <h3>Model provider</h3>
        <label className="f">Provider<select value={d.provider} onChange={(e) => pick(e.target.value)}>
          {groups.map(([g, gl]) => <optgroup key={g} label={gl}>{Object.entries(providers).filter(([, p]) => p.group === g).map(([id, p]) => <option key={id} value={id}>{p.label} · {p.by}</option>)}</optgroup>)}
        </select></label>
        {pr?.help && <p className="mute small">{pr.help}</p>}
        {fields.includes("base_url") && <label className="f">{d.provider === "azure" ? "Endpoint" : "Server address"}<input value={d.base_url} placeholder={pr?.base_url} onChange={(e) => up({ base_url: e.target.value })} /></label>}
        {fields.includes("region") && <label className="f">AWS region<input value={d.region} placeholder={pr?.region || "us-east-1"} onChange={(e) => up({ region: e.target.value })} /></label>}
        {pr?.kind === "anthropic"
          ? <label className="f">Model<select value={d.model} onChange={(e) => up({ model: e.target.value })}>{(s.models || []).map(([id, name, note]) => <option key={id} value={id}>{name}: {note}</option>)}{d.model && !(s.models || []).some(([id]) => id === d.model) && <option value={d.model}>{d.model}</option>}</select></label>
          : <label className="f">{pr?.model_label || "Model"}
              <span className="row gap">
                <input list="ai-models" value={d.model} placeholder="The model's name, as the provider lists it" onChange={(e) => up({ model: e.target.value })} style={{ flex: 1 }} />
                {pr?.kind === "openai" && <button className="btn" disabled={!!busy} title="Ask the provider which models it has" onClick={async () => { setBusy("models"); try { const m = await api.aiModels({ provider: d.provider, base_url: d.base_url }); setModels(m); if (!m.length) toast("The provider listed no models"); } catch (e) { err(e); } finally { setBusy(""); } }}>{busy === "models" ? "Listing…" : "List models"}</button>}
              </span>
              <datalist id="ai-models">{(models || []).map((m) => <option key={m} value={m} />)}</datalist>
            </label>}
        {models && models.length > 0 && <p className="mute small">{models.length} model{models.length === 1 ? "" : "s"} found: pick one in the box above.</p>}
        <div className="keybox">
          <h4>{pr?.kind === "bedrock" ? "Credentials" : "API key"}{pr ? ` for ${pr.label}` : ""}</h4>
          <p className="mute small">{keyState === "none" ? <b>{keyText.none}</b> : <><I n="check" size={13} /> {keyText[keyState] || keyText.none}</>}</p>
          <label className="f">{pr?.kind === "bedrock" ? "Bedrock API key (or leave it empty to use the server's AWS credentials)" : pr?.auth === "none" || pr?.auth === "optional" ? `API key, if your server asks for one` : `${pr?.label || ""} API key`}
            <span className="row gap">
              <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} style={{ flex: 1 }}
                placeholder={keyState === "memory" || keyState === "saved" || keyState === "env" ? "Paste a new key to replace it" : pr?.key_hint || "Paste the key"} />
              {pr?.key_url && <a className="btn" href={pr.key_url} target="_blank" rel="noreferrer">Get a key</a>}
            </span>
          </label>
          <label className="chk"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Keep it on this server so it survives restarts ({s.kept_as || "encrypted"})</label>
          {(keyState === "memory" || keyState === "saved") && <button className="btn sm danger" onClick={async () => { if (!confirm(`Remove the ${pr?.label || ""} key? AI stops working with ${pr?.label || "this provider"} until a key is added again.`)) return; try { saved(await api.clearAiKey(d.provider)); toast("Key removed"); } catch (e) { err(e); } }}>Remove the key</button>}
        </div>
        <div className="row gap wrap savebar">
          <button className="btn pri" disabled={(!dirty && !key.trim()) || !!busy} onClick={save}><I n="check" size={14} /> {busy === "save" ? "Saving…" : "Save"}</button>
          {dirty || key.trim() ? <><button className="btn" disabled={!!busy} onClick={() => { setDraft(s); setModels(null); setKey(""); }}>Discard changes</button><span className="mute small">Unsaved changes</span></>
            : <span className="mute small">{s.enabled ? (s.missing ? <b>On, not ready: {s.missing}</b> : <><I n="check" size={13} /> On and ready</>) : "AI is off"}</span>}
          {!dirty && !key.trim() && <button className="btn" disabled={!!busy || !!s.missing} title={s.missing || "Send a short request to the provider"} onClick={async () => { setBusy("test"); setTest(null); try { const r = await api.testAi(); setTest(`It works: the AI replied "${r.text}".`); } catch (e: any) { setTest(e.message); } finally { setBusy(""); } }}>{busy === "test" ? "Testing…" : "Test the connection"}</button>}
          {test && <span className="small">{test}</span>}
        </div>
      </section>

      <section className="card pad">
        <h3>Keys, and running on a server</h3>
        <details className="steps" open><summary>How keys are kept</summary><ol>
          <li>Create a key in the provider's console (<b>Get a key</b> opens it). A key for its own project or workspace, with a spending limit, keeps the portal's use separate. Cloud providers bill the key's account by use.</li>
          <li>Paste the key above and Save. Each provider keeps its own key. With <b>Keep it</b> on, the portal keeps it {s.kept_as || "encrypted"}; off, it's in memory until the portal restarts. A key entered here is used before an environment variable.</li>
          <li>Or set the environment variable for the portal's service: <code>{envName}</code> for {pr?.label || "this provider"} (or <code>GISPRO_AI_KEY</code> for any provider), in the systemd unit, the container's settings or a secret store. The key is then never kept by the portal at all.</li>
          <li>A model on your own servers (Ollama, LM Studio, llama.cpp, vLLM, or any OpenAI-compatible server or gateway) keeps every request inside your network.</li>
          <li>Each request is logged in the activity log as "used AI", with the kind of help, never the text.</li>
        </ol></details>
      </section>
    </>
  );
}
