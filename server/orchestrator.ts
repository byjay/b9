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
} from '../src/core/types';
import { ALL_SKILL_TAGS } from '../src/core/types';
import { AGENT_ROLE_META, PRIMARY_TEAM_ROLES, summarizeSlotRoles } from '../src/core/roles';
import {
  buildDebateStagePrompt,
  buildMergerPrompt,
  buildPlannerPrompt,
  buildWorkerPrompt,
} from '../src/core/prompts';
import { parseAndValidatePlan } from '../src/core/planner';
import { selectBestSlot } from '../src/core/dispatcher';
import { evaluateCompletion, stripEndMarker } from '../src/core/completion';
import { gridStore } from './store';

const runningControllers = new Map<string, AbortController>();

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
  signal: AbortSignal;
}): Promise<{ text: string; tokens: number }> {
  if (params.signal.aborted) {
    throw new Error('사용자에 의해 작업이 취소되었습니다.');
  }
  const ai = getGeminiClient();
  const interaction = await ai.interactions.create({
    model: 'gemini-4-hydrogen',
    input: params.prompt,
    system_instruction: params.systemInstruction,
    generation_config: { thinking_level: 'low' },
    store: false,
  });

  if (params.signal.aborted) {
    throw new Error('사용자에 의해 작업이 취소되었습니다.');
  }

  const text = (interaction.output_text ?? '').trim();
  if (!text) {
    throw new Error('Gemini API가 빈 응답을 반환했습니다.');
  }
  const estimatedTokens = Math.ceil((params.prompt.length + text.length) / 3.2);
  return { text, tokens: estimatedTokens };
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
    const activeSlots = gridStore.getSlots().filter((s) => s.enabled);
    const counts = summarizeSlotRoles(activeSlots);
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
    return {
      text: `# 통합 최종 결과 보고서\n\n> 목표: ${params.goal}\n> 통합 슬롯: 슬롯 ${params.slot.id} (${params.siteName} · ${params.slot.label || '기본'})\n\n## 1. 핵심 요약\n각 전문 슬롯이 병렬로 산출한 분석·아키텍처·검증·실행 로드맵 결과를 중복 제거 후 하나로 통합했습니다.\n\n## 2. 영역별 통합 결론\n- **문제 정의 및 범위**: 제약 조건과 성공 지표를 명확히 확정하고 단계별 산출물 기준을 통일했습니다.\n- **근거 및 리서치**: 최신 시장·기술 기준과 잠재 리스크를 교차 확인하여 근거 없는 추정을 배제했습니다.\n- **설계 및 실행 방안**: 모듈 단위 병렬 실행과 실패 시 자동 재배정 체계를 적용해 운영 탄력성을 확보했습니다.\n- **품질·리스크 대응**: 엣지케이스 체크리스트와 한도·차단 감지 가드레일을 사전 반영했습니다.\n\n## 3. 후속 실행 체크리스트\n1. 각 슬롯 브라우저의 독립 프로필 로그인 상태 확인\n2. 대상 사이트 어댑터 셀렉터 보정 및 완료 판정 검증\n3. 최종 산출물 Markdown 저장 및 팀 공유\n<<END:MERGE>>`,
      tokens: 0,
    };
  }

  // worker / broadcast / pipeline / ensemble
  const roleLabel = AGENT_ROLE_META[params.slot.role]?.label ?? '개발';
  const accountTag = params.slot.accountId ? ` · 계정: ${params.slot.accountId}` : '';
  const label = params.slot.label ? ` (${params.slot.label})` : '';
  return {
    text: `**${params.title ?? params.taskId}** — 슬롯 ${params.slot.id} [${roleLabel}] · ${params.siteName}${label}${accountTag}\n\n- **담당 역할 분석 (${roleLabel})**: "${params.goal}" 목표 중 ${roleLabel} 담당 영역(${params.slot.skills.join(', ') || 'general'}) 관점에서 실행 가능한 구체안을 도출했습니다.\n- **세부 산출물**:\n  1. 입력 조건과 선행 작업 산출물을 기준으로 중복 없는 핵심 요건을 정리했습니다.\n  2. 현장 적용 시 발생 가능한 병목(응답 지연·세션 만료·한도 초과)에 대한 대응 기준을 포함했습니다.\n  3. 후속 통합 및 교차 감리 단계에서 즉시 결합할 수 있도록 구조화된 Markdown 형식으로 결과를 정리했습니다.\n<<END:${params.taskId}>>`,
    tokens: 0,
  };
}

