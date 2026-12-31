// GIS Pro Enterprise storage: JSON files in a data folder. No database to install.
//   data/org.json            organization name, theme and home page
//   data/users.json          accounts (scrypt password hashes, never plain passwords)
//   data/sessions.json       sign-in sessions (only a SHA-256 of each token is kept)
//   data/items/<id>.json     content items: webmap, story, dashboard, portfolio, layer
//   data/layers/<id>.geojson hosted layer features
//   data/teams.json          teams: members who share content and work on projects together
//   data/projects/<id>/v<n>.gisprox  versions of GIS Pro projects shared with a team
//   data/files/<name>        uploaded images, and photos and documents attached to field app submissions
//   data/activity.log        one JSON line per change
import { findSecrets } from "../shared/secrets.mjs";
import { randomBytes, scryptSync, timingSafeEqual, createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describeFeatures } from "../shared/site.mjs";
import { USERNAME_RE, followsPattern, usernameFor } from "../shared/naming.mjs";

export const ROLES = ["viewer", "creator", "admin"];
export const ITEM_TYPES = ["webmap", "story", "dashboard", "portfolio", "field", "layer", "project"];
/** Files people may attach to field app submissions, and what each is served as. */
export const ATTACH_TYPES = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", heic: "image/heic",
  pdf: "application/pdf", txt: "text/plain", csv: "text/csv",
  doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", mp4: "video/mp4", mov: "video/quicktime", zip: "application/zip",
};
const VIEW_DAYS = 120; // daily view counts kept per item
/** A GIS Pro project edit lock nobody has touched for this long can be taken over. */
export const STALE_MS = 15 * 60e3;
const KEEP_VERSIONS = 30;
export const ACCESS = ["private", "org", "public"];
const SESSION_DAYS = 14;

export const DEFAULT_ORG = {
  name: "GIS Pro Enterprise",
  tagline: "Maps, stories and dashboards from our GIS team",
  logo: "",
  show_logo: true, // off: the header shows the name alone, with no logo or mark
  member_tags: [], // the tags administrators give members (Organization → Members → Tags)
  theme: {
    preset: "harbor",
    brand: "#0a6cff",
    accent: "#00a37a",
    header: "#0f1b2d",
    header_text: "#ffffff",
    bg: "#f5f6f8",
    surface: "#ffffff",
    text: "#1c1f24",
    radius: 12,
    font: "system",
    mode: "light",
  },
  home: { title: "", subtitle: "", banner: "", featured: [], show_recent: true, show_public_gallery: true, sections: null },
  settings: { anonymous_access: true, default_access: "private", allow_public: true,
    // the username convention for new members: a pattern from shared/naming.mjs and the organization's code
    username_pattern: "", username_code: "", enforce_username_pattern: false },
};

export const id = (n = 10) => randomBytes(n).toString("base64url").replace(/[-_]/g, "").slice(0, n + 4);
export const now = () => new Date().toISOString();
const sha = (s) => createHash("sha256").update(s).digest("hex");

function hashPassword(password, salt = randomBytes(16).toString("hex")) {
  return { salt, hash: scryptSync(password, salt, 64).toString("hex") };
}

export function checkPasswordRules(pw) {
  if (typeof pw !== "string" || pw.length < 8) return "Use at least 8 characters for the password.";
  if (pw.length > 200) return "That password is too long.";
  return null;
}

