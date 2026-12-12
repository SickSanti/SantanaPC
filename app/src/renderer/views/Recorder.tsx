import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Incident, IncidentSummary, RecorderData } from '../../shared/types';
import type { TopProc, TopProcesses } from '../../shared/protocol';
import { gpuReasonList } from '../../shared/throttle';
import { TimeChart } from '../components/charts';
import { useSource } from '../lib/source';

/*
  Czarna skrzynka: zapis ostatnich 2 minut przed awarią (albo podgląd na żywo).
  Najważniejsze serie jako osobne małe wykresy (każdy ze swoją osią), reszta w tabeli (zaawansowane).
*/

interface KeyDef {
  label: string;
  match: (c: RecorderData['columns'][number]) => boolean;
  format: (v: number) => string;
  minSpan: number;
  floor?: number;
}

const KEYS: KeyDef[] = [
  { label: 'Temperatura CPU', match: (c) => c.ht === 'Cpu' && c.t === 'Temperature' && /^(CPU Package|Core Max)$/.test(c.n), format: (v) => `${v.toFixed(0)} °C`, minSpan: 10 },
  { label: 'Moc CPU', match: (c) => c.ht === 'Cpu' && c.t === 'Power' && c.n === 'CPU Package', format: (v) => `${v.toFixed(0)} W`, minSpan: 20, floor: 0 },
  { label: 'Obciążenie CPU', match: (c) => c.k === 'sig:cpuUtil', format: (v) => `${v.toFixed(0)}%`, minSpan: 20, floor: 0 },
  { label: 'Napięcie rdzenia CPU (Vcore)', match: (c) => (c.ht === 'Cpu' && c.t === 'Voltage' && /^CPU Core$|SVID/.test(c.n)) || (c.ht === 'SuperIO' && c.n === 'Vcore'), format: (v) => `${v.toFixed(3)} V`, minSpan: 0.05 },
  { label: 'CPU: % taktowania bazowego', match: (c) => c.k === 'sig:cpuPerf', format: (v) => `${v.toFixed(0)}%`, minSpan: 20, floor: 0 },
  { label: 'Temperatura GPU', match: (c) => c.ht.startsWith('Gpu') && c.t === 'Temperature' && c.n === 'GPU Core', format: (v) => `${v.toFixed(0)} °C`, minSpan: 10 },
  { label: 'Moc GPU', match: (c) => c.ht.startsWith('Gpu') && c.t === 'Power' && /GPU Package|Power/.test(c.n), format: (v) => `${v.toFixed(0)} W`, minSpan: 20, floor: 0 },
  { label: 'Obciążenie GPU', match: (c) => c.ht.startsWith('Gpu') && c.t === 'Load' && c.n === 'GPU Core', format: (v) => `${v.toFixed(0)}%`, minSpan: 20, floor: 0 },
  { label: 'Temperatura RAM', match: (c) => c.ht === 'Memory' && c.t === 'Temperature' && /^DIMM/.test(c.n), format: (v) => `${v.toFixed(1)} °C`, minSpan: 4 },
  { label: 'Napięcie +12V', match: (c) => c.ht === 'SuperIO' && c.t === 'Voltage' && /\+12V/.test(c.n), format: (v) => `${v.toFixed(2)} V`, minSpan: 0.2 },
];

