/**
 * 3x3 / 4+5 / 1+8 멀티 모니터 창 좌표 계산기 및 Windows 런처 생성기 (명세 2.3, 2.4)
 */
import type {
  LayoutPreset,
  ScreenArea,
  SiteAdapterConfig,
  SlotConfig,
  WindowRect,
} from './types.ts';
import { isSafeChromiumBrowserPath } from './skillLabels.ts';
import { allocateCdpPort } from './detector.ts';
import { AGENT_ROLE_META, resolveSlotLoginUrl } from './roles.ts';

const FALLBACK_CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

/** 지정된 레이아웃 프리셋과 모니터 작업 영역을 기준으로 슬롯 1~9의 DIP 창 좌표를 계산한다. */
export function computeGridLayout(
  screen: ScreenArea,
  preset: LayoutPreset,
  gap = 4
): WindowRect[] {
  const safeGap = Math.max(0, Math.floor(gap));
  const { availLeft, availTop, availWidth, availHeight } = screen;
  const rects: WindowRect[] = [];

  if (preset === '3x3') {
    const cols = 3;
    const rows = 3;
    const cellW = Math.floor((availWidth - safeGap * (cols + 1)) / cols);
    const cellH = Math.floor((availHeight - safeGap * (rows + 1)) / rows);

    for (let idx = 0; idx < 9; idx++) {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      rects.push({
        slotId: idx + 1,
        left: availLeft + safeGap + col * (cellW + safeGap),
        top: availTop + safeGap + row * (cellH + safeGap),
        width: cellW,
        height: cellH,
      });
    }
    return rects;
  }

  if (preset === '4+5') {
    // 2행 구성: 상단 4칸(슬롯 1~4), 하단 5칸(슬롯 5~9)
    const rowH = Math.floor((availHeight - safeGap * 3) / 2);
    const topCellW = Math.floor((availWidth - safeGap * 5) / 4);
    const bottomCellW = Math.floor((availWidth - safeGap * 6) / 5);

    for (let col = 0; col < 4; col++) {
      rects.push({
        slotId: col + 1,
        left: availLeft + safeGap + col * (topCellW + safeGap),
        top: availTop + safeGap,
        width: topCellW,
        height: rowH,
      });
    }

    for (let col = 0; col < 5; col++) {
      rects.push({
        slotId: col + 5,
        left: availLeft + safeGap + col * (bottomCellW + safeGap),
        top: availTop + safeGap * 2 + rowH,
        width: bottomCellW,
        height: rowH,
      });
    }
    return rects;
  }

  // '1+8': 지휘 슬롯(1번) 좌측 45% 전높이, 나머지 8개 슬롯(2~9번) 우측 2x4 타일
  const commanderW = Math.floor((availWidth - safeGap * 3) * 0.44);
  const rightAreaLeft = availLeft + safeGap * 2 + commanderW;
  const rightAreaW = availWidth - commanderW - safeGap * 3;

  rects.push({
    slotId: 1,
    left: availLeft + safeGap,
    top: availTop + safeGap,
    width: commanderW,
    height: availHeight - safeGap * 2,
  });

  const subCols = 2;
  const subRows = 4;
  const subW = Math.floor((rightAreaW - safeGap * (subCols - 1)) / subCols);
  const subH = Math.floor((availHeight - safeGap * (subRows + 1)) / subRows);

  for (let i = 0; i < 8; i++) {
    const col = i % subCols;
    const row = Math.floor(i / subCols);
    rects.push({
      slotId: i + 2,
      left: rightAreaLeft + col * (subW + safeGap),
      top: availTop + safeGap + row * (subH + safeGap),
      width: subW,
      height: subH,
    });
  }

  return rects;
}

/** 개별 슬롯의 크로미움 CDP 실행 인자 배열을 생성한다. */
export function buildChromiumLaunchArgs(params: {
  port: number;
  profileDir: string;
  rect: WindowRect;
  url: string;
}): string[] {
  const { port, profileDir, rect, url } = params;
  return [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    `--window-position=${rect.left},${rect.top}`,
    `--window-size=${rect.width},${rect.height}`,
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    url,
  ];
}

