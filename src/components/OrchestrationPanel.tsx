import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Play,
  SlidersHorizontal,
  Square,
  ThumbsDown,
  ThumbsUp,
} from 'lucide-react';
import type {
  AppConfig,
  JobRecord,
  OrchestrationMode,
  SiteAdapterConfig,
  SlotConfig,
  SlotRuntime,
  TokenEfficiencyMode,
} from '../core/types';
import { AGENT_ROLE_META } from '../core/roles';
import { computeTokenBudgetAllocation, TOKEN_EFFICIENCY_META } from '../core/tokenBudget';
import { SafeMarkdownView } from './SafeMarkdownView';

interface OrchestrationPanelProps {
  config: AppConfig;
  slots: SlotConfig[];
  runtimes: Record<number, SlotRuntime>;
  sites: Record<string, SiteAdapterConfig>;
  activeJob: JobRecord | null;
  onStartJob: (payload: {
    mode: OrchestrationMode;
    goal: string;
    engine: 'gemini' | 'mock';
    tokenMode: TokenEfficiencyMode;
    slots: number[];
    commanderSlot: number;
    mergerSlot: number;
    debateRoles?: Partial<Record<'A' | 'B' | 'C' | 'D' | 'E', number>>;
    injectDebateRejection?: boolean;
  }) => Promise<void>;
  onCancelJob: (jobId: string) => Promise<void>;
  onFeedback: (jobId: string, taskId: string, good: boolean) => Promise<void>;
  onEnableAllSlots?: () => Promise<void>;
}

const MODE_OPTIONS: Array<{ id: OrchestrationMode; label: string; desc: string }> = [
  { id: 'split', label: '자동 분배', desc: '할 일을 알아서 쪼개서 각 AI에게 맡긴 뒤 하나로 합칩니다.' },
  { id: 'broadcast', label: '동시 비교', desc: '같은 질문을 모든 AI에게 동시에 물어보고 답변을 비교합니다.' },
  { id: 'pipeline', label: '순차 다듬기', desc: '초안 작성 → 보완 → 최종 교정 순서로 AI들이 이어받습니다.' },
  { id: 'debate', label: '토론 검증', desc: '초안·반박·판정·검증 역할로 나눠 꼼꼼하게 검증합니다.' },
  { id: 'ensemble', label: '최선안 선택', desc: '여러 AI의 답 중 가장 좋은 내용만 골라 정리합니다.' },
];

const QUICK_EXAMPLES: Array<{ label: string; prompt: string }> = [
  {
    label: '신규 서비스 출시 전략',
    prompt: '신규 B2B SaaS 출시를 위한 3개월 마케팅 전략, 경쟁사 비교, 개발 일정과 리스크 체크리스트를 만들어줘.',
  },
  {
    label: '장애 원인 분석 · 복구안',
    prompt: '웹 서비스 트래픽 급증 시 발생하는 장애 원인을 분석하고 무중단 복구 설계안을 정리해줘.',
  },
  {
    label: '한·영 기술 문서 요약',
    prompt: '글로벌 고객을 위한 한국어·영어 제품 소개서와 자주 묻는 질문(FAQ) 초안을 작성해줘.',
  },
];

