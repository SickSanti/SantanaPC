import { AnimatePresence, motion } from 'motion/react';
import type { ReactNode } from 'react';
import { HISTORY_KEYS, type HistoryKey, type HistoryPoint, type Metrics } from '../../shared/metrics';
import type { Disk, TopProc, TopProcesses } from '../../shared/protocol';
import { gpuReasonList } from '../../shared/throttle';
import { HEALTH_LABEL, judgeDisk } from '../../shared/disks';
import { Sparkline, type Tone } from '../components/charts';
import type { ActiveAlert } from '../lib/live';

const SPARK_POINTS = 120; // 2 minuty

function series(history: HistoryPoint[], key: HistoryKey) {
  const i = HISTORY_KEYS.indexOf(key);
  return history.slice(-SPARK_POINTS).map((p) => p.v[i]);
}

const fmt = {
  temp: (v: number | null) => (v === null ? '—' : `${v.toFixed(0)}°`),
  pct: (v: number | null) => (v === null ? '—' : `${v.toFixed(0)}%`),
  w: (v: number | null) => (v === null ? '—' : `${v.toFixed(0)} W`),
  mhz: (v: number | null) => (v === null ? '—' : v >= 1000 ? `${(v / 1000).toFixed(2)} GHz` : `${v.toFixed(0)} MHz`),
  v: (v: number | null) => (v === null ? '—' : `${v.toFixed(3)} V`),
  gb: (v: number | null) => (v === null ? '—' : `${v.toFixed(1)} GB`),
  rate: (v: number | null) => {
    if (v === null) return '—';
    const u = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
    let x = v;
    let i = 0;
    while (x >= 1024 && i < 3) {
      x /= 1024;
      i++;
    }
    return `${x.toFixed(x < 10 && i ? 1 : 0)} ${u[i]}`;
  },
};

const tempTone = (v: number | null, warn: number, crit: number): Tone => (v === null ? 'neutral' : v >= crit ? 'crit' : v >= warn ? 'warn' : 'neutral');

