// Item details: what it is, who owns it, who can see it, and what you can do with it.
import { useEffect, useState } from "react";
import { api, can, isStatic, TYPE_LABEL, type Item, type Team, type User } from "../api";
import { err, toast, useApp } from "../state";
import { go, href, openPath } from "../router";
import { I, Modal, Spinner, Thumb, AccessBadge, AccessPicker, ImageField, Empty, TYPE_ICON, timeAgo, saveFile } from "../ui";
import { RichEdit, RichView } from "../rich";
import { AiWrite, suggestDetails, useAI, type Suggestion } from "../ai";

export function portalUrl() { return location.origin + location.pathname.replace(/index\.html$/, ""); }

export default function ItemPage({ id }: { id: string }) {
  const user = useApp((s) => s.user);
  const [it, setIt] = useState<Item | null>(null);
  const [missing, setMissing] = useState("");
  const [dlg, setDlg] = useState<"" | "details" | "share" | "delete" | "owner">("");
  const [sug, setSug] = useState<Suggestion | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  const canSuggest = useAI("describe");
  useEffect(() => { setIt(null); api.item(id).then(setIt).catch((e) => setMissing(e.message)); }, [id, user?.id]);
  if (missing) return <main className="page narrow"><Empty icon="lock" title="Not available">{missing}</Empty></main>;
  if (!it) return <main className="page"><Spinner /></main>;
  const save = async (patch: Partial<Item>) => { try { setIt(await api.updateItem(it.id, patch)); toast("Saved"); setDlg(""); } catch (e) { err(e); } };
  const open = openPath(it.type, it.id);
  return (
    <main className="page">
      <div className="crumbs"><a href={href("/content")}>Content</a><I n="right" size={14} />{TYPE_LABEL[it.type]}</div>
      <div className="itemhead">
        <Thumb item={it} />
        <div className="grow">
          <div className="ctype"><I n={TYPE_ICON[it.type]} size={14} />{TYPE_LABEL[it.type]}<AccessBadge a={it.access} /></div>
          <h1>{it.title}</h1>
          {it.summary && <p className="lead">{it.summary}</p>}
          {it.can_edit && canSuggest && (!it.summary || !it.tags?.length) && (
            <div className="aisuggest"><I n="sparkle" size={16} /><span className="grow">{!it.summary && !it.tags?.length ? "Add a summary and tags so people can find this." : !it.summary ? "Add a summary so people know what this is." : "Add tags so people can find this with the tag filters."}</span>
              <button className="btn sm" disabled={suggesting} onClick={async () => { setSuggesting(true); try { setSug(await suggestDetails(it)); setDlg("details"); } catch (e) { err(e); } finally { setSuggesting(false); } }}>{suggesting ? "Suggesting…" : "Suggest with AI"}</button></div>
          )}
          <div className="row gap wrap">
            {it.type === "project" ? <button className="btn pri" title="The whole project folder, with its data: open it in GIS Pro desktop, online or off" onClick={() => download(it)}><I n="download" size={16} />Download for offline use{it.project?.version ? ` · v${it.project.version}` : ""}</button>
              : <a className="btn pri" href={href(open)}><I n={it.type === "layer" ? "table" : "play"} size={16} />{it.type === "layer" ? "Open layer" : "Open"}</a>}
            {it.can_edit && it.type !== "layer" && it.type !== "project" && <a className="btn" href={href(openPath(it.type, it.id, true))}><I n="edit" size={16} />Edit</a>}
            {it.type === "layer" && can.create(user) && <button className="btn" onClick={() => newMapFrom(it)}><I n="map" size={16} />Make a web map</button>}
            {(it.can_manage ?? it.can_edit) && <button className="btn" onClick={() => setDlg("share")}><I n="globe" size={16} />Share</button>}
            {it.can_edit && <button className="btn" onClick={() => setDlg("details")}><I n="gear" size={16} />Details</button>}
            {can.create(user) && it.type !== "project" && <button className="btn ghost" onClick={async () => { try { const c = await api.copyItem(it.id); toast("Copied to your content"); go(`/item/${c.id}`); } catch (e) { err(e); } }}><I n="copy" size={16} />Copy</button>}
            {(it.can_manage ?? it.can_edit) && <button className="btn ghost danger" onClick={() => setDlg("delete")}><I n="trash" size={16} />Delete</button>}
          </div>
        </div>
      </div>
      <div className="cols">
        <section className="card pad">
          <h3>Description</h3>
          {it.description ? <RichView html={it.description} /> : <p className="mute">No description yet.</p>}
          {it.type === "layer" && <LayerFields it={it} />}
          {it.type === "webmap" && <MapLayers it={it} />}
          {it.type === "project" && <ProjectVersions it={it} user={user} onChange={setIt} />}
        </section>
        <aside className="card pad meta">
          <dl>
            <dt>Owner</dt><dd>{it.owner_name}</dd>
            <dt>Shared with</dt><dd><AccessBadge a={it.access} />{it.team_names?.length ? <span className="teamtag"><I n="team" size={12} />{it.team_names.join(", ")}</span> : null}</dd>
            <dt>Created</dt><dd>{new Date(it.created).toLocaleString()}</dd>
            <dt>Updated</dt><dd>{timeAgo(it.modified)}</dd>
            <dt>Views</dt><dd>{(it.views || 0).toLocaleString()}</dd>
            {it.tags?.length > 0 && <><dt>Tags</dt><dd className="tags">{it.tags.map((t) => <span key={t} className="tag">{t}</span>)}</dd></>}
            {it.source?.app === "GIS Pro desktop" && <><dt>Published from</dt><dd><I n="desktop" size={14} /> GIS Pro desktop{it.source.project ? ` · ${it.source.project}` : ""}</dd></>}
            <dt>Item ID</dt><dd><code>{it.id}</code></dd>
          </dl>
          {can.admin(user) && <button className="btn sm ghost" onClick={() => setDlg("owner")}>Change owner</button>}
          {!isStatic() && it.type === "project" && (
            <div className="note"><I n="desktop" size={15} /><span>Work on it in GIS Pro desktop: Profile, then Share with team. One person edits at a time; everyone else opens it read-only.</span></div>
          )}
          {!isStatic() && it.type !== "portfolio" && it.type !== "story" && it.type !== "dashboard" && it.type !== "project" && (
            <div className="note"><I n="desktop" size={15} /><span>Open this in GIS Pro desktop: Add data, then GIS Pro Enterprise.</span></div>
          )}
        </aside>
      </div>
      {dlg === "details" && <DetailsDialog it={it} suggestion={sug} onSave={(p) => { setSug(null); save(p); }} onClose={() => { setSug(null); setDlg(""); }} />}
      {dlg === "share" && <ShareDialog it={it} onSave={save} onClose={() => setDlg("")} />}
      {dlg === "owner" && <OwnerDialog it={it} onSave={save} onClose={() => setDlg("")} />}
      {dlg === "delete" && <DeleteDialog it={it} onClose={() => setDlg("")} />}
    </main>
  );
}

