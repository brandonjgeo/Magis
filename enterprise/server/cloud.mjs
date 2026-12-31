// SPDX-License-Identifier: Apache-2.0
// Publishing the public site to cloud storage, with no SDKs: Amazon S3 (or any S3-compatible store,
// such as MinIO, Cloudflare R2, Wasabi or DigitalOcean Spaces), with an optional CloudFront refresh,
// and Azure Storage (the static website's $web container, through a SAS URL).
// Keys and SAS URLs are used for one publish and never written anywhere.
import { assertNoSecrets, redact } from "../shared/secrets.mjs";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".geojson": "application/geo+json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8", ".pdf": "application/pdf", ".csv": "text/csv; charset=utf-8", ".map": "application/json", ".wasm": "application/wasm",
};
export const typeOf = (p) => TYPES[path.extname(p).toLowerCase()] || "application/octet-stream";
// the app's hashed assets never change; the pages and the site's data must be fetched fresh
const cacheOf = (p) => (/^assets\//.test(p) ? "public, max-age=31536000, immutable" : "no-cache");

const sha256 = (b) => crypto.createHash("sha256").update(b).digest("hex");
const hmac = (k, s) => crypto.createHmac("sha256", k).update(s).digest();
// RFC 3986 encoding, as AWS signs it
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
const encPath = (p) => p.split("/").map(enc).join("/");

/**
 * AWS Signature Version 4: the headers to send with a request (Authorization, x-amz-date, x-amz-content-sha256).
 * `headers` are the other headers to sign; `date` is for tests.
 */
export function sigv4({ method, url, headers = {}, body = "", region, service, key, secret, session, date = new Date() }) {
  const u = new URL(url);
  const amz = date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const day = amz.slice(0, 8);
  const hash = headers["x-amz-content-sha256"] || sha256(body);
  const h = { ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, " ")])), host: u.host, "x-amz-date": amz, "x-amz-content-sha256": hash };
  if (session) h["x-amz-security-token"] = session;
  const names = Object.keys(h).sort();
  const query = [...u.searchParams.entries()].map(([k, v]) => [enc(k), enc(v)]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("&");
  const canonical = [method, encPath(decodeURIComponent(u.pathname)), query, names.map((n) => `${n}:${h[n]}\n`).join(""), names.join(";"), hash].join("\n");
  const scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amz, scope, sha256(canonical)].join("\n");
  const k = hmac(hmac(hmac(hmac("AWS4" + secret, day), region), service), "aws4_request");
  const sig = crypto.createHmac("sha256", k).update(toSign).digest("hex");
  return { ...h, authorization: `AWS4-HMAC-SHA256 Credential=${key}/${scope}, SignedHeaders=${names.join(";")}, Signature=${sig}` };
}

const xmlAll = (xml, tag) => [...xml.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g"))].map((m) => m[1].replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'"));
const xmlOne = (xml, tag) => xmlAll(xml, tag)[0];

async function check(r, what, secrets = []) {
  if (r.ok) return r;
  const t = await r.text().catch(() => "");
  const code = xmlOne(t, "Code") || "";
  const msg = xmlOne(t, "Message") || t.slice(0, 200);
  const hint = r.status === 403 ? " Check the keys and that they can write to it." : r.status === 404 ? " Check the name and region." : "";
  throw Object.assign(new Error(redact(`${what}: ${r.status} ${code} ${msg}`.trim() + hint, secrets)), { status: r.status === 403 || r.status === 404 ? 400 : 502 });
}

/** An S3 bucket (Amazon's, or another store's at `endpoint`). `prefix` puts the site in a folder of the bucket. */
export function s3Target({ bucket, region = "us-east-1", key, secret, session = "", endpoint = "", prefix = "" }) {
  if (!bucket || !key || !secret) throw Object.assign(new Error("Enter the bucket, the access key ID and the secret access key."), { status: 400 });
  if (!/^[a-z0-9][a-z0-9.\-]{1,61}[a-z0-9]$/.test(bucket)) throw Object.assign(new Error("That isn't a valid bucket name."), { status: 400 });
  region = region || "us-east-1";
  prefix = String(prefix || "").replace(/^\/+|\/+$/g, "");
  const pre = prefix ? prefix + "/" : "";
  // Amazon: the bucket in the host name. Other stores: the bucket in the path, which they all take.
  const base = endpoint ? `${endpoint.replace(/\/+$/, "")}/${bucket}` : `https://${bucket}.s3.${region}.amazonaws.com`;
  const sign = (method, url, headers, body) => sigv4({ method, url, headers, body, region, service: "s3", key, secret, session });
  const secrets = [key, secret, session];
  return {
    secrets,
    name: `s3://${bucket}${prefix ? "/" + prefix : ""}`,
    site: endpoint ? `${base}/${pre}index.html` : `http://${bucket}.s3-website-${region}.amazonaws.com/${pre}`,
    async put(p, body, type) {
      const url = `${base}/${encPath(pre + p)}`;
      const headers = { "content-type": type, "cache-control": cacheOf(p) };
      await check(await fetch(url, { method: "PUT", headers: sign("PUT", url, headers, body), body }), `Couldn't upload ${p}`);
    },
    async list(under) {
      const out = [];
      let token = "";
      do {
        const url = `${base}/?list-type=2&prefix=${enc(pre + under)}${token ? `&continuation-token=${enc(token)}` : ""}`;
        const t = await (await check(await fetch(url, { headers: sign("GET", url, {}, "") }), "Couldn't list the bucket")).text();
        out.push(...xmlAll(t, "Key").map((k) => k.slice(pre.length)));
        token = xmlOne(t, "IsTruncated") === "true" ? xmlOne(t, "NextContinuationToken") || "" : "";
      } while (token);
      return out;
    },
    async del(p) {
      const url = `${base}/${encPath(pre + p)}`;
      await check(await fetch(url, { method: "DELETE", headers: sign("DELETE", url, {}, "") }), `Couldn't remove ${p}`);
    },
    /** Tell CloudFront to fetch everything again, so visitors see the new site at once. */
    async refreshCdn(distribution, api = "https://cloudfront.amazonaws.com") {
      if (!distribution) return null;
      const body = `<?xml version="1.0" encoding="UTF-8"?><InvalidationBatch xmlns="http://cloudfront.amazonaws.com/doc/2020-05-31/"><Paths><Quantity>1</Quantity><Items><Path>/${pre}*</Path></Items></Paths><CallerReference>gispro-${Date.now()}</CallerReference></InvalidationBatch>`;
      const url = `${api}/2020-05-31/distribution/${enc(distribution)}/invalidation`;
      const headers = { "content-type": "text/xml" };
      const t = await (await check(await fetch(url, { method: "POST", headers: sigv4({ method: "POST", url, headers, body, region: "us-east-1", service: "cloudfront", key, secret, session }), body }), "Couldn't refresh CloudFront")).text();
      return xmlOne(t, "Id") || "requested";
    },
  };
}