export function Dashboard({
  metrics,
  history,
  alerts,
  disks,
  advanced,
  mode,
  top,
  onGo,
}: {
  metrics: Metrics | null;
  history: HistoryPoint[];
  alerts: ActiveAlert[];
  disks: Disk[] | null;
  advanced: boolean;
  mode: 'safe' | 'full';
  top: TopProcesses | null;
  onGo: (view: 'disks' | 'recorder' | 'sensors') => void;
}) {
  if (!metrics) return null;
  const { cpu, gpu, ram, net } = metrics;
  const cpuHasTemp = cpu.temp !== null;
  const cpuTone = tempTone(cpu.temp, 88, 95);
  const gpuTone = tempTone(gpu.temp, 84, 90);

  return (
    <div className="flex flex-col gap-3">
      <Alerts alerts={alerts} />

      <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))' }}>
        <Tile
          label="Procesor"
          name={cpu.name}
          big={cpuHasTemp ? fmt.temp(cpu.temp) : fmt.pct(cpu.load)}
          bigHint={cpuHasTemp ? 'temperatura' : 'obciążenie'}
          tone={cpuTone}
          spark={<Sparkline values={series(history, cpuHasTemp ? 'cpuTemp' : 'cpuLoad')} tone={cpuTone} minSpan={cpuHasTemp ? 10 : 20} floor={cpuHasTemp ? undefined : 0} />}
          stats={[
            cpuHasTemp && ['Obciążenie', fmt.pct(cpu.load)],
            ['Taktowanie', fmt.mhz(cpu.clock)],
            ['Moc', fmt.w(cpu.power)],
            advanced && ['% bazowego', fmt.pct(cpu.perfPct)],
            advanced && ['Limit (Windows)', fmt.pct(cpu.limitPct)],
            advanced && ['Vcore', fmt.v(cpu.vcore)],
            advanced && ['Do TjMax', cpu.tjDistance === null ? '—' : `${cpu.tjDistance.toFixed(0)} °C`],
          ]}
          note={!cpuHasTemp && mode === 'safe' ? 'Temperatura CPU dostępna w trybie Pełnym.' : undefined}
        />
        <Tile
          label="Karta graficzna"
          name={gpu.name}
          big={fmt.temp(gpu.temp)}
          bigHint="temperatura"
          tone={gpuTone}
          spark={<Sparkline values={series(history, 'gpuTemp')} tone={gpuTone} />}
          stats={[
            ['Obciążenie', fmt.pct(gpu.load)],
            ['Taktowanie', fmt.mhz(gpu.clock)],
            ['Moc', fmt.w(gpu.power)],
            ['VRAM', gpu.vramUsedMB === null ? '—' : `${(gpu.vramUsedMB / 1024).toFixed(1)}${gpu.vramTotalMB ? ` / ${(gpu.vramTotalMB / 1024).toFixed(0)}` : ''} GB`],
            advanced && ['Hot spot', fmt.temp(gpu.hotspot)],
            advanced && ['Pamięć (junction)', fmt.temp(gpu.memJunction)],
            advanced && ['Wentylator', gpu.fanRpm === null ? '—' : `${gpu.fanRpm.toFixed(0)} RPM`],
          ]}
          note={advanced && gpu.reasons !== null ? `NVML: ${gpuReasonList(gpu.reasons).join(', ') || 'pełna prędkość'}` : undefined}
        />
        <Tile
          label="Pamięć RAM"
          name={ram.totalGB ? `${ram.totalGB.toFixed(0)} GB` : null}
          big={fmt.pct(ram.load)}
          bigHint="zajęte"
          tone={(ram.load ?? 0) >= 90 ? 'warn' : 'neutral'}
          spark={<Sparkline values={series(history, 'ramLoad')} floor={0} minSpan={20} tone={(ram.load ?? 0) >= 90 ? 'warn' : 'neutral'} />}
          stats={[
            ['Używane', fmt.gb(ram.usedGB)],
            ['Temperatura', ram.temp === null ? (mode === 'safe' ? 'tryb Pełny' : '—') : `${ram.temp.toFixed(1)} °C`],
          ]}
        />
        <Tile
          label="Sieć"
          name={null}
          big={fmt.rate(net.down)}
          bigHint="pobieranie"
          tone="neutral"
          spark={<Sparkline values={series(history, 'netDown')} floor={0} minSpan={1024} />}
          stats={[['Wysyłanie', fmt.rate(net.up)]]}
        />
      </div>

      <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(380px, 1fr))' }}>
        <DisksTile metrics={metrics} disks={disks} onOpen={() => onGo('disks')} />
        <FansTile metrics={metrics} mode={mode} />
      </div>

      <TopNow top={top} onHistory={() => onGo('recorder')} />
    </div>
  );
}

// ---------- top procesy na żywo ----------

function TopNow({ top, onHistory }: { top: TopProcesses | null; onHistory: () => void }) {
  const col = (title: string, items: TopProc[] | null | undefined, f: (v: number) => string, empty: string) => (
    <div className="min-w-0">
      <div className="pb-1 text-[11px] text-[var(--text-3)]">{title}</div>
      {!items ? (
        <div className="text-[12px] text-[var(--text-3)]">{empty}</div>
      ) : items.length === 0 ? (
        <div className="text-[12px] text-[var(--text-3)]">bezczynność</div>
      ) : (
        items.map((x) => (
          <div key={x.name} className="flex items-baseline justify-between gap-2 text-[12px]">
            <span className="truncate text-[var(--text-2)]" title={x.name}>
              {x.name}
            </span>
            <span className="num flex-none">{f(x.value)}</span>
          </div>
        ))
      )}
    </div>
  );
  return (
    <section className="panel px-4 py-3">
      <div className="flex items-baseline justify-between gap-3 pb-2">
        <span className="label">Najbardziej obciążające procesy · teraz</span>
        <button className="btn btn-ghost h-6 px-2 text-[11px]" onClick={onHistory}>
          Historia (czarna skrzynka)
        </button>
      </div>
      {!top ? (
        <div className="text-[12px] text-[var(--text-3)]">Zbieram dane (lista odświeża się co kilka sekund)…</div>
      ) : (
        <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
          {col('Procesor', top.cpu, (v) => `${v.toFixed(1)}%`, '—')}
          {col('Karta graficzna', top.gpu, (v) => `${v.toFixed(0)}%`, 'Liczniki GPU niedostępne.')}
          {col('Pamięć RAM', top.ram, (v) => (v >= 1024 ? `${(v / 1024).toFixed(1)} GB` : `${v.toFixed(0)} MB`), '—')}
        </div>
      )}
    </section>
  );
}

