import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { AnimatePresence, motion, MotionConfig } from 'motion/react';
import type { RgbZoneInfo } from '../../shared/protocol';
import {
  EFFECTS,
  effectInfo,
  hsv,
  isRamZone,
  RAM_LEDS,
  RAM_ZONE_FIRST,
  renderPreview,
  RGB_COLOR_ORDERS,
  rgbToHex,
  STRIP_ORDER,
  tempColor,
  ZONE_NAMES,
  zoneKind,
  zoneLabel,
  type Rgb as RgbColor,
  type RgbColorOrder,
  type RgbConfig,
  type RgbEffect,
  type RgbUiState,
} from '../../shared/rgb';
import { drawLeds, drawWash, hexToHsv, HueRing, Icon, LedCanvas, Section, Slider, Swatches, Switch, ToggleRow, useReducedMotionPref, useTicker } from './RgbExtra';
import { RigCanvas, type RigZone } from './RgbRig';

/*
  Podświetlenie (zastępuje SignalRGB dla kontrolera ASRock Polychrome USB).
  Wyłączone (domyślnie) = SantanaPC w ogóle nie dotyka świateł. Po włączeniu: jeden efekt na wszystkie światła
  naraz, podgląd na żywo, strefy z liczbą diod, zapis w płycie i opcje uśpienia / blokady ekranu.
  Okno tylko wysyła konfigurację — decyzje (konflikty, otwarcie, pauza) podejmuje proces główny (main/rgb.ts).

  Wygląd: „HUD” — na górze stylizowane wnętrze komputera świecące tym samym efektem (RgbRig.tsx) i duży
  wyłącznik. Kolor bieżącego efektu trafia do zmiennej CSS `--rgbx-glow` (poświata przycisków i ramek).
*/

const KIND_LABEL: Record<RgbZoneInfo['kind'], string> = {
  argb: '5 V ARGB',
  rgb: '12 V RGB',
  fixed: '',
  ram: 'pamięć RAM',
};

/** Strefa do pokazania: z kontrolera (gdy połączony) albo z zapisanej konfiguracji. */
interface ZoneRow {
  index: number;
  name: string;
  kind: RgbZoneInfo['kind'];
  ledsMax: number;
  enabled: boolean;
  leds: number;
}

function zoneRows(cfg: RgbConfig, device: RgbZoneInfo[] | null): ZoneRow[] {
  const base: RgbZoneInfo[] = device ?? cfg.zones.map((z) => ({ index: z.index, name: ZONE_NAMES[z.index] ?? `Strefa ${z.index}`, kind: zoneKind(z.index), ledsMax: Math.max(z.leds, 1) }));
  const rows = base.map((info) => {
    const z = cfg.zones.find((c) => c.index === info.index);
    return { ...info, enabled: z?.enabled ?? true, leds: Math.min(info.ledsMax, z?.leds ?? info.ledsMax) };
  });
  return rows.sort((a, b) => STRIP_ORDER.indexOf(a.index) - STRIP_ORDER.indexOf(b.index));
}

/** Przykładowe strefy do podglądu, zanim kontroler się połączy. */
const EXAMPLE_ROWS: ZoneRow[] = [
  { index: 2, name: 'ARGB 1', kind: 'argb', ledsMax: 80, enabled: true, leds: 48 },
  { index: 3, name: 'ARGB 2', kind: 'argb', ledsMax: 80, enabled: true, leds: 64 },
  { index: 6, name: 'Płyta (PCB)', kind: 'fixed', ledsMax: 5, enabled: true, leds: 5 },
];

/** Liczba diod strefy w pasku efektu: ARGB = ustawiona przez użytkownika, 12 V = 1, płyta = z kontrolera. */
const stripLeds = (z: ZoneRow) => (z.kind === 'rgb' ? 1 : z.kind === 'argb' ? z.leds : z.ledsMax);

const plural = (n: number) => (n === 1 ? 'dioda' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? 'diody' : 'diod');

/** Efekt sprzętowy nie ma skanera ani temperatury — płyta pokaże wtedy stały kolor. */
const effectiveCfg = (cfg: RgbConfig): RgbConfig => (cfg.engine === 'hardware' && !effectInfo(cfg.effect).hardware ? { ...cfg, effect: 'static' } : cfg);

export function Rgb({ advanced, temps }: { advanced: boolean; temps: { cpu: number | null; gpu: number | null } }) {
  const [st, setSt] = useState<RgbUiState | null>(null);
  const [cfg, setCfg] = useState<RgbConfig | null>(null);
  const [busy, setBusy] = useState(false);
  const lastEdit = useRef(0);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const take = (s: RgbUiState) => {
      setSt(s);
      // Echo naszych własnych zmian przychodzi z opóźnieniem — nie cofamy suwaka w trakcie przesuwania.
      if (Date.now() - lastEdit.current > 600) setCfg(s.config);
    };
    void window.santana.rgbGet().then(take);
    return window.santana.onRgb(take);
  }, []);

  // Wyjście z zakładki kończy test diod (nie zostawiamy białych diod).
  const testingRef = useRef(false);
  testingRef.current = !!st?.testing;
  useEffect(
    () => () => {
      if (testingRef.current) window.santana.rgbTest(-1, 0);
    },
    [],
  );

  if (!st || !cfg) return <div className="rgbx-panel px-5 py-6 text-[14px] text-[var(--text-2)]">Wczytywanie…</div>;

  const update = (patch: Partial<RgbConfig>) => {
    const next = { ...cfg, ...patch };
    lastEdit.current = Date.now();
    setCfg(next);
    window.santana.rgbSetConfig(next);
  };

  const toggle = async () => {
    setBusy(true);
    try {
      setSt(await window.santana.rgbSetEnabled(!st.enabled));
    } finally {
      setBusy(false);
    }
  };

  const device = st.state?.open ? (st.state.device?.zones ?? null) : null;
  const rows = zoneRows(cfg, device);
  const temp = cfg.temp.source === 'gpu' ? temps.gpu : temps.cpu;

  return (
    <MotionConfig reducedMotion="user">
      <div ref={rootRef} className="rgbx" data-on={st.enabled}>
        <Hero st={st} cfg={cfg} rows={rows} temp={temp} busy={busy} onToggle={toggle} rootRef={rootRef} />
        <Alerts st={st} busy={busy} />

        <AnimatePresence initial={false} mode="wait">
          {!st.enabled ? (
            <motion.div key="off" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.18 }}>
              <div className="flex flex-col gap-4">
                <Intro />
                <RamPanel st={st} />
              </div>
            </motion.div>
          ) : (
            <motion.div key="on" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }} className="flex flex-col gap-4">
              <Controls st={st} cfg={cfg} rows={rows} update={update} advanced={advanced} temps={temps} temp={temp} />
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
}

