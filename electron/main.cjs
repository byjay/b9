/**
 * MultiWeb Grid 9 — Electron Main Process (Windows Desktop App & NSIS .exe)
 *
 * 기능:
 * 1) 내장 로컬 제어 서버(dist-server/server.mjs)를 127.0.0.1 루프백 포트로 기동
 * 2) 9개 독립 <webview partition="persist:slot-1..9"> 세션 구성 (각 슬롯별 독립 쿠키·로그인 유지)
 * 3) Windows 레지스트리(StartMenuInternet / App Paths) + 표준 경로 전체 PC 브라우저 자동 탐색 IPC
 * 4) 네이티브 파일 선택기(.exe) 및 PC 설치 브라우저 독립 프로필 실행 IPC
 */
'use strict';

const { app, BrowserWindow, dialog, ipcMain, session, shell } = require('electron');
const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ALLOWED_BROWSER_EXE_NAMES = new Set([
  'chrome.exe',
  'msedge.exe',
  'whale.exe',
  'brave.exe',
  'vivaldi.exe',
  'opera.exe',
  'launcher.exe',
  'arc.exe',
  'chromium.exe',
  'thorium.exe',
  'browser.exe',
  'centbrowser.exe',
  'sidekick.exe',
  'iridium.exe',
  'firefox.exe',
  'librewolf.exe',
  'waterfox.exe',
  'zen.exe',
]);

const GECKO_EXE_NAMES = new Set(['firefox.exe', 'librewolf.exe', 'waterfox.exe', 'zen.exe']);

let mainWindow = null;
let activePort = 3000;

function isSafeBrowserExePath(exePath) {
  if (typeof exePath !== 'string') return false;
  const trimmed = exePath.trim();
  if (!trimmed || trimmed.length > 260) return false;
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) return false;
  if (trimmed.includes('..') || /["'`&|;<>^%!\r\n]/.test(trimmed)) return false;
  if (!/^[A-Za-z]:\\/.test(trimmed)) return false;
  const base = path.win32.basename(trimmed).toLowerCase();
  return ALLOWED_BROWSER_EXE_NAMES.has(base);
}

function isSafeHttpUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function findAvailablePort(preferred = 3000) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', () => {
      const fallback = net.createServer();
      fallback.unref();
      fallback.on('error', reject);
      fallback.listen(0, '127.0.0.1', () => {
        const addr = fallback.address();
        const port = typeof addr === 'object' && addr ? addr.port : 3000;
        fallback.close(() => resolve(port));
      });
    });
    server.listen(preferred, '127.0.0.1', () => {
      server.close(() => resolve(preferred));
    });
  });
}

function waitForHealth(port, timeoutMs = 20000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      const req = http.get(`http://127.0.0.1:${port}/api/health`, (res) => {
        res.resume();
        if (res.statusCode === 200) {
          resolve();
        } else if (Date.now() - started > timeoutMs) {
          reject(new Error(`서버 응답 코드 ${res.statusCode}`));
        } else {
          setTimeout(check, 200);
        }
      });
      req.on('error', () => {
        if (Date.now() - started > timeoutMs) {
          reject(new Error('로컬 제어 서버 시작 시간 초과'));
        } else {
          setTimeout(check, 200);
        }
      });
      req.setTimeout(1500, () => req.destroy());
    };
    check();
  });
}

async function startEmbeddedServer() {
  const appPath = app.getAppPath();
  const userDataDir = app.getPath('userData');
  const distDir = path.join(appPath, 'dist');
  const bundledServer = path.join(appPath, 'dist-server', 'server.mjs');

  activePort = await findAvailablePort(Number(process.env.PORT || 3000));

  process.env.NODE_ENV = 'production';
  process.env.PORT = String(activePort);
  process.env.MULTIGRID9_HOST = '127.0.0.1';
  process.env.MULTIGRID9_DATA_DIR = path.join(userDataDir, 'data');
  process.env.MULTIGRID9_CONFIG_DIR = path.join(userDataDir, 'config');
  process.env.MULTIGRID9_DIST_DIR = distDir;
  process.env.MULTIGRID9_APP_VERSION = app.getVersion();

  if (fs.existsSync(bundledServer)) {
    await import(pathToFileURL(bundledServer).href);
    await waitForHealth(activePort);
    return `http://127.0.0.1:${activePort}`;
  }

  // 개발 모드(desktop:dev): 이미 실행 중인 dev 서버 또는 3000 포트에 연결
  const devUrl = process.env.MULTIGRID9_DEV_URL || `http://127.0.0.1:${activePort}`;
  return devUrl;
}

