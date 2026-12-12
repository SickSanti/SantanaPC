import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { Mode } from '../shared/protocol';
import type { AppInfo, Settings, SidecarStatus, UpdateState } from '../shared/types';
import type { TopProcesses } from '../shared/protocol';
import { Welcome } from './components/Welcome';
import { sortHardware } from './lib/format';
import { useLive } from './lib/live';
import { HardwareCard } from './components/HardwareCard';
import { TitleBar } from './components/TitleBar';
import { Notices } from './components/Notices';
import { Dashboard } from './views/Dashboard';
import { Disks } from './views/Disks';
import { Recorder } from './views/Recorder';
import { Diagnostics } from './views/Diagnostics';
import { Fans } from './views/Fans';
import { judgeDisk } from '../shared/disks';
import type { SmartDiskHistory } from '../shared/smart';
import { Audit } from './views/Audit';
import { Snapshots } from './views/Snapshots';
import { Drivers } from './views/Drivers';
import { SettingsView } from './views/SettingsView';
import type { FanState } from '../shared/fans';

type View = 'dashboard' | 'sensors' | 'disks' | 'recorder' | 'diag' | 'fans' | 'audit' | 'drivers' | 'snapshots' | 'settings';

interface NavItem {
  id: View;
  label: string;
}

// Menu w trzech grupach (zwijanych). Ustawienia osobno, na dole.
const GROUPS: { id: string; label: string; items: NavItem[] }[] = [
  {
    id: 'mon',
    label: 'Monitoring',
    items: [
      { id: 'dashboard', label: 'Pulpit' },
      { id: 'sensors', label: 'Czujniki' },
      { id: 'fans', label: 'Wentylatory' },
    ],
  },
  {
    id: 'diag',
    label: 'Diagnostyka',
    items: [
      { id: 'diag', label: 'Stabilność' },
      { id: 'recorder', label: 'Czarna skrzynka' },
      { id: 'disks', label: 'Dyski' },
    ],
  },
  {
    id: 'tools',
    label: 'Narzędzia',
    items: [
      { id: 'audit', label: 'Konfiguracja' },
      { id: 'drivers', label: 'Sterowniki' },
      { id: 'snapshots', label: 'Migawki' },
    ],
  },
];

const COLLAPSED_KEY = 'santana.nav.collapsed';

const TITLES: Record<View, [string, string]> = {
  dashboard: ['Pulpit', 'Na żywo'],
  sensors: ['Czujniki', 'Wszystkie odczyty'],
  disks: ['Dyski', 'Zdrowie SMART'],
  recorder: ['Czarna skrzynka', 'Ostatnie 2 minuty przed awarią'],
  diag: ['Stabilność', 'Awarie, BSOD, błędy sprzętowe'],
  fans: ['Wentylatory', 'Krzywe i profile'],
  audit: ['Sprawdź konfigurację', 'Tylko odczyt'],
  drivers: ['Sterowniki', 'Co zaktualizować — instalujesz sam'],
  snapshots: ['Migawki', 'Przed / Po'],
  settings: ['Ustawienia', 'Powiadomienia'],
};