// ---------- 1. góra: wnętrze komputera + wyłącznik ----------

type Tone = 'off' | 'ok' | 'warn' | 'crit' | 'busy';

function statusOf(st: RgbUiState): { tone: Tone; text: string } {
  if (!st.enabled) return { tone: 'off', text: 'Wyłączone' };
  if (st.blockedBy.length) return { tone: 'warn', text: `Wstrzymane: działa ${st.blockedBy.join(', ')}` };
  if (!st.sidecar) return { tone: 'warn', text: 'Moduł czujników nie działa' };
  if (st.opening) return { tone: 'busy', text: 'Łączenie z kontrolerem…' };
  const s = st.state;
  if (!s) return { tone: 'busy', text: 'Czekam na moduł czujników…' };
  if (!s.open) return s.error ? { tone: 'crit', text: 'Błąd kontrolera' } : { tone: 'off', text: 'Rozłączone' };
  if (st.paused || s.mode === 'paused') return { tone: 'off', text: 'Zgaszone na czas uśpienia / blokady' };
  if (s.mode === 'test') return { tone: 'busy', text: 'Test diod' };
  if (s.mode === 'hardware') return { tone: 'ok', text: 'Działa · zapisane w płycie' };
  return { tone: 'ok', text: 'Działa · efekty płynne' };
}

function Hero({
  st,
  cfg,
  rows,
  temp,
  busy,
  onToggle,
  rootRef,
}: {
  st: RgbUiState;
  cfg: RgbConfig;
  rows: ZoneRow[];
  temp: number | null;
  busy: boolean;
  onToggle: () => void;
  rootRef: RefObject<HTMLDivElement | null>;
}) {
  const reduced = useReducedMotionPref();
  const status = statusOf(st);
  const example = !rows.length;
  const shown = example ? EXAMPLE_ROWS : rows;
  // Świeci (w podglądzie) tylko to, czym SantanaPC naprawdę teraz steruje; przed połączeniem — przykład.
  const lit = st.enabled && !st.blockedBy.length && !st.paused && st.state?.mode !== 'paused' && (example || (st.sidecar && !!st.state?.open));
  const ramActive = st.ram.active;
  // RAM w podglądzie: dwa moduły zawsze narysowane; świecą tylko, gdy sterowanie RAM naprawdę działa.
  const ramRows: ZoneRow[] = [0, 1].map((k) => {
    const idx = RAM_ZONE_FIRST + k;
    const row = shown.find((z) => z.index === idx);
    return { index: idx, name: row?.name ?? ZONE_NAMES[idx] ?? `RAM ${k + 1}`, kind: 'ram', ledsMax: RAM_LEDS, leds: RAM_LEDS, enabled: !!row && row.enabled && ramActive };
  });
  const legendRows = [...shown.filter((z) => !isRamZone(z.index)), ...ramRows];
  const rigZones: RigZone[] = legendRows.map((z) => ({ index: z.index, kind: z.kind, enabled: z.enabled, n: stripLeds(z) }));
  const ramNote = !st.ram.fullMode ? 'wymaga pełnego trybu' : st.ram.blockedBy.length ? 'wstrzymana' : !st.ram.enabled ? 'RAM wyłączony' : 'wyłączona';
  const dots = useRef(new Map<number, HTMLSpanElement | null>());
  const frameNo = useRef(0);
  const lastGlow = useRef('');

  const onFrame = (glow: RgbColor, level: number, per: Map<number, RgbColor>) => {
    // co druga klatka (~15/s) wystarczy dla poświaty przycisków i kropek legendy
    if (frameNo.current++ % 2) return;
    const root = rootRef.current;
    if (root) {
      const g = level > 0.02 ? `${glow[0] | 0} ${glow[1] | 0} ${glow[2] | 0}` : '125 211 252';
      const l = (level > 0.02 ? Math.max(0.35, Math.min(1, level * 1.2)) : 0.35).toFixed(2);
      const key = `${g}|${l}`;
      if (key !== lastGlow.current) {
        lastGlow.current = key;
        root.style.setProperty('--rgbx-glow-rgb', g);
        root.style.setProperty('--rgbx-level', l);
      }
    }
    for (const [idx, el] of dots.current) {
      if (!el) continue;
      const c = per.get(idx);
      el.style.background = c ? `rgb(${c[0] | 0} ${c[1] | 0} ${c[2] | 0})` : '';
      el.style.boxShadow = c ? `0 0 10px rgb(${c[0] | 0} ${c[1] | 0} ${c[2] | 0} / 0.8)` : '';
    }
  };

  const fps = st.enabled && st.state?.open && st.state.mode === 'direct' && st.state.fps > 0 ? st.state.fps : null;
  const caption = example
    ? 'Przykład. Twoje strefy pojawią się tutaj po połączeniu z kontrolerem.'
    : !st.enabled
      ? 'Po włączeniu sterowania podgląd pokaże na żywo efekt, którym świecą Twoje światła.'
      : !lit
        ? 'Podgląd ożyje, gdy SantanaPC znów będzie sterować światłami.'
    : cfg.engine === 'hardware'
      ? 'Płyta rysuje efekt sama, więc w komputerze może wyglądać trochę inaczej niż tutaj.'
      : cfg.layout === 'strip'
        ? 'Tak mniej więcej wyglądają teraz światła. Wszystkie strefy tworzą jeden pasek — efekt przechodzi przez nie po kolei.'
        : 'Tak mniej więcej wyglądają teraz światła. Wszystkie elementy pokazują te same kolory w tym samym momencie.';

  return (
    <motion.section className="rgbx-hero" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: [0.2, 0.8, 0.2, 1] }}>
      <div className="rgbx-hero-main">
        <div className="rgbx-rig">
          <RigCanvas cfg={effectiveCfg(cfg)} zones={rigZones} temp={temp} lit={lit} reduced={reduced} onFrame={onFrame} />
          <div className="rgbx-rig-tag">
            <span className={`rgbx-live ${lit ? 'is-on' : ''}`} />
            {lit ? 'Podgląd na żywo' : 'Podgląd · światła nie są sterowane'}
            {lit && <span className="rgbx-rig-fx">{effectInfo(effectiveCfg(cfg).effect).label}</span>}
          </div>
        </div>

        <div className="rgbx-power-col">
          <div className="label">Sterowanie podświetleniem</div>
          <motion.button
            className="rgbx-power"
            data-on={st.enabled}
            data-busy={busy || st.opening}
            onClick={onToggle}
            disabled={busy}
            whileHover={{ scale: 1.03 }}
            whileTap={{ scale: 0.96 }}
            aria-label={st.enabled ? 'Wyłącz sterowanie podświetleniem' : 'Włącz sterowanie podświetleniem'}
            aria-pressed={st.enabled}
          >
            <span className="rgbx-power-ring" />
            <span className="rgbx-power-face">{Icon.power(40)}</span>
          </motion.button>
          <div className={`rgbx-status tone-${status.tone}`}>
            <span className="rgbx-status-dot" />
            <span>{status.text}</span>
          </div>
          <div className="rgbx-power-meta num">{fps ? `${fps} kl./s` : st.enabled ? (st.state?.device?.name ?? '') : 'kliknij, żeby włączyć'}</div>
          <p className="rgbx-power-hint">Wyłączone = SantanaPC w ogóle nie dotyka świateł. Włącz tylko, jeśli nie używasz SignalRGB ani innego programu do RGB.</p>
        </div>
      </div>

      <div className="rgbx-legend">
        {legendRows.map((z) => {
          const l = zoneLabel(z.index, z.name);
          const ram = z.kind === 'ram';
          return (
            <div key={z.index} className={`rgbx-chip ${z.enabled ? '' : 'is-off'} ${ram && !z.enabled ? 'is-soon' : ''}`}>
              {ram && !z.enabled ? <span className="rgbx-chip-ico">{Icon.ram(16)}</span> : <span className="rgbx-chip-dot" ref={(el) => void dots.current.set(z.index, el)} />}
              <span className="min-w-0">
                <span className="rgbx-chip-title">{l.title}</span>
                <span className="rgbx-chip-sub num">
                  {l.sub} · {z.enabled ? `${stripLeds(z)} ${plural(stripLeds(z))}` : ram ? ramNote : 'wyłączona'}
                </span>
              </span>
            </div>
          );
        })}
        <div className="rgbx-legend-caption">{caption}</div>
      </div>
    </motion.section>
  );
}

