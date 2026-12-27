import { useEffect, useRef } from 'react';
import type { RgbZoneKind } from '../../shared/protocol';
import { renderPreview, type Rgb, type RgbConfig } from '../../shared/rgb';
import { fitCanvas, useTicker } from './RgbExtra';

/*
  „Wnętrze komputera” na górze zakładki Podświetlenie: stylizowana obudowa za szkłem — chłodnica z trzema
  wentylatorami, wentylator tylny, pompa, płyta z diodami PCB, pasek ARGB 1 na osłonie zasilacza, miejsce na RAM.
  Diody liczy ten sam `renderPreview` co reszta podglądu (wspólny zegar 30 kl./s).

  Wydajność: JEDEN widoczny canvas. Nieruchome tło rysowane raz do bufora (przy zmianie rozmiaru / stref),
  światło diod do osobnego bufora, poświata = ten bufor zmniejszony 4× i 2× z lekkim rozmyciem i dodany
  (`lighter`). Bez węzłów DOM na diodę. Gdy canvas jest poza ekranem albo okno schowane — nic się nie rysuje.
*/

export interface RigZone {
  index: number;
  kind: RgbZoneKind;
  enabled: boolean;
  /** liczba diod strefy w pasku efektu */
  n: number;
}

/** Wirtualna scena; skalowana równomiernie do rozmiaru canvasu. */
const W = 640;
const H = 380;

const RAD_FANS = [
  { x: 222, y: 74, r: 44 },
  { x: 355, y: 74, r: 44 },
  { x: 488, y: 74, r: 44 },
];
const REAR_FAN = { x: 70, y: 196, r: 36 };
/** Strefa ARGB 2: 3 wentylatory chłodnicy + wentylator obudowy na jednym łańcuchu (w tej kolejności). */
const CHAIN = [...RAD_FANS, REAR_FAN];
const PUMP = { x: 232, y: 198 };
const STRIP = { x0: 34, x1: 606, y: 337.5 };
const PCB = { x: 408, y0: 160, y1: 304 };
const PUCKS = [
  { x: 494, y: 214 },
  { x: 548, y: 214 },
];
const FRONT = { x: 603, y0: 150, y1: 318 };
/** moduły RAM (strefy 8 i 9): pasek światła u góry modułu */
const RAM_STICKS = [
  { index: 8, x: 308 },
  { index: 9, x: 332 },
];
const RAM_LIGHT = { y0: 148, y1: 188 };

const BLADES = 7;

interface Props {
  cfg: RgbConfig;
  zones: RigZone[];
  temp: number | null;
  /** false = sterowanie wyłączone: diody pokazane jako zgaszone */
  lit: boolean;
  reduced: boolean;
  /** po każdej klatce: średni kolor (znormalizowany do pełnej jasności), poziom 0..1 i średni kolor każdej strefy */
  onFrame?: (glow: Rgb, level: number, perZone: Map<number, Rgb>) => void;
}

