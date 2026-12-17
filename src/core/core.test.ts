import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allocateCdpPort,
  buildIsolatedProfileDir,
  parseRegistryBrowserOutput,
} from './detector';
import { computeGridLayout, generateWindowsBatchScript } from './layout';
import { assertPaneTransition, canTransitionPaneState } from './pane';
import { evaluateCompletion, hasEndMarkerAtTail, stripEndMarker } from './completion';
import { parseAndValidatePlan } from './planner';
import { scoreSlotForTask, selectBestSlot, updateSlotStats } from './dispatcher';
import { generateRobustSelector } from './selectorGen';
import { createDefaultSlots, DEFAULT_SITE_ADAPTERS } from './sites';
import { SiteAdapterSchema, SlotUpdateSchema, type ScreenArea, type SlotRuntime, type SlotStats } from './types';

test('detector: Windows 레지스트리 파싱, 중복 제거 및 Firefox CDP 비지원 판정', () => {
  const sampleReg = `
HKEY_LOCAL_MACHINE\\SOFTWARE\\Clients\\StartMenuInternet\\Google Chrome\\shell\\open\\command
    (Default)    REG_SZ    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"

HKEY_CURRENT_USER\\SOFTWARE\\Clients\\StartMenuInternet\\Google Chrome\\shell\\open\\command
    (Default)    REG_SZ    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"

HKEY_LOCAL_MACHINE\\SOFTWARE\\Clients\\StartMenuInternet\\Microsoft Edge\\shell\\open\\command
    (Default)    REG_SZ    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"

HKEY_LOCAL_MACHINE\\SOFTWARE\\Clients\\StartMenuInternet\\FIREFOX.EXE\\shell\\open\\command
    (Default)    REG_SZ    "C:\\Program Files\\Mozilla Firefox\\firefox.exe"
`;
  const browsers = parseRegistryBrowserOutput(sampleReg);
  assert.equal(browsers.length, 3);
  const chrome = browsers.find((b) => b.id === 'chrome');
  const firefox = browsers.find((b) => b.id === 'firefox');
  assert.equal(chrome?.engine, 'chromium');
  assert.equal(chrome?.cdp, true);
  assert.equal(firefox?.engine, 'gecko');
  assert.equal(firefox?.cdp, false);
  assert.ok(firefox?.unsupportedReason);
});

test('detector: 독립 프로필 경로 분리 및 포트 충돌 자동 회피', () => {
  const p1 = buildIsolatedProfileDir(1, 'chrome');
  const p2 = buildIsolatedProfileDir(1, 'msedge');
  assert.notEqual(p1, p2);
  assert.ok(p1.endsWith('slot-01-chrome'));
  assert.ok(p2.endsWith('slot-01-msedge'));

  const occupied = new Set([9301, 9302]);
  assert.equal(allocateCdpPort(1, 9301, occupied), 9303);
  assert.equal(allocateCdpPort(3, 9301, occupied), 9303);
});

test('layout: 3x3, 4+5, 1+8 프리셋과 보조 모니터 오프셋 좌표 계산', () => {
  const secondaryMonitor: ScreenArea = {
    index: 1,
    label: 'Secondary',
    availLeft: 1920,
    availTop: 40,
    availWidth: 1920,
    availHeight: 1040,
    devicePixelRatio: 1,
  };

  for (const preset of ['3x3', '4+5', '1+8'] as const) {
    const rects = computeGridLayout(secondaryMonitor, preset, 4);
    assert.equal(rects.length, 9);
    for (const r of rects) {
      assert.ok(r.left >= secondaryMonitor.availLeft);
      assert.ok(r.top >= secondaryMonitor.availTop);
      assert.ok(r.left + r.width <= secondaryMonitor.availLeft + secondaryMonitor.availWidth);
      assert.ok(r.top + r.height <= secondaryMonitor.availTop + secondaryMonitor.availHeight);
      assert.ok(r.width > 100 && r.height > 100);
    }
  }

  const r18 = computeGridLayout(secondaryMonitor, '1+8', 4);
  assert.ok(r18[0].width > r18[1].width * 1.4);
  assert.ok(r18[0].height > r18[1].height * 3);

  // Windows 배치 스크립트에 루프백 포트·프로필 분리·300ms 지연 포함 검증
  const slots = createDefaultSlots();
  const siteMap = Object.fromEntries(DEFAULT_SITE_ADAPTERS.map((s) => [s.id, s]));
  const bat = generateWindowsBatchScript({
    slots,
    sites: siteMap,
    screen: secondaryMonitor,
    preset: '3x3',
    gap: 4,
    basePort: 9301,
    controlPort: 7777,
  });
  assert.ok(bat.includes('--remote-debugging-port=9301'));
  assert.ok(bat.includes('--user-data-dir="%LOCALAPPDATA%\\MultiGrid9\\profiles\\slot-01-chrome"'));
  assert.ok(bat.includes('Start-Sleep -Milliseconds 300'));
});

