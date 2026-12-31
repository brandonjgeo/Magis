// SPDX-License-Identifier: Apache-2.0
// A small GitHub client for publishing a GIS Pro site to a repository served by GitHub Pages.
// Runs in the browser and in Node 18+ (both have fetch). Every change is one commit, made with the
// Git Data API so a web map and its layers land together. The token is only ever held in memory
// by the caller; this module never stores it.

const enc = new TextEncoder();
const isBytes = (x) => x instanceof Uint8Array;

import { assertNoSecrets } from "./secrets.mjs";
export function toBase64(data) {
  const bytes = isBytes(data) ? data : enc.encode(String(data));
  if (typeof Buffer !== "undefined") return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export class GitHubError extends Error {
  constructor(message, status = 0) { super(message); this.status = status; }
}

/** owner/name from "owner/name", a github.com URL, or a github.io Pages address. */
export function parseRepo(s) {
  const t = String(s || "").trim().replace(/\.git$/, "").replace(/\/+$/, "");
  let m = t.match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)/i);
  if (m) return `${m[1]}/${m[2]}`;
  m = t.match(/^(?:https?:\/\/)?([\w-]+)\.github\.io(?:\/([\w.-]+))?/i);
  if (m) return `${m[1]}/${m[2] || `${m[1]}.github.io`}`;
  m = t.match(/^([\w.-]+)\/([\w.-]+)$/);
  if (m) return `${m[1]}/${m[2]}`;
  throw new GitHubError("Enter the repository as owner/name, for example my-org/gis.");
}

export class GitHub {
  constructor({ repo, token, branch = "", api = "https://api.github.com", known = [] }) {
    this.known = known; // other secrets that must not be committed (the portal's AI keys)
    this.repo = parseRepo(repo);
    this.token = token;
    this.branch = branch;
    this.api = api.replace(/\/+$/, "");
  }

  async request(method, path, body, accept = "application/vnd.github+json") {
    const headers = { Accept: accept, "X-GitHub-Api-Version": "2022-11-28" };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let r;
    try { r = await fetch(this.api + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: "no-store" }); }
    catch { throw new GitHubError("Can't reach GitHub. Check the internet connection.", 0); }
    if (r.status === 204) return null;
    const text = await r.text();
    let j = null;
    try { j = text ? JSON.parse(text) : null; } catch { j = text; }
    if (!r.ok) {
      const msg = typeof j === "object" && j?.message ? j.message : `GitHub answered ${r.status}`;
      if (r.status === 401) throw new GitHubError("GitHub didn't accept the token. Check it hasn't expired, or make a new one.", 401);
      if (r.status === 403 && /rate limit/i.test(msg)) throw new GitHubError("GitHub's rate limit was reached. Wait a few minutes and try again.", 403);
      if (r.status === 403 || (r.status === 404 && method !== "GET"))
        throw new GitHubError(`The token can't write to ${this.repo}. Give it "Contents: Read and write" access to this repository.`, r.status);
      throw new GitHubError(msg, r.status);
    }
    return accept.includes("raw") ? text : j;
  }

  /** The repository, the signed-in user's permissions, and the branch to publish to. */
  async info() {
    let r;
    try { r = await this.request("GET", `/repos/${this.repo}`); }
    catch (e) { if (e.status === 404) throw new GitHubError(`No repository ${this.repo}, or the token can't see it.`, 404); throw e; }
    this.branch = this.branch || r.default_branch || "main";
    const p = r.permissions || {};
    return {
      repo: r.full_name, private: !!r.private, html_url: r.html_url, branch: this.branch, empty: r.size === 0,
      role: p.admin ? "admin" : p.maintain || p.push ? "creator" : "viewer",
      pages: `https://${r.owner.login.toLowerCase()}.github.io/${r.name.toLowerCase() === `${r.owner.login.toLowerCase()}.github.io` ? "" : r.name + "/"}`,
    };
  }

  async user() {
    const u = await this.request("GET", "/user");
    return { id: u.login, username: u.login, name: u.name || u.login, avatar: u.avatar_url || "", role: "viewer" };
  }

  /** A file's text from the branch (fresh, not the Pages cache), or null if it isn't there. */
  async read(path) {
    try {
      return await this.request("GET", `/repos/${this.repo}/contents/${encodePath(path)}?ref=${encodeURIComponent(this.branch)}`, undefined, "application/vnd.github.raw+json");
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
  }

  async readJSON(path) {
    const t = await this.read(path);
    return t == null ? null : JSON.parse(t);
  }

  /**
   * Commit files in one go. `build` returns [{path, content}|{path, delete: true}] and is called again
   * if someone else committed in the meantime, so it can re-read what it changes.
   */
  async commit(message, build, { retries = 3 } = {}) {
    for (let attempt = 0; ; attempt++) {
      let head = await this.#head();
      if (!head) { await this.#firstCommit(); head = await this.#head(); }
      const files = await build();
      if (!files.length) return { sha: head.commit, files: 0 };
      // nothing that holds a token or key goes into the repository: the token itself, or one pasted into an item
      await assertNoSecrets(files, [this.token, ...this.known]);
      const tree = [];
      for (const f of files) {
        if (f.delete) { tree.push({ path: f.path, mode: "100644", type: "blob", sha: null }); continue; }
        const b = await this.request("POST", `/repos/${this.repo}/git/blobs`, { content: toBase64(f.content), encoding: "base64" });
        tree.push({ path: f.path, mode: "100644", type: "blob", sha: b.sha });
      }
      const t = await this.request("POST", `/repos/${this.repo}/git/trees`, { base_tree: head.tree, tree });
      const c = await this.request("POST", `/repos/${this.repo}/git/commits`, { message, tree: t.sha, parents: [head.commit] });
      try {
        await this.request("PATCH", `/repos/${this.repo}/git/refs/heads/${encodeURIComponent(this.branch)}`, { sha: c.sha, force: false });
        return { sha: c.sha, files: files.length };
      } catch (e) {
        if (e.status === 422 && attempt < retries) continue; // the branch moved: rebuild on the new head
        throw e;
      }
    }
  }

  async #head() {
    try {
      const ref = await this.request("GET", `/repos/${this.repo}/git/ref/heads/${encodeURIComponent(this.branch)}`);
      const c = await this.request("GET", `/repos/${this.repo}/git/commits/${ref.object.sha}`);
      return { commit: ref.object.sha, tree: c.tree.sha };
    } catch (e) {
      if (e.status === 404 || e.status === 409) return null;
      throw e;
    }
  }

  /** The Git Data API can't write to an empty repository, so start it with a README. */
  async #firstCommit() {
    await this.request("PUT", `/repos/${this.repo}/contents/README.md`, {
      message: "Start the GIS Pro site", branch: this.branch,
      content: toBase64("# GIS Pro site\n\nMaps, stories and dashboards published with GIS Pro, served by GitHub Pages.\n"),
    });
  }

  /** Turn on GitHub Pages from the branch root. False if the token isn't allowed to (the owner can do it in Settings). */
  async enablePages() {
    try {
      await this.request("POST", `/repos/${this.repo}/pages`, { source: { branch: this.branch, path: "/" } });
      return true;
    } catch (e) {
      if (e.status === 409) return true; // already on
      return false;
    }
  }
}

const encodePath = (p) => p.split("/").map(encodeURIComponent).join("/");