// ---------- komunikaty ----------

function Alerts({ st, busy }: { st: RgbUiState; busy: boolean }) {
  const blockedNow = st.blockedBy.length > 0;
  const deviceError = st.enabled && st.state && !st.state.open && st.state.error;
  return (
    <AnimatePresence initial={false}>
      {st.notice && (
        <Banner key="notice" tone="warn">
          <span className="flex-1">{st.notice}</span>
        </Banner>
      )}

      {blockedNow ? (
        <Banner key="blocked" tone="warn">
          <span className="flex-1">
            <b className="font-semibold text-[var(--text)]">Wstrzymane: działa {st.blockedBy.join(', ')}.</b> SantanaPC oddał mu światła, żeby dwa programy się nie kłóciły.{' '}
            {st.conflictsNow.length
              ? 'Zamknij tamten program (także z zasobnika przy zegarze), a potem kliknij „Włącz ponownie”.'
              : 'Tamten program jest już zamknięty — możesz włączyć sterowanie ponownie.'}
          </span>
          <button className="rgbx-btn" disabled={st.conflictsNow.length > 0 || busy} onClick={() => void window.santana.rgbSetEnabled(true)}>
            Włącz ponownie
          </button>
        </Banner>
      ) : (
        st.conflictsNow.length > 0 &&
        !st.enabled && (
          <Banner key="conflict" tone="info">
            <span className="flex-1">
              Działa <b className="font-semibold text-[var(--text)]">{st.conflictsNow.join(', ')}</b> — to on teraz steruje światłami. Jeśli chcesz, żeby robił to SantanaPC, najpierw
              zamknij tamten program. SantanaPC nie zamyka innych programów.
            </span>
          </Banner>
        )
      )}

      {st.enabled && !st.sidecar && !blockedNow && (
        <Banner key="sidecar" tone="warn">
          <span className="flex-1">Moduł czujników nie działa. Podświetlenie ruszy samo, gdy znowu wystartuje.</span>
          <button className="rgbx-btn" onClick={() => window.santana.restartSidecar()}>
            Uruchom ponownie
          </button>
        </Banner>
      )}

      {deviceError && !blockedNow && (
        <Banner key="error" tone="crit">
          <span className="flex-1">{st.state!.error}</span>
          <button className="rgbx-btn" disabled={busy} onClick={() => void window.santana.rgbSetEnabled(true)}>
            Spróbuj ponownie
          </button>
        </Banner>
      )}
    </AnimatePresence>
  );
}

function Banner({ tone, children }: { tone: 'warn' | 'crit' | 'info'; children: ReactNode }) {
  return (
    <motion.div
      className={`rgbx-alert tone-${tone}`}
      initial={{ opacity: 0, y: -6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -6 }}
      transition={{ duration: 0.25 }}
    >
      <span className="rgbx-alert-ico">{tone === 'info' ? Icon.info(18) : Icon.alert(18)}</span>
      {children}
    </motion.div>
  );
}

