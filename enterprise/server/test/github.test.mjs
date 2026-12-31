// Publishing to a GitHub Pages repository, against a local mock of the GitHub API.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createMockGitHub } from "./mock-github.mjs";
import { GitHub, parseRepo } from "../../shared/github.mjs";
import { GitHubSite } from "../../shared/site.mjs";

let mock, api;
before(async () => {
  mock = createMockGitHub();
  await new Promise((r) => mock.server.listen(0, "127.0.0.1", r));
  api = `http://127.0.0.1:${mock.server.address().port}`;
});
after(() => mock.server.close());

const gh = (token) => new GitHub({ repo: "example-org/gis", token, api });
const fc = { type: "FeatureCollection", features: [{ type: "Feature", geometry: { type: "Point", coordinates: [-97.7, 30.3] }, properties: { name: "A" } }] };

test("repository names are read from what people paste", () => {
  assert.equal(parseRepo("https://github.com/example-org/gis.git"), "example-org/gis");
  assert.equal(parseRepo("example-org.github.io/gis"), "example-org/gis");
  assert.equal(parseRepo("https://example-org.github.io"), "example-org/example-org.github.io");
  assert.throws(() => parseRepo("not a repo"));
});

test("roles come from repository permissions", async () => {
  assert.equal((await gh("admin-token").info()).role, "admin");
  assert.equal((await gh("write-token").info()).role, "creator");
  const r = await gh("read-token").info();
  assert.equal(r.role, "viewer");
  assert.equal(r.pages, "https://example-org.github.io/gis/");
  await assert.rejects(gh("nope").info(), /didn't accept the token/);
});

let mapId;
test("set up a site in an empty repository, then publish a layer and a web map", async () => {
  const g = gh("admin-token");
  await g.info();
  const user = await g.user();
  const site = new GitHubSite(g, { ...user, role: "admin" });
  await site.installApp([{ path: "index.html", content: "<!doctype html><html><head><title>t</title></head></html>" }, { path: "assets/app.js", content: "1" }], "Example GIS");
  assert.ok(mock.file("index.html").includes('name="gispro-mode" content="static"'));
  assert.equal(mock.file("404.html"), mock.file("index.html"));
  assert.equal(mock.file(".nojekyll"), "");
  assert.equal(JSON.parse(mock.file("site/site.json")).org.name, "Example GIS");
  assert.equal(await g.enablePages(), true);
  assert.ok(mock.pages);

  const layer = await site.saveLayer({ title: "Points", data: { style: { type: "single", fill: "#f00" } } }, fc);
  assert.equal(layer.data.count, 1);
  assert.equal(layer.access, "public");
  const map = await site.saveItem({ type: "webmap", title: "Map", data: { basemap: "light", layers: [{ id: "a", kind: "vector", item: layer.id }] } });
  mapId = map.id;
  const s = JSON.parse(mock.file("site/site.json"));
  assert.deepEqual(s.items.map((i) => i.title), ["Map", "Points"]);
  assert.equal(s.items[0].layers, 1);
  assert.equal(s.people[0].username, "adrian");
  assert.equal(JSON.parse(mock.file(`site/layers/${layer.id}.geojson`)).features.length, 1);
  assert.ok(!mock.paths().some((p) => p.includes("token")));
  // each publish is one commit
  assert.ok(mock.log.includes(`Publish layer "Points"`) && mock.log.includes(`Publish webmap "Map"`));
});

test("images upload under site/files; other types are refused", async () => {
  const site = new GitHubSite(gh("write-token"), { id: "casey", username: "casey", name: "Casey" });
  await site.gh.info();
  const url = await site.upload(new Uint8Array([137, 80, 78, 71]), "image/png");
  assert.match(url, /^api\/files\/\w+\.png$/);
  assert.ok(mock.file("site/files/" + url.slice(10)) != null);
  await assert.rejects(site.upload(new Uint8Array([60]), "image/svg+xml"), /PNG, JPEG/);
});

test("a viewer's token can't publish", async () => {
  const site = new GitHubSite(gh("read-token"), { id: "val" });
  await site.gh.info();
  await assert.rejects(site.saveItem({ type: "story", title: "x" }), /can't write/);
});

test("publishing rebuilds on top of someone else's commit", async () => {
  const g = gh("write-token");
  await g.info();
  let calls = 0;
  await g.commit("Mine", async () => {
    if (calls++ === 0) mock.outsideCommit("site/other.txt", "theirs");
    return [{ path: "site/mine.txt", content: "mine" }];
  });
  assert.equal(calls, 2);
  assert.equal(mock.file("site/other.txt"), "theirs");
  assert.equal(mock.file("site/mine.txt"), "mine");
});

test("theme changes and deletes update site.json", async () => {
  const site = new GitHubSite(gh("admin-token"), { id: "adrian" });
  await site.gh.info();
  await site.setOrg({ theme: { brand: "#123456" }, home: { featured: [mapId] } });
  await site.deleteItem(mapId);
  const s = JSON.parse(mock.file("site/site.json"));
  assert.equal(s.org.theme.brand, "#123456");
  assert.equal(s.org.home.featured.length, 0);
  assert.ok(!s.items.some((i) => i.id === mapId));
  assert.equal(mock.file(`site/items/${mapId}.json`), null);
});

test("the portal server publishes its public content to a repository, and removes what's no longer public", async () => {
  const fs = await import("node:fs"), os = await import("node:os"), path = await import("node:path");
  const { createServer } = await import("../server.mjs");
  const m2 = createMockGitHub({ name: "portal-site" });
  await new Promise((r) => m2.server.listen(0, "127.0.0.1", r));
  const ghApi = `http://127.0.0.1:${m2.server.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gispro-gh-"));
  const dist = path.join(dir, "dist");
  fs.mkdirSync(path.join(dist, "assets"), { recursive: true });
  fs.writeFileSync(path.join(dist, "index.html"), "<!doctype html><html><head><title>t</title></head></html>");
  fs.writeFileSync(path.join(dist, "assets", "a.js"), "x");
  const srv = createServer({ dataDir: path.join(dir, "data"), distDir: dist, githubApi: ghApi });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${srv.address().port}/api/`;
  const call = async (method, p, body, token) => {
    const r = await fetch(base + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  try {
    const admin = (await call("POST", "setup", { username: "boss", password: "correct-horse-1", name: "Boss" })).body.token;
    const pub = (await call("POST", "items", { type: "layer", title: "Public pts", access: "public", geojson: fc }, admin)).body;
    await call("POST", "items", { type: "story", title: "Private draft", access: "private" }, admin);
    assert.equal((await call("POST", "publish-github", { repo: "example-org/portal-site", token: "nope" }, admin)).status, 400);
    const r = await call("POST", "publish-github", { repo: "example-org/portal-site", token: "admin-token" }, admin);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.items, 1);
    assert.ok(r.body.pages_on);
    assert.ok(m2.file("index.html").includes("gispro-mode") && m2.file("assets/a.js") === "x");
    const site = JSON.parse(m2.file("site/site.json"));
    assert.deepEqual(site.items.map((i) => i.title), ["Public pts"]);
    assert.equal(site.github.repo, "example-org/portal-site");
    assert.ok(m2.file(`site/layers/${pub.id}.geojson`));
    assert.ok(!m2.paths().some((p) => p.includes("users") || p.includes("sessions")));
    // something made on the GitHub site itself is kept; un-sharing removes the portal's copy
    const g = new GitHub({ repo: "example-org/portal-site", token: "write-token", api: ghApi });
    await g.info();
    const made = await new GitHubSite(g, { id: "casey", username: "casey", name: "Casey" }).saveItem({ type: "story", title: "Made on GitHub" });
    await call("PUT", `items/${pub.id}`, { access: "org" }, admin);
    await call("POST", "publish-github", { repo: "example-org/portal-site", token: "admin-token" }, admin);
    const s2 = JSON.parse(m2.file("site/site.json"));
    assert.deepEqual(s2.items.map((i) => i.title), ["Made on GitHub"]);
    assert.equal(m2.file(`site/items/${pub.id}.json`), null);
    assert.equal(m2.file(`site/layers/${pub.id}.geojson`), null);
    assert.ok(m2.file(`site/items/${made.id}.json`));
    // viewers can't publish, and the token isn't kept
    assert.ok(!fs.readFileSync(path.join(dir, "data", "activity.log"), "utf8").includes("admin-token"));
  } finally { srv.close(); m2.server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("nothing holding a token is committed: not the token in use, nor one pasted into an item or a layer", async () => {
  const g = gh("admin-token");
  await g.info();
  const site = new GitHubSite(g, { ...(await g.user()), role: "admin" });
  await site.load();
  const commits = mock.log.length;
  await assert.rejects(site.saveItem({ type: "webmap", title: "Map", description: "made with admin-token", data: {} }), /Nothing was published.*the key used to publish/);
  const leaky = { ...fc, features: [{ ...fc.features[0], properties: { url: "https://api.example.com/q?access_token=" + "x".repeat(24) } }] };
  await assert.rejects(site.saveLayer({ title: "Leaky" }, leaky), /a token in a web address/);
  await assert.rejects(site.saveItem({ type: "story", title: "S", data: { blocks: [{ text: "aws_secret_access_key = " + "Ab1/".repeat(10) }] } }), /an AWS secret access key/);
  assert.equal(mock.log.length, commits, "no commit was made");
  assert.ok(!mock.paths().some((p) => mock.file(p)?.includes?.("admin-token")));
});
