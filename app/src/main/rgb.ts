import type { RgbStateMessage, SnapshotMessage } from '../shared/protocol';
import { detectRamConflicts, detectRgbConflicts, mergeZones, sanitizeRgbConfig, type RgbConfig, type RgbRamUi, type RgbSettings, type RgbUiState } from '../shared/rgb';
import { getSettings, updateSettings } from './settings';
import type { SidecarManager } from './sidecar';

/*
  Podświetlenie RGB (proces główny). Sidecar rysuje efekty i rozmawia z kontrolerem; tu są decyzje:
  kiedy wolno otworzyć urządzenie, co wysłać i kiedy oddać światła.

  Zasady:
  - Wyłączone (domyślnie) = nie wysyłamy ŻADNEJ komendy rgb*. Jedyny wyjątek: użytkownik wyłącza sterowanie,
    gdy urządzenie jest otwarte → jedno `rgbClose{restore:true}` (światła wracają do stanu sprzed włączenia).
  - Włączenie jest odrzucane, gdy działa inny program do RGB (SignalRGB, OpenRGB…). Nie zamykamy cudzych programów.
  - Gdy taki program pojawi się w trakcie → `rgbClose{restore:false}` i stan „Wstrzymane: działa X”.
    Po jego zamknięciu NIE wznawiamy sami — użytkownik klika „Włącz ponownie”.
  - Nowy proces sidecara (hello.pid) przy włączonym sterowaniu → `rgbOpen` + `rgbApply` od nowa.
    Otwieramy dopiero po 2 próbkach nowego procesu, żeby lista działających programów (watch) była już znana.
  - Uśpienie / blokada ekranu → `rgbPause{enabled:true}` (wg opcji), powrót → `rgbPause{enabled:false}`.
  - Zamykanie aplikacji → `rgbClose{restore:false}` przed zatrzymaniem sidecara (światła zostają w zapisanym w płycie
    odpowiedniku efektu, bez zapisu do pamięci flash).
  - Zmiany z okna wysyłane z opóźnieniem 150 ms (sidecar sam dodatkowo opóźnia zapisy stref sprzętowych).

  Pamięć RAM Corsair (od v9):
  - `config.ram.enabled` (przełącznik „Synchronizuj RAM”) działa tylko razem z głównym sterowaniem i tylko w pełnym trybie
    czujników (PawnIO). Do sidecara idzie `ram.enabled` = przełącznik && pełny tryb && brak iCUE itp. (`wire()`);
    false = sidecar nawet nie tworzy obiektu SMBus.
  - iCUE (albo inny program do RGB) w trakcie → RAM wstrzymana (`ram.blockedBy`), bez samodzielnego wznowienia.
  - „Ustaw kolor RAM na stałe” (`ramSaveStatic`) działa także przy wyłączonym sterowaniu: sidecar otwiera, zapisuje
    stały kolor w pamięci modułów i zamyka.
*/

const APPLY_DEBOUNCE_MS = 150;
const TEST_THROTTLE_MS = 80;
/** test diod sam się kończy po tym czasie bez ruchu suwaka */
const TEST_IDLE_MS = 30_000;
const SNAPS_BEFORE_OPEN = 2;
const RAM_SAVE_TIMEOUT_MS = 15_000;
const HEX = /^#[0-9a-f]{6}$/i;

export const RAM_NEEDS_FULL = 'Wymaga pełnego trybu czujników (PawnIO)';

type Phase = 'idle' | 'opening' | 'open';

export class RgbManager {
  private s: RgbSettings;
  private phase: Phase = 'idle';
  private state: RgbStateMessage | null = null;
  private pid: number | null = null;
  private snapsSincePid = 0;
  private running = false;
  private blockedBy: string[] = [];
  private conflictsNow: string[] = [];
  private notice: string | null = null;
  private pausedSleep = false;
  private pausedLock = false;
  private testing: { zone: number; count: number } | null = null;
  private applyTimer: NodeJS.Timeout | null = null;
  private testTimer: NodeJS.Timeout | null = null;
  private testIdle: NodeJS.Timeout | null = null;
  private resumeTimer: NodeJS.Timeout | null = null;
  private lastTestAt = 0;
  private quitting = false;
  private fullMode = false;
  private ramConflictsNow: string[] = [];
  private ramBlockedBy: string[] = [];
  private ramSaving = false;
  private ramLastSave: RgbRamUi['lastSave'] = null;