/** Zakładka przy wyłączonym sterowaniu: co to daje, bez technicznych szczegółów. */
function Intro() {
  const items: { icon: ReactNode; title: string; text: string }[] = [
    { icon: Icon.wave(22), title: 'Wszystko naraz', text: 'Wentylatory, paski LED i diody na płycie świecą jednym, zsynchronizowanym efektem.' },
    { icon: Icon.bulb(22), title: '9 efektów', text: 'Stały kolor, oddychanie, tęcza, fala, skaner, kolor zależny od temperatury i inne.' },
    { icon: Icon.chip(22), title: 'Działa też bez SantanaPC', text: '„Zapisz w płycie” zostawia efekt w kontrolerze — świeci nawet po wyłączeniu aplikacji.' },
  ];
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))' }}>
        {items.map((f, i) => (
          <motion.div
            key={f.title}
            className="rgbx-feature"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.35, delay: 0.06 * i }}
            whileHover={{ y: -3 }}
          >
            <span className="rgbx-feature-ico">{f.icon}</span>
            <div className="text-[15px] font-semibold">{f.title}</div>
            <div className="pt-1 text-[13.5px] leading-relaxed text-[var(--text-2)]">{f.text}</div>
          </motion.div>
        ))}
      </div>
      <div className="px-1 text-[12.5px] text-[var(--text-3)]">
        Obsługiwany kontroler: ASRock Polychrome USB (płyty ASRock, np. B760 Pro RS). Pamięć RAM i wentylatory nie są tu sterowane.
      </div>
    </div>
  );
}

// ---------- włączone: wszystkie sekcje ----------

function Controls({
  st,
  cfg,
  rows,
  update,
  advanced,
  temps,
  temp,
}: {
  st: RgbUiState;
  cfg: RgbConfig;
  rows: ZoneRow[];
  update: (p: Partial<RgbConfig>) => void;
  advanced: boolean;
  temps: { cpu: number | null; gpu: number | null };
  temp: number | null;
}) {
  const info = effectInfo(cfg.effect);
  const open = !!st.state?.open;

  return (
    <>
      <EffectPicker cfg={cfg} onPick={(effect) => update({ effect })} temp={temp} />

      <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(400px, 1fr))' }}>
        <ColorStudio cfg={cfg} update={update} />
        <Section num="03" title="Ruch i jasność" hint={info.hint} delay={0.1}>
          <div className="flex flex-col gap-5 px-5 pb-5">
            <LayoutPicker cfg={cfg} update={update} />
            {info.usesSpeed && <Slider label="Prędkość" value={cfg.speed} min={0} max={100} display={`${cfg.speed}%`} left="wolno" right="szybko" onChange={(speed) => update({ speed })} />}
            {cfg.effect !== 'off' && (
              <Slider label="Jasność" value={cfg.brightness} min={0} max={100} display={`${cfg.brightness}%`} left="przygaszone" right="pełna" onChange={(brightness) => update({ brightness })} />
            )}
            {cfg.effect === 'off' && <div className="text-[13px] text-[var(--text-3)]">Wszystkie światła są zgaszone — nie ma czego ustawiać.</div>}
            {!info.usesSpeed && cfg.effect !== 'off' && cfg.effect !== 'temperature' && <div className="text-[12.5px] text-[var(--text-3)]">Ten efekt stoi w miejscu, więc prędkości się nie ustawia.</div>}
          </div>
          {cfg.effect === 'temperature' && <TempSettings cfg={cfg} update={update} temps={temps} />}
        </Section>
      </div>

      <EnginePicker st={st} cfg={cfg} open={open} onPick={(engine) => update({ engine })} />

      <RamPanel st={st} num="05" />

      <Zones st={st} cfg={cfg} rows={rows} open={open} update={update} temp={temp} />

      <Options st={st} cfg={cfg} update={update} advanced={advanced} />
    </>
  );
}

// ---------- 2. wybór efektu ----------

function EffectPicker({ cfg, onPick, temp }: { cfg: RgbConfig; onPick: (e: RgbEffect) => void; temp: number | null }) {
  const hardware = cfg.engine === 'hardware';
  const canvases = useRef(new Map<RgbEffect, HTMLCanvasElement | null>());
  useTicker((t) => {
    for (const e of EFFECTS) {
      // Tło karty: kolory użytkownika, ale stała, czytelna jasność.
      const frame = renderPreview(t, { ...cfg, effect: e.id, brightness: Math.max(cfg.brightness, 75) }, 20, temp ?? 60)[0];
      drawWash(canvases.current.get(e.id) ?? null, frame);
    }
  });
  return (
    <Section
      num="01"
      title="Efekt"
      hint={hardware ? 'Tryb „Zapisane w płycie”: skaner i temperatura działają tylko jako efekty płynne.' : 'Kliknij efekt — zmiana jest widoczna od razu.'}
      delay={0.05}
    >
      <div className="rgbx-fx-grid">
        {EFFECTS.map((e, i) => {
          const on = cfg.effect === e.id;
          const blocked = hardware && !e.hardware;
          return (
            <motion.button
              key={e.id}
              disabled={blocked}
              onClick={() => onPick(e.id)}
              title={blocked ? 'Ten efekt nie ma odpowiednika w płycie — wybierz „Płynne efekty”.' : e.hint}
              className={`rgbx-fx ${on ? 'is-on' : ''} ${blocked ? 'is-blocked' : ''} ${e.id === 'off' ? 'is-offfx' : ''}`}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.3, delay: 0.08 + i * 0.03 }}
              whileHover={blocked ? undefined : { y: -3 }}
              whileTap={blocked ? undefined : { scale: 0.98 }}
            >
              <canvas ref={(el) => void canvases.current.set(e.id, el)} className="rgbx-fx-wash" />
              <span className="rgbx-fx-shade" />
              {on && <motion.span layoutId="rgbx-fx-ring" className="rgbx-fx-ring" transition={{ type: 'spring', stiffness: 420, damping: 36 }} />}
              <span className="rgbx-fx-top">
                {on && (
                  <span className="rgbx-tag is-on">
                    <span className="rgbx-live is-on" /> aktywny
                  </span>
                )}
                {blocked && (
                  <span className="rgbx-tag">
                    {Icon.lock(11)} tylko płynne
                  </span>
                )}
              </span>
              <span className="rgbx-fx-body">
                <span className="rgbx-fx-name">{e.label}</span>
                <span className="rgbx-fx-hint">{e.hint}</span>
              </span>
            </motion.button>
          );
        })}
      </div>
    </Section>
  );
}

