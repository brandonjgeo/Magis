// SPDX-License-Identifier: Apache-2.0
// A last check before anything is published (GitHub Pages, Amazon S3, Azure Storage, a folder or a server): no file may
// carry a token, key or password. Publishing stops and names the file and the kind of secret, never the secret itself.
// Used by the portal's server and by the browser app (GitHub Pages mode), so it has no Node imports.

const PATTERNS = [
  ["a GitHub token", /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})\b/],
  ["an AWS access key ID", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ["an AWS secret access key", /aws_?secret_?access_?key["']?\s*[:=]\s*["']?[A-Za-z0-9/+=]{40}/i],
  ["an Azure storage account key", /AccountKey=[A-Za-z0-9+/=]{40,}/],
  ["an Azure SAS token", /[?&]sig=[A-Za-z0-9%/+=]{20,}/],
  ["an Anthropic API key", /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ["an OpenAI-style API key", /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}/],
  ["a Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["a Slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ["a private key", /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/],
  ["a token in a web address", /[?&](?:access_token|token|client_secret|password|passwd|auth)=[^&#"'\s<>]{12,}/i],
  ["a password in a web address", /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@"'<>]+:[^/\s@"'<>]{6,}@/i],
];
// formats that can't hold text a person reads, so aren't scanned
const BINARY = /\.(png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|eot|pbf|mvt|tif{1,2}|zip|gz|br|mp4|webm|pdf)$/i;

const decode = (c) => (typeof c === "string" ? c : c == null ? "" : new TextDecoder("utf-8", { fatal: false }).decode(c instanceof ArrayBuffer ? new Uint8Array(c) : c));

/** The kinds of secret in a text (never the values). known: secrets in use for this publish, matched exactly. */
export function findSecrets(text, known = []) {
  const t = decode(text), out = [];
  for (const k of known) if (k && String(k).length >= 8 && t.includes(String(k))) out.push("the key used to publish");
  for (const [kind, re] of PATTERNS) if (re.test(t)) out.push(kind);
  return [...new Set(out)];
}

export class SecretError extends Error {
  constructor(found) {
    const list = found.slice(0, 5).map((f) => `${f.path} (${f.kinds.join(", ")})`).join("; ");
    super(`Nothing was published: ${found.length === 1 ? "a file looks like it holds" : `${found.length} files look like they hold`} a secret: ${list}. `
      + "Remove the token or key from the item or layer (for a layer's web address, use a key restricted to your site or a service that needs no key), then publish again.");
    this.status = 400;
    this.found = found;
  }
}

/** Throw a SecretError if any file holds a secret. files: [{ path, content }] (content: text or bytes); read(f) gives the bytes of others. */
export async function assertNoSecrets(files, known = [], read = null) {
  const found = [];
  for (const f of files) {
    if (f.delete || BINARY.test(f.path)) continue;
    const c = f.content !== undefined ? f.content : read ? await read(f) : "";
    const kinds = findSecrets(c, known);
    if (kinds.length) found.push({ path: f.path, kinds });
  }
  if (found.length) throw new SecretError(found);
}

/** A message with any of the known secrets, and anything shaped like one, blanked out. */
export function redact(text, known = []) {
  let t = String(text ?? "");
  for (const k of known) if (k && String(k).length >= 8) t = t.split(String(k)).join("[hidden]");
  for (const [, re] of PATTERNS) t = t.replace(new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g"), "[hidden]");
  return t;
}