export function RigCanvas({ cfg, zones, temp, lit, reduced, onFrame }: Props) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const visible = useRef(true);
  const buf = useRef<{ key: string; still: HTMLCanvasElement; light: HTMLCanvasElement; b4: HTMLCanvasElement; b2: HTMLCanvasElement } | null>(null);
  const fontsReady = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver((e) => (visible.current = e[0]?.isIntersecting ?? true));
    io.observe(el);
    void document.fonts?.ready.then(() => {
      fontsReady.current = true;
      if (buf.current) buf.current.key = '';
    });
    return () => io.disconnect();
  }, []);

  useTicker((t) => {
    if (!visible.current) return;
    const f = fitCanvas(ref.current);
    if (!f) return;
    const { ctx, w, h, dpr } = f;
    const s = Math.min(w / W, h / H);
    const ox = (w - W * s) / 2;
    const oy = (h - H * s) / 2;

    const key = `${w}x${h}@${dpr}|${zones.map((z) => `${z.index}:${z.enabled ? 1 : 0}`).join(',')}|${lit ? 1 : 0}|${fontsReady.current ? 1 : 0}`;
    if (!buf.current || buf.current.key !== key) {
      const mk = (cw: number, ch: number) => {
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(cw));
        c.height = Math.max(1, Math.round(ch));
        return c;
      };
      const pw = w * dpr;
      const ph = h * dpr;
      buf.current = { key, still: mk(pw, ph), light: mk(pw, ph), b4: mk(pw / 4, ph / 4), b2: mk(pw / 2, ph / 2) };
      const sc = buf.current.still.getContext('2d')!;
      sc.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawStill(sc, w, h, s, ox, oy, zones, lit);
    }
    const b = buf.current;

    // --- kolory diod ---
    const on = lit ? zones.filter((z) => z.enabled && z.n > 0) : [];
    const frames = on.length ? renderPreview(t, cfg, on.map((z) => z.n), temp) : [];
    const byZone = new Map<number, Rgb[]>();
    on.forEach((z, i) => byZone.set(z.index, frames[i] ?? []));

    // --- światło ---
    const lc = b.light.getContext('2d')!;
    lc.setTransform(1, 0, 0, 1, 0, 0);
    lc.clearRect(0, 0, b.light.width, b.light.height);
    lc.setTransform(dpr * s, 0, 0, dpr * s, dpr * ox, dpr * oy);
    const fanAvg = drawLight(lc, byZone);

    // --- składanie klatki ---
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.drawImage(b.still, 0, 0);
    ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * ox, dpr * oy);

    // łopatki: lekki ruch (bez ruchu przy „ogranicz animacje”), podbarwione światłem pierścienia
    const spin = reduced ? 0.4 : t * 2.4;
    CHAIN.forEach((fan, i) => drawBlades(ctx, fan.x, fan.y, fan.r, spin + i * 0.9, fanAvg[i]));

    // poświata otoczenia na płycie i osłonie
    ctx.globalCompositeOperation = 'lighter';
    const a3 = avgOf(byZone.get(3));
    if (a3) spill(ctx, 355, 120, 300, a3, 0.1);
    const a2 = avgOf(byZone.get(2));
    if (a2) spill(ctx, 320, 345, 260, a2, 0.09);
    const a6 = avgOf(byZone.get(6));
    if (a6) spill(ctx, PCB.x, (PCB.y0 + PCB.y1) / 2, 110, a6, 0.1);

    // bloom: zmniejszone kopie światła z rozmyciem, dodane do obrazu
    if (on.length) {
      const c4 = b.b4.getContext('2d')!;
      c4.clearRect(0, 0, b.b4.width, b.b4.height);
      c4.filter = 'blur(2.5px)';
      c4.drawImage(b.light, 0, 0, b.b4.width, b.b4.height);
      c4.filter = 'none';
      const c2 = b.b2.getContext('2d')!;
      c2.clearRect(0, 0, b.b2.width, b.b2.height);
      c2.filter = 'blur(1.5px)';
      c2.drawImage(b.light, 0, 0, b.b2.width, b.b2.height);
      c2.filter = 'none';
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      const cw = ctx.canvas.width;
      const ch = ctx.canvas.height;
      ctx.globalAlpha = 1;
      ctx.drawImage(b.b4, 0, 0, cw, ch);
      ctx.drawImage(b.b4, 0, 0, cw, ch);
      ctx.globalAlpha = 0.9;
      ctx.drawImage(b.b2, 0, 0, cw, ch);
      ctx.globalAlpha = 1;
      ctx.drawImage(b.light, 0, 0);
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // linia skanu: powoli przesuwa się w dół szyby
    if (!reduced) {
      const y = ((t * 0.09) % 1.25) * h - 0.12 * h;
      const g = ctx.createLinearGradient(0, y - 40, 0, y + 40);
      g.addColorStop(0, 'rgb(125 211 252 / 0)');
      g.addColorStop(0.5, 'rgb(125 211 252 / 0.055)');
      g.addColorStop(1, 'rgb(125 211 252 / 0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, y - 40, w, 80);
    }

    if (onFrame) {
      const per = new Map<number, Rgb>();
      let lead: Rgb[] = [];
      for (const [idx, list] of byZone) {
        // kolor strefy do legendy: jej początek (średnia całej tęczy dałaby szarość)
        const a = avgOf(list.slice(0, Math.max(1, Math.ceil(list.length / 6))));
        if (a) per.set(idx, a);
        if (list.length > lead.length) lead = list;
      }
      // Kolor „przewodni”: początek najdłuższej strefy (przy tęczy wędruje po barwach, zamiast uśredniać się do szarości).
      const head = lead.slice(0, Math.max(1, Math.ceil(lead.length / 6)));
      let r = 0;
      let gg = 0;
      let bb = 0;
      for (const c of head) {
        r += c[0];
        gg += c[1];
        bb += c[2];
      }
      const n = head.length || 1;
      const avg: Rgb = [r / n, gg / n, bb / n];
      const m = Math.max(avg[0], avg[1], avg[2]);
      onFrame(m > 1 ? [(avg[0] / m) * 255, (avg[1] / m) * 255, (avg[2] / m) * 255] : [0, 0, 0], m / 255, per);
    }
  });

  return <canvas ref={ref} className="block h-full w-full" />;
}

