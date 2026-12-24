import { bugcheckInfo } from './bugchecks';
import type { DiagReport, NearEvent, ScreenInfo, SystemInfo } from './diag';
import { judgeDisk, HEALTH_LABEL } from './disks';
import { gpuDriverLabel } from './drivers';
import type { Disk, DumpAnalysis, DumpFile } from './protocol';
import { genericSanitizer, type Sanitizer } from './sanitize';

/*
  Zanonimizowany raport tekstowy (Markdown) — do wklejenia na forum / wysłania znajomemu.
  Bez: nazwy komputera, nazwy użytkownika, numerów seryjnych, ścieżek z profilem użytkownika.
*/

const dt = (t: number | null | undefined) => (t ? new Date(t).toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'short' }) : '—');

/** Ten sam filtr co paczka .santanapc (shared/sanitize.ts). Bez kontekstu: tylko reguły ogólne. */
export function anonymize(s: string, san: Sanitizer = genericSanitizer()): string {
  return san.text(s);
}

/** Wspólne dla obu raportów: system, procesor, płyta, karta graficzna, RAM. */
function hardwareLines(s: SystemInfo): string[] {
  return [
    `- System: ${s.os ?? '—'}`,
    `- Procesor: ${s.cpu ?? '—'}${s.microcode ? ` (mikrokod ${s.microcode})` : ''}`,
    `- Płyta główna: ${s.board ?? '—'}, BIOS ${s.bios ?? '—'}`,
    ...s.gpus.map((g) => `- Karta graficzna: ${g.name}${g.driver ? `, sterownik ${gpuDriverLabel(g.name, g.driver)}` : ''}`),
    `- RAM: ${s.ram.totalGB ?? '—'} GB${s.ram.speedMTs ? ` @ ${s.ram.speedMTs} MT/s` : ''}${s.ram.modules.length ? ` — ${s.ram.modules.join(', ')}` : ''}`,
  ];
}

/** Parametry błędu P1–P4: z WinDbg, a dla starszych analiz z nagłówka zrzutu. */
export function bugcheckParams(d: DumpFile, a: DumpAnalysis): (string | null)[] {
  return [a.bugcheckP1, a.bugcheckP2, a.bugcheckP3, a.bugcheckP4].map((v, i) => {
    if (v) return v;
    const h = d.params?.[i];
    return h ? `0x${h.replace(/^0x/i, '').replace(/^0+(?=.)/, '')}` : null;
  });
}

const WEEK = 7 * 86_400_000;

const LEVEL: Record<number, string> = { 1: 'Krytyczny', 2: 'Błąd', 3: 'Ostrzeżenie' };

/** Najpierw anonimizacja, potem skracanie: ucięty w połowie login albo nazwa komputera ominęłyby filtr. */
function eventLine(e: NearEvent, san?: Sanitizer): string {
  const msg = anonymize(e.message, san)
    .replace(/S-1-5-21(?:-\d+)+/g, '<SID>')
    .replace(/\s+/g, ' ')
    .trim();
  const short = msg.length > 160 ? `${msg.slice(0, 159).trimEnd()}…` : msg;
  const time = new Date(e.time).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return `- ${time} | ${LEVEL[e.level] ?? `poziom ${e.level}`} | ${e.provider} (ID ${e.id})${e.count > 1 ? ` ×${e.count}` : ''} | ${short || 'brak opisu'}`;
}

function screenText(s: ScreenInfo): string {
  const info = [s.primary && 'główny', s.label.trim(), `skalowanie ${Math.round(s.scale * 100)}%`].filter(Boolean).join(', ');
  return `${s.width}×${s.height}${s.hz ? ` @ ${s.hz} Hz` : ''} (${info})`;
}

/** ERROR_CODE i EXCEPTION_CODE: tylko niepuste, a przy tym samym kodzie tylko dokładniejszy opis. */
function statusLines(a: DumpAnalysis): string[] {
  const hex = (v: string) => (/0x([0-9a-f]+)/i.exec(v) ?? /^([0-9a-f]{8,16})\b/i.exec(v))?.[1].toLowerCase().replace(/^0+/, '') ?? null;
  let { errorCode: err, exceptionCode: exc } = a;
  if (err && exc && hex(err) !== null && hex(err) === hex(exc)) {
    if (err.length > exc.length) exc = null;
    else err = null;
  }
  return [err && `- ERROR_CODE: ${err}`, exc && `- EXCEPTION_CODE: ${exc}`].filter((x): x is string => !!x);
}

