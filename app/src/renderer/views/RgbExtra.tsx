import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { motion } from 'motion/react';
import { hexToRgb, hsv, rgbToHex, type Rgb } from '../../shared/rgb';

/*
  Klocki zakładki „Podświetlenie”: wspólny zegar animacji (30 kl./s), pasek diod na canvasie,
  koło barw, neonowy suwak, przełącznik, panel sekcji i ikony. Style: sekcja `.rgbx-` w styles.css.
*/

// ---------- wspólny zegar: jedna pętla requestAnimationFrame dla wszystkich podglądów ----------

type Tick = (t: number) => void;
const subs = new Set<{ current: Tick }>();
let raf = 0;
let last = 0;

function loop(now: number) {
  raf = 0;
  // Okno schowane / zminimalizowane: pętla staje całkiem (wraca na `visibilitychange`).
  if (document.hidden || !subs.size) return;
  raf = requestAnimationFrame(loop);
  if (now - last < 1000 / 30 - 2) return;
  last = now;
  const t = now / 1000;
  for (const s of subs) s.current(t);
}

const start = () => {
  if (!raf && subs.size && !document.hidden) raf = requestAnimationFrame(loop);
};

let visHooked = false;

/** Wywołuje `cb(t)` (sekundy) ~30 razy na sekundę, dopóki komponent jest na ekranie, a okno widoczne. */
export function useTicker(cb: Tick) {
  const ref = useRef(cb);
  ref.current = cb;
  useEffect(() => {
    if (!visHooked) {
      visHooked = true;
      document.addEventListener('visibilitychange', start);
    }
    subs.add(ref);
    start();
    return () => {
      subs.delete(ref);
      if (!subs.size && raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
    };
  }, []);
}

/** Czy użytkownik prosi system o ograniczenie animacji. */
export function useReducedMotionPref(): boolean {
  const [r, setR] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const m = window.matchMedia('(prefers-reduced-motion: reduce)');
    const on = () => setR(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return r;
}

// ---------- canvas ----------

/** Dopasowuje rozmiar bufora canvasu do rozmiaru na ekranie (z DPI). Zwraca kontekst albo null. */
export function fitCanvas(canvas: HTMLCanvasElement | null): { ctx: CanvasRenderingContext2D; w: number; h: number; dpr: number } | null {
  if (!canvas) return null;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return null;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h, dpr };
}

/** Rysuje diody w jednym rzędzie na całą szerokość canvasu. Ciemna dioda zostaje widoczna jako szare kółko. */
export function drawLeds(canvas: HTMLCanvasElement | null, colors: Rgb[], slots = colors.length) {
  const f = fitCanvas(canvas);
  if (!f) return;
  const { ctx, w, h } = f;
  ctx.clearRect(0, 0, w, h);
  const n = Math.max(1, slots);
  const cell = w / n;
  const r = Math.max(1.4, Math.min(cell * 0.34, h * 0.3, 8));
  const glow = cell >= 4;
  for (let i = 0; i < n; i++) {
    const x = cell * (i + 0.5);
    const y = h / 2;
    const c = colors[i];
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    const lum = c ? Math.max(c[0], c[1], c[2]) : 0;
    if (!c || lum < 8) {
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#1b1f26';
      ctx.fill();
      continue;
    }
    const col = `rgb(${c[0] | 0} ${c[1] | 0} ${c[2] | 0})`;
    ctx.shadowColor = col;
    ctx.shadowBlur = glow ? r * 2.6 : 0;
    ctx.fillStyle = col;
    ctx.fill();
  }
  ctx.shadowBlur = 0;
}

/**
 * Tło karty efektu: kolory diod jako pionowe pasy na małym canvasie (np. 24×6 px). Przeglądarka rozciąga go
 * na całą kartę z wygładzaniem — wychodzi miękka, „rozmyta” poświata bez kosztownego filtra.
 */
export function drawWash(canvas: HTMLCanvasElement | null, colors: Rgb[]) {
  if (!canvas) return;
  const n = Math.max(1, colors.length);
  if (canvas.width !== n) canvas.width = n;
  if (canvas.height !== 4) canvas.height = 4;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  for (let i = 0; i < n; i++) {
    const c = colors[i] ?? [0, 0, 0];
    ctx.fillStyle = `rgb(${c[0] | 0} ${c[1] | 0} ${c[2] | 0})`;
    ctx.fillRect(i, 0, 1, 4);
  }
}

export function LedCanvas({ canvasRef, height = 22, className = '' }: { canvasRef: (el: HTMLCanvasElement | null) => void; height?: number; className?: string }) {
  return <canvas ref={canvasRef} className={`block w-full ${className}`} style={{ height }} />;
}

// ---------- kolor ----------

export const PRESETS: { hex: string; name: string }[] = [
  { hex: '#ffffff', name: 'Biały' },
  { hex: '#ff0000', name: 'Czerwony' },
  { hex: '#ff6a00', name: 'Pomarańczowy' },
  { hex: '#ffd000', name: 'Żółty' },
  { hex: '#00ff40', name: 'Zielony' },
  { hex: '#00e5ff', name: 'Turkusowy' },
  { hex: '#0050ff', name: 'Niebieski' },
  { hex: '#8a2be2', name: 'Fioletowy' },
  { hex: '#ff2d95', name: 'Różowy' },
];

/** '#rrggbb' → [h 0..360, s 0..1, v 0..1] */
export function hexToHsv(hex: string): [number, number, number] {
  const [r, g, b] = hexToRgb(hex).map((x) => x / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = 60 * (((g - b) / d) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
  }
  return [(h + 360) % 360, max === 0 ? 0 : d / max, max];
}

/** Koło barw: pierścień odcieni z uchwytem do przeciągania, w środku podgląd koloru. */
export function HueRing({
  value,
  onChange,
  disabled = false,
  size = 172,
  auto,
}: {
  value: string;
  onChange: (hex: string) => void;
  disabled?: boolean;
  size?: number;
  /** efekt sam dobiera kolory: środek pokazuje tęczę / skalę temperatury / zgaszone */
  auto?: 'rainbow' | 'temp' | 'off';
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const drag = useRef(false);
  const [h, s, v] = hexToHsv(value);
  const ringW = 18;
  const radius = size / 2 - ringW / 2;

  const pick = (e: ReactPointerEvent, first: boolean) => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const x = e.clientX - (r.left + r.width / 2);
    const y = e.clientY - (r.top + r.height / 2);
    // Klik w środek nie zmienia odcienia — tylko pierścień (i dalsze przeciąganie).
    if (first && Math.hypot(x, y) < size / 2 - ringW - 10) return false;
    let deg = (Math.atan2(x, -y) * 180) / Math.PI;
    if (deg < 0) deg += 360;
    onChange(rgbToHex(hsv(deg, s < 0.06 ? 1 : s, v < 0.06 ? 1 : v)));
    return true;
  };

  const a = (h * Math.PI) / 180;
  const kx = size / 2 + Math.sin(a) * radius;
  const ky = size / 2 - Math.cos(a) * radius;
  const knobCol = rgbToHex(hsv(h));

  return (
    <div
      ref={ref}
      className={`rgbx-hue ${disabled ? 'is-disabled' : ''}`}
      style={{ width: size, height: size, '--ring-w': `${ringW}px`, '--c': value } as CSSProperties}
      onPointerDown={(e) => {
        if (disabled) return;
        if (pick(e, true)) {
          drag.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
        }
      }}
      onPointerMove={(e) => drag.current && pick(e, false)}
      onPointerUp={() => (drag.current = false)}
      onPointerCancel={() => (drag.current = false)}
      role="slider"
      aria-label="Odcień"
      aria-valuemin={0}
      aria-valuemax={360}
      aria-valuenow={Math.round(h)}
    >
      <div className="rgbx-hue-ring" />
      <div className="rgbx-hue-core">
        <span className={`rgbx-hue-swatch ${auto ? `is-${auto}` : ''}`} />
        <span className="num rgbx-hue-hex">{auto === 'off' ? 'ZGASZONE' : auto ? 'AUTO' : value.toUpperCase()}</span>
      </div>
      {!disabled && <span className="rgbx-hue-knob" style={{ left: kx, top: ky, background: s < 0.06 ? '#ffffff' : knobCol }} />}
    </div>
  );
}

/** Próbki kolorów: neonowe kropki z poświatą. */
export function Swatches({ value, onChange, allowBlack = false, disabled = false }: { value: string; onChange: (hex: string) => void; allowBlack?: boolean; disabled?: boolean }) {
  const list = allowBlack ? [...PRESETS, { hex: '#000000', name: 'Czarny (zgaszone)' }] : PRESETS;
  return (
    <div className="rgbx-swatches">
      {list.map((p) => {
        const on = p.hex === value.toLowerCase();
        return (
          <button
            key={p.hex}
            title={p.name}
            aria-label={p.name}
            disabled={disabled}
            onClick={() => onChange(p.hex)}
            className={`rgbx-swatch ${on ? 'is-on' : ''} ${p.hex === '#000000' ? 'is-black' : ''}`}
            style={{ '--c': p.hex } as CSSProperties}
          />
        );
      })}
    </div>
  );
}

// ---------- suwak i przełącznik ----------

export function Slider({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  display,
  left,
  right,
  disabled = false,
  onPointerDown,
  track,
  accent,
}: {
  label: ReactNode;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  display?: string;
  left?: string;
  right?: string;
  disabled?: boolean;
  onPointerDown?: () => void;
  /** własne tło toru (np. gradient temperatury) zamiast wypełnienia */
  track?: string;
  /** kolor wypełnienia i poświaty (domyślnie akcent) */
  accent?: string;
}) {
  const p = max > min ? ((value - min) / (max - min)) * 100 : 0;
  const style = { '--p': `${p}%`, ...(accent ? { '--c': accent } : {}), ...(track ? { '--track': track } : {}) } as CSSProperties;
  return (
    <label className={`rgbx-slider ${disabled ? 'is-disabled' : ''}`}>
      <span className="rgbx-slider-head">
        <span>{label}</span>
        <span className="num rgbx-slider-val">{display ?? value}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onPointerDown={onPointerDown}
        onChange={(e) => onChange(Number(e.target.value))}
        className={`rgbx-range ${track ? 'has-track' : ''}`}
        style={style}
      />
      {(left || right) && (
        <span className="rgbx-slider-ends">
          <span>{left}</span>
          <span>{right}</span>
        </span>
      )}
    </label>
  );
}

export function Switch({ on }: { on: boolean }) {
  return <span className="rgbx-switch" data-on={on} />;
}

export function ToggleRow({ title, hint, on, onChange, disabled = false }: { title: string; hint: string; on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button disabled={disabled} className={`rgbx-row ${disabled ? 'opacity-45' : ''}`} onClick={() => onChange(!on)}>
      <span className="min-w-0 flex-1">
        <span className="block text-[14px] text-[var(--text)]">{title}</span>
        <span className="block text-[12.5px] leading-snug text-[var(--text-3)]">{hint}</span>
      </span>
      <Switch on={on} />
    </button>
  );
}

// ---------- panel sekcji ----------

export function Section({
  title,
  num,
  hint,
  right,
  children,
  className = '',
  delay = 0,
}: {
  title: string;
  num?: string;
  hint?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
  delay?: number;
}) {
  return (
    <motion.section
      className={`rgbx-panel ${className}`}
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, delay, ease: [0.2, 0.8, 0.2, 1] }}
    >
      <div className="rgbx-panel-head">
        <div className="min-w-0 flex-1">
          <div className="rgbx-title">
            {num && <span className="rgbx-title-num">{num}</span>}
            <span>{title}</span>
            <span className="rgbx-title-line" />
          </div>
          {hint && <div className="rgbx-hint">{hint}</div>}
        </div>
        {right}
      </div>
      {children}
    </motion.section>
  );
}