/** Windows cmd.exe echo 출력에서 메타문자·개행 주입을 차단한다. */
export function sanitizeBatchEchoText(value: string): string {
  return value.replace(/[\r\n&|<>^%"!]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Windows cmd.exe 큰따옴표 인자 안에서 탈출·명령 주입 문자를 제거한다. */
export function sanitizeBatchQuotedArg(value: string): string {
  return value.replace(/[\r\n"&|<>^!]/g, '').trim();
}

/** 배치 스크립트에 넣기 전 브라우저 경로를 허용된 로컬 크로미움 경로로 강제 보정한다. */
export function sanitizeBatchBrowserPath(value: string): string {
  const cleaned = sanitizeBatchQuotedArg(value);
  return isSafeChromiumBrowserPath(cleaned) ? cleaned : FALLBACK_CHROME_PATH;
}

/** http/https 프로토콜만 허용하고 배치/PowerShell 인자 안전 URL로 정규화한다. */
export function sanitizeBatchUrl(rawUrl: string, fallback = 'https://chatgpt.com/'): string {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return fallback;
    }
    return parsed.toString().replace(/[\r\n"'&|<>^%!]/g, '');
  } catch {
    return fallback;
  }
}

function encodeUtf8Base64(input: string): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(input, 'utf8').toString('base64');
  }
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/** Windows PC에서 9개 슬롯 브라우저를 300ms 간격으로 동시 기동하는 start.bat 스크립트를 생성한다. */
export function generateWindowsBatchScript(params: {
  slots: SlotConfig[];
  sites: Record<string, SiteAdapterConfig>;
  screen: ScreenArea;
  preset: LayoutPreset;
  gap: number;
  basePort: number;
  controlPort: number;
}): string {
  const { slots, sites, screen, preset, gap, basePort, controlPort } = params;
  const rects = computeGridLayout(screen, preset, gap);
  const occupied = new Set<number>();

  const lines: string[] = [
    '@echo off',
    'chcp 65001 >nul',
    'setlocal DisableDelayedExpansion',
    'echo ======================================================',
    'echo   MultiWeb Grid 9 - 9분할 멀티 AI 브라우저 런처',
    `echo   레이아웃: ${preset} (${screen.availWidth}x${screen.availHeight}, gap=${gap}px)`,
    'echo   보안: 127.0.0.1 루프백 CDP 전용 / 독립 프로필 격리',
    'echo ======================================================',
    '',
  ];

  const enabledSlots = slots.filter((s) => s.enabled && s.browserId.toLowerCase() !== 'firefox');
  if (enabledSlots.length === 0) {
    lines.push('echo 활성화된 크로미움 슬롯이 없습니다.');
    lines.push('pause');
    return lines.join('\r\n');
  }

  for (const slot of enabledSlots) {
    const rect = rects.find((r) => r.slotId === slot.id) ?? rects[0];
    const port = allocateCdpPort(slot.id, basePort, occupied);
    occupied.add(port);
    const site = sites[slot.siteId];
    const rawTargetUrl = resolveSlotLoginUrl(slot, site?.url);
    const targetUrl = sanitizeBatchUrl(rawTargetUrl);
    const profileDir = sanitizeBatchQuotedArg(slot.profileDir);
    const browserPath = sanitizeBatchBrowserPath(slot.browserPath);
    const safeBrowserId = sanitizeBatchEchoText(slot.browserId);
    const safeSiteName = sanitizeBatchEchoText(site?.name ?? slot.siteId);
    const safeRoleName = sanitizeBatchEchoText(AGENT_ROLE_META[slot.role]?.label ?? '개발');
    const safeAccount = sanitizeBatchEchoText(slot.accountId || slot.label || '');

    lines.push(
      `echo [슬롯 ${slot.id} / ${safeRoleName}] ${safeBrowserId} (${safeSiteName}${safeAccount ? ' / ' + safeAccount : ''}) - CDP :${port}`
    );
    lines.push(`if not exist "${profileDir}" mkdir "${profileDir}"`);
    lines.push(
      `start "MultiGrid9-Slot${slot.id}" "${browserPath}" ` +
        `--remote-debugging-port=${port} ` +
        `--user-data-dir="${profileDir}" ` +
        `--no-first-run --no-default-browser-check ` +
        `--window-position=${rect.left},${rect.top} ` +
        `--window-size=${rect.width},${rect.height} ` +
        `--disable-background-timer-throttling ` +
        `--disable-backgrounding-occluded-windows ` +
        `--disable-renderer-backgrounding ` +
        `"${targetUrl}"`
    );
    // 명세 2.3: 300ms 간격 순차 기동
    lines.push('powershell -NoProfile -Command "Start-Sleep -Milliseconds 300"');
    lines.push('');
  }

  const commander = enabledSlots[0];
  const safeCommanderPath = sanitizeBatchBrowserPath(commander.browserPath);
  lines.push(`echo [관제 UI] 10번째 창 기동 (http://127.0.0.1:${controlPort})`);
  lines.push(
    `start "MultiGrid9-Control" "${safeCommanderPath}" --app=http://127.0.0.1:${controlPort}`
  );
  lines.push('echo 모든 활성 슬롯이 실행되었습니다.');
  lines.push('endlocal');

  return lines.join('\r\n');
}

/** 단일 슬롯 전용 독립 프로필 로그인 창 실행 배치 스크립트(slot-0N-login.bat)를 생성한다. */
export function generateSingleSlotBatchScript(params: {
  slot: SlotConfig;
  site?: SiteAdapterConfig;
  screen: ScreenArea;
  preset: LayoutPreset;
  gap: number;
  basePort: number;
}): string {
  const { slot, site, screen, preset, gap, basePort } = params;
  const rects = computeGridLayout(screen, preset, gap);
  const rect = rects.find((r) => r.slotId === slot.id) ?? rects[0];
  const port = allocateCdpPort(slot.id, basePort, new Set());
  const targetUrl = sanitizeBatchUrl(resolveSlotLoginUrl(slot, site?.url));
  const profileDir = sanitizeBatchQuotedArg(slot.profileDir);
  const browserPath = sanitizeBatchBrowserPath(slot.browserPath);
  const safeSiteName = sanitizeBatchEchoText(site?.name ?? slot.siteId);
  const safeRoleName = sanitizeBatchEchoText(AGENT_ROLE_META[slot.role]?.label ?? '개발');
  const safeAccount = sanitizeBatchEchoText(slot.accountId || slot.label || '계정 미지정');

  const lines: string[] = [
    '@echo off',
    'chcp 65001 >nul',
    'setlocal DisableDelayedExpansion',
    'echo ======================================================',
    `echo   MultiWeb Grid 9 - 슬롯 #${slot.id} 개별 계정 로그인 창`,
    `echo   역할: ${safeRoleName} / 서비스: ${safeSiteName} / 계정: ${safeAccount}`,
    `echo   독립 프로필: ${sanitizeBatchEchoText(profileDir)}`,
    'echo   이 창에서 로그인하면 쿠키와 세션이 슬롯 전용 폴더에 유지됩니다.',
    'echo ======================================================',
    '',
    `if not exist "${profileDir}" mkdir "${profileDir}"`,
    `start "MultiGrid9-Slot${slot.id}-Login" "${browserPath}" ` +
      `--remote-debugging-port=${port} ` +
      `--user-data-dir="${profileDir}" ` +
      `--no-first-run --no-default-browser-check ` +
      `--window-position=${rect.left},${rect.top} ` +
      `--window-size=${rect.width},${rect.height} ` +
      `--disable-background-timer-throttling ` +
      `--disable-backgrounding-occluded-windows ` +
      `--disable-renderer-backgrounding ` +
      `"${targetUrl}"`,
    'echo 로그인 창이 열렸습니다. 로그인 후 관제 화면에서 로그인 완료 상태로 전환하세요.',
    'endlocal',
  ];

  return lines.join('\r\n');
}

/** Windows PC에 MultiWeb Grid 9를 바로 설치(폴더 생성 + 런처 배치 + 바탕화면 바로가기)하는 원클릭 설치 스크립트를 생성한다. */
export function generateWindowsInstallerScript(params: {
  appUrl: string;
  slots: SlotConfig[];
  sites: Record<string, SiteAdapterConfig>;
  screen: ScreenArea;
  preset: LayoutPreset;
  gap: number;
  basePort: number;
  controlPort: number;
}): string {
  const safeAppUrl = sanitizeBatchUrl(params.appUrl, 'http://127.0.0.1:3000/');
  const launchScript = generateWindowsBatchScript(params);
  const encodedLaunch = encodeUtf8Base64(launchScript);

  const lines: string[] = [
    '@echo off',
    'chcp 65001 >nul',
    'setlocal DisableDelayedExpansion',
    'echo ==========================================================',
    'echo   MultiWeb Grid 9 - Windows PC 원클릭 설치기',
    'echo   설치 위치: %LOCALAPPDATA%\\MultiGrid9',
    'echo   바탕화면에 9창 실행기 + 관제 앱 바로가기를 생성합니다.',
    'echo ==========================================================',
    '',
    'set "INSTALL_DIR=%LOCALAPPDATA%\\MultiGrid9"',
    'if not exist "%INSTALL_DIR%" mkdir "%INSTALL_DIR%"',
    'if not exist "%INSTALL_DIR%\\profiles" mkdir "%INSTALL_DIR%\\profiles"',
    '',
    'echo [1/3] 9분할 브라우저 런처(start-multigrid9.bat) 설치 중...',
    `powershell -NoProfile -Command "$bytes=[Convert]::FromBase64String('${encodedLaunch}'); [IO.File]::WriteAllBytes('%INSTALL_DIR%\\start-multigrid9.bat', $bytes)"`,
    '',
    'echo [2/3] 바탕화면 바로가기(MultiWeb Grid 9) 생성 중...',
    'powershell -NoProfile -Command "$ws=New-Object -ComObject WScript.Shell; $d=[Environment]::GetFolderPath(\'Desktop\'); $s=$ws.CreateShortcut((Join-Path $d \'MultiWeb Grid 9 (9창 실행).lnk\')); $s.TargetPath=\'%INSTALL_DIR%\\start-multigrid9.bat\'; $s.WorkingDirectory=\'%INSTALL_DIR%\'; $s.Description=\'MultiWeb Grid 9 - 9분할 멀티 AI 브라우저\'; $s.Save()"',
    `powershell -NoProfile -Command "$ws=New-Object -ComObject WScript.Shell; $d=[Environment]::GetFolderPath('Desktop'); $s=$ws.CreateShortcut((Join-Path $d 'MultiWeb Grid 9 관제 앱.lnk')); $s.TargetPath='${safeAppUrl}'; $s.Save()"`,
    '',
    'echo [3/3] 설치 완료! 바탕화면에 바로가기가 생성되었습니다.',
    'echo 이제 바탕화면의 "MultiWeb Grid 9 (9창 실행)" 아이콘을 더블클릭하면 9개 브라우저가 바로 열립니다.',
    'echo.',
    'pause',
    'endlocal',
  ];

  return lines.join('\r\n');
}

/** 기본 모니터 해상도 프리셋 목록. */
export const SCREEN_PRESETS: ScreenArea[] = [
  {
    index: 0,
    label: '주 모니터 FHD (1920×1080)',
    availLeft: 0,
    availTop: 0,
    availWidth: 1920,
    availHeight: 1040,
    devicePixelRatio: 1,
  },
  {
    index: 1,
    label: 'QHD 작업 모니터 (2560×1440)',
    availLeft: 0,
    availTop: 0,
    availWidth: 2560,
    availHeight: 1400,
    devicePixelRatio: 1.25,
  },
  {
    index: 2,
    label: '4K UHD 모니터 (3840×2160)',
    availLeft: 0,
    availTop: 0,
    availWidth: 3840,
    availHeight: 2120,
    devicePixelRatio: 1.5,
  },
  {
    index: 3,
    label: '울트라와이드 보조 모니터 (3440×1440)',
    availLeft: 1920,
    availTop: 0,
    availWidth: 3440,
    availHeight: 1400,
    devicePixelRatio: 1,
  },
];
