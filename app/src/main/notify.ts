import { Notification } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { detectAlerts } from '../shared/throttle';
import type { Metrics } from '../shared/metrics';
import type { TopProcesses } from '../shared/protocol';
import type { NotifyEntry, NotifyKind } from '../shared/types';
import { parseEventXml } from './diagnostics';
import { getSettings } from './settings';

/*
  Proaktywne powiadomienia (Windows Toast) o nowych zdarzeniach:
   - WHEA (błąd sprzętowy) i cichy reset sterownika GPU (TDR) — dziennik System co 60 s (wevtutil, bez administratora),
   - długotrwałe dławienie (≥ 15 s bez przerwy) — z próbek czujników,
   - wzrost liczników uszkodzeń SMART — z historii SMART.
  Każde zdarzenie trafia do dziennika w aplikacji (notifications.json, najwyżej 200 wpisów).
  Baner pokazujemy tylko, gdy kategoria jest włączona i — przy „Nie przeszkadzaj” — nie działa aplikacja pełnoekranowa.
*/

const MAX_LOG = 200;
const POLL_MS = 60_000;
const THROTTLE_MIN_MS = 15_000;
const THROTTLE_GAP_MS = 3_000;
const THROTTLE_REARM_MS = 60_000;
const THROTTLE_IDS = new Set(['cpu-thermal', 'cpu-limit', 'cpu-underclock', 'gpu-hw-thermal', 'gpu-sw-thermal', 'gpu-power-brake', 'gpu-hw-slowdown']);

// ---------- aplikacja pełnoekranowa (SHQueryUserNotificationState) ----------

type QueryFn = (out: number[]) => number;
let queryState: QueryFn | null | undefined;

/** true = gra / prezentacja / inna aplikacja pełnoekranowa (także okno bez ramki na cały ekran). */
export function fullscreenActive(): boolean {
  if (queryState === undefined) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const koffi = require('koffi');
      queryState = koffi.load('shell32.dll').func('long __stdcall SHQueryUserNotificationState(_Out_ int *state)') as QueryFn;
    } catch {
      queryState = null;
    }
  }
  if (!queryState) return false;
  try {
    const out = [0];
    if (queryState(out) !== 0) return false;
    // 2 = QUNS_BUSY (pełny ekran), 3 = QUNS_RUNNING_D3D_FULL_SCREEN, 4 = QUNS_PRESENTATION_MODE
    return out[0] === 2 || out[0] === 3 || out[0] === 4;
  } catch {
    return false;
  }
}

// ---------- dziennik zdarzeń Windows ----------

function wevt(log: string, query: string): Promise<string> {
  return new Promise((resolve) => {
    execFile('wevtutil.exe', ['qe', log, `/q:${query}`, '/f:xml', '/c:200'], { windowsHide: true, maxBuffer: 8 << 20, timeout: 30_000 }, (err, out) =>
      resolve(err && !out ? '' : out),
    );
  });
}

export class Notifier {
  private readonly file: string;
  private log: NotifyEntry[] = [];
  private since = Date.now();
  private timer: NodeJS.Timeout | null = null;
  private throttleSince: number | null = null;
  private throttleLast = 0;
  private throttleNotified = false;
  private throttleTitle = '';
  /** ostatnia lista top procesów (sidecar wysyła ją co ~4 s) — do wskazania winowajcy dławienia */
  private lastTop: TopProcesses | null = null;