export function Recorder({ advanced, focusId }: { advanced: boolean; focusId: string | null }) {
  const src = useSource();
  const ro = src.readOnly;
  const [list, setList] = useState<IncidentSummary[]>([]);
  // Podgląd paczki nie ma „na żywo” (to byłby mój komputer) — tylko zapisane incydenty znajomego.
  const [selected, setSelected] = useState<string | null>(focusId ?? (ro ? null : 'live'));
  const [incident, setIncident] = useState<Incident | null>(null);
  const [live, setLive] = useState<RecorderData | null>(null);

  const reload = useCallback(
    () =>
      src.listIncidents().then((l) => {
        setList(l);
        if (ro) setSelected((cur) => cur ?? l[0]?.id ?? null);
      }),
    [src, ro],
  );
  useEffect(() => {
    void reload();
  }, [reload]);
  useEffect(() => {
    if (focusId) setSelected(focusId);
  }, [focusId]);

  useEffect(() => {
    if (selected === 'live' && !ro) {
      setIncident(null);
      const tick = () => window.santana.recorderLive().then(setLive);
      void tick();
      const id = setInterval(tick, 2000);
      return () => clearInterval(id);
    }
    if (selected && selected !== 'live') void src.getIncident(selected).then(setIncident);
    else setIncident(null);
  }, [selected, src, ro]);

  const data = selected === 'live' && !ro ? live : (incident?.data ?? null);

  const saveTest = async () => {
    const s = await window.santana.saveTestIncident();
    await reload();
    if (s) setSelected(s.id);
  };
  const remove = async (id: string) => {
    await window.santana.deleteIncident(id);
    await reload();
    setSelected('live');
  };

  return (
    <div className="grid gap-3" style={{ gridTemplateColumns: '260px minmax(0, 1fr)' }}>
      <aside className="flex flex-col gap-1.5">
        {!ro && <ListItem active={selected === 'live'} onClick={() => setSelected('live')} title="Na żywo" sub="ostatnie 2 minuty, zapis trwa" dot="ok live" />}
        <div className={`label px-1 pb-1 ${ro ? '' : 'pt-3'}`}>Awarie</div>
        {list.length === 0 && (
          <div className="px-1 text-[12px] leading-relaxed text-[var(--text-3)]">
            {ro ? 'Paczka nie zawiera zapisów Czarnej skrzynki.' : 'Brak zapisanych awarii. Po nieoczekiwanym restarcie albo BSOD pojawi się tu zapis 2 minut przed awarią.'}
          </div>
        )}
        {list.map((i) => (
          <ListItem
            key={i.id}
            active={selected === i.id}
            onClick={() => setSelected(i.id)}
            title={i.kind === 'test' ? 'Zapis testowy' : (i.events.find((e) => e.bugcheck)?.title ?? i.events[0]?.title ?? 'Awaria')}
            sub={new Date(i.at).toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'short' })}
            dot={i.kind === 'test' ? '' : 'crit'}
          />
        ))}
        {advanced && !ro && (
          <button className="btn btn-ghost mt-3 justify-start text-left" onClick={saveTest} title="Zapisuje bieżące 2 minuty jako incydent — do sprawdzenia, czy czarna skrzynka działa.">
            + Zapisz test teraz
          </button>
        )}
      </aside>

      <div className="flex min-w-0 flex-col gap-3">
        {incident && <IncidentHeader inc={incident} onDelete={ro ? null : () => remove(incident.id)} />}
        {selected === 'live' && (
          <div className="panel px-4 py-3 text-[12px] leading-relaxed text-[var(--text-2)]">
            Czarna skrzynka cały czas zapisuje ostatnie 2 minuty na dysk (co sekundę). Gdy komputer zrestartuje się nagle albo pokaże niebieski ekran,
            po ponownym uruchomieniu SantanaPC pokaże, co działo się tuż przed awarią: temperatury, moc, napięcia i obciążenie.
          </div>
        )}
        {!data || !data.t.length ? (
          <div className="panel px-5 py-6 text-[13px] text-[var(--text-2)]">Brak danych.</div>
        ) : (
          <Charts data={data} advanced={advanced} />
        )}
      </div>
    </div>
  );
}

function ListItem({ active, onClick, title, sub, dot }: { active: boolean; onClick: () => void; title: string; sub: string; dot: string }) {
  return (
    <button
      onClick={onClick}
      className="flex items-start gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors"
      style={{ borderColor: active ? 'var(--line-2)' : 'transparent', background: active ? 'var(--panel-2)' : 'transparent' }}
    >
      <span className={`dot mt-1.5 ${dot}`} />
      <span className="min-w-0">
        <span className="block truncate text-[12px]">{title}</span>
        <span className="num block text-[11px] text-[var(--text-3)]">{sub}</span>
      </span>
    </button>
  );
}

