import type { Disk } from '../../shared/protocol';
import { formatHours, judgeDisk } from '../../shared/disks';
import { HealthBadge } from './Dashboard';
import { describeIncrease, type SmartDiskHistory } from '../../shared/smart';
import { useSource } from '../lib/source';

export function Disks({
  disks,
  advanced,
  isAdmin,
  smart,
  onAck,
}: {
  disks: Disk[] | null;
  advanced: boolean;
  isAdmin: boolean;
  smart: SmartDiskHistory[];
  onAck: (key: string) => void;
}) {
  const ro = useSource().readOnly;
  if (ro && !disks) return <div className="panel px-5 py-6 text-[14px] text-[var(--text-2)]">Paczka nie zawiera danych SMART (znajomy nie miał uprawnień administratora).</div>;
  if (!isAdmin && !ro)
    return (
      <div className="panel px-5 py-6 text-[14px] text-[var(--text-2)]">
        Zdrowie dysków (SMART) wymaga uprawnień administratora. Uruchom czujniki ponownie i zgódź się w oknie UAC.
      </div>
    );
  if (!disks) return <div className="panel px-5 py-6 text-[14px] text-[var(--text-2)]">Odczytuję dane SMART…</div>;
  if (!disks.length) return <div className="panel px-5 py-6 text-[14px] text-[var(--text-2)]">Nie znaleziono dysków.</div>;

  return (
    <div className="flex flex-col gap-3">
      {disks.map((d) => (
        <DiskCard key={d.id} d={d} advanced={advanced} history={smart.find((h) => h.key === d.key) ?? null} onAck={ro ? null : onAck} />
      ))}
      {ro ? (
        <div className="text-[12px] text-[var(--text-3)]">Stan dysków z chwili eksportu paczki. Czerwony baner = przyrost uszkodzeń, którego znajomy jeszcze nie potwierdził.</div>
      ) : (
      <div className="flex items-center gap-3 text-[12px] text-[var(--text-3)]">
        Dane SMART odświeżają się co 5 minut. SantanaPC zapamiętuje liczniki uszkodzeń i ostrzega, gdy któryś wzrośnie.
        <button className="btn btn-ghost h-6 px-2 text-[12px]" onClick={() => window.santana.refreshDisks()}>
          Odśwież teraz
        </button>
      </div>
      )}
    </div>
  );
}

const fmtWhen = (ms: number) => new Date(ms).toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'short' });

