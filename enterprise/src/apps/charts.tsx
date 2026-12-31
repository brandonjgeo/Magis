// Small SVG charts for dashboards: bar, column, pie, donut and line. No chart library needed.
import { useEffect, useRef, useState } from "react";
import { fmtNum } from "../map/symbols";

export type Datum = { key: string; value: number; color?: string };

function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [s, setS] = useState({ w: 300, h: 200 });
  useEffect(() => {
    const el = ref.current!;
    const ro = new ResizeObserver(() => setS({ w: Math.max(40, el.clientWidth), h: Math.max(40, el.clientHeight) }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, s] as const;
}

const short = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

export function Chart({ kind, data, colors, active, onPick, valueLabel }: { kind: string; data: Datum[]; colors: string[]; active?: string | null; onPick?: (k: string) => void; valueLabel?: string }) {
  const [ref, { w, h }] = useSize<HTMLDivElement>();
  const col = (d: Datum, i: number) => d.color || colors[i % colors.length];
  const dim = (k: string) => (active && active !== k ? 0.3 : 1);
  if (!data.length) return <div ref={ref} className="chart empty">No data</div>;
  let svg: React.ReactNode = null;
  if (kind === "pie" || kind === "donut") {
    const total = data.reduce((s, d) => s + Math.max(0, d.value), 0) || 1;
    const legendW = w > 340 ? Math.min(160, w * 0.38) : 0;
    const r = Math.max(10, Math.min((w - legendW) / 2, h / 2) - 6), cx = (w - legendW) / 2, cy = h / 2;
    let a0 = -Math.PI / 2;
    const arcs = data.map((d, i) => {
      const a1 = a0 + (Math.max(0, d.value) / total) * Math.PI * 2;
      const large = a1 - a0 > Math.PI ? 1 : 0;
      const ri = kind === "donut" ? r * 0.58 : 0;
      const p = (rr: number, a: number) => `${cx + rr * Math.cos(a)} ${cy + rr * Math.sin(a)}`;
      const path = data.length === 1
        ? `M${cx - r} ${cy}A${r} ${r} 0 1 0 ${cx + r} ${cy}A${r} ${r} 0 1 0 ${cx - r} ${cy}` + (ri ? `M${cx - ri} ${cy}A${ri} ${ri} 0 1 1 ${cx + ri} ${cy}A${ri} ${ri} 0 1 1 ${cx - ri} ${cy}` : "")
        : `M${p(r, a0)}A${r} ${r} 0 ${large} 1 ${p(r, a1)}` + (ri ? `L${p(ri, a1)}A${ri} ${ri} 0 ${large} 0 ${p(ri, a0)}Z` : `L${cx} ${cy}Z`);
      a0 = a1;
      return <path key={d.key} d={path} fill={col(d, i)} opacity={dim(d.key)} stroke="var(--d-panel)" strokeWidth={1.5} fillRule="evenodd" onClick={() => onPick?.(d.key)} style={{ cursor: onPick ? "pointer" : undefined }}><title>{`${d.key}: ${fmtNum(d.value)} (${((d.value / total) * 100).toFixed(1)}%)`}</title></path>;
    });
    svg = <>
      {arcs}
      {kind === "donut" && <text x={cx} y={cy} textAnchor="middle" dominantBaseline="central" className="ctotal">{fmtNum(total)}</text>}
      {legendW > 0 && data.slice(0, Math.floor(h / 18)).map((d, i) => (
        <g key={d.key} transform={`translate(${w - legendW + 4},${10 + i * 18})`} opacity={dim(d.key)} onClick={() => onPick?.(d.key)} style={{ cursor: onPick ? "pointer" : undefined }}>
          <rect width={10} height={10} rx={2} fill={col(d, i)} /><text x={15} y={9} className="clab">{short(d.key, 18)}</text>
        </g>
      ))}
    </>;
  } else if (kind === "line") {
    const pad = { l: 44, r: 10, t: 10, b: 24 };
    const max = Math.max(...data.map((d) => d.value), 0), min = Math.min(...data.map((d) => d.value), 0);
    const X = (i: number) => pad.l + (data.length < 2 ? (w - pad.l - pad.r) / 2 : (i / (data.length - 1)) * (w - pad.l - pad.r));
    const Y = (v: number) => pad.t + (1 - (v - min) / (max - min || 1)) * (h - pad.t - pad.b);
    const pts = data.map((d, i) => `${X(i)},${Y(d.value)}`).join(" ");
    const every = Math.ceil(data.length / Math.max(1, Math.floor((w - pad.l) / 60)));
    svg = <>
      {[0, 0.5, 1].map((t) => { const v = min + (max - min) * t; return <g key={t}><line x1={pad.l} x2={w - pad.r} y1={Y(v)} y2={Y(v)} className="grid" /><text x={pad.l - 6} y={Y(v)} textAnchor="end" dominantBaseline="central" className="clab">{fmtNum(v)}</text></g>; })}
      <polygon points={`${X(0)},${Y(min)} ${pts} ${X(data.length - 1)},${Y(min)}`} fill={colors[0]} opacity={0.14} />
      <polyline points={pts} fill="none" stroke={colors[0]} strokeWidth={2.2} strokeLinejoin="round" />
      {data.map((d, i) => <circle key={d.key} cx={X(i)} cy={Y(d.value)} r={active === d.key ? 5 : 3} fill={colors[0]} onClick={() => onPick?.(d.key)} style={{ cursor: onPick ? "pointer" : undefined }}><title>{`${d.key}: ${fmtNum(d.value)}`}</title></circle>)}
      {data.map((d, i) => i % every === 0 && <text key={"t" + d.key} x={X(i)} y={h - 6} textAnchor="middle" className="clab">{short(d.key, 10)}</text>)}
    </>;
  } else if (kind === "bar") {
    const lab = Math.min(140, w * 0.36);
    const bh = Math.max(8, Math.min(26, (h - 4) / data.length - 4));
    const max = Math.max(...data.map((d) => d.value), 1e-9);
    const valW = 12 + 7.4 * Math.max(...data.map((d) => fmtNum(d.value).length));
    svg = data.slice(0, Math.floor(h / (bh + 4))).map((d, i) => {
      const y = 2 + i * (bh + 4), bw = Math.max(1, (Math.max(0, d.value) / max) * Math.max(10, w - lab - valW));
      return (
        <g key={d.key} opacity={dim(d.key)} onClick={() => onPick?.(d.key)} style={{ cursor: onPick ? "pointer" : undefined }}>
          <text x={lab - 6} y={y + bh / 2} textAnchor="end" dominantBaseline="central" className="clab">{short(d.key, Math.floor(lab / 6.5))}</text>
          <rect x={lab} y={y} width={bw} height={bh} rx={3} fill={col(d, i)}><title>{`${d.key}: ${fmtNum(d.value)}`}</title></rect>
          <text x={lab + bw + 5} y={y + bh / 2} dominantBaseline="central" className="cval">{fmtNum(d.value)}</text>
        </g>
      );
    });
  } else {
    const pad = { l: 40, r: 6, t: 14, b: 26 };
    const max = Math.max(...data.map((d) => d.value), 1e-9);
    const bw = (w - pad.l - pad.r) / data.length;
    svg = <>
      {[0, 0.5, 1].map((t) => { const y = pad.t + (1 - t) * (h - pad.t - pad.b); return <g key={t}><line x1={pad.l} x2={w - pad.r} y1={y} y2={y} className="grid" /><text x={pad.l - 6} y={y} textAnchor="end" dominantBaseline="central" className="clab">{fmtNum(max * t)}</text></g>; })}
      {data.map((d, i) => {
        const bh = (Math.max(0, d.value) / max) * (h - pad.t - pad.b), x = pad.l + i * bw;
        return (
          <g key={d.key} opacity={dim(d.key)} onClick={() => onPick?.(d.key)} style={{ cursor: onPick ? "pointer" : undefined }}>
            <rect x={x + bw * 0.14} y={h - pad.b - bh} width={Math.max(1, bw * 0.72)} height={bh} rx={3} fill={col(d, i)}><title>{`${d.key}: ${fmtNum(d.value)}`}</title></rect>
            {bw > 26 && <text x={x + bw / 2} y={h - 8} textAnchor="middle" className="clab">{short(d.key, Math.floor(bw / 6.5))}</text>}
          </g>
        );
      })}
    </>;
  }
  return <div ref={ref} className="chart"><svg width={w} height={h} role="img" aria-label={valueLabel || "Chart"}>{svg}</svg></div>;
}

export function Gauge({ value, min, max, color, label }: { value: number; min: number; max: number; color: string; label: string }) {
  const [ref, { w, h }] = useSize<HTMLDivElement>();
  const t = Math.max(0, Math.min(1, (value - min) / (max - min || 1)));
  const r = Math.max(10, Math.min(w / 2 - 10, h - 34)), cx = w / 2, cy = h - 22;
  const p = (a: number) => `${cx + r * Math.cos(a)} ${cy + r * Math.sin(a)}`;
  const a = Math.PI + t * Math.PI;
  return (
    <div ref={ref} className="chart">
      <svg width={w} height={h} role="img" aria-label={`${label}: ${fmtNum(value)}`}>
        <path d={`M${p(Math.PI)}A${r} ${r} 0 0 1 ${p(2 * Math.PI)}`} fill="none" stroke="var(--d-sep)" strokeWidth={r * 0.22} strokeLinecap="round" />
        {t > 0 && <path d={`M${p(Math.PI)}A${r} ${r} 0 0 1 ${p(a)}`} fill="none" stroke={color} strokeWidth={r * 0.22} strokeLinecap="round" />}
        <text x={cx} y={cy - r * 0.25} textAnchor="middle" className="gval" style={{ fontSize: Math.max(14, r * 0.38) }}>{fmtNum(value)}</text>
        <text x={cx - r} y={cy + 16} textAnchor="middle" className="clab">{fmtNum(min)}</text>
        <text x={cx + r} y={cy + 16} textAnchor="middle" className="clab">{fmtNum(max)}</text>
      </svg>
    </div>
  );
}
