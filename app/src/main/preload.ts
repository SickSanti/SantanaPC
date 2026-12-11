import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { Mode, SnapshotMessage } from '../shared/protocol';
import type { SantanaApi, SidecarStatus } from '../shared/types';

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
  getStatus: () => ipcRenderer.invoke('sidecar:status'),
  onStatus: (cb) => on<SidecarStatus>('sidecar:status', cb),
  onSnapshot: (cb) => on<SnapshotMessage>('sidecar:snapshot', cb),
  openExternal: (target) => ipcRenderer.send('open-external', target),
  restartSidecar: () => ipcRenderer.send('sidecar:restart'),
};

contextBridge.exposeInMainWorld('santana', api);
