// One client for the three ways the portal runs:
//   server mode  the Node portal server answers /api (sign-in, editing, users)
//   static mode  a GitHub Pages (or any static host) site: site/site.json plus files, read-only
//   github mode  the same site, signed in with a GitHub token: edits are commits to the repository
import { GitHub } from "../shared/github.mjs";
import { GitHubSite, summarize, newId } from "../shared/site.mjs";
export type Role = "viewer" | "creator" | "admin";
export type ItemType = "webmap" | "story" | "dashboard" | "portfolio" | "field" | "layer" | "project";
export type Access = "private" | "org" | "public";
export type User = {
  id: string; username: string; name: string; email?: string; role: Role; disabled?: boolean; bio?: string; avatar?: string;
  must_change_password?: boolean; created?: string; last_login?: string | null; tags?: string[];
};
export type Field = { name: string; type: string };
export type Item = {
  id: string; type: ItemType; title: string; summary: string; description: string; tags: string[]; thumbnail: string;
  access: Access; owner: string; owner_name: string; owner_username?: string | null; created: string; modified: string; views: number;
  source?: any; data?: any; can_edit?: boolean; can_manage?: boolean;
  layer?: { kind?: string; geometry?: string | null; count?: number; bounds?: number[] | null };
  teams?: string[]; team_names?: string[];
  /** A field app: the layer it collects into, how many questions and submissions. */
  field?: { layer: string | null; questions: number; submissions: number };
  /** A GIS Pro project worked on together: the newest version and who is editing it. */
  project?: { version: number; versions: number; saved_by: string | null; saved: string | null; note: string; size: number;
    contents?: { files: number; unpacked: number; top: { name: string; files: number; size: number; folder: boolean }[] } | null; layers: number | null;
    editing: { uid: string; name: string; since: string; heartbeat: string; stale: boolean; client?: string; took_over?: string } | null };
};
/** Where the public site is published (no keys: those are never saved). */
export type Hosting = { target: "github" | "s3" | "azure" | "folder" | "server"; trust_proxy?: boolean;
  github?: { repo: string; branch: string }; s3?: { bucket: string; region: string; endpoint: string; prefix: string; distribution: string; site_url: string };
  azure?: { account_url: string; prefix: string; site_url: string }; folder?: { out: string };
  last?: { target: string; to: string; site?: string | null; items: number; at: string } };
export type AIFeature = "describe" | "write" | "ask" | "field";
export type AIProvider = { kind: "anthropic" | "openai" | "bedrock"; label: string; by: string; group: "cloud" | "local"; base_url?: string; region?: string; auth?: string; key_env?: string; key_url?: string; key_hint?: string; model?: string; model_label?: string; fields?: string[]; help?: string };
export type AISettings = { enabled: boolean; provider: string; model: string; base_url: string; region: string; features: Record<AIFeature, boolean>;
  key: "env" | "memory" | "saved" | "none" | "test" | "aws" | "keyless"; keys?: Record<string, string>; kept_as?: string; missing?: string; models?: [string, string, string][]; providers?: Record<string, AIProvider>; all_features?: Record<AIFeature, string>; platform?: string };
export type Team = { id: string; name: string; description: string; owner: string; owner_name: string; created: string; items: number;
  members: { id: string; username: string; name: string; role: Role; avatar?: string }[] };
export type Org = {
  name: string; tagline: string; logo: string; show_logo?: boolean; member_tags?: string[];
  /** AI: whether an administrator turned it on, whether a key is set up, and which parts are on (never the key). */
  ai?: { enabled: boolean; ready: boolean; features: Record<AIFeature, boolean> };
  theme: { preset: string; brand: string; accent: string; header: string; header_text: string; bg: string; surface: string; text: string; radius: number; font: string; mode: "light" | "dark" | "auto" };
  home: { title: string; subtitle: string; banner: string; featured: string[]; show_recent: boolean; show_public_gallery: boolean; sections?: HomeSection[] | null };
  settings: { anonymous_access: boolean; default_access: Access; allow_public: boolean; username_pattern?: string; username_code?: string; enforce_username_pattern?: boolean };
};
/** One block of the home page, in order. */
export type HomeSection = { id: string; type: "hero" | "apps" | "featured" | "recent" | "type" | "field" | "text" | "links" | "stats"; hidden?: boolean; title?: string; [k: string]: any };
export type Health = { ok: boolean; mode: "server" | "static" | "github"; setup?: boolean; version?: string };
export type GitHubInfo = { repo: string; branch: string; private: boolean; html_url: string; pages: string; role: Role };

