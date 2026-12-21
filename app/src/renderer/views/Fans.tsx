import { useEffect, useMemo, useRef, useState } from 'react';
import { AutoProfiles, Conflicts, StressPanel } from './FansExtra';
import { motion } from 'motion/react';
import {
  curveFor,
  DEFAULT_HYSTERESIS,
  DEFAULT_RESPONSE,
  evalCurve,
  floorFor,
  presetFor,
  PROFILE_LABEL,
  ROLE_LABEL,
  SOURCE_LABEL,
  type CurvePoint,
  type CurveProfile,
  type FanProfile,
  type FanRole,
  type FanSource,
  type FanState,
  type FanView,
} from '../../shared/fans';

/*
  Wentylatory. Uniwersalnie: lista kanałów pochodzi z wykrywania, nie z bazy płyt.
  Kanał bez roli = steruje BIOS. Pompa = zawsze BIOS.
*/

const PROFILES: FanProfile[] = ['bios', 'quiet', 'balanced', 'performance'];

export function displayName(ch: FanView): string {
  if (ch.config.name) return ch.config.name;
  const n = /#(\d+)/.exec(ch.name)?.[1];
  if (ch.kind === 'board' && n) return `Złącze ${n}`;
  if (ch.kind === 'gpu') return ch.name.replace(/^GPU Fan/, 'Wentylator karty');
  return ch.name;
}

const hasFan = (c: FanView) => (c.rpm ?? 0) > 0 || (c.calibration?.maxRpm ?? 0) > 0 || !!c.config.role;