async function download(it: Item, v?: number) {
  try {
    const b = await api.projectPackage(it.id, v);
    await saveFile(`${it.title.replace(/[^\w.-]+/g, "_")}-v${v || it.project?.version}.gisprox`, b, "application/octet-stream", "GIS Pro project package");
  } catch (e) { err(e); }
}

function ProjectVersions({ it, user, onChange }: { it: Item; user: User | null; onChange: (i: Item) => void }) {
  const p = it.project!;
  const vs = [...(it.data?.versions || [])].reverse();
  const e = p.editing;
  return (
    <>
      <h3>Editing</h3>
      <p className="mute">{e ? `${e.name} is editing it${e.client ? ` in ${e.client}` : ""}. They started ${timeAgo(e.since)}${e.stale ? ". They haven't been active for a while, so a teammate can take over in GIS Pro desktop." : "."}` : "No one is editing it. Anyone on its teams with a Creator account can start editing in GIS Pro desktop."}</p>
      {e && can.admin(user) && <button className="btn sm" onClick={async () => { try { onChange(await api.stopEditing(it.id)); toast("Editing stopped"); } catch (x) { err(x); } }}>Stop their editing</button>}
      {p.contents && <PackageContents c={p.contents} />}
      <h3>Versions</h3>
      {vs.length ? (
        <table className="list compact">
          <thead><tr><th>Version</th><th>Shared by</th><th>When</th><th>Note</th><th /></tr></thead>
          <tbody>{vs.map((v: any) => (
            <tr key={v.v}><td>{v.v}</td><td>{v.by_name}</td><td>{timeAgo(v.at)}</td><td>{v.note}</td>
              <td><button className="btn sm ghost" onClick={() => download(it, v.v)}><I n="download" size={14} />{(v.size / 1e6).toFixed(1)} MB</button></td></tr>
          ))}</tbody>
        </table>
      ) : <p className="mute">No versions yet.</p>}
    </>
  );
}

const mb = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);

/** The project folder as it comes out of the package: everything needed to work offline. */
function PackageContents({ c }: { c: NonNullable<NonNullable<Item["project"]>["contents"]> }) {
  return (
    <>
      <h3>What's in the download</h3>
      <p className="mute">The whole project folder: {c.files} file{c.files === 1 ? "" : "s"}, {mb(c.unpacked)} unpacked. Open the .gisprox in GIS Pro desktop and it unpacks into a folder you can use offline.</p>
      <table className="list compact">
        <tbody>{c.top.map((t) => (
          <tr key={t.name}><td><I n={t.folder ? "folder" : t.name.endsWith(".gispro") ? "map" : "file"} size={14} /> {t.name}</td>
            <td className="mute">{t.folder ? `${t.files} file${t.files === 1 ? "" : "s"}` : t.name.endsWith(".gispro") ? "the project" : ""}</td><td className="mute">{mb(t.size)}</td></tr>
        ))}</tbody>
      </table>
    </>
  );
}

