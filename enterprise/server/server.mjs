#!/usr/bin/env node
// Magis Enterprise portal server. Node 20+, no packages to install.
//   node server/server.mjs [--port 8790] [--data ./data] [--dist ./dist] [--host 127.0.0.1]
// Serves the built web app from dist/ and the REST API under /api.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Store, ROLES, ATTACH_TYPES, httpError } from "./store.mjs";
import { PATTERNS } from "../shared/naming.mjs";
import { exportSite, publishToCloud, publishToGitHub } from "./export.mjs";
import { redact } from "../shared/secrets.mjs";
import { AI, AI_FEATURES, AI_MODELS, AI_PROVIDERS, DEFAULT_AI, TASKS, cleanSettings } from "./ai.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const VERSION = "1.0.0";

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : process.env[`MAGIS_${name.toUpperCase()}`] ?? fallback;
}

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".json": "application/json", ".woff2": "font/woff2", ".ico": "image/x-icon" };
const IMAGE_TYPES = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
const MAX_ATTACHMENT = 25 * 1024 * 1024;
// shown in the page (other files download), always with nosniff and a sandbox so nothing in a file can run
const INLINE = /^(image\/(png|jpeg|gif|webp)|application\/pdf|audio\/|video\/|text\/plain)/;

/** A random temporary password for new members (they choose their own when they first sign in). */
function tempPassword() {
  const a = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  return Array.from(crypto.getRandomValues(new Uint32Array(14)), (x) => a[x % a.length]).join("");
}