export class Store {
  constructor(dir) {
    this.dir = path.resolve(dir);
    for (const d of ["", "items", "layers", "files", "projects"]) fs.mkdirSync(path.join(this.dir, d), { recursive: true });
    this.org = this.#read("org.json", null);
    if (!this.org) { this.org = structuredClone(DEFAULT_ORG); this.#write("org.json", this.org); }
    this.org = mergeDeep(structuredClone(DEFAULT_ORG), this.org);
    this.users = this.#read("users.json", []);
    this.sessions = this.#read("sessions.json", {});
    this.teams = this.#read("teams.json", []);
    this.items = new Map();
    for (const f of fs.readdirSync(path.join(this.dir, "items"))) {
      if (!f.endsWith(".json")) continue;
      try { const it = JSON.parse(fs.readFileSync(path.join(this.dir, "items", f), "utf8")); this.items.set(it.id, it); } catch { /* skip a damaged file */ }
    }
    this.#pruneSessions();
  }

  #read(name, fallback) {
    try { return JSON.parse(fs.readFileSync(path.join(this.dir, name), "utf8")); } catch { return fallback; }
  }
  #write(name, value) {
    const p = path.join(this.dir, name);
    const tmp = p + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(value, null, 1));
    fs.renameSync(tmp, p);
  }

  // ------------------------------------------------------------------ activity
  log(user, action, detail = {}) {
    const line = JSON.stringify({ at: now(), user: user?.username ?? null, action, ...detail });
    fs.appendFileSync(path.join(this.dir, "activity.log"), line + "\n");
  }
  activity(limit = 200) {
    try {
      const lines = fs.readFileSync(path.join(this.dir, "activity.log"), "utf8").trim().split("\n").filter(Boolean);
      return (limit === Infinity ? lines : lines.slice(-limit)).reverse().map((l) => JSON.parse(l));
    } catch { return []; }
  }

  // ------------------------------------------------------------------ hosting
  /** Where the public site is published, without keys or SAS tokens (they're never saved): admins only. */
  get hosting() { return this.#read("hosting.json", null) || { target: "github" }; }
  setHosting(patch) {
    const keep = { github: ["repo", "branch"], s3: ["bucket", "region", "endpoint", "prefix", "distribution", "site_url"], azure: ["account_url", "prefix", "site_url"], folder: ["out"] };
    const h = this.hosting;
    if (patch.target && (patch.target in keep || patch.target === "server")) h.target = patch.target;
    // only the listed fields are kept, and a field that holds anything shaped like a key or token is left empty
    const clean = (v) => { const s = String(v ?? "").slice(0, 300); return findSecrets(s).length ? "" : s; };
    for (const [k, fields] of Object.entries(keep)) if (patch[k]) h[k] = Object.fromEntries(fields.map((f) => [f, clean(patch[k][f] ?? h[k]?.[f])]));
    if (patch.last) h.last = { ...patch.last, at: now() };
    this.#write("hosting.json", h);
    return h;
  }

  // ------------------------------------------------------------------ org
  setOrg(patch) {
    this.org = mergeDeep(this.org, patch);
    this.#write("org.json", this.org);
    return this.org;
  }

  // ------------------------------------------------------------------ users
  needsSetup() { return this.users.length === 0; }
  publicUser(u) {
    if (!u) return null;
    const { salt, hash, ...rest } = u;
    return rest;
  }
  /** Usernames keep the case they were made with (bgoodenough_CA) but sign-in ignores case. */
  findUser(username) {
    const k = String(username || "").trim().toLowerCase();
    return this.users.find((u) => u.username.toLowerCase() === k) || null;
  }
  /** The username the organization's convention gives a name, made unique. */
  suggestUsername(name, extraTaken = []) {
    const s = this.org.settings || {};
    const taken = new Set(extraTaken.map((x) => String(x).toLowerCase()));
    return usernameFor(s.username_pattern || "{f}{last}", name, s.username_code, (c) => taken.has(c.toLowerCase()) || !!this.findUser(c));
  }
  userById(uid) { return this.users.find((u) => u.id === uid) || null; }
  createUser({ username, password, name, role = "viewer", email = "", must_change_password = false, tags = [] }, { convention = false } = {}) {
    let uname = String(username || "").trim();
    if (!uname && name) uname = this.suggestUsername(name);
    if (!USERNAME_RE.test(uname)) throw httpError(400, "Use 2 to 40 letters, numbers, dots, dashes or underscores for the username.");
    if (this.findUser(uname)) throw httpError(409, `The username ${uname} is taken.`);
    const st = this.org.settings || {};
    if (convention && st.enforce_username_pattern && st.username_pattern && !followsPattern(st.username_pattern, name, st.username_code, uname))
      throw httpError(400, `Usernames in this organization follow the pattern ${st.username_pattern}: for ${name || "this member"} that's ${this.suggestUsername(name)}.`);
    if (!ROLES.includes(role)) throw httpError(400, "The role must be viewer, creator or admin.");
    const bad = checkPasswordRules(password);
    if (bad) throw httpError(400, bad);
    const u = { id: id(), username: uname, name: String(name || uname).slice(0, 80), email: String(email || "").slice(0, 120), role,
      disabled: false, created: now(), last_login: null, bio: "", avatar: "", must_change_password: !!must_change_password, tags: this.#memberTags(tags), ...hashPassword(password) };
    this.users.push(u);
    this.#write("users.json", this.users);
    return u;
  }
  updateUser(uid, patch) {
    const u = this.userById(uid);
    if (!u) throw httpError(404, "No such user.");
    if (patch.role !== undefined) {
      if (!ROLES.includes(patch.role)) throw httpError(400, "The role must be viewer, creator or admin.");
      if (u.role === "admin" && patch.role !== "admin" && this.#admins() <= 1) throw httpError(400, "The organization needs at least one administrator.");
      u.role = patch.role;
    }
    if (patch.disabled !== undefined) {
      if (patch.disabled && u.role === "admin" && this.#admins() <= 1) throw httpError(400, "You can't disable the only administrator.");
      u.disabled = !!patch.disabled;
      if (u.disabled) this.endSessionsFor(u.id);
    }
    if (patch.tags !== undefined) u.tags = this.#memberTags(patch.tags);
    for (const k of ["name", "email", "bio", "avatar"]) if (patch[k] !== undefined) u[k] = String(patch[k]).slice(0, k === "avatar" ? 400000 : k === "bio" ? 2000 : 120);
    this.#write("users.json", this.users);
    return u;
  }
  setPassword(uid, password, { mustChange = false } = {}) {
    const u = this.userById(uid);
    if (!u) throw httpError(404, "No such user.");
    const bad = checkPasswordRules(password);
    if (bad) throw httpError(400, bad);
    Object.assign(u, hashPassword(password), { must_change_password: mustChange });
    this.endSessionsFor(uid);
    this.#write("users.json", this.users);
  }
  deleteUser(uid, transferTo) {
    const u = this.userById(uid);
    if (!u) throw httpError(404, "No such user.");
    if (u.role === "admin" && this.#admins() <= 1) throw httpError(400, "You can't delete the only administrator.");
    for (const it of this.items.values()) {
      if (it.owner !== uid) continue;
      if (transferTo) { it.owner = transferTo; this.#saveItem(it); } else this.deleteItem(it.id);
    }
    this.users = this.users.filter((x) => x.id !== uid);
    for (const t of this.teams) t.members = t.members.filter((m) => m !== uid);
    this.#write("teams.json", this.teams);
    this.endSessionsFor(uid);
    this.#write("users.json", this.users);
  }
  /** Member tags: only ones the organization has made, spelled as it spells them. */
  #memberTags(list) {
    const known = new Map((this.org.member_tags || []).map((t) => [t.toLowerCase(), t]));
    return [...new Set(cleanTags(list).map((t) => known.get(t.toLowerCase())).filter(Boolean))];
  }
  /** Set the organization's member tags; renames ({old: new}) and removals carry through to every member. */
  setMemberTags(tags, renames = {}) {
    const first = new Map();
    for (const t of cleanTags(tags, 200)) if (!first.has(t.toLowerCase())) first.set(t.toLowerCase(), t.slice(0, 40)); // the first spelling wins
    const list = [...first.values()].slice(0, 200);
    const ren = new Map(Object.entries(renames || {}).map(([a, b]) => [String(a).toLowerCase(), String(b)]));
    const keep = new Map(list.map((t) => [t.toLowerCase(), t]));
    this.org = { ...this.org, member_tags: list };
    this.#write("org.json", this.org);
    for (const u of this.users) {
      if (!u.tags?.length) continue;
      u.tags = [...new Set(u.tags.map((t) => ren.get(t.toLowerCase()) ?? t).map((t) => keep.get(t.toLowerCase())).filter(Boolean))];
    }
    this.#write("users.json", this.users);
    return list;
  }
  #admins() { return this.users.filter((u) => u.role === "admin" && !u.disabled).length; }
  verify(username, password) {
    const u = this.findUser(username);
    if (!u || u.disabled) { scryptSync(String(password || "x"), "timing-pad", 64); return null; }
    const h = scryptSync(String(password || ""), u.salt, 64);
    return timingSafeEqual(h, Buffer.from(u.hash, "hex")) ? u : null;
  }

  // ------------------------------------------------------------------ sessions
  startSession(u, client = "web") {
    const token = randomBytes(32).toString("base64url");
    this.sessions[sha(token)] = { uid: u.id, client, created: now(), expires: Date.now() + SESSION_DAYS * 864e5 };
    u.last_login = now();
    this.#write("sessions.json", this.sessions);
    this.#write("users.json", this.users);
    return token;
  }
  userForToken(token) {
    if (!token) return null;
    const s = this.sessions[sha(token)];
    if (!s || s.expires < Date.now()) return null;
    const u = this.userById(s.uid);
    return u && !u.disabled ? u : null;
  }
  endSession(token) {
    delete this.sessions[sha(token || "")];
    this.#write("sessions.json", this.sessions);
  }
  endSessionsFor(uid) {
    for (const [k, s] of Object.entries(this.sessions)) if (s.uid === uid) delete this.sessions[k];
    this.#write("sessions.json", this.sessions);
  }
  #pruneSessions() {
    let n = 0;
    for (const [k, s] of Object.entries(this.sessions)) if (s.expires < Date.now()) { delete this.sessions[k]; n++; }
    if (n) this.#write("sessions.json", this.sessions);
  }

  // ------------------------------------------------------------------ teams
  // A team is a group of members who share content and work on GIS Pro projects together.
  // Items shared with a team can be seen by all its members and changed by its creators.
  teamById(tid) { return this.teams.find((t) => t.id === tid) || null; }
  teamSummary(t) {
    return { ...t, members: t.members.map((m) => { const u = this.userById(m); return u ? { id: u.id, username: u.username, name: u.name, role: u.role, avatar: u.avatar } : null; }).filter(Boolean),
      owner_name: this.userById(t.owner)?.name || "Former member", items: [...this.items.values()].filter((it) => (it.teams || []).includes(t.id)).length };
  }
  listTeams(u) { return u ? this.teams.filter((t) => u.role === "admin" || t.members.includes(u.id)).map((t) => this.teamSummary(t)) : []; }
  canManageTeam(t, u) { return !!u && (u.role === "admin" || t.owner === u.id); }
  #members(list, owner) {
    const ids = [...new Set([owner, ...(Array.isArray(list) ? list : [])].filter((x) => this.userById(x)))];
    return ids;
  }
  createTeam(u, { name, description = "", members = [] }) {
    const n = cleanTitle(name);
    if (!n) throw httpError(400, "Give the team a name.");
    if (this.teams.some((t) => t.name.toLowerCase() === n.toLowerCase())) throw httpError(409, "There's already a team with that name.");
    const t = { id: id(), name: n, description: String(description).slice(0, 400), owner: u.id, members: this.#members(members, u.id), created: now() };
    this.teams.push(t);
    this.#write("teams.json", this.teams);
    return t;
  }
  updateTeam(t, patch) {
    if (patch.name !== undefined) t.name = cleanTitle(patch.name) || t.name;
    if (patch.description !== undefined) t.description = String(patch.description).slice(0, 400);
    if (patch.owner !== undefined && this.userById(patch.owner)) t.owner = patch.owner;
    if (patch.members !== undefined) t.members = this.#members(patch.members, t.owner);
    this.#write("teams.json", this.teams);
    return t;
  }
  deleteTeam(tid) {
    this.teams = this.teams.filter((t) => t.id !== tid);
    for (const it of this.items.values()) if ((it.teams || []).includes(tid)) { it.teams = it.teams.filter((x) => x !== tid); this.#saveItem(it); }
    this.#write("teams.json", this.teams);
  }
  inTeam(it, u) { return !!u && (it.teams || []).some((tid) => this.teamById(tid)?.members.includes(u.id)); }

  // ------------------------------------------------------------------ items
  canView(it, u) {
    if (!it) return false;
    if (it.access === "public") return true;
    if (!u) return false;
    if (it.access === "org") return true;
    return it.owner === u.id || u.role === "admin" || this.inTeam(it, u);
  }
  /** Deleting an item, or changing who it is shared with, stays with its owner and administrators; teammates can only change it. */
  canManage(it, u) { return !!u && (u.role === "admin" || (u.role !== "viewer" && it.owner === u.id)); }
  canEdit(it, u) { return !!u && (u.role === "admin" || (u.role === "creator" && (it.owner === u.id || this.inTeam(it, u)))); }
  summary(it) {
    const owner = this.userById(it.owner);
    const { data, views_daily, ...rest } = it;
    const s = { ...rest, owner_name: owner?.name || "Former member", owner_username: owner?.username || null };
    if (it.type === "webmap") s.layers = data?.layers?.length ?? 0;
    if (it.type === "layer") s.layer = { kind: data?.kind, geometry: data?.geometry, count: data?.count, bounds: data?.bounds };
    if (it.type === "project") s.project = this.projectInfo(it);
    if (it.type === "field") s.field = { layer: data?.layer || null, questions: data?.questions?.length || 0, submissions: this.items.get(data?.layer)?.data?.count ?? 0 };
    s.team_names = (it.teams || []).map((t) => this.teamById(t)?.name).filter(Boolean);
    return s;
  }
  listItems(u, { type, q, owner, access, team, sort = "modified" } = {}) {
    let out = [...this.items.values()].filter((it) => this.canView(it, u));
    if (team) out = out.filter((it) => (it.teams || []).includes(team));
    if (type) out = out.filter((it) => it.type === type);
    if (owner) out = out.filter((it) => it.owner === owner);
    if (access) out = out.filter((it) => it.access === access);
    if (q) {
      const k = String(q).toLowerCase();
      out = out.filter((it) => { const o = this.userById(it.owner); return [it.title, it.summary, o?.name || "", o?.username || "", ...(it.tags || [])].join(" ").toLowerCase().includes(k); });
    }
    const key = sort === "title" ? (a, b) => a.title.localeCompare(b.title) : sort === "views" ? (a, b) => (b.views || 0) - (a.views || 0) : (a, b) => (b.modified || "").localeCompare(a.modified || "");
    return out.sort(key).map((it) => this.summary(it));
  }
  createItem(u, body) {
    if (!ITEM_TYPES.includes(body.type)) throw httpError(400, "Unknown item type.");
    const it = {
      id: id(), type: body.type, title: cleanTitle(body.title) || "Untitled", summary: String(body.summary || "").slice(0, 400),
      description: String(body.description || "").slice(0, 20000), tags: cleanTags(body.tags), thumbnail: String(body.thumbnail || ""),
      access: this.#access(body.access, body.type), teams: this.#teams(body.teams, u), owner: u.id, created: now(), modified: now(), views: 0, source: body.source || null,
      data: body.data ?? {},
    };
    this.items.set(it.id, it);
    this.#saveItem(it);
    return it;
  }
  updateItem(it, patch) {
    if (patch.title !== undefined) it.title = cleanTitle(patch.title) || it.title;
    if (patch.summary !== undefined) it.summary = String(patch.summary).slice(0, 400);
    if (patch.description !== undefined) it.description = String(patch.description).slice(0, 20000);
    if (patch.tags !== undefined) it.tags = cleanTags(patch.tags);
    if (patch.thumbnail !== undefined) it.thumbnail = String(patch.thumbnail).slice(0, 600000);
    if (patch.access !== undefined) it.access = this.#access(patch.access, it.type);
    if (patch.teams !== undefined) it.teams = this.#teams(patch.teams, patch._by);
    if (patch.data !== undefined) it.data = patch.data;
    if (patch.owner !== undefined && this.userById(patch.owner)) it.owner = patch.owner;
    it.modified = now();
    this.#saveItem(it);
    return it;
  }
  #teams(list, u) {
    const ids = [...new Set(Array.isArray(list) ? list : [])].filter((t) => this.teamById(t));
    // you can share with teams you're in (administrators with any)
    if (u && u.role !== "admin" && ids.some((t) => !this.teamById(t).members.includes(u.id))) throw httpError(403, "You can only share with teams you're in.");
    return ids;
  }
  #access(a, type) {
    if (type === "project" && a === "public") throw httpError(400, "GIS Pro projects can be shared with teams or the organization, not made public.");
    const v = ACCESS.includes(a) ? a : type === "project" ? "private" : this.org.settings.default_access || "private";
    if (v === "public" && this.org.settings.allow_public === false) throw httpError(403, "Public sharing is turned off for this organization.");
    return v;
  }
  /** One more view, counted by day for the activity dashboard (the newest VIEW_DAYS days are kept). */
  bumpViews(it) {
    it.views = (it.views || 0) + 1;
    const day = now().slice(0, 10);
    const d = (it.views_daily ||= {});
    d[day] = (d[day] || 0) + 1;
    const keys = Object.keys(d).sort();
    for (const k of keys.slice(0, Math.max(0, keys.length - VIEW_DAYS))) delete d[k];
    this.#saveItem(it);
  }
  #saveItem(it) {
    fs.writeFileSync(path.join(this.dir, "items", it.id + ".json"), JSON.stringify(it));
  }
  deleteItem(iid) {
    this.items.delete(iid);
    fs.rmSync(path.join(this.dir, "projects", iid), { recursive: true, force: true });
    for (const p of [path.join(this.dir, "items", iid + ".json"), path.join(this.dir, "layers", iid + ".geojson")]) fs.rmSync(p, { force: true });
  }
  dependents(iid) {
    const out = [];
    for (const it of this.items.values()) if (it.id !== iid && JSON.stringify(it.data || {}).includes(`"${iid}"`)) out.push({ id: it.id, title: it.title, type: it.type });
    return out;
  }

  // ------------------------------------------------------------------ hosted layers
  layerPath(iid) { return path.join(this.dir, "layers", iid + ".geojson"); }
  writeLayer(it, fc) {
    if (!fc || fc.type !== "FeatureCollection" || !Array.isArray(fc.features)) throw httpError(400, "Send a GeoJSON FeatureCollection.");
    const stats = describeFeatures(fc);
    fs.writeFileSync(this.layerPath(it.id), JSON.stringify(fc));
    const prev = it.data || {};
    if (prev.field_app) {
      // a field app's layer keeps the fields its questions make, even before anything is submitted
      stats.geometry = stats.geometry || prev.geometry || null;
      const have = new Set(stats.fields.map((x) => x.name));
      stats.fields = [...(prev.schema || []).filter((x) => !have.has(x.name)), ...stats.fields];
    }
    it.data = { ...prev, kind: "vector", ...stats };
    it.modified = now();
    this.#saveItem(it);
    return it;
  }

  // ------------------------------------------------------------------ field collection
  // A field app is a form (questions) plus a hosted layer its submissions go to: one feature each,
  // with the answers as attributes and photos and documents listed in _attachments.
  /** The layer fields a field app's questions make. */
  static fieldSchema(questions = []) {
    const T = { number: "number", integer: "number", rating: "number", yesno: "boolean", date: "date", datetime: "date" };
    return [{ name: "OBJECTID", type: "number" }, ...questions.filter((q) => q.name && !["note", "section"].includes(q.type)).map((q) => ({ name: q.name, type: T[q.type] || "string", alias: q.label || q.name })),
      { name: "_submitted_by", type: "string" }, { name: "_submitted_at", type: "date" }, { name: "_attachments", type: "string" }];
  }
  /** Make, or bring up to date, the layer a field app collects into. */
  syncFieldLayer(app, u) {
    const d = (app.data ||= {});
    let layer = d.layer ? this.items.get(d.layer) : null;
    if (!layer) {
      layer = this.createItem(u, { type: "layer", title: `${app.title} (submissions)`, summary: `What people collect with the field app "${app.title}".`, access: "private", teams: app.teams, tags: ["field data"],
        data: { kind: "vector", field_app: app.id, geometry: d.geometry || "point", schema: Store.fieldSchema(d.questions), fields: Store.fieldSchema(d.questions), count: 0, bounds: null,
          style: { color: "#ff6b35", size: 7, outline: "#ffffff" } } });
      if (!fs.existsSync(this.layerPath(layer.id))) fs.writeFileSync(this.layerPath(layer.id), JSON.stringify({ type: "FeatureCollection", features: [] }));
      d.layer = layer.id;
      this.#saveItem(app);
    } else {
      layer.data = { ...(layer.data || {}), field_app: app.id, schema: Store.fieldSchema(d.questions), geometry: layer.data?.count ? layer.data.geometry : d.geometry || "point" };
      const have = new Set((layer.data.fields || []).map((x) => x.name));
      layer.data.fields = [...(layer.data.fields || []), ...layer.data.schema.filter((x) => !have.has(x.name))];
      this.#saveItem(layer);
    }
    return layer;
  }
  /** Who may send submissions: anyone who can open the app, and people who aren't signed in when the owner allows it on a public app. */
  canSubmit(app, u) {
    if (u) return this.canView(app, u);
    return app.access === "public" && !!app.data?.settings?.public_submit && this.org.settings.anonymous_access !== false;
  }
  /** Which submissions someone sees in the app: everyone's (owner, editors, or when the app allows it), only their own, or none. */
  submissionScope(app, u) {
    if (u && this.canEdit(app, u)) return "all";
    const v = app.data?.settings?.collectors_see || "own";
    return !u ? (v === "all" ? "all" : "none") : v;
  }
  /** Whether a question applies, given its "show only when" rule and the answers. */
  static shown(q, answers = {}) {
    if (!q?.show_if?.q) return true;
    const v = answers[q.show_if.q];
    const s = (x) => (x === true ? "yes" : x === false ? "no" : String(x ?? ""));
    const want = String(q.show_if.eq ?? "");
    return Array.isArray(v) ? v.map(s).includes(want) : s(v) === want;
  }

  /** Check answers against the questions: required ones, numbers, choices. Returns clean properties. */
  static cleanAnswers(questions = [], answers = {}) {
    const out = {};
    for (const q of questions) {
      if (!q.name || ["note", "section", "photo", "file", "signature"].includes(q.type)) continue;
      if (!Store.shown(q, answers)) { out[q.name] = null; continue; }
      let v = answers[q.name];
      const empty = v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length);
      if (empty) { if (q.required && !q.hidden) throw httpError(400, `Answer "${q.label || q.name}".`); out[q.name] = null; continue; }
      if (q.type === "number" || q.type === "integer" || q.type === "rating") {
        v = Number(v);
        if (!isFinite(v)) throw httpError(400, `"${q.label || q.name}" needs a number.`);
        if (q.type === "integer" && !Number.isInteger(v)) throw httpError(400, `"${q.label || q.name}" needs a whole number.`);
        if (q.min !== undefined && q.min !== null && q.min !== "" && v < Number(q.min)) throw httpError(400, `"${q.label || q.name}" is at least ${q.min}.`);
        if (q.max !== undefined && q.max !== null && q.max !== "" && v > Number(q.max)) throw httpError(400, `"${q.label || q.name}" is at most ${q.max}.`);
      } else if (q.type === "yesno") v = v === true || v === "yes" || v === "true";
      else if (q.type === "choice") { v = String(v); if (!q.other && q.choices?.length && !q.choices.includes(v)) throw httpError(400, `Pick one of the choices for "${q.label || q.name}".`); }
      else if (q.type === "multichoice") v = (Array.isArray(v) ? v : [v]).map(String).join("; ");
      else v = String(v).slice(0, q.type === "textarea" ? 5000 : 500);
      out[q.name] = v;
    }
    return out;
  }
  static cleanGeometry(g, want) {
    if (g === null || g === undefined) return null;
    const ok = g && typeof g === "object" && Array.isArray(g.coordinates) && (
      (want === "point" && g.type === "Point") || (want === "line" && /LineString$/.test(g.type)) || (want === "polygon" && /Polygon$/.test(g.type)));
    if (!ok) throw httpError(400, `Send a ${want} for the location.`);
    const bad = JSON.stringify(g.coordinates).match(/-?\d+(\.\d+)?(e-?\d+)?/g)?.some((x) => !isFinite(Number(x)));
    if (bad) throw httpError(400, "The location has a coordinate that isn't a number.");
    return { type: g.type, coordinates: g.coordinates };
  }
  /** Add one submission to a field app's layer. Attachments were uploaded first and are listed in _attachments. */
  addFeature(layer, feature) {
    let fc = { type: "FeatureCollection", features: [] };
    try { fc = JSON.parse(fs.readFileSync(this.layerPath(layer.id), "utf8")); } catch { /* first submission */ }
    const oid = fc.features.reduce((m, f) => Math.max(m, Number(f.properties?.OBJECTID) || 0), 0) + 1;
    feature.properties = { OBJECTID: oid, ...(feature.properties || {}) };
    feature.id = oid;
    fc.features.push(feature);
    this.writeLayer(layer, fc);
    return feature;
  }
  /** Change or delete one submission (by OBJECTID). */
  editFeature(layer, oid, patch) {
    const fc = JSON.parse(fs.readFileSync(this.layerPath(layer.id), "utf8"));
    const i = fc.features.findIndex((f) => Number(f.properties?.OBJECTID) === Number(oid));
    if (i < 0) throw httpError(404, "That submission isn't in the layer.");
    if (patch === null) fc.features.splice(i, 1);
    else {
      const f = fc.features[i];
      if (patch.geometry !== undefined) f.geometry = patch.geometry;
      if (patch.properties) f.properties = { ...f.properties, ...patch.properties, OBJECTID: f.properties.OBJECTID };
    }
    this.writeLayer(layer, fc);
    return patch === null ? null : fc.features[i];
  }
  feature(layer, oid) {
    try { return JSON.parse(fs.readFileSync(this.layerPath(layer.id), "utf8")).features.find((f) => Number(f.properties?.OBJECTID) === Number(oid)) || null; } catch { return null; }
  }

  // ------------------------------------------------------------------ activity dashboard
  /** Space each part of the data folder takes, in bytes. */
  usage() {
    const size = (d) => {
      let n = 0;
      try { for (const e of fs.readdirSync(d, { withFileTypes: true })) n += e.isDirectory() ? size(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).size; } catch { /* missing */ }
      return n;
    };
    const parts = { layers: size(path.join(this.dir, "layers")), files: size(path.join(this.dir, "files")), projects: size(path.join(this.dir, "projects")), items: size(path.join(this.dir, "items")) };
    return { ...parts, total: Object.values(parts).reduce((a, b) => a + b, 0) };
  }
  /** What an administrator wants to know about the last `days` days. */
  dashboard(days = 30) {
    days = Math.min(365, Math.max(1, Number(days) || 30));
    const since = Date.now() - days * 864e5;
    const dayKeys = Array.from({ length: days }, (_, i) => new Date(Date.now() - (days - 1 - i) * 864e5).toISOString().slice(0, 10));
    const log = this.activity(50000).filter((a) => Date.parse(a.at) >= since);
    const count = (pred) => log.filter(pred).length;
    const perDay = (pred) => { const m = Object.fromEntries(dayKeys.map((k) => [k, 0])); for (const a of log) if (pred(a)) { const k = a.at.slice(0, 10); if (k in m) m[k]++; } return dayKeys.map((k) => [k, m[k]]); };
    const items = [...this.items.values()];
    const views = Object.fromEntries(dayKeys.map((k) => [k, 0]));
    const itemViews = new Map();
    for (const it of items) {
      let n = 0;
      for (const [k, v] of Object.entries(it.views_daily || {})) if (k in views) { views[k] += v; n += v; }
      itemViews.set(it.id, n);
    }
    // active: signed in or did anything else that's logged (not failed sign-ins, which name no one)
    const active = new Set(log.filter((a) => a.user && a.action !== "sign-in-failed").map((a) => String(a.user).toLowerCase()));
    const actors = {};
    for (const a of log) if (a.user && /^(item-created|layer-updated|project-version|field-submit)$/.test(a.action)) actors[a.user] = (actors[a.user] || 0) + 1;
    const DORMANT = 90 * 864e5;
    const member = (u) => ({ id: u.id, username: u.username, name: u.name, role: u.role, last_login: u.last_login, avatar: u.avatar });
    const pub = items.filter((it) => it.access === "public");
    const recentPublic = log.filter((a) => a.action === "item-shared" && a.access === "public").slice(0, 10);
    return {
      days,
      members: {
        total: this.users.length, active: active.size, by_role: this.users.reduce((o, x) => ((o[x.role] = (o[x.role] || 0) + 1), o), {}),
        disabled: this.users.filter((u) => u.disabled).length,
        never: this.users.filter((u) => !u.last_login && !u.disabled).map(member),
        dormant: this.users.filter((u) => u.last_login && !u.disabled && Date.now() - Date.parse(u.last_login) > DORMANT).map(member),
        temporary: this.users.filter((u) => u.must_change_password && !u.disabled).map(member),
        admins: this.users.filter((u) => u.role === "admin" && !u.disabled).length,
      },
      sign_ins: { total: count((a) => a.action === "sign-in"), failed: count((a) => a.action === "sign-in-failed"), desktop: count((a) => a.action === "sign-in" && a.client === "gispro-desktop"),
        by_day: perDay((a) => a.action === "sign-in"), failed_by_user: Object.entries(log.filter((a) => a.action === "sign-in-failed").reduce((o, a) => ((o[a.target || "?"] = (o[a.target || "?"] || 0) + 1), o), {})).sort((a, b) => b[1] - a[1]).slice(0, 8) },
      content: { total: items.length, created: count((a) => a.action === "item-created"), deleted: count((a) => a.action === "item-deleted"),
        by_type: items.reduce((o, it) => ((o[it.type] = (o[it.type] || 0) + 1), o), {}), by_access: items.reduce((o, it) => ((o[it.access] = (o[it.access] || 0) + 1), o), {}),
        created_by_day: perDay((a) => a.action === "item-created"), public: pub.length, recently_public: recentPublic,
        stale: items.filter((it) => it.type !== "project" && Date.now() - Date.parse(it.modified) > 365 * 864e5 && !(itemViews.get(it.id))).length },
      views: { total: Object.values(views).reduce((a, b) => a + b, 0), all_time: items.reduce((s, it) => s + (it.views || 0), 0), by_day: dayKeys.map((k) => [k, views[k]]),
        top: items.filter((it) => itemViews.get(it.id)).sort((a, b) => itemViews.get(b.id) - itemViews.get(a.id)).slice(0, 10)
          .map((it) => ({ id: it.id, type: it.type, title: it.title, access: it.access, owner_name: this.userById(it.owner)?.name || "Former member", views: itemViews.get(it.id), all_time: it.views || 0 })) },
      field: { submissions: count((a) => a.action === "field-submit"), by_day: perDay((a) => a.action === "field-submit"), apps: items.filter((it) => it.type === "field").length },
      creators: Object.entries(actors).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([username, n]) => { const u = this.findUser(username); return { username, name: u?.name || username, n }; }),
      projects: { editing: items.filter((it) => it.type === "project" && it.data?.editing).map((it) => ({ id: it.id, title: it.title, ...this.projectInfo(it).editing })) },
      storage: this.usage(),
    };
  }

  // ------------------------------------------------------------------ GIS Pro projects
  // One person edits a project at a time; everyone else opens it read-only. Each share is a new version.
  projectInfo(it) {
    const d = it.data || {};
    const v = d.versions || [];
    const last = v[v.length - 1] || null;
    const e = d.editing || null;
    return { version: last?.v || 0, versions: v.length, saved_by: last?.by_name || null, saved: last?.at || null, note: last?.note || "",
      size: last?.size || 0, contents: last?.contents || null, editing: e ? { ...e, stale: Date.now() - Date.parse(e.heartbeat) > STALE_MS } : null, layers: d.layers ?? null, crs: d.crs || null };
  }
  /** What a .gisprox package holds, grouped by top-level file or folder, from the zip's central directory. */
  static packageContents(buf) {
    try {
      let e = buf.length - 22;
      while (e >= Math.max(0, buf.length - 65557) && buf.readUInt32LE(e) !== 0x06054b50) e--;
      if (e < 0 || buf.readUInt32LE(e) !== 0x06054b50) return null;
      const count = buf.readUInt16LE(e + 10);
      let p = buf.readUInt32LE(e + 16);
      const top = new Map();
      let files = 0;
      for (let i = 0; i < count && p + 46 <= buf.length && buf.readUInt32LE(p) === 0x02014b50; i++) {
        const size = buf.readUInt32LE(p + 24), nl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32);
        const name = buf.toString("utf8", p + 46, p + 46 + nl);
        p += 46 + nl + xl + cl;
        if (name.endsWith("/")) continue;
        files++;
        const parts = name.split("/");
        const key = parts.length > 1 ? parts[0] + "/" : parts[0];
        const t = top.get(key) || { name: key, files: 0, size: 0, folder: parts.length > 1 };
        t.files++; t.size += size;
        top.set(key, t);
      }
      const list = [...top.values()].sort((a, b) => (a.name.endsWith(".gispro") ? -1 : 0) - (b.name.endsWith(".gispro") ? -1 : 0) || Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name));
      return { files, unpacked: list.reduce((s, t) => s + t.size, 0), top: list.slice(0, 60) };
    } catch { return null; }
  }
  projectFile(iid, v) {
    if (!/^[A-Za-z0-9]+$/.test(iid) || !Number.isInteger(v) || v < 1) return null;
    return path.join(this.dir, "projects", iid, `v${v}.gisprox`);
  }
  addVersion(it, u, buf, note = "", meta = {}) {
    if (!buf?.length || buf[0] !== 0x50 || buf[1] !== 0x4b) throw httpError(400, "Send the project as a .gisprox package.");
    const d = (it.data ||= {});
    const v = (d.versions ||= []);
    const e = d.editing;
    if (v.length && (!e || e.uid !== u.id)) throw httpError(409, e ? `${e.name} is editing this project now, so you can't share changes to it.` : "Start editing the project before sharing changes.");
    const n = (v[v.length - 1]?.v || 0) + 1;
    fs.mkdirSync(path.join(this.dir, "projects", it.id), { recursive: true });
    const f = this.projectFile(it.id, n);
    fs.writeFileSync(f + ".tmp", buf);
    fs.renameSync(f + ".tmp", f);
    v.push({ v: n, by: u.id, by_name: u.name, at: now(), note: String(note || "").slice(0, 500), size: buf.length, contents: Store.packageContents(buf) });
    while (v.length > KEEP_VERSIONS) { const old = v.shift(); fs.rmSync(this.projectFile(it.id, old.v), { force: true }); }
    for (const k of ["layers", "crs", "world"]) if (meta[k] !== undefined) d[k] = meta[k];
    if (e) e.heartbeat = now();
    it.modified = now();
    this.#saveItem(it);
    return v[v.length - 1];
  }
  startEditing(it, u, { take_over = false, client = "GIS Pro desktop" } = {}) {
    const d = (it.data ||= {});
    const e = d.editing;
    if (e && e.uid !== u.id) {
      const stale = Date.now() - Date.parse(e.heartbeat) > STALE_MS;
      if (!stale || !take_over) {
        const err = httpError(409, stale ? `${e.name} started editing ${ago(e.since)} but hasn't been active for a while. You can take over.` : `${e.name} is editing this project now.`);
        err.detail = { editing: { ...e, stale } };
        throw err;
      }
    }
    d.editing = { uid: u.id, name: u.name, username: u.username, client: String(client).slice(0, 60), since: e?.uid === u.id ? e.since : now(), heartbeat: now(), took_over: e && e.uid !== u.id ? e.name : undefined };
    this.#saveItem(it);
    return d.editing;
  }
  heartbeat(it, u) {
    const e = it.data?.editing;
    if (!e || e.uid !== u.id) return false;
    e.heartbeat = now();
    this.#saveItem(it);
    return true;
  }
  stopEditing(it, u) {
    const e = it.data?.editing;
    if (!e) return;
    if (e.uid !== u.id && u.role !== "admin") throw httpError(403, `${e.name} is editing this project. Only they or an administrator can stop that.`);
    it.data.editing = null;
    this.#saveItem(it);
  }

  // ------------------------------------------------------------------ files
  /** Size of a stored file, or 0. */
  fileSize(name) { const f = this.filePath(name); try { return f ? fs.statSync(f).size : 0; } catch { return 0; } }
  saveFile(buf, ext) {
    const name = `${id(12)}.${ext}`;
    fs.writeFileSync(path.join(this.dir, "files", name), buf);
    return name;
  }
  filePath(name) {
    const m = /^[A-Za-z0-9]+\.([a-z0-9]{2,5})$/.exec(name);
    if (!m || !ATTACH_TYPES[m[1]]) return null;
    return path.join(this.dir, "files", name);
  }
}

function ago(iso) {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60e3);
  return m < 1 ? "just now" : m < 60 ? `${m} minutes ago` : m < 1440 ? `${Math.round(m / 60)} hours ago` : `${Math.round(m / 1440)} days ago`;
}

export function httpError(status, message) { const e = new Error(message); e.status = status; return e; }
const cleanTitle = (t) => String(t ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
const cleanTags = (t, max = 30) => (Array.isArray(t) ? t : String(t || "").split(",")).map((x) => String(x).trim()).filter(Boolean).slice(0, max);

export function mergeDeep(a, b) {
  if (!b || typeof b !== "object" || Array.isArray(b)) return b === undefined ? a : b;
  const out = { ...(a && typeof a === "object" && !Array.isArray(a) ? a : {}) };
  for (const [k, v] of Object.entries(b)) out[k] = v && typeof v === "object" && !Array.isArray(v) ? mergeDeep(out[k], v) : v;
  return out;
}

export { describeFeatures } from "../shared/site.mjs";