const TOKEN_KEY = "gispro.enterprise.token";
let mode: "server" | "static" | "github" | "offline" = "server";
let site: any = null;
let token: string | null = localStorage.getItem(TOKEN_KEY);

export class ApiError extends Error { constructor(msg: string, public status = 0) { super(msg); } }
export const isStatic = () => mode === "static";
export const isGitHub = () => mode === "github";
/** The repository this site is published from, if it was published to GitHub. */
export const siteRepo = (): { repo: string; branch: string } | null => site?.github?.repo ? site.github : null;
export const githubInfo = () => ghInfo;

// GitHub sign-in: the token stays in this tab's session storage (gone when the tab closes), never in the repository.
const GH_KEY = "gispro.github.session";
let gh: any = null, ghSite: any = null, ghUser: User | null = null, ghInfo: GitHubInfo | null = null;
export const getMode = () => mode;
export function setToken(t: string | null) {
  token = t;
  if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY);
}

const READ_ONLY = "This is a read-only copy of the portal. Sign in to the portal server to make changes.";

async function req<T = any>(method: string, path: string, body?: any, raw?: { type: string; data: Blob }): Promise<T> {
  if (mode === "static" && method !== "GET") throw new ApiError(READ_ONLY, 405);
  if (mode === "github") {
    try { return await ghReq(method, path, body, raw); }
    catch (e: any) { throw e instanceof ApiError ? e : new ApiError(e.message || String(e), e.status || 0); }
  }
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload: BodyInit | undefined;
  if (raw) { headers["Content-Type"] = raw.type; payload = raw.data; }
  else if (body !== undefined) { headers["Content-Type"] = "application/json"; payload = JSON.stringify(body); }
  let r: Response;
  try { r = await fetch(`api/${path}`, { method, headers, body: payload }); }
  catch { throw new ApiError("Can't reach the portal server. Check that it's running.", 0); }
  const text = await r.text();
  let j: any = null;
  try { j = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!r.ok) {
    if (r.status === 401 && token && path !== "auth/login") setToken(null);
    throw new ApiError(j?.error || `The portal answered ${r.status}.`, r.status);
  }
  return j as T;
}

async function getJSON(url: string) {
  const r = await fetch(url, { cache: "no-cache" });
  if (!r.ok) throw new ApiError(r.status === 404 ? "That item isn't on this site." : `Couldn't load ${url}`, r.status);
  return r.json();
}

/** Work out which mode we're in: a portal server, or a static copy. */
export async function connect(): Promise<Health> {
  const exported = document.querySelector('meta[name="gispro-mode"]')?.getAttribute("content") === "static";
  if (!exported) try {
    const r = await fetch("api/health", { cache: "no-store" });
    if (r.ok && (r.headers.get("content-type") || "").includes("json")) { mode = "server"; return await r.json(); }
  } catch { /* no server */ }
  try {
    site = await getJSON("site/site.json");
    mode = "static";
    setToken(null);
    const saved = JSON.parse(sessionStorage.getItem(GH_KEY) || "null");
    if (saved?.token) {
      try { await signInGitHub(saved.token, saved.repo); return { ok: true, mode: "github" }; }
      catch { sessionStorage.removeItem(GH_KEY); }
    }
    return { ok: true, mode: "static" };
  } catch {
    mode = "offline";
    throw new ApiError("Can't reach the portal server, and this folder has no exported site. Start it with npm start.");
  }
}

/** Uploaded files live under api/files/ on the server and site/files/ in a static copy. */
export function fileUrl(u?: string | null): string {
  if (!u) return "";
  if (u.startsWith("api/files/")) {
    // just-published images reach Pages after its next build, so read them from the repository meanwhile
    if (mode === "github" && ghInfo && !ghInfo.private && !testGitHubApi()) return `https://raw.githubusercontent.com/${ghInfo.repo}/${ghInfo.branch}/site/files/${u.slice(10)}`;
    if (mode === "static" || mode === "github") return "site/files/" + u.slice(10);
  }
  return u;
}

