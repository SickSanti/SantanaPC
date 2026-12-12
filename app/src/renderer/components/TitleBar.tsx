import { motion } from 'motion/react';
import type { Mode } from '../../shared/protocol';
import type { SidecarStatus } from '../../shared/types';

const MODES: { id: Mode; label: string; hint: string }[] = [
  { id: 'full', label: 'Pełny', hint: 'Podpisany sterownik PawnIO: temperatury CPU, płyta główna, RAM i (w etapie 4) wentylatory. Anti-cheaty go przepuszczają.' },
  { id: 'safe', label: 'Anti-Cheat', hint: 'Awaryjny: zero sterowników jądra. Użyj tylko, jeśli jakaś gra zablokuje tryb Pełny. Bez temperatur CPU.' },
];

/** Pasek tytułu: logo, przełącznik trybu, status. Po prawej zostaje miejsce na przyciski okna Windows. */
export function TitleBar({ status, mode, onMode, locked = false }: { status: SidecarStatus | null; mode: Mode; onMode: (m: Mode) => void; locked?: boolean }) {
  const hello = status?.hello;
  const activeAc = hello?.antiCheat.filter((a) => a.running) ?? [];
  const acNames = [...new Set(activeAc.map((a) => a.product))];

  return (
    <header className="drag relative z-10 flex h-10 flex-none items-center gap-4 pr-[150px] pl-5">
      <div className="flex items-baseline gap-1.5">
        <span className="text-[13px] font-semibold tracking-[0.22em]">SANTANA</span>
        <span className="num text-[11px] text-[var(--accent)]">PC</span>
      </div>

      <div className={`seg no-drag ml-3 ${locked ? 'pointer-events-none opacity-40' : ''}`} title={locked ? 'Tryb czujników tego komputera — niedostępny w podglądzie paczki' : undefined}>
        {MODES.map((m) => (
          <button key={m.id} onClick={() => onMode(m.id)} title={m.hint} className={`seg-item ${mode === m.id ? 'seg-on' : ''}`}>
            {mode === m.id && <motion.span layoutId="mode-pill" className="seg-pill" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
            <span className="relative">{m.label}</span>
          </button>
        ))}
      </div>

      <div className="no-drag ml-auto flex items-center gap-2">
        <Pill
          level={status?.phase === 'running' ? 'ok' : status?.phase === 'failed' ? 'crit' : 'warn'}
          live={status?.phase === 'running'}
          text={
            status?.phase === 'running' && hello
              ? hello.mode === 'full'
                ? 'Pełny'
                : 'Anti-Cheat'
              : status?.phase === 'failed'
                ? 'błąd'
                : 'start…'
          }
          title="Stan sidecara"
        />
        {hello && (
          <Pill
            level={hello.isAdmin ? 'ok' : 'warn'}
            text={hello.isAdmin ? 'Administrator' : 'Bez administratora'}
            title={hello.isAdmin ? 'Sidecar ma uprawnienia administratora' : 'Wersja ograniczona: brak dysków i trybu Pełnego'}
          />
        )}
        {hello && (
          <Pill
            level={hello.pawnIo.installed ? (hello.pawnIo.running ? 'ok' : 'warn') : hello.mode === 'full' ? 'crit' : 'off'}
            text={hello.pawnIo.installed ? `PawnIO ${hello.pawnIo.version?.replace(/\.0$/, '')}` : 'PawnIO: brak'}
            title={
              hello.mode === 'safe'
                ? 'W trybie Anti-Cheat sterownik nie jest używany.'
                : hello.pawnIo.running
                  ? 'Sterownik PawnIO działa.'
                  : 'Sterownik PawnIO nie działa.'
            }
          />
        )}
        {acNames.length > 0 && (
          <Pill level="info" text={acNames.join(', ')} title="Aktywny anti-cheat działający w jądrze systemu" />
        )}
      </div>
    </header>
  );
}

function Pill({ level, text, title, live }: { level: 'ok' | 'warn' | 'crit' | 'off' | 'info'; text: string; title?: string; live?: boolean }) {
  return (
    <span className="pill" title={title}>
      <span
        className={`dot ${level === 'off' ? '' : level === 'info' ? '' : level} ${live ? 'live' : ''}`}
        style={level === 'info' ? { background: 'var(--accent)' } : undefined}
      />
      {text}
    </span>
  );
}
