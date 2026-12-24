import { bugcheckInfo } from './bugchecks';
import type { CrashItem, CrashKind, DayCell, DiagCategory, DiagReport, DumpConfig, Finding, RawEvent, Sev, SystemInfo, TimelineItem } from './diag';
import { DiskMap, type DiskMapInput } from './disk-map';
import { judgeDisk } from './disks';
import type { Disk } from './protocol';
import type { IncidentSummary } from './types';

/*
  Wnioski z dzienników Windows (czysta logika, bez I/O — działa w procesie głównym).
  Zasada: mówić, co się stało i co z tym zrobić, prostym językiem; nie straszyć zdarzeniami informacyjnymi.
*/

const MIN = 60_000;
const DAY = 86_400_000;

// ---------- WHEA ----------

const hexBytes = (hex: string) => {
  const b = new Uint8Array(Math.floor(hex.length / 2));
  for (let i = 0; i < b.length; i++) b[i] = parseInt(hex.substr(i * 2, 2), 16);
  return b;
};

function guidAt(b: Uint8Array, o: number): string {
  const h = (i: number) => b[o + i].toString(16).padStart(2, '0');
  const d1 = [3, 2, 1, 0].map(h).join('');
  const d2 = [5, 4].map(h).join('');
  const d3 = [7, 6].map(h).join('');
  const d4 = [8, 9].map(h).join('');
  const d5 = [10, 11, 12, 13, 14, 15].map(h).join('');
  return `${d1}-${d2}-${d3}-${d4}-${d5}`.toLowerCase();
}

const SECTION: Record<string, 'cpu' | 'memory' | 'pcie' | 'firmware'> = {
  '9876ccad-47b4-4bdb-b65e-16f193c4f3db': 'cpu',
  'dc3ea0b0-a144-4797-b95b-53fa242b6e1d': 'cpu',
  'a5bc1114-6f64-4ede-b863-3e83ed7c83b1': 'memory',
  'd995e954-bbc1-430f-ad91-b44dcb3c6f35': 'pcie',
  'c5753963-3b84-4095-bf78-eddad3f9c9dd': 'pcie',
  'eb5e4685-ca66-4769-b6a2-26068b001326': 'pcie',
  '81212a96-09ed-4996-9471-8d729c8e69ed': 'firmware',
};

export interface WheaInfo {
  kind: 'storage' | 'cpu' | 'memory' | 'pcie' | 'firmware' | 'info' | 'other';
  /** 0 naprawialny, 1 krytyczny, 2 skorygowany, 3 informacyjny */
  severity: number | null;
  device: string | null;
}

export function classifyWhea(e: RawEvent): WheaInfo {
  const raw = e.data.RawData;
  if (!raw || raw.length < 256 || !raw.startsWith('43504552')) {
    // Starsze/inne formaty: komponent z nazwanych pól
    const t = `${e.data.ErrorSource ?? ''} ${e.data.ErrorType ?? ''}`;
    return { kind: /Machine Check|Processor|Cache/i.test(t) ? 'cpu' : /PCI/i.test(t) ? 'pcie' : /Memory/i.test(t) ? 'memory' : 'other', severity: null, device: e.data.PrimaryDeviceName ?? null };
  }
  const b = hexBytes(raw);
  const view = new DataView(b.buffer);
  const sections = view.getUint16(10, true);
  const severity = view.getUint32(12, true);
  const ascii = String.fromCharCode(...b.map((x) => (x >= 0x20 && x < 0x7f ? x : 0x0a)));
  if (ascii.includes('STORPORT')) {
    // Rekord sterownika pamięci masowej: dostawca i model dysku jako tekst ASCII za nagłówkiem.
    const parts = ascii
      .slice(ascii.indexOf('STORPORT'))
      .split('\n')
      .map((s) => s.trim())
      .filter((s) => s.length >= 3 && /^[\w\- .]+$/.test(s) && s !== 'STORPORT');
    const device = parts.slice(0, 2).join(' ').trim() || null;
    return { kind: 'storage', severity, device };
  }
  if (severity === 3) return { kind: 'info', severity, device: null };
  for (let s = 0; s < sections; s++) {
    const o = 128 + 72 * s;
    if (o + 32 > b.length) break;
    const k = SECTION[guidAt(b, o + 16)];
    if (k) return { kind: k, severity, device: null };
  }
  return { kind: 'other', severity, device: null };
}