export function Fans({ advanced = true, onAdvanced }: { advanced?: boolean; onAdvanced?: () => void }) {
  const [st, setSt] = useState<FanState | null>(null);
  const [showEmpty, setShowEmpty] = useState(false);
  useEffect(() => {
    void window.santana.fansGet().then((s) => s && setSt(s));
    return window.santana.onFans(setSt);
  }, []);

  if (!st) return <div className="panel px-5 py-6 text-[14px] text-[var(--text-2)]">Czekam na czujniki…</div>;
  if (!st.available)
    return (
      <div className="panel px-5 py-5 text-[14px] leading-relaxed text-[var(--text-2)]">
        Nie znaleziono wentylatorów, którymi można sterować.
        {st.note ? <p className="pt-2">{st.note}</p> : <p className="pt-2">Na wielu laptopach wentylatorami steruje wyłącznie producent — wtedy SantanaPC może je tylko odczytywać.</p>}
      </div>
    );

  if (!advanced) return <SimpleFans st={st} onAdvanced={onAdvanced} />;

  const active = st.channels.filter(hasFan);
  const empty = st.channels.filter((c) => !hasFan(c));
  const curveProfile = st.profile === 'bios' ? null : (st.profile as CurveProfile);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="seg">
          {PROFILES.map((p) => (
            <button key={p} onClick={() => window.santana.fansSetProfile(p)} className={`seg-item ${st.profile === p ? 'seg-on' : ''}`} title={st.auto ? 'Ręczny wybór wyłącza profil automatyczny do zamknięcia programu.' : undefined}>
              {st.profile === p && <motion.span layoutId="fan-profile" className="seg-pill" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
              <span className="relative">{PROFILE_LABEL[p]}</span>
            </button>
          ))}
        </div>
        {st.profile !== 'bios' && (
          <button className="btn" onClick={() => window.santana.fansSetProfile('bios')} title="Natychmiast oddaj wszystkie wentylatory BIOS-owi">
            Przywróć BIOS
          </button>
        )}
        <span className="num ml-auto flex gap-4 text-[13px] text-[var(--text-2)]">
          <span>CPU {st.cpuTemp != null ? `${st.cpuTemp.toFixed(0)} °C` : '—'}</span>
          <span>GPU {st.gpuTemp != null ? `${st.gpuTemp.toFixed(0)} °C` : '—'}</span>
        </span>
      </div>

      {st.auto && (
        <div className="panel flex items-center gap-2.5 px-4 py-2.5 text-[13px]" style={{ borderColor: 'rgb(125 211 252 / 0.35)' }}>
          <span className="dot live" style={{ background: 'var(--accent)' }} />
          <span className="flex-1 text-[var(--text-2)]">
            Profil automatyczny <span className="text-[var(--text)]">{PROFILE_LABEL[st.auto.profile]}</span> — {st.auto.trigger}
            {st.auto.revertAt ? (
              <> zamknięty, powrót do „{PROFILE_LABEL[st.baseProfile]}” za <Countdown at={st.auto.revertAt} /></>
            ) : (
              <> działa. Po zamknięciu wróci „{PROFILE_LABEL[st.baseProfile]}” (po {st.cooldownSec} s schłodzenia).</>
            )}
          </span>
        </div>
      )}
      <Conflicts list={st.conflicts} controlling={st.profile !== 'bios'} />

      {st.emergency && (
        <div className="panel flex items-center gap-2.5 px-4 py-3 text-[14px]" style={{ borderColor: 'rgb(255 59 79 / 0.45)' }}>
          <span className="dot crit" /> Wysoka temperatura — sterowane wentylatory pracują na 100%, dopóki temperatura nie spadnie.
        </div>
      )}
      {st.recoveredFromCrash && (
        <div className="panel flex items-start gap-2.5 px-4 py-3 text-[13px] leading-relaxed text-[var(--text-2)]">
          <span className="dot warn mt-1.5" />
          Poprzednia sesja zakończyła się, gdy SantanaPC sterowało wentylatorami. Jeśli któryś pracuje dziwnie w profilu BIOS — uruchom komputer ponownie, BIOS przejmie je wtedy w pełni.
        </div>
      )}
      {st.note && (
        <div className="panel flex items-start gap-2.5 px-4 py-3 text-[13px] text-[var(--text-2)]">
          <span className="dot warn mt-1" /> {st.note}
        </div>
      )}
      {st.lastEvent && Date.now() - st.lastEvent.at < 60_000 && st.lastEvent.kind !== 'emergency' && (
        <div className="panel px-4 py-2.5 text-[13px] text-[var(--text-2)]">{st.lastEvent.message}</div>
      )}
      {st.profile === 'bios' ? (
        <p className="text-[13px] leading-relaxed text-[var(--text-3)]">
          Profil BIOS: SantanaPC niczym nie steruje, tylko pokazuje obroty. Nadaj wentylatorom role, a potem wybierz Cichy, Zrównoważony albo Wydajny.
        </p>
      ) : (
        !active.some((c) => c.config.role && c.config.role !== 'pump' && c.config.role !== 'none') && (
          <p className="text-[13px] leading-relaxed text-[var(--warn)]">Żaden wentylator nie ma jeszcze roli — wszystkimi nadal steruje BIOS. Wybierz rolę przy wentylatorze poniżej.</p>
        )
      )}

      {active.map((ch) => (
        <FanCard key={ch.id} ch={ch} profile={curveProfile} busyOther={st.channels.some((c) => c.busy && c.id !== ch.id)} sensors={st.tempSensors} />
      ))}

      <AutoProfiles st={st} />
      <StressPanel cpuTemp={st.cpuTemp} channels={active} />

      {empty.length > 0 && (
        <section className="panel">
          <button className="flex w-full items-center justify-between px-4 py-3 text-left" onClick={() => setShowEmpty((v) => !v)}>
            <span className="label">Puste złącza ({empty.length})</span>
            <span className="text-[12px] text-[var(--text-3)]">{showEmpty ? 'Zwiń' : 'Pokaż'}</span>
          </button>
          {showEmpty &&
            empty.map((ch) => (
              <div key={ch.id} className="flex items-center gap-3 border-t border-[var(--line)] px-4 py-2.5 text-[13px]">
                <span className="text-[var(--text-2)]">{displayName(ch)}</span>
                <span className="text-[var(--text-3)]">{ch.hardware} · 0 obr./min</span>
                <button className="btn btn-ghost ml-auto h-7 text-[12px]" disabled={ch.busy} onClick={() => window.santana.fansCalibrate(ch.id)}>
                  Sprawdź, czy coś tu jest
                </button>
              </div>
            ))}
        </section>
      )}
    </div>
  );
}

