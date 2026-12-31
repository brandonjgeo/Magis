// A stand-in for the parts of the GitHub REST API that publishing uses, for tests.
// Nothing here talks to GitHub. Tokens: "write-token" can push, "admin-token" is a repo admin,
// "read-token" can only read. Run alone with: node server/test/mock-github.mjs --port 8799
// It also serves the branch at /pages/, standing in for GitHub Pages, for browser tests.
import http from "node:http";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function createMockGitHub({ owner = "example-org", name = "gis", empty = true } = {}) {
  const blobs = new Map(), trees = new Map(), commits = new Map();
  const refs = new Map();
  const log = [];
  let pages = false;
  const sha = (s) => createHash("sha1").update(s).digest("hex");
  const files = (commitSha) => (commitSha ? new Map(trees.get(commits.get(commitSha).tree)) : new Map());
  const putTree = (m) => { const s = sha("tree" + JSON.stringify([...m].sort())); trees.set(s, m); return s; };
  const putCommit = (tree, parents, message) => { const s = sha("commit" + tree + parents.join() + message + Math.random()); commits.set(s, { tree, parents, message }); log.push(message); return s; };
  const users = { "write-token": { login: "casey", name: "Casey Creator", push: true }, "admin-token": { login: "adrian", name: "Adrian Admin", push: true, admin: true }, "read-token": { login: "val", name: "Val Viewer" } };
  const repo = `${owner}/${name}`;

  const server = http.createServer(async (req, res) => {
    const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, X-GitHub-Api-Version", "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE" };
    const send = (code, body, type = "application/json") => { res.writeHead(code, { "Content-Type": type, ...cors }); res.end(type === "application/json" ? JSON.stringify(body) : body); };
    if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
    if (req.url.startsWith("/pages/") || req.url === "/pages") {
      const f = decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/^\/pages\/?/, "") || "index.html";
      const s = files(refs.get("main")).get(f);
      const types = { html: "text/html", js: "text/javascript", css: "text/css", json: "application/json", geojson: "application/json", png: "image/png", jpg: "image/jpeg", svg: "image/svg+xml", woff2: "font/woff2" };
      if (!s) return send(404, "Not found", "text/plain");
      res.writeHead(200, { "Content-Type": types[f.split(".").pop()] || "application/octet-stream", "Cache-Control": "no-store" });
      return res.end(blobs.get(s));
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    const u = users[(req.headers.authorization || "").replace(/^Bearer /, "")];
    const url = new URL(req.url, "http://x");
    const p = decodeURIComponent(url.pathname);
    if (!u) return send(401, { message: "Bad credentials" });
    const canWrite = !!u.push;
    const base = `/repos/${repo}`;
    if (p === "/user") return send(200, { login: u.login, name: u.name, avatar_url: "" });
    if (!p.startsWith(base)) return send(404, { message: "Not Found" });
    const rest = p.slice(base.length);
    if (req.method !== "GET" && !canWrite) return send(403, { message: "Resource not accessible by personal access token" });
    const head = refs.get("main");
    if (rest === "" && req.method === "GET")
      return send(200, { full_name: repo, name, owner: { login: owner }, private: false, html_url: `https://github.com/${repo}`, default_branch: "main", size: head ? 10 : 0, permissions: { admin: !!u.admin, push: !!u.push, pull: true } });
    if (rest.startsWith("/contents/") && req.method === "GET") {
      const f = files(head).get(rest.slice(10));
      return f ? send(200, blobs.get(f), "application/vnd.github.raw") : send(404, { message: "Not Found" });
    }
    if (rest.startsWith("/contents/") && req.method === "PUT") {
      const b = Buffer.from(body.content, "base64"); const bs = sha(b); blobs.set(bs, b);
      const m = files(head); m.set(rest.slice(10), bs);
      refs.set("main", putCommit(putTree(m), head ? [head] : [], body.message));
      return send(201, { content: { path: rest.slice(10) } });
    }
    if (rest === "/git/ref/heads/main") return head ? send(200, { object: { sha: head } }) : send(409, { message: "Git Repository is empty." });
    if (rest.startsWith("/git/commits/") && req.method === "GET") { const c = commits.get(rest.slice(13)); return c ? send(200, { sha: rest.slice(13), tree: { sha: c.tree } }) : send(404, {}); }
    if (rest === "/git/blobs") { const b = Buffer.from(body.content, "base64"); const s = sha(b); blobs.set(s, b); return send(201, { sha: s }); }
    if (rest === "/git/trees") {
      const m = new Map(trees.get(body.base_tree) || []);
      for (const e of body.tree) { if (e.sha === null) m.delete(e.path); else m.set(e.path, e.sha); }
      return send(201, { sha: putTree(m) });
    }
    if (rest === "/git/commits" && req.method === "POST") return send(201, { sha: putCommit(body.tree, body.parents, body.message) });
    if (rest === "/git/refs/heads/main" && req.method === "PATCH") {
      if (!commits.get(body.sha)?.parents.includes(head) && !body.force) return send(422, { message: "Update is not a fast forward" });
      refs.set("main", body.sha);
      return send(200, { object: { sha: body.sha } });
    }
    if (rest === "/pages" && req.method === "POST") { if (!u.admin) return send(403, { message: "Must have admin rights" }); if (pages) return send(409, { message: "exists" }); pages = true; return send(201, {}); }
    send(404, { message: "Not Found" });
  });
  return {
    server, repo, log,
    get pages() { return pages; },
    file: (f) => { const s = files(refs.get("main")).get(f); return s ? blobs.get(s).toString() : null; },
    paths: () => [...files(refs.get("main")).keys()].sort(),
    /** Someone else commits a file, to test that publishing rebuilds on a moved branch. */
    outsideCommit(pathName, text) {
      const h = refs.get("main"); const b = Buffer.from(text); const s = sha(b); blobs.set(s, b);
      const m = files(h); m.set(pathName, s); refs.set("main", putCommit(putTree(m), h ? [h] : [], "outside change"));
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf("--port");
  const m = createMockGitHub();
  m.server.listen(i > 0 ? Number(process.argv[i + 1]) : 8799, "127.0.0.1", () => console.log(`mock GitHub API on http://127.0.0.1:${m.server.address().port} for ${m.repo}`));
}