test('pane: 허용 상태 전이 통과 및 비허용 전이 예외 검증', () => {
  assert.equal(canTransitionPaneState('OFFLINE', 'LAUNCHING'), true);
  assert.equal(canTransitionPaneState('OFFLINE', 'GENERATING'), false);
  assert.equal(assertPaneTransition('READY', 'SENDING'), 'SENDING');
  assert.equal(assertPaneTransition('ERROR', 'LAUNCHING'), 'LAUNCHING');
  assert.throws(() => assertPaneTransition('OFFLINE', 'READY'), /허용되지 않은 패널 상태 전이/);
});

test('completion: S1~S4 복합 진리표 및 종결 마커 오탐 방지', () => {
  // 마커만 있고 본문이 비면 오탐 방지
  assert.equal(hasEndMarkerAtTail('<<END:T1>>', 'T1'), false);
  // 응답 중간에 마커가 들어간 경우는 끝이 아니므로 미완료
  assert.equal(hasEndMarkerAtTail('지시문에 <<END:T1>> 포함 후 계속 생성중...', 'T1'), false);
  // 응답 끝에 정확히 마커가 오면 S1 완료
  assert.equal(hasEndMarkerAtTail('최종 분석 결과입니다.\n<<END:T1>>', 'T1'), true);
  assert.equal(stripEndMarker('최종 분석 결과입니다.\n<<END:T1>>', 'T1'), '최종 분석 결과입니다.');

  // S1 완료
  const r1 = evaluateCompletion({
    taskId: 'T1',
    lastResponseText: '완료된 답변\n<<END:T1>>',
    stopButtonDisappeared: false,
    sendButtonReenabled: false,
    stableDurationMs: 0,
    elapsedMs: 1200,
    stableMs: 2500,
    hardTimeoutMs: 300000,
  });
  assert.equal(r1.done, true);
  assert.equal(r1.reason, 'MARKER');

  // (S2 || S3) && S4 완료
  const r2 = evaluateCompletion({
    taskId: 'T2',
    lastResponseText: '마커 없는 일반 응답',
    stopButtonDisappeared: true,
    sendButtonReenabled: false,
    stableDurationMs: 2500,
    elapsedMs: 4000,
    stableMs: 2500,
    hardTimeoutMs: 300000,
  });
  assert.equal(r2.done, true);
  assert.equal(r2.reason, 'SIGNALS');

  // S2만 있고 S4 미달이면 PENDING
  const rPending = evaluateCompletion({
    taskId: 'T2',
    lastResponseText: '생성 직후',
    stopButtonDisappeared: true,
    sendButtonReenabled: true,
    stableDurationMs: 1000,
    elapsedMs: 4000,
    stableMs: 2500,
    hardTimeoutMs: 300000,
  });
  assert.equal(rPending.done, false);

  // S4가 stableMs * 3 지속 시 완료
  const r3 = evaluateCompletion({
    taskId: 'T3',
    lastResponseText: '안정 응답',
    stopButtonDisappeared: false,
    sendButtonReenabled: false,
    stableDurationMs: 7500,
    elapsedMs: 9000,
    stableMs: 2500,
    hardTimeoutMs: 300000,
  });
  assert.equal(r3.done, true);
  assert.equal(r3.reason, 'STABLE');

  // hardTimeout 초과 시 TIMEOUT
  const rTimeout = evaluateCompletion({
    taskId: 'T4',
    lastResponseText: '계속 생성 중...',
    stopButtonDisappeared: false,
    sendButtonReenabled: false,
    stableDurationMs: 500,
    elapsedMs: 300000,
    stableMs: 2500,
    hardTimeoutMs: 300000,
  });
  assert.equal(rTimeout.done, true);
  assert.equal(rTimeout.reason, 'TIMEOUT');
});

