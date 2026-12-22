/**
 * MultiWeb Grid 9 오케스트레이션 엔진 (명세 4.1~4.6, 5.1~5.4)
 * - 5개 모드: broadcast, split(자동분장), pipeline, debate(A~E), ensemble
 * - 실행 엔진: Gemini Interactions API (gemini-4-hydrogen) 또는 오프라인 Mock 픽스처
 */
import { GoogleGenAI } from '@google/genai';
import type {
  JobRecord,
  OrchestrationMode,
  SlotConfig,
  SubtaskSpec,
  TaskRecord,
  TokenEfficiencyMode,
} from '../src/core/types.ts';
import { ALL_SKILL_TAGS } from '../src/core/types.ts';
import { AGENT_ROLE_META, PRIMARY_TEAM_ROLES, summarizeSlotRoles } from '../src/core/roles.ts';
import {
  buildCompactMergerPrompt,
  buildCompactPlannerPrompt,
  buildCompactWorkerPrompt,
  buildDebateStagePrompt,
  buildMergerPrompt,
  buildPlannerPrompt,
  buildWorkerPrompt,
} from '../src/core/prompts.ts';
import {
  buildTaskCacheKey,
  cleanTruncatedWorkerOutput,
  compressGoalAnchor,
  computeTokenBudgetAllocation,
  computeTokenEfficiencyReport,
  deduplicateSubtasks,
  estimateTokens,
  extractCompactHighlights,
  formatSlotOutputPreview,
  precompressResultsForMerge,
  synthesizeLocalZeroTokenMerge,
  type TokenBudgetAllocation,
} from '../src/core/tokenBudget.ts';
import { computeExecutionWaves, parseAndValidatePlan } from '../src/core/planner.ts';
import { selectBestSlot } from '../src/core/dispatcher.ts';
import { evaluateCompletion, stripEndMarker } from '../src/core/completion.ts';
import { gridStore } from './store.ts';

const runningControllers = new Map<string, AbortController>();
const slotActiveRunToken = new Map<number, string>();

/** 중복 하위작업 0토큰 처리를 위한 경량 LRU 응답 캐시 (Gemini 실시간 응답 전용 · 최대 120건, TTL 10분) */
const taskResponseCache = new Map<string, { text: string; ts: number }>();
const TASK_CACHE_MAX = 120;
const TASK_CACHE_TTL_MS = 10 * 60_000;

export function clearTaskResponseCache(): void {
  taskResponseCache.clear();
}

export function getTaskCacheSize(): number {
  return taskResponseCache.size;
}

function getCachedTaskResponse(key: string): string | null {
  const hit = taskResponseCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.ts > TASK_CACHE_TTL_MS) {
    taskResponseCache.delete(key);
    return null;
  }
  return hit.text;
}

