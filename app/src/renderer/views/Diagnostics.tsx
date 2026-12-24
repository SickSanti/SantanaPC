import { useCallback, useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { bugcheckInfo } from '../../shared/bugchecks';
import type { CdbInfo, DayCell, DiagCategory, DiagReport, DumpsResult, Finding, Sev, TimelineItem } from '../../shared/diag';
import type { DumpAnalysis, DumpFile } from '../../shared/protocol';
import { bugcheckParams } from '../../shared/report';
import { useSource } from '../lib/source';

/*
  Diagnostyka: wnioski → kalendarz stabilności → awarie → zrzuty pamięci (poziom 1 i 2) → oś czasu.
*/

const CAT_LABEL: Record<DiagCategory, string> = {
  crash: 'Awarie',
  bsod: 'Niebieskie ekrany',
  gpu: 'Karta graficzna',
  disk: 'Dyski',
  whea: 'Błędy sprzętowe',
  livedump: 'Zrzuty diagnostyczne',
};

const SEV_LABEL: Record<Sev, string> = { crit: 'krytyczne', warn: 'ostrzeżenie', info: 'informacja' };
const dotCls = (s: Sev | null) => (s === 'crit' ? 'crit' : s === 'warn' ? 'warn' : '');
const dt = (t: number | null | undefined) => (t ? new Date(t).toLocaleString('pl-PL', { dateStyle: 'medium', timeStyle: 'short' }) : '—');

export function Diagnostics({
  advanced,
  isAdmin,
  onOpenIncident,
  simple = false,
}: {
  advanced: boolean;
  isAdmin: boolean;
  onOpenIncident: (id: string) => void;
  /** tryb zwykły („Zdrowie i problemy”): tylko wnioski i eksport raportu */
  simple?: boolean;
}) {
  const [report, setReport] = useState<DiagReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [exp, setExp] = useState<{ busy: boolean; msg: string | null; ok: boolean }>({ busy: false, msg: null, ok: true });
  const src = useSource();

  const scan = useCallback(async () => {
    setLoading(true);
    try {
      setReport(await src.diagScan(180));
    } finally {
      setLoading(false);
    }
  }, [src]);
  useEffect(() => {
    void scan();
  }, [scan]);
  const clear = async (on: boolean) => {
    setLoading(true);
    try {
      setReport(await window.santana.diagClear(on));
    } finally {
      setLoading(false);
    }
  };

  const copy = async () => {
    const n = await window.santana.diagCopyReport();
    setCopied(`Skopiowano raport (${n.toLocaleString('pl-PL')} znaków). Wklej go np. na forum — bez nazwy komputera, użytkownika i numerów seryjnych.`);
    setTimeout(() => setCopied(null), 6000);
  };
  const exportPkg = async () => {
    setExp({ busy: true, msg: 'Zbieram dane i anonimizuję (do kilkunastu sekund)…', ok: true });
    const r = await window.santana.packageExport();
    if (r.ok)
      setExp({
        busy: false,
        ok: true,
        msg: `Zapisano: ${r.path} (${r.sizeKB.toLocaleString('pl-PL')} KB).${r.notes.length ? ` Uwagi: ${r.notes.join(' ')}` : ''}`,
      });
    else setExp({ busy: false, ok: r.canceled ?? false, msg: r.canceled ? null : r.error });
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        {!src.readOnly && (
          <>
            <button className="btn" onClick={copy} disabled={!report}>
              Kopiuj zanonimizowany raport
            </button>
            <button className="btn" onClick={exportPkg} disabled={!report || exp.busy}>
              {exp.busy ? 'Eksportuję…' : 'Eksportuj paczkę .santanapc'}
            </button>
            <button className="btn btn-ghost" onClick={scan} disabled={loading}>
              {loading ? 'Analizuję dzienniki…' : 'Skanuj ponownie'}
            </button>
            <button className="btn btn-ghost" onClick={() => clear(true)} disabled={!report || loading} title="Ukrywa dotychczasowe problemy i pokazuje tylko nowe. Dziennik Windows zostaje bez zmian.">
              Wyczyść
            </button>
          </>
        )}
        {report && <span className="num ml-auto text-[12px] text-[var(--text-3)]">ostatnie {report.days} dni · {dt(report.generatedAt)}</span>}
      </div>
      {report?.since && (
        <div className="panel flex flex-wrap items-center gap-3 px-4 py-2.5 text-[13px] text-[var(--text-2)]">
          <span className="min-w-[240px] flex-1">Widać tylko problemy od {dt(report.since)}. Starsze są ukryte.</span>
          {!src.readOnly && (
            <button className="btn btn-ghost" onClick={() => clear(false)} disabled={loading}>
              Pokaż całą historię
            </button>
          )}
        </div>
      )}
      {!src.readOnly && simple && (
        <div className="px-1 text-[13px] leading-relaxed text-[var(--text-2)]">
          Raport i paczka .santanapc są zanonimizowane (bez nazwy komputera, użytkownika i numerów seryjnych). Wyślij je komuś, kto pomoże znaleźć przyczynę awarii.
        </div>
      )}
      {!src.readOnly && !simple && (
        <div className="px-1 text-[12px] leading-relaxed text-[var(--text-3)]">
          Paczka .santanapc to plik dla znajomego, który pomaga ci szukać przyczyny awarii: Stabilność, zrzuty pamięci, zapisy Czarnej skrzynki (z listą procesów), SMART, Konfiguracja,
          Migawki i Sterowniki. Bez nazwy komputera, użytkownika, numerów seryjnych, adresów IP i MAC. Znajomy otworzy ją w SantanaPC w trybie podglądu.
        </div>
      )}
      {copied && <div className="panel px-4 py-2.5 text-[13px] text-[var(--text-2)]">{copied}</div>}
      {exp.msg && <div className={`panel px-4 py-2.5 text-[13px] ${exp.ok ? 'text-[var(--text-2)]' : 'text-[var(--warn)]'}`}>{exp.msg}</div>}

      {!report ? (
        <div className="panel px-5 py-6 text-[14px] text-[var(--text-2)]">Czytam dzienniki Windows z ostatnich 180 dni…</div>
      ) : (
        <>
          {report.since && report.findings.length > 0 && report.findings.every((f) => f.level === 'info') && (
            <div className="panel flex items-center gap-3 px-4 py-3 text-[14px]">
              <span className="dot ok" /> Od wyczyszczenia nie pojawiły się nowe problemy.
            </div>
          )}
          <Findings findings={report.findings} simple={simple} since={report.since ?? null} />
          {!simple && (
            <>
          <Calendar cells={report.perDay} />
          <Crashes report={report} onOpenIncident={onOpenIncident} />
          <Dumps key={report.since ?? 0} isAdmin={isAdmin || src.readOnly} advanced={advanced} report={report} onChanged={scan} />
          <Timeline items={report.timeline} />
            </>
          )}
        </>
      )}
    </div>
  );
}

// ---------- wnioski ----------

function Findings({ findings, simple = false, since }: { findings: Finding[]; simple?: boolean; since: number | null }) {
  if (!findings.length)
    return (
      <div className={`panel flex items-center gap-3 ${simple ? 'px-5 py-4 text-[15px]' : 'px-4 py-3 text-[14px]'}`}>
        <span className="dot ok" /> {since ? 'Od wyczyszczenia nie pojawiły się nowe problemy.' : simple ? 'W ostatnich 180 dniach nie było awarii ani błędów sprzętowych.' : 'Nie znaleziono problemów ze stabilnością.'}
      </div>
    );
  return (
    <section className="flex flex-col gap-2">
      <div className="label">{simple ? (since ? 'Awarie i błędy' : 'Awarie i błędy (ostatnie 180 dni)') : 'Najważniejsze wnioski'}</div>
      {findings.map((f, i) => (
        <motion.div
          key={f.id}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: i * 0.04 }}
          className="panel px-4 py-3"
          style={{ borderColor: f.level === 'crit' ? 'rgb(255 59 79 / 0.38)' : f.level === 'warn' ? 'rgb(245 182 74 / 0.32)' : undefined }}
        >
          <div className="flex items-start gap-3">
            <span className={`dot mt-1.5 ${f.level === 'info' ? 'ok' : f.level}`} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-[15px] font-medium">{f.title}</span>
                {!simple && <span className="num text-[12px] text-[var(--text-3)]">{SEV_LABEL[f.level]}</span>}
              </div>
              <p className="pt-1 text-[13px] leading-relaxed text-[var(--text-2)]">{f.body}</p>
              {f.actions.length > 0 && (
                <ul className="mt-2 flex flex-col gap-1 border-t border-[var(--line)] pt-2">
                  {f.actions.map((a) => (
                    <li key={a} className="flex gap-2 text-[13px] leading-relaxed text-[var(--text)]">
                      <span className="text-[var(--text-3)]">→</span>
                      {a}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </motion.div>
      ))}
    </section>
  );
}

// ---------- kalendarz stabilności ----------

function Calendar({ cells }: { cells: DayCell[] }) {
  const [hover, setHover] = useState<DayCell | null>(null);
  // Kolumny = tygodnie (pon–niedz), wiersze = dni tygodnia.
  const weeks = useMemo(() => {
    const out: (DayCell | null)[][] = [];
    if (!cells.length) return out;
    const first = new Date(cells[0].day + 'T12:00:00');
    const pad = (first.getDay() + 6) % 7;
    const all: (DayCell | null)[] = [...Array(pad).fill(null), ...cells];
    for (let i = 0; i < all.length; i += 7) out.push(all.slice(i, i + 7));
    return out;
  }, [cells]);
  const color = (c: DayCell | null) =>
    !c ? 'transparent' : c.worst === 'crit' ? 'var(--crit)' : c.worst === 'warn' ? 'var(--warn)' : c.worst === 'info' ? 'rgb(140 200 242 / 0.35)' : 'rgb(255 255 255 / 0.06)';
  const desc = (c: DayCell) => {
    const parts = Object.entries(c.counts).map(([k, v]) => `${CAT_LABEL[k as DiagCategory]}: ${v}`);
    return `${new Date(c.day + 'T12:00:00').toLocaleDateString('pl-PL', { weekday: 'short', day: 'numeric', month: 'long' })} — ${parts.length ? parts.join(', ') : 'bez zdarzeń'}`;
  };

  return (
    <section className="panel px-4 py-3.5">
      <div className="flex items-baseline justify-between gap-3 pb-3">
        <span className="label">Kalendarz stabilności</span>
        <div className="flex items-center gap-3 text-[12px] text-[var(--text-3)]">
          {[
            ['rgb(255 255 255 / 0.06)', 'spokojnie'],
            ['rgb(140 200 242 / 0.35)', 'informacje'],
            ['var(--warn)', 'ostrzeżenia'],
            ['var(--crit)', 'błędy krytyczne'],
          ].map(([c, l]) => (
            <span key={l} className="flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-[3px]" style={{ background: c }} />
              {l}
            </span>
          ))}
        </div>
      </div>
      <div className="flex gap-[3px] overflow-x-auto pb-1" onPointerLeave={() => setHover(null)}>
        {weeks.map((w, i) => (
          <div key={i} className="flex flex-col gap-[3px]">
            {w.map((c, j) => (
              <div
                key={j}
                onPointerEnter={() => c && setHover(c)}
                className="h-[13px] w-[13px] rounded-[3px] transition-transform hover:scale-125"
                style={{ background: color(c), outline: hover && c && hover.day === c.day ? '1px solid var(--text)' : undefined }}
                aria-label={c ? desc(c) : undefined}
              />
            ))}
          </div>
        ))}
      </div>
      <div className="num h-5 pt-2 text-[12px] text-[var(--text-2)]">{hover ? desc(hover) : 'Najedź na dzień, żeby zobaczyć szczegóły.'}</div>
    </section>
  );
}

// ---------- awarie ----------

function Crashes({ report, onOpenIncident }: { report: DiagReport; onOpenIncident: (id: string) => void }) {
  if (!report.crashes.length) return null;
  return (
    <section className="panel">
      <div className="label px-4 pt-3.5 pb-2">Awarie systemu ({report.crashes.length})</div>
      {report.crashes.map((c) => {
        const t = c.buttonAt ?? c.lastAliveAt ?? c.bootAt;
        const b = c.before;
        const chips = [
          b.disk ? `${b.disk}× błąd dysku` : null,
          b.gpu ? `${b.gpu}× błąd karty graficznej` : null,
          b.whea ? `${b.whea}× WHEA` : null,
          b.livedump ? `${b.livedump}× zrzut grafiki` : null,
        ].filter(Boolean) as string[];
        return (
          <div key={c.id} className="flex items-start gap-3 border-t border-[var(--line)] px-4 py-3">
            <span className="dot crit mt-1.5" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-3">
                <span className="text-[14px] font-medium">{c.title}</span>
                <span className="num text-[12px] text-[var(--text-3)]">{dt(t)}</span>
                {c.bugcheck && <span className="num text-[12px] text-[var(--crit)]">{c.bugcheck}</span>}
              </div>
              <p className="pt-1 text-[13px] leading-relaxed text-[var(--text-2)]">{c.explanation}</p>
              <div className="flex flex-wrap items-center gap-1.5 pt-2">
                <span className="text-[12px] text-[var(--text-3)]">30 min wcześniej:</span>
                {chips.length ? chips.map((x) => <span key={x} className="pill h-5 px-2 text-[12px]">{x}</span>) : <span className="text-[12px] text-[var(--text-3)]">brak błędów w dziennikach</span>}
                {c.recorderIncidentId && (
                  <button className="btn h-6 px-2 text-[12px]" onClick={() => onOpenIncident(c.recorderIncidentId!)}>
                    Czarna skrzynka →
                  </button>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </section>
  );
}

// ---------- zrzuty ----------

/** Silnik analizy na żądanie: WinDbg przez winget, na koncie użytkownika. Gdy się nie uda — Microsoft Store. */
function InstallWinDbg({ onDone }: { onDone: (c: CdbInfo) => void }) {
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [secs, setSecs] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const busy = startedAt !== null;

  useEffect(() => {
    if (startedAt === null) return;
    const t = setInterval(() => setSecs(Math.round((Date.now() - startedAt) / 1000)), 1000);
    return () => clearInterval(t);
  }, [startedAt]);

  const run = async () => {
    setSecs(0);
    setStartedAt(Date.now());
    setError(null);
    try {
      const r = await window.santana.diagInstallWinDbg();
      if (r.cdb.path) onDone(r.cdb);
      else setError(r.message);
    } finally {
      setStartedAt(null);
    }
  };
  const refresh = async () => {
    const c = await window.santana.diagCdb();
    if (c.path) onDone(c);
    else setError('Nadal nie widzę silnika analizy. Poczekaj, aż Microsoft Store skończy instalację, i odśwież ponownie.');
  };

  return (
    <div className="flex flex-col gap-2 border-t border-[var(--line)] px-4 py-3 text-[13px] leading-relaxed text-[var(--text-2)]">
      <div className="flex flex-wrap items-center gap-3">
        <span className="min-w-[240px] flex-1">Do analizy poziomu 2 potrzebny jest darmowy WinDbg od Microsoftu.</span>
        <button className="btn" disabled={busy} onClick={run}>
          {busy ? `Instaluję… ${secs} s` : 'Zainstaluj silnik analizy (WinDbg)'}
        </button>
      </div>
      {busy && (
        <div role="progressbar" aria-label="Instalacja silnika analizy" className="h-1 overflow-hidden rounded-full bg-[var(--line)]">
          <motion.div className="h-full w-1/4 rounded-full bg-[var(--text-2)]" animate={{ x: ['-100%', '400%'] }} transition={{ duration: 1.6, repeat: Infinity, ease: 'easeInOut' }} />
        </div>
      )}
      {error && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-[240px] flex-1">
            <span className="block text-[var(--warn)]">{error}</span>
            Możesz też zainstalować WinDbg ze sklepu Microsoft Store, a potem wrócić tutaj i kliknąć „Odśwież”.
          </span>
          <button className="btn" onClick={() => window.santana.openExternal('windbg-store')}>
            Otwórz Microsoft Store
          </button>
          <button className="btn btn-ghost" onClick={refresh}>
            Odśwież
          </button>
        </div>
      )}
    </div>
  );
}

function Dumps({ isAdmin, advanced, report, onChanged }: { isAdmin: boolean; advanced: boolean; report: DiagReport; onChanged: () => void }) {
  const [res, setRes] = useState<DumpsResult | null>(null);
  const [cdb, setCdb] = useState<CdbInfo | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const src = useSource();

  const load = useCallback(async () => {
    setRes(await src.diagDumps());
  }, [src]);
  useEffect(() => {
    if (isAdmin) void load();
    void src.diagCdb().then(setCdb);
  }, [isAdmin, load, src]);

  const analyze = async (d: DumpFile) => {
    setBusy(d.path);
    const a = await window.santana.diagAnalyze(d.path);
    // Nieudane ponowienie nie kasuje wcześniejszego dobrego wyniku.
    const keep = !a.ok && res?.analyses[d.path]?.ok;
    if (keep) setMsg(`Ponowna analiza nie powiodła się: ${a.error}`);
    else {
      setMsg(null);
      setRes((r) => (r ? { ...r, analyses: { ...r.analyses, [d.path]: a } } : r));
    }
    setOpen(d.path);
    setBusy(null);
  };
  const enable = async () => {
    const r = await window.santana.diagEnableDumps();
    setMsg(r.message);
    onChanged();
  };

  const cfg = report.dumpConfig;
  return (
    <section className="panel">
      <div className="flex items-baseline justify-between gap-3 px-4 pt-3.5 pb-2">
        <span className="label">Zrzuty pamięci</span>
        <span className="flex items-center gap-2 text-[12px] text-[var(--text-2)]">
          <span className={`dot ${cfg.ok ? 'ok' : 'warn'}`} />
          Zapisywanie: {cfg.label}
          {!cfg.ok && isAdmin && !src.readOnly && (
            <button className="btn h-6 px-2 text-[12px]" onClick={enable}>
              Włącz małe zrzuty pamięci
            </button>
          )}
        </span>
      </div>
      {msg && <div className="px-4 pb-2 text-[13px] text-[var(--text-2)]">{msg}</div>}
      {cfg.problems.map((p) => (
        <div key={p} className="px-4 pb-2 text-[13px] text-[var(--warn)]">
          {p}
        </div>
      ))}

      {!isAdmin ? (
        <div className="border-t border-[var(--line)] px-4 py-3 text-[13px] text-[var(--text-3)]">Pliki zrzutów są chronione przez Windows — potrzebne uprawnienia administratora.</div>
      ) : !res ? (
        <div className="border-t border-[var(--line)] px-4 py-3 text-[13px] text-[var(--text-3)]">Szukam zrzutów…</div>
      ) : res.error ? (
        <div className="border-t border-[var(--line)] px-4 py-3 text-[13px] text-[var(--warn)]">{res.error}</div>
      ) : res.dumps.length === 0 ? (
        <div className="border-t border-[var(--line)] px-4 py-3 text-[13px] text-[var(--text-3)]">
          {report.since ? 'Brak nowych zrzutów pamięci od wyczyszczenia. ' : 'Brak zrzutów pamięci. To dobra wiadomość — nie było niebieskich ekranów. '}
          Zawieszenia i nagłe wyłączenia nie zostawiają zrzutów.
        </div>
      ) : (
        res.dumps.map((d) => {
          const info = bugcheckInfo(d.code);
          const a = res.analyses[d.path];
          return (
            <div key={d.path} className="border-t border-[var(--line)] px-4 py-2.5">
              <div className="flex items-center gap-3">
                <span className={`dot ${d.kind === 'livekernel' ? (info?.code === '0x00000193' ? '' : 'warn') : 'crit'}`} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-2 text-[13px]">
                    <span className="font-medium">{info?.name ?? d.code ?? 'nieznany kod'}</span>
                    <span className="num text-[var(--text-3)]">{d.code}</span>
                    <span className="text-[var(--text-3)]">· {d.kind === 'livekernel' ? 'zrzut diagnostyczny (bez awarii)' : d.kind === 'memory' ? 'pełny zrzut' : 'niebieski ekran'}</span>
                  </div>
                  <div className="num text-[12px] text-[var(--text-3)]">
                    {dt(d.time ?? d.modified)} · {(d.size / 1024).toFixed(0)} KB{advanced ? ` · ${d.folder}\\${d.name}` : ''}
                  </div>
                </div>
                {a?.ok ? (
                  <button className="btn btn-ghost h-7 text-[12px]" onClick={() => setOpen(open === d.path ? null : d.path)}>
                    {open === d.path ? 'Zwiń' : 'Wynik analizy'}
                  </button>
                ) : src.readOnly ? (
                  <span className="text-[12px] text-[var(--text-3)]">bez analizy poziomu 2</span>
                ) : (
                  <button className="btn h-7 text-[12px]" disabled={!!busy || !cdb?.path} onClick={() => analyze(d)} title={cdb?.path ? 'Analiza debuggerem Microsoft (cdb !analyze -v)' : 'Najpierw zainstaluj silnik analizy (przycisk pod listą)'}>
                    {busy === d.path ? 'Analizuję… (do 1 min)' : 'Analizuj (poziom 2)'}
                  </button>
                )}
              </div>
              {info && <div className="pt-1 pl-[18px] text-[13px] leading-relaxed text-[var(--text-2)]">{info.plain}</div>}
              {a && !a.ok && <div className="pt-1 pl-[18px] text-[13px] text-[var(--warn)]">{a.error}</div>}
              {a?.ok && open === d.path && (
                <AnalysisView d={d} a={a} readOnly={src.readOnly} busy={busy === d.path} onRetry={!busy && cdb?.path ? () => void analyze(d) : null} />
              )}
            </div>
          );
        })
      )}
      {isAdmin && !src.readOnly && !cdb?.path && cdb && <InstallWinDbg onDone={setCdb} />}
      {cdb?.path && advanced && <div className="num border-t border-[var(--line)] px-4 py-2 text-[12px] text-[var(--text-3)]">symbole: {cdb.symbolCache}</div>}
    </section>
  );
}

function AnalysisView({ d, a, readOnly, busy, onRetry }: { d: DumpFile; a: DumpAnalysis; readOnly: boolean; busy: boolean; onRetry: (() => void) | null }) {
  const [copied, setCopied] = useState<'ok' | 'fail' | null>(null);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(null), 5000);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = async () => setCopied((await window.santana.diagCopyAiReport(d.path)) ? 'ok' : 'fail');

  const p1 = bugcheckParams(d, a)[0];
  const image = a.imageName ?? a.moduleName;
  const rows: [string, string | null | undefined][] = [
    ['Kod błędu', [a.bugcheckCode ?? d.code, p1 && `Arg1: ${p1}`].filter(Boolean).join(' · ')],
    ['Proces', a.processName],
    ['Moduł / obraz', image && a.imageVersion ? `${image} (${a.imageVersion})` : image],
    ['Funkcja', a.symbolName],
    ['Sygnatura (bucket)', a.failureBucket],
    ['Czas pracy systemu', a.systemUptime?.replace(/\bdays?\b/, 'dni')],
  ];
  // Analiza z wersji sprzed 1.2.2: bez stosu i czasu pracy systemu.
  const old = a.stackText === undefined;
  return (
    <div className="mt-2 ml-[18px] rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-2.5">
      <div className="grid grid-cols-[150px_1fr] gap-x-3 gap-y-1 text-[13px]">
        {rows
          .filter(([, v]) => v)
          .map(([k, v]) => (
            <div key={k} className="contents">
              <span className="text-[var(--text-3)]">{k}</span>
              <span className="num break-all select-text">{v}</span>
            </div>
          ))}
      </div>
      <p className="pt-2 text-[12px] leading-relaxed text-[var(--text-3)]">
        Moduł to plik, w którym zatrzymał się procesor w chwili błędu. Pliki Windows (ntoskrnl, dxgkrnl) zwykle są „ofiarą”, a winowajcą jest sterownik lub sprzęt.
      </p>
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-2 pt-2.5">
          <button className="btn" onClick={copy} aria-live="polite">
            {copied === 'ok' ? 'Skopiowano — wklej do AI' : 'Kopiuj raport dla AI'}
          </button>
          {old && (
            <button className="btn btn-ghost" disabled={busy || !onRetry} onClick={() => onRetry?.()}>
              {busy ? 'Analizuję… (do 1 min)' : 'Analizuj ponownie'}
            </button>
          )}
          {copied === 'fail' && <span className="text-[12px] text-[var(--warn)]">Nie udało się skopiować raportu. Odśwież listę zrzutów i spróbuj ponownie.</span>}
          {old && <span className="text-[12px] text-[var(--text-3)]">Starsza analiza: ponów ją, żeby raport zawierał stos wywołań i czas pracy systemu.</span>}
        </div>
      )}
      {a.text && (
        <details className="pt-1.5">
          <summary className="label cursor-default py-1">Pełny wynik !analyze -v</summary>
          <pre className="num scroll mt-1 max-h-[360px] overflow-auto text-[12px] leading-snug whitespace-pre-wrap text-[var(--text-2)] select-text">{a.text}</pre>
        </details>
      )}
    </div>
  );
}

// ---------- oś czasu ----------

function Timeline({ items }: { items: TimelineItem[] }) {
  const cats = useMemo(() => [...new Set(items.map((i) => i.category))], [items]);
  const [off, setOff] = useState<Set<DiagCategory>>(new Set(['livedump']));
  const [limit, setLimit] = useState(60);
  const shown = items.filter((i) => !off.has(i.category));
  const groups = useMemo(() => {
    const m = new Map<string, TimelineItem[]>();
    for (const i of shown.slice(0, limit)) {
      const k = new Date(i.time).toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
      m.set(k, [...(m.get(k) ?? []), i]);
    }
    return [...m];
  }, [shown, limit]);

  return (
    <section className="panel">
      <div className="flex flex-wrap items-center gap-2 px-4 pt-3.5 pb-2">
        <span className="label mr-2">Oś czasu</span>
        {cats.map((c) => {
          const on = !off.has(c);
          return (
            <button
              key={c}
              className="pill h-6 px-2.5 text-[12px]"
              style={{ borderColor: on ? 'var(--line-2)' : 'var(--line)', color: on ? 'var(--text)' : 'var(--text-3)', background: on ? 'var(--panel-2)' : 'transparent' }}
              onClick={() =>
                setOff((s) => {
                  const n = new Set(s);
                  if (n.has(c)) n.delete(c);
                  else n.add(c);
                  return n;
                })
              }
            >
              {CAT_LABEL[c]}
            </button>
          );
        })}
      </div>
      {groups.map(([day, list]) => (
        <div key={day} className="border-t border-[var(--line)] px-4 py-2">
          <div className="pb-1 text-[12px] text-[var(--text-3)] first-letter:uppercase">{day}</div>
          {list.map((i) => (
            <div key={i.id} className="row flex items-start gap-3 rounded px-1 py-1">
              <span className="num w-11 flex-none pt-px text-[12px] text-[var(--text-3)]">{new Date(i.time).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}</span>
              <span className={`dot mt-[6px] ${dotCls(i.severity)}`} style={i.severity === 'info' ? { background: 'var(--series)', opacity: 0.6 } : undefined} />
              <div className="min-w-0 flex-1 text-[13px]">
                <span className="text-[var(--text)]">{i.title}</span>
                {i.gone && <span className="text-[var(--text-3)]"> · już odłączony</span>}
                {i.count > 1 && <span className="num text-[var(--text-3)]"> · {i.count.toLocaleString('pl-PL')}× tego dnia</span>}
                {i.code && <span className="num text-[var(--text-3)]"> · {i.code}</span>}
              </div>
            </div>
          ))}
        </div>
      ))}
      {shown.length > limit && (
        <div className="border-t border-[var(--line)] px-4 py-2">
          <button className="btn btn-ghost h-7 text-[12px]" onClick={() => setLimit((l) => l + 100)}>
            Pokaż starsze ({shown.length - limit})
          </button>
        </div>
      )}
    </section>
  );
}