/** For local testing only: a GitHub API stand-in, used when both this page and it are on this computer. */
function testGitHubApi(): string | undefined {
  const o = localStorage.getItem("gispro.github.api");
  const local = (h: string) => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(h);
  try { if (o && local(location.hostname) && local(new URL(o).hostname)) return o; } catch { /* ignore */ }
  return undefined;
}

/** Sign in to edit a GitHub Pages site with a fine-grained token that can write to its repository. */
export async function signInGitHub(token: string, repo?: string) {
  const r = repo || site?.github?.repo;
  if (!r) throw new ApiError("Enter the repository this site is published from (owner/name).");
  const g = new GitHub({ repo: r, token, branch: site?.github?.branch || "", api: testGitHubApi() });
  const info = await g.info();
  if (info.role === "viewer") throw new ApiError(`This token can read ${info.repo} but not change it. Give it "Contents: Read and write" access.`, 403);
  const u = await g.user();
  gh = g; ghInfo = info as GitHubInfo; ghUser = { ...u, role: info.role as Role };
  ghSite = new GitHubSite(g, ghUser);
  const fresh = await ghSite.load();
  if (fresh) site = fresh;
  else site = { ...site, github: { repo: info.repo, branch: info.branch } };
  mode = "github";
  layerCache.clear();
  sessionStorage.setItem(GH_KEY, JSON.stringify({ token, repo: info.repo }));
  return ghUser;
}

export function signOutGitHub() {
  sessionStorage.removeItem(GH_KEY);
  gh = ghSite = ghUser = ghInfo = null;
  mode = "static";
  layerCache.clear();
}

const NOT_ON_GITHUB = "On a GitHub Pages site, the members are the repository's collaborators: manage them on GitHub, under the repository's Settings > Collaborators.";
const canEditItem = (it: any) => !!ghUser && (ghUser.role === "admin" || it.owner === ghUser.id);
const plainItem = (it: any) => { const { can_edit, can_manage, layer, layers, ...rest } = it; return rest; };

/** The portal API, answered from the repository. */
async function ghReq(method: string, path: string, body?: any, raw?: { type: string; data: Blob }): Promise<any> {
  const [p, qs] = path.split("?");
  const q = Object.fromEntries(new URLSearchParams(qs || ""));
  const parts = p.split("/");
  const readItem = async (id: string) => {
    const it = await gh.readJSON(`site/items/${id}.json`);
    if (!it) throw new ApiError("That item isn't on this site.", 404);
    return it;
  };
  const out = (it: any) => ({ ...summarize(it), data: it.data, can_edit: canEditItem(it), can_manage: canEditItem(it) });
  const need = (it: any) => { if (!canEditItem(it)) throw new ApiError("Only the item's owner or a repository admin can change it.", 403); };
  if (p === "auth/me") return { user: ghUser };
  if (p === "auth/logout") { signOutGitHub(); return null; }
  if (p === "org" && method === "GET") return site.org;
  if (p === "org") { if (ghUser?.role !== "admin") throw new ApiError("Only repository admins change the site's settings.", 403); return ghSite.setOrg(body); }
  if (p === "users" && method === "GET") return site.people || [];
  if (p === "activity") return [];
  if (p === "stats") {
    const items: any[] = site.items || [];
    const by = (k: string) => items.filter((i) => i.type === k).length;
    return { users: (site.people || []).length, items: items.length, views: 0, public: items.length,
      by_type: { webmap: by("webmap"), story: by("story"), dashboard: by("dashboard"), portfolio: by("portfolio"), layer: by("layer") },
      by_role: { admin: 0, creator: (site.people || []).length, viewer: 0 } };
  }
  if (p === "uploads") return { url: await ghSite.upload(new Uint8Array(await raw!.data.arrayBuffer()), raw!.type) };
  if (p === "items" && method === "GET") return filterItems(site.items || [], { ...q, owner: q.mine ? ghUser?.id : q.owner });
  if (p === "items" && method === "POST") {
    const { geojson, ...b } = body || {};
    const it = geojson ? await ghSite.saveLayer(b, geojson) : await ghSite.saveItem(b);
    return out(it);
  }
  if (parts[0] === "items" && parts[1]) {
    const id = parts[1], sub = parts[2];
    if (!sub && method === "GET") return out(await readItem(id));
    if (!sub && (method === "PUT" || method === "PATCH")) {
      const cur = await readItem(id); need(cur);
      const { id: _i, owner, created, ...patch } = body || {};
      return out(await ghSite.saveItem({ ...plainItem(cur), ...patch }));
    }
    if (!sub && method === "DELETE") { need(await readItem(id)); await ghSite.deleteItem(id); return { ok: true }; }
    if (sub === "data" && method === "GET") {
      const fc = await gh.readJSON(`site/layers/${id}.geojson`);
      if (!fc) throw new ApiError("This layer has no features yet.", 404);
      return fc;
    }
    if (sub === "data" && method === "PUT") { const cur = await readItem(id); need(cur); return out(await ghSite.saveLayer(plainItem(cur), body)); }
    if (sub === "copy") {
      const cur = await readItem(id);
      const { id: _i, owner, owner_name, owner_username, created, modified, views, ...rest } = plainItem(cur);
      const copy = { ...rest, title: body?.title || `${cur.title} (copy)` };
      if (cur.type === "layer") {
        const fc = await gh.readJSON(`site/layers/${id}.geojson`);
        return out(await ghSite.saveLayer({ ...copy, id: newId() }, fc || { type: "FeatureCollection", features: [] }));
      }
      return out(await ghSite.saveItem(copy));
    }
    if (sub === "dependents") return [];
  }
  throw new ApiError(NOT_ON_GITHUB, 405);
}