// ---------- pomocnicze ----------

const css = (c: Rgb, a = 1) => `rgb(${c[0] | 0} ${c[1] | 0} ${c[2] | 0} / ${a})`;
const lum = (c: Rgb) => Math.max(c[0], c[1], c[2]);
const hot = (c: Rgb): Rgb => [c[0] * 0.45 + 140, c[1] * 0.45 + 140, c[2] * 0.45 + 140];

function avgOf(list: Rgb[] | undefined): Rgb | null {
  if (!list || !list.length) return null;
  let r = 0;
  let g = 0;
  let b = 0;
  for (const c of list) {
    r += c[0];
    g += c[1];
    b += c[2];
  }
  const n = list.length;
  const a: Rgb = [r / n, g / n, b / n];
  return lum(a) < 6 ? null : a;
}

function spill(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, c: Rgb, a: number) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, css(c, a));
  g.addColorStop(1, css(c, 0));
  ctx.fillStyle = g;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);
}

/** Dzieli `list` na `parts` kolejnych kawałków (prawie równych). */
function split<T>(list: T[], parts: number): T[][] {
  const out: T[][] = [];
  for (let k = 0; k < parts; k++) out.push(list.slice(Math.floor((k * list.length) / parts), Math.floor(((k + 1) * list.length) / parts)));
  return out;
}

// ---------- światło diod ----------

