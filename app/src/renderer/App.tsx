import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { Mode, SnapshotMessage } from '../shared/protocol';
import type { Settings, SidecarStatus } from '../shared/types';
import { sortHardware } from './lib/format';
import { HardwareCard } from './components/HardwareCard';
import { TitleBar } from './components/TitleBar';
import { Notices } from './components/Notices';

export function App() {
  const [status, setStatus] = useState<SidecarStatus | null>(null);
  const [snap, setSnap] = useState<SnapshotMessage | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [raw, setRaw] = useState(false);

  useEffect(() => {
    window.santana.getStatus().then(setStatus);
    window.santana.getSettings().then(setSettings);
    const offS = window.santana.onStatus((s) => {
      setStatus(s);
      // Nowy proces (zmiana trybu) — stare dane nie pasują do nowego zestawu czujników.
      if (s.phase === 'starting') setSnap(null);
    });
    const offD = window.santana.onSnapshot(setSnap);
    return () => {
      offS();
      offD();
    };
  }, []);

  const setMode = (mode: Mode) => {
    setSettings((s) => (s ? { ...s, mode } : s));
    window.santana.setMode(mode);
  };

  const hardware = useMemo(() => (snap ? sortHardware(snap.hardware).filter((h) => h.sensors.length > 0) : []), [snap]);

  return (
    <div className="relative flex h-full flex-col">
      <div className="grid-bg pointer-events-none absolute inset-x-0 top-0 h-[420px]" />
      <TitleBar status={status} mode={settings?.mode ?? 'safe'} onMode={setMode} />

      <main className="scroll relative min-h-0 flex-1 overflow-y-auto px-6 pb-6">
        {status && <Notices status={status} />}

        <div className="flex items-end justify-between pt-5 pb-4">
          <div>
            <div className="label">Strumień na żywo · etap 1</div>
            <h1 className="pt-1 text-[22px] font-semibold tracking-tight">Czujniki</h1>
          </div>
          <button onClick={() => setRaw((v) => !v)} className={`btn ${raw ? '' : 'btn-ghost'}`}>
            {raw ? 'Widok prosty' : 'Wszystkie czujniki'}
          </button>
        </div>

        {!snap ? (
          <Waiting status={status} />
        ) : (
          <motion.div layout className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))' }}>
            <AnimatePresence initial={false}>
              {hardware.map((h) => (
                <HardwareCard key={h.id} hw={h} raw={raw} mode={status?.hello?.mode ?? 'safe'} />
              ))}
            </AnimatePresence>
          </motion.div>
        )}
      </main>

      <footer className="num flex h-8 flex-none items-center gap-4 border-t border-[var(--line)] px-6 text-[11px] text-[var(--text-3)]">
        {snap ? (
          <>
            <span className="flex items-center gap-1.5">
              <span className="dot ok live" /> próbka #{snap.seq}
            </span>
            <span>odczyt {snap.elapsedMs.toFixed(0)} ms</span>
            <span>{hardware.length} urządzeń</span>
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
