// The organization's home page: sections an administrator orders and sets up (Organization → Home page).
// Older organizations have only title, subtitle, banner, featured and show_recent: those become the default sections.
import { useEffect, useState } from "react";
import { api, can, fileUrl, isGitHub, isStatic, siteRepo, TYPE_LABEL, type HomeSection, type Item, type ItemType, type Org } from "../api";
import { err, openModal, useApp } from "../state";
import { href, openPath } from "../router";
import { I, ItemCard, Spinner, Empty, Thumb, TYPE_ICON, Views } from "../ui";
import { RichView } from "../rich";
import { createNew } from "./Create";

export const APPS: [ItemType, string, string][] = [
  ["webmap", "Web maps", "Layers, symbology, pop-ups and bookmarks"],
  ["story", "Stories", "Narratives with maps, media and guided tours"],
  ["dashboard", "Dashboards", "Indicators, charts and maps that filter together"],
  ["field", "Field apps", "Collect data, photos and documents on a phone"],
  ["portfolio", "Portfolios", "Projects, skills and experience"],
];
const NEW_LABEL: Record<string, string> = { webmap: "web map", story: "story", dashboard: "dashboard", field: "field app", portfolio: "portfolio" };

export const SECTION_TYPES: [HomeSection["type"], string, string][] = [
  ["hero", "Banner", "cover"], ["apps", "Apps", "gallery"], ["field", "Collect data", "field"], ["featured", "Featured content", "star"],
  ["recent", "Recent content", "activity"], ["type", "Content of one kind", "layer"], ["stats", "Numbers", "number"],
  ["links", "Links", "link"], ["text", "Text", "text"],
];

const sid = () => Math.random().toString(36).slice(2, 9);
/** The home page's sections, from the saved list or from the older settings. */
export function homeSections(h: Org["home"]): HomeSection[] {
  if (Array.isArray(h.sections) && h.sections.length) return h.sections;
  // until an administrator sets the page up: the banner alone, full screen, with no buttons
  return [{ id: "hero", type: "hero", height: "full", align: "left", buttons: false }];
}
export function newSection(type: HomeSection["type"]): HomeSection {
  const base = { id: sid(), type };
  switch (type) {
    case "hero": return { ...base, height: "compact", align: "left", buttons: true };
    case "apps": return { ...base, title: "Apps", apps: APPS.map((a) => a[0]) };
    case "field": return { ...base, title: "Collect data in the field" };
    case "featured": return { ...base, title: "Featured", items: [], layout: "grid" };
    case "recent": return { ...base, title: "", count: 8 };
    case "type": return { ...base, title: "", item_type: "dashboard", count: 4, layout: "grid" };
    case "stats": return { ...base, title: "At a glance" };
    case "links": return { ...base, title: "Links", links: [{ label: "Our website", url: "https://", note: "" }] };
    default: return { ...base, title: "About us", html: "<p>Tell visitors what your organization maps, and who to contact.</p>" };
  }
}

export default function Home() {
  const org = useApp((s) => s.org)!;
  const user = useApp((s) => s.user);
  const [items, setItems] = useState<Item[] | null>(null);
  useEffect(() => { api.items({ sort: "modified" }).then(setItems).catch((e) => { setItems([]); err(e); }); }, [user?.id]);
  const sections = homeSections(org.home).filter((s) => !s.hidden);
  return (
    <main className="home">
      {sections.map((s) => <Section key={s.id} s={s} items={items} />)}
      {!sections.length && <div className="page"><Empty icon="home" title="The home page is empty">{can.admin(user) ? <a href={href("/org/home")}>Add sections</a> : "Nothing to show yet."}</Empty></div>}
      <footer className="foot">{org.name} · Powered by GIS Pro Enterprise</footer>
    </main>
  );
}