/** Rysuje świecące diody; zwraca średni kolor każdego wentylatora łańcucha (do podbarwienia łopatek). */
function drawLight(c: CanvasRenderingContext2D, byZone: Map<number, Rgb[]>): (Rgb | null)[] {
  const fanAvg: (Rgb | null)[] = CHAIN.map(() => null);

  const chain = byZone.get(3);
  if (chain && chain.length) {
    split(chain, CHAIN.length).forEach((leds, i) => {
      const fan = CHAIN[i];
      fanAvg[i] = ring(c, fan.x, fan.y, fan.r, leds);
    });
    // pompa: delikatny pierścień w kolorze chłodzenia
    const a = avgOf(chain);
    if (a) {
      c.strokeStyle = css(a, 0.55);
      c.lineWidth = 2.2;
      c.beginPath();
      c.arc(PUMP.x, PUMP.y, 21, 0, Math.PI * 2);
      c.stroke();
      const g = c.createRadialGradient(PUMP.x, PUMP.y, 0, PUMP.x, PUMP.y, 16);
      g.addColorStop(0, css(a, 0.22));
      g.addColorStop(1, css(a, 0));
      c.fillStyle = g;
      c.beginPath();
      c.arc(PUMP.x, PUMP.y, 16, 0, Math.PI * 2);
      c.fill();
    }
  }

  const strip = byZone.get(2);
  if (strip && strip.length) {
    const cell = (STRIP.x1 - STRIP.x0) / strip.length;
    strip.forEach((col, k) => {
      if (lum(col) < 6) return;
      const x = STRIP.x0 + cell * k;
      c.fillStyle = css(col);
      c.fillRect(x + cell * 0.08, STRIP.y - 2, Math.max(0.8, cell * 0.84), 4);
      if (cell > 3) {
        c.fillStyle = css(hot(col));
        c.fillRect(x + cell * 0.3, STRIP.y - 0.8, Math.max(0.6, cell * 0.4), 1.6);
      }
    });
  }

  const pcb = byZone.get(6);
  if (pcb && pcb.length) {
    const cell = (PCB.y1 - PCB.y0) / pcb.length;
    pcb.forEach((col, k) => {
      if (lum(col) < 6) return;
      const y = PCB.y0 + cell * k;
      c.fillStyle = css(col);
      c.beginPath();
      c.roundRect(PCB.x - 3, y + cell * 0.14, 6, cell * 0.72, 3);
      c.fill();
      c.fillStyle = css(hot(col));
      c.fillRect(PCB.x - 1, y + cell * 0.3, 2, cell * 0.4);
    });
  }

  [0, 1].forEach((idx, i) => {
    const col = byZone.get(idx)?.[0];
    if (!col || lum(col) < 6) return;
    const p = PUCKS[i];
    c.strokeStyle = css(col);
    c.lineWidth = 3;
    c.beginPath();
    c.arc(p.x, p.y, 11, 0, Math.PI * 2);
    c.stroke();
    c.fillStyle = css(col, 0.35);
    c.beginPath();
    c.arc(p.x, p.y, 8, 0, Math.PI * 2);
    c.fill();
  });

  for (const st of RAM_STICKS) {
    const leds = byZone.get(st.index);
    if (!leds || !leds.length) continue;
    const cell = (RAM_LIGHT.y1 - RAM_LIGHT.y0) / leds.length;
    leds.forEach((col, k) => {
      if (lum(col) < 6) return;
      c.fillStyle = css(col);
      c.fillRect(st.x - 3, RAM_LIGHT.y0 + cell * k, 6, Math.max(0.8, cell * 0.9));
    });
  }

  const front = byZone.get(7);
  if (front && front.length) {
    const cell = (FRONT.y1 - FRONT.y0) / front.length;
    front.forEach((col, k) => {
      if (lum(col) < 6) return;
      c.fillStyle = css(col);
      c.fillRect(FRONT.x - 2, FRONT.y0 + cell * k + cell * 0.08, 4, Math.max(0.8, cell * 0.84));
    });
  }

  return fanAvg;
}

/** Pierścień diod wentylatora: łuki w kolorach kolejnych diod + gorące środki + rozproszenie na łopatkach. */
function ring(c: CanvasRenderingContext2D, x: number, y: number, r: number, leds: Rgb[]): Rgb | null {
  const m = leds.length;
  if (!m) return null;
  const seg = (Math.PI * 2) / m;
  const gap = m > 48 ? 0 : Math.min(seg * 0.12, 0.03);
  c.lineCap = 'butt';
  c.lineWidth = 5;
  for (let k = 0; k < m; k++) {
    const col = leds[k];
    if (lum(col) < 6) continue;
    const a = -Math.PI / 2 + k * seg;
    c.strokeStyle = css(col);
    c.beginPath();
    c.arc(x, y, r, a - seg / 2 + gap, a + seg / 2 - gap);
    c.stroke();
  }
  c.lineWidth = 1.4;
  for (let k = 0; k < m; k++) {
    const col = leds[k];
    if (lum(col) < 6) continue;
    const a = -Math.PI / 2 + k * seg;
    c.strokeStyle = css(hot(col));
    c.beginPath();
    c.arc(x, y, r, a - seg * 0.3, a + seg * 0.3);
    c.stroke();
  }
  const avg = avgOf(leds);
  if (avg) {
    const g = c.createRadialGradient(x, y, r * 0.25, x, y, r);
    g.addColorStop(0, css(avg, 0));
    g.addColorStop(0.75, css(avg, 0.16));
    g.addColorStop(1, css(avg, 0));
    c.fillStyle = g;
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.fill();
  }
  return avg;
}