// ---------- 4. kolor ----------

function ColorStudio({ cfg, update }: { cfg: RgbConfig; update: (p: Partial<RgbConfig>) => void }) {
  const info = effectInfo(cfg.effect);
  const [target, setTarget] = useState<0 | 1>(0);
  const tgt = info.usesColor2 ? target : 0;
  const c0 = cfg.colors[0] ?? '#ffffff';
  const c1 = cfg.colors[1] ?? (info.usesColor2 ? '#000000' : '#0050ff');
  const value = tgt === 0 ? c0 : c1;
  const set = (hex: string) => update({ colors: tgt === 0 ? [hex, cfg.colors[1] ?? '#0050ff'] : [c0, hex] });
  const [h, s, v] = hexToHsv(value);
  const pure = rgbToHex(hsv(h));
  const disabled = !info.usesColor;

  return (
    <Section
      num="02"
      title="Kolor"
      hint={disabled ? undefined : 'Przeciągnij kółko po pierścieniu albo kliknij gotowy kolor.'}
      delay={0.08}
      className={disabled ? 'is-muted' : ''}
    >
      <div className="rgbx-color">
        <HueRing value={value} onChange={set} disabled={disabled} auto={disabled ? (cfg.effect === 'off' ? 'off' : cfg.effect === 'temperature' ? 'temp' : 'rainbow') : undefined} />
        <div className="flex min-w-0 flex-1 flex-col gap-4">
          {disabled ? (
            <div className="rgbx-color-auto">
              <span>
                <b className="block text-[14px] font-semibold text-[var(--text)]">{cfg.effect === 'off' ? 'Światła zgaszone' : `„${info.label}” sam dobiera kolory`}</b>
                <span className="text-[12.5px] text-[var(--text-3)]">{cfg.effect === 'temperature' ? 'Zielony = chłodno, żółty = ciepło, czerwony = gorąco.' : 'Wybierz inny efekt, żeby ustawić własny kolor.'}</span>
              </span>
            </div>
          ) : (
            <>
              {info.usesColor2 && (
                <div className="rgbx-targets">
                  {([0, 1] as const).map((k) => (
                    <button key={k} className={`rgbx-target ${tgt === k ? 'is-on' : ''}`} onClick={() => setTarget(k)}>
                      <span className="rgbx-target-dot" style={{ '--c': k === 0 ? c0 : c1 } as CSSProperties} />
                      <span className="min-w-0">
                        <span className="block text-[13px] text-[var(--text)]">{k === 0 ? 'Główny' : (info.color2Label ?? 'Drugi kolor')}</span>
                        <span className="num block text-[11px] text-[var(--text-3)]">{(k === 0 ? c0 : c1).toUpperCase()}</span>
                      </span>
                    </button>
                  ))}
                </div>
              )}
              <Swatches value={value} onChange={set} allowBlack={tgt === 1} />
              <Slider
                label="Biel ↔ kolor"
                value={Math.round(s * 100)}
                min={0}
                max={100}
                display={s < 0.04 ? 'biały' : `${Math.round(s * 100)}%`}
                track={`linear-gradient(90deg, #ffffff, ${pure})`}
                accent={pure}
                onChange={(p) => set(rgbToHex(hsv(h, p / 100, v < 0.06 ? 1 : v)))}
              />
            </>
          )}
        </div>
      </div>
    </Section>
  );
}

// ---------- 7. efekt „Temperatura” ----------

function TempSettings({ cfg, update, temps }: { cfg: RgbConfig; update: (p: Partial<RgbConfig>) => void; temps: { cpu: number | null; gpu: number | null } }) {
  const t = cfg.temp;
  const now = t.source === 'gpu' ? temps.gpu : temps.cpu;
  const set = (patch: Partial<RgbConfig['temp']>) => {
    const next = { ...t, ...patch };
    if (next.high < next.low + 5) {
      if (patch.low !== undefined) next.high = Math.min(110, next.low + 5);
      else next.low = Math.max(20, next.high - 5);
    }
    update({ temp: next });
  };
  const nowColor = now != null ? rgbToHex(tempColor(now, t.low, t.high)) : null;
  return (
    <div className="border-t border-[var(--line)] px-5 py-4">
      <div className="flex flex-wrap items-center gap-4 pb-4">
        <span className="text-[13px] text-[var(--text-2)]">Temperatura z:</span>
        <div className="seg">
          {(['cpu', 'gpu'] as const).map((s) => (
            <button key={s} className={`seg-item ${t.source === s ? 'seg-on' : ''}`} onClick={() => set({ source: s })}>
              {t.source === s && <motion.span layoutId="rgb-temp-src" className="seg-pill" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
              <span className="relative">{s === 'cpu' ? 'Procesor' : 'Karta graficzna'}</span>
            </button>
          ))}
        </div>
        <span className="ml-auto flex items-center gap-2 text-[13px] text-[var(--text-2)]">
          Teraz
          <span className="num text-[16px] text-[var(--text)]">{now != null ? `${now.toFixed(0)} °C` : '—'}</span>
          {nowColor && <span className="h-3.5 w-3.5 rounded-full" style={{ background: nowColor, boxShadow: `0 0 12px ${nowColor}` }} />}
        </span>
      </div>
      <div className="rgbx-temp-bar">
        {now != null && <span className="rgbx-temp-mark" style={{ left: `${Math.min(100, Math.max(0, ((now - t.low) / Math.max(1, t.high - t.low)) * 100))}%` }} />}
      </div>
      <div className="grid gap-x-8 gap-y-4 pt-4" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}>
        <Slider label="Zielony do" value={t.low} min={20} max={100} display={`${t.low} °C`} accent="#00ff66" onChange={(low) => set({ low })} />
        <Slider label="Czerwony od" value={t.high} min={25} max={110} display={`${t.high} °C`} accent="#ff3b30" onChange={(high) => set({ high })} />
      </div>
      {now == null && <div className="pt-3 text-[12.5px] text-[var(--text-3)]">Brak odczytu temperatury (np. tryb Anti-Cheat dla procesora) — światła świecą wtedy stałym kolorem.</div>}
    </div>
  );
}

