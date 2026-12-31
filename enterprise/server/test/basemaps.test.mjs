// Basemaps: the desktop and the portal share one module, and no map service is used
// whose terms don't allow it in another product without an account.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");

test("the desktop and the portal use the same basemap module", () => {
  assert.equal(read("enterprise/src/map/basemaps.ts"), read("app/src/basemaps.ts"));
});

// Esri's hosted maps and OpenStreetMap's own tile and font servers are not for use as an app's built-in basemap.
const BANNED = [/arcgisonline\.com/i, /\.arcgis\.com/i, /tile\.openstreetmap\.org/i, /opentopomap\.org/i, /fonts\.openmaptiles\.org/i];

function* files(dir) {
  for (const n of readdirSync(dir)) {
    if (["node_modules", "dist", "target", ".pixi", "skill", "__pycache__"].includes(n)) continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) yield* files(p);
    else if (/\.(ts|tsx|mjs|js|py|html|json)$/.test(n)) yield p;
  }
}

test("no Esri or OpenStreetMap tile servers in the code", () => {
  const hits = [];
  for (const d of ["app/src", "enterprise/src", "enterprise/shared", "enterprise/server", "engine/gispro_engine", "engine/gpropy"]) {
    for (const f of files(join(ROOT, d))) {
      if (f.endsWith("basemaps.test.mjs")) continue;
      const t = readFileSync(f, "utf8");
      for (const re of BANNED) if (re.test(t)) hits.push(`${f.slice(ROOT.length + 1)}: ${re}`);
    }
  }
  assert.deepEqual(hits, []);
});
