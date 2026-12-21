import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSource } from '../lib/source';
import { diffSnapshots, summarizeDiff, type Change, type PcSnapshot, type SnapshotSummary } from '../../shared/snapshots';

/*
  Migawki „Przed / Po”: zapis stanu bazowego i porównanie dwóch migawek albo migawki z bieżącym stanem.
*/

const NOW = '__now__';

const CHANGE_STYLE: Record<Change, { color: string; label: string }> = {
  same: { color: 'var(--text-3)', label: '' },
  better: { color: 'var(--ok)', label: 'lepiej' },
  worse: { color: 'var(--crit)', label: 'gorzej' },
  changed: { color: 'var(--accent)', label: 'zmiana' },
  new: { color: 'var(--accent)', label: 'nowy' },
  gone: { color: 'var(--warn)', label: 'brak' },
};

const when = (ms: number) => new Date(ms).toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'short' });

export function Snapshots() {
  const src = useSource();
  const ro = src.readOnly;
  const [list, setList] = useState<SnapshotSummary[]>([]);
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [aId, setAId] = useState<string | null>(null);
  const [bId, setBId] = useState<string>(NOW);
  const [a, setA] = useState<PcSnapshot | null>(null);
  const [b, setB] = useState<PcSnapshot | null>(null);
  const [loadingB, setLoadingB] = useState(false);
  const [onlyDiff, setOnlyDiff] = useState(true);

  const reload = useCallback(async () => {
    const l = await src.snapshotsList();
    setList(l);
    return l;
  }, [src]);
  useEffect(() => {
    void reload().then((l) => {
      if (!l[0]) return;
      // Podgląd paczki: bez „Teraz” (to byłby mój komputer). Najstarsza vs najnowsza; jedna migawka = sam jej stan.
      if (ro) {
        setAId(l[l.length - 1].id);
        setBId(l[0].id);
        if (l.length === 1) setOnlyDiff(false);
      } else setAId((cur) => cur ?? l[0].id);
    });
  }, [reload, ro]);

  useEffect(() => {
    setA(null);
    if (aId) void src.snapshotGet(aId).then(setA);
  }, [aId, src]);

  const loadB = useCallback(async () => {
    setB(null);
    if (ro && bId === NOW) return;
    setLoadingB(true);
    try {
      setB(bId === NOW ? await window.santana.snapshotCurrent() : await src.snapshotGet(bId));
    } finally {
      setLoadingB(false);
    }
  }, [bId, src, ro]);
  useEffect(() => {
    if (aId) void loadB();
  }, [aId, loadB]);

  const create = async () => {
    setCreating(true);
    try {
      const s = await window.santana.snapshotCreate(name || `Migawka ${new Date().toLocaleDateString('pl-PL')}`);
      setName('');
      await reload();
      setAId(s.id);
    } finally {
      setCreating(false);
    }
  };
  const remove = async (id: string) => {
    await window.santana.snapshotDelete(id);
    const l = await reload();
    if (aId === id) setAId(l[0]?.id ?? null);
    if (bId === id) setBId(NOW);
  };

  const sections = useMemo(() => (a && b ? diffSnapshots(a, b) : []), [a, b]);
  const sum = useMemo(() => summarizeDiff(sections), [sections]);

  return (
    <div className="grid gap-3" style={{ gridTemplateColumns: '280px minmax(0, 1fr)' }}>
      <aside className="flex flex-col gap-2">
        {!ro && (
        <div className="panel flex flex-col gap-2 px-3 py-3">
          <div className="label">Nowa migawka</div>
          <input
            className="sel h-8 w-full"
            placeholder="np. Przed DDU i wymianą dysku"
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && !creating && void create()}
          />
          <button className="btn" onClick={create} disabled={creating}>
            {creating ? 'Zapisuję (kilka sekund)…' : 'Zapisz stan teraz'}
          </button>
          <div className="text-[12px] leading-snug text-[var(--text-3)]">
            Zapisuje: BIOS, sterownik GPU, średnie temperatury z ostatniej minuty, liczniki SMART, awarie z 30 dni i wynik audytu. Najlepiej zrobić ją w spoczynku.
          </div>
        </div>
        )}

        <div className="label px-1 pt-2">Zapisane ({list.length})</div>
        {list.length === 0 && <div className="px-1 text-[13px] text-[var(--text-3)]">Brak migawek.</div>}
        {list.map((s) => (
          <div
            key={s.id}
            className="group flex items-start gap-2 rounded-lg border px-3 py-2"
            style={{ borderColor: s.id === aId ? 'var(--line-2)' : 'transparent', background: s.id === aId ? 'var(--panel-2)' : 'transparent' }}
          >
            <button className="min-w-0 flex-1 text-left" onClick={() => setAId(s.id)}>
              <span className="block truncate text-[13px]">{s.name}</span>
              <span className="num block text-[12px] text-[var(--text-3)]">{when(s.createdAt)}</span>
            </button>
            {!ro && (
              <button className="btn btn-ghost h-6 px-1.5 text-[12px] opacity-0 group-hover:opacity-100" onClick={() => remove(s.id)} title="Usuń migawkę">
                Usuń
              </button>
            )}
          </div>
        ))}
      </aside>

      <div className="flex min-w-0 flex-col gap-3">
        {!aId ? (
          <div className="panel px-5 py-6 text-[14px] leading-relaxed text-[var(--text-2)]">
            {ro ? 'Paczka nie zawiera migawek.' : <>Zapisz migawkę przed zmianą (nowy sterownik, wymiana dysku, aktualizacja BIOS-u, czyszczenie DDU). Po zmianie porównasz ją z bieżącym stanem i zobaczysz konkretne
            różnice: temperatury, liczniki SMART, liczbę awarii.</>}
          </div>
        ) : (
          <>
            <div className="panel flex flex-wrap items-center gap-3 px-4 py-3 text-[13px]">
              <span className="text-[var(--text-3)]">Porównaj</span>
              <select className="sel" value={aId} onChange={(e) => setAId(e.target.value)}>
                {list.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} · {when(s.createdAt)}
                  </option>
                ))}
              </select>
              <span className="text-[var(--text-3)]">z</span>
              <select className="sel" value={bId} onChange={(e) => setBId(e.target.value)}>
                {!ro && <option value={NOW}>Stan bieżący (teraz)</option>}
                {list
                  .filter((s) => s.id !== aId || (ro && list.length === 1))
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} · {when(s.createdAt)}
                    </option>
                  ))}
              </select>
              {bId === NOW && !ro && (
                <button className="btn btn-ghost h-7 text-[12px]" onClick={loadB} disabled={loadingB}>
                  Odśwież
                </button>
              )}
              <button className="ml-auto flex items-center gap-2 text-[13px] text-[var(--text-2)]" onClick={() => setOnlyDiff(!onlyDiff)}>
                Tylko różnice
                <span className="switch" data-on={onlyDiff} />
              </button>
            </div>

            {(!a || !b) && <div className="panel px-5 py-6 text-[14px] text-[var(--text-2)]">{loadingB ? 'Zbieram bieżący stan (kilka sekund)…' : 'Wczytuję…'}</div>}

            {a && b && (
              <>
                <div className="flex flex-wrap gap-2 text-[13px]">
                  <Badge color="var(--ok)" n={sum.better} label="lepiej" />
                  <Badge color="var(--crit)" n={sum.worse} label="gorzej" />
                  <Badge color="var(--accent)" n={sum.changed} label="zmian" />
                </div>
                {sections.map((sec) => {
                  const rows = onlyDiff ? sec.rows.filter((r) => r.change !== 'same') : sec.rows;
                  if (!rows.length) return null;
                  return (
                    <section key={sec.title} className="panel overflow-hidden">
                      <div className="label px-4 pt-3 pb-2">{sec.title}</div>
                      <div className="grid grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1fr)_90px] gap-x-3 px-4 pb-1 text-[12px] text-[var(--text-3)]">
                        <span />
                        <span className="truncate">{a.name}</span>
                        <span className="truncate">{b.id === a.id ? '' : bId === NOW ? 'Teraz' : b.name}</span>
                        <span />
                      </div>
                      {rows.map((r, i) => (
                        <div key={i} className="row grid grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1fr)_90px] items-baseline gap-x-3 border-t border-[var(--line)] px-4 py-1.5 text-[13px]">
                          <span className="truncate text-[var(--text-2)]" title={r.label}>
                            {r.label}
                          </span>
                          <span className="num truncate text-[var(--text-3)]" title={r.a}>
                            {r.a}
                          </span>
                          <span className="num truncate" title={r.b} style={{ color: r.change === 'same' ? 'var(--text-2)' : CHANGE_STYLE[r.change].color }}>
                            {r.b}
                          </span>
                          <span className="num text-right text-[12px]" style={{ color: CHANGE_STYLE[r.change].color }}>
                            {r.delta ?? CHANGE_STYLE[r.change].label}
                          </span>
                        </div>
                      ))}
                    </section>
                  );
                })}
                {onlyDiff && sum.better + sum.worse + sum.changed === 0 && <div className="panel px-5 py-5 text-[14px] text-[var(--text-2)]">Brak różnic.</div>}
                {(a.idle.busy || b.idle.busy) && (
                  <div className="px-1 text-[12px] text-[var(--text-3)]">
                    Uwaga: {a.idle.busy && b.idle.busy ? 'obie migawki' : a.idle.busy ? `migawka „${a.name}”` : 'stan bieżący'} powstały pod obciążeniem — temperatury nie są
                    porównywalne ze spoczynkiem.
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Badge({ color, n, label }: { color: string; n: number; label: string }) {
  return (
    <span className="pill" style={{ borderColor: n ? color : undefined, color: n ? color : undefined }}>
      <span className="num">{n}</span> {label}
    </span>
  );
}