export const OrchestrationPanel: React.FC<OrchestrationPanelProps> = ({
  config,
  slots,
  runtimes,
  sites,
  activeJob,
  onStartJob,
  onCancelJob,
  onFeedback,
  onEnableAllSlots,
}) => {
  const [goal, setGoal] = useState('');
  const [mode, setMode] = useState<OrchestrationMode>('split');
  const [engine, setEngine] = useState<'gemini' | 'mock'>('mock');
  const [tokenMode, setTokenMode] = useState<TokenEfficiencyMode>('eco_1_9');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [selectedSlots, setSelectedSlots] = useState<number[]>(() =>
    slots.filter((s) => s.enabled).map((s) => s.id)
  );
  const [customSelection, setCustomSelection] = useState(false);
  const [commanderSlot, setCommanderSlot] = useState<number>(config.commanderSlot);
  const [mergerSlot, setMergerSlot] = useState<number>(config.mergerSlot ?? config.commanderSlot);
  const [injectDebateRejection, setInjectDebateRejection] = useState(false);
  const [resultTab, setResultTab] = useState<'final' | 'tasks' | 'compare'>('final');
  const [resultCollapsed, setResultCollapsed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [enablingAll, setEnablingAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const goalInputRef = useRef<HTMLTextAreaElement>(null);
  const modeTabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const resultTabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  // config 변경 시 지휘/통합 슬롯 동기화
  useEffect(() => {
    setCommanderSlot(config.commanderSlot);
    setMergerSlot(config.mergerSlot ?? config.commanderSlot);
  }, [config.commanderSlot, config.mergerSlot]);

  // 사용자가 수동 선택하지 않았을 때는 켜져 있는 슬롯과 자동 동기화
  useEffect(() => {
    if (!customSelection) {
      setSelectedSlots(slots.filter((s) => s.enabled).map((s) => s.id));
    }
  }, [slots, customSelection]);

  const isRunning =
    activeJob?.status === 'QUEUED' ||
    activeJob?.status === 'PLANNING' ||
    activeJob?.status === 'RUNNING' ||
    activeJob?.status === 'MERGING';

  const activeTargetSlots = customSelection
    ? selectedSlots
    : slots.filter((s) => s.enabled).map((s) => s.id);

  const readyTargetSlots = activeTargetSlots.filter((id) => {
    const slot = slots.find((s) => s.id === id);
    const rt = runtimes[id];
    return slot?.enabled && (!rt || rt.state === 'READY');
  });

  const toggleSlot = (id: number) => {
    setCustomSelection(true);
    setSelectedSlots((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id].sort((a, b) => a - b)
    );
  };

  const handleEnableAll = async () => {
    if (!onEnableAllSlots) return;
    setEnablingAll(true);
    setError(null);
    try {
      await onEnableAllSlots();
      setCustomSelection(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '슬롯 활성화에 실패했습니다.');
    } finally {
      setEnablingAll(false);
    }
  };

  const executeJob = async () => {
    setError(null);
    const trimmed = goal.trim();
    if (!trimmed) {
      setError('먼저 AI들에게 맡길 내용을 입력해 주세요.');
      goalInputRef.current?.focus();
      return;
    }
    if (trimmed.length < 2) {
      setError('작업 내용은 최소 2자 이상 입력해 주세요.');
      goalInputRef.current?.focus();
      return;
    }
    if (trimmed.length > 10000) {
      setError('작업 내용은 최대 10,000자까지 입력할 수 있습니다.');
      goalInputRef.current?.focus();
      return;
    }
    if (activeTargetSlots.length === 0) {
      setError('켜져 있는 AI 슬롯이 없습니다. 아래에서 슬롯을 켜거나 "전체 슬롯 켜기"를 눌러 주세요.');
      return;
    }
    if (readyTargetSlots.length === 0) {
      setError('선택된 슬롯 중 실행 준비(READY) 상태가 없습니다. 꺼짐·일시정지·로그인 필요 상태를 확인해 주세요.');
      return;
    }
    if (mode === 'debate' && readyTargetSlots.length < 4) {
      setError(`토론 검증 방식은 최소 4개 준비 슬롯이 필요합니다. (현재 ${readyTargetSlots.length}개)`);
      return;
    }
    setSubmitting(true);
    setResultCollapsed(false);
    try {
      await onStartJob({
        mode,
        goal: trimmed,
        engine,
        tokenMode,
        slots: activeTargetSlots,
        commanderSlot,
        mergerSlot,
        injectDebateRejection: mode === 'debate' ? injectDebateRejection : undefined,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : '작업 실행 요청에 실패했습니다.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRun = async (e: React.FormEvent) => {
    e.preventDefault();
    await executeJob();
  };

  const handleCopyFinal = async () => {
    if (!activeJob?.finalOutput) return;
    try {
      await navigator.clipboard.writeText(activeJob.finalOutput);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setError('클립보드 복사가 차단되었습니다. 결과 텍스트를 직접 선택해 복사해 주세요.');
    }
  };

  const handleDownloadMd = () => {
    if (!activeJob?.finalOutput) return;
    const blob = new Blob([activeJob.finalOutput], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `multigrid9-${activeJob.id}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleModeTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % MODE_OPTIONS.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + MODE_OPTIONS.length) % MODE_OPTIONS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = MODE_OPTIONS.length - 1;
    if (nextIdx !== null) {
      e.preventDefault();
      setMode(MODE_OPTIONS[nextIdx].id);
      modeTabRefs.current[nextIdx]?.focus();
    }
  };

  const resultTabs: Array<{ id: 'final' | 'tasks' | 'compare'; label: string }> = [
    { id: 'final', label: '최종 통합 결과' },
    {
      id: 'tasks',
      label:
        activeJob?.mode === 'debate'
          ? `토론 단계 (${activeJob.tasks.length}단계)`
          : `하위작업 결과 (${activeJob?.tasks.length ?? 0}건)`,
    },
    { id: 'compare', label: '나란히 비교' },
  ];

  const handleResultTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % resultTabs.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + resultTabs.length) % resultTabs.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = resultTabs.length - 1;
    if (nextIdx !== null) {
      e.preventDefault();
      setResultTab(resultTabs[nextIdx].id);
      resultTabRefs.current[nextIdx]?.focus();
    }
  };

  const selectedModeMeta = MODE_OPTIONS.find((m) => m.id === mode)!;
  const activeJobModeLabel = activeJob
    ? (MODE_OPTIONS.find((m) => m.id === activeJob.mode)?.label ?? activeJob.mode)
    : '';
  const budgetPreview = computeTokenBudgetAllocation(tokenMode, activeTargetSlots.length || 9);

  return (
    <section className="space-y-4" aria-label="작업 입력 및 실행 결과">
      {/* 메인 프롬프트 커맨드 카드 */}
      <form
        onSubmit={handleRun}
        className="rounded-lg border border-slate-200 bg-white p-4 sm:p-5 dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="text-lg font-bold tracking-tight text-slate-900 dark:text-white">
              무엇을 맡길까요?
            </h2>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
              {selectedModeMeta.desc}
            </p>
          </div>

          {/* 심플 모드 탭 */}
          <div
            className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800"
            role="tablist"
            aria-label="작업 방식 선택"
          >
            {MODE_OPTIONS.map((opt, idx) => (
              <button
                key={opt.id}
                ref={(el) => {
                  modeTabRefs.current[idx] = el;
                }}
                id={`mode-tab-${opt.id}`}
                type="button"
                role="tab"
                tabIndex={mode === opt.id ? 0 : -1}
                aria-selected={mode === opt.id}
                onClick={() => setMode(opt.id)}
                onKeyDown={(e) => handleModeTabKeyDown(e, idx)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                  mode === opt.id
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* 한 줄/다중 줄 프롬프트 입력창 */}
        <div className="mt-3.5">
          <label htmlFor="job-goal-input" className="sr-only">
            AI에게 시킬 작업 내용
          </label>
          <textarea
            ref={goalInputRef}
            id="job-goal-input"
            rows={3}
            value={goal}
            onChange={(e) => {
              setGoal(e.target.value);
              if (error) setError(null);
            }}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (!submitting && !isRunning) {
                  void executeJob();
                }
              }
            }}
            placeholder="예: 신규 서비스 출시 전략을 시장조사, 경쟁사 비교, 개발 일정으로 나눠서 정리해줘... (Ctrl+Enter 실행)"
            className="block w-full rounded-lg border border-slate-300 bg-slate-50/70 px-3.5 py-2.5 text-sm leading-relaxed text-slate-900 placeholder:text-slate-500 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:bg-slate-950"
          />
        </div>

        {/* 1/9 토큰 절약 엔진 선택 바 */}
        <div
          className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-200/80 bg-emerald-50/60 px-3 py-2 text-xs dark:border-emerald-900/60 dark:bg-emerald-950/30"
          data-testid="token-efficiency-bar"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-emerald-900 dark:text-emerald-300">
              토큰 효율 엔진
            </span>
            <div
              className="inline-flex flex-wrap items-center gap-1 rounded-md bg-white/90 p-0.5 border border-emerald-200 dark:border-emerald-900 dark:bg-slate-900"
              role="group"
              aria-label="토큰 절약 모드 선택"
            >
              {(['eco_1_9', 'balanced', 'standard'] as const).map((tm) => (
                <button
                  key={tm}
                  type="button"
                  aria-pressed={tokenMode === tm}
                  onClick={() => setTokenMode(tm)}
                  className={`rounded px-2 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                    tokenMode === tm
                      ? 'bg-emerald-700 text-white'
                      : 'text-slate-700 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                  }`}
                >
                  {TOKEN_EFFICIENCY_META[tm].label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[11px] text-emerald-950 dark:text-emerald-200/90 tabular-nums">
            {activeTargetSlots.length === 0 ? (
              <span className="font-semibold text-amber-800 dark:text-amber-300">
                선택된 슬롯 없음 (0/9)
              </span>
            ) : (
              <>
                <span>
                  {mode === 'debate'
                    ? `단계당 상한 ${budgetPreview.debateMaxOutputTokens}tok`
                    : `슬롯당 상한 ${budgetPreview.workerMaxOutputTokens}tok`}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {budgetPreview.useLocalZeroTokenMerge
                    ? '1/N 샤딩·로컬0토큰통합·캐시 ON'
                    : budgetPreview.useCompactPrompts
                      ? '1/N 샤딩·로컬압축·캐시 ON'
                      : '전체 컨텍스트'}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {budgetPreview.preferredWorkerModel === 'gemini-3.5-flash-lite'
                    ? '경량 Flash-Lite'
                    : '표준 Hydrogen'}
                </span>
              </>
            )}
          </div>
        </div>

        {/* 빠른 예시 & 주요 실행 버튼 행 */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-slate-600 dark:text-slate-400">
            <span className="font-medium text-slate-700 dark:text-slate-300">빠른 예시:</span>
            {QUICK_EXAMPLES.map((ex, idx) => (
              <React.Fragment key={ex.label}>
                {idx > 0 && <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>}
                <button
                  type="button"
                  onClick={() => {
                    setGoal(ex.prompt);
                    setError(null);
                  }}
                  className="text-slate-700 underline-offset-2 hover:text-blue-700 hover:underline dark:text-slate-300 dark:hover:text-blue-400 whitespace-nowrap"
                >
                  {ex.label}
                </button>
              </React.Fragment>
            ))}
          </div>

          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:justify-end">
            <div
              className="inline-flex items-center rounded-md border border-slate-200 bg-slate-100 p-0.5 dark:border-slate-700 dark:bg-slate-800"
              role="group"
              aria-label="실행 엔진 선택"
              data-testid="engine-selector"
            >
              <button
                type="button"
                aria-pressed={engine === 'mock'}
                onClick={() => setEngine('mock')}
                className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                  engine === 'mock'
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                }`}
              >
                체험 예시 (토큰 0)
              </button>
              <button
                type="button"
                aria-pressed={engine === 'gemini'}
                onClick={() => setEngine('gemini')}
                className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                  engine === 'gemini'
                    ? 'bg-blue-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                }`}
              >
                Gemini 실시간
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              aria-expanded={showAdvanced}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              세부 옵션
              {showAdvanced ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>

            {isRunning && activeJob ? (
              <button
                type="button"
                onClick={() => void onCancelJob(activeJob.id)}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 whitespace-nowrap sm:w-auto"
              >
                <Square className="h-3.5 w-3.5" />
                실행 중지
              </button>
            ) : (
              <button
                type="submit"
                disabled={submitting || isRunning}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-blue-600 px-5 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap sm:w-auto"
              >
                <Play className="h-4 w-4 shrink-0" />
                {submitting
                  ? '시작 중...'
                  : engine === 'mock'
                    ? `${activeTargetSlots.length}개 AI 체험 실행 (예시)`
                    : `${activeTargetSlots.length}개 AI 실시간 실행`}
              </button>
            )}
          </div>
        </div>

        {/* 접이식 세부 옵션 (기본 숨김) */}
        {showAdvanced && (
          <div className="mt-4 space-y-3 border-t border-slate-200 pt-4 dark:border-slate-800">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div>
                <label htmlFor="commander-slot-select" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  업무 분배 담당 (지휘)
                </label>
                <select
                  id="commander-slot-select"
                  value={commanderSlot}
                  onChange={(e) => setCommanderSlot(Number(e.target.value))}
                  className="mt-1.5 block w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  {slots.map((s) => (
                    <option key={s.id} value={s.id}>
                      #{s.id} · {sites[s.siteId]?.name ?? s.siteId}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="merger-slot-select" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  결과 정리 담당 (통합)
                </label>
                <select
                  id="merger-slot-select"
                  value={mergerSlot}
                  onChange={(e) => setMergerSlot(Number(e.target.value))}
                  className="mt-1.5 block w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  {slots.map((s) => (
                    <option key={s.id} value={s.id}>
                      #{s.id} · {sites[s.siteId]?.name ?? s.siteId}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-700 dark:text-slate-300">
                  이번 작업에 참여할 슬롯 ({activeTargetSlots.length}/9)
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setCustomSelection(false);
                    setSelectedSlots(slots.filter((s) => s.enabled).map((s) => s.id));
                  }}
                  className="text-blue-700 hover:underline dark:text-blue-400"
                >
                  켜진 슬롯 모두 선택
                </button>
              </div>
              <div className="mt-1.5 grid grid-cols-3 gap-1.5 sm:grid-cols-9">
                {slots.map((slot) => {
                  const checked = activeTargetSlots.includes(slot.id);
                  const ready = runtimes[slot.id]?.state === 'READY';
                  return (
                    <button
                      key={slot.id}
                      type="button"
                      onClick={() => toggleSlot(slot.id)}
                      aria-pressed={checked}
                      aria-label={`대상 슬롯 ${slot.id} 선택`}
                      className={`rounded-md border px-2 py-1 font-mono text-xs font-medium tabular-nums transition-colors ${
                        checked
                          ? 'border-blue-600 bg-blue-600 text-white'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400'
                      } ${!ready ? 'opacity-50' : ''}`}
                    >
                      #{slot.id}
                    </button>
                  );
                })}
              </div>
            </div>

            {mode === 'debate' && engine === 'mock' && (
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={injectDebateRejection}
                  onChange={(e) => setInjectDebateRejection(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600"
                />
                토론 1라운드 보완 요청 시뮬레이션 (자동 재토론 확인)
              </label>
            )}
          </div>
        )}

        {error && (
          <div
            role="alert"
            data-testid="job-form-error"
            className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/60 dark:text-red-300"
          >
            <span>{error}</span>
            {activeTargetSlots.length === 0 && onEnableAllSlots && (
              <button
                type="button"
                disabled={enablingAll}
                onClick={() => void handleEnableAll()}
                className="rounded-md bg-blue-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap"
              >
                {enablingAll ? '켜는 중...' : '전체 슬롯 켜기'}
              </button>
            )}
          </div>
        )}
      </form>

      {/* 실행 결과 카드 (작업이 존재할 때만 바로 아래에 깔끔하게 표시) */}
      {activeJob && (
        <div
          className="rounded-lg border border-slate-200 bg-white p-4 sm:p-5 dark:border-slate-800 dark:bg-slate-900"
          data-testid="orchestration-output"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3 dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-3">
              <div
                className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800"
                role="tablist"
                aria-label="결과 보기"
              >
                {resultTabs.map((tab, idx) => (
                  <button
                    key={tab.id}
                    ref={(el) => {
                      resultTabRefs.current[idx] = el;
                    }}
                    id={`result-tab-${tab.id}`}
                    type="button"
                    role="tab"
                    tabIndex={resultTab === tab.id ? 0 : -1}
                    aria-selected={resultTab === tab.id}
                    aria-controls={`result-panel-${tab.id}`}
                    onClick={() => setResultTab(tab.id)}
                    onKeyDown={(e) => handleResultTabKeyDown(e, idx)}
                    className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                      resultTab === tab.id
                        ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-600 dark:text-slate-400">
                <span className="font-medium text-slate-800 dark:text-slate-200">
                  {activeJobModeLabel}
                </span>
                <span aria-hidden="true">·</span>
                <span
                  data-testid="job-status-label"
                  className="font-medium text-slate-900 dark:text-slate-100"
                >
                  {activeJob.status === 'DONE'
                    ? activeJob.engine === 'mock'
                      ? '체험 예시 완료'
                      : 'Gemini 실시간 완료'
                    : activeJob.status === 'CANCELED'
                      ? '중지됨'
                      : activeJob.status === 'FAILED'
                        ? '실패'
                        : '처리 중...'}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  참여 {activeJob.selectedSlots.length}슬롯 ·{' '}
                  {activeJob.mode === 'debate'
                    ? `토론 단계 ${activeJob.tasks.length}건`
                    : `하위작업 ${activeJob.tasks.length}건`}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {activeJob.finalOutput && !resultCollapsed && (
                <>
                  <button
                    type="button"
                    onClick={handleCopyFinal}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
                  >
                    {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
                    {copied ? '복사됨' : '복사'}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadMd}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
                  >
                    <Download className="h-3.5 w-3.5" />
                    파일 저장
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => setResultCollapsed((v) => !v)}
                aria-expanded={!resultCollapsed}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                {resultCollapsed ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
                {resultCollapsed ? '결과 펼치기' : '접기'}
              </button>
            </div>
          </div>

          {!resultCollapsed && (
            <>
              {/* 표시 중인 실행 작업의 원문 목표 · 시각 · 방식 불일치 안내 */}
              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
                <p className="min-w-0 flex-1 truncate" title={activeJob.goal}>
                  <span className="font-semibold text-slate-700 dark:text-slate-300">표시 중인 작업:</span>{' '}
                  {activeJob.goal}
                </p>
                <span className="font-mono text-[11px] tabular-nums shrink-0">
                  {new Date(activeJob.createdAt).toLocaleString('ko-KR')}
                </span>
              </div>

              {activeJob.mode !== mode && (
                <div
                  data-testid="mode-mismatch-notice"
                  className="mt-2 rounded-md border border-blue-200 bg-blue-50/70 px-3 py-1.5 text-xs text-blue-900 dark:border-blue-900/70 dark:bg-blue-950/40 dark:text-blue-200"
                >
                  현재 상단 입력 방식(<strong>{selectedModeMeta.label}</strong>)과 다른 이전{' '}
                  <strong>&apos;{activeJobModeLabel}&apos;</strong> 실행 결과입니다. 새 방식으로 실행하면 결과가 갱신됩니다.
                </div>
              )}

              {activeJob.engine === 'mock' && (
                <div
                  data-testid="mock-result-banner"
                  className="mt-3 rounded-md border border-amber-300/80 bg-amber-50/80 px-3 py-2 text-xs text-amber-900 dark:border-amber-800/80 dark:bg-amber-950/40 dark:text-amber-200"
                >
                  <strong>체험 예시 결과</strong>입니다 (실제 AI API 호출 없음). 실제 AI 응답은 상단 실행 엔진에서{' '}
                  <strong>Gemini 실시간</strong>을 선택해 실행하세요.
                </div>
              )}

              {activeJob.tokenReport && (
                <div
                  data-testid="token-savings-report"
                  className={`mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs ${
                    activeJob.engine === 'mock'
                      ? 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-950/60 dark:text-slate-300'
                      : 'border-emerald-200 bg-emerald-50/70 text-emerald-900 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-200'
                  }`}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    {activeJob.engine === 'mock' ? (
                      <>
                        <span className="font-bold">
                          시뮬레이션 추정 · 예상 사용{' '}
                          {activeJob.tokenReport.actualTotalTokens.toLocaleString()} tok
                        </span>
                        <span aria-hidden="true" className="opacity-50">·</span>
                        <span className="font-mono tabular-nums">
                          기존 {activeJob.tokenReport.activeSlots}창 추정 기준(
                          {activeJob.tokenReport.naiveBaselineTokens.toLocaleString()} tok) 대비 약{' '}
                          {activeJob.tokenReport.savingsPercent}% 절감 예상(1/
                          {activeJob.tokenReport.reductionFactor})
                        </span>
                      </>
                    ) : (
                      <>
                        <span className="font-bold">
                          실사용 {activeJob.tokenReport.actualTotalTokens.toLocaleString()} tok(실측)
                        </span>
                        <span aria-hidden="true" className="opacity-50">·</span>
                        <span className="font-mono tabular-nums">
                          기존 {activeJob.tokenReport.activeSlots}창 추정 기준(
                          {activeJob.tokenReport.naiveBaselineTokens.toLocaleString()} tok) 대비 약{' '}
                          {activeJob.tokenReport.savingsPercent}% 절감(추정 · 1/
                          {activeJob.tokenReport.reductionFactor})
                        </span>
                      </>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums opacity-90">
                    <span>
                      {activeJob.mode === 'debate'
                        ? `실행 당시 단계당 상한 ${activeJob.tokenReport.perSlotMaxOutputTokens}tok`
                        : `실행 당시 슬롯당 상한 ${activeJob.tokenReport.perSlotMaxOutputTokens}tok`}
                    </span>
                    {activeJob.tokenReport.localZeroTokenMerge && (
                      <>
                        <span>·</span>
                        <span>로컬 0토큰 통합</span>
                      </>
                    )}
                    <span>·</span>
                    <span>중복제거 {activeJob.tokenReport.dedupedLines}줄</span>
                    {(activeJob.tokenReport.dedupedSubtasks ?? 0) > 0 && (
                      <>
                        <span>·</span>
                        <span>중복작업 -{activeJob.tokenReport.dedupedSubtasks}</span>
                      </>
                    )}
                    <span>·</span>
                    <span>캐시 {activeJob.tokenReport.cacheHits}건</span>
                    {activeJob.engine === 'mock' && <span>· API 과금 0tok (누적 통계 제외)</span>}
                  </div>
                </div>
              )}

              {activeJob.notice && (
                <div className="mt-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
                  {activeJob.notice}
                </div>
              )}

              {activeJob.error && (
                <div
                  role="alert"
                  className="mt-3 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300"
                >
                  {activeJob.error}
                </div>
              )}

              <div
                role="tabpanel"
                id={`result-panel-${resultTab}`}
                aria-labelledby={`result-tab-${resultTab}`}
                tabIndex={0}
                className="mt-3 max-h-[380px] overflow-y-auto"
              >
            {resultTab === 'final' ? (
              activeJob.finalOutput ? (
                <SafeMarkdownView
                  content={activeJob.finalOutput}
                  testId="final-markdown-output"
                />
              ) : activeJob.status === 'FAILED' || activeJob.status === 'CANCELED' ? (
                <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                  {activeJob.status === 'FAILED'
                    ? '작업이 완료되지 못했습니다. 위 오류 내용을 확인한 뒤 다시 실행해 주세요.'
                    : '중단된 작업입니다. 새로 작업을 입력해 실행할 수 있습니다.'}
                </div>
              ) : (
                <div className="py-10 text-center text-sm text-slate-500 dark:text-slate-400">
                  AI들이 업무를 나눠서 처리하고 있습니다...
                </div>
              )
            ) : resultTab === 'tasks' ? (
              <div className="space-y-2.5">
                {activeJob.tasks.map((task) => {
                  const slot = task.assignedSlot ? slots.find((s) => s.id === task.assignedSlot) : null;
                  const siteName = slot ? sites[slot.siteId]?.name ?? slot.siteId : '-';
                  const roleLabel = slot?.role ? AGENT_ROLE_META[slot.role]?.label : null;
                  return (
                    <div
                      key={task.id}
                      className="rounded-md border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                          {task.title}
                        </div>
                        <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                          <span>
                            #{task.assignedSlot ?? '-'} {roleLabel ? `[${roleLabel}] ` : ''}
                            {siteName}
                            {slot?.accountId ? ` (${slot.accountId})` : ''}
                          </span>
                          {typeof task.tokensUsed === 'number' && task.tokensUsed > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                                {task.tokensUsed.toLocaleString()}tok
                              </span>
                            </>
                          )}
                          <span aria-hidden="true">·</span>
                          <span
                            className={
                              task.status === 'DONE'
                                ? 'font-medium text-emerald-600 dark:text-emerald-400'
                                : task.status === 'FAILED'
                                  ? 'font-medium text-red-600 dark:text-red-400'
                                  : 'font-medium text-blue-600 dark:text-blue-400'
                            }
                          >
                            {task.status === 'DONE' ? '완료' : task.status === 'FAILED' ? '실패' : '진행 중'}
                          </span>
                        </div>
                      </div>
                      {task.output && (
                        <pre
                          tabIndex={0}
                          className="mt-2 max-h-40 overflow-y-auto whitespace-pre-wrap font-sans text-xs leading-relaxed text-slate-700 dark:text-slate-300"
                        >
                          {task.output}
                        </pre>
                      )}
                      {task.error && (
                        <p className="mt-2 text-xs text-red-600 dark:text-red-400">{task.error}</p>
                      )}
                      {task.status === 'DONE' && (
                        <div className="mt-2 flex items-center justify-end gap-1.5 border-t border-slate-200 pt-2 dark:border-slate-800">
                          <button
                            type="button"
                            onClick={() => void onFeedback(activeJob.id, task.id, true)}
                            aria-label={`${task.id} 도움됨`}
                            className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs ${
                              task.feedback === 'good'
                                ? 'bg-emerald-700 text-white'
                                : 'text-slate-600 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-slate-800'
                            }`}
                          >
                            <ThumbsUp className="h-3 w-3" />
                            도움됨
                          </button>
                          <button
                            type="button"
                            onClick={() => void onFeedback(activeJob.id, task.id, false)}
                            aria-label={`${task.id} 아쉬움`}
                            className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs ${
                              task.feedback === 'bad'
                                ? 'bg-red-700 text-white'
                                : 'text-slate-600 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-slate-800'
                            }`}
                          >
                            <ThumbsDown className="h-3 w-3" />
                            아쉬움
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {activeJob.tasks.map((task) => {
                  const slot = task.assignedSlot ? slots.find((s) => s.id === task.assignedSlot) : null;
                  return (
                    <div
                      key={task.id}
                      className="rounded-md border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950"
                    >
                      <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        #{task.assignedSlot ?? '-'} {slot ? sites[slot.siteId]?.name : '-'} · {task.title}
                      </div>
                      <pre
                        tabIndex={0}
                        className="mt-2 max-h-52 overflow-y-auto whitespace-pre-wrap font-sans text-xs text-slate-700 dark:text-slate-300"
                      >
                        {task.output ?? task.error ?? '대기 중...'}
                      </pre>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
            </>
          )}
        </div>
      )}
    </section>
  );
};
