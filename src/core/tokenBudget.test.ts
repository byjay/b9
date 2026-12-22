import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTaskCacheKey,
  cleanTruncatedWorkerOutput,
  compressGoalAnchor,
  computeTokenBudgetAllocation,
  computeTokenEfficiencyReport,
  deduplicateJobsById,
  deduplicateSubtasks,
  estimateTokens,
  extractCompactHighlights,
  formatSlotOutputPreview,
  isIncompleteTrailingFragment,
  precompressResultsForMerge,
  summarizeCumulativeTokenSavings,
  synthesizeLocalZeroTokenMerge,
  trimIncompleteSentenceTail,
  truncateAtSafeBoundary,
  upsertJobInList,
  type TokenEfficiencyReport,
} from './tokenBudget';

test('tokenBudget: eco_1_9 모드는 9슬롯 기준 슬롯당 출력 예산을 1/9 수준으로 축소하고 경량 모델·로컬 0토큰 통합을 선택한다', () => {
  const eco = computeTokenBudgetAllocation('eco_1_9', 9);
  const std = computeTokenBudgetAllocation('standard', 9);

  assert.equal(eco.activeSlots, 9);
  assert.ok(eco.workerMaxOutputTokens <= 150, `expected <=150, got ${eco.workerMaxOutputTokens}`);
  assert.ok(eco.workerMaxOutputTokens * 9 <= std.workerMaxOutputTokens);
  assert.ok(
    eco.plannerMaxOutputTokens >= 700,
    `planner JSON 최소 토큰 보장 필요: got ${eco.plannerMaxOutputTokens}`
  );
  assert.ok(
    eco.debateMaxOutputTokens >= 500,
    `debate 구조화 출력 최소 토큰 보장 필요: got ${eco.debateMaxOutputTokens}`
  );
  assert.equal(eco.preferredWorkerModel, 'gemini-3.5-flash-lite');
  assert.equal(eco.useCompactPrompts, true);
  assert.equal(eco.useLocalMergePrecompress, true);
  assert.equal(eco.useLocalZeroTokenMerge, true);
  assert.equal(eco.useTaskCache, true);
});

test('tokenBudget: compressGoalAnchor는 장문 목표를 지정 길이 이내의 단일 앵커로 축약한다', () => {
  const longGoal = '신규 글로벌 B2B SaaS 출시 전략을 '.repeat(20);
  const anchor = compressGoalAnchor(longGoal, 110);
  assert.ok(anchor.length <= 110);
  assert.ok(anchor.endsWith('…'));
});

test('tokenBudget: extractCompactHighlights와 precompressResultsForMerge는 인사말과 중복 문장을 제거한다', () => {
  const shared = '독립 프로필 세션으로 각 창의 로그인 쿠키를 분리 유지한다.';
  const out1 = `안녕하세요!\n---\n- ${shared}\n- 첫 번째 슬롯 고유 설계안입니다.`;
  const out2 = `네, 알겠습니다.\n- ${shared}\n- 두 번째 슬롯 고유 검증 항목입니다.`;

  const res = precompressResultsForMerge(
    [
      { taskId: 'T1', title: '개발', slotId: 1, siteId: 'chatgpt', output: out1 },
      { taskId: 'T2', title: '감리', slotId: 2, siteId: 'claude', output: out2 },
    ],
    260
  );

  assert.ok(res.dedupedLines >= 3);
  assert.ok(res.results[0].output.includes('독립 프로필 세션'));
  assert.ok(!res.results[1].output.includes('독립 프로필 세션'));
  assert.ok(res.results[1].output.includes('두 번째 슬롯 고유 검증 항목'));
});

test('tokenBudget: buildTaskCacheKey는 공백/구두점 정규화 + 160자 이후 차이·엔진·목표를 분리 해시한다', () => {
  const k1 = buildTaskCacheKey({
    engine: 'gemini',
    mode: 'eco_1_9',
    role: 'dev',
    goal: '결제 시스템 개편',
    instruction: '  API 예외처리  설계안 작성! ',
    depsText: '선행 결과 A',
  });
  const k2 = buildTaskCacheKey({
    engine: 'gemini',
    mode: 'eco_1_9',
    role: 'dev',
    goal: '결제 시스템 개편',
    instruction: 'api 예외처리 설계안 작성',
    depsText: '선행   결과 A',
  });
  assert.equal(k1, k2);

  // 160자 이상의 동일 접두사 뒤가 다르면 반드시 다른 캐시 키여야 한다
  const sharedPrefix = '신규 엔터프라이즈 멀티 테넌트 결제 및 권한 관리 아키텍처 상세 설계 요구사항 문서를 작성한다. '.repeat(5);
  assert.ok(sharedPrefix.length > 180);
  const longA = buildTaskCacheKey({
    engine: 'gemini',
    mode: 'eco_1_9',
    role: 'dev',
    goal: '장문 테스트',
    instruction: `${sharedPrefix} 요구사항 버전 ALPHA`,
  });
  const longB = buildTaskCacheKey({
    engine: 'gemini',
    mode: 'eco_1_9',
    role: 'dev',
    goal: '장문 테스트',
    instruction: `${sharedPrefix} 요구사항 버전 BETA`,
  });
  assert.notEqual(longA, longB);

  // mock과 gemini 키는 절대 충돌하지 않아야 한다
  const mockKey = buildTaskCacheKey({
    engine: 'mock',
    mode: 'eco_1_9',
    role: 'dev',
    goal: '결제 시스템 개편',
    instruction: 'API 예외처리 설계안 작성',
    depsText: '선행 결과 A',
  });
  assert.notEqual(k1, mockKey);
});