/** An Azure Storage container through a SAS URL, for example https://account.blob.core.windows.net/$web?sv=…&sig=… */
export function azureTarget({ sas, prefix = "" }) {
  let u;
  try { u = new URL(String(sas || "").trim()); } catch { throw Object.assign(new Error("Paste the container's SAS URL: https://<account>.blob.core.windows.net/$web?sv=…"), { status: 400 }); }
  if (!u.searchParams.get("sig")) throw Object.assign(new Error("That URL has no SAS token (sig=…). Make one for the container with Read, Write, Delete and List permissions."), { status: 400 });
  const container = u.pathname.replace(/\/+$/, "");
  if (!container || container === "/") throw Object.assign(new Error("The SAS URL must name the container, usually $web."), { status: 400 });
  const qs = u.search.slice(1);
  const secrets = [qs, u.searchParams.get("sig")];
  prefix = String(prefix || "").replace(/^\/+|\/+$/g, "");
  const pre = prefix ? prefix + "/" : "";
  const base = u.origin + container;
  const V = { "x-ms-version": "2021-08-06" };
  return {
    secrets,
    name: `${u.host}${container}${prefix ? "/" + prefix : ""}`,
    // the static website's address has a zone in it only Azure knows (Storage account > Static website)
    site: container === "/$web" ? null : `${base}/${pre}index.html`,
    async put(p, body, type) {
      const r = await fetch(`${base}/${encPath(pre + p)}?${qs}`, { method: "PUT", body, headers: { ...V, "x-ms-blob-type": "BlockBlob", "content-type": type, "x-ms-blob-content-type": type, "x-ms-blob-cache-control": cacheOf(p) } });
      await check(r, `Couldn't upload ${p}`);
    },
    async list(under) {
      const out = [];
      let marker = "";
      do {
        const r = await check(await fetch(`${base}?restype=container&comp=list&prefix=${enc(pre + under)}${marker ? `&marker=${enc(marker)}` : ""}&${qs}`, { headers: V }), "Couldn't list the container");
        const t = await r.text();
        out.push(...xmlAll(t, "Name").map((k) => k.slice(pre.length)));
        marker = xmlOne(t, "NextMarker") || "";
      } while (marker);
      return out;
    },
    async del(p) {
      const r = await fetch(`${base}/${encPath(pre + p)}?${qs}`, { method: "DELETE", headers: V });
      if (r.status !== 404) await check(r, `Couldn't remove ${p}`);
    },
  };
}

/**
 * Upload the files ([{path, file|content}]) to a target, a few at a time, pages last so a visitor
 * never gets a page whose files aren't there yet; then remove the site's old items, layers and files.
 */
export async function upload(target, files, { clean = ["site/items/", "site/layers/", "site/files/"], known = [] } = {}) {
  // check every file before the first upload, so a site with a secret in it is never partly published
  await assertNoSecrets(files, [...(target.secrets || []), ...known], async (f) => (f.file ? fs.readFileSync(f.file) : ""));
  const last = (p) => p === "index.html" || p === "404.html" || p === "site/site.json";
  const order = [...files.filter((f) => !last(f.path)), ...files.filter((f) => last(f.path))];
  const first = order.filter((f) => !last(f.path)), pages = order.filter((f) => last(f.path));
  const send = async (f) => target.put(f.path, f.file ? fs.readFileSync(f.file) : Buffer.from(f.content ?? ""), typeOf(f.path));
  const pool = async (list) => { let i = 0; await Promise.all(Array.from({ length: Math.min(6, list.length) }, async () => { while (i < list.length) await send(list[i++]); })); };
  await pool(first);
  await pool(pages);
  const keep = new Set(files.map((f) => f.path));
  let removed = 0;
  for (const under of clean) {
    for (const k of await target.list(under)) if (!keep.has(k)) { await target.del(k); removed++; }
  }
  return { uploaded: files.length, removed };
}
