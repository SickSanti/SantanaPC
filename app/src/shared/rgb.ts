/*
  Podświetlenie RGB (zakładka „Podświetlenie”) — wspólne typy, wartości domyślne, walidacja,
  lista efektów i podgląd efektów w oknie.

  Sterowany jest tylko kontroler ASRock Polychrome USB (HID 26CE:01A2). Funkcja jest opcjonalna i domyślnie
  wyłączona: wtedy SantanaPC w ogóle nie dotyka świateł (sidecar nie otwiera urządzenia).

  `renderPreview` liczy te same efekty co sidecar (Rgb/RgbEffects.cs), ale tylko do podglądu na ekranie.
  Układ `layout`:
  - 'sync' (domyślnie, „Synchronicznie”): każda strefa liczy efekt na swoich diodach (p = i/n), z tym samym czasem —
    wszystkie elementy pokazują te same kolory w tym samym momencie;
  - 'strip' („Jeden pasek”): włączone strefy tworzą JEDEN ciągły pasek w kolejności STRIP_ORDER — fala przechodzi
    przez wszystkie wentylatory po kolei.

  Pamięć RAM (od protokołu v9): moduły Corsair Vengeance RGB DDR5 jako strefy wirtualne 8 i 9 (kind 'ram', 10 diod),
  doklejone do paska po strefach płyty. Osobny przełącznik `config.ram.enabled` (domyślnie false — wtedy sidecar
  w ogóle nie dotyka SMBus). Działa tylko w pełnym trybie czujników (PawnIO).
*/

import type { RgbStateMessage, RgbZoneInfo } from './protocol';

export type RgbEffect = 'off' | 'static' | 'breathing' | 'strobe' | 'spectrum' | 'rainbow' | 'wave' | 'scanner' | 'temperature';
export type RgbEngine = 'direct' | 'hardware';
export type RgbColorOrder = 'AUTO' | 'GRB' | 'RGB' | 'RBG' | 'BGR' | 'BRG' | 'GBR';
/** 'sync' = każda strefa te same kolory w tym samym momencie; 'strip' = jeden ciągły pasek przez wszystkie strefy */
export type RgbLayoutMode = 'sync' | 'strip';

export interface RgbRamCfg {
  /** synchronizacja RAM z resztą świateł (domyślnie false = żadnej transakcji SMBus) */
  enabled: boolean;
}

export interface RgbZoneCfg {
  index: number;
  enabled: boolean;
  /** fizyczna liczba diod na złączu, 1..ledsMax */
  leds: number;
}

export interface RgbTempCfg {
  source: 'cpu' | 'gpu';
  /** °C: do tej temperatury zielony */
  low: number;
  /** °C: od tej temperatury czerwony */
  high: number;
}

export interface RgbConfig {
  engine: RgbEngine;
  effect: RgbEffect;
  /** '#rrggbb', 1–2 kolory (drugi: fala oraz tło skanera) */
  colors: string[];
  /** 0..100 (100 = najszybciej) */
  speed: number;
  /** 0..100 */
  brightness: number;
  /** kolejność bajtów koloru na złączu; AUTO = wg ustawienia RGSwap każdego złącza w kontrolerze */
  colorOrder: RgbColorOrder;
  /** 2 = colorOrder ustawione w wersji ≥ 1.3.1 (w 1.3.0 domyślne było 'GRB', które daje fiolet zamiast niebieskiego) */
  colorOrderV?: number;
  zones: RgbZoneCfg[];
  temp: RgbTempCfg;
  /** od v9; brak = 'sync' (sanitizeRgbConfig zawsze uzupełnia) */
  layout?: RgbLayoutMode;
  /** od v9; brak = wyłączone (sanitizeRgbConfig zawsze uzupełnia) */
  ram?: RgbRamCfg;
}