  constructor(
    private readonly sidecar: SidecarManager,
    private readonly push: (s: RgbUiState) => void,
  ) {
    this.s = getSettings().rgb;

    sidecar.on('status', (st) => {
      this.running = st.phase === 'running' && !!st.hello;
      this.fullMode = this.running && st.hello?.mode === 'full';
      const pid = st.hello?.pid ?? null;
      if (pid !== this.pid) {
        // Nowy proces sidecara nie ma otwartego urządzenia ani naszej konfiguracji.
        this.pid = pid;
        this.snapsSincePid = 0;
        this.phase = 'idle';
        this.state = null;
        this.clearTest();
      }
      this.emit();
    });

    sidecar.on('rgbState', (m) => this.onState(m));
  }

  // ---------- zdarzenia z sidecara ----------

  /** Co próbkę: konflikty z `snapshot.running` i ewentualne otwarcie po starcie sidecara. */
  onSnapshot(snap: SnapshotMessage) {
    if (this.quitting) return;
    this.snapsSincePid++;
    const before = this.conflictsNow.join('|') + '#' + this.ramConflictsNow.join('|');
    this.conflictsNow = detectRgbConflicts(snap.running ?? []);
    this.ramConflictsNow = detectRamConflicts(snap.running ?? []);
    const changed = before !== this.conflictsNow.join('|') + '#' + this.ramConflictsNow.join('|');

    if (this.ramOn() && !this.ramBlockedBy.length && this.ramConflictsNow.length) {
      // iCUE (albo inny program do RGB) przejmuje pamięć — RAM wstrzymana, płyta działa dalej.
      this.ramBlockedBy = [...this.ramConflictsNow];
      if (this.phase === 'open') this.sendApply();
      this.emit();
    }

    if (this.s.enabled && !this.blockedBy.length && this.conflictsNow.length) {
      // Inny program do RGB wystartował (albo działał już przy starcie) — oddajemy mu światła.
      this.blockedBy = [...this.conflictsNow];
      if (this.phase !== 'idle') this.sidecar.send({ cmd: 'rgbClose', restore: false });
      this.phase = 'idle';
      this.clearTest();
      this.emit();
      return;
    }
    // Start aplikacji / nowy sidecar: `state` null = w tym procesie jeszcze nie otwieraliśmy (po błędzie nie ponawiamy sami).
    if (this.s.enabled && !this.blockedBy.length && this.phase === 'idle' && this.running && !this.state && this.snapsSincePid >= SNAPS_BEFORE_OPEN) {
      this.open();
      return;
    }
    if (changed) this.emit();
  }

  private onState(m: RgbStateMessage) {
    // Odpowiedzi po wyłączeniu (np. na rgbClose) — tylko zapamiętujemy.
    this.state = m;
    if (!m.open) {
      this.phase = 'idle';
      this.clearTest();
      this.emit();
      return;
    }
    if (!this.s.enabled || this.blockedBy.length) {
      // Otwarte, choć już nie chcemy (wyścig wyłączenia z odpowiedzią) — oddajemy.
      this.sidecar.send({ cmd: 'rgbClose', restore: !this.blockedBy.length });
      return;
    }
    if (this.phase !== 'open') {
      // Pierwsze połączenie (albo odpowiedź na rgbOpen po szybkim wył./wł.): dopisujemy nowe strefy i wysyłamy konfigurację.
      this.phase = 'open';
      if (m.device) this.persist({ config: mergeZones(this.s.config, m.device.zones) });
      this.notice = null;
      this.sendApply();
      if (this.pausedLock || this.pausedSleep) this.sidecar.send({ cmd: 'rgbPause', enabled: true });
    } else if (m.device && m.device.zones.some((z) => !this.s.config.zones.some((c) => c.index === z.index))) {
      // Nowe strefy w trakcie (np. właśnie włączona RAM 8/9) — dopisujemy je do konfiguracji.
      this.persist({ config: mergeZones(this.s.config, m.device.zones) });
    }
    if (typeof m.savedAt === 'number' && m.savedAt !== this.s.savedAt) this.persist({ savedAt: m.savedAt });
    this.emit();
  }