function IncidentHeader({ inc, onDelete }: { inc: Incident; onDelete: (() => void) | null }) {
  const gap = inc.events.length ? Math.round((inc.at - inc.lastSampleAt) / 1000) : null;
  return (
    <section className="panel px-4 py-3" style={{ borderColor: inc.kind === 'crash' ? 'rgb(255 59 79 / 0.35)' : undefined }}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-[14px] font-medium">{inc.kind === 'test' ? 'Zapis testowy' : 'Awaria systemu'}</div>
          <div className="num pt-0.5 text-[11px] text-[var(--text-3)]">
            ostatnia próbka: {new Date(inc.lastSampleAt).toLocaleString('pl-PL')}
            {gap !== null && gap > 0 && ` · system wstał ${fmtGap(gap)} później`}
          </div>
        </div>
        {onDelete && (
          <button className="btn btn-ghost h-7 text-[11px]" onClick={onDelete}>
            Usuń
          </button>
        )}
      </div>
      {inc.events.length > 0 && (
        <div className="flex flex-col gap-1.5 pt-3">
          {inc.events.map((e, i) => (
            <div key={i} className="flex items-baseline gap-3 text-[12px]">
              <span className="num w-[150px] flex-none text-[var(--text-3)]">{new Date(e.time).toLocaleString('pl-PL')}</span>
              <span className="num w-[110px] flex-none text-[var(--text-3)]">
                {e.provider.replace('Microsoft-Windows-', '')} {e.id}
              </span>
              <span className="text-[var(--text-2)]">
                {e.title}
                {e.bugcheck && <span className="num text-[var(--crit)]"> · kod {e.bugcheck}</span>}
              </span>
            </div>
          ))}
          <div className="pt-1 text-[11px] text-[var(--text-3)]">Analiza kodu błędu i zrzutu pamięci: zakładka Diagnostyka.</div>
        </div>
      )}
    </section>
  );
}

function fmtGap(s: number) {
  if (s < 120) return `${s} s`;
  if (s < 7200) return `${Math.round(s / 60)} min`;
  return `${Math.round(s / 3600)} h`;
}

function Charts({ data, advanced }: { data: RecorderData; advanced: boolean }) {
  const charts = useMemo(
    () =>
      KEYS.map((k) => {
        const idx = data.columns.findIndex(k.match);
        return idx < 0 ? null : { def: k, values: data.series[idx] };
      }).filter((x): x is { def: KeyDef; values: (number | null)[] } => !!x && x.values.some((v) => v !== null)),
    [data],
  );

  const gpuIdx = data.columns.findIndex((c) => c.k === 'sig:gpuReasons');
  const gpuEvents = useMemo(() => {
    if (gpuIdx < 0) return [];
    const set = new Set<string>();
    for (const v of data.series[gpuIdx]) for (const r of gpuReasonList(v)) if (!/bezczynność|limit mocy|ekranu|aplikację/.test(r)) set.add(r);
    return [...set];
  }, [data, gpuIdx]);

  const [hover, setHover] = useState<number | null>(null);
  // Nowe dane (np. odświeżenie podglądu na żywo) — kursor poza zakresem znika.
  const hoverIdx = hover !== null && hover < data.t.length ? hover : null;

  return (
    <>
      <div className="num text-[11px] text-[var(--text-3)]">
        {data.t.length} próbek · {new Date(data.t[0]).toLocaleTimeString('pl-PL')} – {new Date(data.t[data.t.length - 1]).toLocaleTimeString('pl-PL')} · tryb{' '}
        {data.mode === 'full' ? 'Pełny' : 'Anti-Cheat'}
      </div>
      {gpuEvents.length > 0 && (
        <div className="panel flex items-center gap-2.5 px-4 py-2 text-[12px]" style={{ borderColor: 'rgb(245 182 74 / 0.35)' }}>
          <span className="dot warn" />
          Karta graficzna zgłaszała w tym czasie: {gpuEvents.join(', ')}.
        </div>
      )}
      <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(380px, 1fr))' }}>
        {charts.map(({ def, values }) => (
          <TimeChart
            key={def.label}
            t={data.t}
            values={values}
            label={def.label}
            format={def.format}
            minSpan={def.minSpan}
            floor={def.floor}
            hover={hoverIdx}
            onHover={setHover}
          />
        ))}
      </div>
      <TopPanel data={data} index={hoverIdx} />
      {advanced && <AllColumns data={data} />}
    </>
  );
}

