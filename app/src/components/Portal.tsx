// Magis Enterprise from the desktop: sign in to a portal or connect a GitHub Pages site,
// publish the map or a layer, add published content back to a map.
import { useEffect, useState } from "react";
import { call } from "../engine";
import { applyState, set, toast, useStore } from "../store";
import { mapViewState } from "../mapctl";
import { I } from "../icons";
import { Dlg } from "./Modals";

type Status = { signed_in: boolean; kind: "portal" | "github"; url: string; username: string; user: any; org: any; insecure: boolean;
  github_repo: string; pages?: string; has_site?: boolean; html_url?: string; site_app: boolean };
const ACCESS: [string, string, string][] = [
  ["private", "Only me", "Just you, and portal administrators."],
  ["org", "Organization", "Everyone signed in to the portal."],
  ["public", "Everyone", "Anyone with the link, and the GitHub Pages site."],
];
const close = () => set({ modal: null });

function usePortal() {
  const [st, setSt] = useState<Status | null>(null);
  useEffect(() => { call<Status>("portal.status").then(setSt).catch(() => setSt(null)); }, []);
  return [st, setSt] as const;
}

function SignIn({ st, onDone }: { st: Status | null; onDone: (s: Status) => void }) {
  const [url, setUrl] = useState(st?.url || "http://localhost:8790");
  const [user, setUser] = useState(st?.username || "");
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  async function go() {
    setBusy(true); setMsg("");
    try { onDone(await call<Status>("portal.sign_in", { url, username: user, password: pw })); setPw(""); }
    catch (e: any) { setMsg(e.message); } finally { setBusy(false); }
  }
  const insecure = /^http:\/\//i.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])([:/]|$)/i.test(url);
  return (
    <>
      <p className="desc">Sign in to your organization's Magis Enterprise portal. Magis remembers the address and username, never the password.</p>
      <label className="f">Portal address<input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://gis.example.org" /></label>
      <div className="g2">
        <label className="f">Username<input value={user} autoComplete="username" onChange={(e) => setUser(e.target.value)} /></label>
        <label className="f">Password<input type="password" value={pw} autoComplete="current-password" onChange={(e) => setPw(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && user && pw) go(); }} /></label>
      </div>
      {insecure && <p className="desc" style={{ color: "var(--warn, #b54708)" }}>This address isn't encrypted (http). Use https for a portal on another computer.</p>}
      {msg && <p className="desc" style={{ color: "var(--danger, #d92d20)" }}>{msg}</p>}
      <div className="acts">
        <button className="btn" type="button" onClick={close}>Cancel</button>
        <button className="btn pri" disabled={!url || !user || !pw || busy} onClick={go}>{busy ? "Signing in…" : "Sign in"}</button>
      </div>
    </>
  );
}

const TOKEN_URL = "https://github.com/settings/personal-access-tokens/new";

function GitHubConnect({ st, onDone }: { st: Status | null; onDone: (s: Status) => void }) {
  const [repo, setRepo] = useState(st?.github_repo || "");
  const [how, setHow] = useState<"paste" | "env">("paste");
  const [tok, setTok] = useState("");
  const [env, setEnv] = useState("GITHUB_TOKEN");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  async function go() {
    setBusy(true); setMsg("");
    try { onDone(await call<Status>("portal.github_connect", how === "paste" ? { repo, token: tok.trim() } : { repo, token_env: env.trim() })); setTok(""); }
    catch (e: any) { setMsg(e.message); } finally { setBusy(false); }
  }
  return (
    <>
      <p className="desc">Publish to a GitHub repository, and GitHub Pages serves it as a public site with your web maps, layers, stories and dashboards. Make an empty repository on GitHub first (any name, for example <b>gis</b>).</p>
      <label className="f">Repository<input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="owner/name or https://github.com/owner/name" /></label>
      <div className="f">GitHub token
        <div className="row" style={{ gap: 14, minHeight: 30, fontWeight: 400 }}>
          <label className="row" style={{ gap: 6, cursor: "pointer" }}><input type="radio" checked={how === "paste"} onChange={() => setHow("paste")} />Paste it (kept in memory until Magis closes)</label>
          <label className="row" style={{ gap: 6, cursor: "pointer" }}><input type="radio" checked={how === "env"} onChange={() => setHow("env")} />From an environment variable</label>
        </div>
        {how === "paste"
          ? <input type="password" autoComplete="off" spellCheck={false} value={tok} onChange={(e) => setTok(e.target.value)} placeholder="github_pat_…" onKeyDown={(e) => { if (e.key === "Enter" && repo && tok) go(); }} />
          : <input value={env} onChange={(e) => setEnv(e.target.value)} placeholder="GITHUB_TOKEN" />}
      </div>
      <details className="desc">
        <summary>How to make a token</summary>
        <ol style={{ margin: "6px 0 0 18px", padding: 0 }}>
          <li>On GitHub, open Settings, Developer settings, Fine-grained tokens, Generate new token (<a href={TOKEN_URL} target="_blank" rel="noopener noreferrer">open it</a>).</li>
          <li>Repository access: Only select repositories, and pick this repository.</li>
          <li>Permissions: Contents, Read and write. Add Pages, Read and write, so Magis can turn Pages on for you.</li>
        </ol>
      </details>
      <p className="desc"><small>Magis saves the repository name, never the token.</small></p>
      {msg && <p className="desc" style={{ color: "var(--danger, #d92d20)" }}>{msg}</p>}
      <div className="acts">
        <button className="btn" type="button" onClick={close}>Cancel</button>
        <button className="btn pri" disabled={!repo || (how === "paste" ? !tok : !env) || busy} onClick={go}>{busy ? "Connecting…" : "Connect"}</button>
      </div>
    </>
  );
}

