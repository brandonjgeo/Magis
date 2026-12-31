// Teams: groups of members who share content and work on GIS Pro projects together.
// Everything shared with a team can be seen by its members; its creators can change it.
import { useEffect, useState } from "react";
import { api, can, fileUrl, ROLE_LABEL, type Item, type Team, type User } from "../api";
import { err, toast, useApp } from "../state";
import { go, href } from "../router";
import { I, ItemCard, Modal, Spinner, Empty } from "../ui";

const initials = (n: string) => n.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();

function Faces({ t }: { t: Team }) {
  return (
    <div className="faces">
      {t.members.slice(0, 6).map((m) => <span key={m.id} className="face" title={m.name}>{m.avatar ? <img src={fileUrl(m.avatar)} alt="" /> : initials(m.name)}</span>)}
      <small>{t.members.length} member{t.members.length === 1 ? "" : "s"} · {t.items} item{t.items === 1 ? "" : "s"}</small>
    </div>
  );
}

export default function Teams({ id }: { id?: string }) {
  return id ? <TeamPage id={id} /> : <TeamList />;
}

function TeamList() {
  const user = useApp((s) => s.user);
  const [teams, setTeams] = useState<Team[] | null>(null);
  const [making, setMaking] = useState(false);
  useEffect(() => { api.teams().then(setTeams).catch((e) => { err(e); setTeams([]); }); }, []);
  return (
    <main className="page">
      <div className="pagehead">
        <div><h1>Teams</h1><p className="mute">Share maps, stories and GIS Pro projects with the people you work with. Members of a team see everything shared with it, and its creators can change it.</p></div>
        {can.create(user) && <button className="btn pri" onClick={() => setMaking(true)}><I n="plus" size={16} />New team</button>}
      </div>
      {!teams ? <Spinner /> : !teams.length ? (
        <Empty icon="team" title="No teams yet">{can.create(user) ? "Make a team, add people, then share content or a GIS Pro project with it." : "When someone adds you to a team, it shows here."}</Empty>
      ) : (
        <div className="teams-grid">
          {teams.map((t) => (
            <a key={t.id} className="card teamcard" href={href(`/teams/${t.id}`)}>
              <b>{t.name}</b>
              <p>{t.description || `Made by ${t.owner_name}`}</p>
              <Faces t={t} />
            </a>
          ))}
        </div>
      )}
      <div className="note"><I n="desktop" size={15} /><span>In GIS Pro desktop, Profile, then Share with team, shares a project with a team. One person edits at a time, everyone else opens it read-only, and each share is a new version.</span></div>
      {making && <TeamDialog onClose={() => setMaking(false)} onSaved={(t) => { setMaking(false); go(`/teams/${t.id}`); }} />}
    </main>
  );
}