// ---------- tryb zwykły: tylko gotowe profile ----------

const PROFILE_DESC: Record<FanProfile, string> = {
  bios: 'Wentylatorami steruje płyta główna, tak jak bez SantanaPC.',
  quiet: 'Jak najciszej. Wentylatory przyspieszają dopiero przy wyższej temperaturze.',
  balanced: 'Rozsądny kompromis między hałasem a temperaturą. Dobry na co dzień.',
  performance: 'Najchłodniej. Wentylatory kręcą się szybciej już przy niewielkim obciążeniu.',
};

function SimpleFans({ st, onAdvanced }: { st: FanState; onAdvanced?: () => void }) {
  const controlled = st.channels.some((c) => c.config.role && c.config.role !== 'pump' && c.config.role !== 'none');
  const t = (v: number | null) => (v != null ? `${v.toFixed(0)}°C` : '—');
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
        {PROFILES.map((p) => {
          const on = st.profile === p;
          return (
            <button
              key={p}
              onClick={() => window.santana.fansSetProfile(p)}
              className="panel flex flex-col items-start gap-2 px-5 py-5 text-left transition-colors hover:border-[var(--line-2)]"
              style={on ? { borderColor: 'var(--accent)', background: 'var(--panel-2)', boxShadow: 'inset 0 0 0 1px var(--accent)' } : undefined}
            >
              <span className="flex w-full items-center justify-between gap-2">
                <span className="text-[18px] font-semibold">{PROFILE_LABEL[p]}</span>
                {on && <span className="text-[13px] text-[var(--accent)]">wybrany</span>}
              </span>
              <span className="text-[14px] leading-snug text-[var(--text-2)]">{PROFILE_DESC[p]}</span>
            </button>
          );
        })}
      </div>

      <section className="panel flex flex-wrap items-center gap-x-10 gap-y-3 px-6 py-4">
        <div>
          <div className="text-[13px] text-[var(--text-2)]">Procesor</div>
          <div className="num text-[30px] font-medium">{t(st.cpuTemp)}</div>
        </div>
        <div>
          <div className="text-[13px] text-[var(--text-2)]">Karta graficzna</div>
          <div className="num text-[30px] font-medium">{t(st.gpuTemp)}</div>
        </div>
        {st.auto && (
          <div className="min-w-[240px] flex-1 text-[14px] text-[var(--text-2)]">
            Teraz działa profil <b className="text-[var(--text)]">{PROFILE_LABEL[st.auto.profile]}</b>, bo działa {st.auto.trigger}.
          </div>
        )}
      </section>

      {st.emergency && (
        <div className="panel flex items-center gap-3 px-5 py-4 text-[14px]" style={{ borderColor: 'rgb(255 59 79 / 0.45)' }}>
          <span className="dot crit" /> Wysoka temperatura: wentylatory pracują na 100%, dopóki komputer się nie schłodzi.
        </div>
      )}
      {st.profile !== 'bios' && !controlled && (
        <div className="panel flex flex-wrap items-center gap-3 px-5 py-4 text-[14px]" style={{ borderColor: 'rgb(245 182 74 / 0.4)' }}>
          <span className="dot warn" />
          <span className="flex-1 text-[var(--text-2)]">
            Wentylatory nie są jeszcze przypisane (procesor, obudowa, karta graficzna), więc nadal steruje nimi BIOS. Ustawisz to raz w trybie zaawansowanym.
          </span>
          {onAdvanced && (
            <button className="btn" onClick={onAdvanced}>
              Włącz tryb zaawansowany
            </button>
          )}
        </div>
      )}
      {st.conflicts.length > 0 && st.profile !== 'bios' && (
        <div className="panel flex items-center gap-3 px-5 py-4 text-[14px] text-[var(--text-2)]" style={{ borderColor: 'rgb(245 182 74 / 0.4)' }}>
          <span className="dot warn" />
          {st.conflicts.map((x) => x.product).join(', ')} też steruje wentylatorami. Zamknij go albo wybierz profil BIOS.
        </div>
      )}
    </div>
  );
}

