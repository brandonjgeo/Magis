// A shared GIS Pro project carries its whole folder; the portal lists what's in each version's package.
import { test } from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { Store } from "../store.mjs";

/** A plain zip (stored, no compression) of { name: text }. */
function zip(files) {
  const local = [], central = [];
  let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = Buffer.from(name), d = Buffer.from(text), crc = zlib.crc32(d);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt32LE(crc, 14); h.writeUInt32LE(d.length, 18); h.writeUInt32LE(d.length, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc, 16); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(d.length, 24);
    c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42);
    local.push(h, n, d); central.push(c, n);
    off += 30 + n.length + d.length;
  }
  const cd = Buffer.concat(central), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(Object.keys(files).length, 8); e.writeUInt16LE(Object.keys(files).length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...local, cd, e]);
}

test("package contents: the project first, then folders, then files", () => {
  const c = Store.packageContents(zip({
    "notes.txt": "field notes",
    "data/landmarks.gpkg": "x".repeat(1000),
    "data/roads/roads.shp": "y".repeat(500),
    "Sacramento, CA.gispro": "z".repeat(200),
    "results.gpkg": "r".repeat(300),
    "docs/": "",
  }));
  assert.equal(c.files, 5);
  assert.equal(c.unpacked, 11 + 1000 + 500 + 200 + 300);
  assert.deepEqual(c.top.map((t) => t.name), ["Sacramento, CA.gispro", "data/", "notes.txt", "results.gpkg"]);
  assert.deepEqual(c.top[1], { name: "data/", files: 2, size: 1500, folder: true });
});

test("package contents: not a zip gives nothing, not an error", () => {
  assert.equal(Store.packageContents(Buffer.from("PK not really a zip")), null);
  assert.equal(Store.packageContents(Buffer.alloc(0)), null);
});
