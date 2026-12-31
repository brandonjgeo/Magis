import { useEffect, useState, lazy, Suspense } from "react";
import { api, connect, fileUrl, setToken, can, ROLE_LABEL, isStatic, isGitHub, githubInfo, siteRepo } from "./api";
import { GitHubSignIn } from "./pages/GitHub";
import { applyTheme, PRESETS } from "./theme";
import { get, set, useApp, err, toast, openModal, closeModal } from "./state";
import { go, href, useRoute } from "./router";
import { I, Modal, Spinner, Toast } from "./ui";
import { CreateMenu, NewLayerDialog } from "./pages/Create";
import Home from "./pages/Home";
import Browse from "./pages/Browse";
import ItemPage from "./pages/ItemPage";
import Account from "./pages/Account";
import Teams from "./pages/Teams";

const Org = lazy(() => import("./pages/Org"));
const WebMapApp = lazy(() => import("./apps/WebMapApp"));
const StoryApp = lazy(() => import("./apps/StoryApp"));
const DashboardApp = lazy(() => import("./apps/DashboardApp"));
const PortfolioApp = lazy(() => import("./apps/PortfolioApp"));
const LayerApp = lazy(() => import("./apps/LayerApp"));
const FieldApp = lazy(() => import("./apps/FieldApp"));

const DARK_KEY = "magis.enterprise.dark";

async function boot() {
  try {
    const h = await connect();
    const [org, user] = await Promise.all([api.org(), api.me().catch(() => null)]);
    set({ ready: true, mode: h.mode, setup: !!h.setup, org, user, dark: localStorage.getItem(DARK_KEY) === "1" });
  } catch (e: any) {
    set({ ready: true, mode: "offline", error: e.message });
  }
}

export async function signOut() {
  await api.logout();
  setToken(null);
  set({ user: null });
  go("/");
  toast("Signed out");
}

export function toggleDark() {
  const d = !get().dark;
  localStorage.setItem(DARK_KEY, d ? "1" : "0");
  set({ dark: d });
}

export default function App() {
  const s = useApp((x) => x);
  const r = useRoute();
  useEffect(() => { boot(); }, []);
  useEffect(() => { if (s.org) applyTheme({ ...PRESETS.harbor, ...s.org.theme } as any, s.dark); }, [s.org, s.dark]);
  useEffect(() => { if (s.org) document.title = s.org.name; }, [s.org?.name]);

  if (!s.ready) return <div className="boot"><Spinner label="Opening the portal…" /></div>;
  if (s.mode === "offline") return <Offline msg={s.error} />;
  if (s.setup && !s.user) return <Setup />;
  if (s.user?.must_change_password) return <ForcedPassword />;

  // full-screen apps have their own header
  const full = (["map", "story", "dashboard", "portfolio", "field"].includes(r.page) && r.id) || (r.page === "new" && r.id === "map");
  return (
    <>
      {!full && <Header />}
      <Suspense fallback={<div className="boot"><Spinner /></div>}>
        <Page />
      </Suspense>
      {s.modal?.kind === "signin" && (isStatic() || isGitHub() ? <GitHubSignIn /> : <SignIn />)}
      {s.modal?.kind === "newlayer" && <NewLayerDialog />}
      <Toast />
    </>
  );
}

function Page() {
  const r = useRoute();
  const user = useApp((s) => s.user);
  switch (r.page) {
    case "home": return <Home />;
    case "gallery": return <Browse scope="gallery" />;
    case "content": return user ? <Browse scope="content" /> : <NeedSignIn />;
    case "item": return <ItemPage id={r.id!} />;
    case "account": return user ? <Account /> : <NeedSignIn />;
    case "teams": return user && !isStatic() && !isGitHub() ? <Teams id={r.id} /> : <NeedSignIn />;
    case "org": return can.admin(user) ? <Org tab={r.id} /> : <NeedSignIn admin />;
    case "map": return <WebMapApp id={r.id!} edit={r.sub === "edit"} />;
    case "new": return r.id === "map" ? <WebMapApp id="" edit /> : <Home />;
    case "story": return <StoryApp id={r.id!} edit={r.sub === "edit"} />;
    case "dashboard": return <DashboardApp id={r.id!} edit={r.sub === "edit"} />;
    case "portfolio": return <PortfolioApp id={r.id!} edit={r.sub === "edit"} />;
    case "layer": return <LayerApp id={r.id!} />;
    case "field": return <FieldApp id={r.id!} edit={r.sub === "edit"} />;
    case "signin": return <NeedSignIn />;
    default: return <Home />;
  }
}

export function Brand() {
  const org = useApp((s) => s.org)!;
  return (
    <a className="brand" href={href("/")}>
      {org.show_logo !== false && (org.logo ? <img src={fileUrl(org.logo)} alt="" /> : <span className="mark"><I n="globe" size={18} /></span>)}
      <span>{org.name}</span>
    </a>
  );
}

