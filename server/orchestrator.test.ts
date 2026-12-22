import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  cancelOrchestrationJob,
  clearTaskResponseCache,
  getTaskCacheSize,
  startOrchestrationJob,
} from './orchestrator.ts';
import { CURRENT_SCHEMA_VERSION, gridStore, migratePersistedState } from './store.ts';
import { summarizeCumulativeTokenSavings } from '../src/core/tokenBudget.ts';
import type { JobRecord } from '../src/core/types.ts';

const DATA_FILE = path.resolve(process.cwd(), 'data', 'multigrid9.json');
const originalDataExists = fs.existsSync(DATA_FILE);
const originalDataRaw = originalDataExists ? fs.readFileSync(DATA_FILE, 'utf8') : null;

async function waitForJobTerminal(jobId: string, timeoutMs = 10_000): Promise<JobRecord> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const job = gridStore.getJob(jobId);
    if (job && (job.status === 'DONE' || job.status === 'FAILED' || job.status === 'CANCELED')) {
      // runJobLifecycle의 finally(runningControllers.delete)가 완료될 짧은 여유
      await new Promise((r) => setTimeout(r, 40));
      return gridStore.getJob(jobId)!;
    }
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error(`Job ${jobId} did not reach terminal state within ${timeoutMs}ms`);
}

function ensureAllSlotsReady(): void {
  for (const s of gridStore.getSlots()) {
    if (!s.enabled || s.loginStatus === 'needs_login') {
      gridStore.updateSlot(s.id, { enabled: true, loginStatus: 'unknown', hourlyCap: 60 });
    } else if (s.hourlyCap < 60) {
      gridStore.updateSlot(s.id, { hourlyCap: 60 });
    }
    const rt = gridStore.getRuntime(s.id);
    if (rt.state === 'OFFLINE') {
      gridStore.setPaneState(s.id, 'LAUNCHING', 'test');
      gridStore.setPaneState(s.id, 'CONNECTING', 'test');
      gridStore.setPaneState(s.id, 'READY', 'test');
    } else if (rt.state === 'PAUSED' || rt.state === 'LOGIN_REQUIRED') {
      gridStore.setPaneState(s.id, 'READY', 'test');
    } else if (rt.state === 'ERROR') {
      gridStore.setPaneState(s.id, 'LAUNCHING', 'test');
      gridStore.setPaneState(s.id, 'CONNECTING', 'test');
      gridStore.setPaneState(s.id, 'READY', 'test');
    }
  }
}

test.after(() => {
  // 테스트 실행이 영속 데이터 파일(data/multigrid9.json)을 오염시키지 않도록 원복
  gridStore.flushPersist();
  if (originalDataExists && originalDataRaw !== null) {
    fs.writeFileSync(DATA_FILE, originalDataRaw, 'utf8');
  } else if (!originalDataExists && fs.existsSync(DATA_FILE)) {
    fs.unlinkSync(DATA_FILE);
  }
});

test('orchestrator: 저슬롯(2개) split 실행 시 웨이브 작업 수가 슬롯 수보다 많아도 워커 풀로 전원 완료된다', async () => {
  ensureAllSlotsReady();
  // 슬롯 1(dev), 슬롯 2(design)로 2개만 선택 -> Wave 1에 최소 2~3개 태스크 생성
  gridStore.updateSlot(1, { role: 'dev', hourlyCap: 60 });
  gridStore.updateSlot(2, { role: 'design', hourlyCap: 60 });

  const job = startOrchestrationJob({
    mode: 'split',
    goal: '저슬롯 2창 워커 풀 병렬 처리 회귀 검증',
    engine: 'mock',
    tokenMode: 'eco_1_9',
    slots: [1, 2],
    commanderSlot: 1,
    mergerSlot: 1,
  });

  const finished = await waitForJobTerminal(job.id);
  assert.equal(finished.status, 'DONE');
  assert.ok(finished.tasks.length >= 2);
  for (const t of finished.tasks) {
    assert.equal(t.status, 'DONE', `Task ${t.id} should be DONE, got ${t.status} (${t.error})`);
  }
  assert.ok(finished.finalOutput && finished.finalOutput.length > 20);
});

