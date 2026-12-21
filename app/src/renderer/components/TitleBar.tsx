import { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import type { Mode } from '../../shared/protocol';
import type { SidecarStatus } from '../../shared/types';

export const MODES: { id: Mode; label: string; hint: string }[] = [
  { id: 'full', label: 'Pełny', hint: 'Podpisany sterownik PawnIO: temperatury CPU, płyta główna, RAM i wentylatory. Anti-cheaty go przepuszczają.' },
  { id: 'safe', label: 'Anti-Cheat', hint: 'Awaryjny: zero sterowników jądra. Użyj tylko, jeśli jakaś gra zablokuje tryb Pełny. Bez temperatur CPU.' },
];

/**
 * Pasek tytułu. Tryb zwykły: samo logo (i czerwona plakietka tylko przy awarii czujników).
 * Tryb zaawansowany: przełącznik trybu czujników i plakietki techniczne. Po prawej miejsce na przyciski okna Windows.
 */
export function TitleBar({
  status,
  mode,
  onMode,
  locked = false,
  advanced,
}: {
  status: SidecarStatus | null;
  mode: Mode;
  onMode: (m: Mode) => void;
  locked?: boolean;
  advanced: boolean;
}) {
  const hello = status?.hello;
  const acNames = [...new Set((hello?.antiCheat.filter((a) => a.running) ?? []).map((a) => a.product))];
  const failed = status?.phase === 'failed';

  return (
    <header className="drag relative z-20 flex h-10 flex-none items-center gap-4 pr-[150px] pl-5">
      <div className="flex items-baseline gap-1.5">
        <span className="text-[14px] font-semibold tracking-[0.22em]">SANTANA</span>
        <span className="num text-[12px] text-[var(--accent)]">PC</span>
      </div>

      {advanced && (
        <div className={`seg no-drag ml-3 ${locked ? 'pointer-events-none opacity-40' : ''}`} title={locked ? 'Tryb czujników tego komputera — niedostępny w podglądzie paczki' : undefined}>
          {MODES.map((m) => (
            <button key={m.id} onClick={() => onMode(m.id)} title={m.hint} className={`seg-item ${mode === m.id ? 'seg-on' : ''}`}>
              {mode === m.id && <motion.span layoutId="mode-pill" className="seg-pill" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
              <span className="relative">{m.label}</span>
            </button>
          ))}
        </div>
      )}

      <div className="no-drag ml-auto flex items-center gap-2">
        {!advanced ? (
          failed && <Pill level="crit" text="Czujniki nie działają" title={status?.lastError ?? undefined} />
        ) : (
          <>
            <Pill
              level={status?.phase === 'running' ? 'ok' : failed ? 'crit' : 'warn'}
              live={status?.phase === 'running'}
              text={status?.phase === 'running' && hello ? (hello.mode === 'full' ? 'Pełny' : 'Anti-Cheat') : failed ? 'błąd' : 'start…'}
              title="Stan czujników"
            />
            {hello && (
              <Pill
                level={hello.isAdmin ? 'ok' : 'warn'}
                text={hello.isAdmin ? 'Administrator' : 'Bez administratora'}
                title={hello.isAdmin ? 'Czujniki mają uprawnienia administratora' : 'Wersja ograniczona: brak dysków i trybu Pełnego'}
              />
            )}
            {hello && (
              <Pill
                level={hello.pawnIo.installed ? (hello.pawnIo.running ? 'ok' : 'warn') : hello.mode === 'full' ? 'crit' : 'off'}
                text={hello.pawnIo.installed ? `PawnIO ${hello.pawnIo.version?.replace(/\.0$/, '')}` : 'PawnIO: brak'}
                title={hello.mode === 'safe' ? 'W trybie Anti-Cheat sterownik nie jest używany.' : hello.pawnIo.running ? 'Sterownik PawnIO działa.' : 'Sterownik PawnIO nie działa.'}
              />
            )}
            {acNames.length > 0 && hello && <AntiCheatBadge names={acNames} mode={hello.mode} locked={locked} onMode={onMode} />}
          </>
        )}
      </div>
    </header>
  );
}

/** Dyskretna plakietka anti-cheatu: podpowiedź po najechaniu, przełączenie trybu dopiero po kliknięciu. */
function AntiCheatBadge({ names, mode, locked, onMode }: { names: string[]; mode: Mode; locked: boolean; onMode: (m: Mode) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button
        className="pill hover:border-[var(--line-2)]"
        onClick={() => setOpen((v) => !v)}
        title={`Aktywny anti-cheat: ${names.join(', ')}. To normalne — PawnIO działa razem z nim. Kliknij, żeby zobaczyć opcje.`}
      >
        <span className="dot" style={{ background: 'var(--accent)' }} />
        {names.join(', ')}
      </button>
      {open && (
        <div className="panel absolute top-8 right-0 z-30 w-[320px] px-4 py-3 text-[13px] leading-relaxed shadow-xl" style={{ background: 'var(--panel-2)' }}>
          <div className="font-medium">Aktywny anti-cheat: {names.join(', ')}</div>
          <div className="pt-1 text-[var(--text-2)]">
            To normalne: podpisany sterownik PawnIO działa razem z anti-cheatem. Przełącz na tryb Anti-Cheat tylko wtedy, gdy jakaś gra zgłosi konflikt (stracisz temperatury CPU).
          </div>
          {!locked && (
            <button
              className="btn mt-2.5"
              onClick={() => {
                onMode(mode === 'full' ? 'safe' : 'full');
                setOpen(false);
              }}
            >
              {mode === 'full' ? 'Przełącz na Anti-Cheat' : 'Wróć do trybu Pełnego'}
            </button>
          )}
        </div>
      )}
    </div>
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