function Header() {
  const user = useApp((s) => s.user);
  const dark = useApp((s) => s.dark);
  const r = useRoute();
  const [menu, setMenu] = useState(false);
  const [mnav, setMnav] = useState(false);
  useEffect(() => setMnav(false), [r.page, r.id]);
  const nav: [string, string, boolean, string][] = [["/", "Home", true, "home"], ["/gallery", "Gallery", true, "gallery"], ["/content", "Content", !!user, "layer"], ["/teams", "Teams", !!user && !isStatic() && !isGitHub(), "team"], ["/org", "Organization", can.admin(user), "gear"]];
  const active = (p: string) => (p === "/" ? r.page === "home" : "/" + r.page === p);
  useEffect(() => {
    const c = () => { setMenu(false); setMnav(false); };
    window.addEventListener("click", c);
    return () => window.removeEventListener("click", c);
  }, []);
  return (
    <header className="top">
      <button className="icon hdr navbtn" aria-label="Menu" aria-expanded={mnav} onClick={(e) => { e.stopPropagation(); setMnav(!mnav); }}><I n={mnav ? "x" : "menu"} /></button>
      {mnav && <nav className="mnav" aria-label="Main" onClick={(e) => e.stopPropagation()}>{nav.filter((n) => n[2]).map(([p, t, , ic]) => <a key={p} href={href(p)} className={active(p) ? "on" : ""}><I n={ic} size={18} />{t}</a>)}</nav>}
      <Brand />
      <nav aria-label="Main">{nav.filter((n) => n[2]).map(([p, t]) => <a key={p} href={href(p)} className={active(p) ? "on" : ""} aria-current={active(p) ? "page" : undefined}>{t}</a>)}</nav>
      <div className="grow" />
      {isStatic() && <span className="ro" title={siteRepo() ? "A public site on GitHub Pages. Sign in with GitHub to edit it." : "This copy of the portal is read-only. Content is edited on the portal server."}><I n="globe" size={14} />Public site</span>}
      {isGitHub() && <a className="ro" href={githubInfo()!.html_url} target="_blank" rel="noopener noreferrer" title="Edits are commits to this repository"><I n="globe" size={14} />{githubInfo()!.repo}</a>}
      {can.create(user) && <CreateMenu />}
      <button className="icon hdr" title={dark ? "Light mode" : "Dark mode"} aria-label="Toggle dark mode" onClick={toggleDark}><I n={dark ? "sun" : "moon"} /></button>
      {user ? (
        <div className="menuwrap" onClick={(e) => e.stopPropagation()}>
          <button className="avatar" aria-label="Account menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>
            {user.avatar ? <img src={fileUrl(user.avatar)} alt="" /> : initials(user.name)}
          </button>
          {menu && (
            <div className="menu right" role="menu">
              <div className="mhead"><b>{user.name}</b><small>@{user.username} · {ROLE_LABEL[user.role]}{isGitHub() ? " · GitHub" : ""}</small></div>
              <a role="menuitem" href={href("/account")} onClick={() => setMenu(false)}><I n="user" />My account</a>
              <a role="menuitem" href={href("/content")} onClick={() => setMenu(false)}><I n="layer" />My content</a>
              {can.admin(user) && <a role="menuitem" href={href("/org")} onClick={() => setMenu(false)}><I n="gear" />Organization settings</a>}
              <button role="menuitem" onClick={() => { setMenu(false); signOut(); }}><I n="logout" />Sign out</button>
            </div>
          )}
        </div>
      ) : (!isStatic() || siteRepo()) && <button className="btn pri sm" onClick={() => openModal("signin")}>{isStatic() ? "Sign in to edit" : "Sign in"}</button>}
    </header>
  );
}

export const initials = (n: string) => n.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();

function NeedSignIn({ admin }: { admin?: boolean }) {
  const user = useApp((s) => s.user);
  return (
    <main className="page narrow center">
      <I n="lock" size={34} />
      <h1>{admin && user ? "Administrators only" : "Sign in to continue"}</h1>
      <p className="mute">{admin && user ? "This page is for organization administrators." : isStatic() ? (siteRepo() ? "Sign in with a GitHub token that can write to this site's repository." : "This is the public copy of the portal. Signing in and editing happen on the portal server.") : "This page needs a portal account."}</p>
      {!user && (!isStatic() || siteRepo()) && <button className="btn pri" onClick={() => openModal("signin")}>Sign in</button>}
    </main>
  );
}