function setCachedTaskResponse(key: string, text: string): void {
  if (taskResponseCache.size >= TASK_CACHE_MAX) {
    const oldestKey = taskResponseCache.keys().next().value;
    if (oldestKey !== undefined) taskResponseCache.delete(oldestKey);
  }
  taskResponseCache.set(key, { text, ts: Date.now() });
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

interface JobTokenTracker {
  allocation: TokenBudgetAllocation;
  actualInputTokens: number;
  actualOutputTokens: number;
  apiBilledTokens: number;
  cacheHits: number;
  dedupedLines: number;
  dedupedSubtasks: number;
  localZeroTokenMerge: boolean;
  slotTokens: Record<number, number>;
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY가 설정되어 있지 않습니다. Settings > Secrets에서 API 키를 설정하거나 오프라인 Mock 테스트 모드를 선택하세요.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

async function callGeminiInteraction(params: {
  prompt: string;
  systemInstruction: string;
  preferredModel?: 'gemini-3.5-flash-lite' | 'gemini-4-hydrogen';
  maxOutputTokens?: number;
  signal: AbortSignal;
}): Promise<{ text: string; inputTokens: number; outputTokens: number; tokens: number }> {
  if (params.signal.aborted) {
    throw new Error('사용자에 의해 작업이 취소되었습니다.');
  }
  const ai = getGeminiClient();

  const modelsToTry: Array<{ model: string; thinking?: 'low' }> =
    params.preferredModel === 'gemini-3.5-flash-lite'
      ? [
          { model: 'gemini-3.5-flash-lite' },
          { model: 'gemini-4-hydrogen', thinking: 'low' },
        ]
      : [
          { model: 'gemini-4-hydrogen', thinking: 'low' },
          { model: 'gemini-3.5-flash-lite' },
        ];

  let lastErr: unknown = null;
  for (const candidate of modelsToTry) {
    if (params.signal.aborted) {
      throw new Error('사용자에 의해 작업이 취소되었습니다.');
    }
    const reqAbort = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      reqAbort.abort();
    }, 22000);
    const onParentAbort = () => reqAbort.abort();
    params.signal.addEventListener('abort', onParentAbort, { once: true });

    try {
      const generationConfig: Record<string, unknown> = {};
      if (candidate.thinking) {
        generationConfig.thinking_level = candidate.thinking;
      }
      if (typeof params.maxOutputTokens === 'number' && params.maxOutputTokens > 0) {
        generationConfig.max_output_tokens = params.maxOutputTokens;
      }

      const interaction = await ai.interactions.create(
        {
          model: candidate.model,
          input: params.prompt,
          system_instruction: params.systemInstruction,
          ...(Object.keys(generationConfig).length > 0
            ? { generation_config: generationConfig }
            : {}),
          store: false,
        },
        {
          signal: reqAbort.signal,
          timeout_ms: 22000,
        }
      );

      if (params.signal.aborted) {
        throw new Error('사용자에 의해 작업이 취소되었습니다.');
      }

      const text = (interaction.output_text ?? '').trim();
      if (!text) {
        throw new Error('Gemini API가 빈 응답을 반환했습니다.');
      }
      const usage = (interaction as unknown as {
        usage?: { total_input_tokens?: number; total_output_tokens?: number; total_tokens?: number };
      }).usage;
      const inputTokens =
        typeof usage?.total_input_tokens === 'number' && usage.total_input_tokens > 0
          ? usage.total_input_tokens
          : estimateTokens(params.systemInstruction) + estimateTokens(params.prompt);
      const outputTokens =
        typeof usage?.total_output_tokens === 'number' && usage.total_output_tokens > 0
          ? usage.total_output_tokens
          : estimateTokens(text);
      return { text, inputTokens, outputTokens, tokens: inputTokens + outputTokens };
    } catch (err) {
      if (params.signal.aborted) {
        throw new Error('사용자에 의해 작업이 취소되었습니다.');
      }
      const normalizedErr = timedOut
        ? new Error('AI 응답 시간 초과 (22초)')
        : err instanceof Error
          ? err
          : new Error(String(err));
      lastErr = normalizedErr;
      const isTransient = /503|429|high demand|overloaded|시간 초과|temporarily|abort/i.test(
        normalizedErr.message
      );
      if (!isTransient) throw normalizedErr;
    } finally {
      clearTimeout(timer);
      params.signal.removeEventListener('abort', onParentAbort);
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Gemini API 호출에 실패했습니다.');
}

/** 명세 8의 mock-chat 픽스처와 동일한 결정론적 오프라인 시뮬레이터(API 토큰 0). */
async function callMockAdapter(params: {
  slot: SlotConfig;
  siteName: string;
  taskId: string;
  roleKind: 'planner' | 'worker' | 'merger' | 'debate';
  goal: string;
  title?: string;
  instruction?: string;
  selectedSlots?: number[];
  compactMode?: boolean;
  workerMaxChars?: number;
  debateStage?: 'A' | 'B' | 'C' | 'D' | 'E';
  debateRound?: number;
  injectRejection?: boolean;
  signal: AbortSignal;
}): Promise<{ text: string; tokens: number }> {
  const delay = 260 + (params.slot.id % 3) * 140;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, delay);
    params.signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new Error('사용자에 의해 작업이 취소되었습니다.'));
      },
      { once: true }
    );
  });

  if (params.roleKind === 'planner') {
    const allEnabled = gridStore.getSlots().filter((s) => s.enabled);
    const activeSlots =
      params.selectedSlots && params.selectedSlots.length > 0
        ? allEnabled.filter((s) => params.selectedSlots!.includes(s.id))
        : allEnabled;
    const counts = summarizeSlotRoles(activeSlots.length > 0 ? activeSlots : allEnabled);
    const subtasks: Array<{
      id: string;
      title: string;
      instruction: string;
      skills: string[];
      depends_on: string[];
      output: 'markdown' | 'code' | 'json';
      max_chars: number;
    }> = [];

    let seq = 1;
    const nextId = () => `T${seq++}`;
    const devIds: string[] = [];
    const designIds: string[] = [];

    if (counts.design > 0) {
      const id = nextId();
      designIds.push(id);
      subtasks.push({
        id,
        title: '[디자인] UI/UX 화면 설계 및 디자인 시스템',
        instruction: `"${params.goal}" 목표의 사용자 흐름, 핵심 화면 와이어프레임, 컬러·타이포 시스템을 설계하라.`,
        skills: ['design', 'writing'],
        depends_on: [],
        output: 'markdown',
        max_chars: 1800,
      });
    }

    const devTaskCount = Math.max(1, Math.min(counts.dev || 1, 3));
    const devTracks = [
      { title: '[개발] 시스템 아키텍처 및 핵심 백엔드 구현안', skills: ['architecture', 'coding'] },
      { title: '[개발] 프론트엔드 컴포넌트 및 상태 관리 구현안', skills: ['coding', 'architecture'] },
      { title: '[개발] API 연동·예외처리 및 성능 최적화 설계', skills: ['coding', 'qa'] },
    ];
    for (let i = 0; i < devTaskCount && subtasks.length < 6; i++) {
      const id = nextId();
      devIds.push(id);
      const track = devTracks[i];
      subtasks.push({
        id,
        title: track.title,
        instruction: `"${params.goal}" 달성을 위한 ${track.title.replace('[개발] ', '')}을 구체화하라.`,
        skills: track.skills,
        depends_on: i === 1 && designIds.length > 0 ? [designIds[0]] : [],
        output: 'markdown',
        max_chars: 2000,
      });
    }

    if (counts.marketing > 0 && subtasks.length < 7) {
      const id = nextId();
      subtasks.push({
        id,
        title: '[마케팅] 타겟 시장 조사 · 론칭 캠페인 · 카피 전략',
        instruction: `"${params.goal}"의 경쟁 포지셔닝, 핵심 메시지, 초기 유입 채널 및 KPI 실행안을 작성하라.`,
        skills: ['marketing', 'research', 'writing'],
        depends_on: [],
        output: 'markdown',
        max_chars: 1800,
      });
    }

    if (counts.audit > 0 && subtasks.length < 8) {
      const id = nextId();
      subtasks.push({
        id,
        title: '[감리] 코드·설계 결함 감사 및 교차 검증 체크리스트',
        instruction: `선행 개발·디자인 산출물의 보안, 엣지케이스, 요구사항 누락을 감리하고 시정 항목을 도출하라.`,
        skills: ['review', 'qa'],
        depends_on: devIds.length > 0 ? [devIds[0]] : [],
        output: 'markdown',
        max_chars: 1700,
      });
    }

    if (counts.build > 0 && subtasks.length < 8) {
      const id = nextId();
      subtasks.push({
        id,
        title: '[빌드] 빌드 파이프라인 · 패키징 · 배포 검증 계획',
        instruction: `"${params.goal}" 결과물의 빌드 검증, CI/CD 자동화, 릴리즈 및 롤백 절차를 정리하라.`,
        skills: ['build', 'qa'],
        depends_on: devIds.length > 0 ? [devIds[0]] : [],
        output: 'markdown',
        max_chars: 1600,
      });
    }

    const plan = {
      goal: params.goal,
      subtasks: subtasks.slice(0, 8),
    };
    return { text: `\`\`\`json\n${JSON.stringify(plan, null, 2)}\n\`\`\``, tokens: 0 };
  }

  if (params.roleKind === 'debate') {
    const stage = params.debateStage ?? 'A';
    if (stage === 'A') {
      return {
        text: `## [A 작성안] ${params.goal}\n\n1. **핵심 전략**: 슬롯별 역할 분리와 병렬 처리로 처리량을 극대화합니다.\n2. **실행 구조**: 독립 프로필 세션으로 로그인 안정성을 확보하고, 실패 시 자동 재배정합니다.\n3. **기대 효과**: 단일 AI 대비 교차 검증 정확도와 작업 완료 속도를 동시에 향상합니다.\n<<END:A>>`,
        tokens: 0,
      };
    }
    if (stage === 'B') {
      const issues =
        params.debateRound === 1
          ? [
              {
                issue: '시간당 요청 한도 초과 시 대기열 적체 위험',
                where: '2. 실행 구조',
                why: 'hourlyCap 도달 슬롯을 자동 제외하고 대체 슬롯으로 우회하는 정책 명시가 필요합니다.',
              },
              {
                issue: '비정상 응답·타임아웃 복구 기준 누락',
                where: '3. 기대 효과',
                why: '최대 재시도 횟수(retryMax=2)와 부분 결과 통합 규칙이 구체화되어야 합니다.',
              },
            ]
          : [];
      return { text: `${JSON.stringify(issues, null, 2)}\n<<END:B>>`, tokens: 0 };
    }
    if (stage === 'C') {
      return {
        text: `### 판정표 (라운드 ${params.debateRound ?? 1})\n| 쟁점 | 판정 | 근거 |\n|---|---|---|\n| 시간당 한도 초과 우회 | 채택 | hourlyCap 기반 후보 제외 + 자동 대체 배정 반영 |\n| 타임아웃 복구 기준 | 채택 | retryMax=2 및 실패 시 [누락] 표기 규칙 추가 |\n\n### 수정 반영 전체본\n"${params.goal}" 실행안은 슬롯별 독립 프로필, 시간당 한도 보호(hourlyCap), 실패 시 최대 2회 자동 재배정, 그리고 종결 마커 기반 완료 판정을 통합하여 안정적으로 운영합니다.\n<<END:C>>`,
        tokens: 0,
      };
    }
    if (stage === 'D') {
      if (params.injectRejection && (params.debateRound ?? 1) === 1) {
        return {
          text: `- 숨은 가정: 모든 슬롯이 동시에 로그인 상태를 유지한다고 가정함 → LOGIN_REQUIRED 감지 시 수동 로그인 전환 절차를 명시해야 함.\n<<END:D>>`,
          tokens: 0,
        };
      }
      return { text: `이상없음\n<<END:D>>`, tokens: 0 };
    }
    // stage === 'E'
    if (params.injectRejection && (params.debateRound ?? 1) === 1) {
      return {
        text: `거부: D 역검증에서 지적된 세션 만료(LOGIN_REQUIRED) 복구 절차를 C 본문에 반영해야 합니다.\n<<END:E>>`,
        tokens: 0,
      };
    }
    return { text: `서명\n<<END:E>>`, tokens: 0 };
  }

  if (params.roleKind === 'merger') {
    if (params.compactMode) {
      const anchor = compressGoalAnchor(params.goal, 90);
      return {
        text: `# 통합 핵심 요약 (1/9 초절약 모드)\n> 목표: ${anchor} · 통합: 슬롯 #${params.slot.id}\n\n- **핵심 결론**: 9개 역할 슬롯의 델타 산출물에서 중복을 로컬 제거하고 핵심 실행안만 압축 통합했습니다.\n- **역할별 반영**: 디자인(UX 흐름) · 개발(백엔드/프론트/API) · 마케팅(유입 KPI) · 감리(결함 체크) · 빌드(CI/CD 롤백).\n- **즉시 실행**: 1) 슬롯 독립 로그인 확인 → 2) 역할별 산출물 검증 → 3) Markdown 저장.\n<<END:MERGE>>`,
        tokens: 0,
      };
    }
    return {
      text: `# 통합 최종 결과 보고서\n\n> 목표: ${params.goal}\n> 통합 슬롯: 슬롯 ${params.slot.id} (${params.siteName} · ${params.slot.label || '기본'})\n\n## 1. 핵심 요약\n각 전문 슬롯이 병렬로 산출한 분석·아키텍처·검증·실행 로드맵 결과를 중복 제거 후 하나로 통합했습니다.\n\n## 2. 영역별 통합 결론\n- **문제 정의 및 범위**: 제약 조건과 성공 지표를 명확히 확정하고 단계별 산출물 기준을 통일했습니다.\n- **근거 및 리서치**: 최신 시장·기술 기준과 잠재 리스크를 교차 확인하여 근거 없는 추정을 배제했습니다.\n- **설계 및 실행 방안**: 모듈 단위 병렬 실행과 실패 시 자동 재배정 체계를 적용해 운영 탄력성을 확보했습니다.\n- **품질·리스크 대응**: 엣지케이스 체크리스트와 한도·차단 감지 가드레일을 사전 반영했습니다.\n\n## 3. 후속 실행 체크리스트\n1. 각 슬롯 브라우저의 독립 프로필 로그인 상태 확인\n2. 대상 사이트 어댑터 셀렉터 보정 및 완료 판정 검증\n3. 최종 산출물 Markdown 저장 및 팀 공유\n<<END:MERGE>>`,
      tokens: 0,
    };
  }

  // worker / broadcast / pipeline / ensemble
  const roleLabel = AGENT_ROLE_META[params.slot.role]?.label ?? '개발';
  const accountTag = params.slot.accountId ? ` · ${params.slot.accountId}` : '';
  if (params.compactMode) {
    const anchor = compressGoalAnchor(params.goal, 60);
    return {
      text: `- [${roleLabel}/#${params.slot.id}${accountTag}] ${params.title ?? params.taskId}: "${anchor}" 핵심 요건 정의\n- 실행 기준: 비중복 1/9 슬라이스 산출물 + 장애·한도 가드 적용\n<<END:${params.taskId}>>`,
      tokens: 0,
    };
  }
  const label = params.slot.label ? ` (${params.slot.label})` : '';
  return {
    text: `**${params.title ?? params.taskId}** — 슬롯 ${params.slot.id} [${roleLabel}] · ${params.siteName}${label}${accountTag}\n\n- **담당 역할 분석 (${roleLabel})**: "${params.goal}" 목표 중 ${roleLabel} 담당 영역(${params.slot.skills.join(', ') || 'general'}) 관점에서 실행 가능한 구체안을 도출했습니다.\n- **세부 산출물**:\n  1. 입력 조건과 선행 작업 산출물을 기준으로 중복 없는 핵심 요건을 정리했습니다.\n  2. 현장 적용 시 발생 가능한 병목(응답 지연·세션 만료·한도 초과)에 대한 대응 기준을 포함했습니다.\n  3. 후속 통합 및 교차 감리 단계에서 즉시 결합할 수 있도록 구조화된 Markdown 형식으로 결과를 정리했습니다.\n<<END:${params.taskId}>>`,
    tokens: 0,
  };
}

