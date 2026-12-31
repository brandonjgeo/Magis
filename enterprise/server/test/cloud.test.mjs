// Publishing the public site to S3 (and S3-compatible storage), CloudFront and Azure Storage, against local mock services.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createServer } from "../server.mjs";
import { sigv4 } from "../cloud.mjs";

test("SigV4 matches AWS's published example (GET Object)", () => {
  const h = sigv4({ method: "GET", url: "https://examplebucket.s3.amazonaws.com/test.txt", headers: { range: "bytes=0-9", "x-amz-content-sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" },
    region: "us-east-1", service: "s3", key: "AKIAIOSFODNN7EXAMPLE", secret: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", date: new Date("2013-05-24T00:00:00Z") });
  assert.equal(h.authorization, "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41");
});

// a store that keeps objects in memory and answers S3's and Azure's list calls
function mockStore() {
  const objs = new Map(), log = [];
  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, "http://x");
    const chunks = []; for await (const c of req) chunks.push(c);
    log.push({ method: req.method, path: decodeURIComponent(u.pathname), auth: req.headers.authorization || "", q: u.search, h: req.headers });
    if (u.pathname.startsWith("/2020-05-31/distribution/")) { res.writeHead(201); return res.end("<Invalidation><Id>I123</Id></Invalidation>"); }
    const azure = u.searchParams.has("sig");
    if (azure && u.searchParams.get("sig") !== "good") { res.writeHead(403); return res.end("<Error><Code>AuthenticationFailed</Code><Message>bad sig</Message></Error>"); }
    if (!azure && !/^AWS4-HMAC-SHA256 Credential=AK\//.test(req.headers.authorization || "")) { res.writeHead(403); return res.end("<Error><Code>AccessDenied</Code><Message>no</Message></Error>"); }
    const [, bucket, ...rest] = decodeURIComponent(u.pathname).split("/");
    const key = rest.join("/");
    if (req.method === "PUT") { objs.set(`${bucket}/${key}`, { body: Buffer.concat(chunks), type: req.headers["content-type"], cache: req.headers["cache-control"] || req.headers["x-ms-blob-cache-control"] }); res.writeHead(201); return res.end(); }
    if (req.method === "DELETE") { objs.delete(`${bucket}/${key}`); res.writeHead(204); return res.end(); }
    const prefix = u.searchParams.get("prefix") || "";
    const keys = [...objs.keys()].filter((k) => k.startsWith(`${bucket}/${prefix}`)).map((k) => k.slice(bucket.length + 1));
    res.writeHead(200, { "content-type": "application/xml" });
    res.end(azure ? `<EnumerationResults><Blobs>${keys.map((k) => `<Blob><Name>${k}</Name></Blob>`).join("")}</Blobs><NextMarker /></EnumerationResults>`
      : `<ListBucketResult>${keys.map((k) => `<Contents><Key>${k}</Key></Contents>`).join("")}<IsTruncated>false</IsTruncated></ListBucketResult>`);
  });
  return { srv, objs, log };
}