function SignIn() {
  const [u, setU] = useState("");
  const [p, setP] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  async function go_() {
    setBusy(true); setMsg("");
    try {
      const r = await api.login(u, p);
      setToken(r.token);
      set({ user: r.user });
      closeModal();
      toast(`Welcome back, ${r.user.name.split(" ")[0]}`);
    } catch (e: any) { setMsg(e.message); } finally { setBusy(false); }
  }
  const org = get().org!;
  return (
    <Modal title={`Sign in to ${org.name}`} actions={<><button className="btn" onClick={closeModal}>Cancel</button><button className="btn pri" disabled={!u || !p || busy} onClick={go_}>{busy ? "Signing in…" : "Sign in"}</button></>}>
      <form onSubmit={(e) => { e.preventDefault(); go_(); }}>
        <label className="f">Username<input autoFocus autoComplete="username" value={u} onChange={(e) => setU(e.target.value)} /></label>
        <label className="f">Password<input type="password" autoComplete="current-password" value={p} onChange={(e) => setP(e.target.value)} /></label>
        {msg && <p className="error" role="alert">{msg}</p>}
        <p className="mute small">Accounts are made by an administrator. Ask yours if you need one or forgot your password.</p>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

function Setup() {
  const [f, setF] = useState({ org_name: "", name: "", username: "", password: "", confirm: "" });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const up = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  async function go_() {
    if (f.password !== f.confirm) return setMsg("The passwords don't match.");
    setBusy(true); setMsg("");
    try {
      const r = await api.setup({ org_name: f.org_name, name: f.name, username: f.username, password: f.password });
      setToken(r.token);
      set({ user: r.user, setup: false, org: await api.org() });
      go("/org");
      toast("Your portal is ready. Next: add members and pick a theme.");
    } catch (e: any) { setMsg(e.message); } finally { setBusy(false); }
  }
  return (
    <main className="setup">
      <form className="setupcard" onSubmit={(e) => { e.preventDefault(); go_(); }}>
        <span className="mark big"><I n="globe" size={28} /></span>
        <h1>Set up Magis Enterprise</h1>
        <p className="mute">Name your organization and create the first administrator. You can add viewers, creators and more administrators next.</p>
        <label className="f">Organization name<input autoFocus placeholder="Your organization's name" value={f.org_name} onChange={up("org_name")} /></label>
        <label className="f">Your name<input autoComplete="name" value={f.name} onChange={up("name")} /></label>
        <label className="f">Username<input autoComplete="username" placeholder="letters, numbers, dots or dashes" value={f.username} onChange={up("username")} /></label>
        <div className="two">
          <label className="f">Password<input type="password" autoComplete="new-password" value={f.password} onChange={up("password")} /></label>
          <label className="f">Confirm password<input type="password" autoComplete="new-password" value={f.confirm} onChange={up("confirm")} /></label>
        </div>
        <p className="mute small">At least 8 characters. Passwords are stored only as salted scrypt hashes.</p>
        {msg && <p className="error" role="alert">{msg}</p>}
        <button className="btn pri wide" disabled={busy || !f.username || !f.password || !f.name}>{busy ? "Creating…" : "Create the portal"}</button>
      </form>
    </main>
  );
}

function ForcedPassword() {
  const user = useApp((s) => s.user)!;
  const [cur, setCur] = useState("");
  const [p1, setP1] = useState("");
  const [p2, setP2] = useState("");
  const [msg, setMsg] = useState("");
  async function save() {
    if (p1 !== p2) return setMsg("The new passwords don't match.");
    try {
      const r = await api.changePassword(cur, p1);
      setToken(r.token);
      set({ user: r.user });
      toast("Password changed");
    } catch (e: any) { setMsg(e.message); }
  }
  return (
    <main className="setup">
      <form className="setupcard" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <span className="mark big"><I n="lock" size={26} /></span>
        <h1>Choose a new password</h1>
        <p className="mute">Hi {user.name}. An administrator set a temporary password for your account. Pick your own to continue.</p>
        <label className="f">Temporary password<input type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} /></label>
        <label className="f">New password<input type="password" autoComplete="new-password" value={p1} onChange={(e) => setP1(e.target.value)} /></label>
        <label className="f">Confirm new password<input type="password" autoComplete="new-password" value={p2} onChange={(e) => setP2(e.target.value)} /></label>
        {msg && <p className="error" role="alert">{msg}</p>}
        <button className="btn pri wide" disabled={!cur || !p1}>Save and continue</button>
        <button type="button" className="btn ghost wide" onClick={signOut}>Sign out</button>
      </form>
    </main>
  );
}

function Offline({ msg }: { msg: string | null }) {
  return (
    <main className="setup">
      <div className="setupcard">
        <span className="mark big"><I n="cloud" size={26} /></span>
        <h1>The portal isn't reachable</h1>
        <p className="mute">{msg}</p>
        <pre className="code">cd enterprise{"\n"}npm run serve</pre>
        <button className="btn pri wide" onClick={() => location.reload()}>Try again</button>
      </div>
    </main>
  );
}

export { err };