export interface AiReportExtra {
  /** null = nie udało się odczytać dziennika */
  events: NearEvent[] | null;
  screens: ScreenInfo[];
}

/** Zwięzły raport o jednym zrzucie, gotowy do wklejenia w czacie AI (zanonimizowany jak pozostałe). */
export function buildAiDumpReport(sys: SystemInfo, d: DumpFile, a: DumpAnalysis, all: DumpFile[], extra: AiReportExtra, san?: Sanitizer, now = Date.now()): string {
  const info = bugcheckInfo(d.code ?? a.bugcheckCode);
  const at = (x: DumpFile) => x.time ?? x.modified;
  const week = all.filter((x) => now - at(x) <= WEEK);
  const same = d.code ? week.filter((x) => x.code === d.code).length : null;
  const byCode = new Map<string, number>();
  for (const x of week) if (x.code && x.code !== d.code) byCode.set(x.code, (byCode.get(x.code) ?? 0) + 1);
  const others = [...byCode].sort((x, y) => y[1] - x[1]).map(([c, n]) => `${n}× ${c}`).join(', ') || 'brak';
  const kind = d.kind === 'livekernel' ? 'LiveDump diagnostyczny (system działał dalej, bez niebieskiego ekranu)' : `BSOD (${d.kind === 'memory' ? 'pełny zrzut pamięci' : 'minidump'})`;
  const p = bugcheckParams(d, a);
  const code = a.bugcheckCode ?? d.code;
  return anonymize(
    [
      'Przeanalizuj poniższy zrzut pamięci z komputera z Windows i odpowiedz po polsku, prostym językiem:',
      '1. Jaka jest najbardziej prawdopodobna przyczyna źródłowa: sprzęt, sterownik czy system Windows? Podaj, jak bardzo jesteś tego pewien i na czym to opierasz.',
      '2. Czy jest powód do obaw? Weź pod uwagę typ zrzutu i to, jak często się powtarza.',
      '3. Podaj konkretne kroki naprawcze, od najprostszego i najbezpieczniejszego.',
      'Moduł wskazany przez WinDbg bywa tylko miejscem wykrycia błędu, a nie jego przyczyną. Jeśli danych jest za mało, napisz, czego brakuje.',
      '',
      '## Sprzęt i system',
      ...hardwareLines(sys),
      ...(extra.screens.length ? [`- Monitory: ${extra.screens.map(screenText).join(', ')}`] : []),
      '',
      '## Kontekst zrzutu',
      `- Plik: ${d.name}`,
      `- Data: ${dt(at(d))}`,
      `- Typ: ${kind}`,
      `- System Uptime: ${a.systemUptime ?? 'brak danych'}`,
      `- Częstotliwość: ${same === null ? 'nieznana (brak kodu w nagłówku)' : `zrzuty z kodem ${d.code} w ostatnich 7 dniach: ${same}`} (inne kody: ${others})`,
      '',
      '## Zdarzenia systemowe (±5 min od zrzutu)',
      ...(extra.events === null
        ? ['- Nie udało się odczytać dziennika zdarzeń.']
        : extra.events.length
          ? extra.events.map((e) => eventLine(e, san))
          : ['- Brak błędów i ostrzeżeń w oknie ±5 min.']),
      '',
      '## Wynik WinDbg (`!analyze -v`)',
      `- BUGCHECK_CODE: ${code ?? '—'}${info ? ` (${info.name})` : ''}`,
      ...p.map((v, i) => `- Arg${i + 1} (BUGCHECK_P${i + 1}): ${v ?? '—'}`),
      ...statusLines(a),
      `- PROCESS_NAME: ${a.processName ?? '—'}`,
      `- MODULE_NAME: ${a.moduleName ?? '—'}`,
      `- IMAGE_NAME: ${a.imageName ?? '—'}${a.imageVersion ? ` (IMAGE_VERSION: ${a.imageVersion})` : ''}`,
      `- SYMBOL_NAME: ${a.symbolName ?? '—'}`,
      `- FAILURE_BUCKET_ID: ${a.failureBucket ?? '—'}`,
      '',
      '## Stos wywołań (`STACK_TEXT`)',
      ...(a.stackText ? ['```', ...a.stackText.split('\n').slice(0, 20), '```'] : ['Brak danych o stosie.']),
    ].join('\n'),
    san,
  );
}

