/**
 * 브라우저 탐지·레지스트리 파싱·병합·Windows PC 스캐너 생성 및 프로필 격리 경로 생성기 (명세 2.1, 2.2)
 */
import type { BrowserEngine, DetectedBrowser } from './types.ts';

export interface KnownBrowserMeta {
  id: string;
  name: string;
  exeName: string;
  pathHint?: RegExp;
  engine: BrowserEngine;
  cdp: boolean;
  unsupportedReason?: string;
}

export const KNOWN_BROWSERS: KnownBrowserMeta[] = [
  { id: 'chrome-canary', name: 'Google Chrome Canary', exeName: 'chrome.exe', pathHint: /chrome\s*sxs/i, engine: 'chromium', cdp: true },
  { id: 'chrome-beta', name: 'Google Chrome Beta', exeName: 'chrome.exe', pathHint: /chrome\s*beta/i, engine: 'chromium', cdp: true },
  { id: 'chrome-dev', name: 'Google Chrome Dev', exeName: 'chrome.exe', pathHint: /chrome\s*dev/i, engine: 'chromium', cdp: true },
  { id: 'chrome', name: 'Google Chrome', exeName: 'chrome.exe', engine: 'chromium', cdp: true },
  { id: 'msedge-beta', name: 'Microsoft Edge Beta', exeName: 'msedge.exe', pathHint: /edge\s*beta/i, engine: 'chromium', cdp: true },
  { id: 'msedge-dev', name: 'Microsoft Edge Dev', exeName: 'msedge.exe', pathHint: /edge\s*dev/i, engine: 'chromium', cdp: true },
  { id: 'msedge', name: 'Microsoft Edge', exeName: 'msedge.exe', engine: 'chromium', cdp: true },
  { id: 'whale', name: 'Naver Whale', exeName: 'whale.exe', engine: 'chromium', cdp: true },
  { id: 'brave', name: 'Brave Browser', exeName: 'brave.exe', engine: 'chromium', cdp: true },
  { id: 'vivaldi', name: 'Vivaldi', exeName: 'vivaldi.exe', engine: 'chromium', cdp: true },
  { id: 'opera-gx', name: 'Opera GX', exeName: 'opera.exe', pathHint: /opera\s*gx/i, engine: 'chromium', cdp: true },
  { id: 'opera-gx-launcher', name: 'Opera GX', exeName: 'launcher.exe', pathHint: /opera\s*gx/i, engine: 'chromium', cdp: true },
  { id: 'opera', name: 'Opera', exeName: 'opera.exe', engine: 'chromium', cdp: true },
  { id: 'opera-launcher', name: 'Opera', exeName: 'launcher.exe', pathHint: /opera/i, engine: 'chromium', cdp: true },
  { id: 'arc', name: 'Arc Browser', exeName: 'arc.exe', engine: 'chromium', cdp: true },
  { id: 'chromium', name: 'Chromium', exeName: 'chromium.exe', engine: 'chromium', cdp: true },
  { id: 'thorium', name: 'Thorium Browser', exeName: 'thorium.exe', engine: 'chromium', cdp: true },
  { id: 'yandex', name: 'Yandex Browser', exeName: 'browser.exe', pathHint: /yandex/i, engine: 'chromium', cdp: true },
  { id: 'cent', name: 'Cent Browser', exeName: 'cent.exe', engine: 'chromium', cdp: true },
  { id: 'sidekick', name: 'Sidekick Browser', exeName: 'sidekick.exe', engine: 'chromium', cdp: true },
  { id: 'iridium', name: 'Iridium Browser', exeName: 'iridium.exe', engine: 'chromium', cdp: true },
  {
    id: 'firefox',
    name: 'Mozilla Firefox',
    exeName: 'firefox.exe',
    engine: 'gecko',
    cdp: false,
    unsupportedReason: 'v1 비지원: Gecko 엔진은 크로미움 CDP(connectOverCDP)를 지원하지 않습니다.',
  },
  {
    id: 'librewolf',
    name: 'LibreWolf',
    exeName: 'librewolf.exe',
    engine: 'gecko',
    cdp: false,
    unsupportedReason: 'Gecko 엔진은 크로미움 CDP 자동 제어를 지원하지 않습니다(외부 창 실행만 가능).',
  },
  {
    id: 'waterfox',
    name: 'Waterfox',
    exeName: 'waterfox.exe',
    engine: 'gecko',
    cdp: false,
    unsupportedReason: 'Gecko 엔진은 크로미움 CDP 자동 제어를 지원하지 않습니다(외부 창 실행만 가능).',
  },
  {
    id: 'zen',
    name: 'Zen Browser',
    exeName: 'zen.exe',
    engine: 'gecko',
    cdp: false,
    unsupportedReason: 'Gecko 엔진은 크로미움 CDP 자동 제어를 지원하지 않습니다(외부 창 실행만 가능).',
  },
];

