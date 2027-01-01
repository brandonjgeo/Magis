import { Fragment, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { I } from "../icons";
import { call } from "../engine";
import { mapBounds } from "../mapctl";
import { copyText } from "../actions";
import { toast, useStore } from "../store";
import { LAND } from "../worldpath";

// The coordinate system picker: search every system PROJ knows (EPSG, ESRI, IAU for other worlds...),
// add a vertical datum, and choose the datum transformation when data moves between systems.

export type CrsChoice = { code: string; name: string; transformation?: string; transformation_name?: string };
type Req = { value?: string; title?: string; note?: string; source?: string | null; vertical?: boolean; resolve: (c: CrsChoice | null) => void };
let current: Req | null = null;
const subs = new Set<() => void>();
const setReq = (r: Req | null) => { current = r; subs.forEach((f) => f()); };
const useReq = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => current);

/** Open the picker; resolves with the chosen system, or null if cancelled. */
export function pickCrs(o: Omit<Req, "resolve"> = {}): Promise<CrsChoice | null> {
  return new Promise((resolve) => setReq({ vertical: true, ...o, resolve }));
}

const TABS = [["projected", "Projected"], ["geographic", "Geographic"], ["vertical", "Vertical"], ["compound", "Compound"], ["mine", "Favorites and recent"]] as const;
type Hit = { code: string; name: string; kind: string; area: string; method?: string; bounds: number[] | null; body?: string };

export function CrsHost() {
  const req = useReq();
  if (!req) return null;
  return <Picker key={String(req.value) + String(req.source)} req={req} />;
}