// ---------- zdarzenia → kategorie ----------

interface Classified {
  category: DiagCategory;
  severity: Sev;
  title: string;
  detail: string;
  code: string | null;
  device: string | null;
  gone?: boolean;
  /** Klucz agregacji (zdarzenia masowe łączymy per dzień). */
  agg: string | null;
}

const driveFrom = (s: string | undefined) => {
  const m = /Harddisk(\d+)/i.exec(s ?? '');
  return m ? Number(m[1]) : null;
};

export function diskName(n: number | null, disks: Disk[] | null): string {
  if (n === null) return 'dysk';
  const d = disks?.find((x) => x.driveNumber === n);
  return d ? d.name : `dysk nr ${n}`;
}

function classify(e: RawEvent, disks: Disk[] | null, map: DiskMap): Classified | null {
  const p = e.provider;
  if (e.log === 'Application') {
    const name = e.data.EventName ?? e.unnamed[2] ?? '';
    const p1 = e.data.P1 ?? e.unnamed[5] ?? '';
    const info = bugcheckInfo(/^[0-9a-f]+$/i.test(p1) ? '0x' + p1 : p1);
    if (/BlueScreen/i.test(name)) return { category: 'bsod', severity: 'crit', title: `Niebieski ekran: ${info?.name ?? p1}`, detail: info?.plain ?? '', code: info?.code ?? null, device: null, agg: null };
    if (!info) return null;
    const live193 = info.code === '0x00000193';
    return {
      category: live193 ? 'livedump' : 'gpu',
      severity: live193 ? 'info' : 'warn',
      title: live193 ? 'Zrzut diagnostyczny grafiki (0x193)' : `${info.name} — karta graficzna przestała odpowiadać`,
      detail: info.plain,
      code: info.code,
      device: null,
      agg: `lke-${info.code}`,
    };
  }
  if (/Kernel-Power/.test(p) && e.id === 41) return null; // osobno jako awaria
  if (/Kernel-General/.test(p)) return null;
  if (p === 'EventLog' && e.id === 6008) return null; // łączone z KP41
  if (/WER-SystemErrorReporting/.test(p) && e.id === 1001) {
    const code = /^(0x[0-9a-f]+)/i.exec(e.unnamed[0] ?? e.data.param1 ?? '')?.[1] ?? null;
    const info = bugcheckInfo(code);
    return { category: 'bsod', severity: 'crit', title: `Niebieski ekran: ${info?.name ?? code ?? 'nieznany kod'}`, detail: info?.plain ?? '', code: info?.code ?? code, device: null, agg: null };
  }
  if (/WHEA-Logger/.test(p)) {
    const w = classifyWhea(e);
    if (w.kind === 'info') return { category: 'whea', severity: 'info', title: 'Informacja sprzętowa WHEA', detail: 'Zdarzenie informacyjne platformy — zwykle niegroźne.', code: null, device: null, agg: 'whea-info' };
    if (w.kind === 'storage') {
      const d = w.device ? map.byName(w.device) : null;
      return { category: 'disk', severity: 'crit', title: `Błąd sprzętowy dysku${d ? `: ${d.name}` : ''}`, detail: 'Sterownik dysku zgłosił błąd sprzętowy do Windows (WHEA).', code: null, device: d?.name ?? null, gone: d?.gone, agg: null };
    }
    const label = { cpu: 'procesora', memory: 'pamięci RAM', pcie: 'magistrali PCIe', firmware: 'firmware', other: 'sprzętu' }[w.kind];
    const corrected = w.severity === 2;
    return {
      category: 'whea',
      severity: corrected ? 'warn' : 'crit',
      title: `${corrected ? 'Skorygowany' : 'Krytyczny'} błąd ${label} (WHEA)`,
      detail: corrected ? 'Sprzęt wykrył i naprawił błąd. Pojedyncze nie szkodzą, ale powtarzające się oznaczają niestabilność.' : 'Sprzęt zgłosił błąd, którego nie dało się naprawić.',
      code: null,
      device: w.device,
      agg: corrected ? `whea-${w.kind}` : null,
    };
  }
  if (p === 'disk') {
    const n = driveFrom(e.unnamed[0] ?? e.data.DeviceName);
    const at = n === null ? null : map.at(n, e.time);
    // Dziennik jest, ale nie zna tego numeru z tamtej chwili: nie zgadujemy, do którego dysku należy błąd.
    const name = at?.name ?? (map.known && n !== null ? `dysk nr ${n}` : diskName(n, disks));
    const kinds: Record<number, [Sev, string, string]> = {
      7: ['crit', 'Uszkodzony blok', 'Dysk nie zdołał odczytać lub zapisać fragmentu powierzchni.'],
      11: ['crit', 'Błąd kontrolera dysku', 'Kontroler zgłosił błąd komunikacji z dyskiem.'],
      51: ['warn', 'Błąd podczas stronicowania', 'Operacja na dysku nie powiodła się przy pierwszej próbie.'],
      153: ['warn', 'Operacja dysku ponowiona', 'Dysk nie odpowiedział na czas i Windows musiał ponowić operację.'],
    };
    const [sev, t, d] = kinds[e.id] ?? ['warn', `Zdarzenie dysku ${e.id}`, ''];
    return { category: 'disk', severity: sev, title: `${t}: ${name}`, detail: d, code: null, device: name, gone: at?.gone, agg: `disk-${e.id}-${n}-${name}` };
  }
  if (/storahci|stornvme|iaStor/i.test(p))
    return { category: 'disk', severity: 'warn', title: 'Reset kontrolera dysku', detail: 'Dysk przestał odpowiadać i sterownik musiał zresetować połączenie. W tym czasie komputer może „przycinać się” lub zawiesić.', code: null, device: null, agg: `ctrl-${e.id}` };
  if (/Ntfs/i.test(p) && e.id === 55) {
    const volume = e.data.DriveName ?? e.unnamed[1] ?? null;
    return { category: 'disk', severity: 'crit', title: 'Uszkodzenie systemu plików', detail: `Windows wykrył uszkodzoną strukturę plików${volume ? ` na ${volume}` : ''}.`, code: null, device: volume, gone: map.volumeGone(volume), agg: null };
  }
  if (p === 'Display' && e.id === 4101)
    return { category: 'gpu', severity: 'warn', title: 'Sterownik karty graficznej przestał odpowiadać', detail: 'Windows zresetował sterownik karty (ekran mógł mrugnąć lub zgasnąć).', code: null, device: null, agg: 'tdr-4101' };
  if (/nvlddmkm|amdkmdag|amdwddmg|igfx/i.test(p))
    return {
      category: 'gpu',
      severity: 'warn',
      title: `Błąd sterownika karty graficznej (${p} ${e.id})`,
      detail: e.id === 153 && /nvlddmkm/.test(p) ? 'Sterownik NVIDIA zgłosił błąd i zresetował kartę (TDR).' : 'Sterownik karty graficznej zgłosił błąd.',
      code: null,
      device: null,
      agg: `gpu-${p}-${e.id}`,
    };
  return null;
}

