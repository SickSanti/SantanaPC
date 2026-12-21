import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSource } from '../lib/source';
import { judgeDrivers, judgeRuntimes, VERDICT_TEXT, type DriverInventory, type DriverRow, type DrvVerdict, type RuntimeRow, type WuResult } from '../../shared/drivers';

/*
  Sterowniki — tylko informacja. SantanaPC niczego nie pobiera ani nie instaluje:
  pokazuje, co jest stare albo czeka w Windows Update, i prowadzi do właściwego miejsca.
*/

const DOT: Record<DrvVerdict, string> = { ok: 'ok', check: 'warn', old: 'warn', info: '' };

const fmtDate = (d: string | null) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('pl-PL') : '—');

export function Drivers({ advanced, simple = false }: { advanced: boolean; simple?: boolean }) {
  const [inv, setInv] = useState<DriverInventory | null>(null);
  const [wu, setWu] = useState<WuResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [wuBusy, setWuBusy] = useState(false);
  const src = useSource();
  const ro = src.readOnly;

  const scanWu = useCallback(async (force: boolean) => {
    setWuBusy(true);
    try {
      setWu(await src.driversWu(force));
    } finally {
      setWuBusy(false);
    }
  }, [src]);
  const scan = useCallback(
    async (force: boolean) => {
      setBusy(true);
      void scanWu(force);
      try {
        setInv(await src.driversScan());
      } finally {
        setBusy(false);
      }
    },
    [scanWu, src],
  );
  useEffect(() => {
    void scan(false);
  }, [scan]);

  const report = useMemo(() => (inv?.ok ? judgeDrivers(inv) : null), [inv]);
  const groups = useMemo(() => {
    const m = new Map<string, DriverRow[]>();
    for (const r of report?.rows ?? []) m.set(r.group, [...(m.get(r.group) ?? []), r]);
    return [...m];
  }, [report]);
  const severe = report?.problems.filter((p) => p.severe).length ?? 0;

  return (
    <div className="flex flex-col gap-3">
      <div className="panel flex items-center gap-3 px-4 py-3">
        {simple ? (
          <div className="flex-1 text-[13px] leading-relaxed text-[var(--text-2)]">
            <b className="text-[15px] font-semibold text-[var(--text)]">Sterowniki</b>
            <br />
            Co warto zaktualizować i skąd to pobrać. SantanaPC niczego nie instaluje.
          </div>
        ) : (
        <div className="flex-1 text-[13px] leading-relaxed text-[var(--text-2)]">
          Sprawdza zainstalowane sterowniki, urządzenia z problemem i to, co czeka w Windows Update. <b className="font-medium text-[var(--text)]">SantanaPC niczego nie instaluje</b> —
          pokazuje, co warto zaktualizować i skąd to pobrać. Zasada: nie aktualizuj „na zapas” czegoś, co działa — wyjątkiem jest karta graficzna i BIOS.
        </div>
        )}
        {!ro && (
          <button className="btn flex-none" onClick={() => void scan(true)} disabled={busy || wuBusy}>
            {busy || wuBusy ? 'Sprawdzam…' : 'Skanuj ponownie'}
          </button>
        )}
      </div>

      {report && (
        <div className="num px-1 text-[12px] text-[var(--text-3)]">
          {report.attention ? `${report.attention} do sprawdzenia` : 'Nic pilnego'}
          {severe ? ` · ${severe} ${severe === 1 ? 'urządzenie z problemem' : 'urządzenia z problemem'}` : ''}
          {wu?.ok ? ` · Windows Update: ${wu.items.length}` : ''} · {inv?.drivers.length} sterowników w systemie · sprawdzono {new Date(inv!.at).toLocaleTimeString('pl-PL')}
        </div>
      )}
      {!inv && busy && <div className="panel px-5 py-6 text-[14px] text-[var(--text-2)]">Czytam listę sterowników (kilka sekund)…</div>}
      {inv && !inv.ok && <div className="panel px-5 py-4 text-[14px] text-[var(--warn)]">{inv.error}</div>}

      {report && report.problems.length > 0 && (
        <section className="panel" style={severe ? { borderColor: 'rgb(255 59 79 / 0.4)' } : undefined}>
          <div className="flex items-center justify-between px-4 pt-3 pb-2">
            <span className="label">Urządzenia z problemem</span>
            {!ro && (
              <button className="btn btn-ghost h-6 px-2 text-[12px]" onClick={() => window.santana.driversOpen('devmgmt')}>
                Menedżer urządzeń
              </button>
            )}
          </div>
          {report.problems.map((p, i) => (
            <div key={`${p.name}-${i}`} className="flex items-start gap-3 border-t border-[var(--line)] px-4 py-2.5 text-[13px]">
              <span className={`dot mt-1.5 ${p.severe ? 'crit' : ''}`} />
              <div className="min-w-0 flex-1">
                <div className="text-[14px]">{p.name}</div>
                <div className="text-[var(--text-2)]">{p.text}</div>
              </div>
              <span className="num flex-none text-[12px] text-[var(--text-3)]">kod {p.code}</span>
            </div>
          ))}
        </section>
      )}

      <WindowsUpdate wu={wu} busy={wuBusy} onRetry={() => void scanWu(true)} readOnly={ro} />

      {inv?.ok && <Libraries rows={judgeRuntimes(inv.runtimes)} />}

      {simple ? (
        <SimpleRows rows={report?.rows ?? []} />
      ) : (
        groups.map(([group, rows]) => (
          <section key={group} className="panel">
            <div className="label px-4 pt-3 pb-1">{group}</div>
            {rows.map((r) => (
              <Row key={r.key} r={r} advanced={advanced} />
            ))}
          </section>
        ))
      )}

      {advanced && !simple && inv?.ok && <AllDrivers inv={inv} />}
    </div>
  );
}