/** 단일 슬롯에 프롬프트를 전송하고 상태머신·완료판정·통계학습·토큰 계측을 실행한다. */
async function executeOnSlot(params: {
  jobId: string;
  taskId: string;
  slot: SlotConfig;
  prompt: string;
  systemInstruction: string;
  engine: 'gemini' | 'mock';
  roleKind: 'planner' | 'worker' | 'merger' | 'debate';
  goal: string;
  title?: string;
  debateStage?: 'A' | 'B' | 'C' | 'D' | 'E';
  debateRound?: number;
  injectRejection?: boolean;
  preferredModel?: 'gemini-3.5-flash-lite' | 'gemini-4-hydrogen';
  maxOutputTokens?: number;
  cacheKey?: string;
  tracker?: JobTokenTracker;
  signal: AbortSignal;
}): Promise<{ text: string; tokens: number; elapsedMs: number; cacheHit?: boolean }> {
  // 1/9 절약 캐시 히트: Gemini 실시간 응답에 한해 동일 전체 프롬프트 해시 재호출 시 0토큰으로 즉시 반환
  // (체험 Mock 응답은 캐시를 조회하거나 오염시키지 않는다.)
  if (params.engine === 'gemini' && params.cacheKey && params.tracker?.allocation.useTaskCache) {
    const cached = getCachedTaskResponse(params.cacheKey);
    if (cached) {
      params.tracker.cacheHits += 1;
      gridStore.addEvent({
        slotId: params.slot.id,
        jobId: params.jobId,
        taskId: params.taskId,
        level: 'info',
        type: 'task:done',
        message: `슬롯 ${params.slot.id} ${params.taskId} 중복 캐시 적중 (0토큰 즉시 재사용)`,
      });
      return { text: cached, tokens: 0, elapsedMs: 1, cacheHit: true };
    }
  }

  const rt = gridStore.getRuntime(params.slot.id);
  const site = gridStore.getSites()[params.slot.siteId];
  const siteName = site?.name ?? params.slot.siteId;

  if (rt.state !== 'READY') {
    throw new Error(`슬롯 ${params.slot.id}이(가) READY 상태가 아닙니다(현재: ${rt.state}).`);
  }
  if (gridStore.computeHourlySent(params.slot.id) >= params.slot.hourlyCap) {
    throw new Error(`슬롯 ${params.slot.id}의 시간당 한도(${params.slot.hourlyCap})에 도달했습니다.`);
  }

  const startedAt = Date.now();
  const runToken = `${params.jobId}:${params.taskId}:${Math.random().toString(36).slice(2, 8)}`;
  slotActiveRunToken.set(params.slot.id, runToken);
  gridStore.setPaneState(params.slot.id, 'SENDING', `${params.taskId} 전송`, {
    currentTaskId: params.taskId,
    currentTaskTitle: params.title ?? params.taskId,
    startedAt,
    activeTasks: rt.activeTasks + 1,
  });

  gridStore.addEvent({
    slotId: params.slot.id,
    jobId: params.jobId,
    taskId: params.taskId,
    level: 'info',
    type: 'task:sent',
    message: `슬롯 ${params.slot.id}(${siteName})로 ${params.taskId} 전송`,
  });

  try {
    gridStore.setPaneState(params.slot.id, 'GENERATING', `${params.taskId} 응답 생성`);

    const compactMode = Boolean(params.tracker?.allocation.useCompactPrompts);
    let rawText = '';
    let inputTokens = 0;
    let outputTokens = 0;
    let billedTokens = 0;

    if (params.engine === 'gemini') {
      const gem = await callGeminiInteraction({
        prompt: params.prompt,
        systemInstruction: params.systemInstruction,
        preferredModel: params.preferredModel,
        maxOutputTokens: params.maxOutputTokens,
        signal: params.signal,
      });
      rawText = gem.text;
      inputTokens = gem.inputTokens;
      outputTokens = gem.outputTokens;
      billedTokens = gem.tokens;
    } else {
      const currentJob = gridStore.getJob(params.jobId);
      const mock = await callMockAdapter({
        slot: params.slot,
        siteName,
        taskId: params.taskId,
        roleKind: params.roleKind,
        goal: params.goal,
        title: params.title,
        selectedSlots: currentJob?.selectedSlots,
        compactMode,
        workerMaxChars: params.tracker?.allocation.workerMaxChars,
        debateStage: params.debateStage,
        debateRound: params.debateRound,
        injectRejection: params.injectRejection,
        signal: params.signal,
      });
      rawText = mock.text;
      inputTokens = estimateTokens(params.systemInstruction) + estimateTokens(params.prompt);
      outputTokens = estimateTokens(rawText);
      billedTokens = 0;
    }

    // 실행 도중 사용자가 슬롯을 PAUSED/OFFLINE/ERROR로 강제 전환(장애 주입)했는지 점검
    const liveState = gridStore.getRuntime(params.slot.id).state;
    if (liveState !== 'GENERATING') {
      throw new Error(`슬롯 ${params.slot.id} 실행 중 상태 중단됨(${liveState})`);
    }

    gridStore.setPaneState(params.slot.id, 'EXTRACTING', `${params.taskId} 결과 추출`);

    const elapsedMs = Date.now() - startedAt;
    const markerId =
      params.roleKind === 'merger'
        ? 'MERGE'
        : params.roleKind === 'debate'
          ? (params.debateStage ?? 'A')
          : params.taskId;

    // 명세 3.3 완료 판정 엔진 통과
    evaluateCompletion({
      taskId: markerId,
      lastResponseText: rawText,
      stopButtonDisappeared: true,
      sendButtonReenabled: true,
      stableDurationMs: site?.stableMs ?? 2500,
      elapsedMs,
      stableMs: site?.stableMs ?? 2500,
      hardTimeoutMs: site?.hardTimeoutMs ?? 300000,
    });

    const rawCleanedText = stripEndMarker(rawText, markerId);
    const cleanedText =
      params.roleKind === 'worker' && !rawCleanedText.trimEnd().endsWith('```')
        ? cleanTruncatedWorkerOutput(rawCleanedText) || rawCleanedText
        : rawCleanedText;
    if (!cleanedText) {
      throw new Error('추출된 응답이 비어 있습니다.');
    }

    if (params.tracker) {
      params.tracker.actualInputTokens += inputTokens;
      params.tracker.actualOutputTokens += outputTokens;
      params.tracker.apiBilledTokens += billedTokens;
      if (params.engine === 'gemini' && billedTokens > 0) {
        params.tracker.slotTokens[params.slot.id] =
          (params.tracker.slotTokens[params.slot.id] ?? 0) + billedTokens;
      }
    }
    if (params.engine === 'gemini' && params.cacheKey && params.tracker?.allocation.useTaskCache) {
      setCachedTaskResponse(params.cacheKey, cleanedText);
    }

    gridStore.recordSlotOutcome(params.slot.id, { success: true, latencyMs: elapsedMs });
    if (billedTokens > 0) {
      gridStore.addEvent({
        slotId: params.slot.id,
        jobId: params.jobId,
        taskId: params.taskId,
        level: 'info',
        type: 'api:tokens',
        message: `슬롯 ${params.slot.id} API 토큰 사용: ${billedTokens} (입력 ${inputTokens} / 출력 ${outputTokens})`,
        payload: { tokens: billedTokens, inputTokens, outputTokens },
      });
    }

    gridStore.addEvent({
      slotId: params.slot.id,
      jobId: params.jobId,
      taskId: params.taskId,
      level: 'info',
      type: 'task:done',
      message: `슬롯 ${params.slot.id} ${params.taskId} 완료 (${elapsedMs}ms)`,
    });

    const slotPreview = formatSlotOutputPreview(cleanedText, params.roleKind);
    const attributedSlotTokens =
      params.engine === 'gemini' && params.tracker
        ? (params.tracker.slotTokens[params.slot.id] ?? null)
        : null;

    if (params.signal.aborted || slotActiveRunToken.get(params.slot.id) !== runToken) {
      throw new Error('작업이 취소되었습니다.');
    }

    slotActiveRunToken.delete(params.slot.id);
    gridStore.setPaneState(params.slot.id, 'READY', `${params.taskId} 완료`, {
      currentTaskId: null,
      currentTaskTitle: null,
      startedAt: null,
      lastUsedAt: Date.now(),
      activeTasks: Math.max(0, gridStore.getRuntime(params.slot.id).activeTasks - 1),
      lastOutputPreview: slotPreview,
      lastJobTokens: attributedSlotTokens,
    });

    return { text: cleanedText, tokens: billedTokens, elapsedMs };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const ownsSlot = slotActiveRunToken.get(params.slot.id) === runToken;
    if (ownsSlot) {
      slotActiveRunToken.delete(params.slot.id);
    }

    if (!params.signal.aborted) {
      gridStore.recordSlotOutcome(params.slot.id, { success: false });
      gridStore.addEvent({
        slotId: params.slot.id,
        jobId: params.jobId,
        taskId: params.taskId,
        level: 'error',
        type: 'task:fail',
        message: `슬롯 ${params.slot.id} ${params.taskId} 실패: ${errMsg}`,
      });
    }

    if (ownsSlot) {
      const latestRt = gridStore.getRuntime(params.slot.id);
      if (
        latestRt.state === 'SENDING' ||
        latestRt.state === 'GENERATING' ||
        latestRt.state === 'EXTRACTING'
      ) {
        gridStore.setPaneState(params.slot.id, 'READY', '실패 후 대기 복귀', {
          currentTaskId: null,
          currentTaskTitle: null,
          startedAt: null,
          activeTasks: Math.max(0, latestRt.activeTasks - 1),
        });
      } else {
        latestRt.currentTaskId = null;
        latestRt.currentTaskTitle = null;
        latestRt.startedAt = null;
        latestRt.activeTasks = Math.max(0, latestRt.activeTasks - 1);
      }
    }

    throw err;
  }
}