/** Ustawienia zapisywane w settings.json (`settings.rgb`). */
export interface RgbSettings {
  /** główny wyłącznik — domyślnie false */
  enabled: boolean;
  config: RgbConfig;
  /** gaś światła po zablokowaniu ekranu (Win+L) */
  offOnLock: boolean;
  /** gaś światła podczas uśpienia */
  offOnSleep: boolean;
  /** ostatni „Zapisz w płycie” (unix ms) */
  savedAt: number | null;
}

/** Stan dla okna (IPC `rgb:get`, zdarzenie `rgb:changed`). */
export interface RgbUiState {
  enabled: boolean;
  /** ostatni `rgbState` z sidecara (null = urządzenie nieotwarte w tym procesie sidecara) */
  state: RgbStateMessage | null;
  config: RgbConfig;
  offOnLock: boolean;
  offOnSleep: boolean;
  /** programy, przez które sterowanie zostało wstrzymane (nie wznawia się samo) */
  blockedBy: string[];
  /** programy do RGB, które działają teraz */
  conflictsNow: string[];
  savedAt: number | null;
  /** czy sidecar (moduł czujników) działa */
  sidecar: boolean;
  /** trwa łączenie z kontrolerem */
  opening: boolean;
  /** światła zgaszone na czas uśpienia / blokady ekranu */
  paused: boolean;
  /** trwa test diod strefy */
  testing: { zone: number; count: number } | null;
  /** komunikat dla użytkownika (np. czemu nie dało się włączyć) */
  notice: string | null;
  /** pamięć RAM Corsair (od v9) */
  ram: RgbRamUi;
}

/** Stan RAM z sidecara (`rgbState.ram`). */
export interface RgbRamState {
  /** sterowanie RAM działa */
  available: boolean;
  /** potwierdzone moduły */
  dimms: number;
  /** komunikat po polsku (RAM zatrzymana, nie wykryto itp.) */
  error?: string;
}

export interface RgbRamUi {
  /** przełącznik użytkownika (config.ram.enabled) */
  enabled: boolean;
  /** sidecar działa w pełnym trybie czujników (PawnIO) — bez tego RAM jest niedostępna */
  fullMode: boolean;
  /** RAM faktycznie wysyłana do sidecara (enabled && pełny tryb && brak konfliktu && sterowanie włączone) */
  active: boolean;
  /** ostatni stan RAM z sidecara (null = nie włączona w tym procesie) */
  state: RgbRamState | null;
  /** programy Corsair / RGB, które działają teraz i blokują RAM */
  conflictsNow: string[];
  /** RAM wstrzymana, bo pojawił się taki program (nie wznawia się sama) */
  blockedBy: string[];
  /** trwa „Ustaw kolor RAM na stałe” */
  saving: boolean;
  /** wynik ostatniego zapisu koloru w RAM */
  lastSave: { ok: boolean; message: string; at: number } | null;
}

export const RGB_COLOR_ORDERS: RgbColorOrder[] = ['AUTO', 'GRB', 'RGB', 'RBG', 'BGR', 'BRG', 'GBR'];

export const DEFAULT_RGB_CONFIG: RgbConfig = {
  engine: 'direct',
  effect: 'static',
  colors: ['#ffffff', '#0050ff'],
  speed: 50,
  brightness: 80,
  colorOrder: 'AUTO',
  colorOrderV: 2,
  zones: [],
  temp: { source: 'cpu', low: 45, high: 85 },
  layout: 'sync',
  ram: { enabled: false },
};

export const DEFAULT_RGB_SETTINGS: RgbSettings = {
  enabled: false,
  config: DEFAULT_RGB_CONFIG,
  offOnLock: false,
  offOnSleep: true,
  savedAt: null,
};

export interface EffectInfo {
  id: RgbEffect;
  label: string;
  hint: string;
  usesColor: boolean;
  usesColor2: boolean;
  usesSpeed: boolean;
  /** ma odpowiednik w trybie zapisanym w płycie */
  hardware: boolean;
  /** etykieta drugiego koloru */
  color2Label?: string;
}

