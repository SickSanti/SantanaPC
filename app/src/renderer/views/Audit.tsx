import { useEffect, useState } from 'react';
import { VERDICT_LABEL, type AuditItem, type AuditReport, type Verdict } from '../../shared/audit';
import { useSource } from '../lib/source';

/*
  „Sprawdź konfigurację” — tylko odczyt. Jedyna akcja (włączenie małych zrzutów pamięci) wymaga wyraźnego potwierdzenia.
*/

const DOT: Record<Verdict, string> = { ok: 'ok', warn: 'warn', info: '' };

export function Audit({ isAdmin, simple = false }: { isAdmin: boolean; simple?: boolean }) {
  const [report, setReport] = useState<AuditReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const src = useSource();

  const run = async () => {
    setBusy(true);
    try {
      setReport(await src.auditRun());
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void run();
  }, []);

  const enableDumps = async () => {
    setConfirm(false);
    setMsg('Włączam…');
    const r = await window.santana.diagEnableDumps();
    setMsg(r.message);
    if (r.ok) void run();
  };

  const warns = report?.items.filter((i) => i.verdict === 'warn').length ?? 0;

  return (
    <div className="flex flex-col gap-3">
      <div className="panel flex items-center gap-3 px-4 py-3">
        <div className="flex-1 text-[13px] leading-relaxed text-[var(--text-2)]">
          {simple ? (
            <>
              <b className="text-[15px] font-semibold text-[var(--text)]">Ustawienia komputera</b>
              <br />
              Pamięć RAM, monitory, plan zasilania, zrzuty pamięci. SantanaPC niczego tu nie zmienia, tylko podpowiada.
            </>
          ) : (
            <>
              Najczęstsze błędy w ustawieniach komputera: pamięć bez XMP, monitor na 60 Hz, wyłączone zrzuty pamięci i inne. Ten ekran niczego nie zmienia — pokazuje, co i gdzie
              poprawić.
            </>
          )}
        </div>
        {!src.readOnly && (
          <button className="btn flex-none" onClick={run} disabled={busy}>
            {busy ? 'Sprawdzam…' : 'Sprawdź ponownie'}
          </button>
        )}
      </div>

      {report && (
        <div className="num px-1 text-[12px] text-[var(--text-3)]">
          {warns ? `${warns} ${warns === 1 ? 'ostrzeżenie' : warns < 5 ? 'ostrzeżenia' : 'ostrzeżeń'}` : 'Bez ostrzeżeń'} · sprawdzono {new Date(report.at).toLocaleTimeString('pl-PL')}
        </div>
      )}

      {!report && busy && <div className="panel px-5 py-6 text-[14px] text-[var(--text-2)]">Sprawdzam konfigurację (kilka sekund)…</div>}

      {report?.items.map((item) => (
        <Item
          key={item.id}
          simple={simple}
          item={item}
          action={
            item.action === 'enableDumps' && !src.readOnly ? (
              <div className="flex flex-col items-end gap-1.5">
                {!confirm ? (
                  <button className="btn h-7 text-[12px]" onClick={() => setConfirm(true)} disabled={!isAdmin} title={isAdmin ? '' : 'Wymaga uprawnień administratora (tryb Pełny).'}>
                    Włącz małe zrzuty…
                  </button>
                ) : (
                  <div className="flex items-center gap-2 text-[12px] text-[var(--text-2)]">
                    Zmienić ustawienie Windows?
                    <button className="btn h-7 text-[12px]" onClick={enableDumps}>
                      Tak, włącz
                    </button>
                    <button className="btn btn-ghost h-7 text-[12px]" onClick={() => setConfirm(false)}>
                      Anuluj
                    </button>
                  </div>
                )}
                {msg && <span className="text-[12px] text-[var(--text-3)]">{msg}</span>}
              </div>
            ) : null
          }
        />
      ))}
    </div>
  );
}

const SIMPLE_LABEL: Record<Verdict, string> = { ok: 'OK', warn: 'Do sprawdzenia', info: 'Informacja' };

function Item({ item, action, simple }: { item: AuditItem; action: React.ReactNode; simple: boolean }) {
  const border = item.verdict === 'warn' ? 'rgb(245 182 74 / 0.35)' : undefined;
  if (simple)
    return (
      <section className="panel px-5 py-3.5" style={{ borderColor: border }}>
        <div className="flex items-start gap-3">
          <span className={`dot mt-[8px] ${DOT[item.verdict]}`} style={{ width: 9, height: 9 }} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="text-[15px] font-medium">{item.title}</span>
              <span className={`text-[14px] ${item.verdict === 'warn' ? 'text-[var(--warn)]' : item.verdict === 'ok' ? 'text-[var(--ok)]' : 'text-[var(--text-2)]'}`}>
                {SIMPLE_LABEL[item.verdict]}
              </span>
            </div>
            {item.verdict === 'warn' && <div className="pt-1.5 text-[14px] leading-relaxed text-[var(--text-2)]">{item.explain}</div>}
          </div>
          {action && item.verdict === 'warn' && <div className="flex-none">{action}</div>}
        </div>
      </section>
    );
  return (
    <section className="panel px-4 py-3" style={{ borderColor: border }}>
      <div className="flex items-start gap-3">
        <span className={`dot mt-[7px] ${DOT[item.verdict]}`} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
            <span className="text-[14px] font-medium">{item.title}</span>
            <span className={`text-[12px] ${item.verdict === 'warn' ? 'text-[var(--warn)]' : item.verdict === 'ok' ? 'text-[var(--ok)]' : 'text-[var(--text-3)]'}`}>
              {VERDICT_LABEL[item.verdict]}
            </span>
          </div>
          <div className="num pt-0.5 text-[12px] text-[var(--text-3)]">{item.value}</div>
          <div className="pt-1.5 text-[13px] leading-relaxed text-[var(--text-2)]">{item.explain}</div>
        </div>
        {action && <div className="flex-none">{action}</div>}
      </div>
    </section>
  );
}
