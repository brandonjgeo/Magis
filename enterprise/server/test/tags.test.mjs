// Member tags (made by administrators, renamed and deleted for everyone), the full activity export and the logo switch.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "../server.mjs";

let srv, base, dir, admin;
const PW = "correct-horse-1";
async function call(method, p, { token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const r = await fetch(base + p, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
}
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "magis-tags-"));
  fs.mkdirSync(path.join(dir, "dist"));
  fs.writeFileSync(path.join(dir, "dist", "index.html"), "<!doctype html><title>t</title>");
  srv = createServer({ dataDir: path.join(dir, "data"), distDir: path.join(dir, "dist") });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${srv.address().port}/api/`;
  admin = (await call("POST", "setup", { body: { username: "admin", password: PW, name: "Admin" } })).body.token;
});
after(() => { srv.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test("administrators make member tags; renames and removals reach every member", async () => {
  const u = (await call("POST", "users", { token: admin, body: { name: "B. Goodenough", username: "bgoodenough", password: PW, role: "creator" } })).body;
  let r = await call("PUT", "users/tags", { token: admin, body: { tags: ["Field crew", "Planning", "field crew", " "] } });
  assert.deepEqual(r.body.tags, ["Field crew", "Planning"], "duplicates (case ignored) and blanks dropped");
  r = await call("PATCH", `users/${u.id}`, { token: admin, body: { tags: ["field CREW", "Planning", "Not a tag"] } });
  assert.deepEqual(r.body.tags, ["Field crew", "Planning"], "only the organization's tags, in its spelling");
  // rename one, delete the other
  r = await call("PUT", "users/tags", { token: admin, body: { tags: ["Survey crew"], renames: { "Field crew": "Survey crew" } } });
  const list = (await call("GET", "users", { token: admin })).body;
  assert.deepEqual(list.find((x) => x.id === u.id).tags, ["Survey crew"]);
  assert.deepEqual((await call("GET", "org", { token: admin })).body.member_tags, ["Survey crew"]);
  // changing other organization settings doesn't touch the tags
  await call("PUT", "org", { token: admin, body: { tagline: "x", member_tags: [] } });
  assert.deepEqual((await call("GET", "org", { token: admin })).body.member_tags, ["Survey crew"]);
  // bulk add takes a tags column
  r = await call("POST", "users/bulk", { token: admin, body: { users: [{ name: "Pat Field", tags: "survey crew;Unknown" }] } });
  assert.ok(r.body.results[0].ok);
  const pat = (await call("GET", "users", { token: admin })).body.find((x) => x.name === "Pat Field");
  assert.deepEqual(pat.tags, ["Survey crew"]);
  // only administrators
  const tok = (await call("POST", "auth/login", { body: { username: "bgoodenough", password: PW } })).body.token;
  assert.equal((await call("PUT", "users/tags", { token: tok, body: { tags: ["x"] } })).status, 403);
});

test("the whole activity log comes back with limit=all", async () => {
  const log = path.join(dir, "data", "activity.log");
  fs.appendFileSync(log, Array.from({ length: 230 }, (_, i) => JSON.stringify({ at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), user: "admin", action: "item-created", title: `Map ${i}` })).join("\n") + "\n");
  assert.equal((await call("GET", "activity", { token: admin })).body.length, 200);
  const all = (await call("GET", "activity?limit=all", { token: admin })).body;
  assert.ok(all.length > 230, `got ${all.length}`);
  assert.equal(all[0].title, "Map 229", "the last event written comes first");
});

test("the logo shows unless turned off", async () => {
  assert.equal((await call("GET", "org", { token: admin })).body.show_logo, true);
  await call("PUT", "org", { token: admin, body: { show_logo: false } });
  assert.equal((await call("GET", "org", { token: admin })).body.show_logo, false);
});
