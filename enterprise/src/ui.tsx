// Shared pieces: icons, dialogs, item cards, sharing, color and image fields.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, fileUrl, ACCESS_LABEL, TYPE_LABEL, type Access, type Item, type ItemType, isGitHub } from "./api";
import { closeModal, err, get, useApp } from "./state";
import { href, openPath } from "./router";

const P: Record<string, string> = {
  tag: "M3 12.5V4a1 1 0 0 1 1-1h8.5L21 11.5 12.5 20 3 12.5ZM7.5 7.5h.01",
  folder: "M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2h8.5A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5v-11Z",
  map: "M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2Zm0 0v14m6-12v14",
  story: "M4 5.5C6.5 4 9.5 4 12 5.5 14.5 4 17.5 4 20 5.5V19c-2.5-1.5-5.5-1.5-8 0-2.5-1.5-5.5-1.5-8 0V5.5ZM12 5.5V19",
  dashboard: "M4 4h7v9H4zM13 4h7v5h-7zM13 11h7v9h-7zM4 15h7v5H4z",
  portfolio: "M4 8h16v11H4zM9 8V5.5h6V8M4 13h16",
  layer: "m12 4 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5",
  home: "M4 11 12 4l8 7v9h-5v-6H9v6H4z",
  search: "M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13Zm4.6-1.9L20 20",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8c.8-3.5 3.6-5.5 7-5.5s6.2 2 7 5.5",
  users: "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm-6 8.5c.7-3 3-4.8 6-4.8s5.3 1.8 6 4.8M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14.9c1.5.7 2.6 2.2 3 4.6",
  gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm7.4-3a7.4 7.4 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7.3 7.3 0 0 0-2-1.2L14.5 3h-4L10 5.6a7.3 7.3 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6a7.4 7.4 0 0 0 0 2.4l-2 1.6 2 3.4 2.4-1c.6.5 1.3.9 2 1.2l.5 2.6h4l.5-2.6c.7-.3 1.4-.7 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2Z",
  globe: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z",
  lock: "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3",
  org: "M4 20V8l6-4v16M10 20h10V10l-10-2M14 13h2M14 16h2M6 11h2M6 14h2M6 17h2",
  edit: "M4 20h4L19 9l-4-4L4 16v4ZM13.5 6.5l4 4",
  trash: "M5 7h14M10 7V4.5h4V7M7 7l1 13h8l1-13",
  copy: "M8 8h11v12H8zM5 16V4h11",
  eye: "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Zm9.5 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
  eyeoff: "M4 4l16 16M10 6c.6-.1 1.3-.5 2-.5 6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.4 3.2M6.6 7.6C4 9.4 2.5 12 2.5 12S6 18.5 12 18.5c1.6 0 3-.4 4.2-1",
  up: "M12 19V5m-6 6 6-6 6 6",
  down: "M12 5v14m6-6-6 6-6-6",
  x: "M6 6l12 12M18 6 6 18",
  check: "m5 12.5 4.5 4.5L19 7.5",
  image: "M4 5h16v14H4zM4 16l5-5 4 4 2.5-2.5L20 17M15.5 9.5a1.5 1.5 0 1 0 0-.1",
  text: "M5 6h14M5 10h14M5 14h14M5 18h9",
  heading: "M6 4v16M18 4v16M6 12h12",
  quote: "M6 17c0-4 1-7 4-9M14 17c0-4 1-7 4-9M6 17h3v-3H6zM14 17h3v-3h-3z",
  video: "M4 6h12v12H4zM16 10l4-2.5v9L16 14",
  link: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  left: "m14.5 6-6 6 6 6",
  right: "m9.5 6 6 6-6 6",
  chev: "m6 9.5 6 6 6-6",
  drag: "M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01",
  dots: "M6 12h.01M12 12h.01M18 12h.01",
  upload: "M12 16V4m-5 5 5-5 5 5M4 16v4h16v-4",
  download: "M12 4v12m-5-5 5 5 5-5M4 20h16",
  sun: "M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4",
  moon: "M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5Z",
  filter: "M4 5h16l-6 7.5V19l-4-2v-4.5L4 5Z",
  chart: "M5 20V10M10 20V4M15 20v-7M20 20v-4M3 20h18",
  pie: "M12 3v9h9a9 9 0 1 1-9-9Zm3-.5A9 9 0 0 1 21.5 9H15V2.5Z",
  line: "M3 17l5-6 4 4 8-9M3 21h18",
  gauge: "M4.5 17a8.5 8.5 0 1 1 15 0M12 13l4-5M12 14.5a1.5 1.5 0 1 0 0-.1",
  number: "M9 4 7 20M17 4l-2 16M4 9h16M3 15h16",
  list: "M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01",
  table: "M4 5h16v14H4zM4 10h16M4 15h16M10 5v14",
  bookmark: "M7 4h10v16l-5-4-5 4V4Z",
  palette: "M12 21a9 9 0 1 1 9-9c0 2.5-2 3.5-4 3.5h-1.5a1.8 1.8 0 0 0-1.3 3c.6.7.2 2.5-2.2 2.5ZM7.5 11h.01M10 7.5h.01M14.5 7.5h.01M17 11h.01",
  logout: "M14 4h5v16h-5M10 8l-4 4 4 4M6 12h10",
  external: "M14 4h6v6M20 4l-9 9M18 14v6H4V6h6",
  play: "M7 4.5v15l12-7.5-12-7.5Z",
  swipe: "M12 3v18M8 8l-4 4 4 4M16 8l4 4-4 4",
  sidecar: "M3 5h18v14H3zM14 5v14M6 9h5M6 12h5M6 15h3",
  gallery: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  cover: "M3 4h18v16H3zM7 14h10M9 17h6",
  separator: "M4 12h16M8 8h.01M12 8h.01M16 8h.01M8 16h.01M12 16h.01M16 16h.01",
  button: "M4 8h16v8H4zM9 12h6",
  star: "m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 17l-5.2 2.7 1-5.9-4.3-4.1 5.9-.8L12 3.5Z",
  sparkle: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3ZM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z",
  pin: "M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11Zm0-8.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z",
  mail: "M4 6h16v12H4zM4 7l8 6 8-6",
  briefcase: "M4 8h16v11H4zM9 8V5.5h6V8",
  award: "M12 14a5 5 0 1 0 0-10 5 5 0 0 0 0 10ZM8.5 13 7 21l5-2.5 5 2.5-1.5-8",
  activity: "M3 12h4l3-8 4 16 3-8h4",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 11v6M12 7.5h.01",
  full: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  measure: "M3 17 17 3l4 4L7 21l-4-4ZM7 13l2 2M10 10l2 2M13 7l2 2",
  legend: "M5 6h3v3H5zM5 15h3v3H5zM11 7.5h8M11 16.5h8",
  cloud: "M7 18h10a4 4 0 0 0 .6-8A6 6 0 0 0 6 11.5 3.3 3.3 0 0 0 7 18Z",
  desktop: "M3 5h18v11H3zM9 20h6M12 16v4",
  team: "M9 11a3.2 3.2 0 1 0 0-6.4A3.2 3.2 0 0 0 9 11ZM3 20a6 6 0 0 1 12 0M17 11.6a2.6 2.6 0 1 0 0-5.2M15.5 14.2A5 5 0 0 1 21 19",
  field: "M8 4h8v3H8zM6 5.5H4.5V21h15V5.5H18M8 11h8M8 14.5h5M15.5 17.5l1.5 1.5 3-3",
  camera: "M4 8h3.5L9 5.5h6L16.5 8H20v11H4zM12 16.5a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
  clip: "M20 11.5 12 19.5a5 5 0 0 1-7-7l8-8a3.3 3.3 0 0 1 4.7 4.7L9.8 17a1.7 1.7 0 0 1-2.4-2.4L14.5 7.5",
  gps: "M12 19a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM12 2v3M12 19v3M2 12h3M19 12h3",
  menu: "M4 6h16M4 12h16M4 18h16",
  file: "M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 15.5h6",
  offline: "M3 3l18 18M8.5 16.5a5 5 0 0 1 7 0M5 13a10 10 0 0 1 5-2.7M14.5 10.3A10 10 0 0 1 19 13M2 9.5a15 15 0 0 1 4.5-2.8M10.5 5.1A15 15 0 0 1 22 9.5M12 20h.01",
  send: "M4 12 20 4l-4 16-4-7-8-1ZM12 13l8-9",
  shield: "M12 3 5 6v5.5c0 4.5 3 8 7 9.5 4-1.5 7-5 7-9.5V6l-7-3Z",
  layout: "M4 4h16v16H4zM4 9h16M10 9v11",
  refresh: "M20 11a8 8 0 0 0-14.5-4.5L4 8M4 4v4h4M4 13a8 8 0 0 0 14.5 4.5L20 16M20 20v-4h-4",
};
export function I({ n, size = 18, className }: { n: string; size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      <path d={P[n] || P.info} />
    </svg>
  );
}
export const TYPE_ICON: Record<ItemType, string> = { webmap: "map", story: "story", dashboard: "dashboard", portfolio: "portfolio", field: "field", layer: "layer", project: "desktop" };
/** "1.2k views", or "" for none. */
export const viewsLabel = (n?: number) => (!n ? "" : `${n >= 10000 ? Math.round(n / 1000) + "k" : n >= 1000 ? (n / 1000).toFixed(1) + "k" : n} view${n === 1 ? "" : "s"}`);
export function Views({ n }: { n?: number }) {
  return n ? <span className="views" title={`${n.toLocaleString()} view${n === 1 ? "" : "s"}`}><I n="eye" size={13} />{viewsLabel(n).replace(/ views?$/, "")}</span> : null;
}

