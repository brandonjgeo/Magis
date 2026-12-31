// Teams and GIS Pro projects worked on together: node --test server/test/
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "../server.mjs";

let srv, base, dir;
const PW = "correct-horse-1";
// a .gisprox is a zip: these bytes only need the zip signature for the portal
const pkg = (s) => Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.from(s)]);

async function call(method, p, { token, body, raw } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (raw) headers["Content-Type"] = "application/zip";
  const r = await fetch(base + p, { method, headers, body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined) });
  const buf = Buffer.from(await r.arrayBuffer());
  let j = null;
  try { j = JSON.parse(buf.toString()); } catch { j = buf; }
  return { status: r.status, body: j };
}

let admin, ana, ben, vic, out, anaId, benId, vicId, outId;
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "gispro-teams-"));
  fs.mkdirSync(path.join(dir, "dist"));
  fs.writeFileSync(path.join(dir, "dist", "index.html"), "<!doctype html>");
  srv = createServer({ dataDir: path.join(dir, "data"), distDir: path.join(dir, "dist") });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${srv.address().port}/api/`;
  admin = (await call("POST", "setup", { body: { username: "boss", password: PW, name: "Boss" } })).body.token;
  const mk = async (username, role) => {
    const u = await call("POST", "users", { token: admin, body: { username, name: username[0].toUpperCase() + username.slice(1), role, password: PW, must_change_password: false } });
    return [u.body.id, (await call("POST", "auth/login", { body: { username, password: PW } })).body.token];
  };
  [anaId, ana] = await mk("ana", "creator");
  [benId, ben] = await mk("ben", "creator");
  [vicId, vic] = await mk("vic", "viewer");
  [outId, out] = await mk("otto", "creator");
});
after(() => { srv.close(); fs.rmSync(dir, { recursive: true, force: true }); });

let team, proj;
test("creators make teams; only members see them", async () => {
  assert.equal((await call("POST", "teams", { token: vic, body: { name: "Flood" } })).status, 403);
  const t = await call("POST", "teams", { token: ana, body: { name: "Flood team", members: [benId, vicId, "nobody"] } });
  assert.equal(t.status, 200);
  team = t.body.id;
  assert.deepEqual(t.body.members.map((m) => m.username).sort(), ["ana", "ben", "vic"]);
  assert.equal((await call("POST", "teams", { token: ben, body: { name: "flood TEAM" } })).status, 409);
  assert.equal((await call("GET", "teams", { token: out })).body.length, 0);
  assert.equal((await call("GET", `teams/${team}`, { token: out })).status, 404);
  assert.equal((await call("GET", "teams", { token: admin })).body.length, 1);
  assert.equal((await call("PATCH", `teams/${team}`, { token: ben, body: { name: "Mine" } })).status, 403, "only the owner manages it");
});

test("a project shared with a team: one editor, versions, read-only for the rest", async () => {
  assert.equal((await call("POST", "items", { token: ana, body: { type: "project", title: "Cedar", access: "public" } })).status, 400, "projects are never public");
  assert.equal((await call("POST", "items", { token: out, body: { type: "project", title: "X", teams: [team] } })).status, 403, "share only with your teams");
  const p = await call("POST", "items", { token: ana, body: { type: "project", title: "Cedar Creek", teams: [team], data: { layers: 5 } } });
  assert.equal(p.status, 200);
  proj = p.body.id;
  // first version: no lock needed
  let r = await call("PUT", `items/${proj}/package?note=First`, { token: ana, raw: pkg("v1") });
  assert.equal(r.status, 200);
  assert.equal(r.body.project.version, 1);
  assert.equal((await call("PUT", `items/${proj}/package`, { token: ana, raw: Buffer.from("not a zip") })).status, 400);
  // team members see it, others don't
  assert.equal((await call("GET", `items/${proj}`, { token: vic })).status, 200);
  assert.equal((await call("GET", `items/${proj}`, { token: out })).status, 404);
  assert.equal((await call("GET", `items?type=project&team=${team}`, { token: ben })).body.length, 1);
  // viewers can download but not edit
  assert.equal((await call("GET", `items/${proj}/package`, { token: vic })).body.toString(), pkg("v1").toString());
  assert.equal((await call("POST", `items/${proj}/edit`, { token: vic, body: {} })).status, 403);
  // Ben edits; Ana can't share or edit meanwhile
  r = await call("POST", `items/${proj}/edit`, { token: ben, body: {} });
  assert.equal(r.status, 200);
  assert.equal(r.body.project.editing.name, "Ben");
  const busy = await call("POST", `items/${proj}/edit`, { token: ana, body: {} });
  assert.equal(busy.status, 409);
  assert.equal(busy.body.editing.name, "Ben");
  assert.equal(busy.body.editing.stale, false);
  assert.equal((await call("POST", `items/${proj}/edit`, { token: ana, body: { take_over: true } })).status, 409, "an active editor can't be taken over");
  assert.equal((await call("PUT", `items/${proj}/package`, { token: ana, raw: pkg("x") })).status, 409);
  assert.equal((await call("POST", `items/${proj}/release`, { token: ana })).status, 403);
  r = await call("PUT", `items/${proj}/package?note=${encodeURIComponent("Added the 2026 parcels")}&meta=${encodeURIComponent(JSON.stringify({ layers: 6 }))}`, { token: ben, raw: pkg("v2") });
  assert.equal(r.body.project.version, 2);
  assert.equal(r.body.project.saved_by, "Ben");
  assert.equal(r.body.project.note, "Added the 2026 parcels");
  assert.equal(r.body.project.layers, 6);
  assert.equal((await call("POST", `items/${proj}/heartbeat`, { token: ben })).body.editing, true);
  assert.equal((await call("POST", `items/${proj}/heartbeat`, { token: ana })).body.editing, false);
  // older versions stay downloadable
  assert.equal((await call("GET", `items/${proj}/package?v=1`, { token: ana })).body.toString(), pkg("v1").toString());
  assert.equal((await call("GET", `items/${proj}/package?v=9`, { token: ana })).status, 404);
  // the item's data can't be overwritten to steal the lock
  await call("PUT", `items/${proj}`, { token: ana, body: { data: { editing: null, versions: [] } } });
  assert.equal((await call("GET", `items/${proj}`, { token: ana })).body.project.editing.name, "Ben");
  assert.equal((await call("POST", `items/${proj}/release`, { token: ben })).status, 200);
  assert.equal((await call("POST", `items/${proj}/edit`, { token: ana, body: {} })).status, 200);
});

test("teammates change a shared item; only its owner deletes it or changes who sees it", async () => {
  const m = await call("POST", "items", { token: ana, body: { type: "webmap", title: "Flood map", teams: [team], data: {} } });
  assert.equal(m.status, 200);
  const g = await call("GET", `items/${m.body.id}`, { token: ben });
  assert.equal(g.body.can_edit, true);
  assert.equal(g.body.can_manage, false);
  assert.equal((await call("PUT", `items/${m.body.id}`, { token: ben, body: { title: "Flood map, checked" } })).status, 200);
  assert.equal((await call("PUT", `items/${m.body.id}`, { token: ben, body: { access: "org" } })).status, 403);
  assert.equal((await call("PUT", `items/${m.body.id}`, { token: ben, body: { teams: [] } })).status, 403);
  assert.equal((await call("DELETE", `items/${m.body.id}`, { token: ben })).status, 403);
  assert.equal((await call("GET", `items/${m.body.id}`, { token: ana })).body.can_manage, true);
  assert.equal((await call("DELETE", `items/${m.body.id}`, { token: ana })).status, 200);
});

test("a stale lock can be taken over", async () => {
  const f = path.join(dir, "data", "items", proj + ".json");
  const it = JSON.parse(fs.readFileSync(f, "utf8"));
  assert.equal(it.data.editing.name, "Ana");
  // the server keeps items in memory: age the lock through a fresh server on the same data
  srv.close();
  it.data.editing.heartbeat = new Date(Date.now() - 20 * 60e3).toISOString();
  fs.writeFileSync(f, JSON.stringify(it));
  srv = createServer({ dataDir: path.join(dir, "data"), distDir: path.join(dir, "dist") });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${srv.address().port}/api/`;
  const busy = await call("POST", `items/${proj}/edit`, { token: ben, body: {} });
  assert.equal(busy.status, 409);
  assert.equal(busy.body.editing.stale, true);
  const r = await call("POST", `items/${proj}/edit`, { token: ben, body: { take_over: true } });
  assert.equal(r.status, 200);
  assert.equal(r.body.project.editing.took_over, "Ana");
  assert.equal((await call("PUT", `items/${proj}/package`, { token: ana, raw: pkg("late") })).status, 409, "the old editor can't overwrite");
});

test("removing someone from the team takes away access; deleting a team unshares", async () => {
  const t = await call("PATCH", `teams/${team}`, { token: ana, body: { members: [benId] } });
  assert.deepEqual(t.body.members.map((m) => m.username).sort(), ["ana", "ben"], "the owner always stays");
  assert.equal((await call("GET", `items/${proj}`, { token: vic })).status, 404);
  assert.equal((await call("POST", `items/${proj}/copy`, { token: ben, body: {} })).status, 400);
  assert.equal((await call("DELETE", `teams/${team}`, { token: ana })).status, 200);
  assert.equal((await call("GET", `items/${proj}`, { token: ben })).status, 404);
  assert.equal((await call("GET", `items/${proj}`, { token: ana })).status, 200, "the owner keeps it");
  assert.equal((await call("DELETE", `items/${proj}`, { token: ana })).status, 200);
  assert.equal(fs.existsSync(path.join(dir, "data", "projects", proj)), false);
});