// ---------- awarie (Kernel-Power 41) ----------

export interface CrashCandidate {
  event: RawEvent;
  bootStart: number;
}

export function crashCandidates(events: RawEvent[]): CrashCandidate[] {
  const starts = events
    .filter((e) => /Kernel-General/.test(e.provider) && e.id === 12)
    .map((e) => Date.parse(e.data.StartTime ?? '') || e.time)
    .sort((a, b) => a - b);
  return events
    .filter((e) => /Kernel-Power/.test(e.provider) && e.id === 41)
    .map((event) => {
      const before = starts.filter((s) => s <= event.time);
      return { event, bootStart: before.length ? before[before.length - 1] : event.time - MIN };
    });
}

const fileTime = (v: string | undefined) => {
  if (!v || v === '0') return null;
  try {
    const n = BigInt(v);
    const ms = Number(n / 10_000n - 11_644_473_600_000n);
    return ms > 0 ? ms : null;
  } catch {
    return null;
  }
};

function describeCrash(c: CrashCandidate, lastAlive: number | null): Omit<CrashItem, 'before' | 'recorderIncidentId'> {
  const d = c.event.data;
  const code = Number(d.BugcheckCode ?? 0);
  const buttonAt = fileTime(d.PowerButtonTimestamp);
  let kind: CrashKind;
  let title: string;
  let explanation: string;
  let bugcheck: string | null = null;
  if (code) {
    kind = 'bsod';
    const info = bugcheckInfo(code);
    bugcheck = info?.code ?? null;
    title = `Niebieski ekran: ${info?.name ?? bugcheck}`;
    explanation = info?.plain ?? '';
  } else if (buttonAt) {
    kind = 'freeze';
    title = 'Zawieszenie — wyłączony przyciskiem';
    explanation = 'Komputer przestał reagować i został wyłączony przytrzymaniem przycisku zasilania. Windows nie zdążył zapisać żadnego błędu.';
  } else if (d.SleepInProgress && d.SleepInProgress !== '0' && d.SleepInProgress !== 'false') {
    kind = 'sleep';
    title = 'Awaria podczas usypiania lub wybudzania';
    explanation = 'Komputer padł w trakcie przechodzenia w uśpienie albo wybudzania. Częsta przyczyna: sterownik urządzenia lub szybkie uruchamianie.';
  } else {
    kind = 'power';
    title = 'Nagłe wyłączenie lub restart';
    explanation =
      'System zgasł bez niebieskiego ekranu i bez przycisku zasilania — tak, jakby nagle zabrakło prądu. Typowe przyczyny: zasilacz, przegrzanie, niestabilne podkręcenie, wciśnięty reset lub zanik prądu.';
    const gapMin = lastAlive ? Math.round((c.bootStart - lastAlive) / MIN) : 0;
    if (gapMin >= 5)
      explanation += ` Ostatni ślad pracy systemu był ${gapMin} min przed restartem — komputer mógł wcześniej wisieć i zostać zresetowany przyciskiem reset.`;
  }
  return { id: `crash-${c.event.time}`, bootAt: c.event.time, lastAliveAt: lastAlive, buttonAt, kind, bugcheck, title, explanation };
}

