import React, { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import type { GridEvent, JobRecord, OrchestrationMode, SiteAdapterConfig, SlotConfig } from '../core/types';
import { SafeMarkdownView } from './SafeMarkdownView';

interface HistoryLogsViewProps {
  jobs: JobRecord[];
  events: GridEvent[];
  slots: SlotConfig[];
  sites: Record<string, SiteAdapterConfig>;
  onSelectJobInWorkspace: (jobId: string) => void;
}

const MODE_LABELS: Record<OrchestrationMode, string> = {
  split: '자동 분배',
  broadcast: '동시 비교',
  pipeline: '순차 다듬기',
  debate: '토론 검증',
  ensemble: '최선안 선택',
};

export const HistoryLogsView: React.FC<HistoryLogsViewProps> = ({
  jobs,
  events,
  slots,
  sites,
  onSelectJobInWorkspace,
}) => {
  const [search, setSearch] = useState('');
  const [modeFilter, setModeFilter] = useState<string>('all');
  const [selectedJobId, setSelectedJobId] = useState<string | null>(jobs[0]?.id ?? null);
  const [logSlotFilter, setLogSlotFilter] = useState<string>('all');
  const [logLevelFilter, setLogLevelFilter] = useState<string>('all');

  const filteredJobs = useMemo(() => {
    return jobs.filter((job) => {
      if (modeFilter !== 'all' && job.mode !== modeFilter) return false;
      if (search.trim() && !job.goal.toLowerCase().includes(search.trim().toLowerCase())) {
        return false;
      }
      return true;
    });
  }, [jobs, modeFilter, search]);

  const selectedJob = jobs.find((j) => j.id === selectedJobId) ?? filteredJobs[0] ?? null;

  const filteredEvents = useMemo(() => {
    return [...events]
      .reverse()
      .filter((ev) => {
        if (logSlotFilter !== 'all' && String(ev.slotId ?? '') !== logSlotFilter) return false;
        if (logLevelFilter !== 'all' && ev.level !== logLevelFilter) return false;
        return true;
      })
      .slice(0, 80);
  }, [events, logSlotFilter, logLevelFilter]);

  return (
    <div className="space-y-6">
      {/* 실행 기록 목록 + 상세 */}
      <section className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 xl:col-span-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              오케스트레이션 실행 기록 ({filteredJobs.length})
            </h2>
          </div>

          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-slate-500 dark:text-slate-400" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="작업 목표 검색..."
                aria-label="실행 기록 검색"
                className="block w-full rounded-md border border-slate-300 bg-white py-1.5 pr-3 pl-8 text-xs text-slate-900 placeholder:text-slate-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-400"
              />
            </div>
            <select
              aria-label="모드 필터"
              value={modeFilter}
              onChange={(e) => setModeFilter(e.target.value)}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              <option value="all">전체 방식</option>
              <option value="split">자동 분배</option>
              <option value="broadcast">동시 비교</option>
              <option value="pipeline">순차 다듬기</option>
              <option value="debate">토론 검증</option>
              <option value="ensemble">최선안 선택</option>
            </select>
          </div>

          <div tabIndex={0} className="mt-3 divide-y divide-slate-100 max-h-96 overflow-y-auto dark:divide-slate-800">
            {filteredJobs.length === 0 ? (
              <p className="py-10 text-center text-xs text-slate-600 dark:text-slate-400">
                조건에 맞는 실행 기록이 없습니다. 워크스페이스에서 첫 작업을 실행해 보세요.
              </p>
            ) : (
              filteredJobs.map((job) => {
                const active = selectedJob?.id === job.id;
                return (
                  <button
                    key={job.id}
                    type="button"
                    onClick={() => setSelectedJobId(job.id)}
                    className={`block w-full px-3 py-3 text-left transition-colors ${
                      active
                        ? 'bg-blue-50 dark:bg-blue-950/40'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {MODE_LABELS[job.mode]} · {job.engine === 'mock' ? '체험 예시' : 'Gemini 실시간'} · {job.status}
                      </span>
                      <span className="font-mono text-[11px] text-slate-600 dark:text-slate-400 tabular-nums">
                        {new Date(job.createdAt).toLocaleTimeString('ko-KR')}
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-xs text-slate-700 dark:text-slate-300">
                      {job.goal}
                    </p>
                    <div className="mt-1 font-mono text-[11px] text-slate-600 dark:text-slate-400 tabular-nums">
                      하위작업 {job.tasks.length}건 · 슬롯 {job.selectedSlots.length}개 ·{' '}
                      {job.engine === 'mock'
                        ? '체험 예시 (과금 없음)'
                        : `실사용 ${(job.tokenReport?.actualTotalTokens ?? job.totalTokens ?? 0).toLocaleString()} tok`}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* 선택된 Job 상세 */}
        <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 xl:col-span-7">
          {!selectedJob ? (
            <div className="flex h-64 items-center justify-center text-xs text-slate-600 dark:text-slate-400">
              좌측에서 기록을 선택하면 상세 DAG 분배 내역과 통합 결과가 표시됩니다.
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-200 pb-3 dark:border-slate-800">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {selectedJob.goal}
                  </h3>
                  <p className="mt-1 font-mono text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                    {selectedJob.id} · {MODE_LABELS[selectedJob.mode]} ·{' '}
                    {selectedJob.engine === 'mock' ? '체험 예시 (MOCK)' : 'Gemini 실시간'} · {selectedJob.status}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onSelectJobInWorkspace(selectedJob.id)}
                  className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  워크스페이스에서 열기
                </button>
              </div>

              <div>
                <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  하위작업 배정 내역 ({selectedJob.tasks.length}건)
                </h4>
                <div tabIndex={0} className="mt-2 overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                        <th className="py-1.5 pr-3">ID</th>
                        <th className="py-1.5 pr-3">작업명</th>
                        <th className="py-1.5 pr-3">담당 슬롯</th>
                        <th className="py-1.5 pr-3">점수</th>
                        <th className="py-1.5">상태</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                      {selectedJob.tasks.map((t) => {
                        const slot = t.assignedSlot ? slots.find((s) => s.id === t.assignedSlot) : null;
                        return (
                          <tr key={t.id}>
                            <td className="py-1.5 pr-3 font-mono">{t.id}</td>
                            <td className="py-1.5 pr-3 text-slate-800 dark:text-slate-200">{t.title}</td>
                            <td className="py-1.5 pr-3 font-mono text-slate-600 dark:text-slate-400">
                              {t.assignedSlot ? `#${t.assignedSlot} (${slot ? sites[slot.siteId]?.name : ''})` : '-'}
                            </td>
                            <td className="py-1.5 pr-3 font-mono tabular-nums">
                              {t.dispatchScore !== null ? t.dispatchScore.toFixed(2) : '-'}
                            </td>
                            <td className="py-1.5 font-mono">{t.status}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {selectedJob.finalOutput && (
                <div>
                  <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-300">최종 통합본</h4>
                  <SafeMarkdownView
                    content={selectedJob.finalOutput}
                    compact
                    baseHeadingLevel={5}
                    tabIndex={0}
                    testId="history-final-markdown"
                    className="mt-2 max-h-72 overflow-y-auto p-3"
                  />
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* 이벤트·상태 전이 로그 콘솔 (명세 7) */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            슬롯 이벤트 · 상태 전이 로그
          </h2>
          <div className="flex items-center gap-2">
            <select
              aria-label="로그 슬롯 필터"
              value={logSlotFilter}
              onChange={(e) => setLogSlotFilter(e.target.value)}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              <option value="all">전체 슬롯</option>
              {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((id) => (
                <option key={id} value={String(id)}>
                  슬롯 {id}
                </option>
              ))}
            </select>
            <select
              aria-label="로그 레벨 필터"
              value={logLevelFilter}
              onChange={(e) => setLogLevelFilter(e.target.value)}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              <option value="all">전체 레벨</option>
              <option value="info">INFO</option>
              <option value="warn">WARN</option>
              <option value="error">ERROR</option>
            </select>
          </div>
        </div>

        <div
          tabIndex={0}
          className="mt-3 max-h-64 overflow-y-auto rounded-md border border-slate-200 bg-slate-950 p-3 font-mono text-[11px] leading-relaxed dark:border-slate-800"
        >
          {filteredEvents.length === 0 ? (
            <div className="text-slate-300">표시할 이벤트 로그가 없습니다.</div>
          ) : (
            filteredEvents.map((ev) => (
              <div key={ev.id} className="flex gap-2 py-0.5">
                <span className="text-slate-400 tabular-nums shrink-0">
                  {new Date(ev.ts).toLocaleTimeString('ko-KR')}
                </span>
                <span
                  className={`w-12 shrink-0 ${
                    ev.level === 'error'
                      ? 'text-red-400'
                      : ev.level === 'warn'
                        ? 'text-amber-400'
                        : 'text-emerald-400'
                  }`}
                >
                  [{ev.level.toUpperCase()}]
                </span>
                <span className="w-16 text-slate-400 shrink-0">
                  {ev.slotId ? `slot-${ev.slotId}` : 'system'}
                </span>
                <span className="text-slate-200">{ev.message}</span>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
};