export const EFFECTS: EffectInfo[] = [
  { id: 'static', label: 'Stały kolor', hint: 'Jeden kolor, bez ruchu.', usesColor: true, usesColor2: false, usesSpeed: false, hardware: true },
  { id: 'breathing', label: 'Oddychanie', hint: 'Kolor płynnie rozjaśnia się i przygasa.', usesColor: true, usesColor2: false, usesSpeed: true, hardware: true },
  { id: 'spectrum', label: 'Zmiana kolorów', hint: 'Wszystko świeci jednym kolorem, który powoli przechodzi przez całą tęczę.', usesColor: false, usesColor2: false, usesSpeed: true, hardware: true },
  { id: 'rainbow', label: 'Tęcza', hint: 'Tęcza płynie przez wszystkie wentylatory po kolei.', usesColor: false, usesColor2: false, usesSpeed: true, hardware: true },
  { id: 'wave', label: 'Fala', hint: 'Dwa kolory przelewają się falą przez wszystkie światła.', usesColor: true, usesColor2: true, usesSpeed: true, hardware: true, color2Label: 'Drugi kolor' },
  { id: 'scanner', label: 'Skaner', hint: 'Jasny punkt z ogonem jeździ tam i z powrotem po każdym wentylatorze.', usesColor: true, usesColor2: true, usesSpeed: true, hardware: false, color2Label: 'Tło' },
  { id: 'temperature', label: 'Temperatura', hint: 'Kolor pokazuje temperaturę: zielony = chłodno, żółty = ciepło, czerwony = gorąco.', usesColor: false, usesColor2: false, usesSpeed: false, hardware: false },
  { id: 'strobe', label: 'Błyski', hint: 'Szybkie mignięcia jednym kolorem.', usesColor: true, usesColor2: false, usesSpeed: true, hardware: true },
  { id: 'off', label: 'Wyłączone', hint: 'Wszystkie światła zgaszone.', usesColor: false, usesColor2: false, usesSpeed: false, hardware: true },
];

export const effectInfo = (id: RgbEffect): EffectInfo => EFFECTS.find((e) => e.id === id) ?? EFFECTS[0];

/** Nazwy stref kontrolera (takie same jak w sidecarze). */
export const ZONE_NAMES: Record<number, string> = {
  0: 'RGB 12V 1',
  1: 'RGB 12V 2',
  2: 'ARGB 1',
  3: 'ARGB 2',
  4: 'PCH',
  5: 'Osłona I/O',
  6: 'Płyta (PCB)',
  7: 'ARGB 3',
  8: 'RAM 1',
  9: 'RAM 2',
};

/** Strefy wirtualne pamięci RAM (Corsair DDR5): 8 = pierwszy moduł, 9 = drugi. */
export const RAM_ZONE_FIRST = 8;
export const RAM_LEDS = 10;
export const isRamZone = (index: number) => index >= RAM_ZONE_FIRST && index <= RAM_ZONE_FIRST + 1;

/**
 * Przyjazne nazwy stref do okna (domyślna tabela, na razie bez edycji przez użytkownika).
 * Tytuł = co jest podłączone u właściciela; nazwa techniczna złącza idzie jako mały podpis.
 */
export const ZONE_LABELS: Record<number, string> = {
  0: 'RGB 12 V (1)',
  1: 'RGB 12 V (2)',
  2: 'Pasek / ARGB 1',
  3: 'Chłodzenie CPU + wentylator',
  4: 'Chipset',
  5: 'Osłona I/O',
  6: 'Płyta główna',
  7: 'ARGB 3',
  8: 'Pamięć RAM 1',
  9: 'Pamięć RAM 2',
};

/** Nazwa strefy do pokazania: tytuł przyjazny + podpis techniczny (nazwa z kontrolera). */
export function zoneLabel(index: number, techName?: string): { title: string; sub: string } {
  const sub = techName ?? ZONE_NAMES[index] ?? `Strefa ${index}`;
  return { title: ZONE_LABELS[index] ?? sub, sub };
}