  constructor(
    userData: string,
    private readonly iconPath: () => string,
    private readonly onClick: () => void,
    private readonly push: (e: NotifyEntry) => void,
  ) {
    this.file = path.join(userData, 'notifications.json');
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (Array.isArray(raw)) this.log = raw.slice(-MAX_LOG);
    } catch {
      /* brak */
    }
  }

  start() {
    // Zdarzenia sprzed uruchomienia aplikacji nie wywołują banerów — od tego jest zakładka Diagnostyka.
    this.since = Date.now();
    this.timer = setInterval(() => void this.pollEvents(), POLL_MS);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  list(): NotifyEntry[] {
    return this.log.slice().reverse();
  }

  clear() {
    this.log = [];
    this.save();
  }

  post(kind: NotifyKind, title: string, body: string, culprit: string | null = null) {
    const s = getSettings().notify;
    let shown = false;
    let reason: NotifyEntry['reason'];
    if (!s[kind]) reason = 'off';
    else if (s.dnd && fullscreenActive()) reason = 'fullscreen';
    else if (Notification.isSupported()) {
      const n = new Notification({ title: `SantanaPC: ${title}`, body: culprit ? `${body}\nNajbardziej obciąża: ${culprit}.` : body, icon: this.iconPath(), silent: false });
      n.on('click', () => this.onClick());
      n.show();
      shown = true;
    }
    const e: NotifyEntry = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, at: Date.now(), kind, title, body, shown, reason, ...(culprit ? { culprit } : {}) };
    this.log.push(e);
    if (this.log.length > MAX_LOG) this.log.splice(0, this.log.length - MAX_LOG);
    this.save();
    this.push(e);
  }

  onTop(top: TopProcesses | null) {
    if (top) this.lastTop = top;
  }

  /** Który program najbardziej obciąża część, która się dławi: „RustClient.exe (GPU 64%, CPU 11%)”. */
  private culprit(part: string): string | null {
    const t = this.lastTop;
    if (!t) return null;
    const main = part === 'gpu' ? t.gpu?.[0] : t.cpu[0];
    if (!main) return null;
    const gpu = t.gpu?.find((x) => x.name === main.name);
    const cpu = t.cpu.find((x) => x.name === main.name);
    const parts = part === 'gpu' ? [gpu && `GPU ${gpu.value.toFixed(0)}%`, cpu && `CPU ${cpu.value.toFixed(0)}%`] : [cpu && `CPU ${cpu.value.toFixed(0)}%`, gpu && `GPU ${gpu.value.toFixed(0)}%`];
    return `${main.name} (${parts.filter(Boolean).join(', ')})`;
  }

  /** Wywoływane przy każdej próbce: dławienie trwające ≥ 15 s (krótkie przerwy do 3 s się nie liczą). */
  onMetrics(m: Metrics) {
    const now = m.t || Date.now();
    const hit = detectAlerts(m).find((a) => THROTTLE_IDS.has(a.id));
    if (hit) {
      if (this.throttleSince === null || now - this.throttleLast > THROTTLE_GAP_MS) this.throttleSince = now;
      this.throttleLast = now;
      this.throttleTitle = hit.title;
      if (!this.throttleNotified && now - this.throttleSince >= THROTTLE_MIN_MS) {
        this.throttleNotified = true;
        const secs = Math.round((now - this.throttleSince) / 1000);
        const who = this.culprit(hit.part);
        this.post('throttle', hit.title, `Trwa już ${secs} s. ${hit.detail}`, who);
      }
    } else if (this.throttleNotified && now - this.throttleLast > THROTTLE_REARM_MS) {
      // Po minucie spokoju kolejne dławienie znowu da powiadomienie.
      this.throttleNotified = false;
      this.throttleSince = null;
    }
  }

  private async pollEvents() {
    const from = this.since;
    const iso = new Date(from).toISOString();
    const q =
      `*[System[TimeCreated[@SystemTime>'${iso}'] and (` +
      "Provider[@Name='Microsoft-Windows-WHEA-Logger']" +
      " or (Provider[@Name='Display'] and EventID=4101)" +
      " or (Provider[@Name='nvlddmkm'] and EventID=153)" +
      " or (Provider[@Name='amdkmdag'] and EventID=4101)" +
      ')]]';
    const events = parseEventXml(await wevt('System', q), 'System').filter((e) => Number.isFinite(e.time) && e.time > from);
    if (events.length) this.since = Math.max(...events.map((e) => e.time));

    const whea = events.filter((e) => /WHEA/i.test(e.provider));
    const tdr = events.filter((e) => !/WHEA/i.test(e.provider));
    if (whea.length) {
      const fatal = whea.some((e) => e.level <= 2);
      const storage = whea.some((e) => /STORPORT|disk|stor/i.test(JSON.stringify(e.data)));
      this.post(
        'whea',
        fatal ? 'błąd sprzętowy (WHEA)' : 'skorygowany błąd sprzętowy (WHEA)',
        `${whea.length > 1 ? `${whea.length} nowe zdarzenia. ` : ''}${
          storage ? 'Dotyczy kontrolera dysku — sprawdź zakładkę Dyski.' : 'Procesor, pamięć albo magistrala PCIe zgłosiły błąd. Szczegóły w zakładce Diagnostyka.'
        }`,
      );
    }
    if (tdr.length)
      this.post(
        'tdr',
        'reset sterownika karty graficznej',
        `${tdr.length > 1 ? `${tdr.length}× ` : ''}Sterownik GPU przestał odpowiadać i został zrestartowany (TDR). Ekran mógł na chwilę zgasnąć. Szczegóły w zakładce Diagnostyka.`,
      );
  }

  private save() {
    try {
      fs.writeFileSync(this.file, JSON.stringify(this.log));
    } catch {
      /* nic */
    }
  }
}
