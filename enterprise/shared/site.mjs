// SPDX-License-Identifier: Apache-2.0
// The published-site format, shared by the portal server's export, the web app's GitHub mode and
// the Node publishing command. GIS Pro desktop writes the same files from Python (portal_github.py).
//
//   index.html, assets/      the web app (index.html carries <meta name="gispro-mode" content="static">)
//   site/site.json           org, people and a summary of every item, newest first
//   site/items/<id>.json     one item: its summary plus data
//   site/layers/<id>.geojson hosted layer features (WGS84)
//   site/files/<name>        uploaded images

export const SITE_FORMAT = 1;
export const ITEM_TYPES = ["webmap", "story", "dashboard", "portfolio", "field", "layer"];
export const IMAGE_TYPES = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

export const DEFAULT_ORG = {
  name: "GIS Pro Enterprise",
  tagline: "Maps, stories and dashboards from our GIS team",
  logo: "",
  show_logo: true,
  member_tags: [],
  theme: { preset: "harbor", brand: "#0a6cff", accent: "#00a37a", header: "#0f1b2d", header_text: "#ffffff", bg: "#f5f6f8", surface: "#ffffff", text: "#1c1f24", radius: 12, font: "system", mode: "light" },
  home: { title: "", subtitle: "", banner: "", featured: [], show_recent: true, show_public_gallery: true },
  settings: { anonymous_access: true, default_access: "org", allow_public: true },
};

export function mergeDeep(a, b) {
  if (!b || typeof b !== "object" || Array.isArray(b)) return b === undefined ? a : b;
  const out = { ...(a && typeof a === "object" && !Array.isArray(a) ? a : {}) };
  for (const [k, v] of Object.entries(b)) out[k] = v && typeof v === "object" && !Array.isArray(v) ? mergeDeep(out[k], v) : v;
  return out;
}

const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
export function newId(n = 14) {
  const b = new Uint8Array(n);
  globalThis.crypto.getRandomValues(b);
  return [...b].map((x) => ALNUM[x % ALNUM.length]).join("");
}
export const nowIso = () => new Date().toISOString();

/** Geometry type, feature count, bounds and field types of a FeatureCollection. */
export function describeFeatures(fc) {
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  const kinds = new Set();
  const fields = new Map();
  const walk = (c) => {
    if (typeof c[0] === "number") { minx = Math.min(minx, c[0]); maxx = Math.max(maxx, c[0]); miny = Math.min(miny, c[1]); maxy = Math.max(maxy, c[1]); }
    else for (const x of c) walk(x);
  };
  for (const f of fc.features) {
    const g = f?.geometry;
    if (g?.coordinates) { walk(g.coordinates); kinds.add(/Polygon/.test(g.type) ? "polygon" : /LineString/.test(g.type) ? "line" : "point"); }
    for (const [k, v] of Object.entries(f?.properties || {})) {
      if (k.startsWith("__")) continue;
      const t = v === null || v === undefined ? null : typeof v === "number" ? "number" : typeof v === "boolean" ? "boolean" : /^\d{4}-\d\d-\d\d/.test(String(v)) ? "date" : "string";
      const prev = fields.get(k);
      if (!prev || prev === null) fields.set(k, t); else if (t && prev !== t) fields.set(k, "string");
    }
  }
  return {
    geometry: kinds.size === 1 ? [...kinds][0] : kinds.size ? "mixed" : null,
    count: fc.features.length,
    bounds: isFinite(minx) ? [minx, miny, maxx, maxy] : null,
    fields: [...fields].map(([name, type]) => ({ name, type: type || "string" })),
  };
}

/** What lists show: the item without its data, plus layer stats or a web map's layer count. */
export function summarize(it) {
  const { data, ...rest } = it;
  const s = { ...rest, owner_name: it.owner_name || it.owner, owner_username: it.owner_username || it.owner };
  if (it.type === "webmap") s.layers = data?.layers?.length ?? 0;
  if (it.type === "layer") s.layer = { kind: data?.kind, geometry: data?.geometry, count: data?.count, bounds: data?.bounds };
  if (it.type === "field") s.field = it.field || { layer: data?.layer || null, questions: data?.questions?.length || 0, submissions: 0 };
  return s;
}

export function emptySite(github, orgName) {
  return { product: "GIS Pro Enterprise", format: SITE_FORMAT, mode: "static", github: github || null, generated: nowIso(),
    org: mergeDeep(DEFAULT_ORG, orgName ? { name: orgName } : {}), people: [], items: [] };
}

export function markStatic(html) {
  return html.includes('name="gispro-mode"') ? html : html.replace("<head>", '<head>\n    <meta name="gispro-mode" content="static" />');
}

const enc = new TextEncoder();
const json = (x) => JSON.stringify(x);

