// Stories: scrolling narratives with maps, media, guided map tours (sidecar), swipe comparisons,
// galleries, video and embedded dashboards. The same component shows a story and builds it.
import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { api, can, fileUrl, type Item } from "../api";
import { err, toast, useApp } from "../state";
import { go, href, openPath } from "../router";
import { I, ImageField, ItemPicker, Modal, Spinner, Empty, ColorField, Segmented, AccessBadge, Views } from "../ui";
import { RichEdit, RichView, safeUrl, plain } from "../rich";
import { AiWrite } from "../ai";
import MapView from "../map/MapView";
import Legend from "../map/Legend";
import { useWebMap } from "../map/useWebMap";
import type { View } from "../map/style";
import { bid } from "../pages/Create";
import { ShareDialog } from "../pages/ItemPage";
import { FONTS } from "../theme";
import { DashboardView } from "./DashboardApp";

type Block = { id: string; type: string; [k: string]: any };
type StoryTheme = { preset: string; bg?: string; text?: string; accent?: string; font?: string; heading_font?: string; panel?: string };
type Story = { theme: StoryTheme; blocks: Block[] };

export const STORY_THEMES: Record<string, Required<Omit<StoryTheme, "preset">> & { label: string }> = {
  paper: { label: "Paper", bg: "#fbfaf7", text: "#23211c", accent: "#b0442a", panel: "#ffffff", font: "editorial", heading_font: "system" },
  summit: { label: "Summit", bg: "#101418", text: "#e9edf1", accent: "#5cc8ff", panel: "#1a2027", font: "system", heading_font: "system" },
  ridgeline: { label: "Ridgeline", bg: "#f3efe6", text: "#2b2a24", accent: "#4f7b3a", panel: "#fffdf7", font: "humanist", heading_font: "serif" },
  obsidian: { label: "Obsidian", bg: "#000000", text: "#f2f2f2", accent: "#ffb020", panel: "#141414", font: "system", heading_font: "editorial" },
  tidewater: { label: "Tidewater", bg: "#eef5f8", text: "#132a37", accent: "#0b7a9a", panel: "#ffffff", font: "system", heading_font: "rounded" },
  bulletin: { label: "Bulletin", bg: "#ffffff", text: "#111111", accent: "#d6002a", panel: "#f5f5f5", font: "serif", heading_font: "system" },
};
export function storyVars(t: StoryTheme): CSSProperties {
  const p = STORY_THEMES[t.preset] || STORY_THEMES.paper;
  const v = { ...p, ...Object.fromEntries(Object.entries(t).filter(([, x]) => x)) } as any;
  return { "--s-bg": v.bg, "--s-text": v.text, "--s-accent": v.accent, "--s-panel": v.panel, "--s-font": FONTS[v.font]?.css, "--s-head": FONTS[v.heading_font]?.css } as any;
}

const BLOCKS: [string, string, string, string][] = [
  ["text", "text", "Text", "Paragraphs, lists, links"],
  ["heading", "heading", "Heading", "Starts a section; listed in the contents"],
  ["image", "image", "Image", "A photo or graphic with a caption"],
  ["map", "map", "Map", "An interactive web map"],
  ["sidecar", "sidecar", "Guided tour", "Text that moves the map or changes the media as you scroll"],
  ["swipe", "swipe", "Swipe", "Compare two maps or images with a slider"],
  ["gallery", "gallery", "Gallery", "A grid of images"],
  ["quote", "quote", "Quote", "A pull quote"],
  ["video", "video", "Video", "YouTube or Vimeo"],
  ["embed", "dashboard", "Dashboard", "An embedded dashboard"],
  ["button", "button", "Button", "A link to another page or item"],
  ["separator", "separator", "Separator", "A break between sections"],
];

function newBlock(type: string): Block {
  const b: Block = { id: bid(), type };
  if (type === "text") b.html = "";
  if (type === "heading") b.text = "New section";
  if (type === "image") Object.assign(b, { url: "", caption: "", size: "wide" });
  if (type === "map") Object.assign(b, { map: "", height: 520, caption: "", legend: true });
  if (type === "sidecar") Object.assign(b, { media: "map", map: "", side: "left", slides: [{ id: bid(), html: "<h3>First stop</h3><p>Describe what the map shows here.</p>" }, { id: bid(), html: "<h3>Second stop</h3><p>Scroll on and the map moves to the next view.</p>" }] });
  if (type === "swipe") Object.assign(b, { mode: "map", left: {}, right: {}, caption: "", height: 540 });
  if (type === "gallery") b.images = [];
  if (type === "quote") Object.assign(b, { text: "", cite: "" });
  if (type === "video") Object.assign(b, { url: "", caption: "" });
  if (type === "embed") Object.assign(b, { item: "", height: 640 });
  if (type === "button") Object.assign(b, { label: "Learn more", url: "" });
  return b;
}

