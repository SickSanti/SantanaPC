import type { HistoryPoint, Metrics } from './metrics';
import { detectAlerts, type Alert } from './throttle';

/*
  Odróżnia trwały problem od sekundowych skoków: liczy, przez jaką część ostatnich 30 s dany alert był aktywny.
  Procesory z trybem turbo skaczą na moment do 95–100 °C i to jest normalne; liczy się dopiero utrzymywanie się temperatury.
  Ta sama reguła działa w powiadomieniach (main/notify.ts) i na Pulpicie (renderer/lib/live.ts).
*/

export const SUSTAIN_MS = 30_000;
/** alert zaczyna się od takiego udziału gorących próbek… */
const START_RATIO = 0.8;
/** …a kończy dopiero poniżej tego (żeby nie migał przy granicy) */
const END_RATIO = 0.5;
/** dłuższa przerwa w próbkach (uśpienie, schowane okno, restart czujników) = liczymy od nowa */
const GAP_MS = 10_000;

/** Cięższy alert zalicza też lżejszy: przy 94/96 °C na zmianę „wysoka temperatura” ma zostać widoczna. */
const IMPLIES: Record<string, string> = { 'cpu-thermal': 'cpu-hot', 'gpu-hw-thermal': 'gpu-sw-thermal' };

interface Sample {
  t: number;
  ids: Set<string>;
  temp: number | null;
}

export class SustainTracker {
  private samples: Sample[] = [];
  private streamStart = 0;
  private readonly last = new Map<string, Alert>();
  private readonly on = new Set<string>();

  add(m: Metrics) {
    this.push(m.t, detectAlerts(m), m.cpu.temp);
  }

  /** Uzupełnia okno z historii (po otwarciu okna), żeby nie czekać 30 s na ostrzeżenie. Historia zna tylko temperaturę CPU. */
  seed(history: HistoryPoint[]) {
    this.samples = [];
    this.on.clear();
    const end = history.at(-1)?.t ?? 0;
    for (const p of history) if (p.t > end - SUSTAIN_MS - GAP_MS) this.push(p.t, detectAlerts(heatOnly(p)), p.v[0]);
  }

  private push(t: number, alerts: Alert[], temp: number | null) {
    const prev = this.samples.at(-1);
    if (!prev || t - prev.t > GAP_MS || t < prev.t) {
      this.samples = [];
      this.on.clear();
      this.streamStart = t;
    }
    const ids = new Set<string>();
    for (const a of alerts) {
      ids.add(a.id);
      this.last.set(a.id, a);
      if (IMPLIES[a.id]) ids.add(IMPLIES[a.id]);
    }
    this.samples.push({ t, ids, temp });
    while (this.samples[0].t <= t - SUSTAIN_MS) this.samples.shift();

    const full = t - this.streamStart >= SUSTAIN_MS - 1000;
    for (const id of new Set([...ids, ...this.on])) {
      const ratio = this.samples.filter((s) => s.ids.has(id)).length / this.samples.length;
      if (full && ratio >= START_RATIO) this.on.add(id);
      else if (ratio < END_RATIO) this.on.delete(id);
    }
  }

  /** Alerty, które naprawdę się utrzymują. */
  sustained(): Alert[] {
    const out: Alert[] = [];
    for (const id of this.on) {
      if ([...this.on].some((x) => IMPLIES[x] === id)) continue;
      const a = this.last.get(id) ?? (id === 'cpu-hot' ? CPU_HOT : null);
      if (a) out.push(id === 'cpu-thermal' || id === 'cpu-hot' ? { ...a, detail: this.heatDetail(id) } : a);
    }
    return out;
  }

  private heat() {
    const v = this.samples.map((s) => s.temp).filter((x): x is number => x !== null);
    return v.length ? { avg: v.reduce((a, b) => a + b, 0) / v.length, max: Math.max(...v) } : null;
  }

  private heatDetail(id: string): string {
    const h = this.heat();
    const nums = h ? `Średnio ${h.avg.toFixed(0)} °C przez ostatnie 30 s (najwyżej ${h.max.toFixed(0)} °C). ` : '';
    return (
      nums +
      (id === 'cpu-thermal'
        ? 'Procesor jest na granicy i obniża taktowanie, żeby się nie przegrzać. Sprawdź chłodzenie i pastę termoprzewodzącą.'
        : 'Procesor jeszcze nie zwalnia przez większość czasu, ale do granicy niewiele zostało.')
    );
  }

  /** Najwyższy krótki skok do granicy w ostatnich 30 s, gdy dławienie się nie utrzymuje. */
  spike(): number | null {
    const hot = this.samples.filter((s) => s.ids.has('cpu-thermal')).length;
    // Póki jest gorąco, nie wiadomo jeszcze, czy to tylko skok — nie uspokajamy za wcześnie.
    if (this.on.has('cpu-thermal') || !hot || hot / this.samples.length >= END_RATIO || this.samples.at(-1)!.ids.has('cpu-thermal')) return null;
    return this.heat()?.max ?? null;
  }
}

const CPU_HOT: Alert = { id: 'cpu-hot', part: 'cpu', level: 'warn', title: 'Wysoka temperatura procesora', detail: '' };

function heatOnly(p: HistoryPoint): Metrics {
  const none = null;
  return {
    t: p.t,
    cpu: { name: none, temp: p.v[0], tjDistance: p.tj ?? null, load: none, power: none, clock: none, perfPct: none, limitPct: none, vcore: none },
    gpu: { name: none, temp: none, hotspot: none, memJunction: none, load: none, power: none, clock: none, vramUsedMB: none, vramTotalMB: none, fanRpm: none, reasons: none },
    ram: { load: none, usedGB: none, totalGB: none, temp: none },
    fans: [],
    disks: [],
    net: { down: none, up: none },
  };
}
