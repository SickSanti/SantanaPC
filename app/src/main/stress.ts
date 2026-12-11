import os from 'node:os';
import { Worker } from 'node:worker_threads';
import type { StressLevel, StressState } from '../shared/types';

/*
  Stres-test krzywych wentylatorów: kontrolowane, wielowątkowe obciążenie procesora na 30 albo 60 s.
  Wątki (worker_threads) liczą w pętli — bez administratora, bez zapisu na dysk, bez zewnętrznych programów.

  Zabezpieczenia (każde przerywa test natychmiast — Worker.terminate() przerywa też ciasną pętlę):
   - przycisk STOP,
   - temperatura CPU ≥ progu (domyślnie 90 °C, można obniżyć),
   - brak odczytu temperatury CPU przez 3 s (np. sidecar padł) — bez pomiaru nie obciążamy,
   - alarm termiczny wentylatorów z sidecara,
   - zamknięcie / schowanie okna, wyjście z zakładki, uśpienie, zamykanie aplikacji,
   - twardy limit czasu.
*/

const SHARE: Record<StressLevel, number> = { light: 0.25, medium: 0.5, high: 1 };
const NO_TEMP_MS = 3000;

const BURN = `
let x = 0.5;
for (;;) {
  for (let i = 0; i < 1e6; i++) x = Math.sqrt(x * 1.000001 + i) % 1000;
  if (x === -1) break;
}`;

export class StressTest {
  private workers: Worker[] = [];
  private timer: NodeJS.Timeout | null = null;
  private st: StressState = { running: false, level: 'medium', seconds: 30, limit: 90, startedAt: null, endsAt: null, threads: 0, startTemp: null, maxTemp: null, lastTemp: null, result: null };
  private lastTempAt = 0;

  constructor(private readonly push: (s: StressState) => void) {}

  state(): StressState {
    return this.st;
  }

  start(opts: { level: unknown; seconds: unknown; limit: unknown }, cpuTemp: number | null): StressState {
    if (this.st.running) return this.st;
    const level: StressLevel = opts.level === 'light' || opts.level === 'high' ? opts.level : 'medium';
    const seconds = opts.seconds === 60 ? 60 : 30;
    const limit = typeof opts.limit === 'number' && Number.isFinite(opts.limit) ? Math.min(90, Math.max(60, Math.round(opts.limit))) : 90;
    if (cpuTemp === null) {
      this.st = { ...this.st, level, seconds, limit, result: { ok: false, reason: 'Brak odczytu temperatury procesora (np. tryb Anti-Cheat). Bez pomiaru test się nie uruchomi.', at: Date.now() } };
      this.push(this.st);
      return this.st;
    }
    if (cpuTemp >= limit - 3) {
      this.st = { ...this.st, level, seconds, limit, result: { ok: false, reason: `Procesor ma już ${Math.round(cpuTemp)} °C — za blisko progu ${limit} °C. Poczekaj, aż ostygnie.`, at: Date.now() } };
      this.push(this.st);
      return this.st;
    }
    const n = Math.max(1, Math.round(os.availableParallelism() * SHARE[level]));
    for (let i = 0; i < n; i++) {
      const w = new Worker(BURN, { eval: true });
      w.on('error', () => {
        /* przerwany wątek */
      });
      this.workers.push(w);
    }
    const now = Date.now();
    this.lastTempAt = now;
    this.st = { running: true, level, seconds, limit, startedAt: now, endsAt: now + seconds * 1000, threads: n, startTemp: cpuTemp, maxTemp: cpuTemp, lastTemp: cpuTemp, result: null };
    this.timer = setInterval(() => this.tick(), 500);
    this.push(this.st);
    return this.st;
  }

  /** Każda próbka czujników (≈1 s). */
  onTemp(cpuTemp: number | null) {
    if (!this.st.running) return;
    if (cpuTemp !== null) {
      this.lastTempAt = Date.now();
      this.st = { ...this.st, lastTemp: cpuTemp, maxTemp: Math.max(this.st.maxTemp ?? cpuTemp, cpuTemp) };
      if (cpuTemp >= this.st.limit) return this.stop(`Przerwano: procesor osiągnął ${Math.round(cpuTemp)} °C (próg ${this.st.limit} °C).`, false);
      this.push(this.st);
    }
  }

  private tick() {
    if (!this.st.running) return;
    const now = Date.now();
    if (now - this.lastTempAt > NO_TEMP_MS) return this.stop('Przerwano: brak odczytu temperatury procesora.', false);
    if (now >= (this.st.endsAt ?? 0)) return this.stop('Test zakończony.', true);
    this.push(this.st);
  }

  stop(reason = 'Zatrzymano.', ok = false) {
    for (const w of this.workers) void w.terminate();
    this.workers = [];
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (!this.st.running) return;
    this.st = { ...this.st, running: false, result: { ok, reason, at: Date.now() } };
    this.push(this.st);
  }
}