/** 단일 슬롯에 프롬프트를 전송하고 상태머신·완료판정·통계학습을 실행한다. */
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
  signal: AbortSignal;
}): Promise<{ text: string; tokens: number; elapsedMs: number }> {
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

    const rawResult =
      params.engine === 'gemini'
        ? await callGeminiInteraction({
            prompt: params.prompt,
            systemInstruction: params.systemInstruction,
            signal: params.signal,
          })
        : await callMockAdapter({
            slot: params.slot,
            siteName,
            taskId: params.taskId,
            roleKind: params.roleKind,
            goal: params.goal,
            title: params.title,
            debateStage: params.debateStage,
            debateRound: params.debateRound,
            injectRejection: params.injectRejection,
            signal: params.signal,
          });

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
      lastResponseText: rawResult.text,
      stopButtonDisappeared: true,
      sendButtonReenabled: true,
      stableDurationMs: site?.stableMs ?? 2500,
      elapsedMs,
      stableMs: site?.stableMs ?? 2500,
      hardTimeoutMs: site?.hardTimeoutMs ?? 300000,
    });

    const cleanedText = stripEndMarker(rawResult.text, markerId);
    if (!cleanedText) {
      throw new Error('추출된 응답이 비어 있습니다.');
    }

    gridStore.recordSlotOutcome(params.slot.id, { success: true, latencyMs: elapsedMs });
    if (rawResult.tokens > 0) {
      gridStore.addEvent({
        slotId: params.slot.id,
        jobId: params.jobId,
        taskId: params.taskId,
        level: 'info',
        type: 'api:tokens',
        message: `슬롯 ${params.slot.id} API 토큰 사용: ${rawResult.tokens}`,
        payload: { tokens: rawResult.tokens },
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

    gridStore.setPaneState(params.slot.id, 'READY', `${params.taskId} 완료`, {
      currentTaskId: null,
      currentTaskTitle: null,
      startedAt: null,
      lastUsedAt: Date.now(),
      activeTasks: Math.max(0, gridStore.getRuntime(params.slot.id).activeTasks - 1),
      lastOutputPreview: cleanedText.slice(0, 260),
    });

    return { text: cleanedText, tokens: rawResult.tokens, elapsedMs };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    gridStore.recordSlotOutcome(params.slot.id, { success: false });
    gridStore.addEvent({
      slotId: params.slot.id,
      jobId: params.jobId,
      taskId: params.taskId,
      level: 'error',
      type: 'task:fail',
      message: `슬롯 ${params.slot.id} ${params.taskId} 실패: ${errMsg}`,
    });

    const latestRt = gridStore.getRuntime(params.slot.id);
    if (latestRt.state === 'SENDING' || latestRt.state === 'GENERATING' || latestRt.state === 'EXTRACTING') {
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

    throw err;
  }
}

export interface StartJobInput {
  mode: OrchestrationMode;
  goal: string;
  engine: 'gemini' | 'mock';
  slots?: number[];
  commanderSlot?: number;
  mergerSlot?: number | null;
  debateRoles?: Partial<Record<'A' | 'B' | 'C' | 'D' | 'E', number>>;
  injectDebateRejection?: boolean;
}

/** 새로운 오케스트레이션 Job을 생성하고 비동기로 실행을 시작한다. */
export function startOrchestrationJob(input: StartJobInput): JobRecord {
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
    throw new Error('실행 가능한 활성 슬롯이 하나도 없습니다.');
  }

  // 명세 9 가드레일: 약관 동의(tosAccepted) 전에는 웹 모드 슬롯 자동 전송 차단
  const hasWebSlot = selectedIds.some((id) => gridStore.getSlot(id).mode === 'web');
  if (hasWebSlot && !config.tosAccepted && input.engine !== 'mock') {
    throw new Error(
      '약관 및 계정 제재 위험 고지에 동의(tosAccepted)하기 전에는 웹 모드 자동 전송을 실행할 수 없습니다. 상단 안내에서 동의하거나 API 모드/Mock 테스트를 사용하세요.'
    );
  }

  const commanderSlot = input.commanderSlot ?? config.commanderSlot;
  const mergerSlot = input.mergerSlot ?? config.mergerSlot ?? commanderSlot;

  const jobId = `job_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const job: JobRecord = {
    id: jobId,
    createdAt: Date.now(),
    completedAt: null,
    mode: input.mode,
    goal: input.goal.trim(),
    status: 'QUEUED',
    engine: input.engine,
    commanderSlot,
    mergerSlot,
    selectedSlots: selectedIds,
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
    runningControllers.delete(jobId);
  });

  return job;
}

/** 진행 중인 Job을 즉시 취소하고 점유 슬롯을 READY 상태로 복귀시킨다. */
export function cancelOrchestrationJob(jobId: string): JobRecord {
  const job = gridStore.getJob(jobId);
  if (!job) throw new Error(`존재하지 않는 작업 ID입니다: ${jobId}`);
  const ctrl = runningControllers.get(jobId);
  if (ctrl) {
    ctrl.abort();
  }
  job.status = 'CANCELED';
  job.completedAt = Date.now();
  job.error = '사용자가 작업을 취소했습니다.';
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
  try {
    if (job.mode === 'broadcast') {
      await runBroadcastMode(job, signal);
    } else if (job.mode === 'split') {
      await runSplitMode(job, signal);
    } else if (job.mode === 'pipeline') {
      await runPipelineMode(job, signal);
    } else if (job.mode === 'debate') {
      await runDebateMode(job, input.debateRoles ?? {}, Boolean(input.injectDebateRejection), signal);
    } else if (job.mode === 'ensemble') {
      await runEnsembleMode(job, signal);
    }

    if (signal.aborted) {
      job.status = 'CANCELED';
    } else if (job.status !== 'FAILED') {
      job.status = 'DONE';
    }
    job.completedAt = Date.now();
    gridStore.upsertJob(job);
  } catch (err) {
    if (signal.aborted) {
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

async function runBroadcastMode(job: JobRecord, signal: AbortSignal): Promise<void> {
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

  await Promise.all(
    job.tasks.map(async (task) => {
      const slot = gridStore.getSlot(task.assignedSlot!);
      const site = gridStore.getSites()[slot.siteId];
      const prompt = buildWorkerPrompt({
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
          systemInstruction: `당신은 ${site?.name ?? slot.siteId} 슬롯(${slot.label || slot.id}) 담당 AI입니다. 간결하고 구체적인 한국어 Markdown으로 답변하세요.`,
          engine: job.engine,
          roleKind: 'worker',
          goal: job.goal,
          title: task.title,
          signal,
        });
        task.status = 'DONE';
        task.output = res.text;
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

async function runSplitMode(job: JobRecord, signal: AbortSignal): Promise<void> {
  const config = gridStore.getConfig();
  const commander = gridStore.getSlot(job.commanderSlot);
  job.status = 'PLANNING';
  gridStore.upsertJob(job);

  // 1) 분해 프롬프트(5.1) 실행 + Zod 검증 + 실패 시 1회 재요청 → 재실패 시 브로드캐스트 강등(명세 4.3)
  const roleCounts = summarizeSlotRoles(
    gridStore.getSlots().filter((s) => job.selectedSlots.includes(s.id))
  );
  const roleRoster = PRIMARY_TEAM_ROLES.filter((r) => roleCounts[r] > 0)
    .map((r) => `${AGENT_ROLE_META[r].label} ${roleCounts[r]}명`)
    .join(', ');

  const plannerPrompt = buildPlannerPrompt({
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
        : `${plannerPrompt}\n\n이전 출력 오류: ${lastPlanError}. 설명 없이 유효한 JSON 하나만 다시 출력하라.`;

    const planRes = await executeOnSlot({
      jobId: job.id,
      taskId: `PLAN-${attempt}`,
      slot: commander,
      prompt: promptToSend,
      systemInstruction:
        '당신은 엄격한 JSON 작업 분해기입니다. 마크다운 설명 없이 스키마에 맞는 단일 JSON만 출력하세요.',
      engine: job.engine,
      roleKind: 'planner',
      goal: job.goal,
      title: '작업 분해 계획 수립',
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
    await runBroadcastMode(job, signal);
    return;
  }

  // 2) Task DAG 생성
  const subtasks: SubtaskSpec[] = parsed.subtasks;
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

  // 3) Kahn 웨이브 순서대로 병렬 배정 및 실행 (실패 시 다음 최고점 슬롯 재배정 최대 retryMax회)
  for (const wave of parsed.waves) {
    if (signal.aborted) break;

    const usedInWave = new Set<number>();

    await Promise.all(
      wave.map(async (sub) => {
        const task = taskById.get(sub.id)!;

        // 선행 작업 결과를 {{deps}}로 조합
        const depsText = task.dependsOn
          .map((depId) => {
            const dep = taskById.get(depId);
            if (!dep) return '';
            if (dep.status !== 'DONE') return `### ${dep.id} ${dep.title}\n[누락: ${dep.id} — ${dep.error ?? '선행 실패'}]`;
            return `### ${dep.id} ${dep.title}\n${dep.output ?? ''}`;
          })
          .filter(Boolean)
          .join('\n\n');

        while (task.attempts < maxAttempts && !signal.aborted) {
          const candidates = job.selectedSlots.map((id) => ({
            slot: gridStore.getSlot(id),
            runtime: {
              ...gridStore.getRuntime(id),
              hourlyUsed: gridStore.computeHourlySent(id),
            },
            stats: gridStore.getStats(id),
          }));

          // 같은 웨이브 내 슬롯 쏠림 방지를 위해 미사용 슬롯을 우선 시도, 없으면 전체 후보 사용
          const preferredCandidates = candidates.filter((c) => !usedInWave.has(c.slot.id));
          const pickFirst = selectBestSlot(
            preferredCandidates.length > 0 ? preferredCandidates : candidates,
            { id: task.id, skills: task.skills, failedSlots: task.failedSlots },
            config.dispatchWeights
          );
          const selected =
            pickFirst.selected ??
            selectBestSlot(
              candidates,
              { id: task.id, skills: task.skills, failedSlots: task.failedSlots },
              config.dispatchWeights
            ).selected;

          if (!selected) {
            task.status = 'FAILED';
            task.error = '배정 가능한 READY 슬롯이 없습니다(상태/한도/실패 제외).';
            task.endedAt = Date.now();
            gridStore.upsertJob(job);
            return;
          }

          usedInWave.add(selected.slotId);
          task.assignedSlot = selected.slotId;
          task.dispatchScore = selected.score;
          task.attempts += 1;
          task.status = 'RUNNING';
          task.startedAt = Date.now();
          gridStore.upsertJob(job);

          const slot = gridStore.getSlot(selected.slotId);
          const site = gridStore.getSites()[slot.siteId];
          const workerPrompt = buildWorkerPrompt({
            id: task.id,
            total: subtasks.length,
            title: task.title,
            goal: job.goal,
            depsText,
            instruction: task.instruction,
            output: sub.output,
            maxChars: sub.max_chars,
          });

          try {
            const res = await executeOnSlot({
              jobId: job.id,
              taskId: task.id,
              slot,
              prompt: workerPrompt,
              systemInstruction: `당신은 ${site?.name ?? slot.siteId} 슬롯 담당 전문 AI입니다. 요청된 형식과 분량 내로 정확하고 실용적인 한국어 결과물만 작성하세요.`,
              engine: job.engine,
              roleKind: 'worker',
              goal: job.goal,
              title: task.title,
              signal,
            });
            task.status = 'DONE';
            task.output = res.text;
            task.error = null;
            task.endedAt = Date.now();
            job.totalTokens = (job.totalTokens ?? 0) + res.tokens;
            gridStore.upsertJob(job);
            return;
          } catch (err) {
            task.failedSlots.push(selected.slotId);
            task.error = err instanceof Error ? err.message : String(err);
            usedInWave.delete(selected.slotId);
            if (task.attempts >= maxAttempts) {
              task.status = 'FAILED';
              task.endedAt = Date.now();
            }
            gridStore.upsertJob(job);
          }
        }
      })
    );
  }

  if (signal.aborted) return;

  // 4) 통합 단계 (5.3 통합기 프롬프트)
  job.status = 'MERGING';
  gridStore.upsertJob(job);

  const mergerSlotObj = gridStore.getSlot(job.mergerSlot);
  const resultsForMerge = job.tasks.map((t) => {
    const slotSiteId = t.assignedSlot ? gridStore.getSlot(t.assignedSlot).siteId : 'unassigned';
    return {
      taskId: t.id,
      title: t.title,
      slotId: t.assignedSlot,
      siteId: slotSiteId,
      output:
        t.status === 'DONE' && t.output
          ? t.output
          : `[누락: ${t.id} — ${t.error ?? '실행 실패'}]`,
    };
  });

  const mergerPrompt = buildMergerPrompt({
    goal: job.goal,
    results: resultsForMerge,
  });

  const merged = await executeOnSlot({
    jobId: job.id,
    taskId: 'MERGE',
    slot: mergerSlotObj,
    prompt: mergerPrompt,
    systemInstruction:
      '당신은 다중 AI 산출물 최종 통합기입니다. 중복을 제거하고 모순은 [충돌], 누락은 [누락]으로 표기하여 완성된 한국어 보고서를 작성하세요.',
    engine: job.engine,
    roleKind: 'merger',
    goal: job.goal,
    title: '최종 통합 보고서 작성',
    signal,
  });

  job.totalTokens = (job.totalTokens ?? 0) + merged.tokens;
  job.finalOutput = merged.text;
}