function DiskCard({ d, advanced, history, onAck }: { d: Disk; advanced: boolean; history: SmartDiskHistory | null; onAck: ((key: string) => void) | null }) {
  const v = judgeDisk(d);
  const fresh = history?.increases.filter((i) => !i.acked) ?? [];
  const border = fresh.length || v.health === 'bad' ? 'rgb(255 59 79 / 0.4)' : v.health === 'caution' ? 'rgb(245 182 74 / 0.35)' : undefined;

  const facts: [string, string][] = [
    ['Typ', d.kind === 'nvme' ? 'SSD NVMe' : d.kind === 'ata' ? (d.lifeRemainingPct !== null ? 'SSD SATA' : 'HDD (talerzowy)') : 'inny'],
    ['Pojemność', d.capacityGB ? `${d.capacityGB.toFixed(0)} GB` : '—'],
    ['Temperatura', d.temperature !== null ? `${d.temperature.toFixed(0)} °C` : '—'],
    ['Czas pracy', formatHours(d.powerOnHours)],
    ['Włączenia', d.powerCycles !== null ? d.powerCycles.toLocaleString('pl-PL') : '—'],
  ];
  if (d.lifeRemainingPct !== null) facts.splice(2, 0, ['Żywotność', `${d.lifeRemainingPct.toFixed(0)}%`]);
  if (d.dataWrittenTB !== null) facts.push(['Zapisane dane', `${d.dataWrittenTB.toFixed(1)} TB`]);
  if (d.unsafeShutdowns !== null) facts.push(['Nagłe wyłączenia', d.unsafeShutdowns.toLocaleString('pl-PL')]);
  if (d.kind === 'ata') {
    facts.push(['Przeniesione sektory', String(d.reallocated ?? '—')]);
    facts.push(['Niestabilne sektory', String(d.pending ?? '—')]);
    facts.push(['Błędy CRC (kabel)', String(d.crcErrors ?? '—')]);
  }
  if (d.kind === 'nvme') facts.push(['Błędy integralności', String(d.mediaErrors ?? '—')]);

  return (
    <section className="panel overflow-hidden" style={{ borderColor: border }}>
      {advanced ? (
        <div className="flex items-center gap-3 px-5 pt-4 pb-3.5">
          <HealthBadge health={v.health} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[15px] font-medium">{d.name}</div>
            {d.firmware && <div className="num text-[12px] text-[var(--text-3)]">firmware {d.firmware}</div>}
          </div>
          {d.lifeRemainingPct !== null && <LifeBar pct={d.lifeRemainingPct} />}
        </div>
      ) : (
        <SimpleHeader d={d} health={fresh.length ? 'bad' : v.health} />
      )}

      {fresh.length > 0 && (
        <div className="flex items-start gap-3 border-t border-[rgb(255_59_79/0.3)] bg-[rgb(255_59_79/0.06)] px-4 py-3">
          <span className="dot crit live mt-[6px]" />
          <div className="flex-1 text-[13px] leading-relaxed">
            <div className="font-medium text-[var(--text)]">Liczniki uszkodzeń wzrosły — dysk się pogarsza.</div>
            {fresh.map((i, k) => (
              <div key={k} className="text-[var(--text-2)]">
                <span className="num text-[var(--crit)]">{describeIncrease(i)}</span> · między {fmtWhen(i.prevAt)} a {fmtWhen(i.at)}
              </div>
            ))}
            <div className="pt-1 text-[var(--text-2)]">Skopiuj ważne pliki na inny nośnik. Każdy kolejny wzrost oznacza, że powierzchnia dysku dalej się psuje.</div>
          </div>
          {onAck && (
            <button className="btn h-7 flex-none text-[12px]" onClick={() => history && onAck(history.key)}>
              Przyjmuję do wiadomości
            </button>
          )}
        </div>
      )}

      {v.findings.length > 0 && (advanced || v.health !== 'good') && (
        <div className="flex flex-col gap-2 border-t border-[var(--line)] px-5 py-3.5">
          {v.findings.map((f, i) => (
            <div key={i} className="flex items-start gap-2.5 text-[13px] leading-relaxed">
              <span className={`dot mt-[7px] ${f.level === 'info' ? '' : f.level}`} />
              <span className={f.level === 'info' ? 'text-[var(--text-3)]' : 'text-[var(--text-2)]'}>{f.text}</span>
            </div>
          ))}
          {v.health === 'bad' && (
            <div className="mt-1 rounded-md border border-[rgb(255_59_79/0.3)] px-3 py-2 text-[13px] text-[var(--text)]">
              Zalecenie: skopiuj ważne pliki z tego dysku na inny nośnik i nie trzymaj na nim jedynej kopii niczego.
            </div>
          )}
        </div>
      )}

      {advanced ? (
        <FactGrid facts={facts} />
      ) : (
        <details className="border-t border-[var(--line)]">
          <summary className="cursor-default px-5 py-3 text-[13px] text-[var(--text-2)]">Szczegóły techniczne</summary>
          <FactGrid facts={facts} />
        </details>
      )}

      {advanced && history && (
        <div className="border-t border-[var(--line)] px-4 py-2 text-[12px] text-[var(--text-3)]">
          Śledzony od {fmtWhen(history.firstSeen)}
          {history.increases.length > 0
            ? ` · wzrosty: ${history.increases.length} (ostatni ${fmtWhen(history.increases[history.increases.length - 1].at)})`
            : ' · bez wzrostu liczników uszkodzeń'}
        </div>
      )}

      {advanced && history && history.increases.some((i) => i.acked) && (
        <details className="border-t border-[var(--line)]">
          <summary className="label cursor-default px-4 py-2">Historia wzrostów ({history.increases.length})</summary>
          <div className="flex flex-col gap-0.5 px-4 pb-3 text-[12px]">
            {history.increases
              .slice()
              .reverse()
              .map((i, k) => (
                <div key={k} className="flex gap-3">
                  <span className="num w-[110px] flex-none text-[var(--text-3)]">{fmtWhen(i.at)}</span>
                  <span className="num text-[var(--text-2)]">{describeIncrease(i)}</span>
                </div>
              ))}
          </div>
        </details>
      )}

      {advanced && d.attributes.length > 0 && (
        <details className="border-t border-[var(--line)]">
          <summary className="label cursor-default px-4 py-2">Atrybuty SMART ({d.attributes.length})</summary>
          <div className="num grid grid-cols-[48px_1fr_120px_60px] gap-x-3 px-4 pb-3 text-[12px]">
            <span className="text-[var(--text-3)]">ID</span>
            <span className="text-[var(--text-3)]">Nazwa</span>
            <span className="text-right text-[var(--text-3)]">Wartość (surowa)</span>
            <span className="text-right text-[var(--text-3)]">Próg</span>
            {d.attributes.map((a) => (
              <div key={`${a.id}-${a.name}`} className="contents">
                <span className="text-[var(--text-3)]">{a.id.toString(16).toUpperCase().padStart(2, '0')}</span>
                <span className="truncate font-[var(--font-ui)] text-[var(--text-2)]">{a.name}</span>
                <span className="text-right">{a.value.toLocaleString('pl-PL')}</span>
                <span className="text-right text-[var(--text-3)]">{a.threshold || '—'}</span>
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}

function FactGrid({ facts }: { facts: [string, string][] }) {
  return (
    <div className="grid gap-x-8 gap-y-2 border-t border-[var(--line)] px-5 py-3.5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))' }}>
      {facts.map(([k, val]) => (
        <div key={k} className="flex items-baseline justify-between gap-2 text-[13px]">
          <span className="text-[var(--text-3)]">{k}</span>
          <span className="num">{val}</span>
        </div>
      ))}
    </div>
  );
}

const VERDICT: Record<'good' | 'caution' | 'bad' | 'unknown', [string, string]> = {
  good: ['Dobry', 'ok'],
  caution: ['Uwaga: obserwuj ten dysk', 'warn'],
  bad: ['Uszkodzony: zrób kopię i wymień', 'crit'],
  unknown: ['Brak danych o zdrowiu', 'ok'],
};

/** Tryb zwykły: nazwa, werdykt, duży pasek żywotności i temperatura. */
function SimpleHeader({ d, health }: { d: Disk; health: 'good' | 'caution' | 'bad' | 'unknown' }) {
  const [text, tone] = VERDICT[health];
  const life = d.lifeRemainingPct;
  const kind = d.kind === 'nvme' ? 'SSD NVMe' : d.kind === 'ata' ? (life !== null ? 'SSD SATA' : 'dysk talerzowy (HDD)') : 'dysk';
  return (
    <div className="flex flex-col gap-3 px-5 pt-4 pb-4">
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <div className="truncate text-[16px] font-semibold">{d.name}</div>
          <div className="pt-0.5 text-[13px] text-[var(--text-2)]">
            {kind}
            {d.capacityGB ? ` · ${d.capacityGB >= 1000 ? `${(d.capacityGB / 1000).toFixed(1)} TB` : `${d.capacityGB.toFixed(0)} GB`}` : ''}
          </div>
        </div>
        <div className="text-right">
          <div className={`num text-[24px] leading-none font-medium`}>{d.temperature !== null ? `${d.temperature.toFixed(0)}°C` : '—'}</div>
          <div className="pt-1 text-[12px] text-[var(--text-3)]">temperatura</div>
        </div>
      </div>
      <div className={`flex items-center gap-2 text-[16px] font-medium v-${tone}`}>
        <span className={`dot ${tone}`} style={{ width: 10, height: 10 }} />
        {text}
      </div>
      {life !== null ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex justify-between text-[13px]">
            <span className="text-[var(--text-2)]">Żywotność</span>
            <span className="num">{life.toFixed(0)}%</span>
          </div>
          <div className="h-3 overflow-hidden rounded-full bg-[var(--line)]">
            <div className="h-full rounded-full" style={{ width: `${life}%`, background: life <= 10 ? 'var(--crit)' : life <= 30 ? 'var(--warn)' : 'var(--ok)' }} />
          </div>
        </div>
      ) : (
        d.kind === 'ata' && <div className="text-[13px] text-[var(--text-3)]">Dyski talerzowe nie podają procentu żywotności. O ich stanie mówią liczniki uszkodzonych sektorów.</div>
      )}
    </div>
  );
}

function LifeBar({ pct }: { pct: number }) {
  const tone = pct <= 10 ? 'var(--crit)' : pct <= 30 ? 'var(--warn)' : 'var(--ok)';
  return (
    <div className="flex w-40 flex-none flex-col gap-1">
      <div className="flex justify-between text-[12px]">
        <span className="text-[var(--text-3)]">żywotność</span>
        <span className="num">{pct.toFixed(0)}%</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-[var(--line)]">
        <div className="h-full rounded-full" style={{ width: `${pct}%`, background: tone }} />
      </div>
    </div>
  );
}