export function Section({ s, items }: { s: HomeSection; items: Item[] | null }) {
  const org = useApp((x) => x.org)!;
  const user = useApp((x) => x.user);
  const head = (fallback = "", more?: string) => (s.title || fallback) ? <div className="sechead"><h2 className="sec">{s.title || fallback}</h2>{more && <a href={href(more)}>See all</a>}</div> : null;
  const wrap = (body: React.ReactNode, cls = "") => <section className={"hsec page " + cls + (s.tint ? " tint" : "")}>{body}</section>;
  const grid = (list: Item[], layout = "grid") => layout === "row"
    ? <div className="hrow">{list.map((i) => <ItemCard key={i.id} item={i} />)}</div>
    : layout === "list" ? <div className="hlist card">{list.map((i) => <ListRow key={i.id} it={i} />)}</div>
    : layout === "spotlight" && list.length ? <div className="spot"><Spotlight it={list[0]} /><div className="grid">{list.slice(1, 5).map((i) => <ItemCard key={i.id} item={i} />)}</div></div>
    : <div className="grid">{list.map((i) => <ItemCard key={i.id} item={i} />)}</div>;

  switch (s.type) {
    case "hero": {
      const banner = fileUrl(s.banner ?? org.home.banner);
      const dim = s.overlay ?? 0.55;
      return (
        <section className={`hero ${s.height || "tall"} al-${s.align || "left"}`} data-img={!!banner}
          style={banner ? { backgroundImage: `linear-gradient(90deg,rgba(0,0,0,${dim}),rgba(0,0,0,${dim * 0.25})),url("${banner}")` } : undefined}>
          <div className="heroin">
            <h1>{s.heading || org.home.title || org.name}</h1>
            <p>{s.subheading || org.home.subtitle || org.tagline}</p>
            {s.buttons !== false && (
              <div className="row gap wrap">
                <a className="btn pri" href={href("/gallery")}><I n="gallery" size={16} />Browse the gallery</a>
                {can.create(user) ? <button className="btn glass" onClick={() => createNew(s.create || "story")}><I n="plus" size={16} />Create a {NEW_LABEL[s.create || "story"]}</button>
                  : !user && (!isStatic() || siteRepo()) && <button className="btn glass" onClick={() => openModal("signin")}>{isStatic() ? "Sign in to edit" : "Sign in"}</button>}
              </div>
            )}
          </div>
        </section>
      );
    }
    case "apps": {
      const apps = APPS.filter(([t]) => (s.apps || APPS.map((a) => a[0])).includes(t) && !(t === "field" && (isStatic() || isGitHub())));
      if (!apps.length) return null;
      const counts = (t: ItemType) => (items || []).filter((i) => i.type === t).length;
      return wrap(<>{head("Apps")}
        <div className="apps">{apps.map(([t, label, d]) => (
          <div key={t} className="appcard">
            <span className={"ticon t-" + t}><I n={TYPE_ICON[t]} size={22} /></span>
            <b>{label}</b><small>{d}</small>
            <div className="row gap wrap">
              {can.create(user) && <button className="btn sm pri" onClick={() => createNew(t)}><I n="plus" size={14} />New</button>}
              <a className="btn sm" href={href(`/gallery?type=${t}`)}>Browse{items ? ` (${counts(t)})` : ""}</a>
            </div>
          </div>
        ))}</div></>);
    }
    case "field": {
      if (isStatic() || isGitHub()) return null;
      const apps = (items || []).filter((i) => i.type === "field");
      if (!apps.length && !can.create(user)) return null;
      return wrap(<>{head("Collect data in the field")}
        {!items ? <Spinner /> : !apps.length ? <Empty icon="field" title="No field apps yet"><button className="btn sm pri" onClick={() => createNew("field")}><I n="plus" size={14} />Make a field app</button></Empty> : (
          <div className="collect">{apps.slice(0, s.count || 6).map((a) => (
            <a key={a.id} className="collectbtn" href={href(`/field/${a.id}`)}>
              <span className="ticon t-field"><I n="field" size={22} /></span>
              <span className="grow"><b>{a.title}</b><small>{a.field ? `${a.field.submissions} submission${a.field.submissions === 1 ? "" : "s"}` : a.summary}</small></span>
              <span className="btn sm pri"><I n="plus" size={14} />Collect</span>
            </a>
          ))}</div>
        )}</>, "fieldsec");
    }
    case "featured": {
      const list = ((s.items as string[]) || org.home.featured || []).map((id) => items?.find((i) => i.id === id)).filter(Boolean) as Item[];
      if (!list.length) return null;
      return wrap(<>{head("Featured")}{grid(list, s.layout)}</>);
    }
    case "recent": {
      const list = (items || []).filter((i) => i.type !== "layer" && i.type !== "project").slice(0, s.count || 8);
      return wrap(<>{head(user ? "Recent in your organization" : "Recent public content", "/gallery")}
        {!items ? <Spinner /> : list.length ? grid(list, s.layout) : <Empty icon="map" title="Nothing shared yet">{can.create(user) ? "Make a web map, story, dashboard or field app, or publish a map from GIS Pro desktop." : isStatic() ? "Nothing has been shared publicly yet." : "Sign in to see your organization's content."}</Empty>}</>);
    }
    case "type": {
      const t = (s.item_type || "dashboard") as ItemType;
      const list = (items || []).filter((i) => i.type === t);
      const sorted = s.sort === "views" ? [...list].sort((a, b) => (b.views || 0) - (a.views || 0)) : list;
      if (items && !list.length) return null;
      return wrap(<>{head(s.sort === "views" ? `Most viewed ${TYPE_LABEL[t].toLowerCase()}s` : `${TYPE_LABEL[t]}s`, `/gallery?type=${t}`)}{!items ? <Spinner /> : grid(sorted.slice(0, s.count || 4), s.layout)}</>);
    }
    case "stats": {
      if (!items) return null;
      const n = (t: ItemType) => items.filter((i) => i.type === t).length;
      const tiles: [string, number, string][] = [["Web maps", n("webmap"), "map"], ["Stories", n("story"), "story"], ["Dashboards", n("dashboard"), "dashboard"], ["Layers", n("layer"), "layer"],
        ...(isStatic() || isGitHub() ? [] : [["Field submissions", items.reduce((a, i) => a + (i.field?.submissions || 0), 0), "field"] as [string, number, string]]),
        ["Views", items.reduce((a, i) => a + (i.views || 0), 0), "eye"]];
      return wrap(<>{head()}<div className="stats">{tiles.map(([l, v, ic]) => <div key={l} className="stat"><I n={ic} /><b>{v.toLocaleString()}</b><span>{l}</span></div>)}</div></>);
    }
    case "links": {
      const links: { label: string; url: string; note?: string }[] = (s.links || []).filter((l: any) => l.label && /^(https?:\/\/|mailto:|#\/)/.test(l.url));
      if (!links.length) return null;
      return wrap(<>{head()}<div className="links">{links.map((l, i) => (
        <a key={i} className="linkcard" href={l.url} target={l.url.startsWith("#") ? undefined : "_blank"} rel="noopener noreferrer"><I n={l.url.startsWith("mailto:") ? "mail" : "external"} size={18} /><span><b>{l.label}</b>{l.note && <small>{l.note}</small>}</span></a>
      ))}</div></>);
    }
    case "text":
      return wrap(<div className={"htext" + (s.align === "center" ? " center" : "")}>{s.title && <h2 className="sec">{s.title}</h2>}<RichView html={s.html || ""} /></div>);
    default: return null;
  }
}

function ListRow({ it }: { it: Item }) {
  return (
    <a className="lrow" href={href(openPath(it.type, it.id))}>
      <Thumb item={it} size="sm" />
      <span className="grow"><b>{it.title}</b><small>{TYPE_LABEL[it.type]} · {it.owner_name}</small></span>
      <Views n={it.views} />
    </a>
  );
}
function Spotlight({ it }: { it: Item }) {
  return (
    <a className="spotcard card" href={href(openPath(it.type, it.id))}>
      <Thumb item={it} />
      <div className="cbody"><div className="ctype"><I n={TYPE_ICON[it.type]} size={13} />{TYPE_LABEL[it.type]}</div><h3>{it.title}</h3>{it.summary && <p>{it.summary}</p>}<small className="cmeta"><span>{it.owner_name}</span><Views n={it.views} /></small></div>
    </a>
  );
}
