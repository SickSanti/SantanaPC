import { useId, useMemo, useRef, useState } from 'react';

/*
  Wykresy liniowe w czystym SVG (bez bibliotek).
  Zasady: jedna seria = jedna oś (nigdy dwóch skal), linia 2 px, recesywna siatka,
  kolor serii neutralny; kolor stanu (bursztyn/czerwień) tylko razem z etykietą obok.
*/

export type Tone = 'neutral' | 'warn' | 'crit';

const TONE: Record<Tone, string> = {
  neutral: 'var(--series)',
  warn: 'var(--warn)',
  crit: 'var(--crit)',
};

function extent(values: (number | null)[], minSpan: number, floor?: number): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (v === null) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (!Number.isFinite(lo)) return [0, 1];
  if (hi - lo < minSpan) {
    const mid = (hi + lo) / 2;
    lo = mid - minSpan / 2;
    hi = mid + minSpan / 2;
  }
  if (floor !== undefined && lo < floor) {
    hi += floor - lo;
    lo = floor;
  }
  return [lo, hi];
}

function pathFor(values: (number | null)[], w: number, h: number, lo: number, hi: number, pad = 2) {
  const n = values.length;
  if (n < 2) return { line: '', area: '' };
  const x = (i: number) => (i / (n - 1)) * w;
  const y = (v: number) => pad + (1 - (v - lo) / (hi - lo || 1)) * (h - pad * 2);
  let line = '';
  let area = '';
  let open = false;
  let segStart = 0;
  values.forEach((v, i) => {
    if (v === null) {
      if (open) area += `L${x(i - 1)},${h}L${x(segStart)},${h}Z`;
      open = false;
      return;
    }
    const cmd = open ? 'L' : 'M';
    line += `${cmd}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
    area += `${cmd}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
    if (!open) segStart = i;
    open = true;
  });
  if (open) area += `L${x(n - 1)},${h}L${x(segStart)},${h}Z`;
  return { line, area };
}