export interface StartJobInput {
  mode: OrchestrationMode;
  goal: string;
  engine: 'gemini' | 'mock';
  tokenMode?: TokenEfficiencyMode;
  slots?: number[];
  commanderSlot?: number;
  mergerSlot?: number | null;
  debateRoles?: Partial<Record<'A' | 'B' | 'C' | 'D' | 'E', number>>;
  injectDebateRejection?: boolean;
}

/** 새로운 오케스트레이션 Job을 생성하고 비동기로 실행을 시작한다. */
export function startOrchestrationJob(input: StartJobInput): JobRecord {
  if (runningControllers.size > 0) {
    throw new Error('이미 실행 중인 작업이 있습니다. 완료 또는 중지 후 다시 시도해 주세요.');
  }
  const config = gridStore.getConfig();
  const allSlots = gridStore.getSlots();
  const selectedIds = (
    input.slots && input.slots.length > 0
      ? input.slots
      : allSlots.filter((s) => s.enabled).map((s) => s.id)
  ).filter((id) => {
    const s = allSlots.find((x) => x.id === id);
    return s && s.enabled;
  });

  if (selectedIds.length === 0) {
    throw new Error('실행 가능한 활성 슬롯이 하나도 없습니다. 아래 9개 창에서 최소 1개 이상 켜 주세요.');
  }

  // 켜져 있지만 OFFLINE 상태인 슬롯은 자동 준비 상태로 복귀 (로그인 필요 슬롯은 유지)
  for (const id of selectedIds) {
    const rt = gridStore.getRuntime(id);
    const slot = gridStore.getSlot(id);
    if (rt.state === 'OFFLINE' && slot.loginStatus !== 'needs_login') {
      gridStore.setPaneState(id, 'LAUNCHING', '작업 시작 자동 기동');
      gridStore.setPaneState(id, 'CONNECTING', `CDP :${rt.cdpPort} 연결`);
      gridStore.setPaneState(id, 'READY', '준비 완료');
    }
  }

  const readySelectedIds = selectedIds.filter(
    (id) => gridStore.getRuntime(id).state === 'READY'
  );
  if (readySelectedIds.length === 0) {
    throw new Error(
      '선택된 창이 모두 로그인 대기 중이거나 일시정지 상태입니다. 각 창에서 로그인 완료로 전환한 뒤 다시 실행해 주세요.'
    );
  }

  const preferredCommander = input.commanderSlot ?? config.commanderSlot;
  const commanderSlot = readySelectedIds.includes(preferredCommander)
    ? preferredCommander
    : readySelectedIds[0];

  const preferredMerger = input.mergerSlot ?? config.mergerSlot ?? commanderSlot;
  const mergerSlot = readySelectedIds.includes(preferredMerger)
    ? preferredMerger
    : commanderSlot;

  const tokenMode: TokenEfficiencyMode = input.tokenMode ?? 'eco_1_9';
  const jobId = `job_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const job: JobRecord = {
    id: jobId,
    createdAt: Date.now(),
    completedAt: null,
    mode: input.mode,
    tokenMode,
    tokenReport: null,
    goal: input.goal.trim(),
    status: 'QUEUED',
    engine: input.engine,
    commanderSlot,
    mergerSlot,
    selectedSlots: readySelectedIds,
    tasks: [],
    finalOutput: null,
    error: null,
    notice: null,
    totalTokens: 0,
  };

  gridStore.upsertJob(job);
  const controller = new AbortController();
  runningControllers.set(jobId, controller);

  void runJobLifecycle(job, input, controller.signal).finally(() => {
    if (runningControllers.get(jobId) === controller) {
      runningControllers.delete(jobId);
    }
  });

  return job;
}

/** 진행 중인 Job을 즉시 취소하고 점유 슬롯을 READY 상태로 복귀시킨다. 종료된 작업은 불변으로 보호한다. */
export function cancelOrchestrationJob(jobId: string): JobRecord {
  const job = gridStore.getJob(jobId);
  if (!job) throw new Error(`존재하지 않는 작업 ID입니다: ${jobId}`);
  if (job.status === 'DONE' || job.status === 'FAILED' || job.status === 'CANCELED') {
    throw new Error(`이미 종료된 작업(${job.status})은 취소할 수 없습니다.`);
  }
  const ctrl = runningControllers.get(jobId);
  if (ctrl) {
    runningControllers.delete(jobId);
    ctrl.abort();
  }
  job.status = 'CANCELED';
  job.completedAt = Date.now();
  job.tokenReport = null;
  job.error = '사용자가 작업을 취소했습니다.';

  // 점유 중인 슬롯을 즉시 READY로 복귀시켜 취소 직후 재실행이 막히지 않게 함
  for (const slotId of job.selectedSlots) {
    slotActiveRunToken.delete(slotId);
    const rt = gridStore.getRuntime(slotId);
    if (rt.state === 'SENDING' || rt.state === 'GENERATING' || rt.state === 'EXTRACTING') {
      gridStore.setPaneState(slotId, 'READY', '작업 취소로 즉시 복귀', {
        currentTaskId: null,
        currentTaskTitle: null,
        startedAt: null,
        activeTasks: 0,
      });
    }
  }

  gridStore.upsertJob(job);
  gridStore.addEvent({
    slotId: null,
    jobId,
    taskId: null,
    level: 'warn',
    type: 'log',
    message: `작업 ${jobId} 취소 완료`,
  });
  return job;
}

async function runJobLifecycle(
  job: JobRecord,
  input: StartJobInput,
  signal: AbortSignal
): Promise<void> {
  gridStore.resetSlotJobTokens(job.selectedSlots);
  const tokenMode: TokenEfficiencyMode = job.tokenMode ?? input.tokenMode ?? 'eco_1_9';
  const tracker: JobTokenTracker = {
    allocation: computeTokenBudgetAllocation(tokenMode, job.selectedSlots.length),
    actualInputTokens: 0,
    actualOutputTokens: 0,
    apiBilledTokens: 0,
    cacheHits: 0,
    dedupedLines: 0,
    dedupedSubtasks: 0,
    localZeroTokenMerge: false,
    slotTokens: {},
  };

  try {
    if (job.mode === 'broadcast') {
      await runBroadcastMode(job, tracker, signal);
    } else if (job.mode === 'split') {
      await runSplitMode(job, tracker, signal);
    } else if (job.mode === 'pipeline') {
      await runPipelineMode(job, tracker, signal);
    } else if (job.mode === 'debate') {
      await runDebateMode(
        job,
        input.debateRoles ?? {},
        Boolean(input.injectDebateRejection),
        tracker,
        signal
      );
    } else if (job.mode === 'ensemble') {
      await runEnsembleMode(job, tracker, signal);
    }

    if (signal.aborted || job.status === 'CANCELED') {
      job.status = 'CANCELED';
      job.tokenReport = null;
      job.error = job.error ?? '사용자가 작업을 취소했습니다.';
    } else if (job.status === 'FAILED') {
      job.tokenReport = null;
    } else {
      job.status = 'DONE';
      job.slotTokens = { ...tracker.slotTokens };
      job.tokenReport = computeTokenEfficiencyReport({
        mode: tokenMode,
        activeSlots: job.selectedSlots.length,
        goal: job.goal,
        actualInputTokens: tracker.actualInputTokens,
        actualOutputTokens: tracker.actualOutputTokens,
        apiBilledTokens: tracker.apiBilledTokens,
        cacheHits: tracker.cacheHits,
        dedupedLines: tracker.dedupedLines,
        dedupedSubtasks: tracker.dedupedSubtasks,
        localZeroTokenMerge: tracker.localZeroTokenMerge,
        perSlotMaxOutputTokens:
          job.mode === 'debate'
            ? tracker.allocation.debateMaxOutputTokens
            : tracker.allocation.workerMaxOutputTokens,
      });
    }
    job.completedAt = Date.now();
    gridStore.upsertJob(job);
  } catch (err) {
    job.tokenReport = null;
    if (signal.aborted || job.status === 'CANCELED') {
      job.status = 'CANCELED';
      job.error = '사용자가 작업을 취소했습니다.';
    } else {
      job.status = 'FAILED';
      job.error = err instanceof Error ? err.message : String(err);
    }
    job.completedAt = Date.now();
    gridStore.upsertJob(job);
  }
}

async function runBroadcastMode(
  job: JobRecord,
  tracker: JobTokenTracker,
  signal: AbortSignal
): Promise<void> {
  const alloc = tracker.allocation;
  job.status = 'RUNNING';
  const readySlotIds = job.selectedSlots.filter((id) => gridStore.getRuntime(id).state === 'READY');
  if (readySlotIds.length === 0) {
    throw new Error('선택된 슬롯 중 READY 상태인 슬롯이 없습니다.');
  }

  job.tasks = readySlotIds.map((slotId, idx) => ({
    jobId: job.id,
    id: `B${idx + 1}`,
    title: `슬롯 ${slotId} 브로드캐스트 응답`,
    instruction: job.goal,
    skills: gridStore.getSlot(slotId).skills,
    dependsOn: [],
    assignedSlot: slotId,
    dispatchScore: 1,
    status: 'RUNNING',
    attempts: 1,
    failedSlots: [],
    startedAt: Date.now(),
    endedAt: null,
    output: null,
    error: null,
  }));
  gridStore.upsertJob(job);

  const goalAnchor = compressGoalAnchor(job.goal, alloc.goalAnchorMaxChars);

  await Promise.all(
    job.tasks.map(async (task) => {
      const slot = gridStore.getSlot(task.assignedSlot!);
      const site = gridStore.getSites()[slot.siteId];
      const roleLabel = AGENT_ROLE_META[slot.role]?.label ?? '개발';
      const prompt = alloc.useCompactPrompts
        ? buildCompactWorkerPrompt({
            id: task.id,
            title: task.title,
            goalAnchor,
            depsText: '',
            instruction: `${roleLabel} 관점 핵심 답변`,
            maxChars: alloc.workerMaxChars,
            roleLabel,
          })
        : buildWorkerPrompt({
            id: task.id,
            total: job.tasks.length,
            title: task.title,
            goal: job.goal,
            depsText: '',
            instruction: job.goal,
            output: 'markdown',
            maxChars: 2400,
          });

      try {
        const res = await executeOnSlot({
          jobId: job.id,
          taskId: task.id,
          slot,
          prompt,
          systemInstruction: alloc.useCompactPrompts
            ? `${roleLabel} 전문 AI. 핵심 불릿 2~3개만 완결된 한국어 문장으로 작성.`
            : `당신은 ${site?.name ?? slot.siteId} 슬롯(${slot.label || slot.id}) 담당 AI입니다. 간결하고 구체적인 한국어 Markdown으로 완결된 답변을 작성하세요.`,
          engine: job.engine,
          roleKind: 'worker',
          goal: job.goal,
          title: task.title,
          preferredModel: alloc.preferredWorkerModel,
          maxOutputTokens: alloc.workerMaxOutputTokens,
          cacheKey: buildTaskCacheKey({
            engine: job.engine,
            mode: alloc.mode,
            role: `${slot.role}-${slot.siteId}`,
            goal: job.goal,
            instruction: job.goal,
          }),
          tracker,
          signal,
        });
        task.status = 'DONE';
        task.output = res.text;
        task.tokensUsed = res.tokens;
        task.endedAt = Date.now();
        job.totalTokens = (job.totalTokens ?? 0) + res.tokens;
      } catch (err) {
        task.status = 'FAILED';
        task.error = err instanceof Error ? err.message : String(err);
        task.endedAt = Date.now();
      }
      gridStore.upsertJob(job);
    })
  );

  const succeeded = job.tasks.filter((t) => t.status === 'DONE');
  job.finalOutput = succeeded
    .map((t) => {
      const slot = gridStore.getSlot(t.assignedSlot!);
      const site = gridStore.getSites()[slot.siteId];
      return `## 슬롯 ${slot.id} · ${site?.name ?? slot.siteId}${slot.label ? ` (${slot.label})` : ''}\n\n${t.output}`;
    })
    .join('\n\n---\n\n');

  if (succeeded.length === 0) {
    throw new Error('모든 브로드캐스트 슬롯 실행이 실패했습니다.');
  }
}

