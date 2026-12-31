// SPDX-License-Identifier: Apache-2.0
// Where the portal keeps a model provider's API key when an administrator asks it to (Organization → AI, "Keep it").
// Never in plain text and never in what browsers get:
//   Windows: DPAPI, encrypted for the Windows account the portal runs as.
//   macOS:   the account's Keychain (login keychain), through the security tool.
//   Linux and others, or when the Keychain can't be used (a service with no unlocked keychain):
//            AES-256-GCM, with a master key kept outside the portal's data folder, so a copy or backup of the data folder
//            carries no usable key. The master key comes from MAGIS_SECRET_KEY if it is set (for containers: mount it
//            as a secret), otherwise from a file made on first use (mode 600) in the account's config folder.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const SERVICE = "Magis Enterprise AI";
const LEGACY = "GIS Pro Enterprise AI"; // what earlier versions, before the rename, called it: still read

function dpapi(op, text) {
  const ps = op === "protect"
    ? "Add-Type -AssemblyName System.Security; $t=[Console]::In.ReadToEnd(); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($t),$null,'CurrentUser'))"
    : "Add-Type -AssemblyName System.Security; $t=[Console]::In.ReadToEnd(); [Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($t.Trim()),$null,'CurrentUser'))";
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { input: text, encoding: "utf8", windowsHide: true, timeout: 20000 });
  if (r.status !== 0) throw new Error("Windows couldn't protect the key: " + (r.stderr || "").trim().split("\n")[0]);
  return r.stdout.trim();
}

// the security tool reads its commands from stdin with -i, so the key never appears in a process listing
const quote = (s) => '"' + String(s).replace(/(["\\])/g, "\\$1") + '"';
function keychain(op, account, key, service = SERVICE) {
  const cmd = op === "set" ? `add-generic-password -U -a ${quote(account)} -s ${quote(service)} -w ${quote(key)}`
    : op === "get" ? `find-generic-password -a ${quote(account)} -s ${quote(service)} -w`
    : `delete-generic-password -a ${quote(account)} -s ${quote(service)}`;
  const r = spawnSync("/usr/bin/security", ["-i"], { input: cmd + "\n", encoding: "utf8", timeout: 20000 });
  if (r.status !== 0 || /error|could not be found/i.test(r.stderr || "")) throw new Error("The Keychain couldn't be used: " + (r.stderr || "").trim().split("\n")[0]);
  return (r.stdout || "").trim();
}

export class KeyVault {
  /** dir: the portal's data folder. store: "dpapi", "keychain" or "file" (default: by platform). secretDir: where the file store's master key lives. */
  constructor({ dir, env = process.env, store = null, secretDir = null }) {
    this.dir = dir;
    this.env = env;
    this.store = store || env.MAGIS_KEY_STORE || (process.platform === "win32" ? "dpapi" : process.platform === "darwin" ? "keychain" : "file");
    const conf = env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
    // earlier versions (called GIS Pro) kept the master key in gispro-enterprise: keep using it, or their kept keys can't be read
    const old = path.join(conf, "gispro-enterprise"), mine = path.join(conf, "magis-enterprise");
    this.secretDir = secretDir || env.MAGIS_SECRET_DIR || env.GISPRO_SECRET_DIR || (fs.existsSync(old) && !fs.existsSync(mine) ? old : mine);
  }
  /** How a kept key is protected here, in words, for the settings page. */
  describe() {
    return this.store === "dpapi" ? "encrypted with Windows for the account the portal runs as"
      : this.store === "keychain" ? "in the macOS Keychain of the account the portal runs as"
      : this.env.MAGIS_SECRET_KEY ? "encrypted with the MAGIS_SECRET_KEY master key"
      : `encrypted, with a master key kept outside the data folder (${this.secretDir})`;
  }
  base(p) { return path.join(this.dir, p === "anthropic" ? "ai-key" : `ai-key-${p}`); }
  master() {
    if (this.env.MAGIS_SECRET_KEY) return crypto.createHash("sha256").update(this.env.MAGIS_SECRET_KEY).digest();
    const f = path.join(this.secretDir, "master.key");
    if (!fs.existsSync(f)) {
      fs.mkdirSync(this.secretDir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(f, crypto.randomBytes(32).toString("base64"), { mode: 0o600 });
    }
    return Buffer.from(fs.readFileSync(f, "utf8").trim(), "base64");
  }
  encrypt(text) {
    const iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", this.master(), iv);
    const body = Buffer.concat([c.update(text, "utf8"), c.final()]);
    return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), body.toString("base64")].join(".");
  }
  decrypt(s) {
    const [, iv, tag, body] = String(s).trim().split(".");
    const d = crypto.createDecipheriv("aes-256-gcm", this.master(), Buffer.from(iv, "base64"));
    d.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([d.update(Buffer.from(body, "base64")), d.final()]).toString("utf8");
  }
  /** Keep a key. Returns how it was kept. On macOS, falls back to the encrypted file when the Keychain can't be used. */
  save(p, key) {
    this.remove(p);
    if (this.store === "dpapi") { fs.writeFileSync(this.base(p) + ".dpapi", dpapi("protect", key), { mode: 0o600 }); return "dpapi"; }
    if (this.store === "keychain") {
      try { keychain("set", p, key); fs.writeFileSync(this.base(p) + ".keychain", "in the Keychain\n", { mode: 0o600 }); return "keychain"; }
      catch { /* a service account with no unlocked keychain: use the encrypted file */ }
    }
    fs.writeFileSync(this.base(p) + ".enc", this.encrypt(key), { mode: 0o600 });
    return "file";
  }
  /** The kept key, or "" when none is kept here (or it was kept for another account or master key). */
  load(p) {
    const b = this.base(p);
    try {
      if (fs.existsSync(b + ".dpapi") && process.platform === "win32") return dpapi("unprotect", fs.readFileSync(b + ".dpapi", "utf8"));
      if (fs.existsSync(b + ".keychain") && process.platform === "darwin") { try { return keychain("get", p); } catch { return keychain("get", p, null, LEGACY); } }
      if (fs.existsSync(b + ".enc")) return this.decrypt(fs.readFileSync(b + ".enc", "utf8"));
    } catch { /* enter it again */ }
    return "";
  }
  remove(p) {
    const b = this.base(p);
    if (fs.existsSync(b + ".keychain") && process.platform === "darwin") { for (const s of [SERVICE, LEGACY]) { try { keychain("delete", p, null, s); } catch { /* already gone */ } } }
    for (const ext of [".dpapi", ".keychain", ".enc"]) fs.rmSync(b + ext, { force: true });
  }
}