export function Modal({ title, children, wide, onClose = closeModal, actions }: { title: string; children: ReactNode; wide?: boolean; onClose?: () => void; actions?: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={"modal" + (wide ? " wide" : "")} role="dialog" aria-modal="true" aria-label={title}>
        <header><h2>{title}</h2><button className="icon" aria-label="Close" onClick={onClose}><I n="x" /></button></header>
        <div className="mbody">{children}</div>
        {actions && <footer>{actions}</footer>}
      </div>
    </div>
  );
}

export function Toast() {
  const t = useApp((s) => s.toast);
  return t ? <div className="toast" role="status">{t}</div> : null;
}

export function Empty({ icon = "info", title, children }: { icon?: string; title: string; children?: ReactNode }) {
  return <div className="empty"><I n={icon} size={30} /><b>{title}</b>{children && <div>{children}</div>}</div>;
}

export function Spinner({ label = "Loading…" }: { label?: string }) {
  return <div className="spin" role="status"><span />{label}</div>;
}

export function Thumb({ item, size }: { item: Item; size?: "sm" }) {
  const grad: Record<ItemType, string> = {
    webmap: "linear-gradient(135deg,#d9ecff,#9fd0f5 60%,#6aa9e0)", story: "linear-gradient(135deg,#fde7c8,#f6b98a 60%,#e07a5f)",
    dashboard: "linear-gradient(135deg,#d7f5e6,#8fdcb8 60%,#3fb28a)", portfolio: "linear-gradient(135deg,#e7ddff,#bca7f5 60%,#7b61ff)",
    field: "linear-gradient(135deg,#ffe3d6,#ffb08f 60%,#ff6b35)",
    layer: "linear-gradient(135deg,#eef0f3,#c7ccd4 60%,#8d96a3)", project: "linear-gradient(135deg,#e5e5ea,#c7c7cc 60%,#8e8e93)",
  };
  return (
    <div className={"thumb " + (size || "")} style={item.thumbnail ? undefined : { background: grad[item.type] }}>
      {item.thumbnail ? <img src={fileUrl(item.thumbnail)} alt="" loading="lazy" /> : <I n={TYPE_ICON[item.type]} size={size ? 18 : 34} />}
    </div>
  );
}

