import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import type { Disk, Mode, SnapshotMessage } from '../shared/protocol';
import type { IncidentSummary, NavTarget, NotifyEntry, SantanaApi, Settings, SidecarStatus, StressState, UpdateState } from '../shared/types';
import type { SmartDiskHistory } from '../shared/smart';
import type { FanState } from '../shared/fans';
import type { OpenResult } from '../shared/package';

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
  fansSetAuto: (patch) => ipcRenderer.send('fans:set-auto', patch),
  fansListProcesses: () => ipcRenderer.invoke('fans:processes'),
  fansPickExe: () => ipcRenderer.invoke('fans:pick-exe'),
  stressGet: () => ipcRenderer.invoke('stress:get'),
  stressStart: (opts) => ipcRenderer.invoke('stress:start', opts),
  stressStop: () => ipcRenderer.send('stress:stop'),
  onStress: (cb) => on<StressState>('stress:state', cb),
  setTrayTemp: (v) => ipcRenderer.invoke('settings:set-tray-temp', v),
  onSettings: (cb) => on<Settings>('settings:changed', cb),
  diagScan: (days) => ipcRenderer.invoke('diag:scan', days),
  diagClear: (clear) => ipcRenderer.invoke('diag:clear', clear),
  diagDumps: () => ipcRenderer.invoke('diag:dumps'),
  diagCdb: () => ipcRenderer.invoke('diag:cdb'),
  diagInstallWinDbg: () => ipcRenderer.invoke('diag:install-windbg'),
  diagAnalyze: (p) => ipcRenderer.invoke('diag:analyze', p),
  diagEnableDumps: () => ipcRenderer.invoke('diag:enable-dumps'),
  diagCopyReport: () => ipcRenderer.invoke('diag:copy-report'),
  diagCopyAiReport: (p) => ipcRenderer.invoke('diag:copy-ai-report', p),
  openExternal: (target) => ipcRenderer.send('open-external', target),
  restartSidecar: () => ipcRenderer.send('sidecar:restart'),
  setNotify: (patch) => ipcRenderer.invoke('settings:set-notify', patch),
  notifyList: () => ipcRenderer.invoke('notify:list'),
  updateState: () => ipcRenderer.invoke('update:state'),
  updateCheck: () => ipcRenderer.invoke('update:check'),
  updateAsk: () => ipcRenderer.send('update:ask'),
  setUpdateAuto: (auto) => ipcRenderer.invoke('update:set-auto', auto),
  onUpdate: (cb) => on<UpdateState>('update:state', cb),
  driversScan: () => ipcRenderer.invoke('drivers:scan'),
  driversWu: (force) => ipcRenderer.invoke('drivers:wu', force),
  driversOpen: (target) => ipcRenderer.send('drivers:open', target),
  packageExport: () => ipcRenderer.invoke('package:export'),
  packageOpenDialog: () => ipcRenderer.invoke('package:open-dialog'),
  packageOpenPath: (p) => ipcRenderer.invoke('package:open-path', p),
  packagePending: () => ipcRenderer.invoke('package:pending'),
  onPackageOpened: (cb) => on<OpenResult>('package:opened', cb),
  onNavigate: (cb) => on<NavTarget>('nav:go', cb),
  pathForFile: (file) => webUtils.getPathForFile(file),
  notifyClear: () => ipcRenderer.invoke('notify:clear'),
  notifyTest: () => ipcRenderer.invoke('notify:test'),
  onNotify: (cb) => on<NotifyEntry>('notify:new', cb),
  smartHistory: () => ipcRenderer.invoke('smart:history'),
  smartAck: (key) => ipcRenderer.invoke('smart:ack', key),
  onSmartHistory: (cb) => on<SmartDiskHistory[]>('smart:history', cb),
  auditRun: () => ipcRenderer.invoke('audit:run'),
  snapshotsList: () => ipcRenderer.invoke('snapshots:list'),
  snapshotGet: (id) => ipcRenderer.invoke('snapshots:get', id),
  snapshotCurrent: () => ipcRenderer.invoke('snapshots:current'),
  snapshotCreate: (name) => ipcRenderer.invoke('snapshots:create', name),
  snapshotRename: (id, name) => ipcRenderer.invoke('snapshots:rename', id, name),
  snapshotDelete: (id) => ipcRenderer.invoke('snapshots:delete', id),
};

contextBridge.exposeInMainWorld('santana', api);