// ---------- alerty ----------

function Alerts({ alerts }: { alerts: ActiveAlert[] }) {
  return (
    <AnimatePresence initial={false}>
      {alerts.length === 0 ? (
        <motion.div
          key="ok"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="panel flex items-center gap-2.5 px-4 py-2.5 text-[12px] text-[var(--text-2)]"
        >
          <span className="dot ok" />
          Bez dławienia i przegrzewania. Wszystkie podzespoły pracują normalnie.
        </motion.div>
      ) : (
        alerts.map((a) => (
          <motion.div
            key={a.id}
            layout
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: a.active ? 1 : 0.55, y: 0 }}
            exit={{ opacity: 0, height: 0 }}
            className="panel flex items-start gap-3 px-4 py-2.5"
            style={{ borderColor: a.level === 'crit' ? 'rgb(255 59 79 / 0.4)' : 'rgb(245 182 74 / 0.35)' }}
          >
            <span className={`dot mt-1.5 ${a.level === 'info' ? '' : a.level} ${a.active ? 'live' : ''}`} />
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-2">
                <span className="text-[13px] font-medium">{a.title}</span>
                <span className="num text-[11px] text-[var(--text-3)]">
                  {a.level === 'crit' ? 'krytyczne' : 'ostrzeżenie'} · {a.active ? `od ${ago(a.since)}` : `ustąpiło ${ago(a.lastSeen)} temu`}
                </span>
              </div>
              <div className="pt-0.5 text-[12px] leading-relaxed text-[var(--text-2)]">{a.detail}</div>
            </div>
          </motion.div>
        ))
      )}
    </AnimatePresence>
  );
}