  private open() {
    if (!this.sidecar.send({ cmd: 'rgbOpen', rgb: this.wire() })) return;
    this.phase = 'opening';
    this.state = null;
    this.emit();
  }

  // ---------- polecenia z okna ----------

  setEnabled(v: unknown): RgbUiState {
    if (typeof v !== 'boolean') return this.ui();
    if (v) {
      if (this.conflictsNow.length) {
        this.notice = `Najpierw zamknij: ${this.conflictsNow.join(', ')}. Dwa programy sterujące tymi samymi światłami przeszkadzają sobie nawzajem.`;
        this.emit();
        return this.ui();
      }
      this.blockedBy = [];
      this.ramBlockedBy = [];
      this.notice = null;
      this.persist({ enabled: true });
      // „Spróbuj ponownie” po błędzie urządzenia też tędy: zapominamy stary stan i otwieramy od nowa.
      if (this.phase === 'idle') {
        this.state = null;
        if (this.running) this.open();
      } else if (this.phase === 'open') this.sendApply();
    } else {
      this.disable();
    }
    this.emit();
    return this.ui();
  }

  /** Wyłączenie przez użytkownika: światła wracają do stanu sprzed włączenia (bez zapisu do flash). */
  private disable() {
    if (this.phase !== 'idle') this.sidecar.send({ cmd: 'rgbClose', restore: true });
    this.phase = 'idle';
    this.blockedBy = [];
    this.notice = null;
    this.clearTest();
    if (this.applyTimer) clearTimeout(this.applyTimer);
    this.applyTimer = null;
    this.persist({ enabled: false });
  }

  /** Przełącznik „Synchronizuj RAM z resztą świateł”. Odmowa (tryb Anti-Cheat, iCUE…) → `notice`. */
  setRam(v: unknown): RgbUiState {
    if (typeof v !== 'boolean') return this.ui();
    if (v) {
      if (!this.fullMode) {
        this.notice = `${RAM_NEEDS_FULL}. Przełącz tryb czujników na Pełny.`;
        this.emit();
        return this.ui();
      }
      if (this.ramConflictsNow.length) {
        this.notice = `Najpierw zamknij: ${this.ramConflictsNow.join(', ')}. Ten program też steruje podświetleniem pamięci.`;
        this.emit();
        return this.ui();
      }
      this.notice = null;
    }
    this.ramBlockedBy = [];
    this.persist({ config: { ...this.s.config, ram: { enabled: v } } });
    if (this.phase === 'open') this.sendApply();
    else if (v && this.s.enabled && !this.blockedBy.length && this.phase === 'idle' && this.running) {
      // Np. płyty nie znaleziono, ale RAM może działać sama — próbujemy od nowa.
      this.state = null;
      this.open();
    }
    this.emit();
    return this.ui();
  }

  /**
   * „Ustaw kolor RAM na stałe”: zapis stałego koloru w pamięci modułów (działa bez aplikacji i bez włączonego
   * sterowania). Tylko w pełnym trybie i gdy nie działa iCUE / inny program do RGB.
   */
  async ramSaveStatic(color: unknown): Promise<RgbUiState> {
    if (typeof color !== 'string' || !HEX.test(color) || this.ramSaving) return this.ui();
    const done = (ok: boolean, message: string) => {
      this.ramLastSave = { ok, message, at: Date.now() };
      this.notice = ok ? null : message;
      this.emit();
      return this.ui();
    };
    if (!this.running) return done(false, 'Moduł czujników nie działa.');
    if (!this.fullMode) return done(false, `${RAM_NEEDS_FULL}.`);
    if (this.ramConflictsNow.length) return done(false, `Najpierw zamknij: ${this.ramConflictsNow.join(', ')}. Dwa programy piszące do pamięci przeszkadzają sobie nawzajem.`);
    this.ramSaving = true;
    this.emit();
    try {
      const wait = this.sidecar.waitFor('actionResult', (m) => m.action === 'ramSaveStatic', RAM_SAVE_TIMEOUT_MS);
      if (!this.sidecar.send({ cmd: 'ramSaveStatic', color: color.toLowerCase() })) return done(false, 'Moduł czujników nie działa.');
      const r = await wait;
      return r ? done(r.ok, r.message) : done(false, 'Pamięć RAM nie potwierdziła zapisu. Spróbuj ponownie.');
    } finally {
      this.ramSaving = false;
      this.emit();
    }
  }