export function App() {
  const live = useLive();
  const { status, snap, metrics, history, disks, alerts, newIncident } = live;
  const [settings, setSettings] = useState<Settings | null>(null);
  // Sidecar dołącza listę procesów co ~4 s — trzymamy ostatnią, żeby panel nie migał.
  const [top, setTop] = useState<TopProcesses | null>(null);
  useEffect(() => {
    if (snap?.top) setTop(snap.top);
  }, [snap]);
  const [view, setView] = useState<View>('dashboard');
  const [raw, setRaw] = useState(false);
  const [focusIncident, setFocusIncident] = useState<string | null>(null);

  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]'));
    } catch {
      return new Set();
    }
  });
  const toggleGroup = (id: string) =>
    setCollapsed((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
      return next;
    });

  const [fanSt, setFanSt] = useState<FanState | null>(null);
  useEffect(() => {
    void window.santana.fansGet().then((s) => s && setFanSt(s));
    const offs = [window.santana.onFans(setFanSt), window.santana.onSettings(setSettings)];
    return () => offs.forEach((f) => f());
  }, []);

  const [smart, setSmart] = useState<SmartDiskHistory[]>([]);
  useEffect(() => {
    void window.santana.smartHistory().then(setSmart);
    return window.santana.onSmartHistory(setSmart);
  }, []);
  const ackSmart = async (key: string) => setSmart(await window.santana.smartAck(key));

  const [info, setInfo] = useState<AppInfo | null>(null);
  const [autoMsg, setAutoMsg] = useState<string | null>(null);
  const [upd, setUpd] = useState<UpdateState | null>(null);
  useEffect(() => {
    void window.santana.updateState().then(setUpd);
    return window.santana.onUpdate(setUpd);
  }, []);
  useEffect(() => {
    window.santana.getSettings().then(setSettings);
    window.santana.appInfo().then(setInfo);
  }, []);
  // Autostart włącza się sam przy pierwszym starcie wersji zainstalowanej — odświeżamy stan przełącznika.
  useEffect(() => {
    if (status?.phase === 'running') {
      const t = setTimeout(() => window.santana.appInfo().then(setInfo), 4000);
      return () => clearTimeout(t);
    }
  }, [status?.phase]);
  const toggleAutostart = async () => {
    if (!info) return;
    const want = !info.autostart;
    setAutoMsg('…');
    const r = await window.santana.setAutostart(want);
    setAutoMsg(r.ok ? null : r.message);
    setInfo(await window.santana.appInfo());
  };

  const setMode = (mode: Mode) => {
    setSettings((s) => (s ? { ...s, mode } : s));
    window.santana.setMode(mode);
  };
  const setAdvanced = (advanced: boolean) => {
    setSettings((s) => (s ? { ...s, advanced } : s));
    window.santana.setAdvanced(advanced);
  };
  const advanced = settings?.advanced ?? false;
  const mode = status?.hello?.mode ?? 'full';

  const hardware = useMemo(() => (snap ? sortHardware(snap.hardware).filter((h) => h.sensors.length > 0) : []), [snap]);
  const grown = new Set(smart.filter((h) => h.increases.some((i) => !i.acked)).map((h) => h.key));
  const badDisks = (disks ?? []).filter((d) => judgeDisk(d).health === 'bad' || (d.key && grown.has(d.key))).length;
  const activeAlerts = alerts.filter((a) => a.active).length;
  const badgeFor = (id: View) => (id === 'disks' ? badDisks : id === 'dashboard' ? activeAlerts : 0);

  const openIncident = (id: string) => {
    setFocusIncident(id);
    setView('recorder');
    live.dismissIncident();
  };

  return (
    <div className="relative flex h-full flex-col">
      <div className="grid-bg pointer-events-none absolute inset-x-0 top-0 h-[420px]" />
      <TitleBar status={status} mode={settings?.mode ?? 'full'} onMode={setMode} />
      <AnimatePresence>
        {settings && !settings.welcomed && (
          <Welcome
            onClose={() => {
              window.santana.setWelcomed();
              setSettings((s) => (s ? { ...s, welcomed: true } : s));
            }}
          />
        )}
      </AnimatePresence>

      <div className="relative flex min-h-0 flex-1">
        <nav className="scroll flex w-[196px] flex-none flex-col gap-0.5 overflow-y-auto px-3 pt-3 pb-3">
          {GROUPS.map((g) => {
            const shut = collapsed.has(g.id);
            const sum = g.items.reduce((a, n) => a + badgeFor(n.id), 0);
            return (
              <div key={g.id} className="flex flex-col gap-0.5 pb-2">
                <button className="label flex items-center gap-1.5 px-3 pt-1 pb-1 text-left hover:text-[var(--text-2)]" onClick={() => toggleGroup(g.id)} aria-expanded={!shut}>
                  <span className="flex-1">{g.label}</span>
                  {shut && sum > 0 && <span className="num text-[var(--crit)]">{sum}</span>}
                  <span className="text-[9px]">{shut ? '▸' : '▾'}</span>
                </button>
                {!shut && g.items.map((n) => <NavButton key={n.id} n={n} on={view === n.id} badge={badgeFor(n.id)} onClick={() => setView(n.id)} />)}
              </div>
            );
          })}

          <div className="mt-auto">
            <NavButton n={{ id: 'settings', label: 'Ustawienia' }} on={view === 'settings'} badge={0} onClick={() => setView('settings')} />
          </div>
          <div className="mt-2 flex flex-col gap-2 border-t border-[var(--line)] px-2 pt-3">
            <button className="flex items-center justify-between gap-2 text-[12px] text-[var(--text-2)]" onClick={() => setAdvanced(!advanced)}>
              Zaawansowane
              <span className="switch" data-on={advanced} />
            </button>
            <span className="text-[10px] leading-snug text-[var(--text-3)]">{advanced ? 'Surowe wartości, SMART, wszystkie kolumny.' : 'Widok uproszczony.'}</span>
            {info?.installed ? (
              <>
                <button className="mt-1 flex items-center justify-between gap-2 text-[12px] text-[var(--text-2)]" onClick={toggleAutostart}>
                  Start z Windows
                  <span className="switch" data-on={!!info.autostart} />
                </button>
                <span className="text-[10px] leading-snug text-[var(--text-3)]">{autoMsg ?? (info.autostart ? 'Po zalogowaniu, bez okna UAC.' : 'Wyłączony.')}</span>
              </>
            ) : (
              info && <span className="mt-1 text-[10px] leading-snug text-[var(--text-3)]">{info.portable ? 'Wersja przenośna: bez startu z Windows.' : 'Tryb deweloperski.'}</span>
            )}
            {info && <span className="num text-[10px] text-[var(--text-3)]">wersja {info.version}</span>}
            {upd && (upd.phase === 'available' || upd.phase === 'downloading') && upd.latest && (
              <button className="btn mt-1 h-7 px-2 text-[11px]" onClick={() => (upd.phase === 'available' ? window.santana.updateAsk() : setView('settings'))}>
                {upd.phase === 'available' ? `Aktualizuj do ${upd.latest}` : `Pobieranie ${upd.percent ?? 0}%`}
              </button>
            )}
          </div>
        </nav>

        <main className="scroll relative min-h-0 flex-1 overflow-y-auto pr-6 pb-6">
          {status && <Notices status={status} />}
          {view !== 'fans' && fanSt && fanSt.profile !== 'bios' && fanSt.conflicts.length > 0 && (
            <div className="panel mt-3 flex items-center gap-2.5 px-4 py-2 text-[12px] text-[var(--text-2)]" style={{ borderColor: 'rgb(245 182 74 / 0.35)' }}>
              <span className="dot warn" />
              <span className="flex-1">
                {fanSt.conflicts.map((x) => x.product).join(', ')} może walczyć z SantanaPC o obroty wentylatorów.
              </span>
              <button className="btn btn-ghost h-6 px-2 text-[11px]" onClick={() => setView('fans')}>
                Szczegóły
              </button>
            </div>
          )}
          <AnimatePresence>
            {newIncident && (
              <motion.div
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                className="panel mt-3 flex items-center gap-3 px-4 py-3"
                style={{ borderColor: 'rgb(255 59 79 / 0.45)' }}
              >
                <span className="dot crit live" />
                <div className="flex-1 text-[13px]">
                  <span className="font-medium">Komputer uruchomił się ponownie po awarii.</span>{' '}
                  <span className="text-[var(--text-2)]">Czarna skrzynka zapisała 2 minuty sprzed awarii.</span>
                </div>
                <button className="btn" onClick={() => openIncident(newIncident.id)}>
                  Pokaż zapis
                </button>
                <button className="btn btn-ghost" onClick={live.dismissIncident}>
                  Później
                </button>
              </motion.div>
            )}
          </AnimatePresence>

          <div className="flex items-end justify-between pt-5 pb-4">
            <div>
              <div className="label">{TITLES[view][1]}</div>
              <h1 className="pt-1 text-[22px] font-semibold tracking-tight">{TITLES[view][0]}</h1>
            </div>
            {view === 'sensors' && (
              <button onClick={() => setRaw((v) => !v)} className={`btn ${raw ? '' : 'btn-ghost'}`}>
                {raw ? 'Widok prosty' : 'Wszystkie czujniki'}
              </button>
            )}
          </div>

          {view === 'fans' ? (
            <Fans />
          ) : view === 'audit' ? (
            <Audit isAdmin={!!status?.hello?.isAdmin} />
          ) : view === 'drivers' ? (
            <Drivers advanced={advanced} />
          ) : view === 'snapshots' ? (
            <Snapshots />
          ) : view === 'settings' ? (
            <SettingsView settings={settings} onSettings={setSettings} />
          ) : view === 'diag' ? (
            <Diagnostics advanced={advanced} isAdmin={!!status?.hello?.isAdmin} onOpenIncident={openIncident} />
          ) : view === 'recorder' ? (
            <Recorder advanced={advanced} focusId={focusIncident} />
          ) : view === 'disks' ? (
            <Disks disks={disks} advanced={advanced} isAdmin={!!status?.hello?.isAdmin} smart={smart} onAck={ackSmart} />
          ) : !snap ? (
            <Waiting status={status} />
          ) : view === 'dashboard' ? (
            <Dashboard metrics={metrics} history={history} alerts={alerts} disks={disks} advanced={advanced} mode={mode} top={top} onGo={(v) => setView(v)} />
          ) : (
            <motion.div layout className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))' }}>
              <AnimatePresence initial={false}>
                {hardware.map((h) => (
                  <HardwareCard key={h.id} hw={h} raw={raw || advanced} mode={mode} />
                ))}
              </AnimatePresence>
            </motion.div>
          )}
        </main>
      </div>

      <footer className="num flex h-8 flex-none items-center gap-4 border-t border-[var(--line)] px-6 text-[11px] text-[var(--text-3)]">
        {snap ? (
          <>
            <span className="flex items-center gap-1.5">
              <span className="dot ok live" /> próbka #{snap.seq}
            </span>
            <span>odczyt {snap.elapsedMs.toFixed(0)} ms</span>
            <span>{hardware.length} urządzeń</span>
            <span className="flex items-center gap-1.5">
              <span className="dot crit live" style={{ width: 5, height: 5 }} /> czarna skrzynka nagrywa
            </span>
          </>
        ) : (
          <span>brak danych</span>
        )}
        {status?.hello && (
          <>
            <span className="ml-auto">sidecar {status.hello.version} · PID {status.hello.pid}</span>
            <span>{status.hello.os}</span>
          </>
        )}
      </footer>
    </div>
  );
}

