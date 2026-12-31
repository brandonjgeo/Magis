// Portfolios: a GIS professional's page of projects (linked to their maps, stories and dashboards),
// skills, experience, education and contact details. The same component shows it and edits it.
import { useEffect, useState, type CSSProperties } from "react";
import { api, can, fileUrl, TYPE_LABEL, type Item } from "../api";
import { err, toast, useApp } from "../state";
import { go, href, openPath } from "../router";
import { I, ImageField, ItemPicker, Modal, Spinner, Empty, ColorField, Segmented, AccessBadge, Thumb, Views } from "../ui";
import { RichEdit, RichView, safeUrl } from "../rich";
import { AiWrite } from "../ai";
import { bid } from "../pages/Create";
import { ShareDialog } from "../pages/ItemPage";
import { FONTS, onColor } from "../theme";
import { initials } from "../App";

type Section = { id: string; type: string; title: string; [k: string]: any };
type Portfolio = { theme: any; profile: any; sections: Section[] };

export const PORT_THEMES: Record<string, { label: string; bg: string; text: string; accent: string; card: string; hero: string; font: string; heading: string }> = {
  minimal: { label: "Minimal", bg: "#ffffff", text: "#16181d", accent: "#0a6cff", card: "#f5f6f8", hero: "#ffffff", font: "system", heading: "system" },
  topo: { label: "Topographic", bg: "#f6f3ec", text: "#22251f", accent: "#3f7d4e", card: "#ffffff", hero: "#e6eadb", font: "humanist", heading: "serif" },
  night: { label: "Night shift", bg: "#0e1116", text: "#e8ecf1", accent: "#7ee0c3", card: "#171c23", hero: "#121821", font: "system", heading: "mono" },
  atlas: { label: "Atlas", bg: "#fbf8f2", text: "#2a2118", accent: "#b3541e", card: "#ffffff", hero: "#efe4d2", font: "editorial", heading: "editorial" },
  signal: { label: "Signal", bg: "#ffffff", text: "#111111", accent: "#6a3df0", card: "#f4f1ff", hero: "#6a3df0", font: "rounded", heading: "rounded" },
};
function portVars(t: any): CSSProperties {
  const p = PORT_THEMES[t?.preset] || PORT_THEMES.minimal;
  const v = { ...p, ...Object.fromEntries(Object.entries(t || {}).filter(([, x]) => x)) } as any;
  return { "--p-bg": v.bg, "--p-text": v.text, "--p-accent": v.accent, "--p-card": v.card, "--p-hero": v.hero, "--p-hero-text": onColor(v.hero) === "#ffffff" && v.hero !== v.bg ? "#ffffff" : v.text, "--p-font": FONTS[v.font]?.css, "--p-head": FONTS[v.heading]?.css } as any;
}

const SECTIONS: [string, string, string][] = [["projects", "briefcase", "Projects"], ["skills", "star", "Skills"], ["experience", "activity", "Experience"], ["education", "award", "Education and certifications"], ["text", "text", "Text"], ["contact", "mail", "Contact"]];

