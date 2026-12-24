import type { Metrics } from '../../shared/metrics';
import type { Disk } from '../../shared/protocol';
import { judgeDisk } from '../../shared/disks';
import type { ActiveAlert } from '../lib/live';

/*
  Pulpit w trybie zwykłym: jeden pasek „po ludzku” i cztery duże karty.
  Bez TjMax, napięć, limitów mocy, wykresów sieci i tabeli procesów — to jest w trybie zaawansowanym.
*/

type Tone = 'ok' | 'warn' | 'crit' | 'off';

const tempTone = (v: number | null, warn: number, crit: number): Tone => (v === null ? 'off' : v >= crit ? 'crit' : v >= warn ? 'warn' : 'ok');
const TONE_TEXT: Record<Tone, string> = { ok: 'W normie', warn: 'Wysoka', crit: 'Za wysoka', off: 'Brak odczytu' };

export function SimpleDashboard({
  metrics,
  alerts,
  disks,
  grown,
  mode,
  onHealth,
}: {
  metrics: Metrics | null;
  alerts: ActiveAlert[];
  disks: Disk[] | null;
  /** klucze dysków z nowym przyrostem uszkodzeń SMART */
  grown: Set<string>;
  mode: 'safe' | 'full';
  onHealth: () => void;
}) {
  if (!metrics) return null;
  const { cpu, gpu, ram } = metrics;

  const diskRows = metrics.disks.map((d) => {
    const full = disks?.find((x) => x.id === d.id) ?? null;
    const health = full ? judgeDisk(full).health : 'unknown';
    const worse = !!(full?.key && grown.has(full.key));
    return { id: d.id, name: d.name, temp: d.temp, warn: d.warn, life: full?.lifeRemainingPct ?? null, bad: health === 'bad' || worse, caution: health === 'caution' };
  });

  // ---------- pasek statusu ----------
  const problems: { level: 'warn' | 'crit'; text: string }[] = [];
  const badCount = diskRows.filter((d) => d.bad).length;
  if (badCount) problems.push({ level: 'crit', text: badCount === 1 ? '1 uszkodzony dysk — zrób kopię ważnych plików' : `${badCount} uszkodzone dyski — zrób kopię ważnych plików` });
  // Procesor oceniamy po tym, co się utrzymuje, a nie po jednym odczycie: sekundowe skoki do 95–100 °C są normalne.
  const cpuAlert = (id: string) => alerts.some((a) => a.id === id && a.active);
  const cpuTone: Tone = cpu.temp === null ? 'off' : cpuAlert('cpu-thermal') ? 'crit' : cpuAlert('cpu-hot') ? 'warn' : 'ok';
  const cpuStatus = cpuTone === 'ok' && cpu.temp! >= 88 ? 'Chwilowy skok' : TONE_TEXT[cpuTone];
  const gpuTone = tempTone(gpu.temp, 84, 90);
  if (gpuTone === 'crit' || gpuTone === 'warn') problems.push({ level: gpuTone, text: `Karta graficzna jest gorąca (${gpu.temp?.toFixed(0)} °C)` });
  for (const a of alerts.filter((x) => x.active && x.level !== 'info')) problems.push({ level: a.level === 'crit' ? 'crit' : 'warn', text: a.title });
  const caution = diskRows.filter((d) => d.caution && !d.bad).length;
  if (caution) problems.push({ level: 'warn', text: caution === 1 ? '1 dysk wymaga uwagi' : `${caution} dyski wymagają uwagi` });
  const worst = problems.some((p) => p.level === 'crit') ? 'crit' : problems.length ? 'warn' : 'ok';
  const seen = new Set<string>();
  const shown = problems.filter((p) => (seen.has(p.text) ? false : (seen.add(p.text), true)));

  return (
    <div className="flex flex-col gap-4">
      <section
        className="panel flex items-center gap-4 px-6 py-5"
        style={{ borderColor: worst === 'crit' ? 'rgb(255 59 79 / 0.5)' : worst === 'warn' ? 'rgb(245 182 74 / 0.45)' : 'rgb(74 222 155 / 0.35)' }}
      >
        <span className={`dot ${worst}`} style={{ width: 12, height: 12 }} />
        <div className="min-w-0 flex-1">
          {worst === 'ok' ? (
            <>
              <div className="text-[20px] font-semibold">Komputer działa prawidłowo</div>
              <div className="pt-1 text-[14px] text-[var(--text-2)]">Temperatury w normie, dyski sprawne, bez dławienia.</div>
            </>
          ) : (
            <>
              <div className={`text-[20px] font-semibold v-${worst}`}>Uwaga: {shown[0].text}</div>
              {shown.length > 1 && (
                <ul className="flex flex-col gap-0.5 pt-1.5 text-[14px] text-[var(--text-2)]">
                  {shown.slice(1, 4).map((p) => (
                    <li key={p.text}>• {p.text}</li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
        {worst !== 'ok' && (
          <button className="btn h-9 px-4 text-[14px]" onClick={onHealth}>
            Zobacz szczegóły
          </button>
        )}
      </section>

      <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))' }}>
        <Card
          title="Procesor"
          sub={cpu.name}
          big={cpu.temp !== null ? `${cpu.temp.toFixed(0)}°C` : cpu.load !== null ? `${cpu.load.toFixed(0)}%` : '—'}
          bigTone={cpu.temp !== null ? cpuTone : 'ok'}
          status={cpu.temp !== null ? cpuStatus : null}
          rows={[
            ['Użycie', cpu.load === null ? '—' : `${cpu.load.toFixed(0)}%`],
            ...(cpu.temp === null ? ([['Temperatura', mode === 'safe' ? 'niedostępna w trybie Anti-Cheat' : '—']] as [string, string][]) : []),
          ]}
          bar={cpu.load}
        />
        <Card
          title="Karta graficzna"
          sub={gpu.name}
          big={gpu.temp !== null ? `${gpu.temp.toFixed(0)}°C` : '—'}
          bigTone={gpuTone}
          status={gpu.temp !== null ? TONE_TEXT[gpuTone] : null}
          rows={[['Użycie', gpu.load === null ? '—' : `${gpu.load.toFixed(0)}%`]]}
          bar={gpu.load}
        />
        <Card
          title="Pamięć RAM"
          sub={null}
          big={ram.load !== null ? `${ram.load.toFixed(0)}%` : '—'}
          bigTone={(ram.load ?? 0) >= 90 ? 'warn' : 'ok'}
          status={(ram.load ?? 0) >= 90 ? 'Prawie pełna' : 'W normie'}
          rows={[['Zajęte', ram.usedGB !== null && ram.totalGB ? `${ram.usedGB.toFixed(1)} z ${ram.totalGB.toFixed(0)} GB` : '—']]}
          bar={ram.load}
        />
        <section className="panel flex flex-col px-5 py-4">
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-[16px] font-semibold">Dyski</span>
            <button className="btn btn-ghost h-8 px-3 text-[13px]" onClick={onHealth}>
              Szczegóły →
            </button>
          </div>
          {diskRows.length === 0 ? (
            <div className="pt-3 text-[14px] text-[var(--text-2)]">Stan dysków widać po zgodzie na uprawnienia administratora.</div>
          ) : (
            <div className="flex flex-col gap-2.5 pt-3">
              {diskRows.map((d) => {
                const tone: Tone = d.bad ? 'crit' : d.caution ? 'warn' : 'ok';
                return (
                  <div key={d.id} className="flex items-center gap-3">
                    <span className={`dot ${tone}`} style={{ width: 9, height: 9 }} />
                    <span className="min-w-0 flex-1 truncate text-[14px]" title={d.name}>
                      {d.name}
                    </span>
                    <span className={`text-[13px] v-${tone}`}>{d.bad ? 'Wymień dysk' : d.caution ? 'Uwaga' : 'Dobry'}</span>
                    <span className={`num w-14 text-right text-[15px] v-${d.temp !== null && d.warn !== null && d.temp >= d.warn ? 'warn' : 'ok'}`}>
                      {d.temp === null ? '—' : `${d.temp.toFixed(0)}°C`}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function Card({
  title,
  sub,
  big,
  bigTone,
  status,
  rows,
  bar,
}: {
  title: string;
  sub: string | null;
  big: string;
  bigTone: Tone;
  status: string | null;
  rows: [string, string][];
  bar: number | null;
}) {
  return (
    <section className="panel flex flex-col px-5 py-4">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[16px] font-semibold">{title}</span>
        {sub && (
          <span className="truncate text-[13px] text-[var(--text-3)]" title={sub}>
            {sub}
          </span>
        )}
      </div>
      <div className="flex items-end gap-3 pt-3">
        <span className={`num text-[44px] leading-none font-medium tracking-tight v-${bigTone === 'off' ? 'ok' : bigTone}`}>{big}</span>
        {status && <span className={`pb-1.5 text-[14px] v-${bigTone === 'off' ? 'ok' : bigTone}`}>{status}</span>}
      </div>
      {bar !== null && (
        <div className="mt-4 h-2 overflow-hidden rounded-full bg-[var(--line)]">
          <div className="h-full rounded-full bg-[var(--series)] transition-[width] duration-700" style={{ width: `${Math.max(0, Math.min(100, bar))}%` }} />
        </div>
      )}
      <div className="flex flex-col gap-1.5 pt-3">
        {rows.map(([k, v]) => (
          <div key={k} className="flex items-baseline justify-between gap-3 text-[14px]">
            <span className="text-[var(--text-2)]">{k}</span>
            <span className="num">{v}</span>
          </div>
        ))}
      </div>
    </section>
  );
}