export function videoEmbed(url: string): string | null {
  const u = String(url || "");
  let m = u.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([\w-]{6,})/);
  if (m) return `https://www.youtube-nocookie.com/embed/${m[1]}`;
  m = u.match(/vimeo\.com\/(?:video\/)?(\d+)/);
  if (m) return `https://player.vimeo.com/video/${m[1]}`;
  return null;
}

// =============================================================== app
export default function StoryApp({ id, edit }: { id: string; edit: boolean }) {
  const user = useApp((s) => s.user);
  const [item, setItem] = useState<Item | null>(null);
  const [story, setStory] = useState<Story | null>(null);
  const [missing, setMissing] = useState("");
  const [dirty, setDirty] = useState(false);
  const [selId, setSelId] = useState<string | null>(null); // the highlighted block
  const [panelId, setPanelId] = useState<string | null>(null); // the block whose settings drawer is open
  const [themeOpen, setThemeOpen] = useState(false);
  const [share, setShare] = useState(false);
  const [progress, setProgress] = useState(0);
  useEffect(() => {
    api.item(id, !edit).then((it) => { setItem(it); setStory({ theme: { preset: "paper" }, blocks: [], ...it.data }); }).catch((e) => setMissing(e.message));
  }, [id]);
  useEffect(() => {
    const f = () => { const h = document.documentElement; setProgress(h.scrollTop / Math.max(1, h.scrollHeight - h.clientHeight)); };
    window.addEventListener("scroll", f, { passive: true });
    return () => window.removeEventListener("scroll", f);
  }, []);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  const toc = useMemo(() => (story?.blocks || []).filter((b) => b.type === "heading" && b.text), [story]);
  if (missing) return <main className="page narrow"><Empty icon="lock" title="This story isn't available">{missing}</Empty></main>;
  if (!item || !story) return <div className="boot"><Spinner /></div>;
  const editing = edit && !!item.can_edit;
  const update = (b: Block) => { setStory({ ...story, blocks: story.blocks.map((x) => (x.id === b.id ? b : x)) }); setDirty(true); };
  const insert = (i: number, type: string) => { const b = newBlock(type); const bl = [...story.blocks]; bl.splice(i, 0, b); setStory({ ...story, blocks: bl }); setDirty(true); setSelId(b.id); setPanelId(TEXT_BLOCKS.has(type) ? null : b.id); };
  const remove = (bid_: string) => { setStory({ ...story, blocks: story.blocks.filter((x) => x.id !== bid_) }); setDirty(true); setSelId(null); setPanelId(null); };
  const move = (i: number, d: number) => { const bl = [...story.blocks]; const j = i + d; if (j < 0 || j >= bl.length) return; [bl[i], bl[j]] = [bl[j], bl[i]]; setStory({ ...story, blocks: bl }); setDirty(true); };
  const dup = (i: number) => { const bl = [...story.blocks]; bl.splice(i + 1, 0, { ...structuredClone(bl[i]), id: bid() }); setStory({ ...story, blocks: bl }); setDirty(true); };
  async function save() {
    const cover = story!.blocks.find((b) => b.type === "cover");
    const firstText = story!.blocks.find((b) => b.type === "text" && b.html);
    try {
      const it = await api.updateItem(item!.id, {
        data: story, title: cover?.title || item!.title,
        summary: item!.summary || (cover?.subtitle || plain(firstText?.html || "")).slice(0, 200),
        ...(cover?.image ? { thumbnail: cover.image } : {}),
      });
      setItem(it); setDirty(false); toast("Story saved");
    } catch (e) { err(e); }
  }
  const panel = story.blocks.find((b) => b.id === panelId) || null;
  return (
    <div className={"story" + (editing ? " editing" : "")} style={storyVars(story.theme)}>
      <div className="sprogress" style={{ transform: `scaleX(${progress})` }} />
      <header className="shead">
        <a className="sback" href={href(editing ? `/item/${item.id}` : "/gallery")} aria-label="Back"><I n="left" /></a>
        <b className="stitle">{story.blocks.find((b) => b.type === "cover")?.title || item.title}</b>
        {toc.length > 0 && <Toc toc={toc} />}
        <div className="grow" />
        {editing ? <>
          {dirty && <span className="small op">Unsaved</span>}
          <button className="sbtn" onClick={() => setThemeOpen(true)}><I n="palette" size={15} />Theme</button>
          <button className="sbtn" onClick={() => setShare(true)}><I n="globe" size={15} />Share <AccessBadge a={item.access} /></button>
          <a className="sbtn" href={href(openPath("story", item.id))} onClick={(e) => { if (dirty && !confirm("Leave without saving?")) e.preventDefault(); }}>Preview</a>
          <button className="sbtn pri" onClick={save}><I n="check" size={15} />Save</button>
        </> : <>
          {item.can_edit && <a className="sbtn" href={href(openPath("story", item.id, true))}><I n="edit" size={15} />Edit</a>}
          {can.create(user) && !item.can_edit && <button className="sbtn" onClick={async () => { try { const c = await api.copyItem(item.id); go(openPath("story", c.id, true)); } catch (e) { err(e); } }}><I n="copy" size={15} />Copy</button>}
          <button className="sbtn" onClick={() => navigator.clipboard.writeText(location.href).then(() => toast("Link copied"))}><I n="link" size={15} />Link</button>
        </>}
      </header>
      <article className="sbody">
        {editing && <Inserter onPick={(t) => insert(0, t)} />}
        {story.blocks.map((b, i) => (
          <Fragment key={b.id}>
            <section id={"b-" + b.id} className={`sblock k-${b.type} ${b.size ? "sz-" + b.size : ""} ${editing && selId === b.id ? "sel" : ""}`} onClick={editing ? () => setSelId(b.id) : undefined}>
              {editing && (
                <div className="btools" onClick={(e) => e.stopPropagation()}>
                  <span className="bname">{BLOCKS.find((x) => x[0] === b.type)?.[2] || "Cover"}</span>
                  {!TEXT_BLOCKS.has(b.type) && <button title="Settings" aria-pressed={panelId === b.id} onClick={() => { setSelId(b.id); setPanelId(panelId === b.id ? null : b.id); }}><I n="gear" size={14} /></button>}
                  <button title="Move up" disabled={i === 0} onClick={() => move(i, -1)}><I n="up" size={14} /></button>
                  <button title="Move down" disabled={i === story.blocks.length - 1} onClick={() => move(i, 1)}><I n="down" size={14} /></button>
                  <button title="Duplicate" onClick={() => dup(i)}><I n="copy" size={14} /></button>
                  <button title="Delete" onClick={() => remove(b.id)}><I n="trash" size={14} /></button>
                </div>
              )}
              <BlockView b={b} edit={editing} onChange={update} />
            </section>
            {editing && <Inserter onPick={(t) => insert(i + 1, t)} />}
          </Fragment>
        ))}
        {!story.blocks.length && !editing && <Empty title="This story is empty" />}
        <footer className="sfoot">{item.owner_name} · {new Date(item.modified).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" })} <Views n={item.views} /></footer>
      </article>
      {editing && panel && <BlockSettings b={panel} onChange={update} onClose={() => setPanelId(null)} />}
      {themeOpen && <ThemeDialog theme={story.theme} onClose={() => setThemeOpen(false)} onChange={(theme) => { setStory({ ...story, theme }); setDirty(true); }} />}
      {share && <ShareDialog it={item} onClose={() => setShare(false)} onSave={async (p) => { try { setItem(await api.updateItem(item.id, p)); setShare(false); toast("Sharing updated"); } catch (e) { err(e); } }} />}
    </div>
  );
}

function Toc({ toc }: { toc: Block[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="menuwrap">
      <button className="sbtn" aria-expanded={open} onClick={() => setOpen(!open)}><I n="list" size={15} />Contents</button>
      {open && <div className="menu stoc">{toc.map((b) => <button key={b.id} onClick={() => { setOpen(false); document.getElementById("b-" + b.id)?.scrollIntoView({ behavior: "smooth" }); }}>{b.text}</button>)}</div>}
    </div>
  );
}

function Inserter({ onPick }: { onPick: (t: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="inserter">
      <button className="plus" aria-label="Add a block" aria-expanded={open} onClick={() => setOpen(!open)}><I n="plus" size={16} /></button>
      {open && (
        <div className="palette" role="menu">
          {BLOCKS.map(([t, ic, l, d]) => <button key={t} role="menuitem" onClick={() => { setOpen(false); onPick(t); }}><I n={ic} /><span><b>{l}</b><small>{d}</small></span></button>)}
          <button role="menuitem" onClick={() => { setOpen(false); onPick("cover"); }}><I n="cover" /><span><b>Cover</b><small>A title page with an image or map</small></span></button>
        </div>
      )}
    </div>
  );
}

// =============================================================== blocks
function BlockView({ b, edit, onChange }: { b: Block; edit: boolean; onChange: (b: Block) => void }) {
  const set = (p: Partial<Block>) => onChange({ ...b, ...p });
  switch (b.type) {
    case "cover": return <Cover b={b} edit={edit} set={set} />;
    case "heading": return edit ? <input className="hin" value={b.text} onChange={(e) => set({ text: e.target.value })} aria-label="Heading" /> : <h2>{b.text}</h2>;
    case "text": return edit ? <RichEdit html={b.html} onChange={(html) => set({ html })} placeholder="Write here…" /> : <RichView html={b.html} />;
    case "quote": return (
      <blockquote className="pull">
        {edit ? <><textarea value={b.text} placeholder="A memorable line" onChange={(e) => set({ text: e.target.value })} /><AiWrite compact get={() => b.text || ""} put={(text) => set({ text })} context="a pull quote in a map story" /></> : <p>{b.text}</p>}
        {edit ? <input value={b.cite} placeholder="Who said it" onChange={(e) => set({ cite: e.target.value })} /> : b.cite && <cite>{b.cite}</cite>}
      </blockquote>
    );
    case "image": return (
      <figure>
        {b.url ? <img src={fileUrl(b.url)} alt={b.alt || b.caption || ""} /> : edit ? <div className="ph"><I n="image" size={30} />Choose an image in the block settings</div> : null}
        <Caption b={b} edit={edit} set={set} />
      </figure>
    );
    case "map": return <MapBlock b={b} edit={edit} set={set} />;
    case "sidecar": return <Sidecar b={b} edit={edit} set={set} />;
    case "swipe": return <Swipe b={b} edit={edit} set={set} />;
    case "gallery": return (
      <div className="gal">
        {(b.images || []).map((g: any, i: number) => <figure key={i}><img src={fileUrl(g.url)} alt={g.caption || ""} loading="lazy" />{g.caption && <figcaption>{g.caption}</figcaption>}</figure>)}
        {edit && !b.images?.length && <div className="ph"><I n="gallery" size={30} />Add images in the block settings</div>}
      </div>
    );
    case "video": {
      const src = videoEmbed(b.url);
      return <figure>{src ? <div className="vid"><iframe src={src} title={b.caption || "Video"} allow="fullscreen; picture-in-picture" referrerPolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-same-origin allow-presentation allow-popups" /></div> : edit && <div className="ph"><I n="video" size={30} />Paste a YouTube or Vimeo link in the block settings</div>}<Caption b={b} edit={edit} set={set} /></figure>;
    }
    case "embed": return <EmbedBlock b={b} edit={edit} />;
    case "button": {
      const u = safeUrl(b.url);
      return <div className="sbtnrow">{u ? <a className="cta" href={u} target={u.startsWith("#") ? undefined : "_blank"} rel="noopener noreferrer">{b.label}</a> : <span className="cta off">{b.label}</span>}</div>;
    }
    case "separator": return <hr className="orn" />;
    default: return null;
  }
}

function Caption({ b, edit, set }: { b: Block; edit: boolean; set: (p: Partial<Block>) => void }) {
  if (edit) return <input className="capin" value={b.caption || ""} placeholder="Caption (optional)" onChange={(e) => set({ caption: e.target.value })} />;
  return b.caption ? <figcaption>{b.caption}</figcaption> : null;
}

function Cover({ b, edit, set }: { b: Block; edit: boolean; set: (p: Partial<Block>) => void }) {
  const wm = useWebMap(b.media === "map" ? b.map : null);
  const bg = b.media !== "map" && b.image ? `url("${fileUrl(b.image)}")` : undefined;
  return (
    <div className={`cover l-${b.layout || "full"}`} style={{ backgroundImage: b.layout !== "minimal" ? bg : undefined }}>
      {b.media === "map" && wm.map && b.layout !== "minimal" && <div className="cmap"><MapView map={wm.map} view={b.view} interactive={false} popups={false} /></div>}
      {b.layout !== "minimal" && <div className="cshade" style={{ opacity: b.overlay ?? 0.35 }} />}
      <div className="cin">
        {edit ? <>
          <textarea className="ctitle" rows={2} value={b.title} onChange={(e) => set({ title: e.target.value })} aria-label="Title" />
          <input className="csub" value={b.subtitle} placeholder="Subtitle" onChange={(e) => set({ subtitle: e.target.value })} aria-label="Subtitle" />
          <input className="cby" value={b.byline || ""} placeholder="Byline (optional)" onChange={(e) => set({ byline: e.target.value })} aria-label="Byline" />
        </> : <>
          <h1 className="ctitle">{b.title}</h1>
          {b.subtitle && <p className="csub">{b.subtitle}</p>}
          {b.byline && <p className="cby">{b.byline}</p>}
        </>}
        {!edit && b.layout === "full" && <span className="scrollcue"><I n="down" /></span>}
      </div>
    </div>
  );
}

function MapBlock({ b, edit, set }: { b: Block; edit: boolean; set: (p: Partial<Block>) => void }) {
  const wm = useWebMap(b.map);
  const cur = useRef<View | null>(null);
  if (!b.map) return edit ? <div className="ph"><I n="map" size={30} />Choose a web map in the block settings</div> : null;
  if (wm.error) return <div className="ph"><I n="lock" size={24} />{wm.error}</div>;
  if (!wm.map) return <div className="ph"><Spinner /></div>;
  return (
    <figure>
      <div className="smap" style={{ height: b.height || 520 }}>
        <MapView map={wm.map} view={b.view} fly={false} scrollZoom={false} onMove={(v) => (cur.current = v)} />
        {b.legend && <div className="slegend"><Legend layers={wm.map.layers} groups={wm.map.groups} compact /></div>}
        {edit && <button className="sbtn floating" onClick={(e) => { e.stopPropagation(); if (cur.current) { set({ view: cur.current }); toast("Saved this view for the block"); } }}><I n="pin" size={14} />Use this view</button>}
      </div>
      <Caption b={b} edit={edit} set={set} />
    </figure>
  );
}

function Sidecar({ b, edit, set }: { b: Block; edit: boolean; set: (p: Partial<Block>) => void }) {
  const wm = useWebMap(b.media === "map" ? b.map : null);
  const [active, setActive] = useState(0);
  const refs = useRef<(HTMLDivElement | null)[]>([]);
  const cur = useRef<View | null>(null);
  const slides: any[] = b.slides || [];
  useEffect(() => {
    const io = new IntersectionObserver((es) => {
      for (const e of es) if (e.isIntersecting) setActive(Number((e.target as HTMLElement).dataset.i));
    }, { rootMargin: "-45% 0px -45% 0px" });
    refs.current.forEach((r) => r && io.observe(r));
    return () => io.disconnect();
  }, [slides.length]);
  const s = slides[active] || {};
  // layers a slide turns on; the others keep the map's own visibility
  const map = useMemo(() => {
    if (!wm.map || !s.layers) return wm.map;
    return { ...wm.map, layers: wm.map.layers.map((l) => ({ ...l, visible: s.layers.includes(l.id) })) };
  }, [wm.map, active, s.layers?.join()]);
  const setSlide = (i: number, p: any) => set({ slides: slides.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  return (
    <div className={`sidecar side-${b.side || "left"}`}>
      <div className="scmedia">
        {b.media === "image" ? (
          slides.map((x, i) => x.image ? <img key={x.id} src={fileUrl(x.image)} alt="" className={i === active ? "on" : ""} /> : null)
        ) : !b.map ? <div className="ph"><I n="map" size={30} />Choose a web map in the block settings</div>
          : wm.error ? <div className="ph">{wm.error}</div> : map ? <>
            <MapView map={map} view={s.view || null} scrollZoom={false} onMove={(v) => (cur.current = v)} />
            {b.legend && <div className="slegend"><Legend layers={map.layers} groups={map.groups} compact /></div>}
          </> : <Spinner />}
      </div>
      <div className="scslides">
        {slides.map((x, i) => (
          <div key={x.id} className={"scslide" + (i === active ? " on" : "")} data-i={i} ref={(r) => { refs.current[i] = r; }}>
            <div className="sccard">
              {edit ? <>
                <RichEdit html={x.html} onChange={(html) => setSlide(i, { html })} />
                <div className="row gap wrap">
                  {b.media === "map" ? <button className="sbtn" onClick={() => { if (cur.current) { setSlide(i, { view: cur.current }); toast(`Slide ${i + 1} now moves the map to this view`); } }}><I n="pin" size={14} />{x.view ? "Update map view" : "Set map view"}</button>
                    : <SlideImage url={x.image} onChange={(image) => setSlide(i, { image })} />}
                  {b.media === "map" && wm.map && <LayerToggles layers={wm.map.layers} on={x.layers} onChange={(layers) => setSlide(i, { layers })} />}
                  <button className="sbtn" disabled={slides.length < 2} onClick={() => set({ slides: slides.filter((_, j) => j !== i) })}><I n="trash" size={14} />Remove</button>
                </div>
              </> : <RichView html={x.html} />}
            </div>
          </div>
        ))}
        {edit && <button className="sbtn addslide" onClick={() => set({ slides: [...slides, { id: bid(), html: "<h3>New stop</h3><p></p>", view: cur.current || undefined }] })}><I n="plus" size={15} />Add a slide</button>}
      </div>
    </div>
  );
}

function SlideImage({ url, onChange }: { url?: string; onChange: (u: string) => void }) {
  const [open, setOpen] = useState(false);
  return <>
    <button className="sbtn" onClick={() => setOpen(true)}><I n="image" size={14} />{url ? "Change image" : "Choose image"}</button>
    {open && <Modal title="Slide image" onClose={() => setOpen(false)} actions={<button className="btn pri" onClick={() => setOpen(false)}>Done</button>}><ImageField label="Image" value={url || ""} onChange={onChange} /></Modal>}
  </>;
}

function LayerToggles({ layers, on, onChange }: { layers: any[]; on?: string[]; onChange: (ids?: string[]) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="menuwrap">
      <button className="sbtn" onClick={() => setOpen(!open)}><I n="layer" size={14} />{on ? `${on.length} layer(s) on` : "Layers as saved"}</button>
      {open && (
        <div className="menu pad8">
          <label className="chk"><input type="checkbox" checked={!on} onChange={(e) => onChange(e.target.checked ? undefined : layers.filter((l) => l.visible).map((l) => l.id))} />Use the map's own visibility</label>
          {on && layers.map((l) => <label key={l.id} className="chk"><input type="checkbox" checked={on.includes(l.id)} onChange={(e) => onChange(e.target.checked ? [...on, l.id] : on.filter((x) => x !== l.id))} />{l.title}</label>)}
        </div>
      )}
    </div>
  );
}

function Swipe({ b, edit, set }: { b: Block; edit: boolean; set: (p: Partial<Block>) => void }) {
  const [pos, setPos] = useState(50);
  const [view, setView] = useState<View | null>(null);
  const L = useWebMap(b.mode === "map" ? b.left?.map : null), R = useWebMap(b.mode === "map" ? b.right?.map : null);
  const box = useRef<HTMLDivElement>(null);
  const drag = (e: React.PointerEvent) => {
    const el = box.current!;
    const r = el.getBoundingClientRect();
    const mv = (ev: PointerEvent) => setPos(Math.max(0, Math.min(100, ((ev.clientX - r.left) / r.width) * 100)));
    const up = () => { window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); };
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
    e.preventDefault();
  };
  const ready = b.mode === "image" ? b.left?.image && b.right?.image : L.map && R.map;
  return (
    <figure>
      <div className="swipe" ref={box} style={{ height: b.height || 540 }}>
        {!ready ? <div className="ph"><I n="swipe" size={30} />{edit ? "Choose both sides in the block settings" : "Loading…"}</div> : b.mode === "image" ? <>
          <img src={fileUrl(b.left.image)} alt={b.left.label || ""} />
          <img src={fileUrl(b.right.image)} alt={b.right.label || ""} style={{ clipPath: `inset(0 0 0 ${pos}%)` }} />
        </> : <>
          <div className="swl"><MapView map={L.map!} view={b.view} fly={false} scrollZoom={false} onMove={(v) => setView(v)} /></div>
          <div className="swr" style={{ clipPath: `inset(0 0 0 ${pos}%)` }}><MapView map={R.map!} view={view || b.view} fly={false} interactive={false} /></div>
        </>}
        {ready && <>
          <div className="swbar" style={{ left: `${pos}%` }} onPointerDown={drag} role="slider" aria-label="Swipe position" aria-valuenow={Math.round(pos)} tabIndex={0}
            onKeyDown={(e) => { if (e.key === "ArrowLeft") setPos(Math.max(0, pos - 5)); if (e.key === "ArrowRight") setPos(Math.min(100, pos + 5)); }}><span><I n="swipe" size={16} /></span></div>
          {(b.left?.label || L.title) && <span className="swlab l">{b.left?.label || L.title}</span>}
          {(b.right?.label || R.title) && <span className="swlab r">{b.right?.label || R.title}</span>}
          {edit && b.mode === "map" && <button className="sbtn floating" onClick={() => { if (view) { set({ view }); toast("Saved this view for the swipe"); } }}><I n="pin" size={14} />Use this view</button>}
        </>}
      </div>
      <Caption b={b} edit={edit} set={set} />
    </figure>
  );
}

function EmbedBlock({ b, edit }: { b: Block; edit: boolean }) {
  const [it, setIt] = useState<Item | null>(null);
  const [e, setE] = useState("");
  useEffect(() => { if (b.item) api.item(b.item).then(setIt).catch((x) => setE(x.message)); }, [b.item]);
  if (!b.item) return edit ? <div className="ph"><I n="dashboard" size={30} />Choose a dashboard in the block settings</div> : null;
  if (e) return <div className="ph">{e}</div>;
  if (!it) return <div className="ph"><Spinner /></div>;
  return (
    <figure>
      <div className="sembed" style={{ height: b.height || 640 }}><DashboardView data={it.data} /></div>
      <figcaption><a href={href(openPath("dashboard", it.id))}>Open "{it.title}" full screen</a></figcaption>
    </figure>
  );
}

// =============================================================== settings drawer
// blocks edited where they are, with nothing else to set: no settings drawer
const TEXT_BLOCKS = new Set(["heading", "text", "quote", "separator"]);

function BlockSettings({ b, onChange, onClose }: { b: Block; onChange: (b: Block) => void; onClose: () => void }) {
  const set = (p: Partial<Block>) => onChange({ ...b, ...p });
  const [pick, setPick] = useState<null | { types: any[]; apply: (it: Item) => void }>(null);
  const mapPick = (apply: (id: string) => void) => setPick({ types: ["webmap"], apply: (it) => apply(it.id) });
  const MapChoice = ({ id, label = "Web map", onPick }: { id?: string; label?: string; onPick: (id: string) => void }) => {
    const wm = useWebMap(id);
    return <div className="f"><span>{label}</span><button className="btn sm" onClick={() => mapPick(onPick)}><I n="map" size={15} />{id ? wm.title || "Loading…" : "Choose a web map"}</button></div>;
  };
  let body: ReactNode = null;
  switch (b.type) {
    case "cover": body = <>
      <div className="f"><span>Layout</span><Segmented value={b.layout || "full"} onChange={(layout) => set({ layout })} options={[["full", "Full screen"], ["split", "Side by side"], ["minimal", "Title only"]]} /></div>
      <div className="f"><span>Background</span><Segmented value={b.media || "image"} onChange={(media) => set({ media })} options={[["image", "Image"], ["map", "Map"]]} /></div>
      {b.media === "map" ? <MapChoice id={b.map} onPick={(map) => set({ map })} /> : <ImageField label="Cover image" value={b.image || ""} onChange={(image) => set({ image })} />}
      <label className="f">Darken the background {Math.round((b.overlay ?? 0.35) * 100)}%<input type="range" min={0} max={0.85} step={0.05} value={b.overlay ?? 0.35} onChange={(e) => set({ overlay: +e.target.value })} /></label>
    </>; break;
    case "image": body = <>
      <ImageField label="Image" value={b.url} onChange={(url) => set({ url })} />
      <label className="f">Alternative text<input value={b.alt || ""} onChange={(e) => set({ alt: e.target.value })} placeholder="What the image shows, for screen readers" /></label>
      <div className="f"><span>Size</span><Segmented value={b.size || "wide"} onChange={(size) => set({ size })} options={[["small", "Small"], ["medium", "Text width"], ["wide", "Wide"], ["full", "Full width"]]} /></div>
    </>; break;
    case "map": body = <>
      <MapChoice id={b.map} onPick={(map) => set({ map, view: undefined })} />
      <label className="f">Height {b.height || 520} px<input type="range" min={300} max={900} step={20} value={b.height || 520} onChange={(e) => set({ height: +e.target.value })} /></label>
      <div className="f"><span>Size</span><Segmented value={b.size || "wide"} onChange={(size) => set({ size })} options={[["medium", "Text width"], ["wide", "Wide"], ["full", "Full width"]]} /></div>
      <label className="chk"><input type="checkbox" checked={!!b.legend} onChange={(e) => set({ legend: e.target.checked })} />Show the legend</label>
      <p className="mute small">Pan and zoom the map in the story, then choose "Use this view".</p>
    </>; break;
    case "sidecar": body = <>
      <div className="f"><span>Media</span><Segmented value={b.media || "map"} onChange={(media) => set({ media })} options={[["map", "One map that moves"], ["image", "An image per slide"]]} /></div>
      {b.media !== "image" && <MapChoice id={b.map} onPick={(map) => set({ map })} />}
      <div className="f"><span>Text panel</span><Segmented value={b.side || "left"} onChange={(side) => set({ side })} options={[["left", "On the left"], ["right", "On the right"]]} /></div>
      {b.media !== "image" && <label className="chk"><input type="checkbox" checked={!!b.legend} onChange={(e) => set({ legend: e.target.checked })} />Show the legend</label>}
      <p className="mute small">{b.media === "image" ? "Pick each slide's image on the slide." : "Scroll to a slide, move the map, then choose Set map view on that slide. Each slide can also turn layers on and off."}</p>
    </>; break;
    case "swipe": body = <>
      <div className="f"><span>Compare</span><Segmented value={b.mode || "map"} onChange={(mode) => set({ mode })} options={[["map", "Two web maps"], ["image", "Two images"]]} /></div>
      {b.mode === "image" ? <>
        <ImageField label="Left image" value={b.left?.image || ""} onChange={(image) => set({ left: { ...b.left, image } })} />
        <ImageField label="Right image" value={b.right?.image || ""} onChange={(image) => set({ right: { ...b.right, image } })} />
      </> : <>
        <MapChoice id={b.left?.map} label="Left map" onPick={(map) => set({ left: { ...b.left, map } })} />
        <MapChoice id={b.right?.map} label="Right map" onPick={(map) => set({ right: { ...b.right, map } })} />
      </>}
      <div className="two">
        <label className="f">Left label<input value={b.left?.label || ""} onChange={(e) => set({ left: { ...b.left, label: e.target.value } })} placeholder="Before" /></label>
        <label className="f">Right label<input value={b.right?.label || ""} onChange={(e) => set({ right: { ...b.right, label: e.target.value } })} placeholder="After" /></label>
      </div>
      <label className="f">Height {b.height || 540} px<input type="range" min={300} max={900} step={20} value={b.height || 540} onChange={(e) => set({ height: +e.target.value })} /></label>
    </>; break;
    case "gallery": body = <>
      {(b.images || []).map((g: any, i: number) => (
        <div key={i} className="galedit">
          <img src={fileUrl(g.url)} alt="" />
          <input value={g.caption || ""} placeholder="Caption" onChange={(e) => set({ images: b.images.map((x: any, j: number) => (j === i ? { ...x, caption: e.target.value } : x)) })} />
          <button className="icon" aria-label="Remove image" onClick={() => set({ images: b.images.filter((_: any, j: number) => j !== i) })}><I n="x" size={15} /></button>
        </div>
      ))}
      <ImageField label="Add an image" value="" onChange={(url) => url && set({ images: [...(b.images || []), { url, caption: "" }] })} />
    </>; break;
    case "video": body = <label className="f">YouTube or Vimeo link<input value={b.url} onChange={(e) => set({ url: e.target.value.trim() })} placeholder="https://www.youtube.com/watch?v=…" /></label>; break;
    case "embed": body = <>
      <div className="f"><span>Dashboard</span><button className="btn sm" onClick={() => setPick({ types: ["dashboard"], apply: (it) => set({ item: it.id }) })}><I n="dashboard" size={15} />{b.item ? "Change dashboard" : "Choose a dashboard"}</button></div>
      <label className="f">Height {b.height || 640} px<input type="range" min={360} max={1100} step={20} value={b.height || 640} onChange={(e) => set({ height: +e.target.value })} /></label>
    </>; break;
    case "button": body = <>
      <label className="f">Label<input value={b.label} onChange={(e) => set({ label: e.target.value })} /></label>
      <label className="f">Link<input value={b.url} onChange={(e) => set({ url: e.target.value.trim() })} placeholder="https://… or #/map/…" /></label>
      <button className="btn sm" onClick={() => setPick({ types: ["webmap", "story", "dashboard", "portfolio"], apply: (it) => set({ url: "#" + openPath(it.type, it.id), label: b.label === "Learn more" ? `Open ${it.title}` : b.label }) })}>Link to a portal item</button>
    </>; break;
  }
  return (
    <aside className="drawer" aria-label="Block settings">
      <header><b>{BLOCKS.find((x) => x[0] === b.type)?.[2] || "Cover"} settings</b><button className="icon" aria-label="Close" onClick={onClose}><I n="x" /></button></header>
      <div className="dbody">{body}</div>
      {pick && <ItemPicker types={pick.types} onClose={() => setPick(null)} onPick={(it) => { pick.apply(it); setPick(null); }} />}
    </aside>
  );
}

function ThemeDialog({ theme, onChange, onClose }: { theme: StoryTheme; onChange: (t: StoryTheme) => void; onClose: () => void }) {
  const p = STORY_THEMES[theme.preset] || STORY_THEMES.paper;
  const v = { ...p, ...Object.fromEntries(Object.entries(theme).filter(([, x]) => x)) } as any;
  const set = (x: Partial<StoryTheme>) => onChange({ ...theme, ...x });
  return (
    <Modal title="Story theme" onClose={onClose} actions={<button className="btn pri" onClick={onClose}>Done</button>}>
      <div className="presets">{Object.entries(STORY_THEMES).map(([k, t]) => (
        <button key={k} className={theme.preset === k ? "on" : ""} aria-pressed={theme.preset === k} onClick={() => onChange({ preset: k })}>
          <span style={{ background: `linear-gradient(135deg, ${t.bg} 0 55%, ${t.accent} 55% 75%, ${t.text} 75%)` }} />{t.label}
        </button>
      ))}</div>
      <div className="two">
        <ColorField label="Background" value={v.bg} onChange={(bg) => set({ bg })} />
        <ColorField label="Text" value={v.text} onChange={(text) => set({ text })} />
        <ColorField label="Accent" value={v.accent} onChange={(accent) => set({ accent })} />
        <ColorField label="Panels" value={v.panel} onChange={(panel) => set({ panel })} />
      </div>
      <div className="two">
        <label className="f">Body typeface<select value={v.font} onChange={(e) => set({ font: e.target.value })}>{Object.entries(FONTS).map(([k, f]) => <option key={k} value={k}>{f.label}</option>)}</select></label>
        <label className="f">Heading typeface<select value={v.heading_font} onChange={(e) => set({ heading_font: e.target.value })}>{Object.entries(FONTS).map(([k, f]) => <option key={k} value={k}>{f.label}</option>)}</select></label>
      </div>
    </Modal>
  );
}