test('orchestrator: balanced 모드에서 통합 슬롯 한도 초과 시 로컬 통합으로 폴백해 작업자 산출물을 보존한다', async () => {
  ensureAllSlotsReady();
  gridStore.updateSlot(1, { role: 'dev', hourlyCap: 60 });
  gridStore.updateSlot(2, { role: 'dev', hourlyCap: 60 });

  const used1 = gridStore.computeHourlySent(1);
  const used2 = gridStore.computeHourlySent(2);
  // 슬롯 1은 PLAN(1회)만 허용하고 슬롯 2는 워커(1회)만 허용 -> MERGE 시점에 두 슬롯 모두 한도 도달
  gridStore.updateSlot(1, { hourlyCap: used1 + 1 });
  gridStore.updateSlot(2, { hourlyCap: used2 + 1 });

  try {
    const job = startOrchestrationJob({
      mode: 'split',
      goal: '통합 담당 슬롯 한도 초과 시 로컬 폴백 검증',
      engine: 'mock',
      tokenMode: 'balanced',
      slots: [1, 2],
      commanderSlot: 1,
      mergerSlot: 1,
    });

    const finished = await waitForJobTerminal(job.id);
    assert.equal(finished.status, 'DONE');
    assert.ok(finished.finalOutput && finished.finalOutput.includes('로컬 0토큰 통합'));
    assert.equal(finished.tokenReport?.localZeroTokenMerge, true);
    assert.ok(finished.notice && finished.notice.includes('로컬 통합'));
  } finally {
    gridStore.updateSlot(1, { hourlyCap: 60 });
    gridStore.updateSlot(2, { hourlyCap: 60 });
  }
});

test('orchestrator: 실행 직후 취소 시 tokenReport=null이며 누적 통계에서 제외되고, 완료된 작업은 취소 거부된다', async () => {
  ensureAllSlotsReady();
  const job = startOrchestrationJob({
    mode: 'broadcast',
    goal: '즉시 취소 시 가짜 절감 리포트 차단 검증',
    engine: 'mock',
    tokenMode: 'eco_1_9',
    slots: [1, 2],
    commanderSlot: 1,
    mergerSlot: 1,
  });

  const canceled = cancelOrchestrationJob(job.id);
  assert.equal(canceled.status, 'CANCELED');
  assert.equal(canceled.tokenReport, null);

  const settled = await waitForJobTerminal(job.id);
  assert.equal(settled.status, 'CANCELED');
  assert.equal(settled.tokenReport, null);
  assert.equal(summarizeCumulativeTokenSavings([settled]).jobsMeasured, 0);

  // 정상 완료된 작업에 cancel 호출 시 예외 발생 및 상태 불변
  const job2 = startOrchestrationJob({
    mode: 'broadcast',
    goal: '완료 상태 불변 검증',
    engine: 'mock',
    tokenMode: 'eco_1_9',
    slots: [1],
    commanderSlot: 1,
    mergerSlot: 1,
  });
  const doneJob = await waitForJobTerminal(job2.id);
  assert.equal(doneJob.status, 'DONE');
  assert.throws(() => cancelOrchestrationJob(doneJob.id), /이미 종료된 작업/);
  assert.equal(gridStore.getJob(doneJob.id)?.status, 'DONE');
});

test('orchestrator: Mock 체험 응답은 Gemini 응답 캐시를 절대 오염시키지 않는다', async () => {
  ensureAllSlotsReady();
  clearTaskResponseCache();
  assert.equal(getTaskCacheSize(), 0);

  const job = startOrchestrationJob({
    mode: 'broadcast',
    goal: '캐시 격리 회귀 테스트',
    engine: 'mock',
    tokenMode: 'eco_1_9',
    slots: [1, 2],
    commanderSlot: 1,
    mergerSlot: 1,
  });

  const finished = await waitForJobTerminal(job.id);
  assert.equal(finished.status, 'DONE');
  assert.equal(getTaskCacheSize(), 0, 'Mock 응답이 캐시에 저장되어서는 안 됩니다');
});

test('store: hourlyCap 카운터는 400줄 이벤트 로그 링버퍼가 넘쳐도 초기화되지 않는다', () => {
  const before = gridStore.computeHourlySent(9);
  gridStore.addEvent({
    slotId: 9,
    jobId: null,
    taskId: 'HOURLY-TEST',
    level: 'info',
    type: 'task:sent',
    message: 'hourlyCap 분리 저장 테스트',
  });
  assert.equal(gridStore.computeHourlySent(9), before + 1);

  // 420건의 일반 로그를 쏟아부어 400줄 events 링버퍼에서 task:sent 이벤트를 밀어낸다
  for (let i = 0; i < 420; i++) {
    gridStore.addEvent({
      slotId: null,
      jobId: null,
      taskId: null,
      level: 'info',
      type: 'log',
      message: `ring buffer filler ${i}`,
    });
  }

  assert.equal(
    gridStore.computeHourlySent(9),
    before + 1,
    '400줄 로그 링버퍼 오버플로 후에도 시간당 전송 카운트가 유지되어야 합니다'
  );
});