let srv, base, dir, admin, mock, mbase;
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
  mock = mockStore();
  await new Promise((r) => mock.srv.listen(0, "127.0.0.1", r));
  mbase = `http://127.0.0.1:${mock.srv.address().port}`;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "gispro-cloud-"));
  fs.mkdirSync(path.join(dir, "dist", "assets"), { recursive: true });
  fs.writeFileSync(path.join(dir, "dist", "index.html"), "<!doctype html><title>t</title>");
  fs.writeFileSync(path.join(dir, "dist", "assets", "app-1.js"), "console.log(1)");
  srv = createServer({ dataDir: path.join(dir, "data"), distDir: path.join(dir, "dist"), cloudfrontApi: mbase });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${srv.address().port}/api/`;
  admin = (await call("POST", "setup", { body: { username: "admin", password: PW, name: "Admin" } })).body.token;
});
after(() => { srv.close(); mock.srv.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test("publish to S3-compatible storage: uploads, cleans up and remembers the settings, not the keys", async () => {
  const a = (await call("POST", "items", { token: admin, body: { type: "webmap", title: "Flood map", access: "public" } })).body;
  const b = (await call("POST", "items", { token: admin, body: { type: "webmap", title: "Parcels", access: "public" } })).body;
  await call("POST", "items", { token: admin, body: { type: "webmap", title: "Draft", access: "private" } });
  const to = { kind: "s3", bucket: "maps-bucket", region: "us-west-2", key: "AK", secret: "SECRET-XYZ", endpoint: mbase, prefix: "portal", distribution: "E1TEST" };
  let r = await call("POST", "publish-cloud", { token: admin, body: to });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.items, 2);
  assert.equal(r.body.cdn, "I123", "CloudFront refreshed");
  assert.ok(mock.objs.has("maps-bucket/portal/index.html") && mock.objs.has(`maps-bucket/portal/site/items/${a.id}.json`) && !mock.objs.has("maps-bucket/index.html"));
  assert.equal(mock.objs.get("maps-bucket/portal/assets/app-1.js").cache, "public, max-age=31536000, immutable");
  assert.equal(mock.objs.get("maps-bucket/portal/site/site.json").cache, "no-cache");
  assert.match(mock.objs.get("maps-bucket/portal/index.html").type, /text\/html/);
  const site = JSON.parse(mock.objs.get("maps-bucket/portal/site/site.json").body);
  assert.equal(site.items.length, 2); assert.equal(site.org.hosting, undefined, "hosting settings stay off the public site");
  // the last upload is index.html / site.json, after everything they need
  const puts = mock.log.filter((x) => x.method === "PUT").map((x) => x.path);
  assert.ok(puts.indexOf("/maps-bucket/portal/site/site.json") > puts.indexOf(`/maps-bucket/portal/site/items/${a.id}.json`));
  // un-share one and publish again: it's removed
  await call("PATCH", `items/${b.id}`, { token: admin, body: { access: "org" } });
  r = await call("POST", "publish-cloud", { token: admin, body: to });
  assert.equal(r.body.removed, 1);
  assert.ok(!mock.objs.has(`maps-bucket/portal/site/items/${b.id}.json`));
  const h = (await call("GET", "hosting", { token: admin })).body;
  assert.equal(h.target, "s3"); assert.equal(h.s3.bucket, "maps-bucket"); assert.equal(h.s3.distribution, "E1TEST");
  assert.ok(!JSON.stringify(h).includes("SECRET-XYZ") && !fs.readFileSync(path.join(dir, "data", "hosting.json"), "utf8").includes("SECRET"), "keys never saved");
  assert.ok(!fs.readFileSync(path.join(dir, "data", "activity.log"), "utf8").includes("SECRET"));
  // wrong keys: a clear error, no crash
  r = await call("POST", "publish-cloud", { token: admin, body: { ...to, key: "NOPE" } });
  assert.equal(r.status, 400); assert.match(r.body.error, /AccessDenied/);
});

test("publish to Azure Storage with a SAS URL", async () => {
  const sas = `${mbase}/$web?sv=2022-11-02&sp=rwdl&sig=good`;
  let r = await call("POST", "publish-cloud", { token: admin, body: { kind: "azure", sas } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(mock.objs.has("$web/index.html") && mock.objs.has("$web/site/site.json"));
  const put = mock.log.find((x) => x.method === "PUT" && x.path === "/$web/index.html");
  assert.equal(put.h["x-ms-blob-type"], "BlockBlob");
  const h = (await call("GET", "hosting", { token: admin })).body;
  assert.equal(h.target, "azure"); assert.equal(h.azure.account_url, `${mbase}/$web`);
  assert.ok(!fs.readFileSync(path.join(dir, "data", "hosting.json"), "utf8").includes("sig="), "the SAS token is never saved");
  r = await call("POST", "publish-cloud", { token: admin, body: { kind: "azure", sas: `${mbase}/$web?sv=1&sig=bad` } });
  assert.equal(r.status, 400);
  r = await call("POST", "publish-cloud", { token: admin, body: { kind: "azure", sas: `${mbase}/$web` } });
  assert.equal(r.status, 400); assert.match(r.body.error, /SAS/);
});

test("only administrators publish or see the hosting settings", async () => {
  const u = (await call("POST", "users", { token: admin, body: { name: "Pat Field", username: "pfield", password: PW, role: "creator" } })).body;
  const t = (await call("POST", "auth/login", { body: { username: "pfield", password: PW } })).body.token;
  assert.equal((await call("GET", "hosting", { token: t })).status, 403);
  assert.equal((await call("POST", "publish-cloud", { token: t, body: { kind: "azure", sas: "x" } })).status, 403);
  assert.ok(u.id);
});

test("publishing never sends a token or key: a site holding one is stopped before anything is uploaded or written", async () => {
  const { findSecrets, redact } = await import("../../shared/secrets.mjs");
  assert.deepEqual(findSecrets("ghp_" + "a".repeat(36)), ["a GitHub token"]);
  assert.deepEqual(findSecrets("key AKIA" + "B".repeat(16)), ["an AWS access key ID"]);
  assert.deepEqual(findSecrets("https://acct.blob.core.windows.net/$web?sv=1&sig=" + "c".repeat(30)), ["an Azure SAS token"]);
  assert.deepEqual(findSecrets("tiles at https://tiles.example.com/{z}/{x}/{y}.png and colour #ff0000"), [], "ordinary site text passes");
  assert.equal(redact("failed for SECRET-XYZ-123 and sk-ant-" + "d".repeat(30), ["SECRET-XYZ-123"]), "failed for [hidden] and [hidden]");

  const to = { kind: "s3", bucket: "leak-bucket", region: "us-west-2", key: "AK", secret: "SECRET-XYZ-123", endpoint: mbase };
  // a public item whose description has the publishing key pasted into it
  const it = (await call("POST", "items", { token: admin, body: { type: "webmap", title: "Oops", access: "public", description: "uploaded with SECRET-XYZ-123" } })).body;
  const before = mock.log.filter((x) => x.method === "PUT").length;
  let r = await call("POST", "publish-cloud", { token: admin, body: to });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /Nothing was published.*site\/items\/.*the key used to publish/);
  assert.ok(!r.body.error.includes("SECRET-XYZ-123"), "the error names the kind of secret, never the secret");
  assert.equal(mock.log.filter((x) => x.method === "PUT").length, before, "not one file was uploaded");
  // a portal AI key in an item is caught too, and so is anything shaped like a token
  await call("PATCH", `items/${it.id}`, { token: admin, body: { description: "token ghp_" + "e".repeat(36) } });
  r = await call("POST", "publish-cloud", { token: admin, body: { kind: "azure", sas: `${mbase}/$web?sv=2022-11-02&sp=rwdl&sig=good` } });
  assert.equal(r.status, 400); assert.match(r.body.error, /a GitHub token/);
  // the folder export is checked the same way, and writes nothing
  const out = path.join(dir, "pages-leak");
  r = await call("POST", "export-pages", { token: admin, body: { out } });
  assert.equal(r.status, 400); assert.ok(!fs.existsSync(out));
  // hosting settings never keep anything shaped like a key, even if sent
  await call("PUT", "hosting", { token: admin, body: { target: "s3", s3: { bucket: "b", site_url: "https://x.example.com/?token=" + "f".repeat(20), endpoint: "https://AKIA" + "G".repeat(16) + ".example.com" } } });
  const h = fs.readFileSync(path.join(dir, "data", "hosting.json"), "utf8");
  assert.ok(!h.includes("fffff") && !h.includes("GGGG"));
  // take the secret out and it publishes
  await call("PATCH", `items/${it.id}`, { token: admin, body: { description: "fixed" } });
  r = await call("POST", "publish-cloud", { token: admin, body: to });
  assert.equal(r.status, 200, JSON.stringify(r.body));
});