// ---------- karta wentylatora ----------

function FanCard({ ch, profile, busyOther, sensors }: { ch: FanView; profile: CurveProfile | null; busyOther: boolean; sensors: FanState['tempSensors'] }) {
  const [name, setName] = useState(displayName(ch));
  useEffect(() => setName(displayName(ch)), [ch.config.name]); // eslint-disable-line react-hooks/exhaustive-deps
  const role = ch.config.role;
  const cal = ch.calibration;
  const calibrating = cal?.phase === 'running' && ch.busy;
  const controllable = role === 'cpu' || role === 'case' || role === 'gpu';

  return (
    <section className="panel">
      <div className="flex flex-wrap items-center gap-3 px-4 pt-3.5 pb-3">
        <span className={`dot ${ch.managed ? 'live' : ''}`} style={ch.managed ? undefined : { background: 'var(--text-3)' }} />
        <input
          className="min-w-0 flex-1 bg-transparent text-[15px] font-medium outline-none focus:underline"
          value={name}
          maxLength={40}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => name !== displayName(ch) && window.santana.fansSetChannel(ch.id, { name })}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          aria-label="Nazwa wentylatora"
        />
        <span className="num text-[20px] font-medium tabular-nums">
          {ch.rpm != null ? Math.round(ch.rpm).toLocaleString('pl-PL') : '—'}
          <span className="pl-1 text-[12px] text-[var(--text-3)]">obr./min</span>
        </span>
        <span className="num w-[120px] text-right text-[13px] text-[var(--text-2)]">
          moc {ch.duty != null ? `${Math.round(ch.duty)}%` : '—'}
          {ch.managed && ch.target != null && Math.abs(ch.target - (ch.duty ?? 0)) >= 2 && <span className="text-[var(--text-3)]"> → {ch.target}%</span>}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-[var(--line)] px-4 py-2.5 text-[13px]">
        <span className="text-[var(--text-3)]">Rola</span>
        <select className="sel" value={role ?? ''} onChange={(e) => window.santana.fansSetChannel(ch.id, { role: e.target.value as FanRole })}>
          {!role && <option value="">— wybierz —</option>}
          {(['cpu', 'case', 'gpu', 'pump', 'none'] as FanRole[])
            .filter((r) => (ch.kind === 'gpu' ? r === 'gpu' || r === 'none' : r !== 'gpu'))
            .map((r) => (
              <option key={r} value={r}>
                {ROLE_LABEL[r]}
              </option>
            ))}
        </select>
        {controllable && (
          <>
            <span className="pl-2 text-[var(--text-3)]">reaguje na</span>
            <select className="sel" value={ch.config.source ?? 'max'} onChange={(e) => window.santana.fansSetChannel(ch.id, { source: e.target.value as FanSource })}>
              {(['cpu', 'gpu', 'max', 'custom'] as FanSource[]).map((s) => (
                <option key={s} value={s}>
                  {SOURCE_LABEL[s]}
                </option>
              ))}
            </select>
          </>
        )}
        <span className="ml-auto flex gap-2">
          <button className="btn btn-ghost h-7 text-[12px]" disabled={ch.busy || busyOther} onClick={() => window.santana.fansIdentify(ch.id)} title="Rozkręca ten wentylator na 5 sekund">
            Pokaż, który to
          </button>
          {calibrating ? (
            <button className="btn h-7 text-[12px]" onClick={() => window.santana.fansCancelCalibration()}>
              Przerwij kalibrację
            </button>
          ) : (
            <button className="btn h-7 text-[12px]" disabled={ch.busy || busyOther || !ch.fanSensorId} onClick={() => window.santana.fansCalibrate(ch.id)} title="Mierzy obroty przy różnych mocach (ok. 1 minuty)">
              {cal?.phase === 'done' ? 'Kalibruj ponownie' : 'Kalibruj'}
            </button>
          )}
        </span>
      </div>

      {role === 'pump' && <div className="border-t border-[var(--line)] px-4 py-2.5 text-[13px] text-[var(--text-2)]">Pompą zawsze steruje BIOS — zbyt wolna pompa grozi przegrzaniem procesora.</div>}
      {role === 'gpu' && !profile && <div className="border-t border-[var(--line)] px-4 py-2.5 text-[13px] text-[var(--text-3)]">W profilu BIOS wentylatorami karty steruje sterownik karty.</div>}
      {ch.busy && !calibrating && <div className="border-t border-[var(--line)] px-4 py-2.5 text-[13px] text-[var(--text-2)]">Rozkręcam na 5 sekund — posłuchaj albo zajrzyj do obudowy.</div>}

      {cal && (cal.phase === 'running' || cal.points.length > 0 || cal.message) && <CalibrationView cal={cal} running={calibrating} />}

      {controllable && <Smoothing ch={ch} sensors={sensors} />}

      {profile && controllable && <CurveEditor ch={ch} profile={profile} />}
    </section>
  );
}