/** Top procesy w punkcie czasu pod kursorem (bez kursora: ostatnia próbka). */
function TopPanel({ data, index }: { data: RecorderData; index: number | null }) {
  const top = data.top;
  if (!top) {
    return (
      <div className="panel px-4 py-3 text-[12px] text-[var(--text-3)]">
        Ten zapis nie zawiera listy procesów (powstał w starszej wersji SantanaPC).
      </div>
    );
  }
  // Szukamy najbliższej próbki z listą procesów (pierwsza próbka po starcie czujników jej nie ma).
  const want = index ?? top.length - 1;
  let i = want;
  while (i > 0 && !top[i]) i--;
  const p: TopProcesses | null = top[i] ?? null;
  const end = data.t[data.t.length - 1];
  const ago = Math.round((end - data.t[want]) / 1000);
  return (
    <section className="panel px-4 py-3">
      <div className="flex items-baseline justify-between gap-3 pb-2">
        <span className="label">Najbardziej obciążające procesy</span>
        <span className="num text-[11px] text-[var(--text-3)]">
          {new Date(data.t[want]).toLocaleTimeString('pl-PL')} · {ago === 0 ? 'koniec zapisu' : `${ago} s przed końcem`}
          {index === null && ' · najedź na wykres, żeby wybrać chwilę'}
        </span>
      </div>
      {!p ? (
        <div className="text-[12px] text-[var(--text-3)]">Brak danych o procesach w tej chwili.</div>
      ) : (
        <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
          <TopList title="Procesor" items={p.cpu} format={(v) => `${v.toFixed(1)}%`} />
          <TopList title="Karta graficzna" items={p.gpu} format={(v) => `${v.toFixed(0)}%`} empty="Liczniki GPU niedostępne." />
          <TopList title="Pamięć RAM" items={p.ram} format={(v) => (v >= 1024 ? `${(v / 1024).toFixed(1)} GB` : `${v.toFixed(0)} MB`)} />
        </div>
      )}
    </section>
  );
}

function TopList({ title, items, format, empty }: { title: string; items: TopProc[] | null; format: (v: number) => string; empty?: string }) {
  return (
    <div className="min-w-0">
      <div className="pb-1 text-[11px] text-[var(--text-3)]">{title}</div>
      {!items ? (
        <div className="text-[12px] text-[var(--text-3)]">{empty ?? '—'}</div>
      ) : items.length === 0 ? (
        <div className="text-[12px] text-[var(--text-3)]">bezczynność</div>
      ) : (
        items.map((x) => (
          <div key={x.name} className="flex items-baseline justify-between gap-2 text-[12px]">
            <span className="truncate text-[var(--text-2)]" title={x.name}>
              {x.name}
            </span>
            <span className="num flex-none">{format(x.value)}</span>
          </div>
        ))
      )}
    </div>
  );
}

function AllColumns({ data }: { data: RecorderData }) {
  const rows = data.columns.map((c, i) => {
    const vals = data.series[i].filter((v): v is number => v !== null);
    return {
      c,
      last: data.series[i][data.series[i].length - 1],
      min: vals.length ? Math.min(...vals) : null,
      max: vals.length ? Math.max(...vals) : null,
    };
  });
  const f = (v: number | null | undefined) => (v === null || v === undefined ? '—' : Number.isInteger(v) ? String(v) : v.toFixed(2));
  return (
    <details className="panel">
      <summary className="label cursor-default px-4 py-2.5">Wszystkie zapisane kolumny ({rows.length})</summary>
      <div className="num grid grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_80px_80px_80px] gap-x-3 px-4 pb-3 text-[11px]">
        <span className="text-[var(--text-3)]">Urządzenie</span>
        <span className="text-[var(--text-3)]">Czujnik</span>
        <span className="text-right text-[var(--text-3)]">ostatnia</span>
        <span className="text-right text-[var(--text-3)]">min</span>
        <span className="text-right text-[var(--text-3)]">max</span>
        {rows.map((r) => (
          <div key={r.c.k} className="contents">
            <span className="truncate text-[var(--text-3)]">{r.c.h}</span>
            <span className="truncate text-[var(--text-2)]">
              {r.c.n} <span className="text-[var(--text-3)]">· {r.c.t}</span>
            </span>
            <span className="text-right">{f(r.last)}</span>
            <span className="text-right text-[var(--text-3)]">{f(r.min)}</span>
            <span className="text-right text-[var(--text-3)]">{f(r.max)}</span>
          </div>
        ))}
      </div>
    </details>
  );
}