function drawBlades(c: CanvasRenderingContext2D, x: number, y: number, r: number, angle: number, tint: Rgb | null) {
  const hub = r * 0.3;
  const R = r * 0.86;
  c.save();
  c.translate(x, y);
  c.rotate(angle);
  c.fillStyle = tint ? css(tint, 0.1) : 'rgb(225 232 242 / 0.05)';
  c.strokeStyle = tint ? css(tint, 0.22) : 'rgb(225 232 242 / 0.09)';
  c.lineWidth = 0.8;
  for (let k = 0; k < BLADES; k++) {
    c.rotate((Math.PI * 2) / BLADES);
    c.beginPath();
    c.moveTo(hub, -hub * 0.25);
    c.quadraticCurveTo(R * 0.6, -R * 0.42, R, -R * 0.14);
    c.quadraticCurveTo(R * 0.72, R * 0.1, hub, hub * 0.4);
    c.closePath();
    c.fill();
    c.stroke();
  }
  c.restore();
  // piasta
  c.fillStyle = '#0d1015';
  c.strokeStyle = 'rgb(225 232 242 / 0.16)';
  c.lineWidth = 1;
  c.beginPath();
  c.arc(x, y, hub * 0.9, 0, Math.PI * 2);
  c.fill();
  c.stroke();
  c.fillStyle = 'rgb(225 232 242 / 0.10)';
  c.beginPath();
  c.arc(x, y, hub * 0.35, 0, Math.PI * 2);
  c.fill();
}

// ---------- nieruchome tło ----------