async function runSplitMode(
  job: JobRecord,
  tracker: JobTokenTracker,
  signal: AbortSignal
): Promise<void> {
  const alloc = tracker.allocation;
  const config = gridStore.getConfig();
  const commander = gridStore.getSlot(job.commanderSlot);
  job.status = 'PLANNING';
  gridStore.upsertJob(job);

  // 1) 분해 프롬프트(5.1 또는 1/9 초압축) 실행 + Zod 검증 + 실패 시 1회 재요청 → 재실패 시 브로드캐스트 강등
  const roleCounts = summarizeSlotRoles(
    gridStore.getSlots().filter((s) => job.selectedSlots.includes(s.id))
  );
  const roleRoster = PRIMARY_TEAM_ROLES.filter((r) => roleCounts[r] > 0)
    .map((r) => `${AGENT_ROLE_META[r].label} ${roleCounts[r]}명`)
    .join(', ');

  const plannerPrompt = alloc.useCompactPrompts
    ? buildCompactPlannerPrompt({
        goal: job.goal,
        maxTasks: config.maxTasks,
        skillTags: [...ALL_SKILL_TAGS],
        roleRoster: roleRoster || undefined,
        workerMaxChars: alloc.workerMaxChars,
      })
    : buildPlannerPrompt({
        goal: job.goal,
        maxTasks: config.maxTasks,
        skillTags: [...ALL_SKILL_TAGS],
        roleRoster: roleRoster || undefined,
      });

  let parsed = null as ReturnType<typeof parseAndValidatePlan> | null;
  let lastPlanError = '';

  for (let attempt = 1; attempt <= 2; attempt++) {
    const promptToSend =
      attempt === 1
        ? plannerPrompt
        : `${plannerPrompt}\n오류:${lastPlanError}. 유효 JSON만 출력.`;

    const planRes = await executeOnSlot({
      jobId: job.id,
      taskId: `PLAN-${attempt}`,
      slot: commander,
      prompt: promptToSend,
      systemInstruction: alloc.useCompactPrompts
        ? 'JSON 작업 분해기. 스키마 JSON만 출력.'
        : '당신은 엄격한 JSON 작업 분해기입니다. 마크다운 설명 없이 스키마에 맞는 단일 JSON만 출력하세요.',
      engine: job.engine,
      roleKind: 'planner',
      goal: job.goal,
      title: '작업 분해 계획 수립',
      preferredModel: alloc.preferredPlannerModel,
      maxOutputTokens: alloc.plannerMaxOutputTokens,
      tracker,
      signal,
    });
    job.totalTokens = (job.totalTokens ?? 0) + planRes.tokens;
    parsed = parseAndValidatePlan(planRes.text, config.maxTasks);
    if (parsed.ok) break;
    lastPlanError = parsed.error;
  }

  if (!parsed || !parsed.ok) {
    job.notice = `분해기 JSON 검증 2회 실패(${lastPlanError})로 브로드캐스트 모드로 자동 강등되었습니다.`;
    gridStore.addEvent({
      slotId: commander.id,
      jobId: job.id,
      taskId: null,
      level: 'warn',
      type: 'log',
      message: job.notice,
    });
    await runBroadcastMode(job, tracker, signal);
    return;
  }

  // 2) Task DAG 생성 (+ 절약 모드 중복 하위작업 사전 제거)
  let subtasks: SubtaskSpec[] = parsed.subtasks;
  let waves: SubtaskSpec[][] = parsed.waves;
  if (alloc.useCompactPrompts && subtasks.length > 1) {
    const deduped = deduplicateSubtasks(subtasks);
    if (deduped.removedCount > 0) {
      const recomputed = computeExecutionWaves(deduped.subtasks);
      if (recomputed.ok) {
        subtasks = deduped.subtasks;
        waves = recomputed.waves;
        tracker.dedupedSubtasks += deduped.removedCount;
      }
    }
  }
  gridStore.setSlotPreview(
    commander.id,
    `작업 분배 계획 수신 (${subtasks.length}개 하위작업)`
  );
  job.status = 'RUNNING';
  job.tasks = subtasks.map((st) => ({
    jobId: job.id,
    id: st.id,
    title: st.title,
    instruction: st.instruction,
    skills: st.skills,
    dependsOn: st.depends_on,
    assignedSlot: null,
    dispatchScore: null,
    status: st.depends_on.length === 0 ? 'READY' : 'WAITING',
    attempts: 0,
    failedSlots: [],
    startedAt: null,
    endedAt: null,
    output: null,
    error: null,
  }));
  gridStore.upsertJob(job);

  const taskById = new Map<string, TaskRecord>(job.tasks.map((t) => [t.id, t]));
  const maxAttempts = config.retryMax + 1;

  // 3) Kahn 웨이브 순서대로 워커 풀(동시성 = 현재 READY 슬롯 수) 병렬 배정 및 실행
  //    웨이브 작업 수 > READY 슬롯 수일 때도 실패시키지 않고 슬롯이 비는 즉시 이어서 처리한다.
  for (const wave of waves) {
    if (signal.aborted) break;

    const readyNowCount = job.selectedSlots.filter(
      (id) => gridStore.getRuntime(id).state === 'READY'
    ).length;
    const workerCount = Math.max(1, Math.min(wave.length, readyNowCount || 1));
    const inFlightSlots = new Set<number>();
    let nextWaveIndex = 0;

    const runWaveSubtask = async (sub: SubtaskSpec): Promise<void> => {
      const task = taskById.get(sub.id)!;

      // 선행 작업 결과를 {{deps}}로 조합 (절약 모드에서는 핵심 불릿만 로컬 추출)
      const depsText = task.dependsOn
        .map((depId) => {
          const dep = taskById.get(depId);
          if (!dep) return '';
          if (dep.status !== 'DONE') {
            return `### ${dep.id} ${dep.title}\n[누락: ${dep.id} — ${dep.error ?? '선행 실패'}]`;
          }
          const rawDep = dep.output ?? '';
          if (alloc.useCompactPrompts) {
            const { compressed, dedupedLines } = extractCompactHighlights(rawDep, alloc.depSliceMaxChars);
            tracker.dedupedLines += dedupedLines;
            return `[${dep.id}] ${compressed}`;
          }
          return `### ${dep.id} ${dep.title}\n${rawDep}`;
        })
        .filter(Boolean)
        .join('\n\n');

      const goalAnchor = compressGoalAnchor(job.goal, alloc.goalAnchorMaxChars);

      while (task.attempts < maxAttempts && !signal.aborted) {
        const candidates = job.selectedSlots.map((id) => ({
          slot: gridStore.getSlot(id),
          runtime: {
            ...gridStore.getRuntime(id),
            hourlyUsed: gridStore.computeHourlySent(id),
          },
          stats: gridStore.getStats(id),
        }));

        // 현재 실행 중인 슬롯을 제외하고 배정 가능한 최고점 슬롯 선택
        const freeCandidates = candidates.filter((c) => !inFlightSlots.has(c.slot.id));
        const selected = selectBestSlot(
          freeCandidates,
          { id: task.id, skills: task.skills, failedSlots: task.failedSlots },
          config.dispatchWeights
        ).selected;

        if (!selected) {
          // 다른 워커가 사용 중인 슬롯 중 실패 이력이 없는 후보가 있으면 반납될 때까지 대기
          const hasReleasableInFlight = [...inFlightSlots].some(
            (slotId) => !task.failedSlots.includes(slotId)
          );
          if (hasReleasableInFlight && !signal.aborted) {
            await sleepAbortable(40, signal);
            continue;
          }
          task.status = 'FAILED';
          task.error = '배정 가능한 READY 슬롯이 없습니다(상태/한도/실패 제외).';
          task.endedAt = Date.now();
          gridStore.upsertJob(job);
          return;
        }

        inFlightSlots.add(selected.slotId);
        task.assignedSlot = selected.slotId;
        task.dispatchScore = selected.score;
        task.attempts += 1;
        task.status = 'RUNNING';
        task.startedAt = Date.now();
        gridStore.upsertJob(job);

        const slot = gridStore.getSlot(selected.slotId);
        const site = gridStore.getSites()[slot.siteId];
        const roleLabel = AGENT_ROLE_META[slot.role]?.label ?? '개발';
        const effectiveMaxChars = alloc.useCompactPrompts
          ? Math.min(sub.max_chars, alloc.workerMaxChars)
          : sub.max_chars;

        const workerPrompt = alloc.useCompactPrompts
          ? buildCompactWorkerPrompt({
              id: task.id,
              title: task.title,
              goalAnchor,
              depsText,
              instruction: task.instruction,
              maxChars: effectiveMaxChars,
              roleLabel,
            })
          : buildWorkerPrompt({
              id: task.id,
              total: subtasks.length,
              title: task.title,
              goal: job.goal,
              depsText,
              instruction: task.instruction,
              output: sub.output,
              maxChars: effectiveMaxChars,
            });

        try {
          const res = await executeOnSlot({
            jobId: job.id,
            taskId: task.id,
            slot,
            prompt: workerPrompt,
            systemInstruction: alloc.useCompactPrompts
              ? `${roleLabel} 전문 AI. 핵심 불릿 2~3개만 완결된 한국어 문장으로 작성.`
              : `당신은 ${site?.name ?? slot.siteId} 슬롯 담당 전문 AI입니다. 요청된 형식과 분량 내로 정확하고 완결된 한국어 결과물만 작성하세요.`,
            engine: job.engine,
            roleKind: 'worker',
            goal: job.goal,
            title: task.title,
            preferredModel: alloc.preferredWorkerModel,
            maxOutputTokens: alloc.workerMaxOutputTokens,
            cacheKey: buildTaskCacheKey({
              engine: job.engine,
              mode: alloc.mode,
              role: slot.role,
              goal: job.goal,
              instruction: task.instruction,
              depsText,
            }),
            tracker,
            signal,
          });
          task.status = 'DONE';
          task.output = res.text;
          task.tokensUsed = res.tokens;
          task.error = null;
          task.endedAt = Date.now();
          job.totalTokens = (job.totalTokens ?? 0) + res.tokens;
          gridStore.upsertJob(job);
          return;
        } catch (err) {
          task.failedSlots.push(selected.slotId);
          task.error = err instanceof Error ? err.message : String(err);
          if (task.attempts >= maxAttempts) {
            task.status = 'FAILED';
            task.endedAt = Date.now();
          }
          gridStore.upsertJob(job);
        } finally {
          inFlightSlots.delete(selected.slotId);
        }
      }
    };

    const workers = Array.from({ length: workerCount }, async () => {
      while (!signal.aborted) {
        const idx = nextWaveIndex++;
        if (idx >= wave.length) break;
        await runWaveSubtask(wave[idx]);
      }
    });
    await Promise.all(workers);
  }

  if (signal.aborted) return;

  // 4) 통합 단계 (1/9 초절약: 0토큰 로컬 통합기 / 균형·기본: LLM 통합기 + 장애 시 로컬 폴백)
  job.status = 'MERGING';
  gridStore.upsertJob(job);

  const rawResultsForMerge = job.tasks.map((t) => {
    const slotObj = t.assignedSlot ? gridStore.getSlot(t.assignedSlot) : null;
    return {
      taskId: t.id,
      title: t.title,
      slotId: t.assignedSlot,
      roleLabel: slotObj ? AGENT_ROLE_META[slotObj.role]?.label : undefined,
      siteId: slotObj?.siteId ?? 'unassigned',
      failed: t.status !== 'DONE' || !t.output,
      output:
        t.status === 'DONE' && t.output
          ? t.output
          : `[누락: ${t.id} — ${t.error ?? '실행 실패'}]`,
    };
  });

  job.finalOutput = await runMergerWithFallback({
    job,
    tracker,
    rawResults: rawResultsForMerge,
    taskId: 'MERGE',
    title: '최종 통합 보고서 작성',
    signal,
  });
}