export async function newMapFrom(layer: Item) {
  sessionStorage.setItem("gispro.newmap.layer", layer.id);
  go("/new/map");
}

function LayerFields({ it }: { it: Item }) {
  const d = it.data || {};
  return (
    <>
      <h3>Data</h3>
      <p className="mute">{d.kind === "image" ? "Image layer (a raster rendered by GIS Pro desktop)." : `${(d.count ?? 0).toLocaleString()} ${d.geometry || ""} features`}</p>
      {d.fields?.length > 0 && <table className="list compact"><thead><tr><th>Field</th><th>Type</th></tr></thead><tbody>{d.fields.map((f: any) => <tr key={f.name}><td>{f.name}</td><td>{f.type}</td></tr>)}</tbody></table>}
      {d.kind !== "image" && <button className="btn sm" onClick={async () => {
        try {
          const fc = await api.layerData(it.id);
          await saveFile(it.title.replace(/[^\w.-]+/g, "_") + ".geojson", JSON.stringify(fc), "application/geo+json", "GeoJSON");
        } catch (e) { err(e); }
      }}><I n="download" size={15} />Download GeoJSON</button>}
    </>
  );
}

function MapLayers({ it }: { it: Item }) {
  const layers = it.data?.layers || [];
  return (
    <>
      <h3>Layers</h3>
      {layers.length ? <ul className="plain">{layers.map((l: any) => <li key={l.id}><I n={l.kind === "vector" ? "layer" : "image"} size={15} /> {l.title}{l.item && <a href={href(`/item/${l.item}`)}> · item</a>}</li>)}</ul> : <p className="mute">No layers.</p>}
    </>
  );
}

