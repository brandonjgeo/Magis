// SPDX-License-Identifier: Apache-2.0
// The organization's username convention, shared by the portal server and the web app.
// A pattern is text with tokens:
//   {first} {last}  the first and last name      {f} {l}  their first letters
//   {middle_initial}                              {org}    the organization's code (as typed, e.g. CA)
// Example: "{f}{last}_{org}" makes B. Goodenough at code CA into bgoodenough_CA, then bgoodenough2_CA if that is taken.

export const USERNAME_RE = /^[A-Za-z0-9._-]{2,40}$/;

export const PATTERNS = [
  ["{f}{last}", "First initial, last name", "bgoodenough"],
  ["{f}{last}_{org}", "First initial, last name, organization code", "bgoodenough_CA"],
  ["{first}.{last}", "First and last name with a dot", "b.goodenough"],
  ["{first}{l}", "First name, last initial", "bg"],
  ["{last}{f}", "Last name, first initial", "goodenoughb"],
];

/** Letters and digits only, accents removed: "José Núñez-Peña" -> ["jose", "nunezpena"]. */
export function nameParts(full) {
  const words = String(full || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .split(/\s+/).map((w) => w.replace(/[^a-z0-9]/g, "")).filter(Boolean);
  return { first: words[0] || "", last: words.length > 1 ? words[words.length - 1] : "", middle: words.length > 2 ? words[1] : "" };
}

const cleanCode = (c) => String(c || "").replace(/[^A-Za-z0-9]/g, "").slice(0, 12);

/** The username a pattern gives a name, before making it unique. */
export function applyPattern(pattern, name, code = "") {
  const p = nameParts(name);
  const org = cleanCode(code);
  let out = String(pattern || "{f}{last}")
    .replace(/\{first\}/g, p.first).replace(/\{last\}/g, p.last || p.first)
    .replace(/\{f\}/g, p.first.slice(0, 1)).replace(/\{l\}/g, (p.last || "").slice(0, 1))
    .replace(/\{middle_initial\}/g, p.middle.slice(0, 1)).replace(/\{org\}/g, org);
  out = out.replace(/[^A-Za-z0-9._-]/g, "").replace(/([._-])\1+/g, "$1").replace(/^[._-]+|[._-]+$/g, "");
  return out.slice(0, 40);
}

/** A unique username for a name: a number goes before the organization code (bgoodenough2_CA), or at the end. */
/** @param {string} pattern @param {string} name @param {string} [code] @param {(candidate: string) => boolean} [taken] @returns {string} */
export function usernameFor(pattern, name, code, taken = () => false) {
  const base = applyPattern(pattern, name, code);
  if (!base || base.length < 2) return "";
  if (!taken(base)) return base;
  const org = cleanCode(code);
  let stem = base, sfx = "";
  if (org && String(pattern).includes("{org}") && base.endsWith(org)) {
    const i = base.length - org.length, sep = /[._-]/.test(base[i - 1] || "") ? 1 : 0;
    stem = base.slice(0, i - sep); sfx = base.slice(i - sep);
  }
  for (let n = 2; n < 1000; n++) {
    const c = `${stem}${n}${sfx}`.slice(0, 40);
    if (!taken(c)) return c;
  }
  return "";
}

/** Whether a username follows the pattern for this name (allowing the number added for duplicates). */
export function followsPattern(pattern, name, code, username) {
  const base = applyPattern(pattern, name, code);
  if (!base) return true;
  const u = String(username || "").toLowerCase(), b = base.toLowerCase();
  if (u === b) return true;
  const org = cleanCode(code).toLowerCase();
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (org && b.endsWith(org)) {
    const sep = /[._-]/.test(b[b.length - org.length - 1] || "") ? b[b.length - org.length - 1] : "";
    const stem = b.slice(0, b.length - org.length - sep.length);
    return new RegExp(`^${esc(stem)}\\d{1,3}${esc(sep + org)}$`).test(u);
  }
  return new RegExp(`^${esc(b)}\\d{1,3}$`).test(u);
}