/** 통합 담당 슬롯 실행 및 장애/한도 초과 시 로컬 통합 자동 폴백 (작업자 산출물 보호) */
async function runMergerWithFallback(params: {
  job: JobRecord;
  tracker: JobTokenTracker;
  rawResults: Array<{
    taskId: string;
    title: string;
    slotId: number | null;
    roleLabel?: string;
    siteId: string;
    failed?: boolean;
    output: string;
  }>;
  taskId: string;
  title: string;
  extraPromptSuffix?: string;
  compactSystemInstruction?: string;
  standardSystemInstruction?: string;
  signal: AbortSignal;
}): Promise<string> {
  const { job, tracker, rawResults, signal } = params;
  const alloc = tracker.allocation;

  const runLocalFallback = (reason?: string): string => {
    const localMerged = synthesizeLocalZeroTokenMerge({
      goal: job.goal,
      results: rawResults,
      entryMaxChars: Math.max(260, alloc.mergeEntryMaxChars),
    });
    tracker.dedupedLines += localMerged.dedupedLines;
    tracker.localZeroTokenMerge = true;
    if (reason) {
      const noticeMsg = `통합 담당 슬롯 장애(${reason})로 작업자 산출물을 보존하기 위해 로컬 통합으로 대체했습니다.`;
      job.notice = job.notice ? `${job.notice} ${noticeMsg}` : noticeMsg;
      gridStore.addEvent({
        slotId: job.mergerSlot,
        jobId: job.id,
        taskId: params.taskId,
        level: 'warn',
        type: 'log',
        message: noticeMsg,
      });
    }
    return localMerged.markdown;
  };

  if (alloc.useLocalZeroTokenMerge) {
    return runLocalFallback();
  }

  // 통합 슬롯 후보 탐색 (지정 mergerSlot 우선, 불가 시 다른 READY & 한도 이내 슬롯)
  const candidateIds = [
    job.mergerSlot,
    ...job.selectedSlots.filter((id) => id !== job.mergerSlot),
  ];
  const eligibleMergerIds = candidateIds.filter((id) => {
    const slot = gridStore.getSlot(id);
    const rt = gridStore.getRuntime(id);
    return (
      slot.enabled &&
      rt.state === 'READY' &&
      gridStore.computeHourlySent(id) < slot.hourlyCap
    );
  });

  if (eligibleMergerIds.length === 0) {
    return runLocalFallback('사용 가능한 READY 통합 슬롯 없음');
  }

  let resultsForMerge = rawResults;
  if (alloc.useLocalMergePrecompress) {
    const pre = precompressResultsForMerge(rawResults, alloc.mergeEntryMaxChars);
    resultsForMerge = pre.results.map((r, i) => ({ ...rawResults[i], output: r.output }));
    tracker.dedupedLines += pre.dedupedLines;
  }

  const basePrompt = alloc.useCompactPrompts
    ? buildCompactMergerPrompt({
        goalAnchor: compressGoalAnchor(job.goal, alloc.goalAnchorMaxChars),
        results: resultsForMerge,
        maxChars: Math.round(alloc.mergerMaxOutputTokens * 2.1),
      })
    : buildMergerPrompt({
        goal: job.goal,
        results: resultsForMerge,
      });
  const mergerPrompt = params.extraPromptSuffix
    ? `${basePrompt}\n\n${params.extraPromptSuffix}`
    : basePrompt;

  let lastErrMsg = '';
  for (const mergerId of eligibleMergerIds.slice(0, 2)) {
    if (signal.aborted) {
      throw new Error('사용자에 의해 작업이 취소되었습니다.');
    }
    try {
      const merged = await executeOnSlot({
        jobId: job.id,
        taskId: params.taskId,
        slot: gridStore.getSlot(mergerId),
        prompt: mergerPrompt,
        systemInstruction: alloc.useCompactPrompts
          ? (params.compactSystemInstruction ??
            '다중 AI 통합기. 중복 제거 후 핵심 구조화 한국어 보고서만 작성.')
          : (params.standardSystemInstruction ??
            '당신은 다중 AI 산출물 최종 통합기입니다. 중복을 제거하고 모순은 [충돌], 누락은 [누락]으로 표기하여 완성된 한국어 보고서를 작성하세요.'),
        engine: job.engine,
        roleKind: 'merger',
        goal: job.goal,
        title: params.title,
        preferredModel: alloc.preferredMergerModel,
        maxOutputTokens: alloc.mergerMaxOutputTokens,
        tracker,
        signal,
      });
      job.totalTokens = (job.totalTokens ?? 0) + merged.tokens;
      return merged.text;
    } catch (err) {
      if (signal.aborted) throw err;
      lastErrMsg = err instanceof Error ? err.message : String(err);
    }
  }

  return runLocalFallback(lastErrMsg || '통합 호출 실패');
}

