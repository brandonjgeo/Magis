// Line icons from the mockup.
import type { ReactElement, CSSProperties } from "react";
const P: Record<string, ReactElement> = {
  side: <><rect x="3" y="5" width="18" height="14" rx="3" /><path d="M9 5v14" /></>,
  stack: <><path d="M12 4l9 5-9 5-9-5 9-5z" /><path d="M3 14l9 5 9-5" /></>,
  box: <><rect x="4" y="4" width="7" height="7" rx="2" /><rect x="13" y="4" width="7" height="7" rx="2" /><rect x="4" y="13" width="7" height="7" rx="2" /><rect x="13" y="13" width="7" height="7" rx="2" /></>,
  spark: <><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" /><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" /></>,
  table: <><rect x="3" y="5" width="18" height="14" rx="3" /><path d="M3 10h18M9 10v9" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  popout: <><path d="M14 4h6v6M20 4l-8 8" /><path d="M18 14v4a2 2 0 01-2 2H6a2 2 0 01-2-2V8a2 2 0 012-2h4" /></>,
  float: <><rect x="3" y="4" width="18" height="16" rx="3" /><rect x="7" y="8" width="10" height="7" rx="1.5" /></>,
  dockb: <><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M3 14h18" /><path d="M12 7v4M10 9.5l2 2 2-2" /></>,
  dockl: <><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M9 4v16" /><path d="M16 12h-4M13.5 10l-2 2 2 2" /></>,
  dockr: <><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M15 4v16" /><path d="M8 12h4M10.5 10l2 2-2 2" /></>,
  dockt: <><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M3 9h18" /><path d="M12 17v-4M10 14.5l2-2 2 2" /></>,
  grip: <><circle cx="9" cy="7" r="1" /><circle cx="15" cy="7" r="1" /><circle cx="9" cy="12" r="1" /><circle cx="15" cy="12" r="1" /><circle cx="9" cy="17" r="1" /><circle cx="15" cy="17" r="1" /></>,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6" /></>,
  moon: <path d="M20 14.5A8 8 0 019.5 4a8 8 0 1010.5 10.5z" />,
  server: <><rect x="4" y="4" width="16" height="6" rx="2" /><rect x="4" y="14" width="16" height="6" rx="2" /><path d="M8 7h.01M8 17h.01" /></>,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.3-4.3" /></>,
  share: <><path d="M12 15V4M8 8l4-4 4 4" /><path d="M6 12v6a2 2 0 002 2h8a2 2 0 002-2v-6" /></>,
  cursor: <path d="M6 4l12 7-5 1.5L10.5 18z" />,
  ruler: <><rect x="3" y="8" width="18" height="8" rx="2" transform="rotate(-30 12 12)" /><path d="M8.5 11l1 1.7M11.5 9.3l1 1.7M14.5 7.6l1 1.7" /></>,
  pen: <><path d="M4 20l4-1 11-11-3-3L5 16z" /><path d="M14 6l3 3" /></>,
  x: <path d="M7 7l10 10M17 7L7 17" />,
  eye: <><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>,
  undo: <><path d="M9 14L4 9l5-5" /><path d="M4 9h10a6 6 0 010 12h-3" /></>,
  redo: <><path d="M15 14l5-5-5-5" /><path d="M20 9H10a6 6 0 000 12h3" /></>,
  up: <path d="M12 19V5M6 11l6-6 6 6" />,
  loc: <><path d="M12 21s-7-6.2-7-11a7 7 0 0114 0c0 4.8-7 11-7 11z" /><circle cx="12" cy="10" r="2.5" /></>,
  chev: <path d="M9 6l6 6-6 6" />,
  gear: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z" /></>,
  rotl: <><path d="M4 4v5h5" /><path d="M4.6 9A8 8 0 1112 20" /></>,
  rotr: <><path d="M20 4v5h-5" /><path d="M19.4 9A8 8 0 1012 20" /></>,
  text: <path d="M5 6V4h14v2M12 4v16M9 20h6" />,
  rect: <rect x="4" y="6" width="16" height="12" rx="1.5" />,
  ellipse: <ellipse cx="12" cy="12" rx="8" ry="6" />,
  line: <path d="M5 19L19 5" />,
  image: <><rect x="3" y="5" width="18" height="14" rx="2" /><circle cx="9" cy="10" r="1.6" /><path d="M21 16l-5-5-8 8" /></>,
  mapf: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 15l5-4 4 3 4-5 5 4" /></>,
  legend: <><rect x="4" y="5" width="4" height="3" /><rect x="4" y="11" width="4" height="3" /><rect x="4" y="17" width="4" height="3" /><path d="M11 6.5h9M11 12.5h9M11 18.5h6" /></>,
  north: <><path d="M12 3l5 16-5-4-5 4z" /></>,
  scalebar: <><path d="M3 15h18M3 11v8M12 13v4M21 11v8" /></>,
  unlock: <><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 017.5-2" /></>,
  eyeoff: <><path d="M3 3l18 18" /><path d="M10.6 5.1A10 10 0 0112 5c6 0 10 7 10 7a17 17 0 01-3.2 4M6.6 6.6C3.9 8.4 2 12 2 12s4 7 10 7a9.6 9.6 0 005.4-1.6" /></>,
  front: <><rect x="8" y="8" width="12" height="12" rx="1.5" /><path d="M4 16V5a1 1 0 011-1h11" /></>,
  back: <><rect x="4" y="4" width="12" height="12" rx="1.5" /><path d="M20 8v11a1 1 0 01-1 1H8" /></>,
  copy: <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V5a1 1 0 00-1-1H5a1 1 0 00-1 1v10a1 1 0 001 1h3" /></>,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0116 0" /></>,
  people: <><circle cx="9" cy="8" r="3.2" /><path d="M3 20a6 6 0 0112 0" /><circle cx="17" cy="9" r="2.6" /><path d="M15.5 14.2A5 5 0 0121 19" /></>,
  fit: <><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></>,
  db: <><ellipse cx="12" cy="5" rx="8" ry="3" /><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" /></>,
  globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 010 18M12 3a14 14 0 000 18" /></>,
  folder: <path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z" />,
  save: <><path d="M5 4h11l3 3v12a1 1 0 01-1 1H6a1 1 0 01-1-1z" /><path d="M8 4v5h7V4M8 20v-6h8v6" /></>,
  target: <><circle cx="12" cy="12" r="7" /><path d="M12 2v5M12 17v5M2 12h5M17 12h5" /></>,
  lock: <><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 018 0v3" /></>,
  dots: <><circle cx="6" cy="12" r="1.2" /><circle cx="12" cy="12" r="1.2" /><circle cx="18" cy="12" r="1.2" /></>,
  mountain: <><path d="M3 19l6-10 4 6 2-3 6 7z" /></>,
  grid: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3v18" /><path d="M5.5 6.5c4 2 9 2 13 0M5.5 17.5c4-2 9-2 13 0" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v6M12 7.5v.5" /></>,
  radius: <><circle cx="12" cy="12" r="8" /><path d="M12 12h8" /><circle cx="12" cy="12" r="1" /></>,
  rightangle: <path d="M5 5v14h14M5 13h6v6" />,
  arc: <><path d="M4 18C5 9 12 5 20 6" /><circle cx="4" cy="18" r="1.4" /><circle cx="20" cy="6" r="1.4" /></>,
  tangent: <path d="M3 18h8c5 0 9-4 9-11" />,
  check: <path d="m5 12.5 4.5 4.5L19 7" />,
  clipboard: <><rect x="6" y="5" width="12" height="16" rx="2" /><path d="M9 5V3.5h6V5M9 11h6M9 15h4" /></>,
  area: <><path d="M5 18l2-11 10-2 2 12z" /></>,
  bearing: <><circle cx="12" cy="12" r="8" /><path d="M12 12l4-6M12 4v2" /></>,
  pin: <><path d="M12 21s-6-6-6-11a6 6 0 0112 0c0 5-6 11-6 11z" /><circle cx="12" cy="10" r="2" /></>,
  trash: <><path d="M4 7h16M10 11v6M14 11v6" /><path d="M6 7l1 12a2 2 0 002 2h6a2 2 0 002-2l1-12M9 7V4h6v3" /></>,
};

export function I({ n, size, style }: { n: keyof typeof P | string; size?: number; style?: CSSProperties }) {
  return (
    <svg className="i" viewBox="0 0 24 24" style={{ ...(size ? { width: size, height: size } : {}), ...style }} aria-hidden="true">
      {P[n] ?? null}
    </svg>
  );
}

export function NorthArrow({ rotate = 0 }: { rotate?: number }) {
  // White upper half points north, darker lower half; no circle and no letter.
  return (
    <svg className="narrow" viewBox="0 0 14 26" aria-label="North arrow" style={{ transform: `rotate(${rotate}deg)` }}>
      <path d="M7 1l5.5 12H1.5z" fill="#fff" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
      <path d="M7 25l5.5-12H1.5z" fill="currentColor" opacity=".35" />
    </svg>
  );
}