export default function PortfolioApp({ id, edit }: { id: string; edit: boolean }) {
  const user = useApp((s) => s.user);
  const [item, setItem] = useState<Item | null>(null);
  const [p, setP] = useState<Portfolio | null>(null);
  const [missing, setMissing] = useState("");
  const [dirty, setDirty] = useState(false);
  const [share, setShare] = useState(false);
  const [themeOpen, setThemeOpen] = useState(false);
  const [proj, setProj] = useState<null | { sid: string; pid?: string }>(null);
  useEffect(() => { api.item(id, !edit).then((it) => { setItem(it); setP({ theme: { preset: "minimal" }, profile: {}, sections: [], ...it.data }); }).catch((e) => setMissing(e.message)); }, [id]);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  if (missing) return <main className="page narrow"><Empty icon="lock" title="This portfolio isn't available">{missing}</Empty></main>;
  if (!item || !p) return <div className="boot"><Spinner /></div>;
  const editing = edit && !!item.can_edit;
  const ch = (np: Portfolio) => { setP(np); setDirty(true); };
  const pr = p.profile;
  const setPr = (x: any) => ch({ ...p, profile: { ...pr, ...x } });
  const setS = (s: Section) => ch({ ...p, sections: p.sections.map((x) => (x.id === s.id ? s : x)) });
  const moveS = (i: number, d: number) => { const s = [...p.sections]; const j = i + d; if (j < 0 || j >= s.length) return; [s[i], s[j]] = [s[j], s[i]]; ch({ ...p, sections: s }); };
  const addS = (type: string) => {
    const t = SECTIONS.find((x) => x[0] === type)![2];
    const s: Section = { id: bid(), type, title: t };
    if (type === "projects") Object.assign(s, { layout: "grid", projects: [] });
    if (type === "skills") s.skills = [];
    if (type === "experience" || type === "education") s.entries = [];
    if (type === "text" || type === "contact") s.html = "";
    ch({ ...p, sections: [...p.sections, s] });
  };
  async function save() {
    try { setItem(await api.updateItem(item!.id, { data: p, title: `${pr.name || "Portfolio"}${pr.headline ? " · " + pr.headline : ""}`, summary: (pr.bio || "").slice(0, 200), ...(pr.avatar ? { thumbnail: pr.avatar } : {}) })); setDirty(false); toast("Portfolio saved"); } catch (e) { err(e); }
  }
  const links: [string, string, string][] = [["email", "mail", "Email"], ["website", "globe", "Website"], ["linkedin", "user", "LinkedIn"], ["github", "external", "GitHub"]];
  const linkHref = (k: string, v: string) => (k === "email" ? (/^[^@\s]+@[^@\s]+$/.test(v) ? `mailto:${v}` : null) : safeUrl(v, false));
  return (
    <div className={"portfolio" + (editing ? " editing" : "")} style={portVars(p.theme)}>
      <header className="phead">
        <a className="sback" href={href(editing ? `/item/${item.id}` : "/gallery")} aria-label="Back"><I n="left" /></a>
        <b>{pr.name}</b>
        <div className="grow" />
        {editing ? <>
          {dirty && <span className="small op">Unsaved</span>}
          <button className="sbtn" onClick={() => setThemeOpen(true)}><I n="palette" size={15} />Theme</button>
          <button className="sbtn" onClick={() => setShare(true)}><I n="globe" size={15} />Share <AccessBadge a={item.access} /></button>
          <a className="sbtn" href={href(openPath("portfolio", item.id))} onClick={(e) => { if (dirty && !confirm("Leave without saving?")) e.preventDefault(); }}>Preview</a>
          <button className="sbtn pri" onClick={save}><I n="check" size={15} />Save</button>
        </> : <>
          {item.can_edit && <a className="sbtn" href={href(openPath("portfolio", item.id, true))}><I n="edit" size={15} />Edit</a>}
          {can.create(user) && !item.can_edit && <button className="sbtn" onClick={async () => { try { const c = await api.copyItem(item.id, "My portfolio"); go(openPath("portfolio", c.id, true)); } catch (e) { err(e); } }}><I n="copy" size={15} />Use as a template</button>}
          <button className="sbtn" onClick={() => navigator.clipboard.writeText(location.href).then(() => toast("Link copied"))}><I n="link" size={15} />Link</button>
        </>}
      </header>
      <section className="phero">
        <div className="pavatar">{pr.avatar ? <img src={fileUrl(pr.avatar)} alt="" /> : <span>{initials(pr.name || "?")}</span>}</div>
        <div className="pid">
          {editing ? <>
            <input className="pname" value={pr.name || ""} onChange={(e) => setPr({ name: e.target.value })} placeholder="Your name" aria-label="Name" />
            <input className="phl" value={pr.headline || ""} onChange={(e) => setPr({ headline: e.target.value })} placeholder="GIS analyst · Cartographer" aria-label="Headline" />
            <input className="ploc" value={pr.location || ""} onChange={(e) => setPr({ location: e.target.value })} placeholder="City, state" aria-label="Location" />
            <textarea className="pbio" rows={3} value={pr.bio || ""} onChange={(e) => setPr({ bio: e.target.value })} placeholder="A few sentences about you and the work you do" aria-label="About" />
            <AiWrite compact get={() => pr.bio || ""} put={(bio) => setPr({ bio })} context="the About text of a GIS professional's portfolio" />
            <div className="plinksedit">{links.map(([k, , l]) => <input key={k} value={pr[k] || ""} placeholder={k === "email" ? "Email address" : `${l} link (https://…)`} onChange={(e) => setPr({ [k]: e.target.value.trim() })} aria-label={l} />)}</div>
            <div className="pavedit"><ImageField label="Photo" value={pr.avatar || ""} max={600} onChange={(avatar) => setPr({ avatar })} /></div>
          </> : <>
            <h1>{pr.name}</h1>
            {pr.headline && <p className="phl">{pr.headline}</p>}
            {pr.location && <p className="ploc"><I n="pin" size={14} />{pr.location}</p>}
            {pr.bio && <p className="pbio">{pr.bio}</p>}
            <div className="plinks">{links.map(([k, ic, l]) => { const u = pr[k] && linkHref(k, pr[k]); return u ? <a key={k} href={u} target="_blank" rel="noopener noreferrer"><I n={ic} size={15} />{l}</a> : null; })}</div>
          </>}
        </div>
      </section>
      <div className="psections">
        {p.sections.map((s, i) => (
          <section key={s.id} className={"psec k-" + s.type}>
            <div className="psh">
              {editing ? <input className="pst" value={s.title} onChange={(e) => setS({ ...s, title: e.target.value })} aria-label="Section title" /> : <h2>{s.title}</h2>}
              {editing && <span className="ptools">
                {s.type === "projects" && <Segmented value={s.layout || "grid"} onChange={(layout) => setS({ ...s, layout })} options={[["grid", "Cards"], ["list", "List"]]} />}
                <button className="icon sm" aria-label="Move up" disabled={i === 0} onClick={() => moveS(i, -1)}><I n="up" size={14} /></button>
                <button className="icon sm" aria-label="Move down" disabled={i === p.sections.length - 1} onClick={() => moveS(i, 1)}><I n="down" size={14} /></button>
                <button className="icon sm" aria-label="Delete section" onClick={() => ch({ ...p, sections: p.sections.filter((x) => x.id !== s.id) })}><I n="trash" size={14} /></button>
              </span>}
            </div>
            {s.type === "projects" && (
              <div className={s.layout === "list" ? "plist" : "pgrid"}>
                {(s.projects || []).map((x: any) => <ProjectCard key={x.id} x={x} edit={editing} onEdit={() => setProj({ sid: s.id, pid: x.id })} />)}
                {editing && <button className="padd" onClick={() => setProj({ sid: s.id })}><I n="plus" size={20} />Add a project</button>}
                {!editing && !s.projects?.length && <p className="mute">No projects yet.</p>}
              </div>
            )}
            {s.type === "skills" && (
              <div className="pskills">
                {(s.skills || []).map((k: string, j: number) => <span key={j} className="pskill">{k}{editing && <button aria-label={`Remove ${k}`} onClick={() => setS({ ...s, skills: s.skills.filter((_: any, x: number) => x !== j) })}><I n="x" size={12} /></button>}</span>)}
                {editing && <form onSubmit={(e) => { e.preventDefault(); const f = (e.target as HTMLFormElement).elements.namedItem("k") as HTMLInputElement; if (f.value.trim()) { setS({ ...s, skills: [...(s.skills || []), ...f.value.split(",").map((x) => x.trim()).filter(Boolean)] }); f.value = ""; } }}><input name="k" placeholder="Add skills, separated by commas" /></form>}
              </div>
            )}
            {(s.type === "experience" || s.type === "education") && (
              <div className="ptimeline">
                {(s.entries || []).map((x: any, j: number) => (
                  <div key={x.id} className="pentry">
                    <div className="pwhen">{editing ? <><input value={x.start || ""} placeholder="2022" onChange={(e) => setS({ ...s, entries: s.entries.map((y: any) => (y.id === x.id ? { ...y, start: e.target.value } : y)) })} /><input value={x.end || ""} placeholder="Now" onChange={(e) => setS({ ...s, entries: s.entries.map((y: any) => (y.id === x.id ? { ...y, end: e.target.value } : y)) })} /></> : `${x.start || ""}${x.end ? " – " + x.end : ""}`}</div>
                    <div className="pwhat">
                      {editing ? <>
                        <input className="prole" value={x.role || ""} placeholder={s.type === "education" ? "Degree or certificate" : "Role"} onChange={(e) => setS({ ...s, entries: s.entries.map((y: any) => (y.id === x.id ? { ...y, role: e.target.value } : y)) })} />
                        <input className="porg" value={x.org || ""} placeholder={s.type === "education" ? "School or issuer" : "Organization"} onChange={(e) => setS({ ...s, entries: s.entries.map((y: any) => (y.id === x.id ? { ...y, org: e.target.value } : y)) })} />
                        <RichEdit html={x.html || ""} onChange={(html) => setS({ ...s, entries: s.entries.map((y: any) => (y.id === x.id ? { ...y, html } : y)) })} placeholder="What you did" />
                        <button className="btn sm ghost danger" onClick={() => setS({ ...s, entries: s.entries.filter((_: any, k: number) => k !== j) })}><I n="trash" size={14} />Remove</button>
                      </> : <><b>{x.role}</b><span className="porg">{x.org}</span>{x.html && <RichView html={x.html} />}</>}
                    </div>
                  </div>
                ))}
                {editing && <button className="btn sm" onClick={() => setS({ ...s, entries: [...(s.entries || []), { id: bid(), role: "", org: "", start: "", end: "", html: "" }] })}><I n="plus" size={15} />Add an entry</button>}
              </div>
            )}
            {(s.type === "text" || s.type === "contact") && (editing ? <RichEdit html={s.html || ""} onChange={(html) => setS({ ...s, html })} placeholder={s.type === "contact" ? "How people can reach you, and what you're open to" : "Write here…"} /> : <RichView html={s.html || ""} />)}
          </section>
        ))}
        {editing && <div className="paddsec">{SECTIONS.map(([t, ic, l]) => <button key={t} className="btn sm" onClick={() => addS(t)}><I n={ic} size={15} />{l}</button>)}</div>}
      </div>
      <footer className="pfoot">{pr.name} · Portfolio on Magis Enterprise <Views n={item.views} /></footer>
      {proj && <ProjectDialog p={p} at={proj} onClose={() => setProj(null)} onSave={(sections) => { ch({ ...p, sections }); setProj(null); }} />}
      {share && <ShareDialog it={item} onClose={() => setShare(false)} onSave={async (x) => { try { setItem(await api.updateItem(item.id, x)); setShare(false); toast("Sharing updated"); } catch (e) { err(e); } }} />}
      {themeOpen && <PortTheme t={p.theme} onClose={() => setThemeOpen(false)} onChange={(theme) => ch({ ...p, theme })} />}
    </div>
  );
}