// ---------- płynność i źródło ----------

function Countdown({ at }: { at: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => tick((x) => x + 1), 500);
    return () => clearInterval(id);
  }, []);
  return <span className="num">{Math.max(0, Math.ceil((at - Date.now()) / 1000))} s</span>;
}

function Smoothing({ ch, sensors }: { ch: FanView; sensors: FanState['tempSensors'] }) {
  const hyst = ch.config.hysteresis ?? DEFAULT_HYSTERESIS;
  const resp = ch.config.response ?? DEFAULT_RESPONSE;
  const custom = ch.config.source === 'custom';
  const chosen = new Set(ch.config.sensors ?? []);
  const groups = useMemo(() => {
    const m = new Map<string, FanState['tempSensors']>();
    for (const s of sensors) m.set(s.hardware, [...(m.get(s.hardware) ?? []), s]);
    return [...m.entries()];
  }, [sensors]);
  const toggle = (id: string) => {
    const next = new Set(chosen);
    if (next.has(id)) next.delete(id);
    else if (next.size < 8) next.add(id);
    window.santana.fansSetChannel(ch.id, { sensors: [...next] });
  };
  return (
    <div className="border-t border-[var(--line)] px-4 py-2.5 text-[13px]">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <label className="flex items-center gap-2" title="Wentylator zwalnia dopiero, gdy temperatura spadnie o tyle stopni. Krótkie skoki obciążenia nie „pompują” obrotów.">
          <span className="text-[var(--text-3)]">Histereza</span>
          <input type="range" min={0} max={10} step={0.5} defaultValue={hyst} key={`h${hyst}`} onPointerUp={(e) => window.santana.fansSetChannel(ch.id, { hysteresis: Number((e.target as HTMLInputElement).value) })} onKeyUp={(e) => window.santana.fansSetChannel(ch.id, { hysteresis: Number((e.target as HTMLInputElement).value) })} />
          <span className="num w-[44px] text-[var(--text-2)]">{hyst} °C</span>
        </label>
        <label className="flex items-center gap-2" title="Jak szybko wentylator reaguje na zmianę temperatury. Większa wartość = spokojniejsza praca.">
          <span className="text-[var(--text-3)]">Czas reakcji</span>
          <input type="range" min={1} max={10} step={0.5} defaultValue={resp} key={`r${resp}`} onPointerUp={(e) => window.santana.fansSetChannel(ch.id, { response: Number((e.target as HTMLInputElement).value) })} onKeyUp={(e) => window.santana.fansSetChannel(ch.id, { response: Number((e.target as HTMLInputElement).value) })} />
          <span className="num w-[36px] text-[var(--text-2)]">{resp} s</span>
        </label>
        {ch.sourceTemp != null && <span className="num ml-auto text-[12px] text-[var(--text-3)]">temperatura dla krzywej: {ch.sourceTemp.toFixed(1)} °C</span>}
      </div>
      {custom && (
        <div className="pt-2.5">
          <div className="flex items-center gap-3 pb-1.5">
            <span className="text-[var(--text-3)]">Czujniki ({chosen.size}/8)</span>
            <select className="sel" value={ch.config.sensorMode ?? 'max'} onChange={(e) => window.santana.fansSetChannel(ch.id, { sensorMode: e.target.value as 'max' | 'avg' })}>
              <option value="max">najcieplejszy z wybranych</option>
              <option value="avg">średnia z wybranych</option>
            </select>
            {chosen.size === 0 && <span className="text-[var(--warn)]">Wybierz co najmniej jeden — do tego czasu steruje BIOS.</span>}
          </div>
          <div className="scroll grid max-h-[180px] gap-x-6 overflow-y-auto" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))' }}>
            {groups.map(([hw, list]) => (
              <div key={hw} className="py-1">
                <div className="truncate pb-0.5 text-[12px] text-[var(--text-3)]">{hw}</div>
                {list.map((s) => (
                  <label key={s.id} className="flex items-center gap-2 py-0.5">
                    <input type="checkbox" checked={chosen.has(s.id)} onChange={() => toggle(s.id)} />
                    <span className="flex-1 truncate text-[var(--text-2)]">{s.name}</span>
                    <span className="num text-[12px] text-[var(--text-3)]">{s.value != null ? `${s.value.toFixed(0)} °C` : '—'}</span>
                  </label>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ---------- kalibracja ----------

function CalibrationView({ cal, running }: { cal: NonNullable<FanView['calibration']>; running: boolean }) {
  const pts = [...cal.points].sort((a, b) => a.duty - b.duty);
  const maxRpm = Math.max(500, ...pts.map((p) => p.rpm));
  const W = 260;
  const H = 70;
  const x = (d: number) => 4 + (d / 100) * (W - 8);
  const y = (r: number) => H - 4 - (r / maxRpm) * (H - 12);
  return (
    <div className="flex flex-wrap items-center gap-4 border-t border-[var(--line)] px-4 py-3">
      <div className="min-w-[220px] flex-1 text-[13px] leading-relaxed">
        <div className="label pb-1">Kalibracja</div>
        {running && (
          <div className="mb-2 h-1 w-full overflow-hidden rounded bg-[var(--line)]">
            <motion.div className="h-full bg-[var(--series)]" animate={{ width: `${Math.round(cal.progress * 100)}%` }} />
          </div>
        )}
        <div className={cal.phase === 'aborted' || cal.phase === 'error' ? 'text-[var(--warn)]' : 'text-[var(--text-2)]'}>{cal.message}</div>
        {cal.phase === 'done' && cal.maxRpm ? (
          <div className="num pt-1 text-[12px] text-[var(--text-3)]">
            zakres {Math.round(Math.min(...pts.filter((p) => p.rpm > 0).map((p) => p.rpm)))}–{Math.round(cal.maxRpm)} obr./min ·{' '}
            {pts.some((p) => p.rpm === 0)
              ? `zatrzymuje się poniżej ${cal.stopDuty}%${cal.startDuty ? `, rusza od ${cal.startDuty}%` : ''}`
              : `nie zatrzymuje się nawet przy ${Math.round(pts[0]?.duty ?? 0)}%`}
          </div>
        ) : null}
      </div>
      {pts.length > 1 && (
        <svg width={W} height={H} className="flex-none" role="img" aria-label="Obroty w zależności od mocy">
          <line x1={4} x2={W - 4} y1={H - 4} y2={H - 4} stroke="var(--line-2)" />
          <polyline points={pts.map((p) => `${x(p.duty)},${y(p.rpm)}`).join(' ')} fill="none" stroke="var(--series)" strokeWidth={2} strokeLinejoin="round" />
          {pts.map((p) => (
            <circle key={p.duty} cx={x(p.duty)} cy={y(p.rpm)} r={2.5} fill="var(--series)">
              <title>{`${p.duty}% → ${Math.round(p.rpm)} obr./min`}</title>
            </circle>
          ))}
          <text x={4} y={10} className="num" fontSize={11} fill="var(--text-3)">
            {Math.round(maxRpm)} obr./min
          </text>
          <text x={W - 4} y={H - 7} textAnchor="end" className="num" fontSize={11} fill="var(--text-3)">
            100%
          </text>
        </svg>
      )}
    </div>
  );
}

// ---------- edytor krzywej ----------

const T0 = 20;
const T1 = 100;

function CurveEditor({ ch, profile }: { ch: FanView; profile: CurveProfile }) {
  const saved = useMemo(() => curveFor(ch.config, profile), [ch.config, profile]);
  const [pts, setPts] = useState<CurvePoint[]>(saved);
  const [drag, setDrag] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  useEffect(() => {
    if (drag === null) setPts(saved);
  }, [saved]); // eslint-disable-line react-hooks/exhaustive-deps

  const W = 640;
  const H = 220;
  const pad = { l: 36, r: 12, t: 10, b: 24 };
  const x = (t: number) => pad.l + ((t - T0) / (T1 - T0)) * (W - pad.l - pad.r);
  const y = (d: number) => pad.t + (1 - d / 100) * (H - pad.t - pad.b);
  const fromEvent = (e: React.PointerEvent) => {
    const r = svg.current!.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const py = ((e.clientY - r.top) / r.height) * H;
    return { t: T0 + ((px - pad.l) / (W - pad.l - pad.r)) * (T1 - T0), d: (1 - (py - pad.t) / (H - pad.t - pad.b)) * 100 };
  };
  const floor = floorFor(ch, ch.config);
  const custom = !!ch.config.curves?.[profile];
  const temp = ch.sourceTemp;
  const effective = (t: number) => Math.max(floor, evalCurve(pts, t));

  const onMove = (e: React.PointerEvent) => {
    const p = fromEvent(e);
    setHover(Math.min(T1, Math.max(T0, p.t)));
    if (drag === null) return;
    setPts((cur) => {
      const n = cur.map((q) => ({ ...q }));
      const lo = drag > 0 ? n[drag - 1].t + 1 : T0;
      const hi = drag < n.length - 1 ? n[drag + 1].t - 1 : T1;
      n[drag].t = Math.round(Math.min(hi, Math.max(lo, p.t)));
      n[drag].d = Math.round(Math.min(100, Math.max(0, p.d)));
      return n;
    });
  };
  const onUp = () => {
    if (drag === null) return;
    setDrag(null);
    window.santana.fansSetCurve(ch.id, profile, pts);
  };

  const line = pts.map((p) => `${x(p.t)},${y(Math.max(floor, p.d))}`);
  const path = `M${x(T0)},${y(Math.max(floor, pts[0].d))} L${line.join(' L')} L${x(T1)},${y(Math.max(floor, pts[pts.length - 1].d))}`;

  return (
    <div className="border-t border-[var(--line)] px-4 pt-3 pb-3">
      <div className="flex items-baseline justify-between pb-1">
        <span className="label">
          Krzywa — profil {PROFILE_LABEL[profile]}
          {custom ? ' (własna)' : ''}
        </span>
        <span className="flex items-center gap-3 text-[12px] text-[var(--text-3)]">
          <span className="num">
            {hover != null ? `${Math.round(hover)} °C → ${Math.round(effective(hover))}%` : temp != null ? `teraz ${Math.round(temp)} °C (${SOURCE_LABEL[ch.config.source ?? 'max']})` : ''}
          </span>
          {custom && (
            <button className="btn btn-ghost h-6 px-2 text-[12px]" onClick={() => window.santana.fansSetCurve(ch.id, profile, null)}>
              Przywróć domyślną
            </button>
          )}
        </span>
      </div>
      <svg
        ref={svg}
        viewBox={`0 0 ${W} ${H}`}
        className="w-full touch-none select-none"
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerLeave={() => {
          setHover(null);
          onUp();
        }}
        role="img"
        aria-label={`Krzywa wentylatora: ${pts.map((p) => `${p.t} °C ${p.d}%`).join(', ')}`}
      >
        {[0, 25, 50, 75, 100].map((d) => (
          <g key={d}>
            <line x1={pad.l} x2={W - pad.r} y1={y(d)} y2={y(d)} stroke="var(--line)" />
            <text x={pad.l - 6} y={y(d) + 3} textAnchor="end" fontSize={11} fill="var(--text-3)" className="num">
              {d}%
            </text>
          </g>
        ))}
        {[20, 30, 40, 50, 60, 70, 80, 90, 100].map((t) => (
          <text key={t} x={x(t)} y={H - 6} textAnchor="middle" fontSize={11} fill="var(--text-3)" className="num">
            {t}°
          </text>
        ))}
        {floor > 0 && (
          <>
            <rect x={pad.l} y={y(floor)} width={W - pad.l - pad.r} height={y(0) - y(floor)} fill="rgb(255 255 255 / 0.025)" />
            <text x={W - pad.r - 4} y={y(floor) - 4} textAnchor="end" fontSize={9.5} fill="var(--text-3)">
              minimum {Math.round(floor)}%
            </text>
          </>
        )}
        {!custom ? null : (
          <polyline points={presetFor(ch.config, profile).map((p) => `${x(p.t)},${y(p.d)}`).join(' ')} fill="none" stroke="var(--line-2)" strokeDasharray="3 4" />
        )}
        <path d={path} fill="none" stroke="var(--series)" strokeWidth={2} strokeLinejoin="round" />
        {hover != null && <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={y(0)} stroke="var(--line-2)" />}
        {temp != null && temp >= T0 && temp <= T1 && (
          <g>
            <line x1={x(temp)} x2={x(temp)} y1={y(effective(temp))} y2={y(0)} stroke="var(--text-3)" strokeDasharray="2 3" />
            <circle cx={x(temp)} cy={y(effective(temp))} r={5} fill="var(--text)" stroke="var(--panel)" strokeWidth={2} />
          </g>
        )}
        {pts.map((p, i) => (
          <circle
            key={i}
            cx={x(p.t)}
            cy={y(p.d)}
            r={drag === i ? 8 : 6.5}
            fill="var(--series)"
            stroke="var(--panel)"
            strokeWidth={2}
            style={{ cursor: 'grab' }}
            onPointerDown={(e) => {
              (e.target as Element).setPointerCapture?.(e.pointerId);
              setDrag(i);
            }}
          >
            <title>{`${p.t} °C → ${p.d}%`}</title>
          </circle>
        ))}
      </svg>
      <div className="flex items-center gap-4 pt-1 text-[12px] text-[var(--text-3)]">
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-[2px] w-4 bg-[var(--series)]" /> krzywa (przeciągnij punkty)
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2 w-2 rounded-full bg-[var(--text)]" /> teraz
        </span>
        {custom && (
          <span className="flex items-center gap-1.5">
            <span className="inline-block w-4 border-t border-dashed border-[var(--line-2)]" /> domyślna
          </span>
        )}
      </div>
    </div>
  );
}