export function AccessBadge({ a }: { a: Access }) {
  return <span className={"badge acc-" + a}><I n={a === "public" ? "globe" : a === "org" ? "org" : "lock"} size={12} />{a === "public" ? "Public" : a === "org" ? "Organization" : "Private"}</span>;
}

export function ItemCard({ item }: { item: Item }) {
  return (
    <a className="card" href={href(openPath(item.type, item.id))}>
      <Thumb item={item} />
      <div className="cbody">
        <div className="ctype"><I n={TYPE_ICON[item.type]} size={13} />{TYPE_LABEL[item.type]}<AccessBadge a={item.access} /></div>
        <b>{item.title}</b>
        {item.summary && <p>{item.summary}</p>}
        <small className="cmeta"><span>{item.project ? `Version ${item.project.version}${item.project.editing ? ` · ${item.project.editing.name} is editing` : ""}` : `${item.owner_name} · ${new Date(item.modified).toLocaleDateString()}`}
          {item.field ? ` · ${item.field.submissions} submission${item.field.submissions === 1 ? "" : "s"}` : ""}</span><Views n={item.views} /></small>
        {item.team_names && item.team_names.length > 0 && <small className="teamtag"><I n="team" size={12} />{item.team_names.join(", ")}</small>}
      </div>
    </a>
  );
}