test('planner: JSON 추출, Zod 검증, Kahn 웨이브 정렬 및 순환 의존성 검출', () => {
  const validRaw = `다음은 분해 계획입니다.\n\`\`\`json\n${JSON.stringify({
    goal: '신규 제품 출시 전략',
    subtasks: [
      { id: 'T1', title: '시장 조사', instruction: '경쟁사 분석', skills: ['research'], depends_on: [], output: 'markdown', max_chars: 2000 },
      { id: 'T2', title: '기술 설계', instruction: '아키텍처 수립', skills: ['architecture'], depends_on: [], output: 'markdown', max_chars: 2000 },
      { id: 'T3', title: '실행 로드맵', instruction: '조사·설계 기반 일정', skills: ['planning'], depends_on: ['T1', 'T2'], output: 'markdown', max_chars: 2000 },
    ],
  })}\n\`\`\``;

  const ok = parseAndValidatePlan(validRaw, 8);
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.waves.length, 2);
    assert.deepEqual(ok.waves[0].map((t) => t.id), ['T1', 'T2']);
    assert.deepEqual(ok.waves[1].map((t) => t.id), ['T3']);
  }

  // 순환 의존성 검출
  const cyclicRaw = JSON.stringify({
    goal: '순환 테스트',
    subtasks: [
      { id: 'T1', title: 'A', instruction: 'A 수행', skills: [], depends_on: ['T2'], output: 'markdown', max_chars: 1000 },
      { id: 'T2', title: 'B', instruction: 'B 수행', skills: [], depends_on: ['T1'], output: 'markdown', max_chars: 1000 },
    ],
  });
  const cyclic = parseAndValidatePlan(cyclicRaw, 8);
  assert.equal(cyclic.ok, false);
  if (!cyclic.ok) {
    assert.match(cyclic.error, /순환/);
  }
});

test('dispatcher: 점수 공식, 후보 제외 규칙, LRU 동점 처리 및 EMA 통계 업데이트', () => {
  const slots = createDefaultSlots().slice(0, 3);
  const mkRuntime = (slotId: number, overrides: Partial<SlotRuntime> = {}): SlotRuntime => ({
    slotId,
    state: 'READY',
    cdpPort: 9300 + slotId,
    currentTaskId: null,
    currentTaskTitle: null,
    startedAt: null,
    lastUsedAt: 1000,
    hourlyUsed: 0,
    cooldownUntil: null,
    pauseReason: null,
    lastError: null,
    lastOutputPreview: '',
    activeTasks: 0,
    ...overrides,
  });
  const mkStats = (slotId: number, overrides: Partial<SlotStats> = {}): SlotStats => ({
    slotId,
    success: 4,
    fail: 0,
    emaLatencyMs: 2000,
    recent: [1, 1, 1, 1],
    updatedAt: 1000,
    ...overrides,
  });

  // 슬롯 2는 coding 보유 + READY, 슬롯 1은 hourlyCap 초과 제외
  const candidates = [
    { slot: { ...slots[0], skills: ['coding'], hourlyCap: 10 }, runtime: mkRuntime(1, { hourlyUsed: 10 }), stats: mkStats(1) },
    { slot: { ...slots[1], skills: ['coding'] }, runtime: mkRuntime(2, { lastUsedAt: 5000 }), stats: mkStats(2) },
    { slot: { ...slots[2], skills: ['coding'] }, runtime: mkRuntime(3, { lastUsedAt: 2000 }), stats: mkStats(3) },
  ];

  // 슬롯 2와 3이 동점일 때 가장 오래 쉰(lastUsedAt=2000) 슬롯 3 선정(LRU)
  const { selected, rankings } = selectBestSlot(candidates, { id: 'T1', skills: ['coding'] });
  assert.equal(selected?.slotId, 3);
  const slot1Rank = rankings.find((r) => r.slotId === 1);
  assert.equal(slot1Rank?.score, -Infinity);

  // 사용자 고정(+10) 시 최우선 배정
  const pinnedScore = scoreSlotForTask(candidates[1], { id: 'T2', skills: ['writing'], pinnedSlotId: 2 }, 2000);
  assert.ok(pinnedScore.score > 9);

  // EMA 학습(alpha = 0.3): 0.3 * 1000 + 0.7 * 2000 = 1700
  const updated = updateSlotStats(mkStats(2, { emaLatencyMs: 2000 }), { success: true, latencyMs: 1000 });
  assert.equal(updated.success, 5);
  assert.equal(updated.emaLatencyMs, 1700);
});

