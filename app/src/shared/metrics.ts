import type { Hardware, Sensor, SnapshotMessage } from './protocol';

/*
  Kluczowe metryki wyciągnięte z pełnej próbki (setki czujników) — dla pulpitu, historii i alertów.
  Działa w obu trybach: w Anti-Cheat część pól (temperatury CPU, moc CPU, RAM DIMM) jest null.
*/

export interface Metrics {
  t: number;
  cpu: {
    name: string | null;
    temp: number | null;
    /** Najmniejsza „Distance to TjMax” spośród rdzeni (°C do progu dławienia termicznego). */
    tjDistance: number | null;
    load: number | null;
    power: number | null;
    clock: number | null;
    perfPct: number | null;
    limitPct: number | null;
    vcore: number | null;
  };
  gpu: {
    name: string | null;
    temp: number | null;
    hotspot: number | null;
    memJunction: number | null;
    load: number | null;
    power: number | null;
    clock: number | null;
    vramUsedMB: number | null;
    vramTotalMB: number | null;
    fanRpm: number | null;
    reasons: number | null;
  };
  ram: { load: number | null; usedGB: number | null; totalGB: number | null; temp: number | null };
  fans: { name: string; rpm: number; control: number | null }[];
  disks: { id: string; name: string; temp: number | null; warn: number | null }[];
  net: { down: number | null; up: number | null };
}

const val = (s?: Sensor) => (s && s.value !== null && Number.isFinite(s.value) ? s.value : null);

function pick(h: Hardware | undefined, type: string, ...names: (string | RegExp)[]): number | null {
  if (!h) return null;
  for (const n of names) {
    const s = h.sensors.find((x) => x.type === type && (typeof n === 'string' ? x.name === n : n.test(x.name)) && x.value !== null);
    if (s) return val(s);
  }
  return null;
}

const isGpu = (h: Hardware) => h.type.startsWith('Gpu');