export function AccessPicker({ value, onChange, noPublic }: { value: Access; onChange: (a: Access) => void; noPublic?: boolean }) {
  const org = useApp((s) => s.org);
  if (isGitHub()) return (
    <div className="access"><button role="radio" aria-checked className="on" disabled><I n="globe" /><span><b>Everyone (public)</b><small>This site is published on GitHub Pages, so everything on it is public.</small></span></button></div>
  );
  const opts: [Access, string, string][] = [
    ["private", "lock", "Only you and administrators can see it."],
    ["org", "org", "Everyone signed in to the organization can see it."],
    ["public", "globe", "Anyone with the link, and it's included in the public GitHub Pages site."],
  ];
  return (
    <div className="access" role="radiogroup" aria-label="Who can see this">
      {opts.map(([a, ic, d]) => {
        if (a === "public" && noPublic) return null;
        const off = a === "public" && org?.settings.allow_public === false;
        return (
          <button key={a} role="radio" aria-checked={value === a} disabled={off} className={value === a ? "on" : ""} onClick={() => onChange(a)}>
            <I n={ic} /><span><b>{ACCESS_LABEL[a]}</b><small>{off ? "Public sharing is turned off by an administrator." : d}</small></span>
          </button>
        );
      })}
    </div>
  );
}

export function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="f color">
      <span>{label}</span>
      <span className="cf"><input type="color" value={/^#[0-9a-f]{6}$/i.test(value) ? value : "#000000"} onChange={(e) => onChange(e.target.value)} aria-label={label} />
        <input value={value} onChange={(e) => onChange(e.target.value)} spellCheck={false} aria-label={label + " hex"} /></span>
    </label>
  );
}

/** Shrink an image file in the browser before it's uploaded. */
export function shrink(file: File, max = 1800, quality = 0.85): Promise<Blob> {
  return new Promise((res, rej) => {
    if (file.type === "image/gif") return res(file);
    const img = new Image();
    img.onload = () => {
      const s = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
      c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      c.toBlob((b) => (b ? res(b) : rej(new Error("Couldn't read that image."))), file.type === "image/png" ? "image/png" : "image/jpeg", quality);
    };
    img.onerror = () => rej(new Error("That file isn't an image the browser can read."));
    img.src = URL.createObjectURL(file);
  });
}

export async function uploadImage(file: File, max = 1800): Promise<string> {
  return api.upload(await shrink(file, max));
}

