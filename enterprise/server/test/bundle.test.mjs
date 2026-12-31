// The desktop installer bundles the portal server from tauri.conf.json's resources. Every file the
// server imports must be in them, or an installed GIS Pro Enterprise can't start.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ENT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const CONF = path.join(ENT, "..", "app", "src-tauri", "tauri.conf.json");

function imports(file, seen = new Set()) {
  if (seen.has(file)) return seen;
  seen.add(file);
  const src = fs.readFileSync(file, "utf8");
  for (const m of src.matchAll(/(?:from\s+|import\s*\(\s*)["'](\.{1,2}\/[^"']+)["']/g)) imports(path.resolve(path.dirname(file), m[1]), seen);
  return seen;
}

test("the installer bundles every module the portal server imports", { skip: !fs.existsSync(CONF) }, () => {
  const res = JSON.parse(fs.readFileSync(CONF, "utf8")).bundle.resources;
  const confDir = path.dirname(CONF);
  const covered = (f) => Object.keys(res).some((src) => {
    const abs = path.resolve(confDir, src);
    if (src.includes("*")) {
      const dir = path.dirname(abs), ext = path.extname(abs);
      return path.dirname(f) === dir && f.endsWith(ext);
    }
    return f === abs || f.startsWith(abs + path.sep);
  });
  const missing = [...imports(path.join(ENT, "server", "server.mjs"))].filter((f) => !covered(f)).map((f) => path.relative(ENT, f));
  assert.deepEqual(missing, []);
});

// GIS Pro's launcher may pass the server's path as \\?\C:\... (Tauri's resource folder). The server must
// still see it was started as a script and start, not quietly exit.
test("the server starts when given a \\\\?\\ path", { skip: process.platform !== "win32" }, async () => {
  const { spawn } = await import("node:child_process");
  const os = await import("node:os");
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "gpe-unc-"));
  const script = "\\\\?\\" + path.join(ENT, "server", "server.mjs");
  const child = spawn(process.execPath, [script, "--port", "0", "--host", "127.0.0.1", "--data", data], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (b) => { out += b; });
  child.stderr.on("data", (b) => { out += b; });
  const started = await new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), 8000);
    child.stdout.on("data", () => { if (/is running at/.test(out)) { clearTimeout(t); resolve(true); } });
    child.on("exit", () => { clearTimeout(t); resolve(false); });
  });
  child.kill();
  assert.ok(started, `the server didn't start: ${out || "(no output)"}`);
});