/** Mały wykres na kafelku pulpitu — bez osi, z delikatnym wypełnieniem. */
export function Sparkline({
  values,
  tone = 'neutral',
  height = 36,
  minSpan = 10,
  floor,
}: {
  values: (number | null)[];
  tone?: Tone;
  height?: number;
  minSpan?: number;
  floor?: number;
}) {
  const gid = useId();
  const w = 200;
  const [lo, hi] = extent(values, minSpan, floor);
  const { line, area } = useMemo(() => pathFor(values, w, height, lo, hi), [values, height, lo, hi]);
  const color = TONE[tone];
  return (
    <svg viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" className="block w-full" style={{ height }} aria-hidden>
      <defs>
        <linearGradient id={gid} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity="0.18" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${gid})`} />
      <path d={line} fill="none" stroke={color} strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Wykres czarnej skrzynki: oś czasu (sekundy przed końcem zapisu), oś wartości, kursor z podpowiedzią.
 * markerT — pionowa linia (np. moment awarii).
 */
export function TimeChart({
  t,
  values,
  format,
  label,
  tone = 'neutral',
  minSpan = 1,
  floor,
  height = 120,
  hover: hoverIn,
  onHover,
}: {
  t: number[];
  values: (number | null)[];
  format: (v: number) => string;
  label: string;
  tone?: Tone;
  minSpan?: number;
  floor?: number;
  height?: number;
  /** Kursor wspólny dla kilku wykresów (indeks próbki). Bez tych pól wykres ma własny kursor. */
  hover?: number | null;
  onHover?: (i: number | null) => void;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const [ownHover, setOwnHover] = useState<number | null>(null);
  const hover = onHover ? (hoverIn ?? null) : ownHover;
  const setHover = onHover ?? setOwnHover;
  const W = 600;
  const H = height;
  const L = 44; // miejsce na etykiety osi Y
  const B = 18; // miejsce na oś X
  const plotW = W - L - 8;
  const plotH = H - B - 6;
  const [lo, hi] = extent(values, minSpan, floor);
  const n = values.length;
  const end = t[n - 1] ?? 0;
  const { line } = useMemo(() => pathFor(values, plotW, plotH, lo, hi, 4), [values, plotW, plotH, lo, hi]);
  const color = TONE[tone];
  const ticksY = [lo, (lo + hi) / 2, hi];
  const span = n > 1 ? (end - t[0]) / 1000 : 0;
  const ticksX = [0, 0.25, 0.5, 0.75, 1].map((f) => ({ f, s: Math.round(span * (1 - f)) }));

  const valid = values.filter((v): v is number => v !== null);
  const vMin = valid.length ? Math.min(...valid) : null;
  const vMax = valid.length ? Math.max(...valid) : null;

  const onMove = (e: React.PointerEvent) => {
    const r = ref.current?.getBoundingClientRect();
    if (!r || n < 2) return;
    const px = ((e.clientX - r.left) / r.width) * W - L;
    const i = Math.round((px / plotW) * (n - 1));
    setHover(i >= 0 && i < n ? i : null);
  };

  const hx = hover !== null ? L + (hover / (n - 1)) * plotW : 0;
  const hv = hover !== null ? values[hover] : null;
  const hy = hv !== null && hv !== undefined ? 6 + 4 + (1 - (hv - lo) / (hi - lo || 1)) * (plotH - 8) : 0;

  return (
    <div className="panel px-3 pt-2.5 pb-1">
      <div className="flex items-baseline justify-between gap-3 pb-1">
        <span className="truncate text-[13px] text-[var(--text-2)]" title={label}>
          {label}
        </span>
        <span className="num flex-none text-[12px] text-[var(--text-3)]">
          {hover !== null && hv !== null && hv !== undefined ? (
            <>
              <span className="text-[var(--text)]">{format(hv)}</span> · {Math.round((end - t[hover]) / 1000)} s przed końcem
            </>
          ) : vMin !== null && vMax !== null ? (
            <>
              min {format(vMin)} · max {format(vMax)}
            </>
          ) : (
            'brak danych'
          )}
        </span>
      </div>
      <svg
        ref={ref}
        viewBox={`0 0 ${W} ${H}`}
        className="block w-full touch-none"
        style={{ height: H }}
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
        role="img"
        aria-label={`${label}: od ${vMin !== null ? format(vMin) : '—'} do ${vMax !== null ? format(vMax) : '—'}`}
      >
        {ticksY.map((v, i) => {
          const y = 6 + 4 + (1 - (v - lo) / (hi - lo || 1)) * (plotH - 8);
          return (
            <g key={i}>
              <line x1={L} x2={W - 8} y1={y} y2={y} stroke="var(--line)" strokeWidth="1" />
              <text x={L - 6} y={y + 3.5} textAnchor="end" className="num" fontSize="10" fill="var(--text-3)">
                {format(v)}
              </text>
            </g>
          );
        })}
        {ticksX.map(({ f, s }) => (
          <text key={f} x={L + f * plotW} y={H - 4} textAnchor={f === 0 ? 'start' : f === 1 ? 'end' : 'middle'} fontSize="10" className="num" fill="var(--text-3)">
            {s === 0 ? 'koniec' : `−${s} s`}
          </text>
        ))}
        <g transform={`translate(${L},6)`}>
          <path d={line} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
        </g>
        {hover !== null && (
          <g pointerEvents="none">
            <line x1={hx} x2={hx} y1={6} y2={6 + plotH} stroke="var(--line-2)" strokeWidth="1" />
            {hv !== null && hv !== undefined && <circle cx={hx} cy={hy} r="4" fill={color} stroke="var(--panel)" strokeWidth="2" />}
          </g>
        )}
        <rect x={L} y={0} width={plotW} height={H - B} fill="transparent" />
      </svg>
    </div>
  );
}