export function ImageField({ label, value, onChange, max = 1800, hint }: { label: string; value: string; onChange: (url: string) => void; max?: number; hint?: string }) {
  const [busy, setBusy] = useState(false);
  const inp = useRef<HTMLInputElement>(null);
  return (
    <div className="f img">
      <span>{label}</span>
      <div className="imgf">
        {value ? <img src={fileUrl(value)} alt="" /> : <div className="noimg"><I n="image" /></div>}
        <div>
          <button className="btn sm" disabled={busy} onClick={() => inp.current?.click()}><I n="upload" size={15} />{busy ? "Uploading…" : value ? "Replace" : "Upload"}</button>
          {value && <button className="btn sm ghost" onClick={() => onChange("")}>Remove</button>}
          <input placeholder="or paste an image URL" value={value.startsWith("api/") ? "" : value} onChange={(e) => onChange(e.target.value.trim())} />
          {hint && <small>{hint}</small>}
        </div>
        <input ref={inp} type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (!f) return;
          setBusy(true);
          try { onChange(await uploadImage(f, max)); } catch (x) { err(x); } finally { setBusy(false); }
        }} />
      </div>
    </div>
  );
}

/** Pick one portal item of some types. */
export function ItemPicker({ types, title = "Choose an item", onPick, onClose }: { types: ItemType[]; title?: string; onPick: (it: Item) => void; onClose: () => void }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [q, setQ] = useState("");
  const [mine, setMine] = useState(false);
  useEffect(() => {
    Promise.all(types.map((t) => api.items({ type: t, q, mine }))).then((r) => setItems(r.flat())).catch(err);
  }, [q, mine, types.join()]);
  return (
    <Modal title={title} wide onClose={onClose}>
      <div className="row gap">
        <label className="search grow"><I n="search" size={16} /><input autoFocus placeholder="Search by title or tag" value={q} onChange={(e) => setQ(e.target.value)} /></label>
        {get().user && <label className="chk"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />Only mine</label>}
      </div>
      <div className="picklist">
        {!items ? <Spinner /> : !items.length ? <Empty title="Nothing found">Try another search, or publish content from GIS Pro desktop.</Empty> : items.map((it) => (
          <button key={it.id} className="pick" onClick={() => onPick(it)}>
            <Thumb item={it} size="sm" />
            <span><b>{it.title}</b><small>{TYPE_LABEL[it.type]}{it.layer?.geometry ? ` · ${it.layer.geometry}s · ${it.layer.count ?? 0} features` : ""} · {it.owner_name}</small></span>
            <AccessBadge a={it.access} />
          </button>
        ))}
      </div>
    </Modal>
  );
}

export function Tabs<T extends string>({ value, onChange, tabs }: { value: T; onChange: (t: T) => void; tabs: [T, string, string?][] }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map(([k, label, ic]) => <button key={k} role="tab" aria-selected={value === k} onClick={() => onChange(k)}>{ic && <I n={ic} size={15} />}{label}</button>)}
    </div>
  );
}

export function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: [T, string][]; label?: string }) {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map(([k, t]) => <button key={k} role="radio" aria-checked={value === k} onClick={() => onChange(k)}>{t}</button>)}
    </div>
  );
}

export function useConfirm() {
  return (msg: string) => window.confirm(msg);
}

export const timeAgo = (iso?: string | null) => {
  if (!iso) return "never";
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
  return new Date(iso).toLocaleDateString();
};

/**
 * Save a file the page made, asking where with the system's Save As window where the browser can
 * (Chrome, Edge and the GIS Pro Enterprise window), else as an ordinary download. False if cancelled.
 */
export async function saveFile(name: string, data: Blob | string, mime = "application/octet-stream", what = "File"): Promise<boolean> {
  const blob = typeof data === "string" ? new Blob([data], { type: mime }) : data;
  const w = window as any;
  if (typeof w.showSaveFilePicker === "function") {
    try {
      const ext = name.includes(".") ? "." + name.split(".").pop() : "";
      const h = await w.showSaveFilePicker({ suggestedName: name, ...(ext ? { types: [{ description: what, accept: { [mime.split(";")[0]]: [ext] } }] } : {}) });
      const s = await h.createWritable(); await s.write(blob); await s.close();
      return true;
    } catch (e: any) {
      if (e?.name === "AbortError") return false; // they cancelled
      // anything else (a sandboxed frame, a policy): fall back to a download
    }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name; a.rel = "noopener"; a.style.display = "none";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  return true;
}