/**
 * Edits a published site in a GitHub repository. Each method is one commit; site.json is re-read
 * inside the commit so two people publishing at once don't overwrite each other.
 */
export class GitHubSite {
  constructor(gh, user) { this.gh = gh; this.user = user; this.site = null; }

  async load() {
    this.site = (await this.gh.readJSON("site/site.json")) || null;
    return this.site;
  }

  async #edit(message, change, extra = []) {
    let result;
    await this.gh.commit(message, async () => {
      const site = (await this.gh.readJSON("site/site.json")) || emptySite({ repo: this.gh.repo, branch: this.gh.branch });
      site.github = { repo: this.gh.repo, branch: this.gh.branch };
      const files = typeof extra === "function" ? await extra(site) : extra;
      result = await change(site, files);
      site.generated = nowIso();
      return [...files, { path: "site/site.json", content: json(site) }];
    });
    return result;
  }

  #person(site) {
    const u = this.user;
    if (!u) return;
    site.people = (site.people || []).filter((p) => p.id !== u.id);
    site.people.push({ id: u.id, username: u.username, name: u.name, avatar: u.avatar || "", bio: u.bio || "" });
  }

  /** Create or replace an item. `files` are extra files committed with it (layer data, images). */
  async saveItem(item, files = []) {
    const verb = item.created ? "Update" : "Publish";
    const it = { ...item };
    if (!ITEM_TYPES.includes(it.type)) throw new Error("Unknown item type.");
    it.id = it.id || newId();
    it.access = "public";
    it.modified = nowIso();
    it.created = it.created || it.modified;
    it.views = it.views || 0;
    if (!it.owner && this.user) Object.assign(it, { owner: this.user.id, owner_name: this.user.name, owner_username: this.user.username });
    it.tags = it.tags || [];
    for (const k of ["summary", "description", "thumbnail"]) it[k] = it[k] || "";
    await this.#edit(`${verb} ${it.type} "${it.title}"`, (site) => {
      site.items = [summarize(it), ...(site.items || []).filter((x) => x.id !== it.id)];
      if (it.owner === this.user?.id) this.#person(site);
      this.site = site;
    }, [{ path: `site/items/${it.id}.json`, content: json({ ...summarize(it), data: it.data ?? {}, can_edit: false }) }, ...files]);
    return it;
  }

  /** A hosted layer: features plus the item, in one commit. */
  async saveLayer(item, fc) {
    const it = { ...item, type: "layer", id: item.id || newId() };
    it.data = { ...(it.data || {}), kind: "vector", ...describeFeatures(fc) };
    return this.saveItem(it, [{ path: `site/layers/${it.id}.geojson`, content: json(fc) }]);
  }

  async deleteItem(id) {
    await this.#edit(`Remove item ${id}`, (site) => {
      site.items = (site.items || []).filter((x) => x.id !== id);
      site.org.home.featured = (site.org.home?.featured || []).filter((x) => x !== id);
      this.site = site;
    }, async () => {
      const out = [{ path: `site/items/${id}.json`, delete: true }];
      if ((await this.gh.read(`site/layers/${id}.geojson`)) != null) out.push({ path: `site/layers/${id}.geojson`, delete: true });
      return out;
    });
  }

  async setOrg(patch) {
    return this.#edit("Update the site's organization settings", (site) => { site.org = mergeDeep(site.org, patch); this.site = site; return site.org; });
  }

  /** An image upload: returns the api/files/ URL the app uses everywhere (it maps to site/files/). */
  async upload(bytes, type) {
    const ext = IMAGE_TYPES[type];
    if (!ext) throw new Error("Upload a PNG, JPEG, GIF or WebP image.");
    const name = `${newId(16)}.${ext}`;
    await this.gh.commit(`Upload ${name}`, async () => [{ path: `site/files/${name}`, content: bytes }]);
    return `api/files/${name}`;
  }

  /**
   * Put the web app in the repository (or update it): `app` is [{path, content}] from the built dist/.
   * Keeps site/ as it is, and creates site.json if this is a new site.
   */
  async installApp(app, orgName) {
    return this.#edit("Install the GIS Pro site app", (site) => { if (orgName && !site.items?.length) site.org.name = orgName; this.site = site; }, async () => {
      const out = [];
      for (const f of app) {
        if (f.path.startsWith("site/")) continue;
        if (f.path === "index.html") {
          const html = markStatic(typeof f.content === "string" ? f.content : new TextDecoder().decode(f.content));
          out.push({ path: "index.html", content: html }, { path: "404.html", content: html });
        } else if (f.path !== "404.html") out.push(f);
      }
      out.push({ path: ".nojekyll", content: enc.encode("") });
      return out;
    });
  }
}
