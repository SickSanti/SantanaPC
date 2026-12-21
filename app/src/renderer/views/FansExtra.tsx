import { useEffect, useState } from 'react';
import type { DetectedConflict } from '../../shared/conflicts';
import { PROFILE_LABEL, type AppRule, type FanProfile, type FanState, type FanView } from '../../shared/fans';
import type { StressLevel, StressState } from '../../shared/types';

/*
  Dodatki zakładki Wentylatory (etap 7): profile automatyczne, wykrywacz konfliktów, stres-test krzywych.
*/

const PROFILES: FanProfile[] = ['bios', 'quiet', 'balanced', 'performance'];

// ---------- konflikty ----------

export function Conflicts({ list, controlling }: { list: DetectedConflict[]; controlling: boolean }) {
  if (!list.length) return null;
  return (
    <div className="panel flex items-start gap-2.5 px-4 py-3 text-[13px] leading-relaxed" style={{ borderColor: controlling ? 'rgb(245 182 74 / 0.4)' : undefined }}>
      <span className={`dot mt-1.5 ${controlling ? 'warn' : ''}`} />
      <div className="flex-1 text-[var(--text-2)]">
        <span className="text-[var(--text)]">Działa inny program, który może sterować wentylatorami: </span>
        {list.map((c, i) => (
          <span key={c.exe}>
            {i > 0 && ', '}
            <span className="text-[var(--text)]">{c.product}</span> <span className="num text-[12px] text-[var(--text-3)]">({c.exe})</span>
          </span>
        ))}
        .{' '}
        {controlling
          ? 'Dwa programy sterujące tym samym wentylatorem walczą o obroty — wentylator przyspiesza i zwalnia na zmianę. Wyłącz sterowanie w tamtym programie albo wróć tutaj do profilu BIOS.'
          : 'Teraz nie ma konfliktu (profil BIOS — SantanaPC niczym nie steruje). Przed włączeniem profilu wyłącz sterowanie wentylatorami w tamtym programie.'}
      </div>
    </div>
  );
}

// ---------- profile automatyczne ----------