test('orchestrator: split 모드 계획 담당 슬롯 카드에 planner 원본 JSON이 노출되지 않고 mock 실행 시 lastJobTokens는 null이다', async () => {
  ensureAllSlotsReady();
  // 슬롯 1은 감리(audit)로, 슬롯 2~3은 개발·디자인으로 설정하되 commander=1로 지정
  gridStore.updateSlot(1, { role: 'audit', hourlyCap: 60 });
  gridStore.updateSlot(2, { role: 'dev', hourlyCap: 60 });
  gridStore.updateSlot(3, { role: 'design', hourlyCap: 60 });

  const job = startOrchestrationJob({
    mode: 'split',
    goal: '계획 담당 슬롯 카드 요약 및 토큰 귀속 검증',
    engine: 'mock',
    tokenMode: 'eco_1_9',
    slots: [1, 2, 3],
    commanderSlot: 1,
    mergerSlot: 1,
  });

  const finished = await waitForJobTerminal(job.id);
  assert.equal(finished.status, 'DONE');

  // 모든 선택 슬롯의 미리보기에 planner 원본 JSON("subtasks", "{")이 노출되지 않아야 한다
  for (const slotId of [1, 2, 3]) {
    const rt = gridStore.getRuntime(slotId);
    assert.equal(rt.lastOutputPreview.includes('"subtasks"'), false);
    assert.equal(rt.lastOutputPreview.trimStart().startsWith('{'), false);
    // 체험(mock) 실행은 0tok 모순 없이 null 유지
    assert.equal(rt.lastJobTokens, null);
  }

  // setSlotPreview로 계획 요약이 정상 기록되는지 직접 확인
  gridStore.setSlotPreview(1, `작업 분배 계획 수신 (${finished.tasks.length}개 하위작업)`);
  assert.equal(
    gridStore.getRuntime(1).lastOutputPreview,
    `작업 분배 계획 수신 (${finished.tasks.length}개 하위작업)`
  );
});

test('orchestrator: 작업 취소 직후 대기 없이 즉시 재실행해도 409 충돌 없이 완료된다', async () => {
  ensureAllSlotsReady();
  const job1 = startOrchestrationJob({
    mode: 'broadcast',
    goal: '취소 직후 즉시 재실행 테스트 1',
    engine: 'mock',
    tokenMode: 'eco_1_9',
    slots: [1, 2],
    commanderSlot: 1,
    mergerSlot: 1,
  });

  const canceled = cancelOrchestrationJob(job1.id);
  assert.equal(canceled.status, 'CANCELED');

  // await 없이 바로 새 작업 시작 -> 409 충돌이 발생하면 안 됨
  const job2 = startOrchestrationJob({
    mode: 'broadcast',
    goal: '취소 직후 즉시 재실행 테스트 2',
    engine: 'mock',
    tokenMode: 'eco_1_9',
    slots: [1, 2],
    commanderSlot: 1,
    mergerSlot: 1,
  });

  const finished2 = await waitForJobTerminal(job2.id);
  assert.equal(finished2.status, 'DONE');
  assert.equal(finished2.tasks.length, 2);
});

test('orchestrator: 모든 슬롯이 비활성(OFFLINE)일 때 작업 시작은 명확한 오류를 던진다', () => {
  ensureAllSlotsReady();
  try {
    for (const s of gridStore.getSlots()) {
      gridStore.updateSlot(s.id, { enabled: false });
    }
    assert.throws(
      () =>
        startOrchestrationJob({
          mode: 'split',
          goal: '슬롯 전체 꺼짐 상태에서 실행 시도',
          engine: 'mock',
          tokenMode: 'eco_1_9',
          slots: [1, 2, 3],
          commanderSlot: 1,
          mergerSlot: 1,
        }),
      /활성 슬롯이 하나도 없습니다/
    );
  } finally {
    ensureAllSlotsReady();
  }
});