async function runPipelineMode(
  job: JobRecord,
  tracker: JobTokenTracker,
  signal: AbortSignal
): Promise<void> {
  const alloc = tracker.allocation;
  job.status = 'RUNNING';
  const chain = job.selectedSlots.filter((id) => gridStore.getRuntime(id).state === 'READY');
  if (chain.length === 0) {
    throw new Error('파이프라인을 실행할 READY 슬롯이 없습니다.');
  }

  job.tasks = chain.map((slotId, idx) => ({
    jobId: job.id,
    id: `P${idx + 1}`,
    title: `단계 ${idx + 1} · 슬롯 ${slotId} (${gridStore.getSites()[gridStore.getSlot(slotId).siteId]?.name ?? ''})`,
    instruction: idx === 0 ? job.goal : `이전 단계(P${idx}) 산출물을 보완·심화·정교화하라.`,
    skills: gridStore.getSlot(slotId).skills,
    dependsOn: idx === 0 ? [] : [`P${idx}`],
    assignedSlot: slotId,
    dispatchScore: 1,
    status: idx === 0 ? 'READY' : 'WAITING',
    attempts: 0,
    failedSlots: [],
    startedAt: null,
    endedAt: null,
    output: null,
    error: null,
    roleTag: `Stage ${idx + 1}`,
  }));
  gridStore.upsertJob(job);

  let prevOutput = '';
  for (const task of job.tasks) {
    if (signal.aborted) break;
    const slot = gridStore.getSlot(task.assignedSlot!);
    task.status = 'RUNNING';
    task.attempts = 1;
    task.startedAt = Date.now();
    gridStore.upsertJob(job);

    const compressedPrev =
      alloc.useCompactPrompts && prevOutput
        ? extractCompactHighlights(prevOutput, alloc.depSliceMaxChars).compressed
        : prevOutput;

    const prompt = alloc.useCompactPrompts
      ? buildCompactWorkerPrompt({
          id: task.id,
          title: task.title,
          goalAnchor: compressGoalAnchor(job.goal, alloc.goalAnchorMaxChars),
          depsText: compressedPrev,
          instruction: task.instruction,
          maxChars: alloc.workerMaxChars,
          roleLabel: AGENT_ROLE_META[slot.role]?.label,
        })
      : buildWorkerPrompt({
          id: task.id,
          total: job.tasks.length,
          title: task.title,
          goal: job.goal,
          depsText: prevOutput,
          instruction: task.instruction,
          output: 'markdown',
          maxChars: 2800,
        });

    const res = await executeOnSlot({
      jobId: job.id,
      taskId: task.id,
      slot,
      prompt,
      systemInstruction: alloc.useCompactPrompts
        ? '순차 파이프라인 AI. 이전 단계 핵심을 보완해 간결히 출력.'
        : '당신은 순차 파이프라인 담당 AI입니다. 선행 산출물을 계승하여 품질을 한 단계 끌어올리세요.',
      engine: job.engine,
      roleKind: 'worker',
      goal: job.goal,
      title: task.title,
      preferredModel: alloc.preferredWorkerModel,
      maxOutputTokens: alloc.workerMaxOutputTokens,
      tracker,
      signal,
    });

    task.status = 'DONE';
    task.output = res.text;
    task.tokensUsed = res.tokens;
    task.endedAt = Date.now();
    prevOutput = res.text;
    job.totalTokens = (job.totalTokens ?? 0) + res.tokens;
    gridStore.upsertJob(job);
  }

  job.finalOutput = prevOutput;
}

