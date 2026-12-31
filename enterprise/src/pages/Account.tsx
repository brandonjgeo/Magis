import { useState } from "react";
import { api, githubInfo, isGitHub, ROLE_INFO, ROLE_LABEL, setToken } from "../api";
import { err, set, toast, useApp } from "../state";
import { I, ImageField } from "../ui";
import { portalUrl } from "./ItemPage";

export default function Account() {
  const user = useApp((s) => s.user)!;
  const [p, setP] = useState({ name: user.name, email: user.email || "", bio: user.bio || "", avatar: user.avatar || "" });
  const [pw, setPw] = useState({ current: "", next: "", confirm: "" });
  async function saveProfile() {
    try { const r = await api.updateProfile(p); set({ user: r.user }); toast("Profile saved"); } catch (e) { err(e); }
  }
  async function savePw() {
    if (pw.next !== pw.confirm) return toast("The new passwords don't match.");
    try { const r = await api.changePassword(pw.current, pw.next); setToken(r.token); set({ user: r.user }); setPw({ current: "", next: "", confirm: "" }); toast("Password changed. Other sign-ins were signed out."); } catch (e) { err(e); }
  }
  if (isGitHub()) {
    const g = githubInfo()!;
    return (
      <main className="page narrow">
        <h1>My account</h1>
        <section className="card pad">
          <h3>Signed in with GitHub</h3>
          <p><b>{user.name}</b> · @{user.username} · {ROLE_LABEL[user.role]}</p>
          <p className="mute">{ROLE_INFO[user.role]} Your role comes from your access to <a href={g.html_url} target="_blank" rel="noopener noreferrer">{g.repo}</a>; your name and photo come from your GitHub profile.</p>
        </section>
        <section className="card pad">
          <h3><I n="desktop" size={17} /> Publish from GIS Pro desktop</h3>
          <p className="mute">In GIS Pro desktop, choose Share, then Publish, pick GitHub Pages, and enter <code>{g.repo}</code> with a token. Web maps and layers you publish show up here.</p>
        </section>
      </main>
    );
  }
  return (
    <main className="page narrow">
      <h1>My account</h1>
      <section className="card pad">
        <h3>Profile</h3>
        <div className="two">
          <label className="f">Name<input value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} /></label>
          <label className="f">Email<input type="email" value={p.email} onChange={(e) => setP({ ...p, email: e.target.value })} /></label>
        </div>
        <label className="f">About you<textarea rows={3} value={p.bio} onChange={(e) => setP({ ...p, bio: e.target.value })} /></label>
        <ImageField label="Photo" value={p.avatar} max={400} onChange={(avatar) => setP({ ...p, avatar })} />
        <button className="btn pri" onClick={saveProfile}>Save profile</button>
      </section>
      <section className="card pad">
        <h3>Role</h3>
        <p><b>{ROLE_LABEL[user.role]}</b> · @{user.username}</p>
        <p className="mute">{ROLE_INFO[user.role]}</p>
        {user.role === "viewer" && <p className="mute small">Need to make content? Ask an administrator to make you a Creator.</p>}
      </section>
      <section className="card pad">
        <h3>Password</h3>
        <label className="f">Current password<input type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></label>
        <div className="two">
          <label className="f">New password<input type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /></label>
          <label className="f">Confirm<input type="password" autoComplete="new-password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} /></label>
        </div>
        <button className="btn" disabled={!pw.current || !pw.next} onClick={savePw}>Change password</button>
      </section>
      <section className="card pad">
        <h3><I n="desktop" size={17} /> Connect GIS Pro desktop</h3>
        <p className="mute">In GIS Pro desktop, choose Share, then Publish to GIS Pro Enterprise, and sign in with this portal address and your username. You can then publish layers and whole maps here, and add portal content to your desktop maps.</p>
        <div className="copyrow"><code>{portalUrl()}</code><button className="btn sm" onClick={() => navigator.clipboard.writeText(portalUrl()).then(() => toast("Copied"))}>Copy</button></div>
      </section>
    </main>
  );
}