test('orchestrator: 토론 검증 모드는 4슬롯 미만 시 실패하고 정상 실행 시 debateMaxOutputTokens(512)를 리포트한다', async () => {
  ensureAllSlotsReady();
  // 3개 슬롯으로 토론 실행 시 실패 처리
  const shortDebate = startOrchestrationJob({
    mode: 'debate',
    goal: '3슬롯 토론 거부 검증',
    engine: 'mock',
    tokenMode: 'eco_1_9',
    slots: [1, 2, 3],
    commanderSlot: 1,
    mergerSlot: 1,
  });
  const shortFinished = await waitForJobTerminal(shortDebate.id);
  assert.equal(shortFinished.status, 'FAILED');
  assert.match(shortFinished.error ?? '', /최소 4개/);

  // 4개 이상 슬롯으로 토론 실행 시 perSlotMaxOutputTokens가 512(debateMaxOutputTokens)로 기록됨
  const okDebate = startOrchestrationJob({
    mode: 'debate',
    goal: '토론 단계당 상한 정합성 검증',
    engine: 'mock',
    tokenMode: 'eco_1_9',
    slots: [1, 2, 3, 4],
    commanderSlot: 1,
    mergerSlot: 1,
  });
  const okFinished = await waitForJobTerminal(okDebate.id);
  assert.equal(okFinished.status, 'DONE');
  assert.equal(okFinished.tokenReport?.perSlotMaxOutputTokens, 512);
});

test('store: migratePersistedState는 v1->v4 마이그레이션 시 중복 job 제거·위험 URL 복구·사용자 로그인 상태 보존을 보장한다', () => {
  const dupJob: JobRecord = {
    id: 'job_dup_1',
    mode: 'split',
    engine: 'mock',
    tokenMode: 'eco_1_9',
    tokenReport: null,
    goal: '중복 테스트',
    commanderSlot: 1,
    mergerSlot: 1,
    selectedSlots: [1, 2],
    status: 'DONE',
    createdAt: 1000,
    completedAt: 2000,
    tasks: [],
    finalOutput: 'ok',
    error: null,
    notice: null,
    totalTokens: 0,
  };

  const { state: migrated, migrated: didMigrate } = migratePersistedState({
    schemaVersion: 1,
    slots: [
      {
        id: 1,
        enabled: true,
        mode: 'web',
        role: 'dev',
        browserId: 'chrome',
        browserPath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        profileDir: '%LOCALAPPDATA%\\MultiGrid9\\profiles\\slot-01-chrome',
        siteId: 'chatgpt',
        accountId: 'user-kept@company.com',
        loginStatus: 'logged_in',
        label: '보존 대상',
        skills: ['coding'],
        hourlyCap: 30,
        concurrency: 1,
        apiModel: 'gemini-2.5-flash',
      },
    ],
    sites: {
      chatgpt: {
        id: 'chatgpt',
        name: 'ChatGPT',
        url: 'javascript:alert(1)',
        newChatUrl: 'data:text/html,evil',
        newlineMode: 'insertText',
        maxInputChars: 12000,
        stableMs: 2500,
        hardTimeoutMs: 120000,
        cooldownMs: 30000,
        loginUrlPatterns: [],
        rateLimitPatterns: [],
        defaultSkills: ['coding'],
        selectors: { input: '', send: '', stop: '', response: '', loginButton: '' },
        calibratedAt: null,
        browserVersion: null,
      },
    },
    browsers: [
      {
        id: 'chrome',
        name: 'Google Chrome',
        engine: 'chromium',
        cdp: true,
        exePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        version: '136.0.7103.93',
      },
    ],
    jobs: [dupJob, { ...dupJob, finalOutput: 'duplicate' }],
  });

  assert.equal(didMigrate, true);
  assert.equal(migrated.schemaVersion, CURRENT_SCHEMA_VERSION);
  assert.equal(migrated.jobs.length, 1);
  // 위험한 javascript:/data: URL이 기본 안전 URL로 복구됨
  assert.equal(migrated.sites.chatgpt.url, 'https://chatgpt.com/');
  assert.equal(migrated.sites.chatgpt.newChatUrl, 'https://chatgpt.com/');
  // 임의의 가짜 브라우저 버전 문자열은 미확인으로 정리됨
  assert.equal(migrated.browsers.find((b) => b.id === 'chrome')?.version, '미확인');
  // 사용자의 명시적 로그인 상태와 계정 ID는 절대 초기화하지 않고 보존됨
  assert.equal(migrated.slots[0].accountId, 'user-kept@company.com');
  assert.equal(migrated.slots[0].loginStatus, 'logged_in');
});



