// GitHub Pages as the place the site lives: sign in with a token to edit, and publish from the portal server.
import { useState } from "react";
import { api, githubInfo, siteRepo, signInGitHub } from "../api";
import { closeModal, err, set, toast } from "../state";
import { I, Modal } from "../ui";

export const TOKEN_URL = "https://github.com/settings/personal-access-tokens/new";

function TokenSteps({ repo }: { repo?: string }) {
  return (
    <ol className="steps small">
      <li>Open <a href={TOKEN_URL} target="_blank" rel="noopener noreferrer">GitHub → Settings → Fine-grained tokens → Generate new token</a>.</li>
      <li>Under <b>Repository access</b>, choose <b>Only select repositories</b> and pick {repo ? <code>{repo}</code> : "the site's repository"}.</li>
      <li>Under <b>Permissions → Repository</b>, set <b>Contents</b> to <b>Read and write</b>{" "}(and <b>Pages</b> to <b>Read and write</b> if you want GIS Pro to turn Pages on for you).</li>
      <li>Pick an expiry, generate it, and paste it here.</li>
    </ol>
  );
}

/** Sign in to edit a GitHub Pages site: the token stays in this browser tab until it closes. */
export function GitHubSignIn() {
  const known = siteRepo();
  const [repo, setRepo] = useState(known?.repo || "");
  const [tok, setTok] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  async function go() {
    setBusy(true); setMsg("");
    try {
      const user = await signInGitHub(tok.trim(), repo.trim());
      set({ user, mode: "github", org: await api.org() });
      closeModal();
      toast(`Signed in as @${user.username}. Edits are published to ${githubInfo()!.repo}.`);
    } catch (e: any) { setMsg(e.message); } finally { setBusy(false); }
  }
  return (
    <Modal title="Sign in to edit this site" actions={<><button className="btn" onClick={closeModal}>Cancel</button><button className="btn pri" disabled={!tok || !repo || busy} onClick={go}>{busy ? "Checking…" : "Sign in"}</button></>}>
      <form onSubmit={(e) => { e.preventDefault(); go(); }}>
        <p className="mute">This site is published from a GitHub repository. People who can write to it edit here with a GitHub token; everything they publish is a commit, and the public site updates about a minute later.</p>
        <label className="f">Repository<input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="owner/name" readOnly={!!known} /></label>
        <label className="f">GitHub token<input type="password" autoComplete="off" spellCheck={false} value={tok} onChange={(e) => setTok(e.target.value)} placeholder="github_pat_…" /></label>
        {msg && <p className="error" role="alert">{msg}</p>}
        <TokenSteps repo={known?.repo} />
        <p className="mute small"><I n="lock" size={13} /> The token is kept only in this browser tab and is forgotten when you close it. It's sent to GitHub, never to the site.</p>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

/** Members, on a GitHub site: the repository's collaborators. */
export function GitHubMembers() {
  const g = githubInfo();
  return (
    <section className="card pad">
      <h3>Members</h3>
      <p>On a GitHub Pages site, the repository decides who can do what:</p>
      <div className="roles">
        <div><b>Viewer</b><small>Anyone: the site is public.</small></div>
        <div><b>Creator</b><small>Collaborators with Write access: they publish and edit their own content.</small></div>
        <div><b>Administrator</b><small>Repository admins: they also change the theme, home page and anyone's content.</small></div>
      </div>
      {g && <a className="btn" href={`${g.html_url}/settings/access`} target="_blank" rel="noopener noreferrer"><I n="users" size={16} />Manage collaborators on GitHub</a>}
    </section>
  );
}

/** The Site tab on a GitHub site. */
export function GitHubSitePanel() {
  const g = githubInfo()!;
  return (
    <section className="card pad">
      <h3>Published on GitHub Pages</h3>
      <dl className="meta"><dt>Repository</dt><dd><a href={g.html_url} target="_blank" rel="noopener noreferrer">{g.repo}</a> · branch <code>{g.branch}</code></dd><dt>Public address</dt><dd><a href={g.pages} target="_blank" rel="noopener noreferrer">{g.pages}</a></dd></dl>
      <p>Every change you make here is a commit to the repository, and GitHub Pages rebuilds the site about a minute later. Everything on the site is public{g.private ? " to anyone who can open the Pages address" : ""}.</p>
      <p className="mute small">See who changed what in the <a href={`${g.html_url}/commits/${g.branch}`} target="_blank" rel="noopener noreferrer">commit history</a>. To update the site's app to a newer GIS Pro, publish from GIS Pro desktop or run <code>npm run github</code>.</p>
    </section>
  );
}

/** On the portal server: publish the public content to a GitHub Pages repository in one go. */
export function PublishToGitHub() {
  const [repo, setRepo] = useState("");
  const [tok, setTok] = useState("");
  const [busy, setBusy] = useState(false);
  const [r, setR] = useState<any>(null);
  async function go() {
    setBusy(true); setR(null);
    try { setR(await api.publishGitHub(repo.trim(), tok.trim())); setTok(""); } catch (e) { err(e); } finally { setBusy(false); }
  }
  return (
    <section className="card pad">
      <h3><I n="globe" size={17} /> Publish to GitHub Pages</h3>
      <p>Sends everything shared with <b>Everyone (public)</b> to a GitHub repository, with the site app, in one commit, and turns on GitHub Pages if the token allows it. Run it again to update the site.</p>
      <div className="two">
        <label className="f">Repository<input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="owner/name" /></label>
        <label className="f">GitHub token<input type="password" autoComplete="off" value={tok} onChange={(e) => setTok(e.target.value)} placeholder="github_pat_…" /></label>
      </div>
      <button className="btn pri" disabled={busy || !repo || !tok} onClick={go}><I n="share" size={16} />{busy ? "Publishing…" : "Publish to GitHub"}</button>
      {r && <div className="ok"><I n="check" size={16} /><div><b>Published {r.items} item(s) to {r.repo}</b>{r.pages_on ? <>The site will be at <a href={r.pages} target="_blank" rel="noopener noreferrer">{r.pages}</a> in a minute or two.</> : <>Turn on Pages in the repository's <b>Settings → Pages</b>: <b>Deploy from a branch</b>, <code>{r.branch}</code>, folder <code>/ (root)</code>. The site will be at {r.pages}.</>}{r.warnings?.length > 0 && <ul>{r.warnings.map((w: string) => <li key={w}>{w}</li>)}</ul>}</div></div>}
      <p className="mute small">The token is used for this publish only; the portal doesn't keep it.</p>
      <TokenSteps />
    </section>
  );
}
