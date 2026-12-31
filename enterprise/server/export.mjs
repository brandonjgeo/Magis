#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// The public site: everything shared with Everyone, with the layers and images it uses.
//   exportSite      writes it to a folder, for any static host            node server/export.mjs --out pages
//   publishToGitHub commits it to a GitHub repository served by Pages     node server/export.mjs --github owner/name
//                   (the token comes from the GITHUB_TOKEN environment variable and is never saved)
import "./legacy-env.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Store } from "./store.mjs";
import { markStatic, SITE_FORMAT } from "../shared/site.mjs";
import { GitHub } from "../shared/github.mjs";
import { assertNoSecrets, redact } from "../shared/secrets.mjs";
import { azureTarget, s3Target, upload } from "./cloud.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
// images, and the photos and documents attached to field submissions in public layers
const FILE_RE = /api\/files\/([A-Za-z0-9]+\.[a-z0-9]{2,5})/g;

/** What goes on the public site, as [{path, file|content}] relative to the site root. */
export function collectPublic(store, { github = null } = {}) {
  const pub = [...store.items.values()].filter((it) => it.access === "public" && it.type !== "project");
  const ids = new Set(pub.map((it) => it.id));
  const files = new Set();
  const warnings = [];
  const out = [];
  const grab = (s) => { for (const m of String(s).matchAll(FILE_RE)) files.add(m[1]); };
  for (const it of pub) {
    const json = JSON.stringify(it);
    grab(json);
    // a public item that uses a private one shows a gap on the public site
    for (const other of store.items.values()) {
      if (other.id !== it.id && !ids.has(other.id) && json.includes(`"${other.id}"`)) warnings.push(`"${it.title}" uses "${other.title}", which isn't public, so that part won't show.`);
    }
    out.push({ path: `site/items/${it.id}.json`, content: JSON.stringify({ ...store.summary(it), origin: "portal", data: it.data, can_edit: false }) });
    if (it.type === "layer" && fs.existsSync(store.layerPath(it.id))) {
      out.push({ path: `site/layers/${it.id}.geojson`, file: store.layerPath(it.id) });
      if (it.data?.field_app) grab(fs.readFileSync(store.layerPath(it.id), "utf8"));
    }
  }
  grab(JSON.stringify(store.org));
  const owners = new Set(pub.map((it) => it.owner));
  const people = store.users.filter((u) => owners.has(u.id)).map((u) => ({ id: u.id, username: u.username, name: u.name, bio: u.bio, avatar: u.avatar }));
  people.forEach((p) => grab(p.avatar));
  for (const f of files) {
    const src = store.filePath(f);
    if (src && fs.existsSync(src)) out.push({ path: `site/files/${f}`, file: src });
  }
  const org = structuredClone(store.org);
  delete org.hosting;
  delete org.ai; // a static site has no AI
  org.home.featured = (org.home.featured || []).filter((x) => ids.has(x));
  const site = { product: "Magis Enterprise", format: SITE_FORMAT, mode: "static", generated: new Date().toISOString(), github, org, people,
    items: pub.map((it) => ({ ...store.summary(it), origin: "portal" })) };
  return { files: out, site, items: pub.length, images: files.size, warnings: [...new Set(warnings)] };
}

/** The built web app, as [{path, file|content}]; index.html and 404.html are marked static. */
function appFiles(distDir) {
  if (!fs.existsSync(path.join(distDir, "index.html"))) throw Object.assign(new Error("Build the web app first (npm run build)."), { status: 400 });
  const out = [];
  const walk = (d, rel = "") => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (r !== "site") walk(path.join(d, e.name), r); }
      else if (r !== "404.html" && r !== "index.html" && r !== ".nojekyll") out.push({ path: r, file: path.join(d, e.name) });
    }
  };
  walk(distDir);
  const html = markStatic(fs.readFileSync(path.join(distDir, "index.html"), "utf8"));
  return [...out, { path: "index.html", content: html }, { path: "404.html", content: html }, { path: ".nojekyll", content: "" }];
}

export async function exportSite({ store, distDir, outDir, known = [] }) {
  outDir = path.resolve(outDir);
  distDir = path.resolve(distDir);
  const app = appFiles(distDir);
  const pub = collectPublic(store);
  const all = [...app.filter((x) => x.content !== undefined), ...pub.files, { path: "site/site.json", content: JSON.stringify(pub.site) }];
  // a folder is published next, so it gets the same check: nothing is written if any file holds a secret
  await assertNoSecrets(all, known, async (f) => (f.file ? fs.readFileSync(f.file) : ""));
  if (outDir !== distDir) {
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.cpSync(distDir, outDir, { recursive: true });
  }
  fs.rmSync(path.join(outDir, "site"), { recursive: true, force: true });
  for (const f of all) {
    const dest = path.join(outDir, f.path);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (f.file) fs.copyFileSync(f.file, dest); else fs.writeFileSync(dest, f.content);
  }
  return { out: outDir, items: pub.items, files: pub.images, warnings: pub.warnings };
}

/**
 * Commit the public site to a GitHub repository in one commit and turn on Pages if the token can.
 * Items someone made on the GitHub site itself are kept; items this portal published before and
 * no longer shares publicly are removed from the repository.
 */
