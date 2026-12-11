import type { Hardware, Sensor } from '../../shared/protocol';

// Jednostki i formatowanie wartości czujników LibreHardwareMonitor.

const UNIT: Record<string, string> = {
  Voltage: 'V',
  Current: 'A',
  Power: 'W',
  Clock: 'MHz',
  Temperature: '°C',
  Load: '%',
  Frequency: 'Hz',
  Fan: 'RPM',
  Flow: 'L/h',
  Control: '%',
  Level: '%',
  Factor: '',
  Data: 'GB',
  SmallData: 'MB',
  Throughput: 'B/s',
  TimeSpan: 's',
  Energy: 'mWh',
  Noise: 'dB',
  Humidity: '%',
};

export const TYPE_LABEL: Record<string, string> = {
  Temperature: 'Temperatury',
  Load: 'Obciążenie',
  Clock: 'Taktowanie',
  Power: 'Moc',
  Voltage: 'Napięcia',
  Current: 'Prąd',
  Fan: 'Wentylatory',
  Control: 'Sterowanie wentylatorami',
  Level: 'Poziom / zdrowie',
  Data: 'Dane',
  SmallData: 'Pamięć',
  Throughput: 'Przepustowość',
  Factor: 'Współczynniki',
  Frequency: 'Częstotliwość',
  Energy: 'Energia',
  TimeSpan: 'Czas',
  Flow: 'Przepływ',
  Timing: 'Timingi',
};

export const TYPE_ORDER = ['Temperature', 'Load', 'Clock', 'Power', 'Fan', 'Control', 'Voltage', 'Current', 'Level', 'Data', 'SmallData', 'Throughput'];

export function formatValue(s: Pick<Sensor, 'type'>, v: number | null): string {
  if (v === null || v === undefined) return '—';
  switch (s.type) {
    case 'Throughput': {
      const units = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
      let x = v;
      let i = 0;
      while (x >= 1024 && i < units.length - 1) {
        x /= 1024;
        i++;
      }
      return `${x.toFixed(x < 10 && i > 0 ? 1 : 0)} ${units[i]}`;
    }
    case 'Voltage':
      return `${v.toFixed(3)} V`;
    case 'Current':
      return `${v.toFixed(2)} A`;
    case 'Power':
      return `${v.toFixed(v < 10 ? 1 : 0)} W`;
    case 'Temperature':
      return `${v.toFixed(v < 100 ? 1 : 0)} °C`;
    case 'Load':
    case 'Control':
    case 'Level':
    case 'Humidity':
      return `${v.toFixed(v < 10 ? 1 : 0)} %`;
    case 'Clock':
      return `${Math.round(v)} MHz`;
    case 'Fan':
      return `${Math.round(v)} RPM`;
    case 'Data':
      return `${v.toFixed(v < 100 ? 1 : 0)} GB`;
    case 'SmallData':
      return `${Math.round(v)} MB`;
    default: {
      const u = UNIT[s.type] ?? '';
      return `${Number.isInteger(v) ? v : v.toFixed(2)}${u ? ` ${u}` : ''}`;
    }
  }
}

// ---------- kategorie i kolejność urządzeń ----------

export function hwCategory(type: string): string {
  if (type === 'Cpu') return 'cpu';
  if (type.startsWith('Gpu')) return 'gpu';
  if (type === 'Memory') return 'memory';
  if (type === 'Motherboard' || type === 'SuperIO' || type === 'EmbeddedController') return 'board';
  if (type === 'Storage') return 'storage';
  if (type === 'Network') return 'network';
  if (type === 'Cooler' || type === 'Psu') return 'cooling';
  return 'other';
}

export const CATEGORY_LABEL: Record<string, string> = {
  cpu: 'Procesor',
  gpu: 'Karta graficzna',
  memory: 'Pamięć',
  board: 'Płyta główna',
  storage: 'Dysk',
  network: 'Sieć',
  cooling: 'Chłodzenie / zasilacz',
  other: 'Inne',
};

const ORDER = ['cpu', 'gpu', 'memory', 'board', 'storage', 'network', 'cooling', 'other'];

export function sortHardware(list: Hardware[]): Hardware[] {
  return [...list].sort((a, b) => ORDER.indexOf(hwCategory(a.type)) - ORDER.indexOf(hwCategory(b.type)));
}

// ---------- najważniejsze odczyty na karcie ----------

export interface Highlight {
  label: string;
  sensor: Sensor;
}

const find = (h: Hardware, type: string, ...names: RegExp[]) => {
  for (const re of names) {
    const s = h.sensors.find((x) => x.type === type && re.test(x.name) && x.value !== null);
    if (s) return s;
  }
  return undefined;
};

/** 2–4 najważniejsze wartości dla danego urządzenia (reszta jest w „wszystkie czujniki”). */
export function highlights(h: Hardware): Highlight[] {
  const out: Highlight[] = [];
  const add = (label: string, s?: Sensor) => s && out.push({ label, sensor: s });
  switch (hwCategory(h.type)) {
    case 'cpu':
      add('Temperatura', find(h, 'Temperature', /^Core Max$/, /^CPU Package$/, /Package/));
      add('Obciążenie', find(h, 'Load', /^CPU Total$/));
      add('Taktowanie', find(h, 'Clock', /^Effective Clock$/, /Core.*Average/, /^P-Core #1$/, /Core #1/));
      add('Moc', find(h, 'Power', /^CPU Package$/, /Package/));
      break;
    case 'gpu':
      add('Temperatura', find(h, 'Temperature', /^GPU Core$/));
      add('Obciążenie', find(h, 'Load', /^GPU Core$/, /D3D 3D/));
      add('Taktowanie', find(h, 'Clock', /^GPU Core$/));
      add('Moc', find(h, 'Power', /^GPU Package$/, /Power/));
      break;
    case 'memory':
      add('Zajęte', find(h, 'Load', /^Memory$/));
      add('Używane', find(h, 'Data', /^Memory Used$/));
      add('Temperatura', find(h, 'Temperature', /^DIMM/));
      break;
    case 'storage':
      add('Temperatura', find(h, 'Temperature', /Composite/, /^Temperature$/));
      add('Zdrowie', find(h, 'Level', /^Life$/));
      add('Zajęte', find(h, 'Load', /Used Space/));
      // „Total Activity” w LHM 0.9.6 pokazuje stale ~100% — błąd biblioteki, więc go nie eksponujemy.
      break;
    case 'network':
      add('Pobieranie', find(h, 'Throughput', /Download/));
      add('Wysyłanie', find(h, 'Throughput', /Upload/));
      add('Wykorzystanie', find(h, 'Load', /Utilization/));
      break;
    case 'board':
      for (const s of h.sensors.filter((x) => x.type === 'Fan' && x.value !== null && x.value > 0).slice(0, 4)) add(s.name, s);
      break;
    default:
      for (const s of h.sensors.filter((x) => x.value !== null).slice(0, 3)) add(s.name, s);
  }
  return out;
}

/** Poziom ostrzeżenia dla temperatury (próg zależy od rodzaju urządzenia). */
export function tempLevel(h: Hardware, s: Sensor): 'ok' | 'warn' | 'crit' {
  if (s.type !== 'Temperature' || s.value === null) return 'ok';
  const cat = hwCategory(h.type);
  const [warn, crit] = cat === 'cpu' ? [85, 95] : cat === 'gpu' ? [80, 90] : cat === 'storage' ? [60, 70] : [70, 85];
  return s.value >= crit ? 'crit' : s.value >= warn ? 'warn' : 'ok';
}
