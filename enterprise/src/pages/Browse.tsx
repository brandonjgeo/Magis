// The gallery (everything shared with you) and My content (what you own).
import { useEffect, useMemo, useState } from "react";
import { api, can, TYPE_LABEL, type Item, type ItemType } from "../api";
import { err, useApp } from "../state";
import { href, openPath, useRoute } from "../router";
import { I, ItemCard, Spinner, Empty, Tabs, Thumb, AccessBadge, TYPE_ICON, timeAgo } from "../ui";
import { createNew } from "./Create";

export default function Browse({ scope }: { scope: "gallery" | "content" }) {
  const user = useApp((s) => s.user);
  const r = useRoute();
  const [type, setType] = useState<"" | ItemType>(() => (r.query.get("type") as ItemType) || "");
  useEffect(() => { const t = r.query.get("type"); if (t) setType(t as ItemType); }, [r.query.get("type")]);
  const [q, setQ] = useState("");
  const [sort, setSort] = useState(() => localStorage.getItem("gp.browse.sort") || "modified");
  const [view, setView] = useState<"grid" | "list">(() => (localStorage.getItem("gp.browse.view") as any) || "list");
  useEffect(() => { localStorage.setItem("gp.browse.sort", sort); localStorage.setItem("gp.browse.view", view); }, [sort, view]);
  const [owner, setOwner] = useState(() => r.query.get("owner") || "");
  const [all, setAll] = useState<Item[] | null>(null);
  const [tags, setTags] = useState<string[]>(() => (r.query.get("tag") ? [r.query.get("tag")!] : []));
  useEffect(() => { const t = r.query.get("tag"); if (t) setTags([t]); }, [r.query.get("tag")]);
  useEffect(() => {
    setAll(null);
    api.items({ type: type || undefined, mine: scope === "content" }).then(setAll).catch((e) => { err(e); setAll([]); });
  }, [type, scope, user?.id]);
  // searching matches titles, summaries, tags and owners; the owner and tag filters narrow it further
  const k = q.trim().toLowerCase();
  const found = (all || []).filter((it) => (!owner || it.owner === owner) && (!k || [it.title, it.summary, it.owner_name, it.owner_username || "", ...(it.tags || [])].join(" ").toLowerCase().includes(k)));
  // the tags on what's found, most used first (case ignored, first spelling kept)
  const tagCounts = useMemo(() => {
    const m = new Map<string, [string, number]>();
    for (const it of found) for (const t of new Set((it.tags || []).map((x) => x.trim()).filter(Boolean))) { const kk = t.toLowerCase(); const e = m.get(kk); m.set(kk, [e?.[0] || t, (e?.[1] || 0) + 1]); }
    return [...m.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [all, owner, k]);
  const owners = useMemo(() => {
    const m = new Map<string, [string, number]>();
    for (const it of all || []) m.set(it.owner, [it.owner_name, (m.get(it.owner)?.[1] || 0) + 1]);
    return [...m.entries()].sort((a, b) => a[1][0].localeCompare(b[1][0]));
  }, [all]);
  const has = (it: Item, t: string) => (it.tags || []).some((x) => x.trim().toLowerCase() === t.toLowerCase());
  const SORTS: Record<string, [string, (a: Item, b: Item) => number]> = {
    modified: ["Recently updated", (a, b) => (b.modified || "").localeCompare(a.modified || "")],
    created: ["Newest", (a, b) => (b.created || "").localeCompare(a.created || "")],
    oldest: ["Oldest", (a, b) => (a.created || "").localeCompare(b.created || "")],
    views: ["Most viewed", (a, b) => (b.views || 0) - (a.views || 0)],
    leastviews: ["Least viewed", (a, b) => (a.views || 0) - (b.views || 0)],
    title: ["Title A–Z", (a, b) => a.title.localeCompare(b.title)],
    titledesc: ["Title Z–A", (a, b) => b.title.localeCompare(a.title)],
    owner: ["Owner", (a, b) => a.owner_name.localeCompare(b.owner_name) || a.title.localeCompare(b.title)],
    type: ["Type", (a, b) => TYPE_LABEL[a.type].localeCompare(TYPE_LABEL[b.type]) || a.title.localeCompare(b.title)],
  };
  const items = all && found.filter((it) => tags.every((t) => has(it, t))).sort((SORTS[sort] || SORTS.modified)[1]);
  const toggleTag = (t: string) => setTags((ts) => (ts.some((x) => x.toLowerCase() === t.toLowerCase()) ? ts.filter((x) => x.toLowerCase() !== t.toLowerCase()) : [...ts, t]));
  const filtered = !!(k || owner || tags.length);
  const tabs: ["" | ItemType, string, string?][] = [["", "All"], ["webmap", "Maps", "map"], ["story", "Stories", "story"], ["dashboard", "Dashboards", "dashboard"], ["portfolio", "Portfolios", "portfolio"], ["field", "Field apps", "field"], ["layer", "Layers", "layer"], ["project", "Projects", "desktop"]];
  return (
    <main className="page">
      <div className="pagehead">
        <div><h1>{scope === "content" ? "My content" : "Gallery"}</h1><p className="mute">{scope === "content" ? "Everything you've made or published from GIS Pro desktop." : "Maps, stories, dashboards and portfolios shared with you."}</p></div>
        {scope === "content" && can.create(user) && type !== "project" && <button className="btn pri" onClick={() => createNew(type || "webmap")}><I n="plus" size={16} />New {type ? TYPE_LABEL[type].toLowerCase() : "web map"}</button>}
      </div>
      <div className="toolbar">
        <Tabs value={type} onChange={setType} tabs={tabs} />
      </div>
      <div className="toolbar filters">
        <label className="search"><I n="search" size={16} /><input placeholder="Search titles and owners" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search titles and owners" /></label>
        {(scope === "gallery" || owners.length > 1) && (
          <select value={owner} onChange={(e) => setOwner(e.target.value)} aria-label="Owner" title="Show one owner's content">
            <option value="">All owners</option>
            {owners.map(([id, [name, n]]) => <option key={id} value={id}>{name} ({n})</option>)}
          </select>
        )}
        <TagFilter counts={tagCounts} tags={tags} onToggle={toggleTag} onClear={() => setTags([])} />
        <div className="grow" />
        {filtered && <button className="btn sm ghost" onClick={() => { setQ(""); setOwner(""); setTags([]); }}>Clear filters</button>}
        <label className="sortby"><span className="mute small">Sort</span><select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort">{Object.entries(SORTS).map(([v, [l]]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <div className="seg" role="radiogroup" aria-label="View">
          <button role="radio" aria-checked={view === "list"} title="List" onClick={() => setView("list")}><I n="list" size={15} /></button>
          <button role="radio" aria-checked={view === "grid"} title="Cards" onClick={() => setView("grid")}><I n="gallery" size={15} /></button>
        </div>
      </div>
      {items && <p className="mute small resultcount">{items.length.toLocaleString()} item{items.length === 1 ? "" : "s"}{filtered && all ? ` of ${all.length.toLocaleString()}` : ""}</p>}
      {!items ? <Spinner /> : !items.length ? <Empty icon={type ? TYPE_ICON[type] : "layer"} title={filtered ? "Nothing matches these filters" : "Nothing here yet"}>{type === "project" ? "Projects you share from GIS Pro desktop show here. Ones teammates share are on the Teams page." : scope === "content" ? "Create something with the button above, or publish from GIS Pro desktop." : "Try another filter or search."}</Empty>
        : view === "grid" ? <div className="grid">{items.map((i) => <ItemCard key={i.id} item={i} />)}</div>
        : (
          <table className="list">
            <thead><tr><th>Title</th><th>Type</th><th>Owner</th><th>Shared with</th><th>Views</th><th>Updated</th><th /></tr></thead>
            <tbody>{items.map((i) => (
              <tr key={i.id}>
                <td><a className="lt" href={href(openPath(i.type, i.id))}><Thumb item={i} size="sm" /><span><b>{i.title}</b>{i.summary && <small>{i.summary}</small>}</span></a></td>
                <td>{TYPE_LABEL[i.type]}{i.layer?.count != null ? ` · ${i.layer.count.toLocaleString()}` : ""}</td>
                <td><button className="linkish" title={`Show only ${i.owner_name}'s content`} onClick={() => setOwner(i.owner)}>{i.owner_name}</button></td>
                <td><AccessBadge a={i.access} /></td>
                <td className="n">{(i.views || 0).toLocaleString()}</td>
                <td>{timeAgo(i.modified)}</td>
                <td><a className="btn sm ghost" href={href(`/item/${i.id}`)}>Details</a></td>
              </tr>
            ))}</tbody>
          </table>
        )}
    </main>
  );
}

/** Filter by tags: a search box over the tags on what's listed, with a check beside each one chosen. */
function TagFilter({ counts, tags, onToggle, onClear }: { counts: [string, number][]; tags: string[]; onToggle: (t: string) => void; onClear: () => void }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState("");
  const on = (t: string) => tags.some((x) => x.toLowerCase() === t.toLowerCase());
  const extra = tags.filter((t) => !counts.some(([x]) => x.toLowerCase() === t.toLowerCase())).map((t) => [t, 0] as [string, number]);
  const list = [...counts, ...extra].filter(([t]) => !f || t.toLowerCase().includes(f.toLowerCase()));
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => { if (!(e.target as HTMLElement).closest?.(".tagfilter")) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  return (
    <div className="tagfilter">
      <label className="search"><I n="tag" size={15} />
        <input value={f} placeholder={tags.length ? `${tags.length} tag${tags.length === 1 ? "" : "s"}: ${tags.join(", ")}` : "Filter by tags"} aria-label="Filter by tags" aria-expanded={open}
          onFocus={() => setOpen(true)} onChange={(e) => { setF(e.target.value); setOpen(true); }}
          onKeyDown={(e) => { if (e.key === "Escape") { setOpen(false); (e.target as HTMLInputElement).blur(); } if (e.key === "Enter" && list[0]) { onToggle(list[0][0]); setF(""); } }} />
        {tags.length > 0 && <button className="x" aria-label="Clear the tags" title="Clear the tags" onClick={onClear}>×</button>}
      </label>
      {open && (
        <div className="tfmenu card" role="listbox" aria-multiselectable>
          {!list.length && <p className="mute small">{counts.length ? "No tags match." : "Nothing listed has tags."}</p>}
          {list.map(([t, n]) => (
            <button key={t} role="option" aria-selected={on(t)} className={on(t) ? "on" : ""} onClick={() => { onToggle(t); setF(""); }}>
              <span className="ck">{on(t) && <I n="check" size={14} />}</span><span className="grow">{t}</span><small>{n}</small>
            </button>
          ))}
          {tags.length > 1 && <p className="mute small">Showing content with all {tags.length} tags.</p>}
        </div>
      )}
    </div>
  );
}
