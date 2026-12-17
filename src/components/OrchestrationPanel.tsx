import React, { useEffect, useState } from 'react';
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
} from '../core/types';
import { AGENT_ROLE_META } from '../core/roles';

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
    slots: number[];
    commanderSlot: number;
    mergerSlot: number;
    debateRoles?: Partial<Record<'A' | 'B' | 'C' | 'D' | 'E', number>>;
    injectDebateRejection?: boolean;
  }) => Promise<void>;
  onCancelJob: (jobId: string) => Promise<void>;
  onFeedback: (jobId: string, taskId: string, good: boolean) => Promise<void>;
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
}) => {
  const [goal, setGoal] = useState('');
  const [mode, setMode] = useState<OrchestrationMode>('split');
  const [engine, setEngine] = useState<'gemini' | 'mock'>('mock');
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
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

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

  const toggleSlot = (id: number) => {
    setCustomSelection(true);
    setSelectedSlots((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id].sort((a, b) => a - b)
    );
  };

  const executeJob = async () => {
    setError(null);
    if (!goal.trim()) {
      setError('먼저 AI들에게 맡길 내용을 입력해 주세요.');
      return;
    }
    if (activeTargetSlots.length === 0) {
      setError('켜져 있는 AI 슬롯이 없습니다. 아래에서 최소 1개 이상 켜 주세요.');
      return;
    }
    setSubmitting(true);
    setResultCollapsed(false);
    try {
      await onStartJob({
        mode,
        goal: goal.trim(),
        engine,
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
    await navigator.clipboard.writeText(activeJob.finalOutput);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleDownloadMd = () => {
    if (!activeJob?.finalOutput) return;
    const blob = new Blob([activeJob.finalOutput], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `multigrid9-${activeJob.id}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const selectedModeMeta = MODE_OPTIONS.find((m) => m.id === mode)!;

  return (
    <section className="space-y-4" aria-label="작업 입력 및 실행 결과">
      {/* 메인 프롬프트 커맨드 카드 */}
      <form
        onSubmit={handleRun}
        className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="text-lg font-bold tracking-tight text-slate-900 dark:text-white">
              무엇을 맡길까요?
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              {selectedModeMeta.desc}
            </p>
          </div>

          {/* 심플 모드 탭 */}
          <div
            className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800"
            role="tablist"
            aria-label="작업 방식 선택"
          >
            {MODE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                role="tab"
                aria-selected={mode === opt.id}
                onClick={() => setMode(opt.id)}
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
            id="job-goal-input"
            rows={3}
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (!submitting && !isRunning) {
                  void executeJob();
                }
              }
            }}
            placeholder="예: 신규 서비스 출시 전략을 시장조사, 경쟁사 비교, 개발 일정으로 나눠서 정리해줘... (Ctrl+Enter 실행)"
            className="block w-full rounded-lg border border-slate-300 bg-slate-50/70 px-3.5 py-2.5 text-sm leading-relaxed text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:bg-slate-950"
          />
        </div>

        {/* 빠른 예시 & 주요 실행 버튼 행 */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-slate-500 dark:text-slate-400">
            <span className="font-medium text-slate-600 dark:text-slate-300">빠른 예시:</span>
            {QUICK_EXAMPLES.map((ex, idx) => (
              <React.Fragment key={ex.label}>
                {idx > 0 && <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>}
                <button
                  type="button"
                  onClick={() => {
                    setGoal(ex.prompt);
                    setError(null);
                  }}
                  className="text-slate-600 underline-offset-2 hover:text-blue-600 hover:underline dark:text-slate-300 dark:hover:text-blue-400 whitespace-nowrap"
                >
                  {ex.label}
                </button>
              </React.Fragment>
            ))}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              aria-expanded={showAdvanced}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              세부 옵션
              {showAdvanced ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>

            {isRunning && activeJob ? (
              <button
                type="button"
                onClick={() => void onCancelJob(activeJob.id)}
                className="inline-flex items-center gap-1.5 rounded-md bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 whitespace-nowrap"
              >
                <Square className="h-3.5 w-3.5" />
                실행 중지
              </button>
            ) : (
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-5 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap"
              >
                <Play className="h-4 w-4" />
                {submitting
                  ? '시작 중...'
                  : `${activeTargetSlots.length}개 AI에게 맡기기`}
              </button>
            )}
          </div>
        </div>

        {/* 접이식 세부 옵션 (기본 숨김) */}
        {showAdvanced && (
          <div className="mt-4 space-y-3 border-t border-slate-200 pt-4 dark:border-slate-800">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <div>
                <span className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                  실행 엔진
                </span>
                <div className="mt-1.5 flex rounded-md bg-slate-100 p-0.5 dark:bg-slate-800">
                  <button
                    type="button"
                    onClick={() => setEngine('mock')}
                    className={`flex-1 rounded px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                      engine === 'mock'
                        ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    빠른 체험 (토큰 0)
                  </button>
                  <button
                    type="button"
                    onClick={() => setEngine('gemini')}
                    className={`flex-1 rounded px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                      engine === 'gemini'
                        ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Gemini 실시간 AI
                  </button>
                </div>
              </div>

              <div>
                <label htmlFor="commander-slot-select" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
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
                <label htmlFor="merger-slot-select" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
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
                <span className="font-medium text-slate-600 dark:text-slate-400">
                  이번 작업에 참여할 슬롯 ({activeTargetSlots.length}/9)
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setCustomSelection(false);
                    setSelectedSlots(slots.filter((s) => s.enabled).map((s) => s.id));
                  }}
                  className="text-blue-600 hover:underline dark:text-blue-400"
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
                          : 'border-slate-200 bg-slate-50 text-slate-600 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400'
                      } ${!ready ? 'opacity-50' : ''}`}
                    >
                      #{slot.id}
                    </button>
                  );
                })}
              </div>
            </div>

            {mode === 'debate' && engine === 'mock' && (
              <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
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
            className="mt-3 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/60 dark:text-red-300"
          >
            {error}
          </div>
        )}
      </form>

      {/* 실행 결과 카드 (작업이 존재할 때만 바로 아래에 깔끔하게 표시) */}
      {activeJob && (
        <div
          className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
          data-testid="orchestration-output"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3 dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-3">
              <div
                className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800"
                role="tablist"
                aria-label="결과 보기"
              >
                {(
                  [
                    { id: 'final', label: '최종 통합 결과' },
                    { id: 'tasks', label: `AI별 결과 (${activeJob.tasks.length})` },
                    { id: 'compare', label: '나란히 비교' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={resultTab === tab.id}
                    onClick={() => setResultTab(tab.id)}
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

              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span>{MODE_OPTIONS.find((m) => m.id === activeJob.mode)?.label}</span>
                <span aria-hidden="true">·</span>
                <span className="font-medium text-slate-800 dark:text-slate-200">
                  {activeJob.status === 'DONE'
                    ? '완료'
                    : activeJob.status === 'CANCELED'
                      ? '중지됨'
                      : activeJob.status === 'FAILED'
                        ? '실패'
                        : '처리 중...'}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2">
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
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                {resultCollapsed ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
                {resultCollapsed ? '결과 펼치기' : '접기'}
              </button>
            </div>
          </div>

          {!resultCollapsed && (
            <>
          {activeJob.notice && (
            <div className="mt-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
              {activeJob.notice}
            </div>
          )}

          {activeJob.error && (
            <div className="mt-3 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300">
              {activeJob.error}
            </div>
          )}

          <div className="mt-3 max-h-[380px] overflow-y-auto">
            {resultTab === 'final' ? (
              activeJob.finalOutput ? (
                <div className="space-y-2 rounded-md bg-slate-50 p-4 text-sm leading-relaxed text-slate-800 dark:bg-slate-950 dark:text-slate-200">
                  {activeJob.finalOutput.split('\n').map((line, idx) => {
                    const trimmed = line.trim();
                    if (!trimmed) return <div key={idx} className="h-1" />;
                    if (trimmed === '---') {
                      return <hr key={idx} className="my-2 border-slate-200 dark:border-slate-800" />;
                    }
                    if (trimmed.startsWith('### ')) {
                      return (
                        <h4 key={idx} className="pt-1 text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {trimmed.slice(4)}
                        </h4>
                      );
                    }
                    if (trimmed.startsWith('## ')) {
                      return (
                        <h3 key={idx} className="pt-2 text-sm font-bold text-slate-900 dark:text-slate-100">
                          {trimmed.slice(3)}
                        </h3>
                      );
                    }
                    if (trimmed.startsWith('# ')) {
                      return (
                        <h2 key={idx} className="text-base font-bold text-slate-900 dark:text-white">
                          {trimmed.slice(2)}
                        </h2>
                      );
                    }
                    if (trimmed.startsWith('> ')) {
                      return (
                        <p key={idx} className="rounded bg-slate-100 px-3 py-1.5 text-xs text-slate-600 dark:bg-slate-900 dark:text-slate-400">
                          {trimmed.slice(2)}
                        </p>
                      );
                    }
                    const renderInlineBold = (text: string) =>
                      text.split(/(\*\*[^*]+\*\*)/g).map((seg, i) =>
                        seg.startsWith('**') && seg.endsWith('**') ? (
                          <strong key={i} className="font-semibold text-slate-900 dark:text-white">
                            {seg.slice(2, -2)}
                          </strong>
                        ) : (
                          <React.Fragment key={i}>{seg}</React.Fragment>
                        )
                      );
                    if (trimmed.startsWith('- ')) {
                      return (
                        <div key={idx} className="flex gap-2 pl-1 text-sm">
                          <span className="text-slate-400" aria-hidden="true">•</span>
                          <span>{renderInlineBold(trimmed.slice(2))}</span>
                        </div>
                      );
                    }
                    return <p key={idx}>{renderInlineBold(trimmed)}</p>;
                  })}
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
                        <pre className="mt-2 max-h-40 overflow-y-auto whitespace-pre-wrap font-sans text-xs leading-relaxed text-slate-700 dark:text-slate-300">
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
                            aria-label={`${task.id} 좋아요`}
                            className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs ${
                              task.feedback === 'good'
                                ? 'bg-emerald-600 text-white'
                                : 'text-slate-600 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-slate-800'
                            }`}
                          >
                            <ThumbsUp className="h-3 w-3" />
                            도움됨
                          </button>
                          <button
                            type="button"
                            onClick={() => void onFeedback(activeJob.id, task.id, false)}
                            aria-label={`${task.id} 싫어요`}
                            className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs ${
                              task.feedback === 'bad'
                                ? 'bg-red-600 text-white'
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
                      <pre className="mt-2 max-h-52 overflow-y-auto whitespace-pre-wrap font-sans text-xs text-slate-700 dark:text-slate-300">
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