/** 실행 파일 경로로부터 브라우저 엔진 및 CDP 지원 여부를 판정한다. */
export function classifyBrowserExe(exePath: string): KnownBrowserMeta | null {
  const normalized = exePath.trim().replace(/^"+|"+$/g, '');
  const baseName = normalized.split(/[\\/]/).pop()?.toLowerCase() ?? '';
  // pathHint가 있는 변형(Chrome Beta/Canary, Opera GX, Yandex 등)을 먼저 매칭
  for (const meta of KNOWN_BROWSERS) {
    if (meta.exeName === baseName && meta.pathHint && meta.pathHint.test(normalized)) {
      return meta;
    }
  }
  const match = KNOWN_BROWSERS.find((b) => b.exeName === baseName && !b.pathHint);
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
      installed: true,
      source: 'registry',
      detectedAt: new Date().toISOString(),
    });
  }

  return results;
}

/**
 * 기존 브라우저 목록과 새로 스캔·가져오기된 브라우저 목록을 병합한다.
 * 동일 ID 또는 동일 경로는 최신 실측 항목으로 덮어쓰고, 실제 탐지된 브라우저를 상단에 정렬한다.
 */
export function mergeDetectedBrowsers(
  existing: DetectedBrowser[],
  incoming: DetectedBrowser[]
): DetectedBrowser[] {
  const byId = new Map<string, DetectedBrowser>();
  const byPath = new Map<string, string>();

  const put = (b: DetectedBrowser) => {
    const normPath = b.exePath.trim().toLowerCase();
    const existingIdForPath = byPath.get(normPath);
    if (existingIdForPath && existingIdForPath !== b.id) {
      const prev = byId.get(existingIdForPath);
      if (prev && !prev.installed && b.installed) {
        byId.delete(existingIdForPath);
      }
    }
    byId.set(b.id, b);
    byPath.set(normPath, b.id);
  };

  for (const b of existing) {
    put(b);
  }
  for (const b of incoming) {
    put(b);
  }

  return Array.from(byId.values()).sort((a, b) => {
    const ai = a.installed ? 1 : 0;
    const bi = b.installed ? 1 : 0;
    if (ai !== bi) return bi - ai;
    const ac = a.cdp ? 1 : 0;
    const bc = b.cdp ? 1 : 0;
    if (ac !== bc) return bc - ac;
    return a.name.localeCompare(b.name);
  });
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

/** 과거 하드코딩되어 있던 비실측 예시 버전 문자열(영속 데이터 마이그레이션용). */
export const LEGACY_FABRICATED_BROWSER_VERSIONS = new Set([
  '136.0.7103.93',
  '135.0.3179.85',
  '4.30.291.11',
  '1.77.95',
  '7.2.3621.67',
  '117.0.5408.53',
  '137.0.1',
]);

/** 기본 Windows 브라우저 표준 경로 카탈로그(실제 PC 설치 여부·버전 미확인). */
export const DEFAULT_WINDOWS_BROWSERS: DetectedBrowser[] = [
  {
    id: 'chrome',
    name: 'Google Chrome',
    exePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    version: '미확인',
    engine: 'chromium',
    cdp: true,
    installed: false,
    source: 'catalog',
  },
  {
    id: 'msedge',
    name: 'Microsoft Edge',
    exePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    version: '미확인',
    engine: 'chromium',
    cdp: true,
    installed: false,
    source: 'catalog',
  },
  {
    id: 'whale',
    name: 'Naver Whale',
    exePath: 'C:\\Program Files\\Naver\\Naver Whale\\Application\\whale.exe',
    version: '미확인',
    engine: 'chromium',
    cdp: true,
    installed: false,
    source: 'catalog',
  },
  {
    id: 'brave',
    name: 'Brave Browser',
    exePath: 'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    version: '미확인',
    engine: 'chromium',
    cdp: true,
    installed: false,
    source: 'catalog',
  },
  {
    id: 'vivaldi',
    name: 'Vivaldi',
    exePath: '%LOCALAPPDATA%\\Vivaldi\\Application\\vivaldi.exe',
    version: '미확인',
    engine: 'chromium',
    cdp: true,
    installed: false,
    source: 'catalog',
  },
  {
    id: 'opera',
    name: 'Opera',
    exePath: '%LOCALAPPDATA%\\Programs\\Opera\\opera.exe',
    version: '미확인',
    engine: 'chromium',
    cdp: true,
    installed: false,
    source: 'catalog',
  },
  {
    id: 'firefox',
    name: 'Mozilla Firefox',
    exePath: 'C:\\Program Files\\Mozilla Firefox\\firefox.exe',
    version: '미확인',
    engine: 'gecko',
    cdp: false,
    unsupportedReason: 'v1 비지원: Gecko 엔진은 크로미움 CDP(connectOverCDP)를 지원하지 않습니다.',
    installed: false,
    source: 'catalog',
  },
];

/**
 * Windows PC에서 더블클릭 1회로 설치된 모든 브라우저(레지스트리 + 표준 경로)를 탐색하고
 * detected-browsers.json 저장 및 클립보드 복사를 수행하는 안전한 배치 스크립트를 생성한다.
 */
export function generateWindowsBrowserScannerBat(): string {
  const lines = [
    '@echo off',
    'chcp 65001 > nul',
    'setlocal',
    'echo ============================================================',
    'echo  MultiWeb Grid 9 - PC 설치 브라우저 전체 자동 검색기',
    'echo ============================================================',
    'echo.',
    'powershell -NoProfile -ExecutionPolicy Bypass -Command ^',
    '"$found = @{}; ^',
    '$regRoots = @(\'HKLM:\\SOFTWARE\\Clients\\StartMenuInternet\',\'HKLM:\\SOFTWARE\\WOW6432Node\\Clients\\StartMenuInternet\',\'HKCU:\\SOFTWARE\\Clients\\StartMenuInternet\'); ^',
    'foreach ($root in $regRoots) { if (Test-Path $root) { Get-ChildItem $root -ErrorAction SilentlyContinue | ForEach-Object { $cmd = Join-Path $_.PSPath \'shell\\open\\command\'; if (Test-Path $cmd) { $val = (Get-ItemProperty $cmd -ErrorAction SilentlyContinue).\'(default)\'; if ($val -match \'([A-Za-z]:\\\\[^\"\x27]+?\\.exe)\') { $p = $Matches[1]; if (Test-Path $p) { $found[$p.ToLower()] = @{ name = ($_.PSChildName -replace \'\\.exe$\',\'\'); exePath = $p } } } } } } }; ^',
    '$extra = @(\"$env:ProgramFiles\\Google\\Chrome\\Application\\chrome.exe\",\"$env:ProgramFiles(x86)\\Google\\Chrome\\Application\\chrome.exe\",\"$env:LOCALAPPDATA\\Google\\Chrome\\Application\\chrome.exe\",\"$env:ProgramFiles(x86)\\Microsoft\\Edge\\Application\\msedge.exe\",\"$env:ProgramFiles\\Microsoft\\Edge\\Application\\msedge.exe\",\"$env:ProgramFiles\\Naver\\Naver Whale\\Application\\whale.exe\",\"$env:LOCALAPPDATA\\Naver\\Naver Whale\\Application\\whale.exe\",\"$env:ProgramFiles\\BraveSoftware\\Brave-Browser\\Application\\brave.exe\",\"$env:LOCALAPPDATA\\BraveSoftware\\Brave-Browser\\Application\\brave.exe\",\"$env:LOCALAPPDATA\\Vivaldi\\Application\\vivaldi.exe\",\"$env:ProgramFiles\\Vivaldi\\Application\\vivaldi.exe\",\"$env:LOCALAPPDATA\\Programs\\Opera\\opera.exe\",\"$env:LOCALAPPDATA\\Programs\\Opera GX\\opera.exe\",\"$env:LOCALAPPDATA\\Chromium\\Application\\chrome.exe\",\"$env:LOCALAPPDATA\\Thorium\\Application\\thorium.exe\",\"$env:ProgramFiles\\Mozilla Firefox\\firefox.exe\",\"$env:ProgramFiles\\LibreWolf\\librewolf.exe\",\"$env:ProgramFiles\\Zen Browser\\zen.exe\"); ^',
    'foreach ($p in $extra) { if ($p -and (Test-Path $p)) { $k = $p.ToLower(); if (-not $found.ContainsKey($k)) { $found[$k] = @{ name = [System.IO.Path]::GetFileNameWithoutExtension($p); exePath = $p } } } }; ^',
    '$list = @(); foreach ($item in $found.Values) { $info = (Get-Item -LiteralPath $item.exePath -ErrorAction SilentlyContinue).VersionInfo; $ver = if ($info.ProductVersion) { $info.ProductVersion } else { \'detected\' }; $disp = if ($info.ProductName) { $info.ProductName } else { $item.name }; $bn = [System.IO.Path]::GetFileName($item.exePath).ToLower(); $isGecko = $bn -in @(\'firefox.exe\',\'librewolf.exe\',\'waterfox.exe\',\'zen.exe\'); $list += [PSCustomObject]@{ name = $disp; exePath = $item.exePath; version = $ver; engine = $(if ($isGecko) { \'gecko\' } else { \'chromium\' }); cdp = (-not $isGecko) } }; ^',
    '$json = @{ browsers = $list } | ConvertTo-Json -Depth 4; ^',
    '$outFile = Join-Path (Get-Location) \'detected-browsers.json\'; ^',
    '[System.IO.File]::WriteAllText($outFile, $json, [System.Text.UTF8Encoding]::new($false)); ^',
    'try { Set-Clipboard -Value $json } catch {}; ^',
    'Write-Host (\'탐지 완료: \' + $list.Count + \'개 브라우저 -> \' + $outFile); ^',
    'Write-Host \'클립보드에도 JSON이 복사되었습니다. MultiWeb Grid 9 앱에서 붙여넣기(Ctrl+V) 또는 파일 업로드를 눌러주세요.\'"',
    'echo.',
    'pause',
  ];
  return lines.join('\r\n') + '\r\n';
}