function DetailsDialog({ it, suggestion, onSave, onClose }: { it: Item; suggestion?: Suggestion | null; onSave: (p: Partial<Item>) => void; onClose: () => void }) {
  const [f, setF] = useState({ title: it.title, summary: it.summary, tags: it.tags.join(", "), description: it.description, thumbnail: it.thumbnail });
  const canSuggest = useAI("describe");
  const [busy, setBusy] = useState(false);
  // fill in what's empty; tags are added to the ones there
  const apply = (s: Suggestion) => setF((x) => {
    const had = x.tags.split(",").map((t) => t.trim()).filter(Boolean);
    const tags = [...had, ...s.tags.filter((t) => !had.some((h) => h.toLowerCase() === t.toLowerCase()))];
    return { ...x, summary: x.summary.trim() ? x.summary : s.summary.slice(0, 400), tags: tags.join(", "), description: (x.description || "").replace(/<[^>]+>/g, "").trim() ? x.description : s.description };
  });
  useEffect(() => { if (suggestion) { apply(suggestion); toast("Suggested details filled in: check them, then Save"); } }, [suggestion]);
  const suggest = async () => { setBusy(true); try { apply(await suggestDetails({ ...it, ...f, tags: f.tags.split(",").map((t) => t.trim()).filter(Boolean) })); toast("Filled in what was empty: check it, then Save"); } catch (e) { err(e); } finally { setBusy(false); } };
  return (
    <Modal title="Item details" wide onClose={onClose} actions={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" onClick={() => onSave({ ...f, tags: f.tags as any })}>Save</button></>}>
      <label className="f">Title<input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></label>
      {canSuggest && <div className="aisuggest"><I n="sparkle" size={16} /><span className="grow">Let AI suggest a summary, tags and a description from what's in this {TYPE_LABEL[it.type].toLowerCase()}. It fills in only what's empty.</span><button className="btn sm" disabled={busy} onClick={suggest}>{busy ? "Suggesting…" : "Suggest"}</button></div>}
      <div className="f"><span className="flabel">Summary<AiWrite compact get={() => f.summary} put={(summary) => setF((x) => ({ ...x, summary: summary.slice(0, 400) }))} context="the one-line summary of a portal item" /></span><input maxLength={400} value={f.summary} onChange={(e) => setF({ ...f, summary: e.target.value })} placeholder="One or two sentences shown on cards" /></div>
      <label className="f">Tags<input value={f.tags} onChange={(e) => setF({ ...f, tags: e.target.value })} placeholder="flooding, parcels, 2026" /></label>
      <ImageField label="Thumbnail" value={f.thumbnail} max={800} onChange={(thumbnail) => setF({ ...f, thumbnail })} hint="Maps make their own thumbnail when you save them." />
      <div className="f"><span>Description</span><RichEdit html={f.description} onChange={(description) => setF((x) => ({ ...x, description }))} placeholder="What it shows, where the data comes from, how current it is" /></div>
    </Modal>
  );
}

export function ShareDialog({ it, onSave, onClose }: { it: Item; onSave: (p: Partial<Item>) => void; onClose: () => void }) {
  const [a, setA] = useState(it.access);
  const [deps, setDeps] = useState<Item[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);
  const [tsel, setTsel] = useState<string[]>(it.teams || []);
  useEffect(() => { api.teams().then(setTeams).catch(() => setTeams([])); }, []);
  useEffect(() => {
    // a map, story or dashboard shared wider than the layers or maps it uses shows gaps
    const ids = JSON.stringify(it.data || {}).match(/"(?:item|map|source|ref)":"([A-Za-z0-9]{8,})"/g)?.map((m) => m.split('"')[3]) || [];
    Promise.all([...new Set(ids)].map((x) => api.item(x).catch(() => null))).then((r) => setDeps(r.filter(Boolean) as Item[]));
  }, [it.id]);
  const rank = { private: 0, org: 1, public: 2 };
  const narrower = deps.filter((d) => rank[d.access] < rank[a]);
  return (
    <Modal title={`Share "${it.title}"`} onClose={onClose} actions={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" onClick={() => onSave({ access: a, ...(teams.length || it.teams?.length ? { teams: tsel } : {}) })}>Save</button></>}>
      <AccessPicker value={a} onChange={setA} noPublic={it.type === "project"} />
      {teams.length > 0 && (
        <div className="f"><span>Teams</span>
          {teams.map((t) => <label key={t.id} className="chk"><input type="checkbox" checked={tsel.includes(t.id)} onChange={(e) => setTsel(e.target.checked ? [...tsel, t.id] : tsel.filter((x) => x !== t.id))} />{t.name}<small className="mute"> · {t.members.length} members{it.type === "project" ? "; creators can edit, viewers can open" : "; creators can edit it too"}</small></label>)}
        </div>
      )}
      {narrower.length > 0 && (
        <div className="warn"><I n="info" size={16} /><div>
          <b>Some content this uses is shared more narrowly:</b>
          <ul>{narrower.map((d) => <li key={d.id}>{d.title} ({d.access === "private" ? "only the owner" : "organization"})</li>)}</ul>
          People who can see this but not those won't see them. {narrower.every((d) => d.can_edit) && <button className="link" onClick={async () => { for (const d of narrower) await api.updateItem(d.id, { access: a }).catch(err); setDeps(deps.map((d) => ({ ...d, access: rank[d.access] < rank[a] ? a : d.access }))); toast("Shared them too"); }}>Share them the same way</button>}
        </div></div>
      )}
      <p className="mute small">Public items are also included when an administrator exports the public site for GitHub Pages.</p>
    </Modal>
  );
}

function OwnerDialog({ it, onSave, onClose }: { it: Item; onSave: (p: Partial<Item>) => void; onClose: () => void }) {
  const [users, setUsers] = useState<User[]>([]);
  const [o, setO] = useState(it.owner);
  useEffect(() => { api.users().then((u) => setUsers(u.filter((x) => x.role !== "viewer"))).catch(err); }, []);
  return (
    <Modal title="Change owner" onClose={onClose} actions={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" onClick={() => onSave({ owner: o })}>Save</button></>}>
      <label className="f">New owner<select value={o} onChange={(e) => setO(e.target.value)}>{users.map((u) => <option key={u.id} value={u.id}>{u.name} (@{u.username})</option>)}</select></label>
      <p className="mute small">Only creators and administrators can own content.</p>
    </Modal>
  );
}

function DeleteDialog({ it, onClose }: { it: Item; onClose: () => void }) {
  const [deps, setDeps] = useState<{ id: string; title: string; type: string }[] | null>(null);
  useEffect(() => { api.dependents(it.id).then(setDeps).catch(() => setDeps([])); }, []);
  return (
    <Modal title={`Delete "${it.title}"?`} onClose={onClose} actions={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn danger" onClick={async () => { try { await api.deleteItem(it.id); toast("Deleted"); go("/content"); } catch (e) { err(e); } }}>Delete</button></>}>
      <p>This can't be undone{it.type === "layer" ? ", and the layer's features are deleted too" : ""}.</p>
      {deps === null ? <Spinner /> : deps.length > 0 && (
        <div className="warn"><I n="info" size={16} /><div><b>These use it and will show a gap:</b><ul>{deps.map((d) => <li key={d.id}>{d.title} ({TYPE_LABEL[d.type as keyof typeof TYPE_LABEL]})</li>)}</ul></div></div>
      )}
    </Modal>
  );
}