export function createServer({ dataDir = path.join(ROOT, "data"), distDir = path.join(ROOT, "dist"), maxBody = 80 * 1024 * 1024, maxProject = 2 * 1024 * 1024 * 1024, githubApi = process.env.MAGIS_GITHUB_API || undefined, cloudfrontApi = undefined,
  trustProxy = ["1", "true", "yes"].includes(String(process.env.MAGIS_TRUST_PROXY || "").toLowerCase()), aiClient = null, aiFetch = null, aiKeyStore = null, aiSecretDir = null, env = process.env } = {}) {
  // behind a reverse proxy (IIS, nginx, a cloud load balancer) the visitor's address is in X-Forwarded-For
  const clientIp = (req) => (trustProxy && String(req.headers["x-forwarded-for"] || "").split(",")[0].trim()) || req.socket.remoteAddress || "?";
  const store = new Store(dataDir);
  const ai = new AI({ dataDir: store.dir, env, client: aiClient, fetchImpl: aiFetch, keyStore: aiKeyStore, secretDir: aiSecretDir });
  const aiCfg = () => ({ ...DEFAULT_AI, ...(store.org.ai || {}), features: { ...DEFAULT_AI.features, ...(store.org.ai?.features || {}) } });
  // what the settings page shows: the settings, where the key comes from (never the key), and what's missing
  const aiView = () => { const c = aiCfg(); return { ...c, key: ai.source(c), keys: ai.keys(), kept_as: ai.vault.describe(), missing: ai.missing(c), models: AI_MODELS, providers: AI_PROVIDERS, all_features: AI_FEATURES, platform: process.platform }; };
  const attempts = new Map(); // sign-in throttling: key -> { n, until }
  const anonSubmits = new Map(); // submissions from people who aren't signed in: ip -> [times]
  // a view counts once a day for each visitor (an account, or a device when signed out)
  let viewDay = "";
  const viewed = new Set();
  function countView(it, u, req) {
    const day = new Date().toISOString().slice(0, 10);
    if (day !== viewDay) { viewDay = day; viewed.clear(); }
    const key = `${it.id}|${u ? "u:" + u.id : "ip:" + clientIp(req)}`;
    if (viewed.has(key)) return;
    viewed.add(key);
    store.bumpViews(it);
  }
  function anonLimit(req) {
    const ip = clientIp(req);
    const t = (anonSubmits.get(ip) || []).filter((x) => x > Date.now() - 10 * 60e3);
    if (t.length >= 40) throw httpError(429, "Too many submissions from this device. Try again in a few minutes.");
    t.push(Date.now());
    anonSubmits.set(ip, t);
  }

  function send(res, status, body, headers = {}) {
    const json = typeof body !== "string" && !Buffer.isBuffer(body);
    res.writeHead(status, { "Content-Type": json ? "application/json" : "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store", ...headers });
    res.end(json ? JSON.stringify(body) : body);
  }

  function readBody(req, raw = false, limit = maxBody) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on("data", (c) => {
        size += c.length;
        if (size > limit) { reject(httpError(413, "That upload is too large.")); req.destroy(); return; }
        chunks.push(c);
      });
      req.on("end", () => {
        const buf = Buffer.concat(chunks);
        if (raw) return resolve(buf);
        if (!buf.length) return resolve({});
        try { resolve(JSON.parse(buf.toString("utf8"))); } catch { reject(httpError(400, "The request body isn't valid JSON.")); }
      });
      req.on("error", reject);
    });
  }

  const tokenOf = (req) => (req.headers.authorization || "").replace(/^Bearer\s+/i, "") || null;
  const need = (u, role) => {
    if (!u) throw httpError(401, "Sign in first.");
    if (role && ROLES.indexOf(u.role) < ROLES.indexOf(role)) throw httpError(403, role === "admin" ? "Only administrators can do that." : "You need a Creator account to make content.");
  };
  const viewable = (iid, u) => {
    const it = store.items.get(iid);
    if (!it || !store.canView(it, u)) throw httpError(404, "That item doesn't exist or isn't shared with you.");
    return it;
  };
  const editable = (iid, u) => {
    const it = viewable(iid, u);
    if (!store.canEdit(it, u)) throw httpError(403, "Only the owner or an administrator can change this item.");
    return it;
  };
  const anonymousBlocked = (u) => !u && store.org.settings.anonymous_access === false;

  function throttle(key) {
    const a = attempts.get(key);
    if (a && a.until > Date.now()) throw httpError(429, "Too many sign-in attempts. Try again in a few minutes.");
  }
  function failed(key) {
    const a = attempts.get(key) || { n: 0, until: 0 };
    a.n += 1;
    if (a.n >= 8) { a.until = Date.now() + 5 * 60e3; a.n = 0; }
    attempts.set(key, a);
  }

  async function api(req, res, url) {
    const u = store.userForToken(tokenOf(req));
    const m = req.method;
    const p = url.pathname.replace(/\/+$/, "");
    const seg = p.split("/").slice(2); // after /api
    const q = Object.fromEntries(url.searchParams);
    // a temporary password must be replaced before the account can do anything else
    if (u?.must_change_password && !["/api/auth/password", "/api/auth/me", "/api/auth/logout", "/api/health", "/api/org"].includes(p))
      throw httpError(403, "Choose a new password first: an administrator set a temporary one for this account.");

    // ---------------------------------------------------------- status and setup
    if (p === "/api/health") return send(res, 200, { ok: true, product: "Magis Enterprise", version: VERSION, mode: "server", setup: store.needsSetup(), org: store.org.name });
    if (p === "/api/setup" && m === "POST") {
      if (!store.needsSetup()) throw httpError(409, "This portal already has an administrator.");
      const b = await readBody(req);
      const admin = store.createUser({ ...b, role: "admin" });
      if (b.org_name) store.setOrg({ name: String(b.org_name).slice(0, 80) });
      store.log(admin, "setup");
      return send(res, 200, { token: store.startSession(admin), user: store.publicUser(admin) });
    }

    // ---------------------------------------------------------- auth
    if (p === "/api/auth/login" && m === "POST") {
      const b = await readBody(req);
      const key = `${clientIp(req)}|${String(b.username || "").toLowerCase()}`;
      throttle(key);
      const user = store.verify(b.username, b.password);
      if (!user) { failed(key); store.log(null, "sign-in-failed", { target: String(b.username || "").slice(0, 40), client: b.client || "web" }); throw httpError(401, "That username and password don't match an active account."); }
      attempts.delete(key);
      store.log(user, "sign-in", { client: b.client || "web" });
      return send(res, 200, { token: store.startSession(user, b.client || "web"), user: store.publicUser(user) });
    }
    if (p === "/api/auth/logout" && m === "POST") { store.endSession(tokenOf(req)); return send(res, 200, { ok: true }); }
    if (p === "/api/auth/me") return send(res, 200, { user: store.publicUser(u) });
    if (p === "/api/auth/password" && m === "POST") {
      need(u);
      const b = await readBody(req);
      if (!store.verify(u.username, b.current)) throw httpError(400, "Your current password isn't right.");
      store.setPassword(u.id, b.password);
      store.log(u, "password-changed");
      return send(res, 200, { token: store.startSession(u), user: store.publicUser(u) });
    }
    if (p === "/api/auth/profile" && m === "PATCH") {
      need(u);
      const b = await readBody(req);
      const { name, email, bio, avatar } = b;
      return send(res, 200, { user: store.publicUser(store.updateUser(u.id, { name, email, bio, avatar })) });
    }

    // ---------------------------------------------------------- organization
    // what the pages need to know about AI (never the key): whether it's on, ready and which parts are
    if (p === "/api/org" && m === "GET") { const c = aiCfg(); return send(res, 200, { ...store.org, ai: { enabled: c.enabled, ready: ai.ready(c), features: c.features } }); }
    if (p === "/api/org" && m === "PUT") {
      need(u, "admin");
      const b = await readBody(req);
      store.log(u, "org-updated");
      delete b.member_tags; // changed only through PUT /api/users/tags, which updates members too
      delete b.ai; // changed only through PUT /api/ai/settings
      return send(res, 200, store.setOrg(b));
    }
    if (p === "/api/activity") { need(u, "admin"); return send(res, 200, store.activity(q.limit === "all" ? Infinity : Number(q.limit) || 200)); }
    if (p === "/api/admin/dashboard") { need(u, "admin"); return send(res, 200, store.dashboard(q.days)); }
    if (p === "/api/stats") {
      need(u, "admin");
      const by = (k) => [...store.items.values()].reduce((o, it) => ((o[it[k]] = (o[it[k]] || 0) + 1), o), {});
      return send(res, 200, { users: store.users.length, by_role: store.users.reduce((o, x) => ((o[x.role] = (o[x.role] || 0) + 1), o), {}),
        items: store.items.size, by_type: by("type"), by_access: by("access"),
        views: [...store.items.values()].reduce((s, it) => s + (it.views || 0), 0) });
    }
    if (p === "/api/publish-github" && m === "POST") {
      need(u, "admin");
      const b = await readBody(req);
      if (!b.repo || !b.token) throw httpError(400, "Enter the repository and a GitHub token.");
      try {
        // the token is used for this request only and never written anywhere
        const r = await publishToGitHub({ store, distDir, repo: b.repo, token: b.token, branch: b.branch || "", api: githubApi, known: ai.secrets() });
        store.log(u, "pages-export", { repo: r.repo, items: r.items });
        store.setHosting({ target: "github", github: { repo: r.repo, branch: r.branch }, last: { target: "github", to: r.repo, site: r.pages, items: r.items } });
        return send(res, 200, r);
      } catch (e) { throw httpError(e.status && e.status < 500 ? (e.status === 401 ? 400 : e.status) : 502, redact(e.message, [b.token])); }
    }
    // ---------------------------------------------------------- AI
    if (p === "/api/ai/settings") {
      need(u, "admin");
      if (m === "PUT") {
        const b = await readBody(req);
        const c = aiCfg();
        const next = cleanSettings(b, c);
        store.org = { ...store.org, ai: next };
        store.setOrg({});
        store.log(u, next.enabled !== c.enabled ? (next.enabled ? "ai-on" : "ai-off") : "ai-settings");
      }
      return send(res, 200, aiView());
    }
    if (p === "/api/ai/key") {
      need(u, "admin");
      const pv = (url.searchParams.get("provider") || aiCfg().provider);
      if (m === "PUT") { const b = await readBody(req); ai.setKey(b.provider || pv, b.key, !!b.remember); store.log(u, "ai-key", { provider: b.provider || pv, kept: b.remember ? "saved" : "memory" }); }
      else if (m === "DELETE") { ai.clearKey(pv); store.log(u, "ai-key-removed", { provider: pv }); }
      return send(res, 200, aiView());
    }
    if (p === "/api/ai/models" && m === "POST") {
      need(u, "admin");
      const b = await readBody(req);
      return send(res, 200, { models: await ai.models(cleanSettings(b, aiCfg())) });
    }
    if (p === "/api/ai/test" && m === "POST") {
      need(u, "admin");
      const text = await ai.run(aiCfg(), { system: "Reply with the single word: ready", user: "Are you there?", max: 1000 });
      return send(res, 200, { ok: true, text });
    }
    if (p === "/api/ai" && m === "POST") {
      need(u);
      const c = aiCfg();
      if (!c.enabled) throw httpError(403, "AI is turned off for this organization.");
      const b = await readBody(req);
      const t = TASKS[b.task];
      if (!t) throw httpError(400, "Unknown AI task.");
      if (!c.features[t.feature]) throw httpError(403, "An administrator has turned this AI feature off.");
      if (["describe", "survey"].includes(b.task)) need(u, "creator");
      ai.limit(u.id);
      if (b.task === "describe") b.existingTags = [...new Set([...store.items.values()].flatMap((it) => it.tags || []))].slice(0, 300);
      const result = await ai.run(c, t.build(b));
      store.log(u, "ai-use", { task: b.task });
      return send(res, 200, { result });
    }
    if (p === "/api/hosting") {
      need(u, "admin");
      if (m === "PUT") return send(res, 200, store.setHosting(await readBody(req)));
      return send(res, 200, { ...store.hosting, trust_proxy: trustProxy });
    }
    if (p === "/api/publish-cloud" && m === "POST") {
      need(u, "admin");
      const b = await readBody(req);
      try {
        // keys and SAS URLs are used for this request only and never written anywhere
        const r = await publishToCloud({ store, distDir, to: b, cloudfrontApi, known: ai.secrets() });
        store.log(u, "pages-export", { to: r.to, items: r.items });
        const saved = b.kind === "s3" ? { s3: b } : { azure: { ...b, account_url: String(b.sas || "").split("?")[0] } };
        store.setHosting({ target: b.kind, ...saved, last: { target: b.kind, to: r.to, site: r.site, items: r.items } });
        return send(res, 200, r);
      } catch (e) { throw httpError(e.status && e.status < 500 ? e.status : 502, redact(e.message, [b.key, b.secret, b.session, b.sas])); }
    }
    if (p === "/api/export-pages" && m === "POST") {
      need(u, "admin");
      const b = await readBody(req);
      const out = path.resolve(b.out || path.join(ROOT, "pages"));
      const r = await exportSite({ store, distDir, outDir: out, known: ai.secrets() });
      store.log(u, "pages-export", { out, items: r.items });
      store.setHosting({ target: "folder", folder: { out }, last: { target: "folder", to: out, items: r.items } });
      return send(res, 200, r);
    }

    // ---------------------------------------------------------- users
    if (seg[0] === "users") {
      if (m === "GET" && !seg[1]) {
        need(u);
        // everyone signed in sees names (for owners and sharing); only admins see roles, emails and status
        return send(res, 200, store.users.map((x) => u.role === "admin" ? store.publicUser(x)
          : { id: x.id, username: x.username, name: x.name, avatar: x.avatar, bio: x.bio, role: x.role }));
      }
      if (seg[1] === "suggest" && m === "GET") {
        need(u, "admin");
        return send(res, 200, { username: store.suggestUsername(q.name || "", String(q.taken || "").split(",").filter(Boolean)), patterns: PATTERNS });
      }
      if (seg[1] === "tags" && m === "PUT") {
        need(u, "admin");
        const b = await readBody(req);
        const tags = store.setMemberTags(b.tags, b.renames);
        store.log(u, "member-tags", { tags: tags.length });
        return send(res, 200, { tags, org: store.org });
      }
      if (seg[1] === "bulk" && m === "POST") {
        need(u, "admin");
        const b = await readBody(req);
        const rows = Array.isArray(b.users) ? b.users.slice(0, 1000) : [];
        if (!rows.length) throw httpError(400, "Send at least one member.");
        const out = [];
        for (const [i, r] of rows.entries()) {
          const name = String(r.name || [r.first_name, r.last_name].filter(Boolean).join(" ")).replace(/\s+/g, " ").trim();
          try {
            if (!name) throw httpError(400, "Give a name.");
            const role = String(r.role || b.role || "viewer").trim().toLowerCase().replace(/^administrator$/, "admin");
            const password = tempPassword();
            const nu = store.createUser({ name, email: r.email || "", role, username: String(r.username || "").trim() || store.suggestUsername(name), password, must_change_password: true, tags: String(r.tags || "").split(/[;|]/) }, { convention: true });
            const teams = String(r.teams || r.team || "").split(/[;|]/).map((x) => x.trim().toLowerCase()).filter(Boolean);
            const joined = [];
            for (const tn of teams) { const t = store.teams.find((x) => x.name.toLowerCase() === tn); if (t) { store.updateTeam(t, { members: [...t.members, nu.id] }); joined.push(t.name); } }
            store.log(u, "user-created", { target: nu.username, role: nu.role, bulk: true });
            out.push({ row: i + 1, ok: true, name: nu.name, username: nu.username, email: nu.email, role: nu.role, password, teams: joined });
          } catch (e) { out.push({ row: i + 1, ok: false, name, username: r.username || "", error: e.message }); }
        }
        store.log(u, "users-bulk", { added: out.filter((x) => x.ok).length, failed: out.filter((x) => !x.ok).length });
        return send(res, 200, { results: out });
      }
      if (m === "POST" && !seg[1]) {
        need(u, "admin");
        const b = await readBody(req);
        const nu = store.createUser({ ...b, must_change_password: b.must_change_password !== false }, { convention: true });
        store.log(u, "user-created", { target: nu.username, role: nu.role });
        return send(res, 200, store.publicUser(nu));
      }
      if (seg[1] && m === "PATCH") {
        need(u, "admin");
        const b = await readBody(req);
        const r = store.updateUser(seg[1], b);
        store.log(u, "user-updated", { target: r.username, ...("role" in b ? { role: b.role } : {}), ...("disabled" in b ? { disabled: b.disabled } : {}) });
        return send(res, 200, store.publicUser(r));
      }
      if (seg[1] && seg[2] === "password" && m === "POST") {
        need(u, "admin");
        const b = await readBody(req);
        store.setPassword(seg[1], b.password, { mustChange: true });
        store.log(u, "password-reset", { target: store.userById(seg[1])?.username });
        return send(res, 200, { ok: true });
      }
      if (seg[1] && m === "DELETE") {
        need(u, "admin");
        if (seg[1] === u.id) throw httpError(400, "You can't delete your own account.");
        const target = store.userById(seg[1]);
        store.deleteUser(seg[1], q.transfer || null);
        store.log(u, "user-deleted", { target: target?.username, transfer: q.transfer || null });
        return send(res, 200, { ok: true });
      }
    }

    // ---------------------------------------------------------- teams
    if (seg[0] === "teams") {
      need(u);
      if (!seg[1] && m === "GET") return send(res, 200, store.listTeams(u));
      if (!seg[1] && m === "POST") {
        need(u, "creator");
        const t = store.createTeam(u, await readBody(req));
        store.log(u, "team-created", { team: t.id, name: t.name });
        return send(res, 200, store.teamSummary(t));
      }
      const t = store.teamById(seg[1]);
      if (!t || (u.role !== "admin" && !t.members.includes(u.id))) throw httpError(404, "That team doesn't exist or you're not in it.");
      if (m === "GET") return send(res, 200, store.teamSummary(t));
      if (!store.canManageTeam(t, u)) throw httpError(403, "Only the team's owner or an administrator can change the team.");
      if (m === "PATCH") {
        const b = await readBody(req);
        store.updateTeam(t, b);
        store.log(u, "team-updated", { team: t.id, ...(b.members ? { members: t.members.length } : {}) });
        return send(res, 200, store.teamSummary(t));
      }
      if (m === "DELETE") { store.deleteTeam(t.id); store.log(u, "team-deleted", { team: t.id, name: t.name }); return send(res, 200, { ok: true }); }
    }

    // ---------------------------------------------------------- items
    if (seg[0] === "items") {
      if (!seg[1] && m === "GET") {
        if (anonymousBlocked(u)) throw httpError(401, "Sign in to see this organization's content.");
        const opts = { ...q };
        if (q.mine) { need(u); opts.owner = u.id; }
        return send(res, 200, store.listItems(u, opts));
      }
      if (!seg[1] && m === "POST") {
        need(u, "creator");
        const b = await readBody(req);
        const it = store.createItem(u, b);
        if (it.type === "project") it.data = { versions: [], editing: null, layers: b.data?.layers ?? null, crs: b.data?.crs || null };
        if (b.type === "layer" && b.geojson) store.writeLayer(it, b.geojson);
        if (it.type === "field") store.syncFieldLayer(it, u);
        store.log(u, "item-created", { item: it.id, type: it.type, title: it.title });
        return send(res, 200, it);
      }
      const iid = seg[1];
      if (!seg[2]) {
        if (m === "GET") {
          if (anonymousBlocked(u)) throw httpError(401, "Sign in to see this organization's content.");
          const it = viewable(iid, u);
          if (q.view) countView(it, u, req);
          return send(res, 200, { ...store.summary(it), data: it.data, can_edit: store.canEdit(it, u), can_manage: store.canManage(it, u) });
        }
        if (m === "PUT" || m === "PATCH") {
          const it = editable(iid, u);
          const b = await readBody(req);
          if (b.owner !== undefined && u.role !== "admin") delete b.owner;
          if (it.type === "project") delete b.data; // versions and editing change only through their own routes
          if (("access" in b || "teams" in b) && !store.canManage(it, u)) throw httpError(403, "Only the owner or an administrator can change who this is shared with.");
          store.updateItem(it, { ...b, _by: u });
          if (it.type === "field" && "data" in b) store.syncFieldLayer(it, u);
          if ("access" in b || "teams" in b) store.log(u, "item-shared", { item: it.id, access: it.access, teams: it.teams?.length || 0 });
          return send(res, 200, { ...store.summary(it), data: it.data, can_edit: true, can_manage: store.canManage(it, u) });
        }
        if (m === "DELETE") {
          const it = editable(iid, u);
          if (!store.canManage(it, u)) throw httpError(403, "Only the owner or an administrator can delete this item.");
          store.deleteItem(iid);
          store.log(u, "item-deleted", { item: iid, title: it.title });
          return send(res, 200, { ok: true });
        }
      }
      if (seg[2] === "data" && m === "GET") {
        const it = viewable(iid, u);
        const f = store.layerPath(it.id);
        if (it.type !== "layer" || !fs.existsSync(f)) throw httpError(404, "This item has no features.");
        res.writeHead(200, { "Content-Type": "application/geo+json", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-cache" });
        return fs.createReadStream(f).pipe(res);
      }
      if (seg[2] === "data" && m === "PUT") {
        const it = editable(iid, u);
        if (it.type !== "layer") throw httpError(400, "Only layers hold features.");
        store.writeLayer(it, await readBody(req));
        store.log(u, "layer-updated", { item: it.id });
        return send(res, 200, store.summary(it));
      }
      if (seg[2] === "copy" && m === "POST") {
        need(u, "creator");
        const src = viewable(iid, u);
        if (src.type === "project") throw httpError(400, "Open the project in Magis desktop and share it again to copy it.");
        const b = await readBody(req);
        const it = store.createItem(u, { ...src, title: b.title || `${src.title} (copy)`, access: "private", data: structuredClone(src.data) });
        if (src.type === "layer" && fs.existsSync(store.layerPath(src.id))) fs.copyFileSync(store.layerPath(src.id), store.layerPath(it.id));
        store.log(u, "item-copied", { item: it.id, from: src.id });
        return send(res, 200, it);
      }
      // Magis projects: one editor at a time, every share a version
      if (seg[2] && ["package", "edit", "heartbeat", "release"].includes(seg[2])) {
        const it = viewable(iid, u);
        if (it.type !== "project") throw httpError(400, "Only Magis projects have packages.");
        if (seg[2] === "package" && m === "GET") {
          const vs = it.data?.versions || [];
          const v = q.v ? Number(q.v) : vs[vs.length - 1]?.v;
          const f = v && vs.some((x) => x.v === v) ? store.projectFile(it.id, v) : null;
          if (!f || !fs.existsSync(f)) throw httpError(404, "That version isn't on the portal.");
          res.writeHead(200, { "Content-Type": "application/zip", "Content-Length": fs.statSync(f).size, "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store",
            "Content-Disposition": `attachment; filename="${it.title.replace(/[^\w.-]+/g, "_")}-v${v}.magisx"` });
          return fs.createReadStream(f).pipe(res);
        }
        if (!store.canEdit(it, u)) throw httpError(403, "You can open this project, but changing it needs a Creator account in one of its teams.");
        if (seg[2] === "package" && m === "PUT") {
          const meta = q.meta ? JSON.parse(q.meta) : {};
          const ver = store.addVersion(it, u, await readBody(req, true, maxProject), q.note || "", meta);
          store.log(u, "project-version", { item: it.id, version: ver.v });
          return send(res, 200, store.summary(it));
        }
        if (seg[2] === "edit" && m === "POST") {
          const b = await readBody(req);
          try { store.startEditing(it, u, b); } catch (e) {
            if (e.detail) return send(res, 409, { error: e.message, ...e.detail });
            throw e;
          }
          store.log(u, "project-edit", { item: it.id, took_over: it.data.editing.took_over || undefined });
          return send(res, 200, store.summary(it));
        }
        if (seg[2] === "heartbeat" && m === "POST") return send(res, 200, { editing: store.heartbeat(it, u), project: store.projectInfo(it) });
        if (seg[2] === "release" && m === "POST") { store.stopEditing(it, u); store.log(u, "project-done", { item: it.id }); return send(res, 200, store.summary(it)); }
      }
      if (seg[2] === "dependents") { viewable(iid, u); return send(res, 200, store.dependents(iid)); }

      // field apps: attachments, submissions, and changing them
      if (seg[2] && ["attachments", "submit", "submissions"].includes(seg[2])) {
        if (anonymousBlocked(u)) throw httpError(401, "Sign in to use this field app.");
        const app = store.items.get(iid);
        if (!app || app.type !== "field" || !(store.canView(app, u) || store.canSubmit(app, u))) throw httpError(404, "That field app doesn't exist or isn't shared with you.");
        const layer = store.items.get(app.data?.layer) || store.syncFieldLayer(app, store.userById(app.owner));
        const d = app.data || {};
        if (d.settings?.closed && m === "POST") throw httpError(403, d.settings.closed_message || "This field app isn't taking submissions right now.");
        if (seg[2] === "attachments" && m === "POST") {
          if (!store.canSubmit(app, u)) throw httpError(403, "You can't send submissions to this app.");
          if (!u) anonLimit(req);
          const type = (req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
          const ext = Object.entries(ATTACH_TYPES).find(([, t]) => t === type)?.[0];
          if (!ext) throw httpError(415, "Attach photos, PDFs, Office documents, text, audio or video.");
          const buf = await readBody(req, true, MAX_ATTACHMENT);
          if (!buf.length) throw httpError(400, "That file is empty.");
          const name = store.saveFile(buf, ext === "jpeg" ? "jpg" : ext);
          let orig = name;
          try { orig = decodeURIComponent(String(req.headers["x-filename"] || "")).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").slice(0, 120) || name; } catch { /* keep the stored name */ }
          return send(res, 200, { url: `api/files/${name}`, name: orig, type, size: buf.length });
        }
        if (seg[2] === "submit" && m === "POST") {
          if (!store.canSubmit(app, u)) throw httpError(403, "You can't send submissions to this app.");
          if (!u) anonLimit(req);
          const b = await readBody(req);
          const props = Store.cleanAnswers(d.questions, b.answers || {});
          const geom = Store.cleanGeometry(b.geometry, d.geometry || "point");
          if (!geom && d.settings?.location_required !== false) throw httpError(400, "Add the location.");
          const files = (Array.isArray(b.attachments) ? b.attachments : []).slice(0, 30).filter((a) => /^api\/files\/[A-Za-z0-9]+\.[a-z0-9]{2,5}$/.test(a?.url || ""))
            .map((a) => ({ url: a.url, name: String(a.name || "").slice(0, 120), type: String(a.type || ""), size: store.fileSize(a.url.slice(10)), question: String(a.question || "").slice(0, 60) }));
          for (const q of d.questions || []) if (["photo", "file", "signature"].includes(q.type) && q.required && Store.shown(q, b.answers || {}) && !files.some((a) => a.question === q.name)) throw httpError(400, `Add "${q.label || q.name}".`);
          const f = store.addFeature(layer, { type: "Feature", geometry: geom, properties: { ...props, _submitted_by: u?.username || "anonymous", _submitted_at: new Date().toISOString(),
            _attachments: files.length ? JSON.stringify(files) : null, ...(b.collected_at ? { _collected_at: String(b.collected_at).slice(0, 30) } : {}), ...(Number(b.accuracy) > 0 ? { _accuracy_m: Math.round(Number(b.accuracy) * 10) / 10 } : {}) } });
          store.log(u, "field-submit", { item: app.id, title: app.title, oid: f.id });
          return send(res, 200, { ok: true, id: f.id, message: d.settings?.thanks || "Thanks, your submission was sent." });
        }
        if (seg[2] === "submissions") {
          const scope = store.submissionScope(app, u);
          if (!seg[3] && m === "GET") {
            if (scope === "none") return send(res, 200, { type: "FeatureCollection", features: [], scope });
            let fc = { type: "FeatureCollection", features: [] };
            try { fc = JSON.parse(fs.readFileSync(store.layerPath(layer.id), "utf8")); } catch { /* none yet */ }
            if (scope === "own") fc.features = fc.features.filter((x) => u && String(x.properties?._submitted_by).toLowerCase() === u.username.toLowerCase());
            return send(res, 200, { ...fc, scope });
          }
          if (seg[3] && (m === "PATCH" || m === "DELETE")) {
            need(u);
            const cur = store.feature(layer, seg[3]);
            if (!cur) throw httpError(404, "That submission isn't in the layer.");
            const mine = String(cur.properties?._submitted_by).toLowerCase() === u.username.toLowerCase();
            if (!store.canEdit(app, u) && !(mine && d.settings?.edit_own)) throw httpError(403, "You can change only your own submissions, when the app allows it.");
            if (m === "DELETE") { store.editFeature(layer, seg[3], null); store.log(u, "field-delete", { item: app.id, oid: Number(seg[3]) }); return send(res, 200, { ok: true }); }
            const b = await readBody(req);
            const patch = {};
            if (b.answers) patch.properties = Store.cleanAnswers(d.questions, { ...cur.properties, ...b.answers });
            if (b.geometry !== undefined) patch.geometry = Store.cleanGeometry(b.geometry, d.geometry || "point");
            if (Array.isArray(b.attachments)) patch.properties = { ...(patch.properties || {}), _attachments: JSON.stringify(b.attachments.filter((a) => /^api\/files\/[A-Za-z0-9]+\.[a-z0-9]{2,5}$/.test(a?.url || ""))) };
            const r = store.editFeature(layer, seg[3], patch);
            store.log(u, "field-edit", { item: app.id, oid: Number(seg[3]) });
            return send(res, 200, r);
          }
        }
      }
    }

    // ---------------------------------------------------------- uploads
    if (p === "/api/uploads" && m === "POST") {
      need(u, "creator");
      const ext = IMAGE_TYPES[(req.headers["content-type"] || "").split(";")[0]];
      if (!ext) throw httpError(415, "Upload PNG, JPEG, GIF or WebP images.");
      const name = store.saveFile(await readBody(req, true), ext);
      return send(res, 200, { url: `api/files/${name}`, name });
    }
    if (seg[0] === "files" && seg[1] && m === "GET") {
      const f = store.filePath(seg[1]);
      if (!f || !fs.existsSync(f)) throw httpError(404, "No such file.");
      const type = ATTACH_TYPES[path.extname(f).slice(1)] || "application/octet-stream";
      res.writeHead(200, { "Content-Type": type, "X-Content-Type-Options": "nosniff", "Cache-Control": "public, max-age=31536000, immutable", "Content-Length": fs.statSync(f).size,
        "Content-Security-Policy": "sandbox; default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'",
        ...(INLINE.test(type) ? {} : { "Content-Disposition": `attachment; filename="${path.basename(f)}"` }) });
      return fs.createReadStream(f).pipe(res);
    }
    throw httpError(404, "No such API route.");
  }

  function staticFile(req, res, url) {
    let rel;
    try { rel = decodeURIComponent(url.pathname); } catch { return send(res, 400, "Bad address"); }
    if (rel === "/" || !path.extname(rel)) rel = "/index.html";
    const root = path.resolve(distDir), f = path.resolve(root, "." + rel);
    if (!f.startsWith(root + path.sep)) return send(res, 403, "Forbidden"); // inside the app's folder, not a sibling like dist-old
    if (!fs.existsSync(f)) {
      if (!fs.existsSync(path.join(distDir, "index.html"))) return send(res, 503, "The web app isn't built yet. Run: npm run build");
      return send(res, 404, "Not found");
    }
    res.writeHead(200, { "Content-Type": MIME[path.extname(f)] || "application/octet-stream", "X-Content-Type-Options": "nosniff",
      "Cache-Control": rel.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache", "Referrer-Policy": "strict-origin-when-cross-origin",
      // other sites can't show the portal in a frame (clickjacking)
      ...(path.extname(f) === ".html" ? { "X-Frame-Options": "SAMEORIGIN", "Content-Security-Policy": "frame-ancestors 'self'" } : {}) });
    fs.createReadStream(f).pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    try {
      if (url.pathname.startsWith("/api/") || url.pathname === "/api") await api(req, res, url);
      else staticFile(req, res, url);
    } catch (e) {
      const status = e.status || 500;
      if (status === 500) console.error(e);
      if (!res.headersSent) send(res, status, { error: status === 500 ? "Something went wrong on the portal server." : e.message });
    }
  });
  server.store = store;
  return server;
}

// Run as a script (not imported)? Compare paths loosely: on Windows the launcher may pass a \\?\ path
// or a different letter case than Node reports for the module itself.
function isMain(arg, url) {
  if (!arg) return false;
  const norm = (p) => {
    let s = path.resolve(String(p).replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, ""));
    return process.platform === "win32" ? s.toLowerCase() : s;
  };
  return norm(arg) === norm(fileURLToPath(url));
}

if (isMain(process.argv[1], import.meta.url)) {
  const port = Number(arg("port", 8790));
  const host = arg("host", "127.0.0.1");
  const server = createServer({ dataDir: arg("data", path.join(ROOT, "data")), distDir: arg("dist", path.join(ROOT, "dist")), ...(process.argv.includes("--trust-proxy") ? { trustProxy: true } : {}) });
  server.listen(port, host, () => {
    console.log(`Magis Enterprise ${VERSION} is running at http://${host === "0.0.0.0" ? "localhost" : host}:${port}`);
    console.log(`Content is stored in ${server.store.dir}`);
    if (server.store.needsSetup()) console.log("Open it in a browser to create the administrator account.");
  });
}
