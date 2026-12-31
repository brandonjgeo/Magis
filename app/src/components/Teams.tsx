// Teams and sharing: work on projects together, in a shared folder or on GIS Pro Enterprise.
// One person edits at a time; everyone else opens a read-only copy. Sharing changes makes a new version.
import { useEffect, useRef, useState } from "react";
import { I } from "../icons";
import { call, pickFile } from "../engine";
import { afterProjectChange } from "../actions";
import { applyState, get, set, toast, useStore } from "../store";

type Space = { kind: "folder" | "enterprise"; id: string; name: string; path?: string; url?: string; ok?: boolean; error?: string; user?: any };
type Editing = { name: string; since?: string; heartbeat?: string; stale?: boolean; you?: boolean; machine?: string; client?: string; took_over?: string };
type TeamProject = { id: string; title: string; version: number; saved_by?: string; saved?: string; note?: string; layers?: number; editing?: Editing | null; can_edit?: boolean; teams?: string[]; owner?: string ; can_remove?: boolean };
type Spaces = { folders: Space[]; enterprise: Space | null; portal: { signed_in: boolean; kind: string; url: string }; me: { name: string } };

const KEY = "gispro.team.space";
const spaceKey = (s: Space) => `${s.kind}:${s.id}`;
const idOf = (s: Space) => (s.kind === "folder" ? s.id : null);