function SetupSite({ st, onDone }: { st: Status; onDone: (s: Status) => void }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  async function go() {
    setBusy(true); setMsg("");
    try {
      const r = await call<Status & { pages_on: boolean }>("portal.github_setup", { org_name: name.trim() });
      if (!r.pages_on) toast("Turn on Pages in the repository: Settings, Pages, Deploy from a branch, " + "the main branch, folder / (root).");
      onDone(r);
    } catch (e: any) { setMsg(e.message); } finally { setBusy(false); }
  }
  return (
    <>
      <p className="desc"><b>{st.github_repo}</b> doesn't have a Magis site yet. Setting it up adds the Magis web app to the repository and turns on GitHub Pages, so the site will be at <b>{st.pages}</b>. You only do this once.</p>
      <label className="f">Site name<input value={name} onChange={(e) => setName(e.target.value)} placeholder="Your organization's name" /></label>
      {!st.site_app && <p className="desc" style={{ color: "var(--danger, #d92d20)" }}>The Magis site app isn't included with this copy of Magis.</p>}
      {msg && <p className="desc" style={{ color: "var(--danger, #d92d20)" }}>{msg}</p>}
      <div className="acts">
        <button className="btn" type="button" onClick={close}>Cancel</button>
        <button className="btn pri" disabled={busy || !st.site_app} onClick={go}>{busy ? "Setting up…" : "Set up the site"}</button>
      </div>
    </>
  );
}

/** Not signed in: choose where to publish. */
function Connect({ st, onDone, prefer }: { st: Status | null; onDone: (s: Status) => void; prefer?: "portal" | "github" }) {
  const [to, setTo] = useState<"portal" | "github">(prefer || (st?.kind === "github" ? "github" : st?.url ? "portal" : "github"));
  // signing in brings the account's name, picture and role into the profile
  const signedIn = (s: Status) => { onDone(s); if (s.signed_in) call<any>("org.get").then((org) => set({ org })).catch(() => undefined); };
  return (
    <>
      <div className="seg" style={{ margin: "0 0 10px" }}>
        <button type="button" aria-pressed={to === "github"} onClick={() => setTo("github")}>GitHub Pages</button>
        <button type="button" aria-pressed={to === "portal"} onClick={() => setTo("portal")}>Magis Enterprise portal</button>
      </div>
      {to === "github" ? <GitHubConnect st={st} onDone={signedIn} /> : <SignIn st={st} onDone={signedIn} />}
    </>
  );
}

function Who({ st, onOut }: { st: Status; onOut: () => void }) {
  return (
    <div className="row" style={{ minHeight: 40, gap: 10 }}>
      <I n="globe" />
      <span style={{ flex: 1 }}><b>{st.org || "Magis Enterprise"}</b><small>{st.user?.name} ({st.user?.role}) · {st.kind === "github" ? `${st.github_repo} on GitHub Pages` : st.url.replace(/^https?:\/\//, "")}</small></span>
      <button className="btn" type="button" onClick={async () => onOut()}>Sign out</button>
    </div>
  );
}

function AccessPick({ v, set: setV }: { v: string; set: (a: string) => void }) {
  return (
    <div className="f">Who can see it
      <div style={{ display: "grid", gap: 4 }}>
        {ACCESS.map(([k, t, d]) => (
          <label key={k} className="row" style={{ minHeight: 34, gap: 8, cursor: "pointer", fontWeight: 400 }}>
            <input type="radio" name="acc" checked={v === k} onChange={() => setV(k)} />
            <span><b>{t}</b><small>{d}</small></span>
          </label>
        ))}
      </div>
    </div>
  );
}

/** Share > Publish to Magis Enterprise. data.layer publishes one layer as a hosted layer. */
export function PublishDialog({ layer }: { layer?: string }) {
  const [st, setSt] = usePortal();
  const p = useStore((s) => s.project);
  const layers = (p?.layers || []).filter((l) => (l.kind === "vector" && l.geometry) || l.kind === "raster" || (l.kind === "tiles" && /^https?:/.test(l.source)));
  const one = layer ? p?.layers.find((l) => l.id === layer) : null;
  const [title, setTitle] = useState(one ? one.name : p?.name || "Map");
  const [summary, setSummary] = useState("");
  const [tags, setTags] = useState("");
  const [access, setAccess] = useState("org");
  const [pick, setPick] = useState<Record<string, boolean>>(() => Object.fromEntries(layers.map((l) => [l.id, true])));
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<any>(null);
  if (!st) return <Dlg title="Publish"><p className="desc">Checking…</p></Dlg>;
  if (!st.signed_in) return <Dlg title="Publish" wide><Connect st={st} onDone={setSt} /></Dlg>;
  if (st.kind === "github" && !st.has_site) return <Dlg title="Set up the GitHub Pages site" wide><SetupSite st={st} onDone={setSt} /></Dlg>;
  const gh = st.kind === "github";
  const canPublish = ["creator", "admin"].includes(st.user?.role);
  async function publish() {
    setBusy(true);
    const t = tags.split(",").map((x) => x.trim()).filter(Boolean);
    try {
      if (one) {
        const r = await call<any>("portal.publish_layer", { id: one.id, title, access, summary, tags: t });
        setDone({ link: r.link, title: r.title, note: r.updated ? "Updated the layer you published before." : "", skipped: [] });
      } else {
        const r = await call<any>("portal.publish_map", { title, access, summary, tags: t, layers: layers.filter((l) => pick[l.id]).map((l) => l.id), view: mapViewState() });
        setDone({ link: r.map.link, title: r.map.title, note: `${r.layers.length} hosted layer${r.layers.length === 1 ? "" : "s"} published or updated.`, skipped: r.skipped });
      }
    } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  }
  if (done) return (
    <Dlg title="Published">
      <p className="desc"><b>{done.title}</b> is {gh ? "published to GitHub. The public site updates in about a minute." : "on the portal."} {done.note}</p>
      {done.skipped.length > 0 && <p className="desc">Not published: {done.skipped.join("; ")}</p>}
      <label className="f">Link<input readOnly value={done.link} onFocus={(e) => e.currentTarget.select()} /></label>
      <div className="acts">
        <button className="btn" type="button" onClick={() => { navigator.clipboard?.writeText(done.link); toast("Link copied"); }}>Copy link</button>
        <button className="btn" type="button" onClick={() => call("portal.open", { link: done.link }).catch((e) => toast(e.message))}>Open in browser</button>
        <button className="btn pri" type="button" onClick={close}>Done</button>
      </div>
    </Dlg>
  );
  return (
    <Dlg title={one ? `Share ${one.name} as a hosted layer` : "Publish the map as a web map"} wide>
      <Who st={st} onOut={async () => setSt(await call<Status>("portal.sign_out"))} />
      {!canPublish ? <p className="desc">Your portal account is a Viewer. Publishing needs a Creator account: ask a portal administrator.</p> : (
        <>
          <p className="desc">{one
            ? one.kind === "raster" ? "The raster is drawn with its current symbology and published as an image layer." : `The features and their symbology go to ${gh ? "the site" : "the portal"}. Publishing again later updates the same layer.`
            : `Each layer becomes a hosted layer, and a web map draws them with the same symbology, basemap, view and bookmarks. Use it in stories and dashboards on ${gh ? "the site" : "the portal"}.`}</p>
          <div className="g2">
            <label className="f">Title<input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
            <label className="f">Tags<input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="flood, planning" /></label>
          </div>
          <label className="f">Summary<input value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="One sentence about it" /></label>
          {!one && (
            <div className="f">Layers
              <div style={{ display: "grid", gap: 2, maxHeight: 180, overflow: "auto" }}>
                {layers.map((l) => (
                  <label key={l.id} className="row" style={{ minHeight: 30, gap: 8, cursor: "pointer", fontWeight: 400 }}>
                    <input type="checkbox" checked={!!pick[l.id]} onChange={(e) => setPick({ ...pick, [l.id]: e.target.checked })} />
                    <span><b>{l.name}</b><small>{l.kind === "raster" ? "Raster, as an image" : l.kind === "tiles" ? "Tile service, as a link" : `${l.geometry} · ${l.count ?? ""} features`}</small></span>
                  </label>
                ))}
                {!layers.length && <small>No layers to publish. Add data first.</small>}
              </div>
            </div>
          )}
          {gh ? <p className="desc"><small>Everything on a GitHub Pages site is public: anyone with the address can see it.</small></p> : <AccessPick v={access} set={setAccess} />}
        </>
      )}
      <div className="acts">
        <button className="btn" type="button" onClick={close}>Cancel</button>
        {canPublish && <button className="btn pri" disabled={busy || !title || (!one && !Object.values(pick).some(Boolean))} onClick={publish}>{busy ? "Publishing…" : "Publish"}</button>}
      </div>
    </Dlg>
  );
}

/** Add data > Magis Enterprise: web maps and hosted layers from the portal. */
export function PortalAdd() {
  const [st, setSt] = usePortal();
  const [type, setType] = useState("webmap");
  const [q, setQ] = useState("");
  const [items, setItems] = useState<any[] | null>(null);
  const [busy, setBusy] = useState("");
  useEffect(() => {
    if (!st?.signed_in) return;
    const t = setTimeout(() => call<any[]>("portal.items", { type, q }).then(setItems).catch((e) => toast(e.message)), 200);
    return () => clearTimeout(t);
  }, [st?.signed_in, type, q]);
  if (!st) return <p className="desc">Checking the portal…</p>;
  if (!st.signed_in) return <Connect st={st} onDone={setSt} />;
  async function add(it: any) {
    setBusy(it.id);
    try {
      const r = await call<any>("portal.add", { item: it.id });
      applyState(r.state);
      toast(r.added.length ? `Added ${r.added.map((l: any) => l.name).join(", ")}${r.skipped.length ? `. Skipped: ${r.skipped.join("; ")}` : ""}` : r.skipped.join("; ") || "Nothing to add");
      if (r.added.length) close();
    } catch (e: any) { toast(e.message); } finally { setBusy(""); }
  }
  return (
    <>
      <Who st={st} onOut={async () => setSt(await call<Status>("portal.sign_out"))} />
      <div className="g2">
        <label className="f">Show<select value={type} onChange={(e) => setType(e.target.value)}><option value="webmap">Web maps</option><option value="layer">Hosted layers</option></select></label>
        <label className="f">Search<input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Title, tag or summary" /></label>
      </div>
      <div style={{ display: "grid", gap: 2, maxHeight: 300, overflow: "auto" }}>
        {items === null && <small>Loading…</small>}
        {items?.length === 0 && <small>Nothing here yet{q ? " for that search" : ""}.</small>}
        {items?.map((it) => (
          <button key={it.id} type="button" className="row" style={{ minHeight: 44 }} disabled={!!busy} onClick={() => add(it)}>
            <I n={it.type === "webmap" ? "mapf" : "stack"} />
            <span><b>{it.title}</b><small>{[it.owner_name, it.layer ? `${it.layer.count} ${it.layer.geometry || ""} features` : it.layers != null ? `${it.layers} layers` : "", it.summary].filter(Boolean).join(" · ")}</small></span>
            {busy === it.id && <small>Adding…</small>}
          </button>
        ))}
      </div>
      <p className="desc">{st.kind === "github" ? `From ${st.github_repo}. ` : ""}Hosted layers are copied into the project's portal folder, keeping the symbology set on the portal.</p>
    </>
  );
}

/** Profile > Magis Enterprise > Sign in. */
export function PortalSignIn({ then }: { then?: string }) {
  const [st, setSt] = usePortal();
  if (!st) return <Dlg title="Magis Enterprise"><p className="desc">Checking…</p></Dlg>;
  const done = (s: Status) => {
    setSt(s);
    if (!s.signed_in) return;
    toast(`Signed in to ${s.org || "Magis Enterprise"} as ${s.user?.name}`);
    set({ modal: null, ...(then === "team" ? { right: "team" as const } : {}), portal: s } as any);
  };
  return <Dlg title="Sign in to Magis Enterprise" wide>{st.signed_in ? <><Who st={st} onOut={async () => { const s = await call<Status>("portal.sign_out"); setSt(s); set({ portal: s } as any); }} /><div className="acts"><button className="btn pri" onClick={close}>Done</button></div></> : <>{then === "team" && <p className="desc">Teams work with your organization's Magis Enterprise portal. A GitHub Pages site can publish maps, but it has no teams.</p>}<Connect st={st} onDone={done} prefer={then === "team" ? "portal" : undefined} /></>}</Dlg>;
}

export function sharePortalLayer(id: string) { set({ modal: { kind: "publish", data: { layer: id } } }); }
