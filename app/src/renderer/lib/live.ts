import { useEffect, useMemo, useRef, useState } from 'react';
import { extractMetrics, HISTORY_MAX, toHistoryPoint, type HistoryPoint, type Metrics } from '../../shared/metrics';
import type { Disk, SnapshotMessage } from '../../shared/protocol';
import { detectAlerts, type Alert } from '../../shared/throttle';
import type { IncidentSummary, SidecarStatus } from '../../shared/types';

export interface ActiveAlert extends Alert {
  since: number;
  lastSeen: number;
  active: boolean;
}

/** Alert pokazujemy po 2 kolejnych próbkach (bez migotania) i trzymamy 30 s po ustąpieniu. */
const CONFIRM = 2;
const LINGER_MS = 30_000;

export function useLive() {
  const [status, setStatus] = useState<SidecarStatus | null>(null);
  const [snap, setSnap] = useState<SnapshotMessage | null>(null);
  const [history, setHistory] = useState<HistoryPoint[]>([]);
  const [disks, setDisks] = useState<Disk[] | null>(null);
  const [newIncident, setNewIncident] = useState<IncidentSummary | null>(null);
  const [alerts, setAlerts] = useState<ActiveAlert[]>([]);
  const counts = useRef(new Map<string, number>());
  const book = useRef(new Map<string, ActiveAlert>());

  useEffect(() => {
    const api = window.santana;
    api.getStatus().then(setStatus);
    api.getHistory().then((h) => setHistory(h));
    api.getDisks().then((d) => d && setDisks(d));

    const offs = [
      api.onStatus((s) => {
        setStatus(s);
        if (s.phase === 'starting') setSnap(null);
      }),
      api.onSnapshot((s) => {
        setSnap(s);
        const m = extractMetrics(s);
        setHistory((h) => {
          const next = h.length >= HISTORY_MAX ? h.slice(h.length - HISTORY_MAX + 1) : h.slice();
          next.push(toHistoryPoint(m));
          return next;
        });
        updateAlerts(m);
      }),
      api.onDisks(setDisks),
      api.onIncident(setNewIncident),
    ];
    // Po ponownym pokazaniu okna (było schowane w zasobniku) uzupełniamy historię z procesu głównego.
    const onVis = () => {
      if (document.visibilityState === 'visible') api.getHistory().then(setHistory);
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      offs.forEach((f) => f());
      document.removeEventListener('visibilitychange', onVis);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function updateAlerts(m: Metrics) {
    const now = Date.now();
    const found = detectAlerts(m);
    const ids = new Set(found.map((a) => a.id));
    for (const id of [...counts.current.keys()]) if (!ids.has(id)) counts.current.delete(id);
    for (const a of found) {
      const c = (counts.current.get(a.id) ?? 0) + 1;
      counts.current.set(a.id, c);
      if (c < CONFIRM) continue;
      const prev = book.current.get(a.id);
      book.current.set(a.id, { ...a, since: prev?.active ? prev.since : now, lastSeen: now, active: true });
    }
    for (const [id, a] of book.current) {
      if (!ids.has(id)) {
        if (now - a.lastSeen > LINGER_MS) book.current.delete(id);
        else book.current.set(id, { ...a, active: false });
      }
    }
    setAlerts([...book.current.values()].sort((a, b) => rank(b) - rank(a)));
  }

  const metrics = useMemo(() => (snap ? extractMetrics(snap) : null), [snap]);

  return { status, snap, metrics, history, disks, alerts, newIncident, dismissIncident: () => setNewIncident(null) };
}

const rank = (a: ActiveAlert) => (a.active ? 10 : 0) + (a.level === 'crit' ? 2 : a.level === 'warn' ? 1 : 0);