  restoreSnapshot(): RgbUiState {
    this.disable();
    this.emit();
    return this.ui();
  }

  setConfig(raw: unknown) {
    const zones = this.state?.device?.zones ?? null;
    // Strefy nieznane (urządzenie jeszcze nieotwarte) zostają, jak były zapisane.
    const cfg = sanitizeRgbConfig(raw, zones);
    if (!zones && !(raw && typeof raw === 'object' && Array.isArray((raw as { zones?: unknown }).zones))) cfg.zones = this.s.config.zones;
    // RAM zmienia się tylko przez setRam (tam są sprawdzenia trybu i konfliktów).
    cfg.ram = { enabled: this.s.config.ram?.enabled === true };
    this.s = { ...this.s, config: cfg };
    if (this.applyTimer) clearTimeout(this.applyTimer);
    this.applyTimer = setTimeout(() => {
      this.applyTimer = null;
      this.persist({});
      if (this.phase === 'open' && !this.testing) this.sendApply();
    }, APPLY_DEBOUNCE_MS);
    this.emit();
  }

  setOptions(patch: unknown): RgbUiState {
    if (patch && typeof patch === 'object') {
      const p = patch as Record<string, unknown>;
      const next: Partial<RgbSettings> = {};
      if (typeof p.offOnLock === 'boolean') next.offOnLock = p.offOnLock;
      if (typeof p.offOnSleep === 'boolean') next.offOnSleep = p.offOnSleep;
      this.persist(next);
      // Wyłączona opcja w trakcie jej działania → zapalamy od razu.
      if (next.offOnLock === false && this.pausedLock) this.setPaused('lock', false);
    }
    this.emit();
    return this.ui();
  }

  /** „Zapisz w płycie” — jedyne miejsce, które prowadzi do zapisu w pamięci flash kontrolera (0x12). */
  async save(): Promise<RgbUiState> {
    if (this.phase !== 'open') {
      this.notice = 'Kontroler nie jest połączony — nie ma gdzie zapisać.';
      this.emit();
      return this.ui();
    }
    const t0 = Date.now();
    const wait = this.sidecar.waitFor('rgbState', (m) => (m.savedAt ?? 0) >= t0 - 2000 || !!m.error || !m.open, 12_000);
    this.sidecar.send({ cmd: 'rgbSave', rgb: this.wire() });
    const r = await wait;
    if (!r) this.notice = 'Kontroler nie potwierdził zapisu. Spróbuj ponownie.';
    else if (r.error) this.notice = r.error;
    else this.notice = null;
    this.emit();
    return this.ui();
  }

  /** Test diod; ostatnie wywołanie wygrywa (ruch suwaka). */
  test(zone: unknown, count: unknown) {
    if (typeof zone !== 'number' || !Number.isInteger(zone) || typeof count !== 'number' || !Number.isFinite(count)) return;
    if (this.phase !== 'open' || (zone >= 0 && (this.pausedLock || this.pausedSleep))) return;
    if (zone < 0) {
      if (!this.testing) return;
      this.clearTest();
      this.sidecar.send({ cmd: 'rgbTest', zone: -1, count: 0 });
      // Konfiguracja zmieniona w trakcie testu (np. liczba diod) — wysyłamy ją teraz.
      this.sendApply();
      this.emit();
      return;
    }
    const info = this.state?.device?.zones.find((z) => z.index === zone);
    if (!info) return;
    this.testing = { zone, count: Math.min(info.ledsMax, Math.max(1, Math.round(count))) };
    if (this.testIdle) clearTimeout(this.testIdle);
    this.testIdle = setTimeout(() => this.test(-1, 0), TEST_IDLE_MS);
    const flush = () => {
      this.testTimer = null;
      if (!this.testing) return;
      this.lastTestAt = Date.now();
      this.sidecar.send({ cmd: 'rgbTest', zone: this.testing.zone, count: this.testing.count });
    };
    const wait = TEST_THROTTLE_MS - (Date.now() - this.lastTestAt);
    if (wait <= 0) flush();
    else if (!this.testTimer) this.testTimer = setTimeout(flush, wait);
    this.emit();
  }