const DESKTOP_CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36';

function configureSlotPartitions() {
  for (let slotId = 1; slotId <= 9; slotId += 1) {
    const partSession = session.fromPartition(`persist:slot-${slotId}`);
    // Electron/ 버전을 제거한 표준 Chrome UA 적용 (Google/Cloudflare 로그인 호환)
    partSession.setUserAgent(DESKTOP_CHROME_UA);
    partSession.webRequest.onBeforeSendHeaders((details, callback) => {
      const headers = { ...(details.requestHeaders || {}) };
      headers['User-Agent'] = DESKTOP_CHROME_UA;
      headers['Accept-Language'] = 'ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7';
      callback({ requestHeaders: headers });
    });
    partSession.webRequest.onHeadersReceived((details, callback) => {
      const headers = { ...(details.responseHeaders || {}) };
      for (const key of Object.keys(headers)) {
        const lower = key.toLowerCase();
        if (lower === 'x-frame-options' || lower === 'frame-options') {
          delete headers[key];
        }
      }
      callback({ responseHeaders: headers });
    });
  }

  // 각 <webview>에서 열리는 Google/Apple/Microsoft OAuth 로그인 팝업이 동일 슬롯 파티션 쿠키를 공유하도록 허용
  app.on('web-contents-created', (_event, contents) => {
    if (contents.getType() !== 'webview') return;
    contents.setUserAgent(DESKTOP_CHROME_UA);
    contents.setWindowOpenHandler(({ url }) => {
      if (!isSafeHttpUrl(url)) {
        return { action: 'deny' };
      }
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 520,
          height: 700,
          autoHideMenuBar: true,
          webPreferences: {
            session: contents.session,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    });
  });
}

function execFileAsync(command, args, timeoutMs = 4500) {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout) => {
      if (err) {
        resolve('');
        return;
      }
      resolve(String(stdout || ''));
    });
  });
}