const filterItems = (items: Item[], o: Record<string, any>) => {
  let out = items;
  if (o.type) out = out.filter((i) => i.type === o.type);
  if (o.owner) out = out.filter((i) => i.owner === o.owner);
  if (o.q) { const k = String(o.q).toLowerCase(); out = out.filter((i) => [i.title, i.summary, ...(i.tags || [])].join(" ").toLowerCase().includes(k)); }
  if (o.sort === "title") out = [...out].sort((a, b) => a.title.localeCompare(b.title));
  else if (o.sort === "views") out = [...out].sort((a, b) => (b.views || 0) - (a.views || 0));
  else out = [...out].sort((a, b) => (b.modified || "").localeCompare(a.modified || ""));
  return out;
};

const layerCache = new Map<string, Promise<any>>();

export const api = {
  // ------------------------------------------------------------ session
  setup: (b: { username: string; password: string; name: string; org_name?: string }) => req<{ token: string; user: User }>("POST", "setup", b),
  login: (username: string, password: string) => req<{ token: string; user: User }>("POST", "auth/login", { username, password, client: "web" }),
  logout: () => (mode === "server" ? req("POST", "auth/logout").catch(() => null) : mode === "github" ? (signOutGitHub(), Promise.resolve(null)) : Promise.resolve(null)),
  me: async (): Promise<User | null> => (mode === "github" ? ghUser : mode === "server" && token ? (await req<{ user: User | null }>("GET", "auth/me")).user : null),
  changePassword: (current: string, password: string) => req<{ token: string; user: User }>("POST", "auth/password", { current, password }),
  updateProfile: (p: Partial<User>) => req<{ user: User }>("PATCH", "auth/profile", p),

  // ------------------------------------------------------------ organization
  org: async (): Promise<Org> => (mode === "static" || mode === "github" ? site.org : req("GET", "org")),
  setOrg: (patch: any) => req<Org>("PUT", "org", patch),
  activity: (all = false) => req<any[]>("GET", all ? "activity?limit=all" : "activity"),
  setMemberTags: (tags: string[], renames: Record<string, string> = {}) => req<{ tags: string[]; org: Org }>("PUT", "users/tags", { tags, renames }),
  stats: () => req<any>("GET", "stats"),
  publishGitHub: (repo: string, token: string) => req<{ repo: string; branch: string; pages: string; pages_on: boolean; items: number; warnings: string[] }>("POST", "publish-github", { repo, token }),
  ai: <T = any>(task: string, body: Record<string, any>) => req<{ result: T }>("POST", "ai", { task, ...body }).then((r) => r.result),
  aiSettings: () => req<AISettings>("GET", "ai/settings"),
  setAiSettings: (s: Partial<AISettings>) => req<AISettings>("PUT", "ai/settings", s),
  setAiKey: (key: string, remember: boolean, provider?: string) => req<AISettings>("PUT", "ai/key", { key, remember, provider }),
  clearAiKey: (provider?: string) => req<AISettings>("DELETE", "ai/key" + (provider ? `?provider=${encodeURIComponent(provider)}` : "")),
  aiModels: (s: Partial<AISettings>) => req<{ models: string[] }>("POST", "ai/models", s).then((r) => r.models),
  testAi: () => req<{ ok: boolean; text: string }>("POST", "ai/test", {}),
  hosting: () => req<Hosting>("GET", "hosting"),
  setHosting: (h: Partial<Hosting>) => req<Hosting>("PUT", "hosting", h),
  publishCloud: (to: Record<string, string>) => req<{ to: string; site: string | null; items: number; files: number; uploaded: number; removed: number; cdn: string | null; warnings: string[] }>("POST", "publish-cloud", to),
  exportPages: (out?: string) => req<{ out: string; items: number; files: number; warnings: string[] }>("POST", "export-pages", { out }),

  // ------------------------------------------------------------ users
  suggestUsername: (name: string, taken: string[] = []) => req<{ username: string; patterns: [string, string, string][] }>("GET", `users/suggest?name=${encodeURIComponent(name)}&taken=${encodeURIComponent(taken.join(","))}`),
  bulkUsers: (users: any[]) => req<{ results: { row: number; ok: boolean; name: string; username: string; email?: string; role?: Role; password?: string; teams?: string[]; error?: string }[] }>("POST", "users/bulk", { users }),
  dashboard: (days = 30) => req<any>("GET", `admin/dashboard?days=${days}`),
  users: async (): Promise<User[]> => (mode === "static" || mode === "github" ? site.people || [] : req("GET", "users")),
  createUser: (b: any) => req<User>("POST", "users", b),
  updateUser: (id: string, b: any) => req<User>("PATCH", `users/${id}`, b),
  resetPassword: (id: string, password: string) => req("POST", `users/${id}/password`, { password }),
  deleteUser: (id: string, transfer?: string) => req("DELETE", `users/${id}${transfer ? `?transfer=${encodeURIComponent(transfer)}` : ""}`),

  // ------------------------------------------------------------ items
  teams: async (): Promise<Team[]> => (mode === "server" ? req("GET", "teams") : []),
  team: (id: string) => req<Team>("GET", `teams/${id}`),
  createTeam: (b: { name: string; description?: string; members?: string[] }) => req<Team>("POST", "teams", b),
  updateTeam: (id: string, b: Partial<{ name: string; description: string; members: string[]; owner: string }>) => req<Team>("PATCH", `teams/${id}`, b),
  deleteTeam: (id: string) => req("DELETE", `teams/${id}`),
  /** A version of a GIS Pro project, as a .gisprox file to save. */
  projectPackage: async (id: string, v?: number): Promise<Blob> => {
    const r = await fetch(`api/items/${id}/package${v ? `?v=${v}` : ""}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!r.ok) throw new ApiError((await r.json().catch(() => null))?.error || `The portal answered ${r.status}.`, r.status);
    return r.blob();
  },
  stopEditing: (id: string) => req<Item>("POST", `items/${id}/release`),
  items: async (o: { type?: string; q?: string; mine?: boolean; owner?: string; sort?: string; access?: string; team?: string } = {}): Promise<Item[]> => {
    if (mode === "static") return filterItems(site.items, o);
    const qs = new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== "" && v !== false).map(([k, v]) => [k, String(v)]));
    return req("GET", `items?${qs}`);
  },
  item: async (id: string, view = false): Promise<Item> => (mode === "static" ? getJSON(`site/items/${encodeURIComponent(id)}.json`) : req("GET", `items/${encodeURIComponent(id)}${view ? "?view=1" : ""}`)),
  createItem: (b: Partial<Item> & { geojson?: any }) => req<Item>("POST", "items", b),
  updateItem: (id: string, b: Partial<Item>) => { layerCache.delete(id); return req<Item>("PUT", `items/${id}`, b); },
  deleteItem: (id: string) => req("DELETE", `items/${id}`),
  copyItem: (id: string, title?: string) => req<Item>("POST", `items/${id}/copy`, { title }),
  dependents: (id: string) => (mode === "static" ? Promise.resolve([]) : req<{ id: string; title: string; type: string }[]>("GET", `items/${id}/dependents`)),
  layerData: (id: string): Promise<any> => {
    if (!layerCache.has(id)) {
      const p = mode === "static" ? getJSON(`site/layers/${encodeURIComponent(id)}.geojson`) : req("GET", `items/${encodeURIComponent(id)}/data`);
      p.catch(() => layerCache.delete(id));
      layerCache.set(id, p);
    }
    return layerCache.get(id)!;
  },
  putLayerData: (id: string, fc: any) => { layerCache.delete(id); return req<Item>("PUT", `items/${id}/data`, fc); },
  // ------------------------------------------------------------ field apps
  /** Attach a photo or document to a submission; returns what to send with it. */
  fieldAttach: async (app: string, file: Blob, name: string): Promise<Attachment> => {
    if (mode !== "server") throw new ApiError(FIELD_SERVER, 405);
    const headers: Record<string, string> = { "Content-Type": file.type || "application/octet-stream", "X-Filename": encodeURIComponent(name) };
    if (token) headers.Authorization = `Bearer ${token}`;
    let r: Response;
    try { r = await fetch(`api/items/${app}/attachments`, { method: "POST", headers, body: file }); } catch { throw new ApiError("You're offline, or the portal can't be reached.", 0); }
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new ApiError(j?.error || `The portal answered ${r.status}.`, r.status);
    return j;
  },
  fieldSubmit: (app: string, b: { geometry: any; answers: Record<string, any>; attachments: Attachment[]; accuracy?: number | null; collected_at?: string }) =>
    mode !== "server" ? Promise.reject(new ApiError(FIELD_SERVER, 405)) : req<{ ok: boolean; id: number; message: string }>("POST", `items/${app}/submit`, b),
  submissions: (app: string) => (mode !== "server" ? Promise.resolve({ type: "FeatureCollection", features: [], scope: "none" }) : req<any>("GET", `items/${app}/submissions`)),
  editSubmission: (app: string, oid: number, b: { answers?: any; geometry?: any; attachments?: Attachment[] }) => req<any>("PATCH", `items/${app}/submissions/${oid}`, b),
  deleteSubmission: (app: string, oid: number) => req("DELETE", `items/${app}/submissions/${oid}`),

  upload: async (file: Blob): Promise<string> => (await req<{ url: string }>("POST", "uploads", undefined, { type: file.type, data: file })).url,
};

export type Attachment = { url: string; name: string; type: string; size: number; question?: string };
const FIELD_SERVER = "Collecting data needs the portal server. This copy of the site is read-only.";

export const TYPE_LABEL: Record<ItemType, string> = { webmap: "Web map", story: "Story", dashboard: "Dashboard", portfolio: "Portfolio", field: "Field app", layer: "Layer", project: "GIS Pro project" };
export const ACCESS_LABEL: Record<Access, string> = { private: "Only me", org: "Organization", public: "Everyone (public)" };
export const ROLE_LABEL: Record<Role, string> = { viewer: "Viewer", creator: "Creator", admin: "Administrator" };
export const ROLE_INFO: Record<Role, string> = {
  viewer: "Views maps, stories, dashboards and portfolios shared with the organization or with everyone.",
  creator: "Everything a viewer can do, plus making, publishing and sharing content.",
  admin: "Everything a creator can do, plus managing members, organization settings, the theme and the public site.",
};
export const can = {
  create: (u: User | null) => !!u && (u.role === "creator" || u.role === "admin"),
  admin: (u: User | null) => !!u && u.role === "admin",
};
