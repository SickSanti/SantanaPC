import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { Disk, Mode, SnapshotMessage } from '../shared/protocol';
import type { IncidentSummary, SantanaApi, SidecarStatus } from '../shared/types';
import type { FanState } from '../shared/fans';

const on = <T>(channel: string, cb: (v: T) => void) => {
  const h = (_e: IpcRendererEvent, v: T) => cb(v);
  ipcRenderer.on(channel, h);
  return () => {
    ipcRenderer.removeListener(channel, h);
  };
};

const api: SantanaApi = {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setMode: (mode: Mode) => ipcRenderer.send('sidecar:set-mode', mode),
  setElevate: (elevate: boolean) => ipcRenderer.send('sidecar:set-elevate', elevate),
  setAdvanced: (advanced: boolean) => ipcRenderer.send('settings:set-advanced', advanced),
  getStatus: () => ipcRenderer.invoke('sidecar:status'),
  onStatus: (cb) => on<SidecarStatus>('sidecar:status', cb),
  onSnapshot: (cb) => on<SnapshotMessage>('sidecar:snapshot', cb),
  getHistory: () => ipcRenderer.invoke('history:get'),
  getDisks: () => ipcRenderer.invoke('disks:get'),
  onDisks: (cb) => on<Disk[]>('sidecar:disks', cb),
  refreshDisks: () => ipcRenderer.send('disks:refresh'),
  recorderLive: () => ipcRenderer.invoke('recorder:live'),
  listIncidents: () => ipcRenderer.invoke('incidents:list'),
  getIncident: (id) => ipcRenderer.invoke('incidents:get', id),
  deleteIncident: (id) => ipcRenderer.invoke('incidents:delete', id),
  saveTestIncident: () => ipcRenderer.invoke('incidents:test'),
  onIncident: (cb) => on<IncidentSummary>('incidents:new', cb),
  appInfo: () => ipcRenderer.invoke('app:info'),
  setAutostart: (enabled) => ipcRenderer.invoke('app:set-autostart', enabled),
  installPawnIo: () => ipcRenderer.invoke('pawnio:install'),
  setWelcomed: () => ipcRenderer.send('app:welcomed'),
  fansGet: () => ipcRenderer.invoke('fans:get'),
  onFans: (cb) => on<FanState>('fans:state', cb),
  fansSetProfile: (p) => ipcRenderer.send('fans:set-profile', p),
  fansSetChannel: (id, patch) => ipcRenderer.send('fans:set-channel', id, patch),
  fansSetCurve: (id, profile, points) => ipcRenderer.send('fans:set-curve', id, profile, points),
  fansCalibrate: (id) => ipcRenderer.send('fans:calibrate', id),
  fansCancelCalibration: () => ipcRenderer.send('fans:cancel-calibration'),
  fansIdentify: (id) => ipcRenderer.send('fans:identify', id),
  diagScan: (days) => ipcRenderer.invoke('diag:scan', days),
  diagDumps: () => ipcRenderer.invoke('diag:dumps'),
  diagCdb: () => ipcRenderer.invoke('diag:cdb'),
  diagAnalyze: (p) => ipcRenderer.invoke('diag:analyze', p),
  diagEnableDumps: () => ipcRenderer.invoke('diag:enable-dumps'),
  diagCopyReport: () => ipcRenderer.invoke('diag:copy-report'),
  openExternal: (target) => ipcRenderer.send('open-external', target),
  restartSidecar: () => ipcRenderer.send('sidecar:restart'),
};

contextBridge.exposeInMainWorld('santana', api);