export function buildTextReport(r: DiagReport, disks: Disk[] | null, dumps: DumpFile[], analyses: Record<string, DumpAnalysis>, san?: Sanitizer): string {
  const L: string[] = [];
  L.push(`# Raport stabilności — SantanaPC`);
  L.push(`Wygenerowano: ${dt(r.generatedAt)} · okres: ostatnie ${r.days} dni${r.since ? `, tylko zdarzenia od ${dt(r.since)} (starsze wyczyszczone przez użytkownika)` : ''}`);
  L.push('');
  L.push('## Sprzęt');
  L.push(...hardwareLines(r.system));
  for (const d of disks ?? []) {
    const v = judgeDisk(d);
    L.push(
      `- Dysk: ${d.name} (${d.kind === 'nvme' ? 'NVMe' : d.kind === 'ata' ? 'SATA' : 'inny'}${d.capacityGB ? `, ${d.capacityGB} GB` : ''}) — ${HEALTH_LABEL[v.health]}` +
        (d.lifeRemainingPct !== null ? `, życie ${d.lifeRemainingPct}%` : '') +
        (d.reallocated ? `, reallocated ${d.reallocated}` : '') +
        (d.pending ? `, pending ${d.pending}` : '') +
        (d.uncorrectable ? `, uncorrectable ${d.uncorrectable}` : '') +
        (d.crcErrors ? `, CRC ${d.crcErrors}` : '') +
        (d.mediaErrors ? `, media errors ${d.mediaErrors}` : ''),
    );
  }
  L.push(`- Zrzuty pamięci: ${r.dumpConfig.label}`);
  L.push('');

  L.push('## Wnioski');
  if (!r.findings.length) L.push('Brak problemów.');
  for (const f of r.findings) {
    L.push(`- **[${f.level === 'crit' ? 'KRYTYCZNE' : f.level === 'warn' ? 'UWAGA' : 'info'}] ${f.title}** — ${f.body}`);
  }
  L.push('');

  L.push('## Podsumowanie zdarzeń');
  const c = r.counts;
  L.push(`- Awarie (Kernel-Power 41): ${r.crashes.length} (BSOD: ${r.crashes.filter((x) => x.kind === 'bsod').length}, zawieszenia z przyciskiem: ${r.crashes.filter((x) => x.kind === 'freeze').length}, nagłe wyłączenia: ${r.crashes.filter((x) => x.kind === 'power').length})`);
  L.push(`- Błędy karty graficznej / TDR: ${c.gpu}, zrzuty diagnostyczne grafiki: ${c.livedump}`);
  L.push(`- Błędy dysków: ${c.disk}`);
  L.push(`- Błędy WHEA (procesor / RAM / PCIe): ${c.whea}`);
  L.push('');

  if (r.crashes.length) {
    L.push('## Awarie');
    for (const x of r.crashes) {
      const t = x.buttonAt ?? x.lastAliveAt ?? x.bootAt;
      const b = x.before;
      const near = [b.disk && `dysk ${b.disk}`, b.gpu && `GPU ${b.gpu}`, b.whea && `WHEA ${b.whea}`, b.livedump && `zrzuty grafiki ${b.livedump}`].filter(Boolean).join(', ');
      L.push(`- ${dt(t)} — ${x.title}${x.bugcheck ? ` (${x.bugcheck})` : ''}${near ? ` · 30 min wcześniej: ${near}` : ''}`);
    }
    L.push('');
  }

  if (dumps.length) {
    L.push('## Zrzuty pamięci');
    for (const d of dumps.slice(0, 15)) {
      const info = bugcheckInfo(d.code);
      const a = analyses[d.path];
      L.push(
        `- ${dt(d.time ?? d.modified)} — ${d.kind === 'livekernel' ? 'zrzut diagnostyczny' : 'BSOD'} ${info?.name ?? d.code ?? ''} ${d.code ?? ''}` +
          (a?.ok ? ` · moduł: ${a.imageName ?? a.moduleName ?? '?'}${a.processName ? `, proces: ${a.processName}` : ''}${a.failureBucket ? `, bucket: ${a.failureBucket}` : ''}` : ''),
      );
    }
    L.push('');
  }

  L.push('## Oś czasu (najważniejsze, od najnowszych)');
  for (const t of r.timeline.filter((x) => x.severity !== 'info').slice(0, 40)) {
    L.push(`- ${dt(t.time)} — ${t.title}${t.count > 1 ? ` (${t.count}× tego dnia)` : ''}${t.code ? ` ${t.code}` : ''}`);
  }
  L.push('');
  L.push('_Raport nie zawiera nazwy komputera, nazwy użytkownika ani numerów seryjnych._');
  return anonymize(L.join('\n'), san);
}