/** Tryb zwykły: tylko sterowniki „Sprawdź” / „Stary”, reszta jako jedna linijka. */
function SimpleRows({ rows }: { rows: DriverRow[] }) {
  if (!rows.length) return null;
  const todo = rows.filter((r) => r.verdict === 'old' || r.verdict === 'check');
  const ok = rows.length - todo.length;
  return (
    <section className="panel">
      {todo.map((r) => (
        <Row key={r.key} r={r} advanced={false} />
      ))}
      <div className={`flex items-center gap-3 px-4 py-3 text-[14px] text-[var(--text-2)] ${todo.length ? 'border-t border-[var(--line)]' : ''}`}>
        <span className="dot ok" />
        {todo.length ? `Pozostałe sterowniki (${ok}) wyglądają dobrze.` : `Wszystkie ważne sterowniki (${ok}) wyglądają dobrze.`}
      </div>
    </section>
  );
}

function Row({ r, advanced }: { r: DriverRow; advanced: boolean }) {
  return (
    <div className="flex items-start gap-3 border-t border-[var(--line)] px-4 py-2.5 text-[13px]">
      <span className={`dot mt-1.5 ${DOT[r.verdict]}`} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2 text-[14px]">
          <span>{r.name}</span>
          {r.count > 1 && <span className="text-[12px] text-[var(--text-3)]">· {r.count} urządzeń</span>}
        </div>
        <div className="num text-[12px] text-[var(--text-3)]">
          {r.vendorVersion ? (
            <>
              <span className="text-[var(--text-2)]">wersja {r.vendorVersion}</span>
              {advanced && ` (${r.version})`}
            </>
          ) : (
            <>wersja {r.version}</>
          )}
          {' · '}
          {r.date ? fmtDate(r.date) : 'bez daty'}
          {r.provider && ` · ${r.provider}`}
        </div>
        {r.note && <div className="pt-0.5 text-[var(--text-2)]">{r.note}</div>}
      </div>
      <div className="flex flex-none flex-col items-end gap-1.5">
        <span className={`text-[12px] ${r.verdict === 'old' || r.verdict === 'check' ? 'text-[var(--warn)]' : 'text-[var(--text-3)]'}`}>{VERDICT_TEXT[r.verdict]}</span>
        {r.link && (
          <button className="btn btn-ghost h-6 px-2 text-[12px]" onClick={() => window.santana.driversOpen(r.link!.url)} title={r.link.url}>
            {r.link.label} ↗
          </button>
        )}
      </div>
    </div>
  );
}

function Libraries({ rows }: { rows: RuntimeRow[] }) {
  if (!rows.length) return null;
  return (
    <section className="panel">
      <div className="px-4 pt-3 pb-1">
        <span className="label">Biblioteki dla gier i programów</span>
        <div className="pt-1 text-[12px] leading-relaxed text-[var(--text-3)]">
          To nie sterowniki, tylko pliki, z których korzystają gry (Visual C++, DirectX, .NET). Wersje x86 i x64 są potrzebne obie. Nie odinstalowuj ich przy sprzątaniu.
        </div>
      </div>
      {rows.map((r) => (
        <div key={r.key} className="flex items-start gap-3 border-t border-[var(--line)] px-4 py-2.5 text-[13px]">
          <span className={`dot mt-1.5 ${DOT[r.verdict]}`} />
          <div className="min-w-0 flex-1">
            <div className="text-[14px]">{r.name}</div>
            <div className="num text-[12px] text-[var(--text-3)]">{r.state}</div>
            <div className="pt-0.5 text-[var(--text-2)]">{r.note}</div>
          </div>
          <div className="flex flex-none flex-col items-end gap-1.5">
            <span className={`text-[12px] ${r.verdict === 'old' || r.verdict === 'check' ? 'text-[var(--warn)]' : 'text-[var(--text-3)]'}`}>
              {r.verdict === 'old' ? 'Brak / stara' : r.verdict === 'check' ? 'Może brakować' : r.verdict === 'ok' ? 'OK' : 'Info'}
            </span>
            {r.links.map((l) => (
              <button key={l.url} className="btn btn-ghost h-6 px-2 text-[12px]" onClick={() => window.santana.driversOpen(l.url)} title={l.url}>
                {l.label} ↗
              </button>
            ))}
          </div>
        </div>
      ))}
    </section>
  );
}

