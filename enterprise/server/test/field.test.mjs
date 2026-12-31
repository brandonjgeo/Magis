// Field apps, bulk members, the username convention, view counts and the activity dashboard.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "../server.mjs";
import { applyPattern, followsPattern, usernameFor } from "../../shared/naming.mjs";

let srv, base, dir, admin, creator, viewer;
const PW = "correct-horse-1";

async function call(method, p, { token, body, raw, type, headers: extra = {} } = {}) {
  const headers = { ...extra };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (raw) headers["Content-Type"] = type;
  const r = await fetch(base + p, { method, headers, body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined) });
  const text = await r.text();
  let j = null;
  try { j = JSON.parse(text); } catch { j = text; }
  return { status: r.status, body: j, headers: r.headers };
}
const login = async (username) => (await call("POST", "auth/login", { body: { username, password: PW } })).body.token;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "gispro-field-"));
  fs.mkdirSync(path.join(dir, "dist"));
  fs.writeFileSync(path.join(dir, "dist", "index.html"), "<!doctype html><title>t</title>");
  srv = createServer({ dataDir: path.join(dir, "data"), distDir: path.join(dir, "dist") });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${srv.address().port}/api/`;
  admin = (await call("POST", "setup", { body: { username: "admin", password: PW, name: "Admin" } })).body.token;
});
after(() => { srv.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test("usernames follow the organization's pattern", async () => {
  assert.equal(applyPattern("{f}{last}_{org}", "B. Goodenough", "CA"), "bgoodenough_CA");
  assert.equal(applyPattern("{first}.{last}", "José Núñez-Peña", ""), "jose.nunezpena");
  const taken = new Set(["bgoodenough_CA"]);
  assert.equal(usernameFor("{f}{last}_{org}", "B. Goodenough", "CA", (c) => taken.has(c)), "bgoodenough2_CA");
  assert.ok(followsPattern("{f}{last}_{org}", "B. Goodenough", "CA", "bgoodenough2_ca"));
  assert.ok(!followsPattern("{f}{last}_{org}", "B. Goodenough", "CA", "bgood"));

  await call("PUT", "org", { token: admin, body: { settings: { username_pattern: "{f}{last}_{org}", username_code: "CA", enforce_username_pattern: true } } });
  assert.equal((await call("GET", "users/suggest?name=B.%20Goodenough", { token: admin })).body.username, "bgoodenough_CA");
  const bad = await call("POST", "users", { token: admin, body: { name: "B. Goodenough", username: "bgood", password: PW, role: "creator", must_change_password: false } });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /bgoodenough_CA/);
  const ok = await call("POST", "users", { token: admin, body: { name: "B. Goodenough", username: "bgoodenough_CA", password: PW, role: "creator", must_change_password: false } });
  assert.equal(ok.status, 200);
  creator = await login("BGOODENOUGH_ca"); // sign-in ignores case
  assert.ok(creator);
});

test("members can be added in bulk", async () => {
  await call("POST", "teams", { token: admin, body: { name: "Field crew" } });
  const r = await call("POST", "users/bulk", { token: admin, body: { users: [
    { first_name: "Sam", last_name: "Ortiz", email: "sam@example.org", role: "viewer", teams: "Field crew" },
    { name: "B. Goodenough", role: "Creator" },          // a second B. Goodenough gets bgoodenough2_CA
    { name: "Ana Park", role: "administrator" },
    { name: "", role: "viewer" },                     // no name: reported, not added
    { name: "Bo Diaz", role: "owner" },              // no such role
  ] } });
  assert.equal(r.status, 200);
  const res = r.body.results;
  assert.deepEqual(res.map((x) => x.ok), [true, true, true, false, false]);
  assert.equal(res[0].username, "sortiz_CA");
  assert.equal(res[1].username, "bgoodenough2_CA");
  assert.equal(res[2].role, "admin");
  assert.deepEqual(res[0].teams, ["Field crew"]);
  assert.ok(res[0].password.length >= 12);
  // temporary passwords: they must choose their own first
  const t = (await call("POST", "auth/login", { body: { username: "sortiz_CA", password: res[0].password } })).body;
  assert.equal(t.user.must_change_password, true);
  const users = (await call("GET", "users", { token: admin })).body;
  assert.ok(!JSON.stringify(users).includes(res[0].password));
  await call("POST", `users/${t.user.id}/password`, { token: admin, body: { password: PW } });
  const vid = t.user.id;
  // the reset makes it temporary again; set it as the member would
  const tmp = (await call("POST", "auth/login", { body: { username: "sortiz_CA", password: PW } })).body.token;
  await call("POST", "auth/password", { token: tmp, body: { current: PW, password: PW + "x" } });
  viewer = (await call("POST", "auth/login", { body: { username: "sortiz_CA", password: PW + "x" } })).body.token;
  assert.ok(viewer && vid);
});

let app, layerId;
test("a field app collects submissions with attachments into its layer", async () => {
  const r = await call("POST", "items", { token: creator, body: { type: "field", title: "Hydrant inspection", access: "org", data: {
    geometry: "point",
    questions: [
      { name: "status", label: "Status", type: "choice", choices: ["Working", "Leaking", "Broken"], required: true },
      { name: "pressure", label: "Pressure (psi)", type: "number", min: 0, max: 200 },
      { name: "notes", label: "Notes", type: "textarea" },
      { name: "photo", label: "Photo", type: "photo", required: true },
    ], settings: { collectors_see: "own" } } } });
  assert.equal(r.status, 200);
  app = r.body;
  layerId = app.data.layer;
  assert.ok(layerId, "the app made its layer");
  const layer = (await call("GET", `items/${layerId}`, { token: creator })).body;
  assert.equal(layer.data.geometry, "point");
  assert.ok(layer.data.fields.some((f) => f.name === "pressure" && f.type === "number"));

  // attachments: photos and documents, nothing that could run
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a0a50000000049454e44ae426082", "hex");
  const up = await call("POST", `items/${app.id}/attachments`, { token: viewer, raw: png, type: "image/png", headers: { "X-Filename": encodeURIComponent("hydrant 12.png") } });
  assert.equal(up.status, 200);
  assert.equal(up.body.name, "hydrant 12.png");
  const pdf = await call("POST", `items/${app.id}/attachments`, { token: viewer, raw: Buffer.from("%PDF-1.4\n%%EOF"), type: "application/pdf" });
  assert.equal(pdf.status, 200);
  assert.equal((await call("POST", `items/${app.id}/attachments`, { token: viewer, raw: Buffer.from("<script>x</script>"), type: "text/html" })).status, 415);
  const file = await fetch(base + up.body.url.slice(4));
  assert.equal(file.headers.get("x-content-type-options"), "nosniff");
  assert.match(file.headers.get("content-security-policy"), /sandbox/);

  const pt = { type: "Point", coordinates: [-121.49, 38.58] };
  assert.equal((await call("POST", `items/${app.id}/submit`, { token: viewer, body: { geometry: pt, answers: { pressure: 60 }, attachments: [{ ...up.body, question: "photo" }] } })).status, 400, "status is required");
  assert.equal((await call("POST", `items/${app.id}/submit`, { token: viewer, body: { geometry: pt, answers: { status: "Melted" }, attachments: [{ ...up.body, question: "photo" }] } })).status, 400, "not a choice");
  assert.equal((await call("POST", `items/${app.id}/submit`, { token: viewer, body: { geometry: pt, answers: { status: "Working", pressure: 900 }, attachments: [{ ...up.body, question: "photo" }] } })).status, 400, "over the maximum");
  assert.equal((await call("POST", `items/${app.id}/submit`, { token: viewer, body: { geometry: pt, answers: { status: "Working" } } })).status, 400, "the photo is required");
  assert.equal((await call("POST", `items/${app.id}/submit`, { token: viewer, body: { geometry: { type: "LineString", coordinates: [[0, 0], [1, 1]] }, answers: { status: "Working" }, attachments: [{ ...up.body, question: "photo" }] } })).status, 400, "points only");
  const ok = await call("POST", `items/${app.id}/submit`, { token: viewer, body: { geometry: pt, accuracy: 4.26, answers: { status: "Leaking", pressure: "55", notes: "Drips at the cap" },
    attachments: [{ ...up.body, question: "photo" }, { ...pdf.body, question: "" }] } });
  assert.equal(ok.status, 200);
  await call("POST", `items/${app.id}/submit`, { token: creator, body: { geometry: { type: "Point", coordinates: [-121.5, 38.6] }, answers: { status: "Working" }, attachments: [{ ...up.body, question: "photo" }] } });

  const data = (await call("GET", `items/${layerId}/data`, { token: creator })).body;
  assert.equal(data.features.length, 2);
  const p = data.features[0].properties;
  assert.equal(p.status, "Leaking");
  assert.equal(p.pressure, 55);
  assert.equal(p._submitted_by, "sortiz_CA");
  assert.equal(p._accuracy_m, 4.3);
  assert.equal(JSON.parse(p._attachments).length, 2);
  assert.equal(JSON.parse(p._attachments)[0].size, png.length);
  // collectors see their own; the owner sees all
  assert.equal((await call("GET", `items/${app.id}/submissions`, { token: viewer })).body.features.length, 1);
  assert.equal((await call("GET", `items/${app.id}/submissions`, { token: creator })).body.features.length, 2);
  // editing: only when the app allows it
  const oid = data.features[0].properties.OBJECTID;
  assert.equal((await call("PATCH", `items/${app.id}/submissions/${oid}`, { token: viewer, body: { answers: { status: "Broken" } } })).status, 403);
  await call("PUT", `items/${app.id}`, { token: creator, body: { data: { ...app.data, settings: { collectors_see: "own", edit_own: true } } } });
  const ed = await call("PATCH", `items/${app.id}/submissions/${oid}`, { token: viewer, body: { answers: { status: "Broken" } } });
  assert.equal(ed.status, 200);
  assert.equal(ed.body.properties.status, "Broken");
  assert.equal(ed.body.properties.notes, "Drips at the cap");
});

test("anonymous submissions only on a public app that allows them", async () => {
  const pt = { type: "Point", coordinates: [-121.49, 38.58] };
  const body = { geometry: pt, answers: { status: "Working" } };
  const r = await call("POST", "items", { token: creator, body: { type: "field", title: "Report a pothole", access: "public", data: { geometry: "point", questions: [{ name: "status", label: "Status", type: "text" }], settings: {} } } });
  const pub = r.body;
  assert.equal((await call("POST", `items/${pub.id}/submit`, { body })).status, 403);
  await call("PUT", `items/${pub.id}`, { token: creator, body: { data: { ...pub.data, settings: { public_submit: true } } } });
  assert.equal((await call("POST", `items/${pub.id}/submit`, { body })).status, 200);
  assert.equal((await call("GET", `items/${pub.id}/submissions`)).body.features.length, 0, "anonymous people don't see submissions");
  // the private org app takes nothing from people who aren't signed in
  assert.equal((await call("POST", `items/${app.id}/submit`, { body })).status, 404);
  // closing an app stops submissions
  await call("PUT", `items/${pub.id}`, { token: creator, body: { data: { ...pub.data, settings: { public_submit: true, closed: true, closed_message: "Closed for the season" } } } });
  const closed = await call("POST", `items/${pub.id}/submit`, { body });
  assert.equal(closed.status, 403);
  assert.equal(closed.body.error, "Closed for the season");
});

test("views are counted by day, and the activity dashboard sums them up", async () => {
  await call("GET", `items/${app.id}?view=1`, { token: viewer });
  await call("GET", `items/${app.id}?view=1`, { token: viewer }); // the same person the same day counts once
  await call("GET", `items/${app.id}?view=1`, { token: creator });
  await call("POST", "auth/login", { body: { username: "admin", password: "wrong-one" } });
  assert.equal((await call("GET", "admin/dashboard", { token: creator })).status, 403);
  const d = (await call("GET", "admin/dashboard?days=7", { token: admin })).body;
  assert.equal(d.days, 7);
  assert.equal(d.views.by_day.length, 7);
  assert.equal(d.views.total, 2);
  assert.equal(d.views.top[0].id, app.id);
  assert.equal(d.field.submissions, 3); // two to the org app, one anonymous to the public one
  assert.ok(d.sign_ins.failed >= 1);
  assert.equal(d.sign_ins.failed_by_user[0][0], "admin");
  assert.ok(d.members.total >= 5);
  assert.ok(d.members.temporary.some((m) => m.username === "bgoodenough2_CA"));
  assert.ok(d.storage.total > 0);
  assert.ok(d.creators.some((c) => c.username === "bgoodenough_CA"));
  // the item summary carries the count but not the per-day detail
  const it = (await call("GET", `items/${app.id}`, { token: creator })).body;
  assert.equal(it.views, 2);
  assert.equal(it.views_daily, undefined);
  assert.equal(it.field.submissions, 2);
});

test("required questions hidden by 'show only when' are skipped", async () => {
  const { Store } = await import("../store.mjs");
  const qs = [
    { name: "blocked", label: "Blocked", type: "yesno", required: true },
    { name: "debris", label: "Debris", type: "choice", choices: ["Leaves", "Trash"], required: true, show_if: { q: "blocked", eq: "yes" } },
  ];
  assert.deepEqual(Store.cleanAnswers(qs, { blocked: "no" }), { blocked: false, debris: null });
  assert.throws(() => Store.cleanAnswers(qs, { blocked: "yes" }), /Debris/);
  assert.equal(Store.cleanAnswers(qs, { blocked: true, debris: "Trash" }).debris, "Trash");
  assert.equal(Store.cleanAnswers(qs, { blocked: "no", debris: "Trash" }).debris, null, "a hidden answer isn't kept");
});
