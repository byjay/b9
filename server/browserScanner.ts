/**
 * 실제 로컬 PC(Windows 레지스트리/파일시스템, Linux/macOS 실행 경로)에 설치된 모든 브라우저 자동 탐색기
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  classifyBrowserExe,
  parseRegistryBrowserOutput,
} from '../src/core/detector.ts';
import type { DetectedBrowser } from '../src/core/types.ts';

export interface HostBrowserScanResult {
  hostPlatform: NodeJS.Platform;
  scannedAt: string;
  browsers: DetectedBrowser[];
  message: string;
}

function expandWinPath(template: string): string {
  return template.replace(/%([^%]+)%/g, (_, envName: string) => process.env[envName] ?? `%${envName}%`);
}

function readWindowsExeVersion(exePath: string): string {
  try {
    const out = execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `(Get-Item -LiteralPath '${exePath.replace(/'/g, "''")}').VersionInfo.ProductVersion`,
      ],
      { encoding: 'utf8', timeout: 3000, windowsHide: true }
    ).trim();
    return out || 'detected';
  } catch {
    return 'detected';
  }
}

const WINDOWS_INSTALL_CANDIDATES: Array<{ id: string; name: string; paths: string[]; engine: 'chromium' | 'gecko'; cdp: boolean }> = [
  {
    id: 'chrome',
    name: 'Google Chrome',
    engine: 'chromium',
    cdp: true,
    paths: [
      '%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe',
      '%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe',
      '%LOCALAPPDATA%\\Google\\Chrome\\Application\\chrome.exe',
    ],
  },
  {
    id: 'chrome-beta',
    name: 'Google Chrome Beta',
    engine: 'chromium',
    cdp: true,
    paths: [
      '%ProgramFiles%\\Google\\Chrome Beta\\Application\\chrome.exe',
      '%LOCALAPPDATA%\\Google\\Chrome Beta\\Application\\chrome.exe',
    ],
  },
  {
    id: 'chrome-canary',
    name: 'Google Chrome Canary',
    engine: 'chromium',
    cdp: true,
    paths: ['%LOCALAPPDATA%\\Google\\Chrome SxS\\Application\\chrome.exe'],
  },
  {
    id: 'msedge',
    name: 'Microsoft Edge',
    engine: 'chromium',
    cdp: true,
    paths: [
      '%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe',
      '%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe',
    ],
  },
  {
    id: 'msedge-beta',
    name: 'Microsoft Edge Beta',
    engine: 'chromium',
    cdp: true,
    paths: ['%ProgramFiles(x86)%\\Microsoft\\Edge Beta\\Application\\msedge.exe'],
  },
  {
    id: 'whale',
    name: 'Naver Whale',
    engine: 'chromium',
    cdp: true,
    paths: [
      '%ProgramFiles%\\Naver\\Naver Whale\\Application\\whale.exe',
      '%ProgramFiles(x86)%\\Naver\\Naver Whale\\Application\\whale.exe',
      '%LOCALAPPDATA%\\Naver\\Naver Whale\\Application\\whale.exe',
    ],
  },
  {
    id: 'brave',
    name: 'Brave Browser',
    engine: 'chromium',
    cdp: true,
    paths: [
      '%ProgramFiles%\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
      '%ProgramFiles(x86)%\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
      '%LOCALAPPDATA%\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    ],
  },
  {
    id: 'vivaldi',
    name: 'Vivaldi',
    engine: 'chromium',
    cdp: true,
    paths: [
      '%LOCALAPPDATA%\\Vivaldi\\Application\\vivaldi.exe',
      '%ProgramFiles%\\Vivaldi\\Application\\vivaldi.exe',
    ],
  },
  {
    id: 'opera',
    name: 'Opera',
    engine: 'chromium',
    cdp: true,
    paths: [
      '%LOCALAPPDATA%\\Programs\\Opera\\opera.exe',
      '%LOCALAPPDATA%\\Programs\\Opera\\launcher.exe',
      '%ProgramFiles%\\Opera\\opera.exe',
    ],
  },
  {
    id: 'opera-gx',
    name: 'Opera GX',
    engine: 'chromium',
    cdp: true,
    paths: [
      '%LOCALAPPDATA%\\Programs\\Opera GX\\opera.exe',
      '%LOCALAPPDATA%\\Programs\\Opera GX\\launcher.exe',
    ],
  },
  {
    id: 'arc',
    name: 'Arc Browser',
    engine: 'chromium',
    cdp: true,
    paths: ['%LOCALAPPDATA%\\Microsoft\\WindowsApps\\Arc.exe'],
  },
  {
    id: 'chromium',
    name: 'Chromium',
    engine: 'chromium',
    cdp: true,
    paths: [
      '%LOCALAPPDATA%\\Chromium\\Application\\chrome.exe',
      '%ProgramFiles%\\Chromium\\Application\\chromium.exe',
    ],
  },
  {
    id: 'thorium',
    name: 'Thorium Browser',
    engine: 'chromium',
    cdp: true,
    paths: ['%LOCALAPPDATA%\\Thorium\\Application\\thorium.exe'],
  },
  {
    id: 'yandex',
    name: 'Yandex Browser',
    engine: 'chromium',
    cdp: true,
    paths: ['%LOCALAPPDATA%\\Yandex\\YandexBrowser\\Application\\browser.exe'],
  },
  {
    id: 'firefox',
    name: 'Mozilla Firefox',
    engine: 'gecko',
    cdp: false,
    paths: [
      '%ProgramFiles%\\Mozilla Firefox\\firefox.exe',
      '%ProgramFiles(x86)%\\Mozilla Firefox\\firefox.exe',
    ],
  },
  {
    id: 'librewolf',
    name: 'LibreWolf',
    engine: 'gecko',
    cdp: false,
    paths: ['%ProgramFiles%\\LibreWolf\\librewolf.exe'],
  },
  {
    id: 'waterfox',
    name: 'Waterfox',
    engine: 'gecko',
    cdp: false,
    paths: ['%ProgramFiles%\\Waterfox\\waterfox.exe'],
  },
  {
    id: 'zen',
    name: 'Zen Browser',
    engine: 'gecko',
    cdp: false,
    paths: ['%ProgramFiles%\\Zen Browser\\zen.exe', '%LOCALAPPDATA%\\Zen Browser\\zen.exe'],
  },
];

function scanWindowsInstalledBrowsers(scannedAt: string): DetectedBrowser[] {
  const byPath = new Map<string, DetectedBrowser>();

  // 1) Windows 레지스트리 StartMenuInternet / App Paths 조회
  const regKeys = [
    'HKLM\\SOFTWARE\\Clients\\StartMenuInternet',
    'HKLM\\SOFTWARE\\WOW6432Node\\Clients\\StartMenuInternet',
    'HKCU\\SOFTWARE\\Clients\\StartMenuInternet',
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths',
  ];
  for (const key of regKeys) {
    try {
      const output = execFileSync('reg', ['query', key, '/s'], {
        encoding: 'utf8',
        timeout: 4000,
        windowsHide: true,
      });
      const parsed = parseRegistryBrowserOutput(output);
      for (const item of parsed) {
        if (!fs.existsSync(item.exePath)) continue;
        const norm = item.exePath.toLowerCase();
        if (!byPath.has(norm)) {
          byPath.set(norm, {
            ...item,
            version: readWindowsExeVersion(item.exePath),
            installed: true,
            source: 'registry',
            detectedAt: scannedAt,
          });
        }
      }
    } catch {
      // 레지스트리 접근 불가 키는 무시
    }
  }

  // 2) 표준 설치 경로 직접 탐색
  for (const cand of WINDOWS_INSTALL_CANDIDATES) {
    for (const raw of cand.paths) {
      const resolved = expandWinPath(raw);
      if (resolved.includes('%')) continue;
      if (!fs.existsSync(resolved)) continue;
      const norm = resolved.toLowerCase();
      if (byPath.has(norm)) continue;
      const meta = classifyBrowserExe(resolved);
      byPath.set(norm, {
        id: meta?.id ?? cand.id,
        name: meta?.name ?? cand.name,
        exePath: resolved,
        version: readWindowsExeVersion(resolved),
        engine: meta?.engine ?? cand.engine,
        cdp: meta?.cdp ?? cand.cdp,
        unsupportedReason: meta?.unsupportedReason,
        installed: true,
        source: 'filesystem',
        detectedAt: scannedAt,
      });
    }
  }

  return Array.from(byPath.values());
}

function readPosixBrowserVersion(binPath: string): string {
  try {
    const out = execFileSync(binPath, ['--version'], {
      encoding: 'utf8',
      timeout: 2500,
    }).trim();
    const match = out.match(/(\d+\.\d+(?:\.\d+)*)/);
    return match ? match[1] : out.slice(0, 32) || 'detected';
  } catch {
    return 'detected';
  }
}

function scanPosixInstalledBrowsers(scannedAt: string): DetectedBrowser[] {
  const candidates: Array<{
    id: string;
    name: string;
    bins: string[];
    engine: 'chromium' | 'gecko';
    cdp: boolean;
  }> = [
    {
      id: 'chrome',
      name: 'Google Chrome',
      engine: 'chromium',
      cdp: true,
      bins: [
        '/usr/bin/google-chrome',
        '/usr/bin/google-chrome-stable',
        '/opt/google/chrome/chrome',
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      ],
    },
    {
      id: 'chromium',
      name: 'Chromium',
      engine: 'chromium',
      cdp: true,
      bins: ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'],
    },
    {
      id: 'msedge',
      name: 'Microsoft Edge',
      engine: 'chromium',
      cdp: true,
      bins: [
        '/usr/bin/microsoft-edge',
        '/usr/bin/microsoft-edge-stable',
        '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      ],
    },
    {
      id: 'brave',
      name: 'Brave Browser',
      engine: 'chromium',
      cdp: true,
      bins: [
        '/usr/bin/brave-browser',
        '/opt/brave.com/brave/brave',
        '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      ],
    },
    {
      id: 'vivaldi',
      name: 'Vivaldi',
      engine: 'chromium',
      cdp: true,
      bins: ['/usr/bin/vivaldi', '/Applications/Vivaldi.app/Contents/MacOS/Vivaldi'],
    },
    {
      id: 'opera',
      name: 'Opera',
      engine: 'chromium',
      cdp: true,
      bins: ['/usr/bin/opera', '/Applications/Opera.app/Contents/MacOS/Opera'],
    },
    {
      id: 'whale',
      name: 'Naver Whale',
      engine: 'chromium',
      cdp: true,
      bins: [
        '/usr/bin/naver-whale-stable',
        '/Applications/Whale.app/Contents/MacOS/Whale',
      ],
    },
    {
      id: 'firefox',
      name: 'Mozilla Firefox',
      engine: 'gecko',
      cdp: false,
      bins: ['/usr/bin/firefox', '/Applications/Firefox.app/Contents/MacOS/firefox'],
    },
  ];

  const found: DetectedBrowser[] = [];
  for (const cand of candidates) {
    for (const bin of cand.bins) {
      if (!fs.existsSync(bin)) continue;
      found.push({
        id: cand.id,
        name: cand.name,
        exePath: bin,
        version: readPosixBrowserVersion(bin),
        engine: cand.engine,
        cdp: cand.cdp,
        unsupportedReason: cand.cdp
          ? undefined
          : 'Gecko 엔진은 크로미움 CDP 자동 제어를 지원하지 않습니다(외부 창 실행만 가능).',
        installed: true,
        source: 'filesystem',
        detectedAt: scannedAt,
      });
      break;
    }
  }
  return found;
}

/** 현재 실행 중인 호스트 OS에 설치된 모든 브라우저를 탐색한다. */
export function scanLocalInstalledBrowsers(): HostBrowserScanResult {
  const scannedAt = new Date().toISOString();
  if (process.platform === 'win32') {
    const browsers = scanWindowsInstalledBrowsers(scannedAt);
    return {
      hostPlatform: 'win32',
      scannedAt,
      browsers,
      message:
        browsers.length > 0
          ? `Windows PC에서 설치된 브라우저 ${browsers.length}종을 실측 탐지했습니다.`
          : 'Windows 레지스트리 및 표준 폴더에서 설치된 브라우저를 찾지 못했습니다. 수동으로 경로를 추가해 주세요.',
    };
  }

  const browsers = scanPosixInstalledBrowsers(scannedAt);
  return {
    hostPlatform: process.platform,
    scannedAt,
    browsers,
    message:
      browsers.length > 0
        ? `현재 서버(${process.platform})에서 브라우저 ${browsers.length}종을 탐지했습니다. Windows 내 PC 브라우저를 스캔하려면 아래 'PC 브라우저 자동 검색(.bat)' 또는 Windows 데스크톱(.exe)에서 실행하세요.`
        : `현재 서버는 클라우드 Linux 환경이므로 사용자 Windows PC의 C: 드라이브에 직접 접근할 수 없습니다. 아래 'PC 브라우저 자동 검색(.bat)'을 실행해 JSON을 붙여넣거나 Windows 데스크톱(.exe) 앱에서 원클릭 검색하세요.`,
  };
}