// ---------- 5. tryb: płynne efekty / zapisane w płycie + zapis ----------

function EnginePicker({ st, cfg, open, onPick }: { st: RgbUiState; cfg: RgbConfig; open: boolean; onPick: (e: RgbConfig['engine']) => void }) {
  const opts: { id: RgbConfig['engine']; icon: ReactNode; title: string; tag: string; text: string }[] = [
    {
      id: 'direct',
      icon: Icon.wave(24),
      title: 'Płynne efekty',
      tag: 'aplikacja musi działać',
      text: 'SantanaPC rysuje efekt 30 razy na sekundę — fala i tęcza płyną przez wszystkie wentylatory po kolei. Działają wszystkie efekty.',
    },
    {
      id: 'hardware',
      icon: Icon.chip(24),
      title: 'Zapisane w płycie',
      tag: 'działa bez aplikacji',
      text: 'Efekt rysuje sam kontroler na płycie — każde złącze osobno, bez płynięcia między wentylatorami. Bez skanera i temperatury.',
    },
  ];
  return (
    <Section num="04" title="Kto rysuje efekt" delay={0.12}>
      <div className="grid gap-3 px-5 pb-5" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))' }}>
        {opts.map((o) => {
          const on = cfg.engine === o.id;
          return (
            <motion.button key={o.id} onClick={() => onPick(o.id)} className={`rgbx-engine ${on ? 'is-on' : ''}`} whileHover={{ y: -2 }} whileTap={{ scale: 0.99 }}>
              <span className="rgbx-engine-ico">{o.icon}</span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center justify-between gap-2">
                  <span className="text-[16px] font-semibold text-[var(--text)]">{o.title}</span>
                  <span className={`rgbx-radio ${on ? 'is-on' : ''}`} />
                </span>
                <span className="rgbx-engine-tag num">{o.tag}</span>
                <span className="block pt-1.5 text-[13px] leading-relaxed text-[var(--text-2)]">{o.text}</span>
              </span>
            </motion.button>
          );
        })}
      </div>
      <SaveToBoard st={st} cfg={cfg} open={open} />
    </Section>
  );
}

function SaveToBoard({ st, cfg, open }: { st: RgbUiState; cfg: RgbConfig; open: boolean }) {
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);
  const noHw = !effectInfo(cfg.effect).hardware;
  const save = async () => {
    setSaving(true);
    setDone(false);
    try {
      const s = await window.santana.rgbSave();
      setDone(!s.notice);
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="rgbx-save">
      <div className="relative flex-none">
        <motion.button
          className={`rgbx-cta ${done ? 'is-done' : ''} ${saving ? 'is-saving' : ''}`}
          disabled={!open || saving}
          onClick={save}
          title={open ? undefined : 'Dostępne po połączeniu z kontrolerem'}
          whileHover={!open || saving ? undefined : { y: -2 }}
          whileTap={!open || saving ? undefined : { scale: 0.97 }}
        >
          <AnimatePresence mode="wait" initial={false}>
            <motion.span
              key={saving ? 's' : done ? 'd' : 'i'}
              className="flex items-center gap-2.5"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.18 }}
            >
              {saving ? <span className="rgbx-spin" /> : done ? Icon.check(20) : Icon.save(20)}
              {saving ? 'Zapisywanie…' : done ? 'Zapisano w płycie' : 'Zapisz w płycie'}
            </motion.span>
          </AnimatePresence>
        </motion.button>
        <AnimatePresence>
          {done && (
            <motion.span
              key={st.savedAt ?? 'x'}
              className="rgbx-burst"
              initial={{ opacity: 0.9, scale: 0.9 }}
              animate={{ opacity: 0, scale: 1.5 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.9, ease: 'easeOut' }}
            />
          )}
        </AnimatePresence>
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-[13.5px] text-[var(--text-2)]">
          Zapisuje efekt w kontrolerze na płycie. Światła działają nawet bez SantanaPC i po restarcie. Efekty płynne bez odpowiednika (skaner, temperatura) zapisują się jako stały kolor.
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1.5 text-[12.5px]">
          <span className={done ? 'text-[var(--ok)]' : 'text-[var(--text-3)]'}>
            {st.savedAt ? (
              <>
                Ostatni zapis: <span className="num">{new Date(st.savedAt).toLocaleString('pl-PL')}</span>
              </>
            ) : (
              'Jeszcze nic nie zapisano.'
            )}
          </span>
          {st.ram.active && <span className="text-[var(--text-2)]">Zapisuje też efekt w pamięci RAM (skaner, temperatura i błyski jako stały kolor).</span>}
          {noHw && (
            <span className="text-[var(--warn)]">
              Efekt „{effectInfo(cfg.effect).label}” zapisze się jako stały kolor {cfg.colors[0]?.toUpperCase()}.
            </span>
          )}
        </div>
        <div className="pt-1 text-[12px] text-[var(--text-3)]">Zapisuj tylko wtedy, gdy efekt Ci się podoba — pamięć w kontrolerze nie lubi ciągłych zapisów.</div>
      </div>
    </div>
  );
}

// ---------- 6. strefy ----------

const zoneIcon = (z: ZoneRow) => (z.kind === 'ram' ? Icon.ram(20) : z.index === 3 ? Icon.fan(20) : z.kind === 'fixed' ? Icon.board(20) : z.kind === 'rgb' ? Icon.bulb(20) : Icon.strip(20));