export const zoneKind =(index: number): RgbZoneInfo['kind'] => (isRamZone(index) ? 'ram' : index <= 1 ? 'rgb' : index === 2 || index === 3 || index === 7 ? 'argb' : 'fixed');

/** Kolejność stref w jednym ciągłym pasku (sidecar: 0,1,2,3,7,6; 4 i 5 — jeśli są — potem RAM 8, 9). */
export const STRIP_ORDER = [0, 1, 2, 3, 7, 6, 4, 5, 8, 9];

// ---------- programy do RGB, które biją się o ten sam kontroler ----------

export interface RgbConflictApp {
  product: string;
  exes: string[];
}

export const RGB_CONFLICTS: RgbConflictApp[] = [
  { product: 'SignalRGB', exes: ['SignalRgb.exe', 'SignalRgbLauncher.exe'] },
  { product: 'OpenRGB', exes: ['OpenRGB.exe'] },
  {
    product: 'ASRock Polychrome RGB',
    exes: ['PolychromeRGB.exe', 'AsrPolychromeRGB.exe', 'Polychrome RGB.exe', 'ASRPolychromeRGB.exe', 'PolychromeSync.exe', 'Polychrome Sync.exe', 'AsrRGBSync.exe'],
  },
  { product: 'MSI Center / Mystic Light', exes: ['MSI.CentralServer.exe', 'MSI Center.exe', 'MSI_Central_Service.exe', 'LightKeeperService.exe', 'MysticLight.exe'] },
  { product: 'ASUS Armoury Crate / Aura', exes: ['ArmouryCrate.exe', 'LightingService.exe', 'AuraService.exe', 'ArmouryCrate.Service.exe'] },
];

/** Programy, które sterują pamięcią Corsair (SMBus) — blokują tylko RAM, nie płytę. */
export const RAM_RGB_CONFLICTS: RgbConflictApp[] = [
  { product: 'Corsair iCUE', exes: ['iCUE.exe', 'iCUE5.exe', 'Corsair.Service.exe', 'CorsairService.exe'] },
];

/** Małe litery — do wspólnej listy `watch` (FanManager wysyła jedną listę dla wentylatorów i RGB, także RAM). */
export const RGB_CONFLICT_EXES = [...RGB_CONFLICTS, ...RAM_RGB_CONFLICTS].flatMap((a) => a.exes.map((e) => e.toLowerCase()));

function detectIn(list: RgbConflictApp[], running: string[]): string[] {
  const set = new Set(running.map((r) => r.toLowerCase()));
  return list.filter((a) => a.exes.some((e) => set.has(e.toLowerCase()))).map((a) => a.product);
}

/** Nazwy produktów, które działają (wg `snapshot.running`). */
export function detectRgbConflicts(running: string[]): string[] {
  return detectIn(RGB_CONFLICTS, running);
}

/** Programy blokujące pamięć RAM: iCUE oraz wszystkie programy do RGB (SignalRGB, OpenRGB… też piszą po SMBus). */
export function detectRamConflicts(running: string[]): string[] {
  return detectIn([...RAM_RGB_CONFLICTS, ...RGB_CONFLICTS], running);
}

// ---------- walidacja ----------

const EFFECT_IDS = EFFECTS.map((e) => e.id);
const HEX = /^#[0-9a-f]{6}$/i;