function Picker({ req }: { req: Req }) {
  const world = useStore((s) => (s.project as any)?.world || "Earth");
  const [q, setQ] = useState("");
  const [tab, setTab] = useState<string>("projected");
  const [inView, setInView] = useState(false);
  const [body, setBody] = useState(world);
  const [bodies, setBodies] = useState<string[]>(["Earth"]);
  const [hits, setHits] = useState<Hit[]>([]);
  const [total, setTotal] = useState(0);
  const [lists, setLists] = useState<{ favorites: Hit[]; recent: Hit[]; grid_download: boolean }>({ favorites: [], recent: [], grid_download: false });
  const [sel, setSel] = useState<string>(req.value || "");
  const [info, setInfo] = useState<any>(null);
  const [vert, setVert] = useState<string>("");
  const [verts, setVerts] = useState<Hit[]>([]);
  const [ops, setOps] = useState<any>(null);
  const [op, setOp] = useState<number>(0);
  const [loading, setLoading] = useState(false);
  const qRef = useRef<HTMLInputElement>(null);
  const close = (v: CrsChoice | null) => { setReq(null); req.resolve(v); };

  useEffect(() => {
    qRef.current?.focus();
    call<any>("crs.lists").then(setLists).catch(() => {});
    call<any>("world.list").then((w) => setBodies(w.bodies.map((b: any) => b.name))).catch(() => {});
    if (req.value) call<any>("crs.details", { code: req.value }).then((i) => { setInfo(i); setTab(i.kind === "geographic" ? "geographic" : i.kind === "vertical" ? "vertical" : i.kind === "compound" ? "compound" : "projected"); if (i.vertical && i.horizontal) { setSel(i.horizontal.code || req.value!); setVert(i.vertical.code || ""); } }).catch(() => {});
  }, []);

  // search as you type
  useEffect(() => {
    if (tab === "mine") return;
    let live = true;
    setLoading(true);
    const t = setTimeout(async () => {
      try {
        const r = await call<any>("crs.search", { q, kind: tab, body, bbox: inView ? mapBounds() : null, limit: 250 });
        if (live) { setHits(r.results); setTotal(r.total); }
      } catch (e: any) { if (live) toast(e.message); } finally { if (live) setLoading(false); }
    }, q ? 160 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [q, tab, inView, body]);

  // details of the selected system
  useEffect(() => {
    if (!sel) { setInfo(null); return; }
    call<any>("crs.details", { code: sel }).then(setInfo).catch(() => setInfo(null));
  }, [sel]);

  // vertical datums that cover the selected system's area
  useEffect(() => {
    if (!req.vertical || !info || !["projected", "geographic"].includes(info.kind) || body !== "Earth") { setVerts([]); return; }
    call<any>("crs.search", { q: "", kind: "vertical", body: "Earth", bbox: info.bounds, limit: 400 }).then((r) => {
      const pri = ["EPSG:5703", "EPSG:3855", "EPSG:5773", "EPSG:5702", "EPSG:5714", "EPSG:6360", "EPSG:8228"];
      setVerts([...r.results].sort((a: Hit, b: Hit) => (pri.indexOf(a.code) + 1 || 99) - (pri.indexOf(b.code) + 1 || 99)));
    }).catch(() => setVerts([]));
  }, [info?.code, body]);

  const [finalCode, setFinalCode] = useState(sel);
  useEffect(() => {
    if (!sel) return;
    if (!vert) { setFinalCode(sel); return; }
    call<any>("crs.compound", { horizontal: sel, vertical: vert }).then((c) => setFinalCode(c.code || c.wkt)).catch((e) => { toast(e.message); setVert(""); });
  }, [sel, vert]);

  // datum transformations from the data's system
  useEffect(() => {
    setOps(null); setOp(0);
    if (!req.source || !finalCode || req.source === finalCode) return;
    call<any>("crs.transformations", { source: req.source, target: finalCode, bbox: mapBounds() }).then(setOps).catch(() => setOps(null));
  }, [finalCode, req.source]);

  async function star(h: Hit, on: boolean) {
    setLists(await call("crs.remember", { code: h.code, name: h.name, favorite: on }));
  }
  async function use() {
    if (!finalCode) return;
    const name = info?.name + (vert ? ` + ${verts.find((v) => v.code === vert)?.name || vert}` : "");
    call("crs.remember", { code: finalCode, name }).catch(() => {});
    const o = ops?.operations?.filter((x: any) => x.available)?.[op];
    close({ code: finalCode, name, ...(o && op > 0 ? { transformation: o.pipeline, transformation_name: o.name } : {}) });
  }
  async function grids(on: boolean) {
    await call("crs.grid_download", { on });
    setLists({ ...lists, grid_download: on });
    if (req.source && finalCode) setOps(await call("crs.transformations", { source: req.source, target: finalCode, bbox: mapBounds() }));
  }
  const favs = new Set(lists.favorites.map((f) => f.code));
  const shown: Hit[] = tab === "mine" ? [...lists.favorites, ...lists.recent.filter((r) => !favs.has(r.code))] as Hit[] : hits;
  const avail = (ops?.operations || []).filter((x: any) => x.available);
  const missing = (ops?.operations || []).filter((x: any) => !x.available);

  return (
    <div className="modal" onMouseDown={(e) => { if (e.target === e.currentTarget) close(null); }} onKeyDown={(e) => { if (e.key === "Escape") close(null); }}>
      <div className="dlg crsdlg" role="dialog" aria-label={req.title || "Coordinate system"}>
        <div className="crshead">
          <h3>{req.title || "Coordinate system"}</h3>
          {req.note && <p className="note" style={{ margin: 0 }}>{req.note}</p>}
          <div className="crssearch">
            <I n="search" size={14} />
            <input ref={qRef} value={q} onChange={(e) => { setQ(e.target.value); if (tab === "mine") setTab("projected"); }} placeholder="Search by name, code, place or projection: Texas Central, 2277, UTM 14N, Albers" aria-label="Search coordinate systems" />
          </div>
          <div className="crsbar">
            <div className="seg" style={{ margin: 0 }}>{TABS.map(([k, t]) => <button key={k} type="button" aria-pressed={tab === k} onClick={() => setTab(k)}>{t}</button>)}</div>
            <span style={{ flex: 1 }} />
            <label className="chk" style={{ margin: 0 }}><input type="checkbox" checked={inView} onChange={(e) => setInView(e.target.checked)} />Covers the map view</label>
            {bodies.length > 1 && (
              <select value={body} onChange={(e) => setBody(e.target.value)} aria-label="World" className="sm">{bodies.map((b) => <option key={b}>{b}</option>)}</select>
            )}
          </div>
        </div>
        <div className="crsbody">
          <div className="crslist" role="listbox" aria-label="Coordinate systems">
            {shown.length === 0 && <p className="note" style={{ padding: 12 }}>{tab === "mine" ? "Systems you use and star show up here." : loading ? "Searching…" : "No coordinate systems match."}</p>}
            {shown.map((h) => (
              <div key={h.code} role="option" aria-selected={sel === h.code} className={`crsrow${sel === h.code ? " on" : ""}`} onClick={() => { setSel(h.code); if (!["projected", "geographic"].includes(h.kind)) setVert(""); }} onDoubleClick={() => { setSel(h.code); setTimeout(use, 50); }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <b>{h.name}</b>
                  <small>{h.code}{h.area ? ` · ${h.area}` : ""}</small>
                </div>
                <button type="button" className={`starb${favs.has(h.code) ? " on" : ""}`} aria-label={favs.has(h.code) ? `Unstar ${h.name}` : `Star ${h.name}`} onClick={(e) => { e.stopPropagation(); star(h, !favs.has(h.code)); }}>{favs.has(h.code) ? "★" : "☆"}</button>
              </div>
            ))}
            {tab !== "mine" && total > shown.length && <p className="note" style={{ padding: "6px 12px" }}>{total.toLocaleString()} systems match. Keep typing to narrow them down.</p>}
          </div>
          <div className="crsinfo">
            {!info ? <p className="note">Choose a coordinate system to see its details.</p> : (
              <>
                <h4>{info.name}</h4>
                <div className="crsmeta"><span className="ent">{info.code}</span><span className="ent gray">{info.kind}</span>{info.body && info.body !== "Earth" && <span className="ent gray">{info.body}</span>}</div>
                <AreaMap bounds={info.bounds} />
                {info.area && <p className="note areatext" style={{ marginTop: 4 }} title="Click to show all" onClick={(e) => e.currentTarget.classList.toggle("open")}>{info.area}</p>}
                <div className="kv" style={{ marginTop: 8 }}>
                  {info.method && <><span>Projection</span><span>{info.method}</span></>}
                  {info.datum && <><span>Datum</span><span>{info.datum}</span></>}
                  {info.ellipsoid && <><span>Ellipsoid</span><span>{info.ellipsoid}{info.semi_major ? ` · a = ${info.semi_major.toLocaleString()} m` : ""}</span></>}
                  {info.units?.length > 0 && <><span>Units</span><span>{info.units.join(", ")}</span></>}
                  {info.vertical && <><span>Vertical</span><span>{info.vertical.name}</span></>}
                </div>
                {info.parameters?.length > 0 && (
                  <details className="ext"><summary>Parameters</summary>
                    <div className="kv" style={{ marginTop: 6 }}>{info.parameters.map((p: any) => <Fragment key={p.name}><span>{p.name}</span><span>{+Number(p.value).toFixed(8)} {p.unit}</span></Fragment>)}</div>
                  </details>
                )}
                <details className="ext"><summary>Well-known text</summary>
                  <pre className="code" style={{ maxHeight: 160 }}>{info.wkt}</pre>
                  <button type="button" className="btn sm" onClick={() => copyText(info.wkt, "WKT copied")}>Copy WKT</button>
                </details>
                {verts.length > 0 && (
                  <label className="fl">Vertical datum (heights)
                    <select value={vert} onChange={(e) => setVert(e.target.value)}>
                      <option value="">None: horizontal only</option>
                      {verts.map((v) => <option key={v.code} value={v.code}>{v.name} · {v.code}</option>)}
                    </select>
                  </label>
                )}
              </>
            )}
          </div>
        </div>
        {req.source && finalCode && req.source !== finalCode && (
          <div className="crsops">
            <div className="grp" style={{ padding: "0 0 4px" }}>Datum transformation</div>
            {!ops ? <p className="note" style={{ margin: 0 }}>Finding transformations…</p> : avail.length === 0 && !missing.length ? <p className="note" style={{ margin: 0 }}>No datum change is needed.</p> : (
              <>
                {avail.slice(0, 6).map((o: any, i: number) => (
                  <label key={i} className="chk op"><input type="radio" name="crsop" checked={op === i} onChange={() => setOp(i)} />
                    <span>{i === 0 ? <b>Most accurate · </b> : null}{o.name}<small>{o.accuracy != null ? `About ${o.accuracy} m` : "Accuracy unknown"}{o.area ? ` · ${o.area}` : ""}</small></span>
                  </label>
                ))}
                {missing.length > 0 && (
                  <p className="note" style={{ margin: "4px 0 0" }}>
                    {missing.length} more accurate transformation{missing.length > 1 ? "s need" : " needs"} a datum grid ({[...new Set(missing.flatMap((m: any) => m.grids.map((g: any) => g.name)))].slice(0, 3).join(", ")}).
                  </p>
                )}
                <label className="chk" style={{ marginTop: 4 }}><input type="checkbox" checked={lists.grid_download} onChange={(e) => grids(e.target.checked)} />Download datum grids from cdn.proj.org when needed</label>
              </>
            )}
          </div>
        )}
        <div className="acts crsfoot">
          <span className="note" style={{ margin: 0, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{finalCode && finalCode.length < 60 ? finalCode : vert ? "Compound system" : ""}</span>
          <button type="button" className="btn" onClick={() => close(null)}>Cancel</button>
          <button type="button" className="btn pri" disabled={!finalCode} onClick={use}>Use</button>
        </div>
      </div>
    </div>
  );
}

/** Area of use on a tiny world map. */
export function AreaMap({ bounds }: { bounds: number[] | null }) {
  const rects: number[][] = [];
  if (bounds) {
    const [w, s, e, n] = bounds;
    if (w > e) { rects.push([w, s, 180, n], [-180, s, e, n]); } else rects.push([w, s, e, n]);
  }
  return (
    <svg className="areamap" viewBox="0 0 360 180" role="img" aria-label="Area of use">
      {[-120, -60, 0, 60, 120].map((x) => <line key={x} x1={x + 180} x2={x + 180} y1={0} y2={180} />)}
      {[-60, -30, 0, 30, 60].map((y) => <line key={y} y1={90 - y} y2={90 - y} x1={0} x2={360} />)}
      <path d={LAND} className="land" />
      {rects.map(([w, s, e, n], i) => <rect key={i} x={w + 180} y={90 - n} width={Math.max(1.5, e - w)} height={Math.max(1.5, n - s)} className="aou" />)}
    </svg>
  );
}

/** A field that shows the system's name and opens the picker. */
export function CrsField({ value, onChange, source, placeholder, title }: { value: string; onChange: (c: CrsChoice) => void; source?: string | null; placeholder?: string; title?: string }) {
  const [name, setName] = useState<string>("");
  useEffect(() => {
    if (!value) { setName(""); return; }
    let live = true;
    call<any>("crs.details", { code: value }).then((i) => live && setName(i.name)).catch(() => live && setName(""));
    return () => { live = false; };
  }, [value]);
  return (
    <button type="button" className="crsfield" onClick={async () => { const c = await pickCrs({ value, source, title }); if (c) onChange(c); }}>
      <I n="globe" size={14} />
      <span>{value ? <><b>{name || value}</b><small>{value.length < 40 ? value : "Custom"}</small></> : <b className="ph">{placeholder || "Choose a coordinate system"}</b>}</span>
      <I n="chev" size={12} />
    </button>
  );
}

/**
 * A drop-down with search for a coordinate system: the project's system, favourites and recently used at the top,
 * then the whole catalogue as you type (name, code or area). "More options…" opens the full picker.
 */
export function CrsSelect({ value, onChange, label = "Coordinate system", source }: { value: string; onChange: (code: string, name?: string) => void; label?: string; source?: string | null }) {
  const project = useStore((s) => s.project?.crs || "");
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [name, setName] = useState("");
  const [hits, setHits] = useState<{ code: string; name: string; area?: string; kind?: string }[]>([]);
  const [lists, setLists] = useState<{ favorites: any[]; recent: any[] } | null>(null);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!value) { setName(""); return; }
    let live = true;
    call<any>("crs.details", { code: value }).then((i) => live && setName(i.name)).catch(() => live && setName(""));
    return () => { live = false; };
  }, [value]);
  useEffect(() => { if (open && !lists) call<any>("crs.lists").then(setLists).catch(() => setLists({ favorites: [], recent: [] })); }, [open]);
  useEffect(() => {
    if (!open) return;
    const t = q.trim();
    if (!t) { setHits([]); return; }
    let live = true;
    const h = setTimeout(() => call<any>("crs.search", { q: t, kind: "", limit: 60 }).then((r) => live && setHits(r.results || [])).catch(() => live && setHits([])), 140);
    return () => { live = false; clearTimeout(h); };
  }, [q, open]);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", off);
    return () => document.removeEventListener("mousedown", off);
  }, [open]);
  const quick = useMemo(() => {
    const seen = new Set<string>(), out: { code: string; name: string; tag: string }[] = [];
    const push = (code: string, n: string, tag: string) => { if (code && !seen.has(code)) { seen.add(code); out.push({ code, name: n, tag }); } };
    if (project) push(project, project === value ? name : "", "Project");
    (lists?.favorites || []).forEach((f: any) => push(f.code, f.name, "★"));
    (lists?.recent || []).forEach((f: any) => push(f.code, f.name, "Recent"));
    push("EPSG:4326", "WGS 84 (longitude, latitude)", "");
    push("EPSG:3857", "WGS 84 / Pseudo-Mercator (web maps)", "");
    return out;
  }, [lists, project, value, name]);
  const shown = q.trim() ? hits.map((h) => ({ code: h.code, name: h.name, tag: h.kind === "geographic" ? "Geographic" : h.kind === "projected" ? "" : h.kind || "", area: h.area })) : quick.map((x) => ({ ...x, area: "" }));
  const choose = (code: string, n?: string) => {
    onChange(code, n); setName(n || ""); setOpen(false); setQ("");
    call("crs.remember", { code, name: n || "" }).catch(() => {});
  };
  const typedCode = /^(EPSG|ESRI|IAU_2015|IGNF):\d+$/i.test(q.trim()) || /^\d{4,6}$/.test(q.trim()) ? (/^\d+$/.test(q.trim()) ? `EPSG:${q.trim()}` : q.trim().toUpperCase()) : null;
  return (
    <div className="crsselect" ref={box}>
      <span className="lbl">{label}</span>
      <div className={`cbox${open ? " open" : ""}`}>
        <I n="globe" size={14} />
        <input role="combobox" aria-expanded={open} aria-label={label} placeholder={value ? `${name || value}  ·  type to search` : "Search by name, code or area"}
          value={open ? q : value ? `${name || value}${name ? `  (${value})` : ""}` : ""}
          onFocus={() => { setOpen(true); setActive(0); }} onChange={(e) => { setQ(e.target.value); setOpen(true); setActive(0); }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, shown.length - 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
            else if (e.key === "Enter") { e.preventDefault(); const h = shown[active]; if (h) choose(h.code, h.name); else if (typedCode) choose(typedCode); }
            else if (e.key === "Escape") { e.stopPropagation(); setOpen(false); setQ(""); }
          }} />
        <button type="button" className="tb sm" tabIndex={-1} aria-label="Show systems" onMouseDown={(e) => { e.preventDefault(); setOpen(!open); }}><I n="chev" size={12} /></button>
      </div>
      {open && (
        <div className="crsmenu glass" role="listbox">
          {!q.trim() && <div className="cap">Project, starred and recent</div>}
          {shown.map((h, i) => (
            <button type="button" key={h.code} role="option" aria-selected={h.code === value} className={`opt${i === active ? " act" : ""}`} onMouseEnter={() => setActive(i)} onMouseDown={(e) => { e.preventDefault(); choose(h.code, h.name); }} title={h.area || h.name}>
              <span className="chk">{h.code === value ? "✓" : ""}</span>
              <span className="nm"><b>{h.name || h.code}</b><small>{h.code}{h.tag ? ` · ${h.tag}` : ""}{h.area ? ` · ${h.area.length > 70 ? h.area.slice(0, 70) + "…" : h.area}` : ""}</small></span>
            </button>
          ))}
          {q.trim() && !shown.length && (typedCode ? <button type="button" className="opt" onMouseDown={(e) => { e.preventDefault(); choose(typedCode); }}><span className="chk" /><span className="nm"><b>Use {typedCode}</b></span></button> : <div className="cap">No systems match "{q.trim()}"</div>)}
          <button type="button" className="opt more" onMouseDown={async (e) => { e.preventDefault(); setOpen(false); const c = await pickCrs({ value, source, title: label }); if (c) choose(c.code, c.name); }}>
            <span className="chk" /><span className="nm"><b>More options…</b><small>Browse by area on a map, vertical datums, transformations</small></span>
          </button>
        </div>
      )}
    </div>
  );
}
