import type { Calibration, FanChannel } from './protocol';

/*
  Sterowanie wentylatorami — czysta logika (bez I/O). Uniwersalnie: nic nie zakłada o konkretnej płycie.
  Kanał jest sterowany dopiero, gdy użytkownik nada mu rolę. Do tego czasu (i dla pompy) decyduje BIOS.
*/

export type FanRole = 'cpu' | 'case' | 'gpu' | 'pump' | 'none';
export type FanSource = 'cpu' | 'gpu' | 'max';
export type FanProfile = 'bios' | 'quiet' | 'balanced' | 'performance';
export type CurveProfile = Exclude<FanProfile, 'bios'>;
export interface CurvePoint {
  /** temperatura, °C */
  t: number;
  /** moc, % */
  d: number;
}

export interface ChannelConfig {
  name?: string;
  role?: FanRole;
  source?: FanSource;
  /** Krzywe zmienione przez użytkownika (brak = domyślna profilu). */
  curves?: Partial<Record<CurveProfile, CurvePoint[]>>;
  calibration?: Calibration;
}

export interface FanConfig {
  profile: FanProfile;
  channels: Record<string, ChannelConfig>;
}

export const ROLE_LABEL: Record<FanRole, string> = {
  cpu: 'Chłodzenie procesora',
  case: 'Wentylator obudowy',
  gpu: 'Wentylator karty graficznej',
  pump: 'Pompa AIO (zawsze BIOS)',
  none: 'Nieużywane / nie steruj',
};

export const PROFILE_LABEL: Record<FanProfile, string> = {
  bios: 'BIOS',
  quiet: 'Cichy',
  balanced: 'Zrównoważony',
  performance: 'Wydajny',
};

export const SOURCE_LABEL: Record<FanSource, string> = {
  cpu: 'procesor',
  gpu: 'karta graficzna',
  max: 'cieplejszy z nich',
};

const P = (...xs: [number, number][]): CurvePoint[] => xs.map(([t, d]) => ({ t, d }));

/** Domyślne krzywe. Procesory Intel/AMD pracują normalnie do ~85 °C, karty graficzne do ~80 °C. */
const PRESETS: Record<'cpu' | 'gpu', Record<CurveProfile, CurvePoint[]>> = {
  cpu: {
    quiet: P([40, 22], [60, 32], [72, 50], [82, 75], [90, 100]),
    balanced: P([40, 30], [60, 45], [72, 65], [80, 85], [88, 100]),
    performance: P([40, 45], [55, 60], [68, 80], [78, 100], [90, 100]),
  },
  gpu: {
    quiet: P([40, 30], [60, 38], [70, 55], [78, 80], [85, 100]),
    balanced: P([40, 35], [58, 45], [68, 65], [76, 85], [83, 100]),
    performance: P([40, 45], [55, 60], [65, 80], [73, 100], [85, 100]),
  },
};

export const defaultSource = (role: FanRole): FanSource => (role === 'cpu' ? 'cpu' : role === 'gpu' ? 'gpu' : 'max');

export function curveFor(cfg: ChannelConfig, profile: CurveProfile): CurvePoint[] {
  const own = cfg.curves?.[profile];
  if (own?.length) return own;
  const src = cfg.source ?? defaultSource(cfg.role ?? 'case');
  return PRESETS[src === 'gpu' ? 'gpu' : 'cpu'][profile];
}

export function presetFor(cfg: ChannelConfig, profile: CurveProfile): CurvePoint[] {
  const src = cfg.source ?? defaultSource(cfg.role ?? 'case');
  return PRESETS[src === 'gpu' ? 'gpu' : 'cpu'][profile];
}

/** Interpolacja liniowa; poza zakresem — wartość skrajnego punktu. */
export function evalCurve(curve: CurvePoint[], t: number): number {
  const c = [...curve].sort((a, b) => a.t - b.t);
  if (!c.length) return 100;
  if (t <= c[0].t) return c[0].d;
  for (let i = 1; i < c.length; i++) {
    if (t <= c[i].t) {
      const a = c[i - 1];
      const b = c[i];
      return a.d + ((b.d - a.d) * (t - a.t)) / (b.t - a.t || 1);
    }
  }
  return c[c.length - 1].d;
}

/** Najniższa dozwolona moc: wentylator procesora nigdy poniżej 25%, a każdy — nie poniżej progu, przy którym staje. */
export function floorFor(ch: FanChannel, cfg: ChannelConfig): number {
  let f = Math.max(ch.min, cfg.role === 'cpu' ? 25 : 15);
  const stop = cfg.calibration?.stopDuty;
  if (stop && stop > 0) f = Math.max(f, stop + 5);
  return Math.min(f, ch.max);
}

/** Czy kanał ma być sterowany przez SantanaPC w danym profilu. */
export function isManaged(cfg: ChannelConfig | undefined, profile: FanProfile): boolean {
  if (profile === 'bios' || !cfg?.role) return false;
  return cfg.role === 'cpu' || cfg.role === 'case' || cfg.role === 'gpu';
}

/** Poprawna krzywa: 2–8 punktów, temperatury 20–105 °C rosnąco, moc 0–100 i nie maleje. */
export function sanitizeCurve(pts: unknown): CurvePoint[] | null {
  if (!Array.isArray(pts) || pts.length < 2 || pts.length > 8) return null;
  const out: CurvePoint[] = [];
  for (const p of pts) {
    if (!p || typeof p !== 'object') return null;
    const t = Number((p as CurvePoint).t);
    const d = Number((p as CurvePoint).d);
    if (!Number.isFinite(t) || !Number.isFinite(d)) return null;
    out.push({ t: Math.round(Math.min(105, Math.max(20, t))), d: Math.round(Math.min(100, Math.max(0, d))) });
  }
  out.sort((a, b) => a.t - b.t);
  for (let i = 1; i < out.length; i++) out[i].d = Math.max(out[i].d, out[i - 1].d);
  return out;
}

// ---------- stan dla interfejsu ----------

export interface FanView extends FanChannel {
  config: ChannelConfig;
  managed: boolean;
  /** Moc wyliczona z krzywej (gdy sterowany). */
  target: number | null;
  /** Temperatura źródła (wygładzona). */
  sourceTemp: number | null;
  /** Ostatni postęp kalibracji (w toku albo zakończona w tej sesji). */
  calibration: Calibration | null;
}

export interface FanState {
  available: boolean;
  /** Dlaczego niektóre / wszystkie kanały są niedostępne. */
  note: string | null;
  profile: FanProfile;
  channels: FanView[];
  emergency: boolean;
  recoveredFromCrash: boolean;
  cpuTemp: number | null;
  gpuTemp: number | null;
  lastEvent: { kind: string; message: string; at: number } | null;
}