function ago(t: number) {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min`;
}

// ---------- kafelki ----------

function Tile({
  label,
  name,
  big,
  bigHint,
  tone,
  spark,
  stats,
  note,
}: {
  label: string;
  name: string | null;
  big: string;
  bigHint: string;
  tone: Tone;
  spark: ReactNode;
  stats: (false | [string, string])[];
  note?: string;
}) {
  const list = stats.filter((x): x is [string, string] => !!x);
  return (
    <section className="panel flex flex-col overflow-hidden">
      <div className="flex items-baseline justify-between gap-3 px-4 pt-3.5">
        <span className="label">{label}</span>
        {name && <span className="truncate text-[11px] text-[var(--text-3)]" title={name}>{name}</span>}
      </div>
      <div className="flex items-end gap-2 px-4 pt-1">
        <span className={`num text-[38px] leading-none font-medium tracking-tight v-${tone === 'neutral' ? 'ok' : tone}`}>{big}</span>
        <span className="pb-1 text-[11px] text-[var(--text-3)]">
          {bigHint}
          {tone !== 'neutral' && <span className={`v-${tone}`}> · {tone === 'crit' ? 'krytycznie' : 'wysoko'}</span>}
        </span>
      </div>
      <div className="px-0 pt-2">{spark}</div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 border-t border-[var(--line)] px-4 py-2.5">
        {list.map(([k, v]) => (
          <div key={k} className="flex items-baseline justify-between gap-2 text-[12px]">
            <span className="truncate text-[var(--text-3)]">{k}</span>
            <span className="num text-[var(--text)]">{v}</span>
          </div>
        ))}
      </div>
      {note && <div className="border-t border-[var(--line)] px-4 py-1.5 text-[11px] text-[var(--text-3)]">{note}</div>}
    </section>
  );
}

function DisksTile({ metrics, disks, onOpen }: { metrics: Metrics; disks: Disk[] | null; onOpen: () => void }) {
  const rows = metrics.disks.map((d) => {
    const full = disks?.find((x) => x.id === d.id);
    return { ...d, verdict: full ? judgeDisk(full) : null, life: full?.lifeRemainingPct ?? null };
  });
  return (
    <section className="panel flex flex-col">
      <div className="flex items-baseline justify-between px-4 pt-3.5 pb-2">
        <span className="label">Dyski</span>
        <button className="btn btn-ghost h-6 px-2 text-[11px]" onClick={onOpen}>
          Szczegóły zdrowia →
        </button>
      </div>
      {rows.length === 0 ? (
        <div className="px-4 pb-4 text-[12px] text-[var(--text-3)]">Dyski są widoczne tylko z uprawnieniami administratora.</div>
      ) : (
        rows.map((d) => (
          <div key={d.id} className="row flex items-center gap-3 border-t border-[var(--line)] px-4 py-2">
            <HealthBadge health={d.verdict?.health ?? 'unknown'} />
            <span className="min-w-0 flex-1 truncate text-[12px]">{d.name}</span>
            {d.life !== null && <span className="num text-[11px] text-[var(--text-3)]">życie {d.life.toFixed(0)}%</span>}
            <span className={`num w-12 text-right text-[13px] v-${d.temp !== null && d.warn !== null && d.temp >= d.warn ? 'warn' : 'ok'}`}>{fmt.temp(d.temp)}</span>
          </div>
        ))
      )}
    </section>
  );
}

export function HealthBadge({ health }: { health: 'good' | 'caution' | 'bad' | 'unknown' }) {
  const cls = health === 'good' ? 'ok' : health === 'caution' ? 'warn' : health === 'bad' ? 'crit' : '';
  return (
    <span className="pill h-5 w-[78px] flex-none justify-center px-2 text-[10px]">
      <span className={`dot ${cls}`} />
      {HEALTH_LABEL[health]}
    </span>
  );
}

function FansTile({ metrics, mode }: { metrics: Metrics; mode: 'safe' | 'full' }) {
  const fans = metrics.fans;
  const max = Math.max(2000, ...fans.map((f) => f.rpm));
  return (
    <section className="panel flex flex-col">
      <div className="flex items-baseline justify-between px-4 pt-3.5 pb-2">
        <span className="label">Wentylatory</span>
        <span className="text-[11px] text-[var(--text-3)]">sterowanie w etapie 4</span>
      </div>
      {fans.length === 0 ? (
        <div className="px-4 pb-4 text-[12px] text-[var(--text-3)]">
          {mode === 'safe' ? 'Wentylatory płyty głównej są widoczne w trybie Pełnym.' : 'Brak odczytów wentylatorów z płyty głównej.'}
        </div>
      ) : (
        fans.map((f) => (
          <div key={f.name} className="row flex items-center gap-3 border-t border-[var(--line)] px-4 py-1.5">
            <span className="w-16 flex-none truncate text-[12px] text-[var(--text-2)]">{f.name.replace('Fan ', 'Went. ')}</span>
            <div className="h-1 flex-1 overflow-hidden rounded-full bg-[var(--line)]">
              <div className="h-full rounded-full bg-[var(--series)] transition-[width] duration-700" style={{ width: `${(f.rpm / max) * 100}%` }} />
            </div>
            <span className="num w-20 text-right text-[12px]">{f.rpm.toFixed(0)} RPM</span>
            {f.control !== null && <span className="num w-10 text-right text-[11px] text-[var(--text-3)]">{f.control.toFixed(0)}%</span>}
          </div>
        ))
      )}
    </section>
  );
}