function ProjectCard({ x, edit, onEdit }: { x: any; edit: boolean; onEdit: () => void }) {
  const [it, setIt] = useState<Item | null>(null);
  useEffect(() => { if (x.item) api.item(x.item).then(setIt).catch(() => setIt(null)); }, [x.item]);
  const img = x.image || it?.thumbnail;
  const link = x.item ? "#" + openPath(it?.type || "webmap", x.item) : safeUrl(x.link, false);
  const body = (
    <>
      <div className="pimg">{img ? <img src={fileUrl(img)} alt="" loading="lazy" /> : it ? <Thumb item={it} /> : <I n="briefcase" size={28} />}</div>
      <div className="pbody">
        <div className="pmeta">{x.year && <span>{x.year}</span>}{it && <span><I n="map" size={12} />{TYPE_LABEL[it.type]}</span>}{x.role && <span>{x.role}</span>}</div>
        <b>{x.title || "Untitled project"}</b>
        {x.summary && <p>{x.summary}</p>}
        {x.tags?.length > 0 && <div className="ptags">{x.tags.map((t: string) => <span key={t}>{t}</span>)}</div>}
      </div>
    </>
  );
  if (edit) return <button className="pcard" onClick={onEdit}>{body}<span className="pedit"><I n="edit" size={14} />Edit</span></button>;
  return link ? <a className="pcard" href={link} target={x.item ? undefined : "_blank"} rel="noopener noreferrer">{body}</a> : <div className="pcard">{body}</div>;
}