/** Windows에서 MultiWeb Grid 9 설치 파일(.exe)을 빌드하기 위한 원클릭 배치 스크립트를 생성한다. */
export function generateWindowsExeBuilderBat(): string {
  const lines = [
    '@echo off',
    'chcp 65001 > nul',
    'setlocal',
    'echo ============================================================',
    'echo  MultiWeb Grid 9 - Windows 설치 파일 (.exe) 자동 빌드',
    'echo ============================================================',
    'echo.',
    'where node >nul 2>nul || (echo [오류] Node.js 20 이상이 설치되어 있어야 합니다. https://nodejs.org && pause && exit /b 1)',
    'echo [1/4] 프로젝트 의존성 확인 및 설치 중...',
    'call npm install',
    'if errorlevel 1 (echo [오류] npm install 실패 && pause && exit /b 1)',
    'echo [2/4] Electron 및 NSIS 설치 파일 빌더 설치 확인...',
    'call npm install -D electron electron-builder',
    'if errorlevel 1 (echo [오류] Electron 패키지 설치 실패 && pause && exit /b 1)',
    'echo [3/4] 프런트엔드 및 서버 프로덕션 번들 빌드 중...',
    'call npm run build',
    'if errorlevel 1 (echo [오류] 웹 번들 빌드 실패 && pause && exit /b 1)',
    'echo [4/4] Windows NSIS 설치 파일 (.exe) 패키징 중...',
    'call npm run desktop:build:exe',
    'if errorlevel 1 (echo [오류] .exe 빌드 실패 && pause && exit /b 1)',
    'echo.',
    'echo [완료] release\\MultiWeb-Grid-9-Setup-*.exe 설치 파일이 생성되었습니다!',
    'explorer release',
    'pause',
  ];
  return lines.join('\r\n') + '\r\n';
}

export function normalizeSlugId(name: string, fallback = 'custom-browser'): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return slug.length >= 2 ? slug : fallback;
}

export function resolveSafeFileName(filePath: string): string {
  return path.basename(filePath);
}
