import { app } from 'electron';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import net from 'node:net';
import path from 'node:path';
import {
  PROTOCOL_VERSION,
  type ActionResultMessage,
  type AuditInfoMessage,
  type ProcessesMessage,
  type RgbStateMessage,
  type Calibration,
  type Disk,
  type FanEventMessage,
  type FansMessage,
  type DumpAnalysis,
  type DumpsMessage,
  type Mode,
  type SidecarMessage,
  type SnapshotMessage,
} from '../shared/protocol';
import type { SidecarStatus } from '../shared/types';
import { runElevated } from './elevate';

/*
  Zarządzanie procesem sidecara (C#).

  - Każde uruchomienie dostaje losową nazwę Named Pipe i jednorazowy token (pierwsza linia od nas).
  - Tryb Pełny i/lub dostęp do dysków wymagają administratora → ShellExecute „runas” (okno UAC).
    Odmowa w UAC → uruchamiamy tryb Anti-Cheat bez administratora (wersja ograniczona) i mówimy o tym.
  - Zmiana trybu = nowy proces. Proces w trybie Anti-Cheat nigdy nie miał otwartego sterownika jądra.
  - Gdy proces padnie, wznawiamy go z opóźnieniem (1 s, 3 s, 10 s…), najwyżej 5 razy z rzędu.
  - Sidecar sam kończy się, gdy zniknie Electron (--parent) albo pipe się rozłączy.
*/

export function sidecarPath(): string {
  if (process.env.SANTANA_SIDECAR) return process.env.SANTANA_SIDECAR;
  return app.isPackaged
    ? path.join(process.resourcesPath, 'sidecar', 'SantanaPC.Sidecar.exe')
    : path.resolve(__dirname, '..', '..', '..', 'sidecar', 'publish', 'SantanaPC.Sidecar.exe');
}

const BACKOFF_MS = [1000, 3000, 10_000, 30_000, 60_000];
const CONNECT_TIMEOUT_MS = 30_000;

export interface SidecarEvents {
  status: [SidecarStatus];
  snapshot: [SnapshotMessage];
  disks: [Disk[]];
  dumps: [DumpsMessage];
  dumpAnalysis: [DumpAnalysis];
  actionResult: [ActionResultMessage];
  fans: [FansMessage];
  calibration: [Calibration];
  fanEvent: [FanEventMessage];
  auditInfo: [AuditInfoMessage];
  processes: [ProcessesMessage];
  rgbState: [RgbStateMessage];
}

export class SidecarManager extends EventEmitter<SidecarEvents> {
  private status: SidecarStatus = {
    phase: 'stopped',
    requestedMode: 'safe',
    elevation: 'not-requested',
    hello: null,
    notice: null,
    lastError: null,
  };
  private socket: net.Socket | null = null;
  private generation = 0;
  private restarts = 0;
  private restartTimer: NodeJS.Timeout | null = null;
  private healthyTimer: NodeJS.Timeout | null = null;
  private wanted: { mode: Mode; elevate: boolean; intervalMs: number } = { mode: 'safe', elevate: true, intervalMs: 1000 };

  getStatus() {
    return this.status;
  }

  private set(patch: Partial<SidecarStatus>) {
    this.status = { ...this.status, ...patch };
    this.emit('status', this.status);
  }

  /** Uruchamia (lub uruchamia ponownie) sidecar w danym trybie. */
  async start(mode: Mode, elevate: boolean, intervalMs: number) {
    this.wanted = { mode, elevate, intervalMs };
    this.restarts = 0;
    await this.launch();
  }

  private async launch() {
    const gen = ++this.generation;
    this.clearTimers();
    await this.disconnect();
    if (gen !== this.generation) return;

    const { mode, elevate, intervalMs } = this.wanted;
    const pipe = `santanapc-${randomUUID()}`;
    const token = randomBytes(32).toString('hex');
    const args = (m: Mode) => ['--mode', m, '--pipe', pipe, '--token', token, '--parent', String(process.pid), '--interval', String(intervalMs)];
    const exe = sidecarPath();

    this.set({ phase: 'starting', requestedMode: mode, hello: null, lastError: null, elevation: elevate ? 'pending' : 'not-requested', notice: null });

    let elevation: SidecarStatus['elevation'] = 'not-requested';
    let notice: string | null = null;
    if (elevate) {
      const r = await runElevated(exe, args(mode));
      if (gen !== this.generation) return;
      if (r === 'started') elevation = 'granted';
      else {
        elevation = r === 'denied' ? 'denied' : 'not-requested';
        notice =
          r === 'denied'
            ? mode === 'full'
              ? 'Bez zgody administratora tryb Pełny nie działa. Uruchomiono tryb Anti-Cheat w wersji ograniczonej (bez dysków).'
              : 'Bez zgody administratora działa wersja ograniczona: bez temperatur i zdrowia dysków.'
            : 'Nie udało się poprosić o uprawnienia administratora. Działa wersja ograniczona.';
        // Bez administratora tryb Pełny nie ma sensu (PawnIO) — przechodzimy na Anti-Cheat.
        this.spawnPlain(exe, args('safe'), gen);
      }
    } else {
      this.spawnPlain(exe, args(mode), gen);
    }
    this.set({ elevation, notice, phase: 'connecting' });
    this.connect(pipe, token, gen);
  }

  private spawnPlain(exe: string, args: string[], gen: number) {
    try {
      const child = spawn(exe, args, { windowsHide: true, stdio: 'ignore' });
      child.on('error', (err) => gen === this.generation && this.fail(`Nie można uruchomić sidecara: ${err.message}`));
    } catch (err) {
      this.fail(`Nie można uruchomić sidecara: ${(err as Error).message}`);
    }
  }