// ---------- ikony (proste, liniowe) ----------

const ico = (d: ReactNode, size = 18) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {d}
  </svg>
);

export const Icon = {
  power: (size = 18) =>
    ico(
      <>
        <path d="M12 3v8" />
        <path d="M6.3 6.6a8 8 0 1 0 11.4 0" />
      </>,
      size,
    ),
  wave: (size = 18) => ico(<path d="M2 12c2.5-5 5.5-5 8 0s5.5 5 8 0 3-4 4-4" />, size),
  chip: (size = 18) =>
    ico(
      <>
        <rect x="6" y="6" width="12" height="12" rx="2" />
        <path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4" />
        <rect x="9.5" y="9.5" width="5" height="5" rx="1" />
      </>,
      size,
    ),
  fan: (size = 18) =>
    ico(
      <>
        <circle cx="12" cy="12" r="9.5" />
        <circle cx="12" cy="12" r="1.8" />
        <path d="M12 10.2c-.5-3 .5-5 3-5.2M13.8 12c3-.5 5 .5 5.2 3M12 13.8c.5 3-.5 5-3 5.2M10.2 12c-3 .5-5-.5-5.2-3" />
      </>,
      size,
    ),
  strip: (size = 18) =>
    ico(
      <>
        <rect x="2" y="9" width="20" height="6" rx="3" />
        <path d="M6 12h.01M10 12h.01M14 12h.01M18 12h.01" strokeWidth={2.6} />
      </>,
      size,
    ),
  board: (size = 18) =>
    ico(
      <>
        <rect x="3" y="3" width="18" height="18" rx="2" />
        <rect x="7" y="7" width="6" height="6" rx="1" />
        <path d="M16 7v10M7 17h6" />
      </>,
      size,
    ),
  bulb: (size = 18) =>
    ico(
      <>
        <path d="M9 18h6M10 21h4" />
        <path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3Z" />
      </>,
      size,
    ),
  lock: (size = 12) =>
    ico(
      <>
        <rect x="5" y="11" width="14" height="10" rx="2" />
        <path d="M8 11V8a4 4 0 0 1 8 0v3" />
      </>,
      size,
    ),
  check: (size = 18) => ico(<path d="m5 12.5 4.5 4.5L19 7.5" />, size),
  save: (size = 18) =>
    ico(
      <>
        <path d="M12 3v11" />
        <path d="m7.5 9.5 4.5 4.5 4.5-4.5" />
        <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
      </>,
      size,
    ),
  ram: (size = 18) =>
    ico(
      <>
        <rect x="2" y="7" width="20" height="9" rx="1.5" />
        <path d="M6 16v3M10 16v3M14 16v3M18 16v3M6 10.5h3M11 10.5h3M16 10.5h2" />
      </>,
      size,
    ),
  alert: (size = 18) =>
    ico(
      <>
        <path d="M12 4 2.5 20h19L12 4Z" />
        <path d="M12 10v4.5M12 17.3v.01" />
      </>,
      size,
    ),
  info: (size = 18) =>
    ico(
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 11v5.5M12 7.8v.01" />
      </>,
      size,
    ),
};
