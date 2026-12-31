// Builds "Uninstall Magis Desktop.exe" into the release bundle, beside the setup program.
// Uses the NSIS compiler that the Tauri build downloads (%LOCALAPPDATA%\tauri\NSIS-*).
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const app = path.resolve(__dirname, "..");
const conf = JSON.parse(fs.readFileSync(path.join(app, "src-tauri", "tauri.conf.json"), "utf8"));
const tauriDir = path.join(process.env.LOCALAPPDATA || "", "tauri");
const nsis = fs.existsSync(tauriDir) && fs.readdirSync(tauriDir).filter((d) => /^NSIS/i.test(d)).sort().reverse()
  .map((d) => path.join(tauriDir, d, "makensis.exe")).find((f) => fs.existsSync(f));
if (!nsis) { console.error("NSIS not found: run `npx tauri build` once first, which downloads it."); process.exit(1); }

const outDir = path.join(app, "src-tauri", "target", "release", "bundle", "nsis");
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, `Uninstall ${conf.productName}.exe`);
const r = spawnSync(nsis, [
  "/V2",
  `/DOUT=${out}`,
  `/DICON=${path.join(app, "src-tauri", "icons", "icon.ico")}`,
  `/DVERSION=${conf.version}`,
  path.join(app, "src-tauri", "windows", "uninstaller.nsi"),
], { stdio: "inherit" });
if (r.status !== 0) process.exit(r.status ?? 1);
console.log(`Built ${out}`);
