import { useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { SidecarStatus } from '../../shared/types';

interface Notice {
  id: string;
  level: 'info' | 'warn' | 'crit';
  title: string;
  body: string;
  actions?: { label: string; onClick: () => void; primary?: boolean }[];
}

/** Komunikaty „po ludzku”: brak uprawnień, brak PawnIO, wykryty anti-cheat, awaria sidecara. */
export function Notices({ status }: { status: SidecarStatus }) {
  const [pawnBusy, setPawnBusy] = useState(false);
  const [pawn, setPawn] = useState<string | null>(null);
  const list: Notice[] = [];
  const hello = status.hello;

  if (status.phase === 'failed' || status.phase === 'restarting') {
    list.push({
      id: 'error',
      level: status.phase === 'failed' ? 'crit' : 'warn',
      title: status.phase === 'failed' ? 'Czujniki zatrzymane' : 'Ponowne uruchamianie czujników',
      body: status.lastError ?? 'Proces czujników przestał odpowiadać.',
      actions: status.phase === 'failed' ? [{ label: 'Uruchom ponownie', onClick: () => window.santana.restartSidecar(), primary: true }] : undefined,
    });
  }

  if (hello?.mode === 'full' && !hello.pawnIo.installed) {
    list.push({
      id: 'pawnio',
      level: 'warn',
      title: 'Tryb Pełny potrzebuje sterownika PawnIO',
      body:
        pawn ??
        'PawnIO to podpisany, bezpieczny sterownik (następca WinRing0, którego blokuje Windows Defender). Kliknij „Zainstaluj PawnIO” — pobierze się z oficjalnego katalogu Windows (winget) i czujniki uruchomią się ponownie. Albo zostań w trybie Anti-Cheat.',
      actions: [
        {
          label: pawnBusy ? 'Instaluję… (do 2 min)' : 'Zainstaluj PawnIO',
          primary: true,
          onClick: async () => {
            if (pawnBusy) return;
            setPawnBusy(true);
            setPawn(null);
            const r = await window.santana.installPawnIo();
            setPawnBusy(false);
            if (!r.ok) setPawn(`${r.message} Możesz też pobrać go ręcznie ze strony pawnio.eu.`);
          },
        },
        { label: 'Strona PawnIO', onClick: () => window.santana.openExternal('pawnio') },
        { label: 'Sprawdź ponownie', onClick: () => window.santana.restartSidecar() },
        { label: 'Przejdź na Anti-Cheat', onClick: () => window.santana.setMode('safe') },
      ],
    });
  }

  if (status.elevation === 'denied' || (hello && !hello.isAdmin && status.phase === 'running')) {
    list.push({
      id: 'admin',
      level: 'warn',
      title: 'Wersja ograniczona',
      body: status.notice ?? 'Sidecar działa bez uprawnień administratora: brak temperatur i zdrowia dysków, brak trybu Pełnego.',
      actions: [{ label: 'Poproś ponownie o uprawnienia', onClick: () => window.santana.restartSidecar(), primary: true }],
    });
  } else if (status.notice && status.phase === 'running') {
    list.push({ id: 'notice', level: 'warn', title: 'Uwaga', body: status.notice });
  }

  const active = hello?.antiCheat.filter((a) => a.running) ?? [];
  if (hello?.mode === 'full' && active.length) {
    const names = [...new Set(active.map((a) => a.product))].join(', ');
    list.push({
      id: 'ac',
      level: 'info',
      title: `Wykryto aktywny anti-cheat: ${names}`,
      body: 'To normalne — podpisany sterownik PawnIO działa razem z anti-cheatem. Tylko jeśli jakaś gra zgłosi konflikt albo nie chce się uruchomić, przełącz na tryb Anti-Cheat (bez temperatur CPU).',
      actions: [{ label: 'Przełącz na Anti-Cheat', onClick: () => window.santana.setMode('safe') }],
    });
  }

  return (
    <div className="flex flex-col gap-2 pt-3">
      <AnimatePresence initial={false}>
        {list.map((n) => (
          <motion.div
            key={n.id}
            layout
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, height: 0, marginTop: -8 }}
            className="panel flex items-start gap-3 px-4 py-3"
            style={{
              borderColor: n.level === 'crit' ? 'rgb(255 59 79 / 0.35)' : n.level === 'warn' ? 'rgb(245 182 74 / 0.3)' : 'rgb(125 211 252 / 0.22)',
            }}
          >
            <span
              className={`dot mt-1.5 ${n.level === 'info' ? '' : n.level}`}
              style={n.level === 'info' ? { background: 'var(--accent)' } : undefined}
            />
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-medium">{n.title}</div>
              <div className="pt-0.5 text-[12px] leading-relaxed text-[var(--text-2)]">{n.body}</div>
              {n.actions && (
                <div className="flex flex-wrap gap-2 pt-2.5">
                  {n.actions.map((a) => (
                    <button key={a.label} onClick={a.onClick} className={`btn ${a.primary ? '' : 'btn-ghost'}`}>
                      {a.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}
