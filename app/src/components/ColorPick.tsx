// Color picker for symbology: a palette of color squares first (Transparent included), and the full
// color wheel with a hex field under Custom. One picker everywhere a layer's colors are chosen.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export const CLEAR = "transparent";
/** A color that draws nothing. */
export const isClear = (c?: string | null) => !!c && (/^(transparent|none)$/i.test(c) || /^#[0-9a-f]{6}00$/i.test(c) || /^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*0(\.0+)?\s*\)$/i.test(c));
/** CSS background for a color square: a checkerboard for transparent. */
export const swatchBg = (c?: string | null) =>
  isClear(c) ? "repeating-conic-gradient(#d1d1d6 0% 25%, #ffffff 0% 50%) 50% / 8px 8px" : c || "#9aa0a6";

// ten columns: grays, then each hue from light to dark
const GRID: string[][] = [
  ["#ffffff", "#f2f2f7", "#e5e5ea", "#d1d1d6", "#aeaeb2", "#8e8e93", "#636366", "#48484a", "#2c2c2e", "#000000"],
  ["#ffd6d6", "#ffe3c7", "#fff4bf", "#e3f5c4", "#c8f0d8", "#c9eef0", "#cfe6ff", "#d9dcff", "#ead6ff", "#ffd6ec"],
  ["#ff9b9b", "#ffc48a", "#ffe680", "#c2e88a", "#8fdcaf", "#8edde2", "#94c9ff", "#a7aeff", "#cfa3ff", "#ff9fcf"],
  ["#ff453a", "#ff9f0a", "#ffd60a", "#8ac926", "#30d158", "#40c8e0", "#0a84ff", "#5e5ce6", "#bf5af2", "#ff375f"],
  ["#c4261d", "#c96f00", "#b89600", "#5a8f1c", "#1f8f3d", "#1f8ca0", "#0058b8", "#3634a3", "#8a2eb8", "#b81d44"],
  ["#7a1610", "#7a4300", "#6e5a00", "#355411", "#125426", "#125563", "#00336b", "#201f63", "#521b6e", "#6e1128"],
  // map colors: water, vegetation, land, roads, buildings
  ["#a8d3f2", "#73b2ff", "#bee8ff", "#cfeaa8", "#89cd66", "#38a800", "#e6d3a3", "#d7c29e", "#ffaa00", "#828282"],
];
const RECENT = "gispro.colors.recent";
const recent = (): string[] => { try { return JSON.parse(localStorage.getItem(RECENT) || "[]"); } catch { return []; } };
function remember(c: string) {
  const r = [c, ...recent().filter((x) => x.toLowerCase() !== c.toLowerCase())].slice(0, 10);
  try { localStorage.setItem(RECENT, JSON.stringify(r)); } catch { /* private mode */ }
}

type Props = { value?: string | null; onChange: (c: string) => void; label: string; allowClear?: boolean; className?: string; children?: ReactNode; disabled?: boolean };

/** A color square (or children) that opens the picker. */
export function ColorPick({ value, onChange, label, allowClear = true, className = "cpk", children, disabled }: Props) {
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button ref={btn} type="button" className={className} disabled={disabled} aria-label={`${label}: ${isClear(value) ? "transparent" : value || "not set"}`} title={label} aria-haspopup="dialog" aria-expanded={open}
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen(!open); }}>
        {children ?? <span className="cpk-sq" style={{ background: swatchBg(value) }} />}
      </button>
      {open && <Picker anchor={btn.current} value={value} label={label} allowClear={allowClear} onPick={(c, done) => { onChange(c); if (c !== CLEAR) remember(c); if (done) setOpen(false); }} onClose={() => setOpen(false)} />}
    </>
  );
}

/** A labeled color field: the square, and the hex value you can type. */
export function ColorField({ label, value, onChange, allowClear = true }: { label: string; value?: string; onChange: (v: string) => void; allowClear?: boolean }) {
  return (
    <div className="fl">{label}
      <span className="colw">
        <ColorPick value={value} onChange={onChange} label={label} allowClear={allowClear} />
        <input value={isClear(value) ? "Transparent" : value || ""} aria-label={`${label}, as a hex code`} spellCheck={false}
          onChange={(e) => onChange(/^transparent$/i.test(e.target.value) ? CLEAR : e.target.value)} />
      </span>
    </div>
  );
}

function Picker({ anchor, value, label, allowClear, onPick, onClose }: { anchor: HTMLElement | null; value?: string | null; label: string; allowClear: boolean; onPick: (c: string, done: boolean) => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<"swatches" | "custom">("swatches");
  const [hex, setHex] = useState(isClear(value) ? "" : value || "");
  const [pos, setPos] = useState({ left: 0, top: 0 });
  useLayoutEffect(() => {
    const r = anchor?.getBoundingClientRect();
    const w = 272, h = box.current?.offsetHeight || 300;
    if (!r) return;
    const left = Math.max(8, Math.min(r.left, innerWidth - w - 8));
    const top = r.bottom + 6 + h > innerHeight - 8 ? Math.max(8, r.top - h - 6) : r.bottom + 6;
    setPos({ left, top });
  }, [anchor, tab]);
  useEffect(() => {
    const down = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node) && !anchor?.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    addEventListener("mousedown", down, true);
    addEventListener("keydown", key, true);
    return () => { removeEventListener("mousedown", down, true); removeEventListener("keydown", key, true); };
  }, [anchor]);
  const cur = (value || "").toLowerCase();
  const sq = (c: string, title = c) => (
    <button key={c + title} type="button" role="option" aria-selected={cur === c.toLowerCase()} title={title} aria-label={title} className="cpk-cell" style={{ background: swatchBg(c) }} onClick={() => onPick(c, true)} />
  );
  const rec = recent();
  return createPortal(
    <div ref={box} className="cpk-pop glass" role="dialog" aria-label={label} style={pos} onClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}>
      <div className="seg3" role="tablist">
        <button type="button" role="tab" aria-pressed={tab === "swatches"} onClick={() => setTab("swatches")}>Swatches</button>
        <button type="button" role="tab" aria-pressed={tab === "custom"} onClick={() => setTab("custom")}>Custom</button>
      </div>
      {tab === "swatches" ? (
        <>
          {allowClear && (
            <button type="button" className="cpk-clear" aria-pressed={isClear(value)} onClick={() => onPick(CLEAR, true)}>
              <span className="cpk-sq" style={{ background: swatchBg(CLEAR) }}><i /></span>Transparent<small>draws nothing</small>
            </button>
          )}
          <div className="cpk-grid" role="listbox" aria-label="Colors">{GRID.flat().map((c) => sq(c))}</div>
          {rec.length > 0 && <><div className="cpk-h">Recent</div><div className="cpk-grid">{rec.map((c) => sq(c, `${c} (recent)`))}</div></>}
        </>
      ) : (
        <div className="cpk-custom">
          <input type="color" aria-label="Pick any color" value={/^#[0-9a-f]{6}$/i.test(hex) ? hex : "#9aa0a6"} onChange={(e) => { setHex(e.target.value); onPick(e.target.value, false); }} />
          <label className="fl">Hex<input value={hex} spellCheck={false} placeholder="#3388ff" onChange={(e) => { setHex(e.target.value); if (/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(e.target.value)) onPick(e.target.value, false); }} /></label>
          <div className="acts" style={{ margin: 0 }}><button type="button" className="btn sm pri" onClick={onClose}>Done</button></div>
        </div>
      )}
    </div>,
    document.body,
  );
}