function TeamDialog({ team, onClose, onSaved }: { team?: Team; onClose: () => void; onSaved: (t: Team) => void }) {
  const me = useApp((s) => s.user)!;
  const [name, setName] = useState(team?.name || "");
  const [desc, setDesc] = useState(team?.description || "");
  const [users, setUsers] = useState<User[]>([]);
  const [sel, setSel] = useState<string[]>(team?.members.map((m) => m.id) || [me.id]);
  const [q, setQ] = useState("");
  useEffect(() => { api.users().then(setUsers).catch(err); }, []);
  const owner = team?.owner || me.id;
  async function save() {
    try {
      const b = { name, description: desc, members: sel };
      onSaved(team ? await api.updateTeam(team.id, b) : await api.createTeam(b));
      toast(team ? "Team saved" : `Made ${name}`);
    } catch (e) { err(e); }
  }
  const shown = users.filter((u) => !q || `${u.name} ${u.username}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <Modal title={team ? `Edit ${team.name}` : "New team"} onClose={onClose} actions={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={!name.trim()} onClick={save}>{team ? "Save" : "Make team"}</button></>}>
      <label className="f">Name<input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Floodplain mapping" /></label>
      <label className="f">Description<input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="What the team works on (optional)" /></label>
      <div className="f"><span>Members</span>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find people" aria-label="Find people" />
        <div className="members" style={{ maxHeight: 260, overflow: "auto" }}>
          {shown.map((u) => (
            <label key={u.id} className="chk" style={{ margin: 0, padding: "6px 0" }}>
              <input type="checkbox" checked={sel.includes(u.id)} disabled={u.id === owner} onChange={(e) => setSel(e.target.checked ? [...sel, u.id] : sel.filter((x) => x !== u.id))} />
              <span>{u.name} <small className="mute">@{u.username} · {ROLE_LABEL[u.role]}{u.id === owner ? " · owner" : ""}</small></span>
            </label>
          ))}
        </div>
      </div>
      <p className="mute small">Viewers in a team can open what it shares. Creators can also change it and edit its GIS Pro projects.</p>
    </Modal>
  );
}

function TeamPage({ id }: { id: string }) {
  const user = useApp((s) => s.user)!;
  const [t, setT] = useState<Team | null>(null);
  const [items, setItems] = useState<Item[] | null>(null);
  const [missing, setMissing] = useState("");
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    api.team(id).then(setT).catch((e) => setMissing(e.message));
    api.items({ team: id }).then(setItems).catch((e) => { err(e); setItems([]); });
  }, [id]);
  if (missing) return <main className="page narrow"><Empty icon="lock" title="Not available">{missing}</Empty></main>;
  if (!t) return <main className="page"><Spinner /></main>;
  const manage = can.admin(user) || t.owner === user.id;
  const projects = (items || []).filter((i) => i.type === "project");
  const other = (items || []).filter((i) => i.type !== "project");
  async function removeTeam() {
    if (!confirm(`Delete the team "${t!.name}"? Its content isn't deleted, but it's no longer shared with these members. This can't be undone.`)) return;
    try { await api.deleteTeam(t!.id); toast("Team deleted"); go("/teams"); } catch (e) { err(e); }
  }
  return (
    <main className="page">
      <div className="crumbs"><a href={href("/teams")}>Teams</a><I n="right" size={14} />{t.name}</div>
      <div className="pagehead">
        <div><h1>{t.name}</h1><p className="mute">{t.description || `Made by ${t.owner_name}`}</p></div>
        {manage && <div className="row gap"><button className="btn" onClick={() => setEditing(true)}><I n="edit" size={16} />Edit team</button><button className="btn ghost danger" onClick={removeTeam}><I n="trash" size={16} />Delete</button></div>}
      </div>
      <div className="cols">
        <section>
          <h2 className="sec">GIS Pro projects</h2>
          {items === null ? <Spinner /> : projects.length ? (
            <table className="list">
              <thead><tr><th>Project</th><th>Version</th><th>Editing</th><th>Last shared</th><th /></tr></thead>
              <tbody>{projects.map((p) => (
                <tr key={p.id}>
                  <td><a className="lt" href={href(`/item/${p.id}`)}><I n="desktop" size={18} /><span><b>{p.title}</b>{p.project?.note && <small>“{p.project.note}”</small>}</span></a></td>
                  <td className="n">{p.project?.version}</td>
                  <td>{p.project?.editing ? `${p.project.editing.name}${p.project.editing.stale ? " (inactive)" : ""}` : <span className="mute">No one</span>}</td>
                  <td>{p.project?.saved_by} {p.project?.saved ? new Date(p.project.saved).toLocaleDateString() : ""}</td>
                  <td><a className="btn sm ghost" href={href(`/item/${p.id}`)}>Details</a></td>
                </tr>
              ))}</tbody>
            </table>
          ) : <p className="mute">No projects yet. In GIS Pro desktop, open a project, then Profile, Share with team, and share it with {t.name}.</p>}
          <h2 className="sec">Shared with the team</h2>
          {items === null ? <Spinner /> : other.length ? <div className="grid">{other.map((i) => <ItemCard key={i.id} item={i} />)}</div>
            : <p className="mute">Nothing yet. Open a map, story or dashboard, choose Share, and tick {t.name}.</p>}
        </section>
        <aside className="card pad meta">
          <h3>Members</h3>
          <div className="members">
            {t.members.map((m) => (
              <div key={m.id} className="mrow">
                <span className="faces"><span className="face">{m.avatar ? <img src={fileUrl(m.avatar)} alt="" /> : initials(m.name)}</span></span>
                <span className="grow"><b>{m.name}</b><small>@{m.username} · {ROLE_LABEL[m.role]}{m.id === t.owner ? " · owner" : ""}</small></span>
              </div>
            ))}
          </div>
          {manage && <button className="btn sm" style={{ marginTop: 10 }} onClick={() => setEditing(true)}>Add or remove members</button>}
        </aside>
      </div>
      {editing && <TeamDialog team={t} onClose={() => setEditing(false)} onSaved={(x) => { setT(x); setEditing(false); }} />}
    </main>
  );
}
