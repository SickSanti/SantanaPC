import { createContext, useContext } from 'react';
import type { AuditReport } from '../../shared/audit';
import type { CdbInfo, DiagReport, DumpsResult } from '../../shared/diag';
import type { DriverInventory, WuResult } from '../../shared/drivers';
import type { OpenedPackage } from '../../shared/package';
import type { PcSnapshot, SnapshotSummary } from '../../shared/snapshots';
import type { Incident, IncidentSummary } from '../../shared/types';

/*
  Źródło danych dla zakładek, które da się oglądać z paczki .santanapc
  (Stabilność, Czarna skrzynka, Dyski, Konfiguracja, Migawki, Sterowniki).
   - na co dzień: ten komputer (window.santana),
   - w podglądzie: wyłącznie dane z paczki, readOnly = true → zakładki ukrywają przyciski, które coś zmieniają.
  Podgląd nie wysyła do procesu głównego niczego poza odczytem pliku — mój komputer działa w tle bez zmian.
*/

export interface DataSource {
  readOnly: boolean;
  /** paczka w podglądzie (null = ten komputer) */
  preview: OpenedPackage | null;
  diagScan(days: number): Promise<DiagReport>;
  diagDumps(): Promise<DumpsResult>;
  diagCdb(): Promise<CdbInfo>;
  listIncidents(): Promise<IncidentSummary[]>;
  getIncident(id: string): Promise<Incident | null>;
  auditRun(): Promise<AuditReport>;
  snapshotsList(): Promise<SnapshotSummary[]>;
  snapshotGet(id: string): Promise<PcSnapshot | null>;
  driversScan(): Promise<DriverInventory>;
  driversWu(force: boolean): Promise<WuResult>;
}

export const liveSource: DataSource = {
  readOnly: false,
  preview: null,
  diagScan: (d) => window.santana.diagScan(d),
  diagDumps: () => window.santana.diagDumps(),
  diagCdb: () => window.santana.diagCdb(),
  listIncidents: () => window.santana.listIncidents(),
  getIncident: (id) => window.santana.getIncident(id),
  auditRun: () => window.santana.auditRun(),
  snapshotsList: () => window.santana.snapshotsList(),
  snapshotGet: (id) => window.santana.snapshotGet(id),
  driversScan: () => window.santana.driversScan(),
  driversWu: (f) => window.santana.driversWu(f),
};

const summary = (i: Incident): IncidentSummary => ({
  id: i.id,
  kind: i.kind,
  at: i.at,
  lastSampleAt: i.lastSampleAt,
  events: i.events ?? [],
  seconds: i.data.t.length >= 2 ? Math.round((i.data.t[i.data.t.length - 1] - i.data.t[0]) / 1000) : 0,
});

export function previewSource(opened: OpenedPackage): DataSource {
  const p = opened.pkg;
  const none = <T,>(v: T) => Promise.resolve(v);
  const emptyInv: DriverInventory = { at: p.exportedAt, ok: false, error: 'Paczka nie zawiera listy sterowników.', drivers: [], problems: [], board: null, bios: null, cpuVendor: null, runtimes: null };
  return {
    readOnly: true,
    preview: opened,
    diagScan: () => none(p.stability.report),
    diagDumps: () => none(p.stability.dumps ?? { dumps: [], error: 'Paczka nie zawiera listy zrzutów pamięci.', analyses: {} }),
    diagCdb: () => none({ path: null, symbolCache: '' }),
    listIncidents: () => none(p.recorder.incidents.map(summary).sort((a, b) => b.at - a.at)),
    getIncident: (id) => none(p.recorder.incidents.find((i) => i.id === id) ?? null),
    auditRun: () => none(p.audit ?? { at: p.exportedAt, items: [] }),
    snapshotsList: () => none(p.snapshots.map((s) => ({ id: s.id, name: s.name, createdAt: s.createdAt })).sort((a, b) => b.createdAt - a.createdAt)),
    snapshotGet: (id) => none(p.snapshots.find((s) => s.id === id) ?? null),
    driversScan: () => none(p.drivers.inventory ?? emptyInv),
    driversWu: () => none(p.drivers.wu ?? { at: p.exportedAt, ok: false, error: 'Paczka nie zawiera wyniku Windows Update (znajomy nie sprawdzał go przed eksportem).', items: [] }),
  };
}

export const SourceContext = createContext<DataSource>(liveSource);
export const useSource = () => useContext(SourceContext);