export function ago(iso?: string | null) {
  if (!iso) return "";
  const m = Math.round((Date.now() - Date.parse(iso)) / 60e3);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.round(m / 60)} h ago`;
  const d = Math.round(m / 1440);
  return d < 7 ? `${d} day${d > 1 ? "s" : ""} ago` : new Date(iso).toLocaleDateString();
}

/** Who is editing, in a few words. */
function editingText(e?: Editing | null) {
  if (!e) return "No one is editing";
  if (e.you) return "You're editing";
  return e.stale ? `${e.name} was editing (inactive)` : `${e.name} is editing`;
}

async function openTeamProject(s: { kind: string; id: string | null }, pid: string, edit: boolean, extra: { version?: number; take_over?: boolean } = {}) {
  const r = await call<any>("team.open", { kind: s.kind, id: s.id, project_id: pid, edit, ...extra });
  if (r.busy) return r;
  await afterProjectChange(r.state);
  set({ teamStatus: null });
  refreshTeamStatus();
  toast(r.note || (edit ? `Editing ${r.state.team.title} · version ${r.version}` : `Opened version ${r.version} read-only`));
  return r;
}

export function Teams() {
  const p = useStore((s) => s.project);
  const [sp, setSp] = useState<Spaces | null>(null);
  const [cur, setCur] = useState<string>(() => localStorage.getItem(KEY) || "");
  const [projects, setProjects] = useState<TeamProject[] | null>(null);
  const [teamsList, setTeamsList] = useState<any[]>([]);
  const [teamFilter, setTeamFilter] = useState("");
  const [busyRow, setBusyRow] = useState<{ id: string; busy: Editing; message: string } | null>(null);
  const [activity, setActivity] = useState<any[]>([]);
  const [adding, setAdding] = useState(false);

  const all: Space[] = sp ? [...(sp.enterprise ? [sp.enterprise] : []), ...sp.folders] : [];
  const space = all.find((s) => spaceKey(s) === cur) || all[0] || null;

  const loadSpaces = () => call<Spaces>("team.spaces").then(setSp).catch((e) => toast(e.message));
  const signedIn = useStore((s) => `${(s as any).portal?.signed_in}:${(s as any).portal?.url}:${(s as any).portal?.user?.id}`);
  useEffect(() => { loadSpaces(); }, [signedIn]); // signing in or out of GIS Pro Enterprise changes the teams on offer
  async function loadProjects() {
    if (!space || space.ok === false) { setProjects([]); return; }
    try {
      setProjects(await call<TeamProject[]>("team.projects", { kind: space.kind, id: idOf(space), team: teamFilter || null }));
      call<any[]>("team.activity", { kind: space.kind, id: idOf(space) }).then(setActivity).catch(() => setActivity([]));
    } catch (e: any) { toast(e.message); setProjects([]); }
  }
  useEffect(() => { setProjects(null); loadProjects(); }, [space && spaceKey(space), teamFilter]);
  useEffect(() => {
    if (space?.kind === "enterprise") call<any[]>("team.teams").then(setTeamsList).catch(() => setTeamsList([]));
  }, [space && spaceKey(space)]);
  // keep the list fresh while the pane is open
  useEffect(() => { const t = setInterval(loadProjects, 45e3); return () => clearInterval(t); }, [space && spaceKey(space), teamFilter]);

  function pick(s: Space) { setCur(spaceKey(s)); localStorage.setItem(KEY, spaceKey(s)); setBusyRow(null); }

  async function open(pr: TeamProject, edit: boolean, take_over = false) {
    if (!space) return;
    if (get().project?.dirty && !confirm("The open project has changes that aren't saved. Open the team project anyway?")) return;
    try {
      const r = await openTeamProject({ kind: space.kind, id: idOf(space) }, pr.id, edit, { take_over });
      if (r.busy) { setBusyRow({ id: pr.id, busy: r.busy, message: r.message }); return; }
      setBusyRow(null);
      loadProjects();
    } catch (e: any) { toast(e.message); }
  }
  async function remove(pr: TeamProject) {
    if (!space) return;
    if (!confirm(`Remove "${pr.title}" from ${space.name}? Every version of it is deleted for everyone on the team. This can't be undone. Copies people have open stay on their computers.`)) return;
    try { await call("team.remove", { kind: space.kind, id: idOf(space), project_id: pr.id }); toast(`Removed ${pr.title}`); loadProjects(); } catch (e: any) { toast(e.message); }
  }

  if (!sp) return <div className="pb"><p className="note">Loading teams…</p></div>;
  const none = !all.length;
  return (
    <div className="pb teams">
      <ThisProject spaces={all} teamsList={teamsList} onShared={() => { loadProjects(); refreshTeamStatus(); }} />

      {none || adding ? (
        <SetUp sp={sp} onDone={async (s) => { setAdding(false); await loadSpaces(); if (s) pick(s); }} onCancel={none ? undefined : () => setAdding(false)} />
      ) : (
        <div className="card">
          <div className="teamhead">
            <h3>Team projects</h3>
            <select value={space ? spaceKey(space) : ""} onChange={(e) => { if (e.target.value === "+") setAdding(true); else { const s = all.find((x) => spaceKey(x) === e.target.value); if (s) pick(s); } }} aria-label="Team">
              {all.map((s) => <option key={spaceKey(s)} value={spaceKey(s)}>{s.name}{s.kind === "enterprise" ? " (GIS Pro Enterprise)" : ""}</option>)}
              <option value="+">Add a team…</option>
            </select>
          </div>
          {space && <p className="note" style={{ marginTop: 0 }}>{space.kind === "enterprise" ? `On ${space.url?.replace(/^https?:\/\//, "")}, as ${space.user?.name}.` : space.ok === false ? space.error : `In ${space.path}. Everyone with access to this folder is on the team.`}</p>}
          {space?.kind === "enterprise" && <EnterpriseTeams me={space.user?.id} teams={teamsList} value={teamFilter} onChange={setTeamFilter} onCreated={(t) => { setTeamsList([...teamsList, t]); setTeamFilter(t.id); }} />}
          {projects === null && <p className="note">Loading…</p>}
          {projects?.length === 0 && <p className="note">No team projects here yet. {p?.team ? "Open a project of your own, then share it here." : "Share the open project above to start one."}</p>}
          <div className="tprojects">
            {projects?.map((pr) => {
              const mineOpen = p?.team?.id === pr.id;
              const e = pr.editing;
              const free = !e || e.you || e.stale;
              return (
                <div key={pr.id} className={`tproj${mineOpen ? " on" : ""}`}>
                  <span className={`tdot${e ? (e.you ? " you" : e.stale ? " stale" : " busy") : ""}`} aria-hidden="true" />
                  <div className="tmain">
                    <b>{pr.title}</b>
                    <small>{editingText(e)} · version {pr.version}{pr.saved_by ? ` by ${pr.saved_by}` : ""} {ago(pr.saved)}</small>
                    {pr.note && <small className="tnote">“{pr.note}”</small>}
                    {pr.teams && pr.teams.length > 0 && <small>{pr.teams.join(", ")}</small>}
                    {busyRow?.id === pr.id && (
                      <div className="tbusy">
                        <small>{busyRow.message}</small>
                        <div className="acts" style={{ justifyContent: "flex-start", marginTop: 6 }}>
                          <button className="btn sm" onClick={() => open(pr, false)}>Open read-only</button>
                          {busyRow.busy.stale && <button className="btn sm" onClick={() => open(pr, true, true)}>Take over editing</button>}
                          <button className="btn sm ghost" onClick={() => setBusyRow(null)}>Cancel</button>
                        </div>
                      </div>
                    )}
                  </div>
                  <div className="tacts">
                    {pr.can_edit !== false && (!e || e.you) && <button className="btn sm pri" disabled={mineOpen && !!p?.team?.editing} onClick={() => open(pr, true)} title="Open it to edit. Others see it read-only meanwhile.">{mineOpen && p?.team?.editing ? "Open" : "Edit"}</button>}
                    {pr.can_edit !== false && e && !e.you && e.stale && <button className="btn sm pri" onClick={() => open(pr, true, true)} title={`${e.name} hasn't been active for a while`}>Take over</button>}
                    <button className="btn sm" onClick={() => open(pr, false)} title="Open the latest version read-only">View</button>
                    {pr.can_remove !== false && <button className="x" title="Remove from the team" aria-label={`Remove ${pr.title}`} onClick={() => remove(pr)}><I n="trash" size={13} /></button>}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {activity.length > 0 && !adding && (
        <div className="card">
          <h3>Recent activity</h3>
          <div className="tact">
            {activity.slice(0, 12).map((a, i) => (
              <div key={i}><b>{a.by}</b> {a.action === "shared version" ? `shared version ${a.version} of` : a.action}{a.project ? ` ${a.project}` : ""}{a.version && a.action !== "shared version" ? ` (version ${a.version})` : ""}{a.from ? ` from ${a.from}` : ""}{a.note ? `: “${a.note}”` : ""}<small>{ago(a.at)}</small></div>
            ))}
          </div>
        </div>
      )}
      <p className="note" style={{ padding: "0 4px" }}>Each person works on a copy on their own computer. Sharing changes adds a new version for the team; older versions stay, so nothing is lost.</p>
    </div>
  );
}

/** The open project: share it with a team, or work on the team project that's open. */
function ThisProject({ spaces, teamsList, onShared }: { spaces: Space[]; teamsList: any[]; onShared: () => void }) {
  const p = useStore((s) => s.project);
  const ts = useStore((s) => s.teamStatus);
  const t = p?.team;
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [versions, setVersions] = useState<any[] | null>(null);
  // share form
  const [to, setTo] = useState("");
  const [title, setTitle] = useState(p?.name || "");
  const [pickTeams, setPickTeams] = useState<Record<string, boolean>>({});
  const [orgWide, setOrgWide] = useState(false);
  useEffect(() => { setTitle(p?.name || ""); }, [p?.name]);
  useEffect(() => { setVersions(null); setFinishing(false); }, [t?.id, t?.version]);
  if (!p) return null;

  const sk = (s: Space) => `${s.kind}:${s.id}`;
  const target = spaces.find((s) => sk(s) === to) || spaces[0];
  const where = t ? { kind: t.kind, id: t.kind === "folder" ? t.space : null } : null;

  async function share() {
    if (!target) return;
    setBusy(true);
    try {
      if (!p!.path) { toast("Save the project first, then share it."); return; }
      const r = await call<any>("team.share", { kind: target.kind, id: idOf(target), title: title.trim() || p!.name, note,
        teams: Object.keys(pickTeams).filter((k) => pickTeams[k]), access: orgWide ? "org" : "private" });
      applyState(r.state);
      setNote("");
      toast(`Shared with ${target.name}. You're editing it; the team can open it read-only.`);
      onShared();
    } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  async function shareChanges(thenDone = false) {
    setBusy(true);
    try {
      const r = await call<any>("team.share_changes", { note });
      applyState(r.state);
      setNote("");
      toast(`Shared version ${r.project.version} with the team`);
      if (thenDone) applyState(await call("team.done"));
      setFinishing(false);
      onShared();
    } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  async function done() {
    try { applyState(await call("team.done")); setFinishing(false); toast("Done editing. Others on the team can edit it now."); onShared(); } catch (e: any) { toast(e.message); }
  }
  async function openVersion(v: number | null, edit: boolean, take_over = false) {
    if (!where || !t) return;
    try {
      const r = await openTeamProject(where, t.id, edit, { ...(v ? { version: v } : {}), take_over });
      if (r.busy) toast(r.message);
      onShared();
    } catch (e: any) { toast(e.message); }
  }
  async function showVersions() {
    if (versions) { setVersions(null); return; }
    try { setVersions(await call<any[]>("team.versions", { kind: where!.kind, id: where!.id, project_id: t!.id })); } catch (e: any) { toast(e.message); }
  }

  if (!t) {
    return (
      <div className="card">
        <h3>Share this project</h3>
        {!spaces.length ? <p className="note" style={{ marginTop: 0 }}>Set up a team below, then share <b>{p.name}</b> so others can open it and take turns editing it.</p> : (
          <>
            <p className="note" style={{ marginTop: 0 }}>The project and its data go to the team as version 1. You keep editing it; teammates can open it read-only until you're done.</p>
            <div className="g2">
              <label className="f">Team<select value={target ? sk(target) : ""} onChange={(e) => setTo(e.target.value)}>{spaces.map((s) => <option key={sk(s)} value={sk(s)}>{s.name}</option>)}</select></label>
              <label className="f">Name<input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
            </div>
            {target?.kind === "enterprise" && (
              <div className="f">Share with
                {teamsList.length === 0 && <small className="note">You're not in any teams on the portal yet. Make one under Team projects, or share it with the whole organization.</small>}
                <div className="tchips">
                  {teamsList.map((x) => <button key={x.id} type="button" className="chip" aria-pressed={!!pickTeams[x.id]} onClick={() => setPickTeams({ ...pickTeams, [x.id]: !pickTeams[x.id] })}>{x.name}</button>)}
                </div>
                <label className="chk"><input type="checkbox" checked={orgWide} onChange={(e) => setOrgWide(e.target.checked)} />Everyone in the organization can open it</label>
              </div>
            )}
            <label className="f">Note<input value={note} onChange={(e) => setNote(e.target.value)} placeholder="What is this project? (optional)" /></label>
            <div className="acts">
              <button className="btn pri" disabled={busy || !target || (target.kind === "enterprise" && !orgWide && !Object.values(pickTeams).some(Boolean))} onClick={share}>{busy ? "Sharing…" : "Share with the team"}</button>
            </div>
            {!p.path && <p className="note">Save the project first.</p>}
          </>
        )}
      </div>
    );
  }

  const live = ts?.project;
  const latest = Math.max(live?.version || 0, t.latest || 0, t.version);
  const other = live?.editing && !live.editing.you ? live.editing : null;
  const unshared = !!(t.unshared || p.dirty);
  return (
    <div className="card tcur">
      <div className="teamhead">
        <h3><I n="people" size={15} /> {t.title}</h3>
        <span className={`tstate${t.editing ? " you" : ""}`}>{t.editing ? "Editing" : "Read-only"}</span>
      </div>
      <p className="note" style={{ marginTop: 0 }}>
        {t.space_name} · version {t.version}{t.restored ? ` (restored from version ${t.restored})` : ""}
        {t.editing ? (unshared ? " · changes not shared yet" : " · everything shared") : ` · ${editingText(other || live?.editing)}`}
      </p>
      {ts?.lost && <p className="warn">{other ? `${other.name} took over editing` : "Someone else took over editing"} after you were inactive. Your changes are still in this copy: save it somewhere else with Save as, or share it as a new project.</p>}
      {!t.editing && latest > t.version && (
        <div className="tnew"><span className="grow">Version {latest} is ready{live?.saved_by ? ` from ${live.saved_by}` : ""}{live?.note ? `: “${live.note}”` : ""}</span><button className="btn sm pri" onClick={() => openVersion(null, false)}>Open it</button></div>
      )}
      {t.editing ? (
        finishing ? (
          <div className="tbusy">
            <small>You have changes the team doesn't have yet.</small>
            <label className="f" style={{ marginTop: 6 }}>What changed?<input autoFocus value={note} onChange={(e) => setNote(e.target.value)} placeholder="Updated the floodplain from the 2026 survey" /></label>
            <div className="acts">
              <button className="btn ghost" onClick={() => setFinishing(false)}>Keep editing</button>
              <button className="btn" onClick={done}>Finish without sharing</button>
              <button className="btn pri" disabled={busy} onClick={() => shareChanges(true)}>{busy ? "Sharing…" : "Share and finish"}</button>
            </div>
          </div>
        ) : (
          <>
            <div className="inrow">
              <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="What changed? (optional)" onKeyDown={(e) => { if (e.key === "Enter" && unshared) shareChanges(); }} />
              <button className="btn sm pri" disabled={busy || !unshared} onClick={() => shareChanges()} title={unshared ? "Make a new version the team can open" : "Nothing new to share"}>{busy ? "Sharing…" : "Share changes"}</button>
            </div>
            <div className="acts" style={{ justifyContent: "space-between" }}>
              <button className="btn sm ghost" onClick={showVersions}>{versions ? "Hide versions" : "Versions"}</button>
              <button className="btn sm" onClick={() => (unshared ? setFinishing(true) : done())}>Done editing</button>
            </div>
          </>
        )
      ) : (
        <div className="acts" style={{ justifyContent: "space-between" }}>
          <button className="btn sm ghost" onClick={showVersions}>{versions ? "Hide versions" : "Versions"}</button>
          {(!other || other.stale) && <button className="btn sm pri" onClick={() => openVersion(null, true, !!other?.stale)}>{other?.stale ? "Take over editing" : "Edit"}</button>}
        </div>
      )}
      {versions && (
        <div className="tversions">
          {versions.map((v) => (
            <div key={v.v} className="tver">
              <b>Version {v.v}</b><small>{v.by_name} · {ago(v.at)}{v.note ? ` · “${v.note}”` : ""}</small>
              <span className="grow" />
              {v.v !== t.version && <button className="btn sm ghost" onClick={() => openVersion(v.v, false)}>View</button>}
              {v.v !== latest && t.editing && <button className="btn sm" title="Bring this version back. Share changes to make it the newest version." onClick={() => openVersion(v.v, true)}>Restore</button>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function SetUp({ sp, onDone, onCancel }: { sp: Spaces; onDone: (s?: Space) => void; onCancel?: () => void }) {
  const [name, setName] = useState("");
  async function folder() {
    const f = await pickFile({ title: "Choose the team's shared folder", directory: true });
    if (!f) return;
    try { const s = await call<Space>("team.add_folder", { path: f, name: name.trim() }); toast(`${s.name} is ready. Share a project with it.`); onDone(s); } catch (e: any) { toast(e.message); }
  }
  const ent = sp.enterprise;
  return (
    <div className="card">
      <h3>Set up a team</h3>
      <p className="note" style={{ marginTop: 0 }}>Work on projects together. Choose where the team keeps them.</p>
      <div className="tchoice">
        <div className="topt">
          <span className="pmark" style={{ background: "#0a84ff" }}><I n="folder" size={16} /></span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <b>A shared folder</b>
            <small>A OneDrive, SharePoint, Dropbox or Google Drive folder, or a network drive, that everyone on the team can open. No server needed.</small>
            <div className="inrow" style={{ marginTop: 8 }}>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Team name (optional)" />
              <button className="btn sm pri" onClick={folder}>Choose folder…</button>
            </div>
          </div>
        </div>
        <div className="topt">
          <span className="pmark" style={{ background: "#5e5ce6" }}><I n="globe" size={16} /></span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <b>GIS Pro Enterprise</b>
            <small>Teams with members and roles on your organization's portal, alongside its web maps, stories and dashboards.</small>
            <div className="acts" style={{ justifyContent: "flex-start", marginTop: 8 }}>
              {ent ? <button className="btn sm pri" onClick={() => onDone(ent)}>Use {ent.name}</button>
                : sp.portal.signed_in && sp.portal.kind === "github" ? <small className="note">You're connected to a GitHub Pages site, which is public and read-only. Sign in to a portal server for teams.</small>
                : <button className="btn sm" onClick={() => set({ modal: { kind: "portal", data: { then: "team" } } })}>Sign in…</button>}
            </div>
          </div>
        </div>
      </div>
      {onCancel && <div className="acts"><button className="btn sm ghost" onClick={onCancel}>Cancel</button></div>}
    </div>
  );
}

function EnterpriseTeams({ teams, value, onChange, onCreated, me }: { teams: any[]; value: string; onChange: (v: string) => void; onCreated: (t: any) => void; me?: string }) {
  const [making, setMaking] = useState(false);
  const [name, setName] = useState("");
  const [users, setUsers] = useState<any[]>([]);
  const [pick, setPick] = useState<Record<string, boolean>>({});
  useEffect(() => { if (making && !users.length) call<any[]>("team.users").then(setUsers).catch((e) => toast(e.message)); }, [making]);
  async function create() {
    try { const t = await call<any>("team.create_team", { name: name.trim(), members: Object.keys(pick).filter((k) => pick[k]) }); toast(`Made ${t.name}`); onCreated(t); setMaking(false); setName(""); setPick({}); } catch (e: any) { toast(e.message); }
  }
  return (
    <>
      <div className="tchips">
        <button type="button" className="chip" aria-pressed={!value} onClick={() => onChange("")}>Everything shared with me</button>
        {teams.map((t) => <button key={t.id} type="button" className="chip" aria-pressed={value === t.id} title={t.members?.map((m: any) => m.name).join(", ")} onClick={() => onChange(t.id)}>{t.name}<small> {t.members?.length}</small></button>)}
        <button type="button" className="chip" onClick={() => setMaking(!making)}>+ New team</button>
      </div>
      {making && (
        <div className="tbusy" style={{ marginBottom: 8 }}>
          <label className="f">Team name<input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Floodplain mapping" /></label>
          <div className="f">Members
            <div className="tmembers">{users.map((u) => <label key={u.id} className="chk"><input type="checkbox" checked={u.id === me || !!pick[u.id]} disabled={u.id === me} onChange={(e) => setPick({ ...pick, [u.id]: e.target.checked })} /><span>{u.name}<small> @{u.username}{u.id === me ? " · you" : u.role === "viewer" ? " · viewer, can open only" : ""}</small></span></label>)}</div>
          </div>
          <div className="acts"><button className="btn sm ghost" onClick={() => setMaking(false)}>Cancel</button><button className="btn sm pri" disabled={!name.trim()} onClick={create}>Make team</button></div>
        </div>
      )}
    </>
  );
}

/** While a team project is open: keep the edit lock alive and notice new versions. Mounted once in App. */
let kick: (() => void) | null = null;
/** Check the team project again now, after you open, share or finish one. */
export function refreshTeamStatus() { setTimeout(() => kick?.(), 50); }

export function TeamWatch() {
  const tid = useStore((s) => s.project?.team?.id);
  const editing = useStore((s) => !!s.project?.team?.editing);
  const told = useRef<{ v: number; lost: boolean }>({ v: 0, lost: false });
  useEffect(() => {
    if (!tid) { set({ teamStatus: null }); return; }
    told.current = { v: get().project?.team?.version || 0, lost: false };
    let stop = false;
    async function tick() {
      try {
        const r = await call<any>("team.status");
        if (stop || !r.team) return;
        set({ teamStatus: r });
        const p = get().project;
        if (p && p.team && (p.team.editing !== r.team.editing || p.team.latest !== r.team.latest)) set({ project: { ...p, team: { ...p.team, ...r.team } } });
        if (r.newer && r.project.version > told.current.v) {
          told.current.v = r.project.version;
          toast(`${r.project.saved_by || "A teammate"} shared version ${r.project.version} of ${r.project.title}. Open it from Share with team.`);
        }
        if (r.lost && !told.current.lost) {
          told.current.lost = true;
          toast(`Someone took over editing ${r.project.title}. Your changes are kept in your copy.`);
        }
      } catch { /* offline: try again next time */ }
    }
    kick = tick;
    tick();
    const h = setInterval(tick, editing ? 90e3 : 60e3);
    return () => { stop = true; clearInterval(h); };
  }, [tid, editing]);
  return null;
}