function Zones({
  st,
  cfg,
  rows,
  open,
  update,
  temp,
}: {
  st: RgbUiState;
  cfg: RgbConfig;
  rows: ZoneRow[];
  open: boolean;
  update: (p: Partial<RgbConfig>) => void;
  temp: number | null;
}) {
  const setZone = (index: number, patch: { enabled?: boolean; leds?: number }) => {
    const base = rows.map((r) => ({ index: r.index, enabled: r.enabled, leds: r.leds }));
    update({ zones: base.map((z) => (z.index === index ? { ...z, ...patch } : z)) });
  };
  const testing = st.testing;
  const canvases = useRef(new Map<number, HTMLCanvasElement | null>());
  const effCfg = effectiveCfg(cfg);
  useTicker((t) => {
    const on = rows.filter((z) => z.enabled);
    const frames = renderPreview(t, effCfg, on.map(stripLeds), temp);
    for (const z of rows) {
      const k = on.indexOf(z);
      const n = stripLeds(z);
      const test = testing?.zone === z.index;
      // podczas testu miniatura pokazuje to samo co komputer: pierwsze N diod białe
      const list = test ? Array.from({ length: n }, (_, i): RgbColor => (i < (testing?.count ?? 0) ? [235, 240, 248] : [0, 0, 0])) : k >= 0 ? frames[k] : [];
      drawLeds(canvases.current.get(z.index) ?? null, list, Math.max(n, 1));
    }
  });

  return (
    <Section
      num="06"
      title="Strefy (złącza na płycie)"
      delay={0.14}
      hint={
        <>
          Wyłącz strefę, której nie chcesz podświetlać. Dla złączy ARGB ustaw liczbę diod: kliknij „Pokaż” i przesuwaj suwak — pierwsze diody zaświecą się na biało.{' '}
          <b className="font-medium text-[var(--text-2)]">Ustaw liczbę tak, żeby świeciły wszystkie diody wentylatorów i żadna więcej.</b>
        </>
      }
      right={
        testing && (
          <button className="rgbx-btn is-accent" onClick={() => window.santana.rgbTest(-1, 0)}>
            Koniec testu
          </button>
        )
      }
    >
      {!rows.length && <div className="px-5 pb-5 text-[13px] text-[var(--text-3)]">Strefy pojawią się po połączeniu z kontrolerem.</div>}
      <div className="rgbx-zones">
        {rows.map((z, i) => {
          const isTest = testing?.zone === z.index;
          const l = zoneLabel(z.index, z.name);
          return (
            <motion.div
              key={z.index}
              className={`rgbx-zone ${z.enabled ? '' : 'is-off'} ${isTest ? 'is-test' : ''}`}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.3, delay: 0.16 + i * 0.04 }}
            >
              <button className="rgbx-zone-head" onClick={() => setZone(z.index, { enabled: !z.enabled })}>
                <span className="rgbx-zone-ico">{zoneIcon(z)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[14.5px] leading-snug font-semibold text-[var(--text)]">{l.title}</span>
                  <span className="num block truncate text-[11.5px] text-[var(--text-3)]">
                    {l.sub}
                    {KIND_LABEL[z.kind] && ` · ${KIND_LABEL[z.kind]}`}
                  </span>
                </span>
                <Switch on={z.enabled} />
              </button>
              <div className="rgbx-zone-leds">
                <LedCanvas canvasRef={(el) => void canvases.current.set(z.index, el)} height={16} />
              </div>
              {z.kind === 'argb' ? (
                <div className="flex items-end gap-3">
                  <div className="min-w-0 flex-1">
                    <Slider
                      label="Liczba diod"
                      value={z.leds}
                      min={1}
                      max={z.ledsMax}
                      display={`${z.leds} ${plural(z.leds)}`}
                      disabled={!z.enabled}
                      onPointerDown={() => open && window.santana.rgbTest(z.index, z.leds)}
                      onChange={(leds) => {
                        setZone(z.index, { leds });
                        if (open) window.santana.rgbTest(z.index, leds);
                      }}
                    />
                  </div>
                  <button
                    className={`rgbx-btn ${isTest ? 'is-accent' : ''} w-[112px] flex-none`}
                    disabled={!open || !z.enabled || st.paused}
                    title={open ? 'Zapala na biało pierwsze diody tej strefy' : 'Dostępne po połączeniu z kontrolerem'}
                    onClick={() => window.santana.rgbTest(isTest ? -1 : z.index, z.leds)}
                  >
                    {isTest ? 'Koniec testu' : 'Pokaż'}
                  </button>
                </div>
              ) : (
                <span className="text-[12.5px] text-[var(--text-3)]">{z.kind === 'rgb' ? 'Cała taśma świeci jednym kolorem — liczby diod się nie ustawia.' : z.kind === 'ram' ? `${z.ledsMax} ${plural(z.ledsMax)} na module · ${st.ram.active ? 'świeci razem z resztą' : 'RAM wyłączony (sekcja „Pamięć RAM”)'}.` : `${z.ledsMax} ${plural(z.ledsMax)} na płycie.`}</span>
              )}
            </motion.div>
          );
        })}
      </div>
      {rows.some((z) => z.kind === 'argb') && (
        <div className="border-t border-[var(--line)] px-5 py-3 text-[12.5px] leading-relaxed text-[var(--text-3)]">
          Podpowiedź: typowy wentylator ARGB ma 8–24 diody. Kilka wentylatorów połączonych jednym kablem (rozgałęźnik szeregowy) liczy się razem.
          {cfg.engine === 'hardware' && ' W trybie „Zapisane w płycie” liczba diod nie ma znaczenia — płyta świeci całym złączem.'}
        </div>
      )}
    </Section>
  );
}

// ---------- 6. opcje ----------

