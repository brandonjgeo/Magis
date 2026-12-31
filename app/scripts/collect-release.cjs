// SPDX-License-Identifier: Apache-2.0
// Copies the installers and uninstallers just built into the top-level release/ folder, so they are in one
// place: release/windows (setup program, MSI, uninstaller) or release/macos (.dmg, uninstaller), with the
// release notes beside them. Run by `npm run release` and `npm run release:mac` after the build.
const fs = require("fs");
const path = require("path");

const app = path.resolve(__dirname, "..");
const root = path.resolve(app, "..");
const out = path.join(root, "release");
const mac = process.argv.includes("--mac") || process.platform === "darwin";
const bundle = mac
  ? path.join(app, "src-tauri", "target", "aarch64-apple-darwin", "release", "bundle")
  : path.join(app, "src-tauri", "target", "release", "bundle");

const want = mac
  ? [[path.join(bundle, "dmg"), /\.dmg$/i], [path.join(__dirname, "macos"), /^Uninstall Magis Desktop\.command$/]]
  : [[path.join(bundle, "nsis"), /(-setup\.exe|^Uninstall Magis Desktop\.exe)$/i], [path.join(bundle, "msi"), /\.msi$/i]];

const dest = path.join(out, mac ? "macos" : "windows");
fs.rmSync(dest, { recursive: true, force: true }); // only this platform's old copies
fs.mkdirSync(dest, { recursive: true });
const copied = [];
for (const [dir, re] of want) {
  if (!fs.existsSync(dir)) continue;
  for (const f of fs.readdirSync(dir).filter((n) => re.test(n))) {
    fs.copyFileSync(path.join(dir, f), path.join(dest, f));
    if (f.endsWith(".command")) fs.chmodSync(path.join(dest, f), 0o755);
    copied.push(f);
  }
}
for (const f of ["RELEASE_NOTES.md", "LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md"]) {
  const src = f === "RELEASE_NOTES.md" ? path.join(__dirname, f) : path.join(root, f);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(out, f));
}
if (!copied.some((f) => /\.(exe|msi|dmg)$/i.test(f))) { console.error(`No installer found in ${bundle}. Build first.`); process.exit(1); }
console.log(`\nInstallers are in ${dest}:\n` + copied.map((f) => `  ${f}`).join("\n"));