export async function publishToGitHub({ store, distDir, repo, token, branch = "", api, known = [] }) {
  const gh = new GitHub({ repo, token, branch, known, ...(api ? { api } : {}) });
  const info = await gh.info();
  if (info.role === "viewer") throw Object.assign(new Error(`The token can read ${info.repo} but not change it. Give it "Contents: Read and write" access.`), { status: 403 });
  const app = appFiles(path.resolve(distDir));
  let pub;
  await gh.commit(`Publish ${store.org.name} from Magis Enterprise`, async () => {
    pub = collectPublic(store, { github: { repo: info.repo, branch: info.branch } });
    const old = (await gh.readJSON("site/site.json")) || { items: [] };
    const now = new Set(pub.site.items.map((i) => i.id));
    const kept = (old.items || []).filter((i) => i.origin !== "portal" && !now.has(i.id));
    const gone = (old.items || []).filter((i) => i.origin === "portal" && !now.has(i.id));
    pub.site.items = [...pub.site.items, ...kept].sort((a, b) => (b.modified || "").localeCompare(a.modified || ""));
    pub.site.people = [...pub.site.people, ...(old.people || []).filter((p) => kept.some((i) => i.owner === p.id) && !pub.site.people.some((q) => q.id === p.id))];
    const read = (f) => (f.file ? new Uint8Array(fs.readFileSync(f.file)) : f.content);
    return [
      ...app.map((f) => ({ path: f.path, content: read(f) })),
      ...pub.files.map((f) => ({ path: f.path, content: read(f) })),
      ...gone.flatMap((i) => [{ path: `site/items/${i.id}.json`, delete: true }, ...(i.type === "layer" ? [{ path: `site/layers/${i.id}.geojson`, delete: true }] : [])]),
      { path: "site/site.json", content: JSON.stringify(pub.site) },
    ];
  });
  const pages_on = await gh.enablePages();
  return { repo: info.repo, branch: info.branch, pages: info.pages, pages_on, items: pub.items, files: pub.images, warnings: pub.warnings };
}

/**
 * Upload the public site to cloud storage: { kind: "s3", bucket, region, key, secret, endpoint, prefix, distribution }
 * or { kind: "azure", sas, prefix }. Everything the portal published there before and no longer shares is removed.
 */
export async function publishToCloud({ store, distDir, to, cloudfrontApi, known = [] }) {
  const target = to.kind === "s3" ? s3Target(to) : to.kind === "azure" ? azureTarget(to) : null;
  if (!target) throw Object.assign(new Error("Choose Amazon S3 or Azure Storage."), { status: 400 });
  const app = appFiles(path.resolve(distDir));
  const pub = collectPublic(store);
  const files = [...app, ...pub.files, { path: "site/site.json", content: JSON.stringify(pub.site) }];
  let r, cdn;
  try {
    r = await upload(target, files, { known });
    cdn = to.kind === "s3" && to.distribution ? await target.refreshCdn(to.distribution, cloudfrontApi) : null;
  } catch (e) { e.message = redact(e.message, [...target.secrets, ...known]); throw e; } // errors never repeat a key
  return { to: target.name, site: to.site_url || target.site, items: pub.items, files: pub.images, uploaded: r.uploaded, removed: r.removed, cdn, warnings: pub.warnings };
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
  const a = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
  const store = new Store(path.resolve(ROOT, a("data", process.env.MAGIS_DATA || "data")));
  if (a("s3") || a("azure")) {
    // keys come from the environment, as the AWS and Azure tools take them, and are never saved
    const to = a("s3")
      ? { kind: "s3", bucket: a("s3"), region: a("region", process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || "us-east-1"), key: process.env.AWS_ACCESS_KEY_ID, secret: process.env.AWS_SECRET_ACCESS_KEY, session: process.env.AWS_SESSION_TOKEN || "", endpoint: a("endpoint", ""), prefix: a("prefix", ""), distribution: a("cloudfront", "") }
      : { kind: "azure", sas: a("azure") === "env" ? process.env.AZURE_STORAGE_SAS_URL : a("azure"), prefix: a("prefix", "") };
    if (to.kind === "s3" && (!to.key || !to.secret)) { console.error("Set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY (and AWS_SESSION_TOKEN for temporary keys)."); process.exit(1); }
    try {
      const r = await publishToCloud({ store, distDir: path.resolve(ROOT, a("dist", "dist")), to });
      console.log(`Published ${r.items} public item(s) to ${r.to}: ${r.uploaded} file(s) uploaded, ${r.removed} old file(s) removed.${r.cdn ? ` CloudFront refresh ${r.cdn} started.` : ""}`);
      if (r.site) console.log(`The site: ${r.site}`);
      for (const w of r.warnings) console.log("  note: " + w);
    } catch (e) { console.error(e.message); process.exit(1); }
  } else if (a("github")) {
    const token = process.env.GITHUB_TOKEN;
    if (!token) { console.error("Set GITHUB_TOKEN to a fine-grained token with Contents: Read and write on the repository."); process.exit(1); }
    try {
      const r = await publishToGitHub({ store, distDir: path.resolve(ROOT, a("dist", "dist")), repo: a("github"), token, branch: a("branch", "") });
      console.log(`Published ${r.items} public item(s) to ${r.repo} (${r.branch}).`);
      console.log(r.pages_on ? `GitHub Pages is on: ${r.pages}` : `Turn on Pages in the repository: Settings > Pages > Deploy from a branch > ${r.branch} / (root). Then it's at ${r.pages}`);
      for (const w of r.warnings) console.log("  note: " + w);
    } catch (e) { console.error(e.message); process.exit(1); }
  } else {
    const out = path.resolve(ROOT, a("out", "pages"));
    const r = await exportSite({ store, distDir: path.resolve(ROOT, a("dist", out)), outDir: out });
    console.log(`Exported ${r.items} public item(s) and ${r.files} file(s) to ${r.out}`);
    for (const w of r.warnings) console.log("  note: " + w);
  }
}