export function AutoProfiles({ st }: { st: FanState }) {
  const [procs, setProcs] = useState<string[] | null>(null);
  const [pick, setPick] = useState('');
  const rules = st.rules;
  const save = (next: AppRule[]) => window.santana.fansSetAuto({ rules: next });
  const add = (exe: string) => {
    if (!exe || rules.some((r) => r.exe.toLowerCase() === exe.toLowerCase())) return;
    save([...rules, { exe, profile: 'performance', enabled: true }]);
    setPick('');
  };
  const loadProcs = async () => setProcs(await window.santana.fansListProcesses());

  return (
    <section className="panel">
      <div className="flex items-baseline justify-between px-4 pt-3 pb-1">
        <span className="label">Profile automatyczne</span>
        <label className="flex items-center gap-2 text-[12px] text-[var(--text-3)]" title="Ile sekund po zamknięciu programu wrócić do profilu podstawowego — gorący procesor nie zostaje nagle z wolnymi wentylatorami.">
          powrót po
          <input
            className="sel num h-6 w-[56px] text-right"
            type="number"
            min={0}
            max={600}
            defaultValue={st.cooldownSec}
            key={st.cooldownSec}
            onBlur={(e) => window.santana.fansSetAuto({ cooldownSec: Number(e.target.value) })}
          />
          s schłodzenia
        </label>
      </div>
      <div className="px-4 pb-2 text-[13px] leading-relaxed text-[var(--text-3)]">
        Gdy uruchomisz wybrany program, wentylatory przełączą się na jego profil. Po zamknięciu wróci profil podstawowy (wybrany u góry). Kolejność na liście = priorytet.
      </div>

      {rules.map((r, i) => (
        <div key={r.exe} className="row flex items-center gap-3 border-t border-[var(--line)] px-4 py-2 text-[13px]">
          <button className="switch" data-on={r.enabled} onClick={() => save(rules.map((x, j) => (j === i ? { ...x, enabled: !x.enabled } : x)))} aria-label="Włącz regułę" />
          <span className="num min-w-0 flex-1 truncate">{r.exe}</span>
          {st.auto?.trigger === r.exe && <span className="text-[12px] text-[var(--accent)]">działa</span>}
          <span className="text-[var(--text-3)]">→</span>
          <select className="sel" value={r.profile} onChange={(e) => save(rules.map((x, j) => (j === i ? { ...x, profile: e.target.value as FanProfile } : x)))}>
            {PROFILES.map((p) => (
              <option key={p} value={p}>
                {PROFILE_LABEL[p]}
              </option>
            ))}
          </select>
          <button className="btn btn-ghost h-6 px-1.5 text-[12px]" disabled={i === 0} onClick={() => save(rules.map((x, j) => (j === i - 1 ? rules[i] : j === i ? rules[i - 1] : x)))} title="Wyżej (ważniejsza)">
            ↑
          </button>
          <button className="btn btn-ghost h-6 px-1.5 text-[12px]" onClick={() => save(rules.filter((_, j) => j !== i))}>
            Usuń
          </button>
        </div>
      ))}

      <div className="flex flex-wrap items-center gap-2 border-t border-[var(--line)] px-4 py-2.5 text-[13px]">
        <span className="text-[var(--text-3)]">Dodaj program</span>
        {procs === null ? (
          <button className="btn h-7 text-[12px]" onClick={loadProcs}>
            Wybierz z uruchomionych…
          </button>
        ) : (
          <>
            <select className="sel max-w-[260px]" value={pick} onChange={(e) => setPick(e.target.value)}>
              <option value="">— uruchomione programy ({procs.length}) —</option>
              {procs.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
            <button className="btn h-7 text-[12px]" disabled={!pick} onClick={() => add(pick)}>
              Dodaj
            </button>
            <button className="btn btn-ghost h-7 text-[12px]" onClick={loadProcs} title="Odśwież listę">
              ↻
            </button>
          </>
        )}
        <button className="btn btn-ghost h-7 text-[12px]" onClick={async () => add((await window.santana.fansPickExe()) ?? '')}>
          Wskaż plik .exe…
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-3 border-t border-[var(--line)] px-4 py-2.5 text-[13px]">
        <button className="switch" data-on={st.fullscreen.enabled} onClick={() => window.santana.fansSetAuto({ fullscreen: { ...st.fullscreen, enabled: !st.fullscreen.enabled } })} aria-label="Dowolna aplikacja pełnoekranowa" />
        <span className="flex-1 text-[var(--text-2)]">Dowolna aplikacja pełnoekranowa (gra, film, prezentacja)</span>
        <span className="text-[var(--text-3)]">→</span>
        <select className="sel" value={st.fullscreen.profile} onChange={(e) => window.santana.fansSetAuto({ fullscreen: { ...st.fullscreen, profile: e.target.value as FanProfile } })}>
          {PROFILES.map((p) => (
            <option key={p} value={p}>
              {PROFILE_LABEL[p]}
            </option>
          ))}
        </select>
      </div>
    </section>
  );
}

// ---------- stres-test ----------

const LEVEL_LABEL: Record<StressLevel, string> = { light: 'lekki (¼ wątków)', medium: 'średni (½ wątków)', high: 'wysoki (wszystkie wątki)' };

export function StressPanel({ cpuTemp, channels }: { cpuTemp: number | null; channels: FanView[] }) {
  const [st, setSt] = useState<StressState | null>(null);
  const [level, setLevel] = useState<StressLevel>('medium');
  const [seconds, setSeconds] = useState<30 | 60>(30);
  const [limit, setLimit] = useState(90);

  useEffect(() => {
    void window.santana.stressGet().then(setSt);
    const off = window.santana.onStress(setSt);
    // Wyjście z zakładki = koniec testu.
    return () => {
      off();
      window.santana.stressStop();
    };
  }, []);

  const running = !!st?.running;
  const left = st?.endsAt ? Math.max(0, Math.ceil((st.endsAt - Date.now()) / 1000)) : 0;
  const progress = st?.startedAt && st.endsAt ? Math.min(1, (Date.now() - st.startedAt) / (st.endsAt - st.startedAt)) : 0;
  const managed = channels.filter((c) => c.managed);

  return (
    <section className="panel" style={{ borderColor: running ? 'rgb(255 59 79 / 0.45)' : undefined }}>
      <div className="flex items-baseline justify-between px-4 pt-3 pb-1">
        <span className="label">Test krzywej (obciążenie CPU)</span>
        {cpuTemp === null && <span className="text-[12px] text-[var(--warn)]">Niedostępny bez temperatury procesora (tryb Pełny).</span>}
      </div>
      {!running ? (
        <div className="flex flex-wrap items-center gap-3 px-4 pb-3 text-[13px]">
          <span className="text-[var(--text-3)]">Intensywność</span>
          <select className="sel" value={level} onChange={(e) => setLevel(e.target.value as StressLevel)}>
            {(['light', 'medium', 'high'] as StressLevel[]).map((l) => (
              <option key={l} value={l}>
                {LEVEL_LABEL[l]}
              </option>
            ))}
          </select>
          <select className="sel" value={seconds} onChange={(e) => setSeconds(Number(e.target.value) as 30 | 60)}>
            <option value={30}>30 s</option>
            <option value={60}>60 s</option>
          </select>
          <span className="text-[var(--text-3)]">przerwij przy</span>
          <select className="sel" value={limit} onChange={(e) => setLimit(Number(e.target.value))}>
            {[90, 85, 80, 75, 70].map((v) => (
              <option key={v} value={v}>
                {v} °C
              </option>
            ))}
          </select>
          <button className="btn ml-auto" disabled={cpuTemp === null} onClick={async () => setSt(await window.santana.stressStart({ level, seconds, limit }))}>
            Testuj krzywą
          </button>
          <div className="w-full text-[12px] leading-snug text-[var(--text-3)]">
            Obciąża procesor, żebyś zobaczył, jak reagują wentylatory. Przerywa się sam przy progu temperatury, przy alarmie termicznym, po schowaniu okna albo wyjściu z tej zakładki.
            {st?.result && (
              <span className={`block pt-1 ${st.result.ok ? 'text-[var(--text-2)]' : 'text-[var(--warn)]'}`}>
                Ostatni test: {st.result.reason}
                {st.maxTemp != null && st.startTemp != null && ` Procesor: ${Math.round(st.startTemp)} → maks. ${Math.round(st.maxTemp)} °C.`}
              </span>
            )}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3 px-4 pb-4">
          <div className="flex items-center gap-4">
            <button
              className="h-14 min-w-[160px] rounded-xl border text-[18px] font-semibold tracking-wide"
              style={{ background: 'rgb(255 59 79 / 0.16)', borderColor: 'rgb(255 59 79 / 0.6)', color: 'var(--crit)' }}
              onClick={() => window.santana.stressStop()}
              autoFocus
            >
              STOP
            </button>
            <div className="flex-1">
              <div className="num flex items-baseline justify-between text-[13px]">
                <span>
                  CPU <span className="text-[20px] font-medium">{st?.lastTemp != null ? Math.round(st.lastTemp) : '—'}</span> °C
                  <span className="text-[var(--text-3)]"> · maks. {st?.maxTemp != null ? Math.round(st.maxTemp) : '—'} °C · próg {st?.limit} °C</span>
                </span>
                <span className="text-[var(--text-3)]">
                  {st?.threads} wątków · zostało {left} s
                </span>
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--line)]">
                <div className="h-full rounded-full bg-[var(--crit)]" style={{ width: `${progress * 100}%`, transition: 'width 0.5s linear' }} />
              </div>
            </div>
          </div>
          {managed.length > 0 ? (
            <div className="num flex flex-wrap gap-x-6 gap-y-1 text-[13px] text-[var(--text-2)]">
              {managed.map((c) => (
                <span key={c.id}>
                  {c.config.name ?? c.name}: {c.rpm != null ? Math.round(c.rpm) : '—'} obr./min · {c.duty != null ? Math.round(c.duty) : '—'}%
                </span>
              ))}
            </div>
          ) : (
            <div className="text-[13px] text-[var(--text-3)]">Żaden wentylator nie jest teraz sterowany przez SantanaPC (profil BIOS albo brak ról) — zobaczysz reakcję BIOS-u.</div>
          )}
        </div>
      )}
    </section>
  );
}