function Options({ st, cfg, update, advanced }: { st: RgbUiState; cfg: RgbConfig; update: (p: Partial<RgbConfig>) => void; advanced: boolean }) {
  const [restoring, setRestoring] = useState(false);
  const setOpt = (patch: { offOnLock?: boolean; offOnSleep?: boolean }) => void window.santana.rgbSetOptions(patch);
  return (
    <Section num="07" title="Opcje" delay={0.16}>
      <ToggleRow title="Gaś światła podczas uśpienia" hint="Komputer w trybie uśpienia nie świeci. Po wybudzeniu efekt wraca sam." on={st.offOnSleep} onChange={(v) => setOpt({ offOnSleep: v })} />
      <ToggleRow title="Gaś światła po zablokowaniu ekranu" hint="Win+L albo automatyczna blokada gasi światła; po odblokowaniu wracają." on={st.offOnLock} onChange={(v) => setOpt({ offOnLock: v })} />
      {advanced && (
        <div className="rgbx-row is-static">
          <span className="min-w-0 flex-1">
            <span className="block text-[14px]">Kolejność kolorów</span>
            <span className="block text-[12.5px] text-[var(--text-3)]">Zmień, jeśli kolory się nie zgadzają (np. wybierasz czerwony, a świeci zielony). Domyślnie „Automatycznie” — według ustawień płyty.</span>
          </span>
          <select className="sel num" value={cfg.colorOrder} onChange={(e) => update({ colorOrder: e.target.value as RgbColorOrder })}>
            {RGB_COLOR_ORDERS.map((o) => (
              <option key={o} value={o}>
                {o === 'AUTO' ? 'Automatycznie' : o}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="rgbx-row is-static">
        <span className="min-w-0 flex-1">
          <span className="block text-[14px]">Przywróć poprzednie światła</span>
          <span className="block text-[12.5px] text-[var(--text-3)]">Ustawia światła tak, jak były w chwili połączenia z kontrolerem, i wyłącza sterowanie (to samo robi wyłącznik u góry).</span>
        </span>
        <button
          className="rgbx-btn"
          disabled={restoring}
          onClick={async () => {
            setRestoring(true);
            try {
              await window.santana.rgbRestoreSnapshot();
            } finally {
              setRestoring(false);
            }
          }}
        >
          Przywróć i wyłącz
        </button>
      </div>
    </Section>
  );
}

// ---------- układ efektu ----------

function LayoutPicker({ cfg, update }: { cfg: RgbConfig; update: (p: Partial<RgbConfig>) => void }) {
  const layout = cfg.layout === 'strip' ? 'strip' : 'sync';
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-[13px] text-[var(--text-2)]">Układ efektu</span>
        <div className="seg">
          {(
            [
              ['sync', 'Synchronicznie'],
              ['strip', 'Jeden pasek'],
            ] as const
          ).map(([id, label]) => (
            <button key={id} className={`seg-item ${layout === id ? 'seg-on' : ''}`} onClick={() => update({ layout: id })}>
              {layout === id && <motion.span layoutId="rgbx-layout" className="seg-pill" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
              <span className="relative">{label}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="text-[12.5px] leading-relaxed text-[var(--text-3)]">
        Synchronicznie: każdy element pokazuje te same kolory w tym samym momencie. Jeden pasek: efekt przechodzi z elementu na element.
      </div>
    </div>
  );
}

// ---------- pamięć RAM ----------

function RamPanel({ st, num }: { st: RgbUiState; num?: string }) {
  const ram = st.ram;
  const [color, setColor] = useState('#0050ff');
  const [busy, setBusy] = useState(false);
  const full = ram.fullMode;
  const available = !!ram.state?.available;
  const dimms = ram.state?.dimms ?? 0;
  const saveStatic = async () => {
    setBusy(true);
    try {
      await window.santana.rgbRamSaveStatic(color);
    } finally {
      setBusy(false);
    }
  };
  const saving = busy || ram.saving;
  return (
    <Section num={num} title="Pamięć RAM" delay={0.13} right={<span className={`rgbx-tag ${ram.active ? 'is-on' : ''}`}>{Icon.ram(12)} {ram.active ? 'steruje SantanaPC' : full ? 'wyłączona' : 'niedostępna'}</span>}>
      <ToggleRow
        title="Synchronizuj pamięć RAM z resztą świateł"
        hint={full ? 'Moduły RAM świecą tym samym efektem co wentylatory i płyta.' : 'Wymaga pełnego trybu czujników (PawnIO).'}
        on={ram.enabled}
        disabled={!full}
        onChange={(v) => void window.santana.rgbSetRam(v)}
      />
      <div className="flex flex-col gap-2 px-5 pb-4">
        {ram.blockedBy.length > 0 && <div className="rgbx-note tone-warn">Wstrzymane: działa {ram.blockedBy.join(', ')}.</div>}
        {ram.state?.error && <div className="rgbx-note tone-warn">{ram.state.error}</div>}
        {!ram.blockedBy.length && ram.conflictsNow.length > 0 && <div className="rgbx-note tone-info">Działa {ram.conflictsNow.join(', ')} — zamknij go, zanim włączysz RAM.</div>}
        {available && dimms > 0 && <div className="rgbx-note tone-ok">Wykryto {dimms} {dimms === 1 ? 'moduł' : dimms >= 2 && dimms <= 4 ? 'moduły' : 'modułów'}.</div>}
        <div className="text-[12.5px] leading-relaxed text-[var(--text-3)]">
          RAM sterujemy przez magistralę SMBus płyty. SantanaPC pisze tylko do sterowników światła na kościach i blokuje magistralę na czas zapisu, ale przy zawieszeniu komputera wyłącz tę opcję.
        </div>
      </div>
      <div className={`rgbx-ramsave ${full ? '' : 'is-disabled'}`}>
        <div className="flex flex-wrap items-center gap-3">
          <span className="rgbx-ram-preview" style={{ '--c': color } as CSSProperties}>
            {Array.from({ length: 10 }, (_, i) => (
              <span key={i} />
            ))}
          </span>
          <Swatches value={color} onChange={setColor} disabled={!full} />
        </div>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <motion.button className="rgbx-btn is-ram" disabled={saving || !full} onClick={saveStatic} whileTap={saving || !full ? undefined : { scale: 0.97 }}>
            {saving ? <span className="rgbx-spin is-light" /> : Icon.save(16)}
            {saving ? 'Zapisywanie…' : 'Ustaw kolor RAM na stałe'}
          </motion.button>
          {ram.lastSave && (
            <span className={`text-[12.5px] ${ram.lastSave.ok ? 'text-[var(--ok)]' : 'text-[var(--warn)]'}`}>
              {ram.lastSave.message} <span className="num text-[var(--text-3)]">· {new Date(ram.lastSave.at).toLocaleTimeString('pl-PL')}</span>
            </span>
          )}
        </div>
        <div className="text-[12.5px] leading-relaxed text-[var(--text-3)]">
          Zapisuje stały kolor w pamięci modułów RAM. Świeci bez SantanaPC, także po restarcie. Zamknij iCUE i SignalRGB przed zapisem.
          {!full && ' Wymaga pełnego trybu czujników (PawnIO).'}
        </div>
      </div>
    </Section>
  );
}