function drawStill(c: CanvasRenderingContext2D, w: number, h: number, s: number, ox: number, oy: number, zones: RigZone[], lit: boolean) {
  // tło: ciemne szkło z delikatną winietą i siatką punktów
  const bg = c.createRadialGradient(w * 0.5, h * 0.05, 0, w * 0.5, h * 0.4, Math.max(w, h) * 0.8);
  bg.addColorStop(0, '#0e141c');
  bg.addColorStop(1, '#05060a');
  c.fillStyle = bg;
  c.fillRect(0, 0, w, h);
  c.fillStyle = 'rgb(160 200 255 / 0.06)';
  for (let x = 8; x < w; x += 16) for (let y = 8; y < h; y += 16) c.fillRect(x, y, 1, 1);

  c.save();
  c.translate(ox, oy);
  c.scale(s, s);

  const has = (i: number) => zones.find((z) => z.index === i);
  const live = (i: number) => {
    const z = has(i);
    return !!z && z.enabled && lit;
  };
  const line = (a: number) => `rgb(222 230 242 / ${a})`;
  const diffuser = '#141920';

  // obudowa
  c.fillStyle = 'rgb(255 255 255 / 0.018)';
  c.strokeStyle = line(0.16);
  c.lineWidth = 1.2;
  c.beginPath();
  c.roundRect(12, 10, 616, 360, 16);
  c.fill();
  c.stroke();
  // narożniki HUD
  c.strokeStyle = 'rgb(125 211 252 / 0.55)';
  c.lineWidth = 1.6;
  const corner = (x: number, y: number, dx: number, dy: number) => {
    c.beginPath();
    c.moveTo(x, y + dy * 16);
    c.lineTo(x, y);
    c.lineTo(x + dx * 16, y);
    c.stroke();
  };
  corner(6, 4, 1, 1);
  corner(634, 4, -1, 1);
  corner(6, 376, 1, -1);
  corner(634, 376, -1, -1);

  // chłodnica
  c.save();
  c.beginPath();
  c.roundRect(150, 24, 410, 100, 8);
  c.fillStyle = 'rgb(255 255 255 / 0.03)';
  c.fill();
  c.clip();
  c.strokeStyle = line(0.04);
  c.lineWidth = 1;
  for (let x = 152; x < 560; x += 5) {
    c.beginPath();
    c.moveTo(x, 24);
    c.lineTo(x, 124);
    c.stroke();
  }
  c.restore();
  c.strokeStyle = line(0.14);
  c.beginPath();
  c.roundRect(150, 24, 410, 100, 8);
  c.stroke();

  // wentylatory: ramka, pierścień dyfuzora, krawędzie
  for (const f of CHAIN) {
    const side = f.r * 2 + 10;
    c.fillStyle = 'rgb(8 10 14 / 0.9)';
    c.strokeStyle = line(0.13);
    c.lineWidth = 1;
    c.beginPath();
    c.roundRect(f.x - side / 2, f.y - side / 2, side, side, 8);
    c.fill();
    c.stroke();
    c.strokeStyle = diffuser;
    c.lineWidth = 7;
    c.beginPath();
    c.arc(f.x, f.y, f.r, 0, Math.PI * 2);
    c.stroke();
    c.strokeStyle = line(0.12);
    c.lineWidth = 0.8;
    c.beginPath();
    c.arc(f.x, f.y, f.r + 4.5, 0, Math.PI * 2);
    c.stroke();
    c.beginPath();
    c.arc(f.x, f.y, f.r - 4.5, 0, Math.PI * 2);
    c.stroke();
    // śruby
    c.fillStyle = line(0.18);
    for (const [dx, dy] of [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ])
      c.fillRect(f.x + dx * (side / 2 - 6) - 1, f.y + dy * (side / 2 - 6) - 1, 2, 2);
  }

  // płyta główna (jasna — biały zestaw)
  c.fillStyle = 'rgb(240 244 250 / 0.03)';
  c.strokeStyle = line(0.16);
  c.lineWidth = 1;
  c.beginPath();
  c.roundRect(120, 136, 300, 194, 6);
  c.fill();
  c.stroke();
  // ścieżki
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  c.strokeStyle = 'rgb(125 211 252 / 0.07)';
  c.lineWidth = 0.8;
  for (let i = 0; i < 26; i++) {
    let x = 130 + rnd() * 280;
    let y = 145 + rnd() * 176;
    c.beginPath();
    c.moveTo(x, y);
    for (let k = 0; k < 3; k++) {
      const d = 10 + rnd() * 34;
      const dir = Math.floor(rnd() * 4);
      if (dir === 0) x = Math.min(412, x + d);
      else if (dir === 1) y = Math.min(324, y + d);
      else if (dir === 2) {
        x = Math.min(412, x + d * 0.7);
        y = Math.min(324, y + d * 0.7);
      } else x = Math.max(126, x - d);
      c.lineTo(x, y);
    }
    c.stroke();
    c.fillStyle = 'rgb(125 211 252 / 0.12)';
    c.fillRect(x - 1, y - 1, 2, 2);
  }
  // osłona I/O
  c.fillStyle = 'rgb(255 255 255 / 0.04)';
  c.strokeStyle = line(0.12);
  c.beginPath();
  c.roundRect(124, 142, 42, 92, 4);
  c.fill();
  c.stroke();
  for (let y = 152; y < 228; y += 8) {
    c.beginPath();
    c.moveTo(132, y);
    c.lineTo(158, y);
    c.stroke();
  }

  // węże chłodnicy (białe oploty)
  c.lineCap = 'round';
  for (const [x0, x1] of [
    [222, 176],
    [242, 196],
  ]) {
    c.strokeStyle = 'rgb(232 238 246 / 0.10)';
    c.lineWidth = 7;
    c.beginPath();
    c.moveTo(x0, 172);
    c.bezierCurveTo(x0, 150, x1, 150, x1, 124);
    c.stroke();
    c.strokeStyle = 'rgb(232 238 246 / 0.14)';
    c.lineWidth = 1;
    c.stroke();
  }

  // pompa
  const pg = c.createLinearGradient(PUMP.x, PUMP.y - 30, PUMP.x, PUMP.y + 30);
  pg.addColorStop(0, '#181d25');
  pg.addColorStop(1, '#0a0d11');
  c.fillStyle = pg;
  c.strokeStyle = line(0.2);
  c.lineWidth = 1;
  c.beginPath();
  c.roundRect(PUMP.x - 30, PUMP.y - 30, 60, 60, 12);
  c.fill();
  c.stroke();
  c.strokeStyle = diffuser;
  c.lineWidth = 3;
  c.beginPath();
  c.arc(PUMP.x, PUMP.y, 21, 0, Math.PI * 2);
  c.stroke();
  c.strokeStyle = line(0.12);
  c.lineWidth = 0.8;
  c.beginPath();
  c.arc(PUMP.x, PUMP.y, 14, 0, Math.PI * 2);
  c.stroke();

  // RAM: 4 gniazda, 2 moduły — na razie bez sterowania (wkrótce)
  c.strokeStyle = line(0.07);
  c.lineWidth = 3;
  for (let i = 0; i < 4; i++) {
    c.beginPath();
    c.moveTo(296 + i * 12, 150);
    c.lineTo(296 + i * 12, 236);
    c.stroke();
  }
  const ram = RAM_STICKS.some((r) => has(r.index));
  c.lineWidth = 1;
  for (const r of RAM_STICKS) {
    const present = has(r.index);
    c.setLineDash(present ? [] : [3, 3]);
    c.fillStyle = present ? 'rgb(240 244 250 / 0.06)' : 'transparent';
    c.strokeStyle = present ? line(0.22) : 'rgb(125 211 252 / 0.35)';
    c.beginPath();
    c.roundRect(r.x - 4.5, 146, 9, 94, 2);
    c.fill();
    c.stroke();
    if (present) {
      c.fillStyle = diffuser;
      c.fillRect(r.x - 3, RAM_LIGHT.y0, 6, RAM_LIGHT.y1 - RAM_LIGHT.y0);
    }
  }
  c.setLineDash([]);

  // karta graficzna (bez sterowania)
  c.fillStyle = 'rgb(10 13 18 / 0.95)';
  c.strokeStyle = line(0.14);
  c.beginPath();
  c.roundRect(130, 262, 330, 38, 6);
  c.fill();
  c.stroke();
  c.strokeStyle = line(0.06);
  for (let x = 150; x < 450; x += 9) {
    c.beginPath();
    c.moveTo(x, 270);
    c.lineTo(x + 6, 292);
    c.stroke();
  }

  // tory diod: PCB, pasek ARGB 1, krążki 12 V, przód ARGB 3
  c.fillStyle = diffuser;
  if (has(6)) {
    c.beginPath();
    c.roundRect(PCB.x - 4, PCB.y0 - 2, 8, PCB.y1 - PCB.y0 + 4, 4);
    c.fill();
  }
  // osłona zasilacza
  c.fillStyle = 'rgb(255 255 255 / 0.025)';
  c.strokeStyle = line(0.1);
  c.beginPath();
  c.roundRect(22, 340, 596, 24, 4);
  c.fill();
  c.stroke();
  if (has(2)) {
    c.fillStyle = diffuser;
    c.beginPath();
    c.roundRect(STRIP.x0 - 2, STRIP.y - 3, STRIP.x1 - STRIP.x0 + 4, 6, 3);
    c.fill();
  }
  PUCKS.forEach((p, i) => {
    if (!has(i)) return;
    c.fillStyle = '#0d1116';
    c.strokeStyle = line(0.14);
    c.lineWidth = 1;
    c.beginPath();
    c.arc(p.x, p.y, 15, 0, Math.PI * 2);
    c.fill();
    c.stroke();
    c.strokeStyle = diffuser;
    c.lineWidth = 3;
    c.beginPath();
    c.arc(p.x, p.y, 11, 0, Math.PI * 2);
    c.stroke();
  });
  if (has(7)) {
    c.fillStyle = diffuser;
    c.beginPath();
    c.roundRect(FRONT.x - 3, FRONT.y0 - 2, 6, FRONT.y1 - FRONT.y0 + 4, 3);
    c.fill();
  }

  // etykiety HUD
  c.font = '600 8.5px "Geist Mono Variable", "Cascadia Mono", monospace';
  c.textBaseline = 'middle';
  const tag = (x: number, y: number, text: string, on: boolean, align: CanvasTextAlign = 'left') => {
    c.textAlign = align;
    const tw = c.measureText(text).width;
    const bx = align === 'left' ? x : align === 'right' ? x - tw - 10 : x - tw / 2 - 5;
    c.fillStyle = 'rgb(5 7 10 / 0.75)';
    c.strokeStyle = on ? 'rgb(125 211 252 / 0.45)' : line(0.14);
    c.lineWidth = 0.8;
    c.beginPath();
    c.roundRect(bx, y - 7, tw + 10, 14, 3);
    c.fill();
    c.stroke();
    c.fillStyle = on ? 'rgb(200 235 255 / 0.9)' : line(0.45);
    c.fillText(text, align === 'left' ? x + 5 : align === 'right' ? x - 5 : x, y + 0.5);
  };
  if (has(3)) tag(566, 34, 'ARGB 2', live(3));
  if (has(3)) tag(REAR_FAN.x, REAR_FAN.y + 54, 'ARGB 2', live(3), 'center');
  if (has(2)) tag(36, 324, 'ARGB 1', live(2));
  if (has(6)) tag(PCB.x - 10, PCB.y0 + 6, 'PCB', live(6), 'right');
  if (has(0)) tag(PUCKS[0].x, PUCKS[0].y + 26, '12V 1', live(0), 'center');
  if (has(1)) tag(PUCKS[1].x, PUCKS[1].y + 26, '12V 2', live(1), 'center');
  if (has(7)) tag(FRONT.x - 8, FRONT.y0 + 6, 'ARGB 3', live(7), 'right');
  tag(320, 252, live(8) || live(9) ? 'RAM' : 'RAM · WYŁĄCZONY', live(8) || live(9), 'center');
  c.fillStyle = line(0.3);
  c.textAlign = 'left';
  c.fillText('GPU', 140, 281);
  c.fillText('CPU', PUMP.x - 8, PUMP.y + 40);

  // refleks na szybie: ukośny, bardzo delikatny pas światła
  c.save();
  c.beginPath();
  c.roundRect(12, 10, 616, 360, 16);
  c.clip();
  const sheen = c.createLinearGradient(380, 0, 520, 380);
  sheen.addColorStop(0, 'rgb(255 255 255 / 0)');
  sheen.addColorStop(0.45, 'rgb(255 255 255 / 0.035)');
  sheen.addColorStop(0.55, 'rgb(255 255 255 / 0.012)');
  sheen.addColorStop(1, 'rgb(255 255 255 / 0)');
  c.fillStyle = sheen;
  c.beginPath();
  c.moveTo(360, 10);
  c.lineTo(470, 10);
  c.lineTo(300, 370);
  c.lineTo(190, 370);
  c.closePath();
  c.fill();
  const top = c.createLinearGradient(0, 10, 0, 40);
  top.addColorStop(0, 'rgb(255 255 255 / 0.05)');
  top.addColorStop(1, 'rgb(255 255 255 / 0)');
  c.fillStyle = top;
  c.fillRect(12, 10, 616, 30);
  c.restore();

  c.restore();
}