async function runPipelineMode(job: JobRecord, signal: AbortSignal): Promise<void> {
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

    const prompt = buildWorkerPrompt({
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
      systemInstruction: '당신은 순차 파이프라인 담당 AI입니다. 선행 산출물을 계승하여 품질을 한 단계 끌어올리세요.',
      engine: job.engine,
      roleKind: 'worker',
      goal: job.goal,
      title: task.title,
      signal,
    });

    task.status = 'DONE';
    task.output = res.text;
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
  signal: AbortSignal
): Promise<void> {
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
      systemInstruction: `당신은 5단계 교차검증 토론의 ${roleTag} 역할입니다. 계약된 출력 형식을 엄격히 준수하세요.`,
      engine: job.engine,
      roleKind: 'debate',
      goal: job.goal,
      title: t.title,
      debateStage: stage,
      debateRound: round,
      injectRejection,
      signal,
    });
    t.status = 'DONE';
    t.output = res.text;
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

async function runEnsembleMode(job: JobRecord, signal: AbortSignal): Promise<void> {
  await runBroadcastMode(job, signal);
  if (signal.aborted) return;

  job.status = 'MERGING';
  gridStore.upsertJob(job);

  const judgeSlot = gridStore.getSlot(job.mergerSlot);
  const mergePrompt = buildMergerPrompt({
    goal: job.goal,
    results: job.tasks.map((t) => ({
      taskId: t.id,
      title: t.title,
      slotId: t.assignedSlot,
      siteId: t.assignedSlot ? gridStore.getSlot(t.assignedSlot).siteId : 'unknown',
      output: t.output ?? `[누락: ${t.id}]`,
    })),
  });

  const verdict = await executeOnSlot({
    jobId: job.id,
    taskId: 'ENSEMBLE-MERGE',
    slot: judgeSlot,
    prompt: `${mergePrompt}\n\n추가 지시: 여러 AI의 독립 답변 중 가장 정확하고 근거가 탄탄한 항목을 채택해 최종 정답을 병합하라.`,
    systemInstruction: '당신은 앙상블 최종 판정 슬롯입니다. 다중 모델의 독립 응답을 교차 검증해 가장 신뢰도 높은 통합 해답을 제시하세요.',
    engine: job.engine,
    roleKind: 'merger',
    goal: job.goal,
    title: '앙상블 채택 및 병합',
    signal,
  });

  job.totalTokens = (job.totalTokens ?? 0) + verdict.tokens;
  job.finalOutput = verdict.text;
}
