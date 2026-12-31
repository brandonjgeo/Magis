// AI with other model providers: the OpenAI chat format (OpenAI, Azure, Gemini, local servers…) and Amazon Bedrock.
// A stand-in answers in each provider's format, so nothing leaves the computer.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "../server.mjs";
import { readJson } from "../ai.mjs";

const calls = [];
let answer = null; // (url, body) -> { status, json }
const aiFetch = async (url, opts = {}) => {
  const body = opts.body ? JSON.parse(opts.body) : null;
  calls.push({ url, headers: opts.headers || {}, body });
  const a = answer(url, body);
  return new Response(JSON.stringify(a.json), { status: a.status || 200, headers: { "content-type": "application/json" } });
};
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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "gispro-aip-"));
  fs.mkdirSync(path.join(dir, "dist"));
  fs.writeFileSync(path.join(dir, "dist", "index.html"), "<!doctype html><title>t</title>");
  const env = { AWS_ACCESS_KEY_ID: "AKIDEXAMPLE", AWS_SECRET_ACCESS_KEY: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY" };
  srv = createServer({ dataDir: path.join(dir, "data"), distDir: path.join(dir, "dist"), aiFetch, env });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${srv.address().port}/api/`;
  admin = (await call("POST", "setup", { body: { username: "admin", password: PW, name: "Admin" } })).body.token;
});
after(() => { srv.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test("turned on with no key: the buttons show, and asking says what's missing", async () => {
  let r = await call("PUT", "ai/settings", { token: admin, body: { enabled: true } });
  assert.equal(r.body.provider, "anthropic"); assert.equal(r.body.key, "none"); assert.match(r.body.missing, /key for Claude/);
  const org = (await call("GET", "org")).body;
  assert.deepEqual([org.ai.enabled, org.ai.ready], [true, false]);
  r = await call("POST", "ai", { token: admin, body: { task: "rewrite", how: "improve", text: "teh map" } });
  assert.equal(r.status, 503); assert.match(r.body.error, /isn't set up yet.*key for Claude/);
});

test("a local server in the OpenAI format: no key, structured output, and plain JSON where the server lacks it", async () => {
  let r = await call("PUT", "ai/settings", { token: admin, body: { provider: "ollama", model: "llama3.3" } });
  assert.equal(r.body.base_url, ""); assert.equal(r.body.key, "keyless"); assert.equal(r.body.missing, "");
  assert.equal((await call("PUT", "ai/settings", { token: admin, body: { base_url: "file:///etc" } })).status, 400);
  answer = (url, b) => (b.response_format?.type === "json_schema" ? { status: 400, json: { error: { message: "response_format json_schema not supported" } } }
    : { json: { choices: [{ finish_reason: "stop", message: { content: "```json\n" + JSON.stringify({ summary: "Flood zones.", tags: ["flooding"], description: "<p>x</p>" }) + "\n```" } }] } });
  r = await call("POST", "ai", { token: admin, body: { task: "describe", title: "Cedar Creek", type: "webmap", context: "Layers: Floodplain" } });
  assert.equal(r.status, 200); assert.equal(r.body.result.summary, "Flood zones.");
  const [first, second] = calls.slice(-2);
  assert.equal(first.url, "http://localhost:11434/v1/chat/completions"); assert.equal(first.body.model, "llama3.3");
  assert.equal(first.body.response_format.type, "json_schema"); assert.equal(second.body.response_format.type, "json_object");
  assert.equal(first.headers.authorization, undefined, "a local server gets no key");
  assert.match(first.body.messages[0].content, /JSON schema/);
});

test("OpenAI and Azure: the key goes in the right header, and a refused key says so", async () => {
  await call("PUT", "ai/settings", { token: admin, body: { provider: "openai_platform", model: "some-model" } });
  assert.match((await call("GET", "ai/settings", { token: admin })).body.missing, /key for OpenAI/);
  const k = "sk-proj-" + "y".repeat(30);
  let r = await call("PUT", "ai/key", { token: admin, body: { key: k } });
  assert.equal(r.body.key, "memory"); assert.ok(!JSON.stringify(r.body).includes("yyyy"));
  answer = () => ({ json: { choices: [{ finish_reason: "stop", message: { content: "Better text." } }] } });
  r = await call("POST", "ai", { token: admin, body: { task: "rewrite", how: "improve", text: "teh map" } });
  assert.equal(r.body.result, "Better text.");
  assert.equal(calls.at(-1).url, "https://api.openai.com/v1/chat/completions"); assert.equal(calls.at(-1).headers.authorization, `Bearer ${k}`);
  answer = () => ({ status: 401, json: { error: { message: "Incorrect API key" } } });
  r = await call("POST", "ai", { token: admin, body: { task: "rewrite", how: "improve", text: "teh map" } });
  assert.equal(r.status, 400); assert.match(r.body.error, /refused the key/);

  r = await call("PUT", "ai/settings", { token: admin, body: { provider: "azure", model: "my-deployment" } });
  assert.match(r.body.missing, /Azure resource's endpoint/);
  await call("PUT", "ai/settings", { token: admin, body: { base_url: "https://contoso.openai.azure.com/openai/v1/" } });
  await call("PUT", "ai/key", { token: admin, body: { key: "a".repeat(32) } });
  answer = () => ({ json: { choices: [{ finish_reason: "stop", message: { content: "ok" } }] } });
  await call("POST", "ai", { token: admin, body: { task: "rewrite", how: "fix", text: "x" } });
  assert.equal(calls.at(-1).url, "https://contoso.openai.azure.com/openai/v1/chat/completions");
  assert.equal(calls.at(-1).headers["api-key"], "a".repeat(32)); assert.equal(calls.at(-1).headers.authorization, undefined);
  // each provider keeps its own key
  assert.equal((await call("PUT", "ai/settings", { token: admin, body: { provider: "openai_platform", model: "m" } })).body.key, "memory");
  answer = () => ({ json: { data: [{ id: "b-model" }, { id: "a-model" }] } });
  assert.deepEqual((await call("POST", "ai/models", { token: admin, body: {} })).body.models, ["a-model", "b-model"]);
});

test("Amazon Bedrock: Converse with SigV4 from the server's AWS credentials, structured output through a tool", async () => {
  let r = await call("PUT", "ai/settings", { token: admin, body: { provider: "bedrock", model: "us.example.model-v1:0", region: "us-west-2" } });
  assert.equal(r.body.key, "aws"); assert.equal(r.body.missing, "");
  answer = () => ({ json: { stopReason: "tool_use", output: { message: { content: [{ toolUse: { name: "answer", input: { title: "Culverts", instructions: "i", questions: [] } } }] } } } });
  r = await call("POST", "ai", { token: admin, body: { task: "survey", purpose: "culverts" } });
  assert.equal(r.status, 200); assert.equal(r.body.result.title, "Culverts");
  const c = calls.at(-1);
  assert.equal(c.url, "https://bedrock-runtime.us-west-2.amazonaws.com/model/us.example.model-v1%3A0/converse");
  assert.match(c.headers.authorization, /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/us-west-2\/bedrock\/aws4_request/);
  assert.equal(c.body.toolConfig.toolChoice.tool.name, "answer");
  answer = () => ({ json: { stopReason: "guardrail_intervened", output: { message: { content: [{ text: "no" }] } } } });
  r = await call("POST", "ai", { token: admin, body: { task: "rewrite", how: "improve", text: "x" } });
  assert.equal(r.status, 422); assert.match(r.body.error, /declined/);
  assert.equal((await call("PUT", "ai/settings", { token: admin, body: { region: "us west" } })).status, 400);
});

test("reading JSON out of a model's answer", () => {
  assert.deepEqual(readJson('{"a":1}'), { a: 1 });
  assert.deepEqual(readJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(readJson('Here you go: {"a":{"b":2}} hope that helps'), { a: { b: 2 } });
  assert.throws(() => readJson("no json"), /couldn't be read/);
});

test("keys kept for any provider: encrypted outside the data folder, loaded again, and used before an environment variable", async () => {
  const { AI } = await import("../ai.mjs");
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "gispro-keys-"));
  const secret = path.join(d, "secret"), data = path.join(d, "data");
  fs.mkdirSync(data);
  const k = "gsk_" + "z".repeat(30);
  const a = new AI({ dataDir: data, env: { GROQ_API_KEY: "from-env-1234567" }, keyStore: "file", secretDir: secret });
  assert.equal(a.source({ provider: "groq" }), "env");
  a.setKey("groq", k, true);
  assert.equal(a.source({ provider: "groq" }), "saved");
  assert.equal(a.key("groq"), k, "a key entered here is used before the environment variable");
  const onDisk = fs.readFileSync(path.join(data, "ai-key-groq.enc"), "utf8");
  assert.ok(!onDisk.includes("zzzz") && onDisk.startsWith("v1."), "kept encrypted");
  assert.ok(fs.existsSync(path.join(secret, "master.key")) && !fs.readdirSync(data).includes("master.key"), "the master key is outside the data folder");
  const b = new AI({ dataDir: data, env: {}, keyStore: "file", secretDir: secret });
  assert.equal(b.key("groq"), k, "loaded again after a restart");
  const c = new AI({ dataDir: data, env: {}, keyStore: "file", secretDir: path.join(d, "other") });
  assert.equal(c.key("groq"), "", "a copy of the data folder alone has no usable key");
  b.clearKey("groq");
  assert.ok(!fs.existsSync(path.join(data, "ai-key-groq.enc")));
  assert.equal(new AI({ dataDir: data, env: { GISPRO_SECRET_KEY: "s3cret" }, keyStore: "file" }).vault.describe(), "encrypted with the GISPRO_SECRET_KEY master key");
  fs.rmSync(d, { recursive: true, force: true });
});

test("a key can be added for a provider before it's the saved one, and the page sees each provider's key", async () => {
  await call("PUT", "ai/settings", { token: admin, body: { provider: "anthropic" } });
  let r = await call("PUT", "ai/key", { token: admin, body: { provider: "mistral", key: "m".repeat(32) } });
  assert.equal(r.body.provider, "anthropic");
  assert.equal(r.body.keys.mistral, "memory");
  assert.equal(r.body.keys.ollama, "keyless");
  assert.equal(typeof r.body.kept_as, "string");
  r = await call("PUT", "ai/settings", { token: admin, body: { provider: "mistral", model: "mistral-small" } });
  assert.equal(r.body.key, "memory"); assert.equal(r.body.missing, "");
});
