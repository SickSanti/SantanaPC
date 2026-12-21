import { Component, useState, type ReactNode } from 'react';
import type { OpenedPackage } from '../../shared/package';

/*
  Stały pasek trybu podglądu paczki .santanapc + szczegóły sprzętu znajomego i uwagi o kompletności paczki.
*/

const when = (t: number) => (t ? new Date(t).toLocaleString('pl-PL', { dateStyle: 'medium', timeStyle: 'short' }) : '—');

export function PreviewBar({ opened, onClose }: { opened: OpenedPackage; onClose: () => void }) {
  const [more, setMore] = useState(false);
  const { pkg, fileName } = opened;
  const hw = pkg.hardware;
  const rows: [string, string][] = [
    ['System', hw.os ?? '—'],
    ['Procesor', `${hw.cpu ?? '—'}${hw.microcode ? ` (mikrokod ${hw.microcode})` : ''}`],
    ['Płyta główna', `${hw.board ?? '—'}${hw.bios ? `, BIOS ${hw.bios}` : ''}`],
    ...(hw.gpus ?? []).map((g): [string, string] => ['Karta graficzna', `${g.name}${g.driver ? ` (sterownik ${g.driver})` : ''}`]),
    ['RAM', `${hw.ram?.totalGB ?? '—'} GB${hw.ram?.speedMTs ? ` @ ${hw.ram.speedMTs} MT/s` : ''}${hw.ram?.modules?.length ? ` — ${hw.ram.modules.join(', ')}` : ''}`],
    ...(hw.monitors ?? []).map((m): [string, string] => ['Monitor', `${m.name} ${m.width}×${m.height} @ ${m.hz} Hz${m.maxHz > m.hz ? ` (maks. ${m.maxHz} Hz)` : ''}`]),
    ['Tryb SantanaPC', `${hw.mode === 'full' ? 'Pełny' : hw.mode === 'safe' ? 'Anti-Cheat' : '—'}${hw.isAdmin === false ? ', bez administratora' : ''}`],
  ];
  return (
    <div className="relative z-10 flex-none border-y border-[rgb(125_211_252/0.35)] bg-[rgb(125_211_252/0.08)] px-5 py-2 text-[13px]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="dot live" style={{ background: 'var(--accent)' }} />
        <span className="font-medium text-[var(--text)]">Tryb podglądu (tylko do odczytu)</span>
        <span className="num min-w-0 truncate text-[var(--text-2)]" title={fileName}>
          {fileName} · wygenerowano {when(pkg.exportedAt)} · SantanaPC {pkg.appVersion}
        </span>
        <span className="text-[12px] text-[var(--text-3)]">Twój komputer działa w tle bez zmian.</span>
        <button className="btn btn-ghost ml-auto h-6 px-2 text-[12px]" onClick={() => setMore(!more)}>
          {more ? 'Ukryj sprzęt' : `Sprzęt znajomego${pkg.notes.length ? ` · uwagi: ${pkg.notes.length}` : ''}`}
        </button>
        <button className="btn h-6 px-2 text-[12px]" onClick={onClose}>
          Zamknij podgląd
        </button>
      </div>
      {more && (
        <div className="grid gap-x-6 gap-y-0.5 pt-2 pb-1 text-[13px]" style={{ gridTemplateColumns: 'minmax(110px, max-content) 1fr' }}>
          {rows.map(([k, v], i) => (
            <div key={i} className="contents">
              <span className="text-[var(--text-3)]">{k}</span>
              <span className="text-[var(--text-2)]">{v}</span>
            </div>
          ))}
          {pkg.notes.map((n, i) => (
            <div key={`n${i}`} className="contents">
              <span className="text-[var(--warn)]">{i === 0 ? 'Uwagi' : ''}</span>
              <span className="text-[var(--text-2)]">{n}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Uszkodzona część paczki nie może wysypać całego okna. */
export class PreviewBoundary extends Component<{ children: ReactNode; resetKey: string }, { error: string | null; key: string }> {
  state = { error: null as string | null, key: this.props.resetKey };
  static getDerivedStateFromError(e: unknown) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  static getDerivedStateFromProps(p: { resetKey: string }, s: { error: string | null; key: string }) {
    return p.resetKey !== s.key ? { error: null, key: p.resetKey } : null;
  }
  render() {
    if (this.state.error)
      return (
        <div className="panel px-5 py-5 text-[14px] text-[var(--warn)]">
          Ta część paczki jest uszkodzona albo niepełna i nie da się jej pokazać.
          <div className="num pt-1 text-[12px] text-[var(--text-3)]">{this.state.error}</div>
        </div>
      );
    return this.props.children;
  }
}