// ---------- raport ----------

const dayKey = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const sevRank = (s: Sev | null) => (s === 'crit' ? 3 : s === 'warn' ? 2 : s === 'info' ? 1 : 0);
const maxSev = (a: Sev | null, b: Sev | null) => (sevRank(b) > sevRank(a) ? b : a);

export function buildReport(input: {
  days: number;
  events: RawEvent[];
  crashes: { candidate: CrashCandidate; lastAlive: number | null }[];
  disks: Disk[] | null;
  incidents: IncidentSummary[];
  system: SystemInfo;
  dumpConfig: DumpConfig;
  diskMap: DiskMapInput;
  /** pomiń wszystko sprzed tej chwili („Wyczyść”) */
  since?: number | null;
}): DiagReport {
  const { disks } = input;
  const since = input.since ?? null;
  const events = since ? input.events.filter((e) => e.time >= since) : input.events;
  const map = new DiskMap(input.diskMap);
  const now = Date.now();

  // Oś czasu z agregacją zdarzeń masowych (dzień + klucz).
  const timeline: TimelineItem[] = [];
  const aggIndex = new Map<string, TimelineItem>();
  for (const e of events) {
    const c = classify(e, disks, map);
    if (!c) continue;
    if (c.agg) {
      const key = `${dayKey(e.time)}|${c.agg}`;
      const ex = aggIndex.get(key);
      if (ex) {
        ex.count++;
        ex.time = Math.max(ex.time, e.time);
        continue;
      }
      const item: TimelineItem = { id: `${key}`, time: e.time, category: c.category, severity: c.severity, title: c.title, detail: c.detail, count: 1, code: c.code, device: c.device, gone: c.gone };
      aggIndex.set(key, item);
      timeline.push(item);
    } else {
      timeline.push({ id: `${e.provider}-${e.id}-${e.time}`, time: e.time, category: c.category, severity: c.severity, title: c.title, detail: c.detail, count: 1, code: c.code, device: c.device, gone: c.gone });
    }
  }

  // Awarie + co działo się 30 min wcześniej + powiązanie z czarną skrzynką.
  const crashes: CrashItem[] = input.crashes.filter((c) => !since || c.candidate.event.time >= since).map(({ candidate, lastAlive }) => {
    const base = describeCrash(candidate, lastAlive);
    const end = base.buttonAt ?? lastAlive ?? candidate.bootStart;
    const from = end - 30 * MIN;
    const before = { gpu: 0, disk: 0, whea: 0, livedump: 0, diskGone: 0 };
    for (const t of timeline) {
      if (t.time < from || t.time > end + MIN) continue;
      if (t.category === 'gpu') before.gpu += t.count;
      if (t.category === 'disk') before.disk += t.count;
      if (t.category === 'disk' && t.gone) before.diskGone += t.count;
      if (t.category === 'whea' && t.severity !== 'info') before.whea += t.count;
      if (t.category === 'livedump') before.livedump += t.count;
    }
    const inc = input.incidents.find((i) => i.kind === 'crash' && Math.abs(i.lastSampleAt - end) < 15 * MIN);
    return { ...base, before, recorderIncidentId: inc?.id ?? null };
  });
  for (const c of crashes) {
    timeline.push({
      id: c.id,
      time: c.buttonAt ?? c.lastAliveAt ?? c.bootAt,
      category: c.kind === 'bsod' ? 'bsod' : 'crash',
      severity: 'crit',
      title: c.title,
      detail: c.explanation,
      count: 1,
      code: c.bugcheck,
      device: null,
    });
  }
  timeline.sort((a, b) => b.time - a.time);

  const counts: Record<DiagCategory, number> = { crash: 0, bsod: 0, gpu: 0, disk: 0, whea: 0, livedump: 0 };
  for (const t of timeline) if (t.severity !== 'info' || t.category === 'livedump') counts[t.category] += t.count;

  // Kalendarz dni (od najstarszego).
  const perDay: DayCell[] = [];
  const byDay = new Map<string, DayCell>();
  for (let i = input.days - 1; i >= 0; i--) {
    const cell: DayCell = { day: dayKey(now - i * DAY), worst: null, counts: {} };
    byDay.set(cell.day, cell);
    perDay.push(cell);
  }
  for (const t of timeline) {
    const cell = byDay.get(dayKey(t.time));
    if (!cell) continue;
    cell.worst = maxSev(cell.worst, t.severity);
    cell.counts[t.category] = (cell.counts[t.category] ?? 0) + t.count;
  }

  return {
    generatedAt: now,
    days: input.days,
    since,
    system: input.system,
    dumpConfig: input.dumpConfig,
    crashes: crashes.sort((a, b) => b.bootAt - a.bootAt),
    timeline,
    findings: findings({ timeline, crashes, disks, map, system: input.system, dumpConfig: input.dumpConfig }),
    counts,
    perDay,
  };
}