test('tokenBudget: 9슬롯 eco_1_9 실행 리포트는 naive 9x 대비 약 1/9(85% 이상) 토큰 절감을 검증한다', () => {
  const goal =
    '신규 B2B SaaS 출시를 위한 3개월 마케팅 전략, 경쟁사 비교, 개발 일정과 리스크 체크리스트를 만들어줘.';
  const report = computeTokenEfficiencyReport({
    mode: 'eco_1_9',
    activeSlots: 9,
    goal,
    actualInputTokens: 1450,
    actualOutputTokens: 1650,
    apiBilledTokens: 3100,
    cacheHits: 1,
    dedupedLines: 14,
    localZeroTokenMerge: true,
    perSlotMaxOutputTokens: 130,
  });

  assert.ok(report.savingsPercent >= 85, `expected >=85%, got ${report.savingsPercent}%`);
  assert.ok(report.reductionFactor >= 8.0, `expected >=8.0x, got ${report.reductionFactor}x`);
  assert.equal(report.savedTokens, report.naiveBaselineTokens - report.actualTotalTokens);
  assert.equal(report.localZeroTokenMerge, true);
  assert.ok(estimateTokens(goal) > 20);
});

test('tokenBudget: deduplicateSubtasks는 중복 하위작업을 제거하고 depends_on을 대표 ID로 재매핑한다', () => {
  const { subtasks, removedCount } = deduplicateSubtasks([
    {
      id: 'T1',
      title: '백엔드 API 설계',
      instruction: '인증과 결제 백엔드 REST API 스펙을 설계하라',
      depends_on: [],
    },
    {
      id: 'T2',
      title: '백엔드 API 설계',
      instruction: '인증과 결제 백엔드 REST API 스펙을 설계하라',
      depends_on: [],
    },
    {
      id: 'T3',
      title: '보안 감리',
      instruction: '선행 API 스펙의 보안 취약점을 점검하라',
      depends_on: ['T2'],
    },
  ]);

  assert.equal(removedCount, 1);
  assert.equal(subtasks.length, 2);
  assert.deepEqual(subtasks[1].depends_on, ['T1']);
});

test('tokenBudget: synthesizeLocalZeroTokenMerge는 중복을 제거하고 누락 항목을 별도 표기한다', () => {
  const { markdown, dedupedLines } = synthesizeLocalZeroTokenMerge({
    goal: '신규 SaaS 아키텍처 설계',
    results: [
      {
        taskId: 'T1',
        title: '백엔드 설계',
        slotId: 1,
        roleLabel: '개발',
        siteId: 'chatgpt',
        output: '- 공통 보안 가드레일 적용\n- Postgres 커넥션 풀 구성',
      },
      {
        taskId: 'T2',
        title: '감리 검토',
        slotId: 2,
        roleLabel: '감리',
        siteId: 'claude',
        output: '- 공통 보안 가드레일 적용\n- Rate Limit 누락 보완 필요',
      },
      {
        taskId: 'T3',
        title: '빌드 검증',
        slotId: 9,
        roleLabel: '빌드',
        siteId: 'deepseek',
        failed: true,
        output: '[누락: T3 — 타임아웃]',
      },
    ],
  });

  assert.ok(dedupedLines >= 1);
  assert.ok(markdown.includes('로컬 0토큰 통합'));
  assert.ok(markdown.includes('Postgres 커넥션 풀 구성'));
  assert.ok(markdown.includes('Rate Limit 누락 보완 필요'));
  assert.ok(markdown.includes('## [누락] 미완료 항목'));
});

