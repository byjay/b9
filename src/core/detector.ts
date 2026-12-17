/**
 * 브라우저 탐지·레지스트리 파싱 및 프로필 격리 경로 생성기 (명세 2.1, 2.2)
 */
import type { BrowserEngine, DetectedBrowser } from './types';

interface KnownBrowserMeta {
  id: string;
  name: string;
  exeName: string;
  engine: BrowserEngine;
  cdp: boolean;
  unsupportedReason?: string;
}

const KNOWN_BROWSERS: KnownBrowserMeta[] = [
  { id: 'chrome', name: 'Google Chrome', exeName: 'chrome.exe', engine: 'chromium', cdp: true },
  { id: 'msedge', name: 'Microsoft Edge', exeName: 'msedge.exe', engine: 'chromium', cdp: true },
  { id: 'whale', name: 'Naver Whale', exeName: 'whale.exe', engine: 'chromium', cdp: true },
  { id: 'brave', name: 'Brave Browser', exeName: 'brave.exe', engine: 'chromium', cdp: true },
  { id: 'vivaldi', name: 'Vivaldi', exeName: 'vivaldi.exe', engine: 'chromium', cdp: true },
  { id: 'opera', name: 'Opera', exeName: 'opera.exe', engine: 'chromium', cdp: true },
  {
    id: 'firefox',
    name: 'Mozilla Firefox',
    exeName: 'firefox.exe',
    engine: 'gecko',
    cdp: false,
    unsupportedReason: 'v1 비지원: Gecko 엔진은 크로미움 CDP(connectOverCDP)를 지원하지 않습니다.',
  },
];

/** 실행 파일 경로로부터 브라우저 엔진 및 CDP 지원 여부를 판정한다. */
export function classifyBrowserExe(exePath: string): KnownBrowserMeta | null {
  const normalized = exePath.trim().replace(/^"+|"+$/g, '');
  const baseName = normalized.split(/[\\/]/).pop()?.toLowerCase() ?? '';
  const match = KNOWN_BROWSERS.find((b) => b.exeName === baseName);
  return match ?? null;
}

/** Windows `reg query ... /s` 출력 텍스트에서 설치 브라우저 실행 파일 목록을 파싱하고 경로 중복을 제거한다. */
export function parseRegistryBrowserOutput(rawOutput: string): DetectedBrowser[] {
  const seenPaths = new Set<string>();
  const results: DetectedBrowser[] = [];
  const lines = rawOutput.split(/\r?\n/);

  for (const line of lines) {
    // REG_SZ 또는 REG_EXPAND_SZ 값에서 .exe 경로 추출
    const match = line.match(/REG_(?:EXPAND_)?SZ\s+(.+?\.exe)/i);
    if (!match) continue;
    const cleaned = match[1].trim().replace(/^"+|"+$/g, '');
    const key = cleaned.toLowerCase();
    if (seenPaths.has(key)) continue;

    const meta = classifyBrowserExe(cleaned);
    if (!meta) continue;

    seenPaths.add(key);
    results.push({
      id: meta.id,
      name: meta.name,
      exePath: cleaned,
      version: 'detected',
      engine: meta.engine,
      cdp: meta.cdp,
      unsupportedReason: meta.unsupportedReason,
    });
  }

  return results;
}

/** 슬롯 번호(1~9)와 브라우저 ID로 독립 프로필 폴더 경로를 생성한다. */
export function buildIsolatedProfileDir(
  slotId: number,
  browserId: string,
  baseRoot = '%LOCALAPPDATA%\\MultiGrid9\\profiles'
): string {
  const padded = String(slotId).padStart(2, '0');
  const safeBrowser = browserId.replace(/[^a-z0-9_-]/gi, '').toLowerCase() || 'chrome';
  return `${baseRoot}\\slot-${padded}-${safeBrowser}`;
}

/** 사용 중인 포트 집합을 피해 basePort(기본 9301)부터 사용 가능한 CDP 포트를 할당한다. */
export function allocateCdpPort(
  slotId: number,
  basePort: number,
  occupiedPorts: ReadonlySet<number>
): number {
  let candidate = basePort + slotId - 1;
  while (occupiedPorts.has(candidate)) {
    candidate += 1;
  }
  return candidate;
}

/** 기본 Windows 브라우저 카탈로그(실제 Windows 표준 설치 경로 기준). */
export const DEFAULT_WINDOWS_BROWSERS: DetectedBrowser[] = [
  {
    id: 'chrome',
    name: 'Google Chrome',
    exePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    version: '136.0.7103.93',
    engine: 'chromium',
    cdp: true,
  },
  {
    id: 'msedge',
    name: 'Microsoft Edge',
    exePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    version: '135.0.3179.85',
    engine: 'chromium',
    cdp: true,
  },
  {
    id: 'whale',
    name: 'Naver Whale',
    exePath: 'C:\\Program Files\\Naver\\Naver Whale\\Application\\whale.exe',
    version: '4.30.291.11',
    engine: 'chromium',
    cdp: true,
  },
  {
    id: 'brave',
    name: 'Brave Browser',
    exePath: 'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    version: '1.77.95',
    engine: 'chromium',
    cdp: true,
  },
  {
    id: 'vivaldi',
    name: 'Vivaldi',
    exePath: '%LOCALAPPDATA%\\Vivaldi\\Application\\vivaldi.exe',
    version: '7.2.3621.67',
    engine: 'chromium',
    cdp: true,
  },
  {
    id: 'opera',
    name: 'Opera',
    exePath: '%LOCALAPPDATA%\\Programs\\Opera\\opera.exe',
    version: '117.0.5408.53',
    engine: 'chromium',
    cdp: true,
  },
  {
    id: 'firefox',
    name: 'Mozilla Firefox',
    exePath: 'C:\\Program Files\\Mozilla Firefox\\firefox.exe',
    version: '137.0.1',
    engine: 'gecko',
    cdp: false,
    unsupportedReason: 'v1 비지원: Gecko 엔진은 크로미움 CDP(connectOverCDP)를 지원하지 않습니다.',
  },
];