function ProjectDialog({ p, at, onClose, onSave }: { p: Portfolio; at: { sid: string; pid?: string }; onClose: () => void; onSave: (s: Section[]) => void }) {
  const sec = p.sections.find((s) => s.id === at.sid)!;
  const cur = sec.projects?.find((x: any) => x.id === at.pid);
  const [x, setX] = useState<any>(cur || { id: bid(), title: "", summary: "", image: "", item: "", link: "", tags: [], year: "", role: "" });
  const [pick, setPick] = useState(false);
  const [it, setIt] = useState<Item | null>(null);
  useEffect(() => { if (x.item) api.item(x.item).then(setIt).catch(() => setIt(null)); else setIt(null); }, [x.item]);
  const put = (projects: any[]) => onSave(p.sections.map((s) => (s.id === sec.id ? { ...s, projects } : s)));
  return (
    <Modal title={cur ? "Edit project" : "Add a project"} wide onClose={onClose} actions={<>
      {cur && <button className="btn ghost danger" onClick={() => put(sec.projects.filter((y: any) => y.id !== x.id))}>Remove</button>}
      <div className="grow" />
      <button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn pri" onClick={() => put(cur ? sec.projects.map((y: any) => (y.id === x.id ? x : y)) : [...(sec.projects || []), x])}>{cur ? "Save" : "Add project"}</button>
    </>}>
      <div className="f"><span>Show a portal item</span>
        <div className="row gap">
          <button className="btn sm" onClick={() => setPick(true)}><I n="map" size={15} />{it ? it.title : "Choose a map, story or dashboard"}</button>
          {x.item && <button className="btn sm ghost" onClick={() => setX({ ...x, item: "" })}>Clear</button>}
        </div>
      </div>
      <label className="f">Title<input value={x.title} onChange={(e) => setX({ ...x, title: e.target.value })} placeholder={it?.title || "Project title"} /></label>
      <label className="f"><span className="flabel">Summary<AiWrite compact get={() => x.summary || ""} put={(summary) => setX((y: any) => ({ ...y, summary }))} context="the summary of a project in a GIS portfolio" /></span><textarea rows={3} value={x.summary} onChange={(e) => setX({ ...x, summary: e.target.value })} placeholder="The question, what you did and what it changed" /></label>
      <div className="two">
        <label className="f">Year<input value={x.year} onChange={(e) => setX({ ...x, year: e.target.value })} placeholder="2026" /></label>
        <label className="f">Your role<input value={x.role} onChange={(e) => setX({ ...x, role: e.target.value })} placeholder="Lead analyst" /></label>
      </div>
      <label className="f">Tags<input value={(x.tags || []).join(", ")} onChange={(e) => setX({ ...x, tags: e.target.value.split(",").map((t) => t.trim()).filter(Boolean) })} placeholder="hydrology, lidar, Python" /></label>
      {!x.item && <label className="f">Link (optional)<input value={x.link} onChange={(e) => setX({ ...x, link: e.target.value.trim() })} placeholder="https://…" /></label>}
      <ImageField label="Image" value={x.image} onChange={(image) => setX({ ...x, image })} hint={x.item ? "Leave empty to use the item's thumbnail." : undefined} />
      {pick && <ItemPicker types={["webmap", "story", "dashboard"]} onClose={() => setPick(false)} onPick={(i) => { setX({ ...x, item: i.id, title: x.title || i.title, summary: x.summary || i.summary }); setPick(false); }} />}
    </Modal>
  );
}