test('tokenBudget: summarizeCumulativeTokenSavings는 완료된 Gemini 실시간 실행만 집계하고 mock·취소·실패를 제외한다', () => {
  const r1 = computeTokenEfficiencyReport({
    mode: 'eco_1_9',
    activeSlots: 9,
    goal: '목표 A',
    actualInputTokens: 1000,
    actualOutputTokens: 1000,
    apiBilledTokens: 2000,
    cacheHits: 1,
    dedupedLines: 8,
    localZeroTokenMerge: true,
    perSlotMaxOutputTokens: 130,
  });
  const r2 = computeTokenEfficiencyReport({
    mode: 'eco_1_9',
    activeSlots: 9,
    goal: '목표 B',
    actualInputTokens: 1200,
    actualOutputTokens: 1000,
    apiBilledTokens: 2200,
    cacheHits: 2,
    dedupedLines: 10,
    localZeroTokenMerge: true,
    perSlotMaxOutputTokens: 130,
  });

  const summary = summarizeCumulativeTokenSavings([
    { id: 'job_a', status: 'DONE', engine: 'gemini', tokenReport: r1 },
    { id: 'job_b', status: 'DONE', engine: 'gemini', tokenReport: r2 },
    { id: 'job_mock', status: 'DONE', engine: 'mock', tokenReport: r1 },
    { id: 'job_cancel', status: 'CANCELED', engine: 'gemini', tokenReport: r1 },
    { id: 'job_fail', status: 'FAILED', engine: 'gemini', tokenReport: r2 },
    {},
  ]);
  assert.equal(summary.jobsMeasured, 2);
  assert.equal(summary.localZeroMergeCount, 2);
  assert.equal(summary.totalSavedTokens, r1.savedTokens + r2.savedTokens);
  assert.ok(summary.avgSavingsPercent >= 90);
  assert.ok(summary.avgReductionFactor >= 10);
});

test('tokenBudget: 같은 job id를 두 번 병합(SSE+POST 경합)해도 목록 1개·통계 1회분만 집계한다', () => {
  const r1 = computeTokenEfficiencyReport({
    mode: 'eco_1_9',
    activeSlots: 9,
    goal: '중복 병합 회귀 테스트',
    actualInputTokens: 1500,
    actualOutputTokens: 1649,
    apiBilledTokens: 3149,
    cacheHits: 0,
    dedupedLines: 4,
    localZeroTokenMerge: true,
    perSlotMaxOutputTokens: 130,
  });

  interface TestJob {
    id: string;
    status: string;
    engine: 'gemini';
    completedAt: number | null;
    tasks: Array<{ id: string }>;
    tokenReport: TokenEfficiencyReport | null;
  }

  const queuedJob: TestJob = {
    id: 'job_dup_01',
    status: 'QUEUED',
    engine: 'gemini',
    completedAt: null,
    tasks: [],
    tokenReport: null,
  };
  const doneJob: TestJob = {
    id: 'job_dup_01',
    status: 'DONE',
    engine: 'gemini',
    completedAt: 1700000000000,
    tasks: [{ id: 'T1' }],
    tokenReport: r1,
  };

  // 시나리오 A: SSE로 DONE이 먼저 들어온 뒤 늦게 도착한 POST 응답(QUEUED)이 병합돼도 1개 유지 + DONE 보존
  let list: TestJob[] = upsertJobInList([], doneJob);
  list = upsertJobInList(list, queuedJob);
  list = upsertJobInList(list, doneJob);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 'job_dup_01');
  assert.equal(list[0].status, 'DONE');
  assert.equal(list[0].tokenReport?.savedTokens, r1.savedTokens);

  // 시나리오 B: 이미 중복된 배열이 들어와도 deduplicateJobsById와 summarizeCumulativeTokenSavings 모두 1건으로 수렴
  const duplicatedRaw = [queuedJob, doneJob, { ...doneJob }];
  const deduped = deduplicateJobsById(duplicatedRaw);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].status, 'DONE');

  const statsFromDup = summarizeCumulativeTokenSavings(duplicatedRaw);
  assert.equal(statsFromDup.jobsMeasured, 1);
  assert.equal(statsFromDup.totalSavedTokens, r1.savedTokens);
  assert.equal(statsFromDup.totalActualTokens, r1.actualTotalTokens);
});