// ---------- wnioski ----------

function findings(x: { timeline: TimelineItem[]; crashes: CrashItem[]; disks: Disk[] | null; map: DiskMap; system: SystemInfo; dumpConfig: DumpConfig }): Finding[] {
  const out: Finding[] = [];
  const { timeline, crashes, disks } = x;
  const sum = (pred: (t: TimelineItem) => boolean) => timeline.filter(pred).reduce((a, t) => a + t.count, 0);
  const last = (pred: (t: TimelineItem) => boolean) => timeline.find(pred)?.time ?? null;
  const date = (t: number | null) => (t ? new Date(t).toLocaleDateString('pl-PL', { day: 'numeric', month: 'long' }) : '');

  // 1. Dyski — po urządzeniu (zdarzenia + SMART).
  const diskDevices = new Set(timeline.filter((t) => t.category === 'disk' && t.device).map((t) => t.device!));
  for (const d of disks ?? []) {
    const r = x.map.byName(d.name);
    if (judgeDisk(d).health === 'bad' && !r.gone) diskDevices.add(r.name);
  }
  for (const dev of diskDevices) {
    const match = (t: TimelineItem) => t.category === 'disk' && t.device === dev;
    const bad = sum((t) => match(t) && t.title.startsWith('Uszkodzony blok'));
    const retried = sum((t) => match(t) && /ponowiona|stronicowania/.test(t.title));
    const whea = sum((t) => match(t) && t.title.startsWith('Błąd sprzętowy dysku'));
    const smart = disks?.find((d) => d.name === dev || dev.includes(d.name) || d.name.includes(dev.replace(/^WDC\s+/, '')));
    const parts: string[] = [];
    if (bad) parts.push(`${bad.toLocaleString('pl-PL')}× uszkodzony blok`);
    if (retried) parts.push(`${retried.toLocaleString('pl-PL')}× ponowiona operacja`);
    if (whea) parts.push(`${whea}× błąd sprzętowy zgłoszony do WHEA`);
    const seen = sum(match);
    if (parts.length && timeline.filter(match).every((t) => t.gone)) {
      // Odłączony dysk nie jest już problemem — zostaje sama informacja, skąd wzięły się dawne błędy.
      out.push({
        id: `disk-${dev}`,
        level: 'info',
        part: 'disk',
        title: `Dysk ${dev} jest odłączony`,
        body: `Miał błędy (${parts.join(', ')}), ostatnio ${date(last(match))}. Nie ma go już w komputerze, więc nie wymaga działania.`,
        actions: [],
      });
      continue;
    }
    if (smart?.pending) parts.push(`${smart.pending} niestabilnych sektorów (SMART)`);
    if (smart?.reallocated) parts.push(`${smart.reallocated} przeniesionych sektorów (SMART)`);
    if (!parts.length) continue;
    const severe = bad > 0 || whea > 0 || (smart && judgeDisk(smart).health === 'bad');
    out.push({
      id: `disk-${dev}`,
      level: severe ? 'crit' : 'warn',
      part: 'disk',
      title: severe ? `${/^dysk/.test(dev) && !smart ? dev.replace('dysk', 'Dysk') : `Dysk ${smart?.name ?? dev}`} jest uszkodzony` : `Błędy dysku ${smart?.name ?? dev}`,
      body:
        (seen ? `W ciągu ostatnich ${diskDays(timeline, match)} dni: ${parts.join(', ')}. Ostatnio ${date(last(match))}. ` : `Stan dysku: ${parts.join(', ')}. `) +
        'Uszkodzony dysk potrafi zawiesić cały komputer — Windows czeka na odpowiedź dysku nawet kilkadziesiąt sekund, a obraz i dźwięk stają.',
      actions: [
        'Skopiuj ważne pliki z tego dysku na inny nośnik.',
        'Wymień dysk (np. na SSD SATA lub NVMe) — uszkodzone sektory zwykle tylko przybywają.',
        'Najszybszy test: odłącz ten dysk (kabel danych i zasilania) na kilka dni i sprawdź, czy zawieszenia ustaną.',
        'Jeśli w SMART rosną też błędy CRC — wymień kabel SATA albo zmień port.',
      ],
    });
  }

  // 2. Zawieszenia / nagłe wyłączenia / BSOD.
  const freezes = crashes.filter((c) => c.kind === 'freeze');
  if (freezes.length) {
    const withDisk = freezes.filter((c) => c.before.disk > 0).length;
    const withGpu = freezes.filter((c) => c.before.gpu > 0 || c.before.livedump > 0).length;
    const hints: string[] = [];
    const diskGone = withDisk > 0 && freezes.every((c) => c.before.disk === (c.before.diskGone ?? 0));
    if (withDisk) hints.push(`przed ${withDisk} z nich były błędy dysku${diskGone ? ' (już odłączonego)' : ''}`);
    if (withGpu) hints.push(`przed ${withGpu} — błędy karty graficznej`);
    out.push({
      id: 'freezes',
      level: freezes.length >= 3 ? 'crit' : 'warn',
      part: withDisk >= withGpu && withDisk ? 'disk' : withGpu ? 'gpu' : 'system',
      title: `Komputer zawiesza się (${freezes.length}×)`,
      body:
        `${freezes.length}× komputer przestał reagować i trzeba go było wyłączyć przyciskiem (ostatnio ${date(freezes[0].buttonAt ?? freezes[0].bootAt)}). ` +
        (hints.length ? `W ciągu 30 minut ${hints.join(', ')}. ` : 'Bezpośrednio przed zawieszeniami system nie zapisał błędów. ') +
        'Zawieszenia bez niebieskiego ekranu najczęściej powodują: uszkodzony dysk, sterownik karty graficznej, niestabilny RAM (XMP) lub procesor.',
      actions: [
        'Przy następnym zawieszeniu poczekaj 1–2 minuty przed wyłączeniem — czasem Windows zdąży zapisać niebieski ekran z kodem.',
        'Czarna skrzynka SantanaPC zapisze teraz temperatury i obciążenie z 2 minut przed zawieszeniem.',
      ],
    });
  }
  const power = crashes.filter((c) => c.kind === 'power');
  if (power.length)
    out.push({
      id: 'power',
      level: power.length >= 2 ? 'crit' : 'warn',
      part: 'power',
      title: `Nagłe wyłączenia bez śladu (${power.length}×)`,
      body: `${power.length}× komputer zgasł lub zrestartował się w ułamku sekundy — bez niebieskiego ekranu i bez przycisku. Tak zachowuje się sprzęt przy problemie z zasilaniem albo przegrzaniu.`,
      actions: [
        'Sprawdź, czy wyłączenia zdarzają się pod obciążeniem (gry) — wtedy podejrzany jest zasilacz lub temperatura.',
        'Podłącz komputer bezpośrednio do gniazdka (bez listwy / przedłużacza).',
        'Wyłącz podkręcanie procesora i karty (także profile „Game Boost” w BIOS).',
      ],
    });
  const bsods = timeline.filter((t) => t.category === 'bsod' && t.code);
  const byCode = new Map<string, number>();
  for (const b of bsods) byCode.set(b.code!, (byCode.get(b.code!) ?? 0) + 1);
  for (const [code, n] of byCode) {
    const info = bugcheckInfo(code);
    if (!info) continue;
    out.push({
      id: `bsod-${code}`,
      level: 'crit',
      part: info.part === 'driver' || info.part === 'system' ? 'system' : info.part,
      title: `Niebieski ekran ${info.name} (${n}×)`,
      body: `${info.plain} Kod ${info.code}.`,
      actions: [...info.causes.map((c) => `Możliwa przyczyna: ${c}.`), 'Otwórz zrzut pamięci poniżej i uruchom analizę (poziom 2) — wskaże sterownik.'],
    });
  }

  // 3. Karta graficzna.
  const gpu = sum((t) => t.category === 'gpu');
  if (gpu) {
    out.push({
      id: 'gpu',
      level: gpu >= 10 ? 'crit' : 'warn',
      part: 'gpu',
      title: `Sterownik karty graficznej resetował się (${gpu}×)`,
      body: `Karta graficzna ${gpu}× przestała odpowiadać na czas i Windows ją zresetował (ostatnio ${date(last((t) => t.category === 'gpu'))}). Objaw: mrugnięcie lub czarny ekran, wyrzucenie z gry, czasem całkowite zawieszenie.`,
      actions: [
        'Zainstaluj sterownik od nowa „na czysto” (DDU w trybie awaryjnym, potem najnowszy sterownik NVIDIA).',
        'Wyłącz podkręcanie i undervolting karty (MSI Afterburner — przywróć ustawienia domyślne).',
        'Sprawdź, czy przewód zasilania karty jest dociśnięty do końca, bez ostrego zgięcia przy wtyczce.',
        'Obserwuj temperatury karty na Pulpicie podczas gry.',
      ],
    });
  }
  const live = sum((t) => t.category === 'livedump');
  if (live && !gpu)
    out.push({
      id: 'livedump',
      level: 'info',
      part: 'gpu',
      title: `Zrzuty diagnostyczne grafiki (${live}×)`,
      body: 'Windows zapisał zrzuty diagnostyczne podsystemu grafiki (0x193). Same w sobie nie są awarią.',
      actions: [],
    });

  // 4. WHEA procesor / pamięć / PCIe.
  for (const [kind, label, part] of [
    ['procesora', 'procesor', 'cpu'],
    ['pamięci RAM', 'RAM', 'ram'],
    ['magistrali PCIe', 'PCIe', 'system'],
  ] as const) {
    const n = sum((t) => t.category === 'whea' && t.title.includes(kind));
    if (!n) continue;
    out.push({
      id: `whea-${part}`,
      level: 'crit',
      part,
      title: `Błędy sprzętowe: ${label} (${n}×)`,
      body: `Sprzęt zgłosił ${n} błędów ${kind} (WHEA). To oznaka niestabilności sprzętu.`,
      actions:
        part === 'cpu'
          ? ['Zaktualizuj BIOS płyty głównej (nowszy mikrokod).', 'Wyłącz podkręcanie i profile „bez limitów mocy”.', 'Sprawdź temperatury procesora pod obciążeniem.']
          : part === 'ram'
            ? ['Wyłącz XMP/EXPO na próbę.', 'Przetestuj pamięć (np. TestMem5, MemTest86).']
            : ['Sprawdź osadzenie karty graficznej i dysków NVMe.', 'Ustaw w BIOS wersję PCIe na sztywno (np. Gen4) na próbę.'],
    });
  }

  // 5. System plików.
  // Partycje, których już nie ma (np. z wyjętego dysku), pomijamy: nie da się ich naprawić.
  const ntfs = sum((t) => t.title === 'Uszkodzenie systemu plików' && !t.gone);
  if (ntfs)
    out.push({
      id: 'ntfs',
      level: 'warn',
      part: 'disk',
      title: `Uszkodzenia systemu plików (${ntfs}×)`,
      body: 'Windows wykrył uszkodzone struktury plików. Zwykle to skutek uszkodzonego dysku albo twardych wyłączeń.',
      actions: ['Uruchom sprawdzanie dysku: w PowerShell jako administrator „chkdsk X: /scan” (X = litera dysku).'],
    });

  // 6. Mikrokod Intel 13./14. generacji.
  const cpu = x.system.cpu ?? '';
  if (/i[3579]-1[34]\d{3}/i.test(cpu) && x.system.microcode) {
    const mc = parseInt(x.system.microcode, 16);
    out.push(
      mc >= 0x12b
        ? { id: 'microcode', level: 'info', part: 'cpu', title: `Mikrokod procesora aktualny (${x.system.microcode})`, body: 'Procesory Intel 13. i 14. generacji miały wadę (zbyt wysokie napięcia → degradacja). Twój mikrokod zawiera poprawkę.', actions: [] }
        : {
            id: 'microcode',
            level: 'crit',
            part: 'cpu',
            title: `Stary mikrokod procesora (${x.system.microcode})`,
            body: 'Procesory Intel 13. i 14. generacji z mikrokodem starszym niż 0x12B mogą ulegać trwałej degradacji (niestabilność, BSOD 0x124 / 0x101).',
            actions: ['Zaktualizuj BIOS płyty głównej do najnowszej wersji.'],
          },
    );
  }

  // 7. Zrzuty pamięci.
  if (!x.dumpConfig.ok && x.dumpConfig.problems.length)
    out.push({ id: 'dumpcfg', level: 'warn', part: 'system', title: 'Zrzuty pamięci nie są zapisywane', body: x.dumpConfig.problems.join(' '), actions: ['Kliknij „Włącz małe zrzuty pamięci” w sekcji Zrzuty.'] });

  const rank = (f: Finding) => (f.level === 'crit' ? 3 : f.level === 'warn' ? 2 : 1);
  return out.sort((a, b) => rank(b) - rank(a));
}

function diskDays(timeline: TimelineItem[], match: (t: TimelineItem) => boolean) {
  const ts = timeline.filter(match).map((t) => t.time);
  if (!ts.length) return 0;
  return Math.max(1, Math.round((Date.now() - Math.min(...ts)) / DAY));
}
