// Portal server tests: node --test server/test/
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "../server.mjs";
import { exportSite } from "../export.mjs";

let srv, base, dir, dist;
const PW = "correct-horse-1";

async function call(method, p, { token, body, raw, type } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (raw) headers["Content-Type"] = type;
  const r = await fetch(base + p, { method, headers, body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined) });
  const text = await r.text();
  let j = null;
  try { j = JSON.parse(text); } catch { j = text; }
  return { status: r.status, body: j };
}

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "magis-ent-"));
  dist = path.join(dir, "dist");
  fs.mkdirSync(dist);
  fs.writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>t</title>");
  srv = createServer({ dataDir: path.join(dir, "data"), distDir: dist });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${srv.address().port}/api/`;
});
after(() => { srv.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const fc = { type: "FeatureCollection", features: [
  { type: "Feature", geometry: { type: "Point", coordinates: [-97.7, 30.3] }, properties: { name: "A", n: 3 } },
  { type: "Feature", geometry: { type: "Point", coordinates: [-97.6, 30.4] }, properties: { name: "B", n: 5 } },
] };

let admin, creator, viewer, creatorId, viewerId;

test("first run creates the administrator once", async () => {
  assert.equal((await call("GET", "health")).body.setup, true);
  const bad = await call("POST", "setup", { body: { username: "boss", password: "short", name: "Boss" } });
  assert.equal(bad.status, 400);
  const r = await call("POST", "setup", { body: { username: "Boss", password: PW, name: "Boss", org_name: "Test Org" } });
  assert.equal(r.status, 200);
  assert.equal(r.body.user.role, "admin");
  // usernames keep their case (Boss), and signing in ignores it
  assert.equal(r.body.user.username, "Boss");
  assert.equal((await call("POST", "auth/login", { body: { username: "boss", password: PW } })).status, 200);
  assert.ok(!("hash" in r.body.user) && !("salt" in r.body.user));
  admin = r.body.token;
  assert.equal((await call("POST", "setup", { body: { username: "x2", password: PW, name: "X" } })).status, 409);
  const raw = fs.readFileSync(path.join(dir, "data", "users.json"), "utf8");
  assert.ok(!raw.includes(PW), "plain password must not be stored");
  const sessions = fs.readFileSync(path.join(dir, "data", "sessions.json"), "utf8");
  assert.ok(!sessions.includes(admin), "raw session token must not be stored");
});

test("admins add members; temporary passwords must be changed", async () => {
  const c = await call("POST", "users", { token: admin, body: { username: "cara", name: "Cara", role: "creator", password: PW } });
  assert.equal(c.status, 200);
  assert.equal(c.body.must_change_password, true);
  creatorId = c.body.id;
  const v = await call("POST", "users", { token: admin, body: { username: "vic", name: "Vic", role: "viewer", password: PW, must_change_password: false } });
  viewerId = v.body.id;
  assert.equal((await call("POST", "users", { token: admin, body: { username: "cara", name: "Dup", password: PW } })).status, 409);
  creator = (await call("POST", "auth/login", { body: { username: "cara", password: PW } })).body.token;
  viewer = (await call("POST", "auth/login", { body: { username: "vic", password: PW } })).body.token;
  assert.ok(creator && viewer);
  assert.equal((await call("POST", "items", { token: creator, body: { type: "story", title: "early" } })).status, 403, "temporary password blocks other calls");
  const ch = await call("POST", "auth/password", { token: creator, body: { current: PW, password: "another-pass-2" } });
  assert.equal(ch.status, 200);
  assert.equal(ch.body.user.must_change_password, false);
  creator = ch.body.token;
});

test("viewers and creators can't administer", async () => {
  assert.equal((await call("POST", "users", { token: creator, body: { username: "zz", password: PW, name: "Z" } })).status, 403);
  assert.equal((await call("PUT", "org", { token: viewer, body: { name: "Hacked" } })).status, 403);
  assert.equal((await call("PATCH", `users/${viewerId}`, { token: creator, body: { role: "admin" } })).status, 403);
  assert.equal((await call("POST", "export-pages", { token: creator, body: {} })).status, 403);
  const list = await call("GET", "users", { token: viewer });
  assert.ok(list.body.every((u) => !("email" in u) && !("hash" in u)));
});

test("only creators make content", async () => {
  assert.equal((await call("POST", "items", { token: viewer, body: { type: "story", title: "x" } })).status, 403);
  assert.equal((await call("POST", "items", { body: { type: "story", title: "x" } })).status, 401);
});

let layerId, storyId;
test("sharing levels decide who sees an item", async () => {
  const l = await call("POST", "items", { token: creator, body: { type: "layer", title: "Points", geojson: fc, access: "private" } });
  assert.equal(l.status, 200);
  layerId = l.body.id;
  assert.equal(l.body.data.count, 2);
  assert.equal(l.body.data.geometry, "point");
  assert.deepEqual(l.body.data.fields.map((f) => f.name), ["name", "n"]);
  assert.equal((await call("GET", `items/${layerId}`, { token: viewer })).status, 404);
  assert.equal((await call("GET", `items/${layerId}`, { token: admin })).status, 200);
  await call("PUT", `items/${layerId}`, { token: creator, body: { access: "org" } });
  assert.equal((await call("GET", `items/${layerId}/data`, { token: viewer })).status, 200);
  assert.equal((await call("GET", `items/${layerId}`)).status, 404);
  const s = await call("POST", "items", { token: creator, body: { type: "story", title: "Public story", access: "public", data: { blocks: [{ id: "m", type: "map", map: layerId }] } } });
  storyId = s.body.id;
  assert.equal((await call("GET", `items/${storyId}`)).status, 200);
  const anon = await call("GET", "items");
  assert.deepEqual(anon.body.map((i) => i.id), [storyId]);
});

test("only the owner or an admin edits; viewers can't", async () => {
  assert.equal((await call("PUT", `items/${storyId}`, { token: viewer, body: { title: "Nope" } })).status, 403);
  assert.equal((await call("PUT", `items/${storyId}`, { token: admin, body: { title: "Edited by admin" } })).body.title, "Edited by admin");
  const other = await call("POST", "users", { token: admin, body: { username: "cleo", name: "Cleo", role: "creator", password: PW, must_change_password: false } });
  const cleo = (await call("POST", "auth/login", { body: { username: "cleo", password: PW } })).body.token;
  assert.equal((await call("DELETE", `items/${storyId}`, { token: cleo })).status, 403);
  const copy = await call("POST", `items/${storyId}/copy`, { token: cleo, body: {} });
  assert.equal(copy.body.owner, other.body.id);
  assert.equal(copy.body.access, "private");
});

test("public sharing can be turned off", async () => {
  await call("PUT", "org", { token: admin, body: { settings: { allow_public: false } } });
  assert.equal((await call("POST", "items", { token: creator, body: { type: "story", title: "p", access: "public" } })).status, 403);
  await call("PUT", "org", { token: admin, body: { settings: { allow_public: true } } });
});

test("members-only portals hide even public items from anonymous visitors", async () => {
  await call("PUT", "org", { token: admin, body: { settings: { anonymous_access: false } } });
  assert.equal((await call("GET", "items")).status, 401);
  await call("PUT", "org", { token: admin, body: { settings: { anonymous_access: true } } });
});

test("uploads accept images only and file names can't escape", async () => {
  const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");
  const ok = await call("POST", "uploads", { token: creator, raw: png, type: "image/png" });
  assert.equal(ok.status, 200);
  assert.match(ok.body.url, /^api\/files\/[A-Za-z0-9]+\.png$/);
  assert.equal((await call("POST", "uploads", { token: creator, raw: "<svg onload=alert(1)>", type: "image/svg+xml" })).status, 415);
  assert.equal((await call("POST", "uploads", { token: viewer, raw: png, type: "image/png" })).status, 403);
  assert.equal((await call("GET", "files/..%2Fusers.json")).status, 404);
  assert.equal((await call("GET", "files/" + ok.body.name)).status, 200);
});

test("disabling a member ends their sessions; repeated bad passwords are throttled", async () => {
  await call("PATCH", `users/${viewerId}`, { token: admin, body: { disabled: true } });
  assert.equal((await call("GET", "auth/me", { token: viewer })).body.user, null);
  assert.equal((await call("POST", "auth/login", { body: { username: "vic", password: PW } })).status, 401);
  let last;
  for (let i = 0; i < 9; i++) last = await call("POST", "auth/login", { body: { username: "cara", password: "wrong-wrong" } });
  assert.equal(last.status, 429);
});

test("the last administrator can't be demoted or deleted", async () => {
  const me = await call("GET", "auth/me", { token: admin });
  assert.equal((await call("PATCH", `users/${me.body.user.id}`, { token: admin, body: { role: "viewer" } })).status, 400);
  assert.equal((await call("DELETE", `users/${me.body.user.id}`, { token: admin })).status, 400);
});

test("deleting a member can hand their content to someone else", async () => {
  const me = await call("GET", "auth/me", { token: admin });
  const r = await call("DELETE", `users/${creatorId}?transfer=${me.body.user.id}`, { token: admin });
  assert.equal(r.status, 200);
  assert.equal((await call("GET", `items/${layerId}`, { token: admin })).body.owner, me.body.user.id);
});

test("the static export holds public items only, with what they use", async () => {
  const out = path.join(dir, "pages");
  const r = await exportSite({ store: srv.store, distDir: dist, outDir: out });
  const site = JSON.parse(fs.readFileSync(path.join(out, "site", "site.json"), "utf8"));
  assert.deepEqual(site.items.map((i) => i.id), [storyId]);
  assert.ok(fs.existsSync(path.join(out, "site", "items", storyId + ".json")));
  assert.ok(!fs.existsSync(path.join(out, "site", "items", layerId + ".json")));
  assert.ok(r.warnings.some((w) => w.includes("Points")), "warns that a public story uses a non-public layer");
  assert.ok(fs.existsSync(path.join(out, ".nojekyll")) && fs.existsSync(path.join(out, "404.html")));
  assert.ok(!JSON.stringify(site).includes("hash") && !JSON.stringify(site).includes("email"));
});

test("the web app's files: nothing outside its folder, and no framing by other sites", async () => {
  const root = `http://127.0.0.1:${srv.address().port}`;
  // a sibling folder whose name starts like the app's (dist-old next to dist)
  fs.mkdirSync(path.join(dir, "dist-old"), { recursive: true });
  fs.writeFileSync(path.join(dir, "dist-old", "secret.txt"), "secret");
  const r = await fetch(root + "/x%2F..%2F..%2Fdist-old%2Fsecret.txt");
  assert.equal(r.status, 403);
  assert.ok(!(await r.text()).includes("secret"));
  const bad = await fetch(root + "/%E0%A4%A.html");  // a broken % sequence
  assert.ok(bad.status === 400 || bad.status === 404, `status ${bad.status}`);
  const page = await fetch(root + "/");
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("x-frame-options"), "SAMEORIGIN");
  assert.match(page.headers.get("content-security-policy") || "", /frame-ancestors 'self'/);
});