test('selectorGen: 우선순위(data-testid > 안정 id > aria-label > role > 안정 클래스 > 구조 경로)', () => {
  const s1 = generateRobustSelector({
    tagName: 'textarea',
    dataTestId: 'prompt-input',
    id: 'chat-box',
    ariaLabel: '메시지 입력',
  });
  assert.equal(s1.strategy, 'data-testid');
  assert.equal(s1.selector, '[data-testid="prompt-input"]');

  // 숫자·해시가 포함된 id는 건너뛰고 aria-label 선택
  const s2 = generateRobustSelector({
    tagName: 'button',
    id: 'btn-98234a',
    ariaLabel: '메시지 전송',
  });
  assert.equal(s2.strategy, 'aria-label');
  assert.equal(s2.selector, 'button[aria-label="메시지 전송"]');

  // 해시형 클래스(css-1a2b3c)는 건너뛰고 안정 클래스 선택
  const s3 = generateRobustSelector({
    tagName: 'div',
    classList: ['css-1a2b3c', 'flex', 'assistant-message-body'],
  });
  assert.equal(s3.strategy, 'class');
  assert.equal(s3.selector, 'div.assistant-message-body');
});

test('layout: Windows 배치 스크립트 명령 주입 문자 차단 검증', () => {
  const slots = createDefaultSlots();
  slots[0] = {
    ...slots[0],
    siteId: 'custom',
    customUrl: 'https://example.com/" & calc.exe & rem ',
    label: '테스트 & calc.exe | whoami\r\nstart evil.exe',
  };
  const siteMap = Object.fromEntries(DEFAULT_SITE_ADAPTERS.map((s) => [s.id, s]));
  const bat = generateWindowsBatchScript({
    slots,
    sites: siteMap,
    screen: {
      index: 0,
      label: 'FHD',
      availLeft: 0,
      availTop: 0,
      availWidth: 1920,
      availHeight: 1040,
      devicePixelRatio: 1,
    },
    preset: '3x3',
    gap: 4,
    basePort: 9301,
    controlPort: 7777,
  });
  assert.equal(bat.includes('&'), false);
  assert.equal(bat.includes('|'), false);
  assert.equal(
    bat.split('\r\n').some((line) => line.trim().startsWith('start evil.exe')),
    false
  );
  assert.equal(bat.includes('DisableDelayedExpansion'), true);
});

test('types: SlotUpdateSchema 및 SiteAdapterSchema 악성 입력 차단', () => {
  // Firefox 대소문자 우회 차단
  assert.throws(() => SlotUpdateSchema.parse({ browserId: 'FIREFOX' }));
  // skills 문자열 오염 차단
  assert.throws(() => SlotUpdateSchema.parse({ skills: 'not-an-array' }));
  // 허용되지 않은 URL 스킴 차단
  assert.throws(() => SlotUpdateSchema.parse({ customUrl: 'javascript:alert(1)' }));
  // 정상 업데이트 통과
  const ok = SlotUpdateSchema.parse({
    siteId: 'claude',
    browserId: 'msedge',
    label: '회사 계정',
    enabled: true,
  });
  assert.equal(ok.siteId, 'claude');

  // 사이트 ID 경로 탐색 차단
  assert.throws(() =>
    SiteAdapterSchema.parse({
      id: '../../package',
      name: 'Evil',
      url: 'https://example.com',
      newChatUrl: 'https://example.com',
      selectors: {},
    })
  );
});