  private clearTest() {
    this.testing = null;
    if (this.testTimer) clearTimeout(this.testTimer);
    if (this.testIdle) clearTimeout(this.testIdle);
    this.testTimer = this.testIdle = null;
  }

  // ---------- zasilanie ----------

  suspend() {
    if (this.resumeTimer) clearTimeout(this.resumeTimer);
    this.resumeTimer = null;
    if (this.s.offOnSleep) this.setPaused('sleep', true);
  }

  /** Po wybudzeniu z opóźnieniem 5 s (jak wentylatory) — USB i sidecar mają czas się ocknąć. */
  resume(afterMs = 5000) {
    if (!this.pausedSleep) return;
    if (this.resumeTimer) clearTimeout(this.resumeTimer);
    this.resumeTimer = setTimeout(() => {
      this.resumeTimer = null;
      this.setPaused('sleep', false);
    }, afterMs);
  }

  lock() {
    if (this.s.offOnLock) this.setPaused('lock', true);
  }

  unlock() {
    this.setPaused('lock', false);
  }

  private setPaused(why: 'sleep' | 'lock', v: boolean) {
    const before = this.pausedSleep || this.pausedLock;
    if (why === 'sleep') this.pausedSleep = v;
    else this.pausedLock = v;
    const after = this.pausedSleep || this.pausedLock;
    if (before !== after && this.phase === 'open' && this.s.enabled) {
      if (after) this.clearTest();
      this.sidecar.send({ cmd: 'rgbPause', enabled: after });
    }
    this.emit();
  }

  /** Zamykanie aplikacji: światła zostają w odpowiedniku sprzętowym efektu, potem sidecar może się wyłączyć. */
  async shutdown(): Promise<void> {
    this.quitting = true;
    if (this.applyTimer) {
      clearTimeout(this.applyTimer);
      this.applyTimer = null;
      this.persist({});
    }
    this.clearTest();
    if (this.phase === 'idle') return;
    const wait = this.sidecar.waitFor('rgbState', (m) => !m.open, 2500);
    if (this.sidecar.send({ cmd: 'rgbClose', restore: false })) await wait;
    this.phase = 'idle';
  }

  // ---------- pomocnicze ----------

  private sendApply() {
    if (this.applyTimer) {
      clearTimeout(this.applyTimer);
      this.applyTimer = null;
      this.persist({});
    }
    this.sidecar.send({ cmd: 'rgbApply', rgb: this.wire() });
  }

  /** Czy użytkownik chce RAM i wolno ją teraz sterować (bez sprawdzania konfliktów). */
  private ramOn(): boolean {
    return this.s.config.ram?.enabled === true && this.fullMode;
  }

  /** Konfiguracja wysyłana do sidecara: ram.enabled tylko gdy naprawdę wolno (inaczej sidecar nie dotyka SMBus). */
  private wire(): RgbConfig {
    return { ...this.s.config, ram: { enabled: this.ramOn() && !this.ramBlockedBy.length && !this.ramConflictsNow.length } };
  }

  private persist(patch: Partial<RgbSettings>) {
    this.s = { ...this.s, ...patch };
    updateSettings({ rgb: this.s });
  }

  get config(): RgbConfig {
    return this.s.config;
  }

  ui(): RgbUiState {
    return {
      enabled: this.s.enabled,
      state: this.state,
      config: this.s.config,
      offOnLock: this.s.offOnLock,
      offOnSleep: this.s.offOnSleep,
      blockedBy: this.blockedBy,
      conflictsNow: this.conflictsNow,
      savedAt: this.s.savedAt,
      sidecar: this.running,
      opening: this.phase === 'opening',
      paused: this.pausedSleep || this.pausedLock,
      testing: this.testing,
      notice: this.notice,
      ram: {
        enabled: this.s.config.ram?.enabled === true,
        fullMode: this.fullMode,
        active: this.s.enabled && this.phase !== 'idle' && this.wire().ram?.enabled === true,
        state: this.state?.ram ?? null,
        conflictsNow: this.ramConflictsNow,
        blockedBy: this.ramBlockedBy,
        saving: this.ramSaving,
        lastSave: this.ramLastSave,
      },
    };
  }

  private emit() {
    this.push(this.ui());
  }
}
