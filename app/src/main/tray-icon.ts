import { nativeImage, type NativeImage } from 'electron';
import zlib from 'node:zlib';

/*
  Temperatura na ikonie zasobnika: dwie (albo trzy) cyfry w stylu wyświetlacza 7-segmentowego na ciemnym,
  zaokrąglonym tle — czytelne na jasnym i ciemnym pasku zadań.
  Każdy rozmiar (16/20/24/32 px = skalowanie 100/125/150/200%) rysujemy osobno, z segmentami dociągniętymi
  do pełnych pikseli, więc cyfry są ostre (bez rozmycia przy skalowaniu). Obraz kodujemy jako PNG.
*/

export type Tier = 'normal' | 'warm' | 'hot';

const COLORS: Record<Tier, [number, number, number]> = {
  normal: [0xe8, 0xea, 0xed],
  warm: [0xf5, 0xb6, 0x4a],
  hot: [0xff, 0x3b, 0x4f],
};
const BG: [number, number, number, number] = [0x0d, 0x0f, 0x12, 240];

/** Progi kolorów: CPU 70/85 °C, GPU 70/80 °C. */
export function tierFor(kind: 'cpu' | 'gpu', t: number): Tier {
  const [warm, hot] = kind === 'cpu' ? [70, 85] : [70, 80];
  return t >= hot ? 'hot' : t >= warm ? 'warm' : 'normal';
}

//            a      b      c      d      e      f      g
const SEG: Record<string, boolean[]> = {
  '0': [true, true, true, true, true, true, false],
  '1': [false, true, true, false, false, false, false],
  '2': [true, true, false, true, true, false, true],
  '3': [true, true, true, true, false, false, true],
  '4': [false, true, true, false, false, true, true],
  '5': [true, false, true, true, false, true, true],
  '6': [true, false, true, true, true, true, true],
  '7': [true, true, true, false, false, false, false],
  '8': [true, true, true, true, true, true, true],
  '9': [true, true, true, true, false, true, true],
  '-': [false, false, false, false, false, false, true],
};

function render(text: string, size: number, color: [number, number, number]): Buffer {
  const px = new Uint8Array(size * size * 4);
  const set = (x: number, y: number, r: number, g: number, b: number, a: number) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const i = (y * size + x) * 4;
    px[i] = r;
    px[i + 1] = g;
    px[i + 2] = b;
    px[i + 3] = a;
  };

  // Tło: zaokrąglony kwadrat (wygładzone narożniki — 4×4 próbki na piksel).
  const rad = Math.max(2, Math.round(size * 0.2));
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      let cov = 0;
      for (let sy = 0; sy < 4; sy++)
        for (let sx = 0; sx < 4; sx++) {
          const fx = x + (sx + 0.5) / 4;
          const fy = y + (sy + 0.5) / 4;
          const cx = Math.min(Math.max(fx, rad), size - rad);
          const cy = Math.min(Math.max(fy, rad), size - rad);
          if ((fx - cx) ** 2 + (fy - cy) ** 2 <= rad * rad) cov++;
        }
      if (cov) set(x, y, BG[0], BG[1], BG[2], Math.round((BG[3] * cov) / 16));
    }

  // Cyfry: prostokąty w całych pikselach.
  const n = text.length;
  const pad = Math.max(1, Math.round(size * 0.08));
  const gap = Math.max(1, Math.round(size / 16));
  const w = Math.floor((size - 2 * pad - (n - 1) * gap) / n);
  const top = Math.max(2, Math.round(size * 0.14));
  const h = size - 2 * top;
  const t = n >= 3 ? Math.max(1, Math.round(size / 16)) : Math.max(2, Math.round(size / 8));
  const mid = Math.floor((h - t) / 2);
  const used = n * w + (n - 1) * gap;
  let x0 = Math.floor((size - used) / 2);
  const y0 = top;
  const rect = (x: number, y: number, rw: number, rh: number) => {
    for (let yy = y; yy < y + rh; yy++) for (let xx = x; xx < x + rw; xx++) set(xx, yy, color[0], color[1], color[2], 255);
  };
  for (const ch of text) {
    const s = SEG[ch];
    if (s) {
      if (s[0]) rect(x0, y0, w, t); // a
      if (s[1]) rect(x0 + w - t, y0, t, mid + t); // b
      if (s[2]) rect(x0 + w - t, y0 + mid, t, h - mid); // c
      if (s[3]) rect(x0, y0 + h - t, w, t); // d
      if (s[4]) rect(x0, y0 + mid, t, h - mid); // e
      if (s[5]) rect(x0, y0, t, mid + t); // f
      if (s[6]) rect(x0, y0 + mid, w, t); // g
    }
    x0 += w + gap;
  }
  return png(size, size, px);
}

// ---------- minimalny koder PNG (RGBA, bez filtrów) ----------

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}

function png(w: number, h: number, rgba: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bity na kanał
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    Buffer.from(rgba.buffer, y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1);
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const SCALES: [number, number][] = [
  [1, 16],
  [1.25, 20],
  [1.5, 24],
  [2, 32],
];

/** Ikona z liczbą (np. 47) w kolorze progu. null = brak odczytu („--”). */
export function temperatureIcon(value: number | null, tier: Tier): NativeImage {
  const text = value === null ? '--' : String(Math.max(0, Math.min(199, Math.round(value))));
  const img = nativeImage.createEmpty();
  for (const [scaleFactor, size] of SCALES) img.addRepresentation({ scaleFactor, width: size, height: size, buffer: render(text, size, COLORS[value === null ? 'normal' : tier]) });
  return img;
}

/** Do testów: PNG danego rozmiaru. */
export function temperaturePng(text: string, size: number, tier: Tier): Buffer {
  return render(text, size, COLORS[tier]);
}