test('tokenBudget: 문장·단어 중간 절단(지하수·정, 수돗물·배수 설 등) 감지 및 로컬 통합 자동 정제', () => {
  assert.equal(isIncompleteTrailingFragment('지하수·정'), true);
  assert.equal(isIncompleteTrailingFragment('수돗물·배수 설'), true);
  assert.equal(isIncompleteTrailingFragment('배수관 점검 및'), true);
  assert.equal(isIncompleteTrailingFragment('급수관 압력 검사(월 1회'), true);
  assert.equal(isIncompleteTrailingFragment('**누수 방지 대책'), true);
  assert.equal(isIncompleteTrailingFragment('월 1회 정기 수질 검사를 실시한다.'), false);

  // 여러 불릿 중 마지막 줄이 단어 중간에서 잘린 경우 이전 완결 불릿만 보존
  const truncatedMulti = [
    '- 상수도 배관의 정기 수압 점검을 월 1회 수행한다.',
    '- 지하수·정',
  ].join('\n');
  const cleanedMulti = cleanTruncatedWorkerOutput(truncatedMulti);
  assert.equal(cleanedMulti, '- 상수도 배관의 정기 수압 점검을 월 1회 수행한다.');
  assert.equal(cleanedMulti.includes('지하수·정'), false);

  // 단일 문장 내 뒤쪽 미완성 조각('수돗물·배수 설') 정리
  const singleWithTail =
    '정기 수질 검사를 월 1회 실시한다. 추가로 수돗물·배수 설';
  assert.equal(
    trimIncompleteSentenceTail(singleWithTail),
    '정기 수질 검사를 월 1회 실시한다.'
  );

  // 단어 중간 절단 없이 maxChars 이내로 축약
  const longLine =
    '상수도 공급망 유지보수 절차는 월별 수압 측정과 누수 센서 경보 점검 및 배수지 위생 관리 기준으로 구성된다.';
  const safeCut = truncateAtSafeBoundary(longLine, 42);
  assert.ok(safeCut.length <= 42);
  assert.equal(safeCut.endsWith('…'), true);
  assert.equal(safeCut.endsWith('·…'), false);

  // 로컬 통합 최종 마크다운에도 미완성 조각이 실리지 않아야 한다
  const merged = synthesizeLocalZeroTokenMerge({
    goal: '건물 급수·배수 설비 점검 기준',
    results: [
      {
        taskId: 'T1',
        title: '급수 설비 점검',
        slotId: 1,
        roleLabel: '개발',
        siteId: 'chatgpt',
        output:
          '- 저수조 청소는 반기별 1회 이상 실시한다.\n- 급수 펌프 예비 전원을 월 1회 시험 가동한다.\n- 지하수·정',
      },
      {
        taskId: 'T2',
        title: '배수 설비 감리',
        slotId: 2,
        roleLabel: '감리',
        siteId: 'claude',
        output:
          '- 옥외 배수로 침전물 제거 주기를 분기 1회로 고정한다.\n- 수돗물·배수 설',
      },
    ],
  });
  assert.equal(merged.markdown.includes('지하수·정'), false);
  assert.equal(merged.markdown.includes('수돗물·배수 설'), false);
  assert.ok(merged.markdown.includes('저수조 청소는 반기별 1회 이상 실시한다.'));
  assert.ok(merged.markdown.includes('옥외 배수로 침전물 제거 주기를 분기 1회로 고정한다.'));

  // extractCompactHighlights도 절단된 마지막 조각을 걸러낸다
  const compacted = extractCompactHighlights(
    '- 핵심 아키텍처 요구사항을 정의한다.\n- 인증 토큰 만료 및',
    200
  );
  assert.equal(compacted.compressed.includes('만료 및'), false);
  assert.ok(compacted.compressed.includes('핵심 아키텍처 요구사항을 정의한다.'));
});

test('tokenBudget: formatSlotOutputPreview는 planner 원본 JSON을 하위작업 개수 요약으로 치환한다', () => {
  const rawPlanJson = JSON.stringify({
    goal: '신규 서비스 런칭',
    subtasks: [
      { id: 'T1', title: '백엔드', instruction: 'API 구축', skills: ['dev'], depends_on: [] },
      { id: 'T2', title: '프론트', instruction: 'UI 구현', skills: ['design'], depends_on: ['T1'] },
      { id: 'T3', title: '감리', instruction: '보안 점검', skills: ['audit'], depends_on: ['T2'] },
    ],
  });
  assert.equal(
    formatSlotOutputPreview(rawPlanJson, 'planner'),
    '작업 분배 계획 수신 (3개 하위작업)'
  );

  // 코드 펜스로 감싸진 planner JSON이나 roleKind 미지정(클라이언트 렌더링 방어)에서도 동일하게 요약
  const fencedPlanJson = `\`\`\`json\n${rawPlanJson}\n\`\`\``;
  assert.equal(
    formatSlotOutputPreview(fencedPlanJson),
    '작업 분배 계획 수신 (3개 하위작업)'
  );

  // 일반 워커 응답은 JSON 요약으로 오인하지 않고 절단 없이 정제 미리보기를 반환
  const workerOut = '- 핵심 설계를 확정한다.\n- 지하수·정';
  const preview = formatSlotOutputPreview(workerOut, 'worker');
  assert.ok(preview.includes('핵심 설계를 확정한다.'));
  assert.equal(preview.includes('지하수·정'), false);
  assert.equal(preview.includes('"subtasks"'), false);
});