async function runDebateMode(
  job: JobRecord,
  pinnedRoles: Partial<Record<'A' | 'B' | 'C' | 'D' | 'E', number>>,
  injectRejection: boolean,
  tracker: JobTokenTracker,
  signal: AbortSignal
): Promise<void> {
  const alloc = tracker.allocation;
  const config = gridStore.getConfig();
  job.status = 'RUNNING';

  const readyPool = job.selectedSlots.filter((id) => gridStore.getRuntime(id).state === 'READY');
  if (readyPool.length < 4) {
    throw new Error('토론(A~E) 모드는 같은 슬롯 중복 없이 역할을 배정하기 위해 최소 4개의 READY 슬롯이 필요합니다.');
  }

  // 명세 4.1: 같은 슬롯이 두 역할을 맡지 않도록 A, B, C, D 배정(사용자 고정 우선)
  const used = new Set<number>();
  const roleSkills: Record<'A' | 'B' | 'C' | 'D', string[]> = {
    A: ['planning', 'writing', 'architecture'],
    B: ['review', 'qa'],
    C: ['planning', 'analysis', 'architecture'],
    D: ['qa', 'review', 'coding'],
  };

  const assigned: Record<'A' | 'B' | 'C' | 'D', number> = { A: 0, B: 0, C: 0, D: 0 };
  for (const role of ['A', 'B', 'C', 'D'] as const) {
    const pinned = pinnedRoles[role];
    if (pinned && readyPool.includes(pinned) && !used.has(pinned)) {
      assigned[role] = pinned;
      used.add(pinned);
      continue;
    }
    const candidates = readyPool
      .filter((id) => !used.has(id))
      .map((id) => ({
        slot: gridStore.getSlot(id),
        runtime: gridStore.getRuntime(id),
        stats: gridStore.getStats(id),
      }));
    const pick = selectBestSlot(candidates, { id: role, skills: roleSkills[role] }, config.dispatchWeights);
    if (!pick.selected) {
      throw new Error(`토론 역할 ${role}에 배정할 수 있는 슬롯이 부족합니다.`);
    }
    assigned[role] = pick.selected.slotId;
    used.add(pick.selected.slotId);
  }

  const runStageTask = async (
    taskId: string,
    roleTag: string,
    stage: 'A' | 'B' | 'C' | 'D' | 'E',
    slotId: number,
    prompt: string,
    round: number
  ): Promise<string> => {
    const t: TaskRecord = {
      jobId: job.id,
      id: taskId,
      title: `${roleTag} (라운드 ${round})`,
      instruction: prompt.slice(0, 140),
      skills: [],
      dependsOn: [],
      assignedSlot: slotId,
      dispatchScore: 1,
      status: 'RUNNING',
      attempts: 1,
      failedSlots: [],
      startedAt: Date.now(),
      endedAt: null,
      output: null,
      error: null,
      roleTag,
    };
    job.tasks.push(t);
    gridStore.upsertJob(job);

    const res = await executeOnSlot({
      jobId: job.id,
      taskId,
      slot: gridStore.getSlot(slotId),
      prompt,
      systemInstruction: alloc.useCompactPrompts
        ? `토론 ${roleTag}. 형식 엄수, 간결히.`
        : `당신은 5단계 교차검증 토론의 ${roleTag} 역할입니다. 계약된 출력 형식을 엄격히 준수하세요.`,
      engine: job.engine,
      roleKind: 'debate',
      goal: job.goal,
      title: t.title,
      debateStage: stage,
      debateRound: round,
      injectRejection,
      preferredModel: alloc.preferredWorkerModel,
      maxOutputTokens: alloc.debateMaxOutputTokens,
      tracker,
      signal,
    });
    t.status = 'DONE';
    t.output = res.text;
    t.tokensUsed = res.tokens;
    t.endedAt = Date.now();
    job.totalTokens = (job.totalTokens ?? 0) + res.tokens;
    gridStore.upsertJob(job);
    return res.text;
  };

  // A 작성 (1회)
  const draftA = await runStageTask(
    'D-A',
    'A 작성',
    'A',
    assigned.A,
    buildDebateStagePrompt('A', { goal: job.goal }),
    1
  );

  let rejectionFeedback = '';
  let latestVerdictC = '';
  let latestIssues = '';
  let unanimous = false;

  for (let round = 1; round <= config.debateMaxRounds; round++) {
    if (signal.aborted) break;
    job.debateRounds = round;

    const critiqueB = await runStageTask(
      `D-B-R${round}`,
      'B 반박',
      'B',
      assigned.B,
      buildDebateStagePrompt('B', { goal: job.goal, draftA, rejectionFeedback }),
      round
    );

    latestVerdictC = await runStageTask(
      `D-C-R${round}`,
      'C 판정',
      'C',
      assigned.C,
      buildDebateStagePrompt('C', { goal: job.goal, draftA, critiqueB }),
      round
    );

    const reverseD = await runStageTask(
      `D-D-R${round}`,
      'D 역검증',
      'D',
      assigned.D,
      buildDebateStagePrompt('D', { goal: job.goal, verdictC: latestVerdictC }),
      round
    );

    // E 전원 서명: 참여 슬롯(A, B, C, D) 전원 병렬 검토
    const signResults = await Promise.all(
      (['A', 'B', 'C', 'D'] as const).map(async (memberRole) => {
        const sid = assigned[memberRole];
        const out = await runStageTask(
          `D-E${memberRole}-R${round}`,
          `E 서명(${memberRole})`,
          'E',
          sid,
          buildDebateStagePrompt('E', {
            goal: job.goal,
            verdictC: latestVerdictC,
            reverseCheckD: reverseD,
          }),
          round
        );
        return { memberRole, slotId: sid, out };
      })
    );

    const dHasIssue = !reverseD.trim().startsWith('이상없음');
    const rejections = signResults.filter((s) => s.out.includes('거부'));

    if (!dHasIssue && rejections.length === 0) {
      unanimous = true;
      break;
    }

    latestIssues = [
      dHasIssue ? `[D 역검증 지적]\n${reverseD}` : '',
      ...rejections.map((r) => `[E 서명 거부 - 슬롯 ${r.slotId}] ${r.out}`),
    ]
      .filter(Boolean)
      .join('\n');
    rejectionFeedback = latestIssues;
  }

  job.finalOutput = unanimous
    ? `${latestVerdictC}\n\n---\n**토론(A~E) 합의 결과**: 라운드 ${job.debateRounds}에서 참여 슬롯 전원 서명 통과`
    : `${latestVerdictC}\n\n---\n**미해결 쟁점 보고 (최대 ${config.debateMaxRounds}회 도달)**:\n${latestIssues}`;
}

async function runEnsembleMode(
  job: JobRecord,
  tracker: JobTokenTracker,
  signal: AbortSignal
): Promise<void> {
  await runBroadcastMode(job, tracker, signal);
  if (signal.aborted) return;

  job.status = 'MERGING';
  gridStore.upsertJob(job);

  const rawMergeInputs = job.tasks.map((t) => {
    const slotObj = t.assignedSlot ? gridStore.getSlot(t.assignedSlot) : null;
    return {
      taskId: t.id,
      title: t.title,
      slotId: t.assignedSlot,
      roleLabel: slotObj ? AGENT_ROLE_META[slotObj.role]?.label : undefined,
      siteId: slotObj?.siteId ?? 'unknown',
      failed: t.status !== 'DONE' || !t.output,
      output: t.output ?? `[누락: ${t.id}]`,
    };
  });

  job.finalOutput = await runMergerWithFallback({
    job,
    tracker,
    rawResults: rawMergeInputs,
    taskId: 'ENSEMBLE-MERGE',
    title: '앙상블 채택 및 병합',
    extraPromptSuffix:
      '추가 지시: 여러 AI의 독립 답변 중 가장 정확하고 근거가 탄탄한 항목을 채택해 최종 정답을 병합하라.',
    compactSystemInstruction: '앙상블 최종 판정 AI. 최고 근거 항목만 채택해 간결 통합.',
    standardSystemInstruction:
      '당신은 앙상블 최종 판정 슬롯입니다. 다중 모델의 독립 응답을 교차 검증해 가장 신뢰도 높은 통합 해답을 제시하세요.',
    signal,
  });
}