function PortTheme({ t, onChange, onClose }: { t: any; onChange: (t: any) => void; onClose: () => void }) {
  const p = PORT_THEMES[t?.preset] || PORT_THEMES.minimal;
  const v = { ...p, ...Object.fromEntries(Object.entries(t || {}).filter(([, x]) => x)) } as any;
  const set = (x: any) => onChange({ ...t, ...x });
  return (
    <Modal title="Portfolio theme" onClose={onClose} actions={<button className="btn pri" onClick={onClose}>Done</button>}>
      <div className="presets">{Object.entries(PORT_THEMES).map(([k, x]) => (
        <button key={k} className={t?.preset === k ? "on" : ""} aria-pressed={t?.preset === k} onClick={() => onChange({ preset: k })}>
          <span style={{ background: `linear-gradient(135deg, ${x.hero} 0 45%, ${x.bg} 45% 70%, ${x.accent} 70%)` }} />{x.label}
        </button>
      ))}</div>
      <div className="two">
        <ColorField label="Background" value={v.bg} onChange={(bg) => set({ bg })} />
        <ColorField label="Header band" value={v.hero} onChange={(hero) => set({ hero })} />
        <ColorField label="Text" value={v.text} onChange={(text) => set({ text })} />
        <ColorField label="Accent" value={v.accent} onChange={(accent) => set({ accent })} />
        <ColorField label="Cards" value={v.card} onChange={(card) => set({ card })} />
      </div>
      <div className="two">
        <label className="f">Body typeface<select value={v.font} onChange={(e) => set({ font: e.target.value })}>{Object.entries(FONTS).map(([k, f]) => <option key={k} value={k}>{f.label}</option>)}</select></label>
        <label className="f">Heading typeface<select value={v.heading} onChange={(e) => set({ heading: e.target.value })}>{Object.entries(FONTS).map(([k, f]) => <option key={k} value={k}>{f.label}</option>)}</select></label>
      </div>
    </Modal>
  );
}