function NavButton({ n, on, badge, onClick }: { n: NavItem; on: boolean; badge: number; onClick: () => void }) {
  return (
    <button onClick={onClick} className={`nav-item ${on ? 'nav-on' : ''}`}>
      {on && <motion.span layoutId="nav-pill" className="nav-pill" transition={{ type: 'spring', stiffness: 500, damping: 40 }} />}
      <span className="relative flex-1 text-left">{n.label}</span>
      {badge > 0 && (
        <span className="num relative flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[rgb(255_59_79/0.16)] px-1 text-[10px] text-[var(--crit)]">{badge}</span>
      )}
    </button>
  );
}

function Waiting({ status }: { status: SidecarStatus | null }) {
  const text =
    status?.phase === 'failed'
      ? 'Sidecar nie działa.'
      : status?.elevation === 'pending'
        ? 'Czekam na zgodę administratora (okno UAC)…'
        : status?.phase === 'restarting'
          ? 'Ponowne uruchamianie sidecara…'
          : 'Uruchamianie czujników…';
  return (
    <div className="panel flex h-[220px] flex-col items-center justify-center gap-3 text-[13px] text-[var(--text-2)]">
      <span className={`dot ${status?.phase === 'failed' ? 'crit' : 'warn live'}`} />
      {text}
      {status?.phase === 'failed' && (
        <button className="btn" onClick={() => window.santana.restartSidecar()}>
          Spróbuj ponownie
        </button>
      )}
    </div>
  );
}
