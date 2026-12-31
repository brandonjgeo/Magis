// Organization theme: presets plus every color the admin can change, applied as CSS variables.
import type { Org } from "./api";
import { hex } from "./map/symbols";

export type Theme = Org["theme"];
export const PRESETS: Record<string, Partial<Theme> & { label: string }> = {
  harbor: { label: "Harbor", brand: "#0a6cff", accent: "#00a37a", header: "#0f1b2d", header_text: "#ffffff", bg: "#f5f6f8", surface: "#ffffff", text: "#1c1f24" },
  forest: { label: "Forest", brand: "#2f7d4f", accent: "#c98a1b", header: "#173326", header_text: "#f3f6ef", bg: "#f4f5f0", surface: "#ffffff", text: "#1d241f" },
  canyon: { label: "Canyon", brand: "#c2562b", accent: "#2a7f8f", header: "#3b2219", header_text: "#fff6ef", bg: "#faf6f1", surface: "#ffffff", text: "#2a1f1a" },
  glacier: { label: "Glacier", brand: "#2b7bb9", accent: "#7b61ff", header: "#ffffff", header_text: "#13293d", bg: "#f2f6fa", surface: "#ffffff", text: "#13293d" },
  civic: { label: "Civic", brand: "#5b3cc4", accent: "#e0457b", header: "#1d1538", header_text: "#ffffff", bg: "#f6f5fa", surface: "#ffffff", text: "#1f1b2e" },
  slate: { label: "Slate", brand: "#3d8bfd", accent: "#20c997", header: "#111418", header_text: "#e8eaed", bg: "#16191d", surface: "#1f2329", text: "#e8eaed", mode: "dark" },
};
export const FONTS: Record<string, { label: string; css: string }> = {
  system: { label: "System (San Francisco, Segoe UI)", css: `-apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif` },
  humanist: { label: "Humanist (Gill Sans, Calibri)", css: `"Gill Sans", "Gill Sans MT", Calibri, "Trebuchet MS", sans-serif` },
  serif: { label: "Serif (Georgia, Cambria)", css: `Georgia, Cambria, "Times New Roman", serif` },
  editorial: { label: "Editorial (Charter, Iowan)", css: `Charter, "Bitstream Charter", "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif` },
  mono: { label: "Technical (monospace)", css: `ui-monospace, "Cascadia Code", "SF Mono", Menlo, Consolas, monospace` },
  rounded: { label: "Rounded (SF Rounded, Nunito)", css: `ui-rounded, "SF Pro Rounded", Nunito, "Segoe UI", sans-serif` },
};

export const lum = (c: string) => { const [r, g, b] = hex(c).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
export const onColor = (c: string) => (lum(c) > 0.45 ? "#111418" : "#ffffff");
export const isDark = (t: Theme) => t.mode === "dark" || (t.mode === "auto" && matchMedia("(prefers-color-scheme: dark)").matches) || lum(t.bg) < 0.2;
const alpha = (c: string, a: number) => { const [r, g, b] = hex(c); return `rgba(${r},${g},${b},${a})`; };

/** CSS variables for a theme. Used for the whole portal and for a story's or dashboard's own theme. */
export function themeVars(t: Theme, darkOverride?: boolean): Record<string, string> {
  let th = t;
  if (darkOverride && !isDark(t)) th = { ...t, bg: "#16191d", surface: "#1f2329", text: "#e8eaed" };
  const dark = isDark(th) || !!darkOverride;
  return {
    "--brand": th.brand, "--brand-on": onColor(th.brand), "--brand-soft": alpha(th.brand, dark ? 0.22 : 0.1),
    "--accent": th.accent, "--accent-on": onColor(th.accent),
    "--header": th.header, "--header-text": th.header_text,
    "--bg": th.bg, "--surface": th.surface, "--text": th.text,
    "--mute": alpha(th.text, 0.62), "--faint": alpha(th.text, 0.4), "--sep": alpha(th.text, dark ? 0.14 : 0.1), "--hover": alpha(th.text, dark ? 0.08 : 0.05),
    "--field": dark ? alpha("#ffffff", 0.06) : alpha(th.text, 0.04),
    "--shadow": dark ? "0 1px 2px rgba(0,0,0,.5), 0 8px 24px rgba(0,0,0,.35)" : "0 1px 2px rgba(16,24,40,.06), 0 8px 24px rgba(16,24,40,.08)",
    "--radius": `${th.radius ?? 12}px`, "--font": FONTS[th.font]?.css || FONTS.system.css, "color-scheme": dark ? "dark" : "light",
  };
}

export function applyTheme(t: Theme, userDark: boolean) {
  const vars = themeVars(t, userDark);
  const root = document.documentElement;
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
  root.dataset.dark = String(vars["color-scheme"] === "dark");
}