async function scanWindowsBrowsersNative() {
  if (process.platform !== 'win32') {
    return { browsers: [], platform: process.platform };
  }

  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const localApp = process.env.LOCALAPPDATA || '';

  const candidates = [
    ['chrome', 'Google Chrome', path.win32.join(pf, 'Google\\Chrome\\Application\\chrome.exe')],
    ['chrome', 'Google Chrome', path.win32.join(pf86, 'Google\\Chrome\\Application\\chrome.exe')],
    ['chrome', 'Google Chrome', localApp && path.win32.join(localApp, 'Google\\Chrome\\Application\\chrome.exe')],
    ['chrome-beta', 'Google Chrome Beta', path.win32.join(pf, 'Google\\Chrome Beta\\Application\\chrome.exe')],
    ['chrome-dev', 'Google Chrome Dev', path.win32.join(pf, 'Google\\Chrome Dev\\Application\\chrome.exe')],
    ['chrome-canary', 'Google Chrome Canary', localApp && path.win32.join(localApp, 'Google\\Chrome SxS\\Application\\chrome.exe')],
    ['edge', 'Microsoft Edge', path.win32.join(pf86, 'Microsoft\\Edge\\Application\\msedge.exe')],
    ['edge', 'Microsoft Edge', path.win32.join(pf, 'Microsoft\\Edge\\Application\\msedge.exe')],
    ['edge-beta', 'Microsoft Edge Beta', path.win32.join(pf86, 'Microsoft\\Edge Beta\\Application\\msedge.exe')],
    ['edge-dev', 'Microsoft Edge Dev', path.win32.join(pf86, 'Microsoft\\Edge Dev\\Application\\msedge.exe')],
    ['whale', 'Naver Whale', path.win32.join(pf, 'Naver\\Naver Whale\\Application\\whale.exe')],
    ['whale', 'Naver Whale', path.win32.join(pf86, 'Naver\\Naver Whale\\Application\\whale.exe')],
    ['whale', 'Naver Whale', localApp && path.win32.join(localApp, 'Naver\\Naver Whale\\Application\\whale.exe')],
    ['brave', 'Brave Browser', path.win32.join(pf, 'BraveSoftware\\Brave-Browser\\Application\\brave.exe')],
    ['brave', 'Brave Browser', localApp && path.win32.join(localApp, 'BraveSoftware\\Brave-Browser\\Application\\brave.exe')],
    ['vivaldi', 'Vivaldi', localApp && path.win32.join(localApp, 'Vivaldi\\Application\\vivaldi.exe')],
    ['vivaldi', 'Vivaldi', path.win32.join(pf, 'Vivaldi\\Application\\vivaldi.exe')],
    ['opera', 'Opera', localApp && path.win32.join(localApp, 'Programs\\Opera\\opera.exe')],
    ['opera', 'Opera', localApp && path.win32.join(localApp, 'Programs\\Opera\\launcher.exe')],
    ['opera-gx', 'Opera GX', localApp && path.win32.join(localApp, 'Programs\\Opera GX\\opera.exe')],
    ['opera-gx', 'Opera GX', localApp && path.win32.join(localApp, 'Programs\\Opera GX\\launcher.exe')],
    ['arc', 'Arc Browser', localApp && path.win32.join(localApp, 'Arc\\Application\\Arc.exe')],
    ['chromium', 'Chromium', localApp && path.win32.join(localApp, 'Chromium\\Application\\chrome.exe')],
    ['thorium', 'Thorium Browser', localApp && path.win32.join(localApp, 'Thorium\\Application\\thorium.exe')],
    ['firefox', 'Mozilla Firefox', path.win32.join(pf, 'Mozilla Firefox\\firefox.exe')],
    ['firefox', 'Mozilla Firefox', path.win32.join(pf86, 'Mozilla Firefox\\firefox.exe')],
    ['librewolf', 'LibreWolf', path.win32.join(pf, 'LibreWolf\\librewolf.exe')],
    ['waterfox', 'Waterfox', path.win32.join(pf, 'Waterfox\\waterfox.exe')],
    ['zen', 'Zen Browser', path.win32.join(pf, 'Zen Browser\\zen.exe')],
  ];

  const foundByPath = new Map();
  for (const [id, name, exePath] of candidates) {
    if (!exePath || !fs.existsSync(exePath)) continue;
    const key = exePath.toLowerCase();
    if (foundByPath.has(key)) continue;
    const base = path.win32.basename(exePath).toLowerCase();
    const isGecko = GECKO_EXE_NAMES.has(base);
    foundByPath.set(key, {
      id,
      name,
      exePath,
      engine: isGecko ? 'gecko' : 'chromium',
      cdp: !isGecko,
      installed: true,
      source: 'filesystem',
      version: null,
    });
  }

  // 레지스트리 StartMenuInternet 추가 스캔
  for (const hive of ['HKLM', 'HKCU']) {
    const out = await execFileAsync('reg', [
      'query',
      `${hive}\\SOFTWARE\\Clients\\StartMenuInternet`,
      '/s',
      '/v',
      '',
    ]);
    for (const line of out.split(/\r?\n/)) {
      const m = line.match(/([A-Za-z]:\\[^"\r\n]*?\.exe)/i);
      if (!m) continue;
      const exePath = m[1].trim();
      if (!isSafeBrowserExePath(exePath) || !fs.existsSync(exePath)) continue;
      const key = exePath.toLowerCase();
      if (foundByPath.has(key)) continue;
      const base = path.win32.basename(exePath).toLowerCase();
      const isGecko = GECKO_EXE_NAMES.has(base);
      foundByPath.set(key, {
        id: base.replace(/\.exe$/i, ''),
        name: base.replace(/\.exe$/i, ''),
        exePath,
        engine: isGecko ? 'gecko' : 'chromium',
        cdp: !isGecko,
        installed: true,
        source: 'registry',
        version: null,
      });
    }
  }

  // 실제 PE 버전 조회
  const list = [...foundByPath.values()];
  for (const item of list) {
    const escaped = item.exePath.replace(/'/g, "''");
    const ver = (
      await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-Command', `(Get-Item -LiteralPath '${escaped}').VersionInfo.ProductVersion`],
        2500
      )
    ).trim();
    if (/^\d+\.\d+/.test(ver)) {
      item.version = ver;
    }
  }

  return {
    hostPlatform: process.platform,
    scannedAt: new Date().toISOString(),
    browsers: list.map((b) => ({
      ...b,
      version: b.version || '미확인',
    })),
  };
}

function launchSingleBrowser(payload) {
  const { exePath, url, profileDir, cdpPort } = payload || {};
  if (!isSafeBrowserExePath(exePath)) {
    return { ok: false, error: '허용되지 않은 브라우저 실행 파일 경로입니다.' };
  }
  if (!fs.existsSync(exePath)) {
    return { ok: false, error: `실행 파일을 찾을 수 없습니다: ${exePath}` };
  }
  if (!isSafeHttpUrl(url)) {
    return { ok: false, error: 'http/https 주소만 실행할 수 있습니다.' };
  }

  const base = path.win32.basename(exePath).toLowerCase();
  const isGecko = GECKO_EXE_NAMES.has(base);
  const resolvedProfile = path.join(
    app.getPath('userData'),
    'profiles',
    String(profileDir || 'slot-01').replace(/[^a-zA-Z0-9_-]/g, '')
  );
  fs.mkdirSync(resolvedProfile, { recursive: true });

  const rawPort = Number(cdpPort);
  const safeCdpPort =
    Number.isInteger(rawPort) && rawPort >= 1024 && rawPort <= 65535 ? rawPort : 9222;

  const args = isGecko
    ? ['-no-remote', '-profile', resolvedProfile, url]
    : [
        `--user-data-dir=${resolvedProfile}`,
        `--remote-debugging-port=${safeCdpPort}`,
        '--remote-debugging-address=127.0.0.1',
        '--no-first-run',
        '--no-default-browser-check',
        url,
      ];

  const child = spawn(exePath, args, { detached: true, stdio: 'ignore' });
  child.unref();
  return { ok: true };
}

function registerIpcHandlers() {
  ipcMain.handle('multigrid:scan-browsers', async () => scanWindowsBrowsersNative());

  ipcMain.handle('multigrid:pick-browser-exe', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'PC에 설치된 브라우저 실행 파일(.exe) 선택',
      properties: ['openFile'],
      filters: [{ name: '브라우저 실행 파일 (*.exe)', extensions: ['exe'] }],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    const picked = res.filePaths[0];
    if (!isSafeBrowserExePath(picked)) {
      dialog.showErrorBox(
        '허용되지 않은 실행 파일',
        '지원되는 브라우저 실행 파일(chrome.exe, msedge.exe, whale.exe, brave.exe, vivaldi.exe, opera.exe, arc.exe, firefox.exe 등)만 등록할 수 있습니다.'
      );
      return null;
    }
    const base = path.win32.basename(picked).toLowerCase();
    const isGecko = GECKO_EXE_NAMES.has(base);
    return {
      name: path.win32.basename(picked, '.exe'),
      exePath: picked,
      version: '미확인',
      engine: isGecko ? 'gecko' : 'chromium',
      cdp: !isGecko,
    };
  });

  ipcMain.handle('multigrid:launch-slot-browser', async (_ev, payload) =>
    launchSingleBrowser(payload)
  );

  ipcMain.handle('multigrid:launch-all-browsers', async (_ev, items) => {
    const list = Array.isArray(items) ? items.slice(0, 9) : [];
    let launched = 0;
    let failed = 0;
    for (const item of list) {
      const r = launchSingleBrowser(item);
      if (r.ok) launched += 1;
      else failed += 1;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return {
      ok: launched > 0,
      launched,
      error: failed > 0 ? `${failed}개 슬롯 실행 실패` : undefined,
    };
  });
}

async function createMainWindow(startUrl) {
  mainWindow = new BrowserWindow({
    width: 1520,
    height: 940,
    minWidth: 1024,
    minHeight: 680,
    title: 'MultiWeb Grid 9 — 9창 멀티 브라우저 AI 관제',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
      sandbox: false,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeHttpUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  await mainWindow.loadURL(startUrl);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

const gotSingleLock = app.requestSingleInstanceLock();
if (!gotSingleLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    configureSlotPartitions();
    registerIpcHandlers();
    try {
      const startUrl = await startEmbeddedServer();
      await createMainWindow(startUrl);
    } catch (err) {
      dialog.showErrorBox(
        'MultiWeb Grid 9 시작 오류',
        err instanceof Error ? err.message : String(err)
      );
      app.quit();
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