const num = (v: unknown, lo: number, hi: number, dflt: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : dflt;

const color = (v: unknown, dflt: string) => (typeof v === 'string' && HEX.test(v) ? v.toLowerCase() : dflt);

/**
 * Konfiguracja z dowolnego źródła (plik, IPC) → poprawna. Liczby przycinane, nieznany efekt → stały kolor,
 * zły kolor → biały. Z `zones` (strefy obecne na płycie) — strefy przefiltrowane i diody przycięte do ledsMax.
 */
export function sanitizeRgbConfig(raw: unknown, zones?: RgbZoneInfo[] | null): RgbConfig {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_RGB_CONFIG;
  const rawColors = Array.isArray(r.colors) ? r.colors.slice(0, 2) : d.colors;
  const colors = rawColors.length ? rawColors.map((c) => color(c, '#ffffff')) : ['#ffffff'];
  const t = (r.temp && typeof r.temp === 'object' ? r.temp : {}) as Record<string, unknown>;
  let low = num(t.low, 20, 100, d.temp.low);
  let high = num(t.high, 25, 110, d.temp.high);
  if (high < low + 5) high = Math.min(110, low + 5);
  if (high < low + 5) low = high - 5;

  const seen = new Set<number>();
  const outZones: RgbZoneCfg[] = [];
  for (const z of Array.isArray(r.zones) ? r.zones : []) {
    if (!z || typeof z !== 'object') continue;
    const x = z as Record<string, unknown>;
    if (typeof x.index !== 'number' || !Number.isInteger(x.index) || x.index < 0 || x.index > 9 || seen.has(x.index)) continue;
    const info = zones?.find((i) => i.index === x.index);
    if (zones && !info) continue;
    seen.add(x.index);
    const max = info ? Math.max(1, info.ledsMax) : isRamZone(x.index) ? RAM_LEDS : 80;
    outZones.push({ index: x.index, enabled: x.enabled !== false, leds: num(x.leds, 1, max, max) });
  }
  outZones.sort((a, b) => a.index - b.index);
  const ram = (r.ram && typeof r.ram === 'object' ? r.ram : {}) as Record<string, unknown>;

  return {
    engine: r.engine === 'hardware' ? 'hardware' : 'direct',
    effect: EFFECT_IDS.includes(r.effect as RgbEffect) ? (r.effect as RgbEffect) : 'static',
    colors,
    speed: num(r.speed, 0, 100, d.speed),
    brightness: num(r.brightness, 0, 100, d.brightness),
    colorOrder:
      RGB_COLOR_ORDERS.includes(r.colorOrder as RgbColorOrder) && (r.colorOrderV === 2 || r.colorOrder !== 'GRB')
        ? (r.colorOrder as RgbColorOrder)
        : 'AUTO',
    colorOrderV: 2,
    zones: outZones,
    temp: { source: t.source === 'gpu' ? 'gpu' : 'cpu', low, high },
    layout: r.layout === 'strip' ? 'strip' : 'sync',
    ram: { enabled: ram.enabled === true },
  };
}

/** Pierwsze połączenie z kontrolerem: nowe strefy włączone, liczba diod = ledsMax (użytkownik zmniejszy w „Strefach”). */
export function mergeZones(cfg: RgbConfig, zones: RgbZoneInfo[]): RgbConfig {
  const have = new Map(cfg.zones.map((z) => [z.index, z]));
  const merged = zones.map((info) => have.get(info.index) ?? { index: info.index, enabled: true, leds: Math.max(1, info.ledsMax) });
  return sanitizeRgbConfig({ ...cfg, zones: merged }, zones);
}

// ---------- kolory ----------

export type Rgb = [number, number, number];

export function hexToRgb(hex: string): Rgb {
  const h = HEX.test(hex) ? hex : '#ffffff';
  return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
}

export function rgbToHex([r, g, b]: Rgb): string {
  const x = (v: number) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0');
  return `#${x(r)}${x(g)}${x(b)}`;
}

/** h 0..360, s i v 0..1 */
export function hsv(h: number, s = 1, v = 1): Rgb {
  const hh = (((h % 360) + 360) % 360) / 60;
  const c = v * s;
  const x = c * (1 - Math.abs((hh % 2) - 1));
  const m = v - c;
  const [r, g, b] = hh < 1 ? [c, x, 0] : hh < 2 ? [x, c, 0] : hh < 3 ? [0, c, x] : hh < 4 ? [0, x, c] : hh < 5 ? [x, 0, c] : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

const mix = (a: Rgb, b: Rgb, k: number): Rgb => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
const scale = (a: Rgb, k: number): Rgb => [a[0] * k, a[1] * k, a[2] * k];

/** Temperatura → kolor: ≤ low zielony, środek żółty/pomarańczowy, ≥ high czerwony. */
export function tempColor(temp: number, low: number, high: number): Rgb {
  const k = Math.min(1, Math.max(0, (temp - low) / Math.max(1, high - low)));
  return hsv(120 * (1 - k));
}

// ---------- efekty ----------

/**
 * Kolory diod w chwili `t` (sekundy). `segments` = liczba diod kolejnych stref paska (w kolejności STRIP_ORDER);
 * wynik: tablica kolorów dla każdej strefy. Jasność już uwzględniona. `temp` = temperatura dla efektu „Temperatura”
 * (null = brak odczytu → stały kolor colors[0]).
 */
export function renderPreview(t: number, cfg: RgbConfig, segments: number[] | number, temp: number | null = null): Rgb[][] {
  const segs = (typeof segments === 'number' ? [segments] : segments).map((n) => Math.max(0, Math.floor(n)));
  const total = segs.reduce((a, b) => a + b, 0);
  const s = cfg.speed / 100;
  const bright = cfg.brightness / 100;
  const c0 = hexToRgb(cfg.colors[0] ?? '#ffffff');
  const c1: Rgb = cfg.colors[1] ? hexToRgb(cfg.colors[1]) : [0, 0, 0];
  const out: Rgb[][] = segs.map((n) => new Array<Rgb>(n));

  const sync = cfg.layout !== 'strip';
  let pos = 0;
  segs.forEach((n, si) => {
    for (let j = 0; j < n; j++, pos++) out[si][j] = scale(pixel(cfg.effect, t, s, pos, total, j, n, c0, c1, cfg, temp, sync), bright);
  });
  return out;
}

function pixel(effect: RgbEffect, t: number, s: number, i: number, total: number, j: number, n: number, c0: Rgb, c1: Rgb, cfg: RgbConfig, temp: number | null, sync: boolean): Rgb {
  switch (effect) {
    case 'off':
      return [0, 0, 0];
    case 'static':
      return c0;
    case 'breathing': {
      // okres 6 s przy prędkości 0 → 1 s przy 100
      const period = 6 - 5 * s;
      return scale(c0, (1 - Math.cos((2 * Math.PI * t) / period)) / 2);
    }
    case 'strobe': {
      // błysk 30% okresu; okres 1 s → 0,15 s
      const period = 1 - 0.85 * s;
      return (t % period) / period < 0.3 ? c0 : [0, 0, 0];
    }
    case 'spectrum': {
      // pełny obrót koloru: 36 s → 3 s
      const rate = 10 + 110 * s;
      return hsv(t * rate);
    }
    case 'rainbow': {
      const rate = 20 + 220 * s;
      // sync: pełna tęcza w każdej strefie (p = j/n; jedna dioda → p = 0), ta sama faza
      const p = sync ? j / Math.max(1, n) : i / Math.max(1, total);
      return hsv(p * 360 - t * rate);
    }
    case 'wave': {
      // długość fali 40 diod; 5 → 60 diod/s
      const v = 5 + 55 * s;
      // sync: ta sama faza w każdej strefie, v/40 cykli na sekundę
      const phase = sync ? j / Math.max(1, n) - (v / 40) * t : (i - t * v) / 40;
      return mix(c0, c1, (1 + Math.sin(2 * Math.PI * phase)) / 2);
    }
    case 'scanner': {
      if (n <= 1) return c0;
      // tam i z powrotem po jednej strefie: 3 s → 0,6 s
      const period = 3 - 2.4 * s;
      const ph = (t % period) / period;
      const head = (ph < 0.5 ? ph * 2 : 2 - ph * 2) * (n - 1);
      const tail = Math.max(1.5, n * 0.18);
      const k = Math.max(0, 1 - Math.abs(j - head) / tail);
      return mix(c1, c0, k * k);
    }
    case 'temperature':
      return temp == null ? c0 : tempColor(temp, cfg.temp.low, cfg.temp.high);
  }
}