function WindowsUpdate({ wu, busy, onRetry, readOnly }: { wu: WuResult | null; busy: boolean; onRetry: () => void; readOnly: boolean }) {
  return (
    <section className="panel">
      <div className="flex items-center justify-between gap-3 px-4 pt-3 pb-2">
        <span className="label">Windows Update — sterowniki do zainstalowania</span>
        {!readOnly && (
          <button className="btn btn-ghost h-6 px-2 text-[12px]" onClick={() => window.santana.driversOpen('wu-optional')}>
            Otwórz aktualizacje opcjonalne ↗
          </button>
        )}
      </div>
      {busy && !wu ? (
        <div className="px-4 pb-3 text-[13px] text-[var(--text-3)]">Pytam Windows Update (zwykle 10–60 s)…</div>
      ) : !wu ? null : !wu.ok ? (
        <div className="flex items-center gap-3 px-4 pb-3 text-[13px] text-[var(--warn)]">
          <span className="flex-1">{wu.error}</span>
          {!readOnly && (
            <button className="btn btn-ghost h-6 px-2 text-[12px]" onClick={onRetry} disabled={busy}>
              Spróbuj ponownie
            </button>
          )}
        </div>
      ) : wu.items.length === 0 ? (
        <div className="px-4 pb-3 text-[13px] text-[var(--text-3)]">Windows Update nie ma dla tego komputera żadnych sterowników do zainstalowania.{busy && ' Odświeżam…'}</div>
      ) : (
        <>
          {wu.items.map((x, i) => (
            <div key={`${x.title}-${i}`} className="flex items-start gap-3 border-t border-[var(--line)] px-4 py-2 text-[13px]">
              <span className="dot warn mt-1.5" />
              <div className="min-w-0 flex-1">
                <div>{x.title}</div>
                <div className="num text-[12px] text-[var(--text-3)]">
                  {[x.provider, x.cls, x.date && fmtDate(x.date)].filter(Boolean).join(' · ')}
                </div>
              </div>
            </div>
          ))}
          <div className="border-t border-[var(--line)] px-4 py-2.5 text-[12px] leading-relaxed text-[var(--text-3)]">
            Instalacja: Ustawienia Windows → Windows Update → Opcje zaawansowane → <b className="font-medium text-[var(--text-2)]">Aktualizacje opcjonalne</b> → Aktualizacje
            sterowników. Zaznacz tylko te, których potrzebujesz. Sterownik karty graficznej lepiej pobrać od producenta (nowszy niż w Windows Update).
          </div>
        </>
      )}
    </section>
  );
}

function AllDrivers({ inv }: { inv: DriverInventory }) {
  const rows = [...inv.drivers].sort((a, b) => a.cls.localeCompare(b.cls) || a.name.localeCompare(b.name));
  return (
    <details className="panel">
      <summary className="label cursor-default px-4 py-2.5">Wszystkie sterowniki w systemie ({rows.length})</summary>
      <div className="max-h-[480px] overflow-y-auto">
        {rows.map((d, i) => (
          <div key={i} className="num flex gap-3 border-t border-[var(--line)] px-4 py-1.5 text-[12px]">
            <span className="w-[110px] flex-none text-[var(--text-3)]">{d.cls || '—'}</span>
            <span className="min-w-0 flex-1 truncate text-[var(--text-2)]" title={d.name}>
              {d.name}
            </span>
            <span className="w-[150px] flex-none truncate text-[var(--text-3)]">{d.provider}</span>
            <span className="w-[120px] flex-none text-right">{d.version}</span>
            <span className="w-[80px] flex-none text-right text-[var(--text-3)]">{d.date && d.date >= '2006' ? d.date : '—'}</span>
          </div>
        ))}
      </div>
    </details>
  );
}
