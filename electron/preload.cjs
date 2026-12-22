/**
 * MultiWeb Grid 9 — Electron Preload Bridge (contextIsolation: true)
 * 렌더러에 최소 권한 IPC 메서드만 안전하게 노출합니다.
 */
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('multiGridDesktop', {
  isElectron: true,
  platform: process.platform,
  appVersion: process.env.MULTIGRID9_APP_VERSION || '1.0.0',
  scanInstalledBrowsers: () => ipcRenderer.invoke('multigrid:scan-browsers'),
  pickBrowserExe: () => ipcRenderer.invoke('multigrid:pick-browser-exe'),
  launchSlotBrowser: (payload) => ipcRenderer.invoke('multigrid:launch-slot-browser', payload),
  launchAllBrowsers: (items) => ipcRenderer.invoke('multigrid:launch-all-browsers', items),
});