export function extractMetrics(snap: SnapshotMessage): Metrics {
  const hw = snap.hardware;
  // W trybie Pełnym są dwie karty CPU? Nie — liczniki Windows są kartą tylko w Anti-Cheat. Preferujemy LHM.
  const cpu = hw.find((h) => h.type === 'Cpu' && h.source === 'lhm') ?? hw.find((h) => h.type === 'Cpu');
  // Karta dedykowana przed zintegrowaną.
  const gpu = hw.find((h) => h.type === 'GpuNvidia' || h.type === 'GpuAmd') ?? hw.find(isGpu);
  const ramTotal = hw.find((h) => h.type === 'Memory' && (h.name === 'Total Memory' || h.source === 'windows'));
  const dimms = hw.filter((h) => h.type === 'Memory' && /DIMM|#\d|\(/.test(h.name) && h.name !== 'Total Memory' && h.name !== 'Virtual Memory');
  const boards = hw.filter((h) => h.type === 'SuperIO' || h.type === 'Motherboard' || h.type === 'EmbeddedController');
  const nets = hw.filter((h) => h.type === 'Network');
  const sig = snap.signals;

  const tjDist = cpu?.sensors
    .filter((s) => s.type === 'Temperature' && /Distance to TjMax/i.test(s.name) && s.value !== null)
    .reduce<number | null>((m, s) => (m === null ? s.value : Math.min(m, s.value!)), null) ?? null;

  const dimmTemps = dimms.map((d) => pick(d, 'Temperature', /^DIMM/)).filter((x): x is number => x !== null);

  // Wentylatory: płyta główna (SuperIO) — tylko te, które się kręcą albo mają sterowanie.
  const fans: Metrics['fans'] = [];
  for (const b of boards) {
    for (const s of b.sensors.filter((x) => x.type === 'Fan' && x.value !== null)) {
      const ctrl = b.sensors.find((c) => c.type === 'Control' && c.name === s.name);
      if ((s.value ?? 0) > 0) fans.push({ name: s.name, rpm: s.value!, control: val(ctrl) });
    }
  }

  const sumNet = (re: RegExp) => {
    const v = nets.map((n) => pick(n, 'Throughput', re)).filter((x): x is number => x !== null);
    return v.length ? v.reduce((a, b) => a + b, 0) : null;
  };

  return {
    t: snap.t,
    cpu: {
      name: cpu?.name ?? null,
      temp: pick(cpu, 'Temperature', 'CPU Package', 'Core Max', /Package/, /Tctl/, /Core Average/),
      tjDistance: tjDist,
      load: pick(cpu, 'Load', 'CPU Total') ?? sig.cpuUtility,
      power: pick(cpu, 'Power', 'CPU Package', /Package/),
      clock: sig.cpuEffectiveMHz ?? pick(cpu, 'Clock', 'Effective Clock', /Core.*Average/, 'P-Core #1', /Core #1/),
      perfPct: sig.cpuPerformancePct,
      limitPct: sig.cpuPerformanceLimitPct,
      vcore: pick(cpu, 'Voltage', 'CPU Core', /Core \(SVID\)/, /^Vcore$/) ?? boards.map((b) => pick(b, 'Voltage', 'Vcore')).find((x) => x !== null) ?? null,
    },
    gpu: {
      name: gpu?.name ?? null,
      temp: pick(gpu, 'Temperature', 'GPU Core'),
      hotspot: pick(gpu, 'Temperature', 'GPU Hot Spot'),
      memJunction: pick(gpu, 'Temperature', 'GPU Memory Junction'),
      load: pick(gpu, 'Load', 'GPU Core', /D3D 3D/),
      power: pick(gpu, 'Power', 'GPU Package', /Power/),
      clock: pick(gpu, 'Clock', 'GPU Core'),
      vramUsedMB: pick(gpu, 'SmallData', 'GPU Memory Used', /D3D Dedicated Memory Used/),
      vramTotalMB: pick(gpu, 'SmallData', 'GPU Memory Total'),
      fanRpm: pick(gpu, 'Fan', 'GPU Fan 1', /Fan/),
      reasons: sig.gpu[0]?.reasons ?? null,
    },
    ram: {
      load: pick(ramTotal, 'Load', 'Memory'),
      usedGB: pick(ramTotal, 'Data', 'Memory Used'),
      totalGB:
        ramTotal && pick(ramTotal, 'Data', 'Memory Total') !== null
          ? pick(ramTotal, 'Data', 'Memory Total')
          : (pick(ramTotal, 'Data', 'Memory Used') ?? 0) + (pick(ramTotal, 'Data', 'Memory Available') ?? 0) || null,
      temp: dimmTemps.length ? Math.max(...dimmTemps) : null,
    },
    fans,
    disks: hw
      .filter((h) => h.type === 'Storage')
      .map((d) => ({
        id: d.id,
        name: d.name.trim(),
        temp: pick(d, 'Temperature', 'Composite Temperature', 'Temperature'),
        warn: pick(d, 'Temperature', 'Warning Temperature'),
      })),
    net: { down: sumNet(/Download Speed/), up: sumNet(/Upload Speed/) },
  };
}

// ---------- kompaktowa historia dla pulpitu (wykresy liniowe) ----------

/** Serie trzymane w historii pulpitu. Kolejność = indeks w HistoryPoint.v. */
export const HISTORY_KEYS = ['cpuTemp', 'cpuLoad', 'cpuPower', 'cpuClock', 'gpuTemp', 'gpuLoad', 'gpuPower', 'ramLoad', 'netDown', 'netUp'] as const;
export type HistoryKey = (typeof HISTORY_KEYS)[number];

export interface HistoryPoint {
  t: number;
  v: (number | null)[];
  /** najmniejszy dystans rdzenia do TjMax (do oceny, czy przegrzanie się utrzymuje) */
  tj?: number | null;
}

export function toHistoryPoint(m: Metrics): HistoryPoint {
  return {
    t: m.t,
    v: [m.cpu.temp, m.cpu.load, m.cpu.power, m.cpu.clock, m.gpu.temp, m.gpu.load, m.gpu.power, m.ram.load, m.net.down, m.net.up],
    tj: m.cpu.tjDistance,
  };
}

export const HISTORY_MAX = 600; // 10 min przy 1 próbce/s