  /** Łączy się z pipe (sidecar tworzy go chwilę po starcie), wysyła token i czyta linie JSON. */
  private connect(pipe: string, token: string, gen: number) {
    const deadline = Date.now() + CONNECT_TIMEOUT_MS;
    const attempt = () => {
      if (gen !== this.generation) return;
      const socket = net.connect(`\\\\.\\pipe\\${pipe}`);
      let opened = false;
      socket.once('connect', () => {
        opened = true;
        this.socket = socket;
        socket.write(JSON.stringify({ cmd: 'auth', token }) + '\n');
        this.read(socket, gen);
      });
      socket.once('error', () => {
        if (opened) return;
        socket.destroy();
        if (Date.now() > deadline) this.fail('Sidecar nie odpowiedział w ciągu 30 s.');
        else setTimeout(attempt, 200);
      });
    };
    attempt();
  }

  private read(socket: net.Socket, gen: number) {
    let buf = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) this.handle(line, gen);
      }
    });
    socket.on('close', () => {
      if (gen !== this.generation) return;
      this.socket = null;
      this.scheduleRestart('Połączenie z sidecarem zostało przerwane.');
    });
    socket.on('error', () => {
      /* obsłużone w 'close' */
    });
  }

  private handle(line: string, gen: number) {
    if (gen !== this.generation) return;
    let msg: SidecarMessage;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    switch (msg.type) {
      case 'hello': {
        if (msg.protocol !== PROTOCOL_VERSION) {
          this.fail(`Niezgodna wersja sidecara (protokół ${msg.protocol}, oczekiwano ${PROTOCOL_VERSION}).`);
          return;
        }
        let notice = this.status.notice;
        if (msg.mode === 'full' && !msg.pawnIo.installed)
          notice = 'Sterownik PawnIO nie jest zainstalowany — tryb Pełny nie odczyta CPU, płyty głównej ani RAM.';
        this.set({ phase: 'running', hello: msg, notice });
        // Po minucie stabilnej pracy zerujemy licznik ponownych uruchomień.
        this.healthyTimer = setTimeout(() => (this.restarts = 0), 60_000);
        break;
      }
      case 'snapshot':
        this.emit('snapshot', msg);
        break;
      case 'disks':
        this.emit('disks', msg.disks);
        break;
      case 'dumps':
        this.emit('dumps', msg);
        break;
      case 'dumpAnalysis':
        this.emit('dumpAnalysis', msg.analysis);
        break;
      case 'actionResult':
        this.emit('actionResult', msg);
        break;
      case 'fans':
        this.emit('fans', msg);
        break;
      case 'calibration':
        this.emit('calibration', msg.calibration);
        break;
      case 'fanEvent':
        this.emit('fanEvent', msg);
        break;
      case 'auditInfo':
        this.emit('auditInfo', msg);
        break;
      case 'processes':
        this.emit('processes', msg);
        break;
      case 'rgbState':
        this.emit('rgbState', msg);
        break;
      case 'log':
        console.log(`[sidecar:${msg.level}] ${msg.message}`);
        if (msg.level === 'fatal' || msg.level === 'error') this.set({ lastError: msg.message.split('\n')[0] });
        break;
    }
  }

  private scheduleRestart(reason: string) {
    if (this.restarts >= BACKOFF_MS.length) {
      this.fail(`${reason} Zbyt wiele awarii z rzędu — zatrzymano.`);
      return;
    }
    const delay = BACKOFF_MS[this.restarts++];
    this.set({ phase: 'restarting', lastError: reason });
    this.restartTimer = setTimeout(() => void this.launch(), delay);
  }

  private fail(message: string) {
    this.clearTimers();
    this.set({ phase: 'failed', lastError: message });
  }

  private clearTimers() {
    if (this.restartTimer) clearTimeout(this.restartTimer);
    if (this.healthyTimer) clearTimeout(this.healthyTimer);
    this.restartTimer = this.healthyTimer = null;
  }

  refreshDisks() {
    this.send({ cmd: 'refreshDisks' });
  }

  /** Wysyła komendę; false = brak połączenia z sidecarem. */
  send(cmd: Record<string, unknown>): boolean {
    if (!this.socket || this.socket.destroyed || this.status.phase !== 'running') return false;
    this.socket.write(JSON.stringify(cmd) + '\n');
    return true;
  }

  /** Czeka na pierwsze zdarzenie spełniające warunek (albo null po czasie). */
  waitFor<K extends keyof SidecarEvents>(event: K, pred: (...a: SidecarEvents[K]) => boolean, ms: number): Promise<SidecarEvents[K][0] | null> {
    return new Promise((resolve) => {
      const handler = (...a: SidecarEvents[K]) => {
        if (!pred(...a)) return;
        cleanup();
        resolve(a[0]);
      };
      const timer = setTimeout(() => {
        cleanup();
        resolve(null);
      }, ms);
      const cleanup = () => {
        clearTimeout(timer);
        this.off(event, handler as never);
      };
      this.on(event, handler as never);
    });
  }

  setInterval(ms: number) {
    this.wanted.intervalMs = ms;
    this.socket?.write(JSON.stringify({ cmd: 'setInterval', ms }) + '\n');
  }

  private disconnect(): Promise<void> {
    const s = this.socket;
    this.socket = null;
    if (!s || s.destroyed) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => resolve();
      s.once('close', done);
      try {
        s.write(JSON.stringify({ cmd: 'shutdown' }) + '\n');
        s.end();
      } catch {
        /* nic */
      }
      setTimeout(() => {
        s.destroy();
        done();
      }, 1500);
    });
  }

  /** Zatrzymuje sidecar (przy zamykaniu aplikacji). */
  async stop() {
    this.generation++;
    this.clearTimers();
    await this.disconnect();
    this.set({ phase: 'stopped' });
  }
}
