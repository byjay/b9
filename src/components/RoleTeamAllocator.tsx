import React, { useEffect, useState } from 'react';
import { Check, Minus, Plus, Users } from 'lucide-react';
import type { AgentRole, SlotConfig } from '../core/types';
import {
  AGENT_ROLE_META,
  normalizeRoleCounts,
  PRIMARY_TEAM_ROLES,
  ROLE_TEAM_PRESETS,
  summarizeSlotRoles,
  type RoleCounts,
} from '../core/roles';

interface RoleTeamAllocatorProps {
  slots: SlotConfig[];
  onApplyRolePlan: (counts: Partial<RoleCounts>) => Promise<void>;
}

export const RoleTeamAllocator: React.FC<RoleTeamAllocatorProps> = ({
  slots,
  onApplyRolePlan,
}) => {
  const activeSummary = summarizeSlotRoles(slots);
  const [draftCounts, setDraftCounts] = useState<RoleCounts>(() =>
    normalizeRoleCounts(activeSummary)
  );
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 슬롯 구성이 외부에서 변경되면 초안 숫자를 동기화
  const summarySignature = PRIMARY_TEAM_ROLES.map((r) => activeSummary[r]).join('-');
  useEffect(() => {
    setDraftCounts(normalizeRoleCounts(summarizeSlotRoles(slots)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summarySignature]);

  const totalDraft = PRIMARY_TEAM_ROLES.reduce((acc, role) => acc + draftCounts[role], 0);
  const isDirty = PRIMARY_TEAM_ROLES.some((role) => draftCounts[role] !== activeSummary[role]);

  const adjustRole = (role: AgentRole, delta: number) => {
    setError(null);
    setDraftCounts((prev) => {
      const nextVal = Math.max(0, Math.min(9, prev[role] + delta));
      return { ...prev, [role]: nextVal };
    });
  };

  const applyPreset = async (presetCounts: Partial<RoleCounts>) => {
    const normalized = normalizeRoleCounts(presetCounts);
    setDraftCounts(normalized);
    setError(null);
    setApplying(true);
    try {
      await onApplyRolePlan(normalized);
    } catch (err) {
      setError(err instanceof Error ? err.message : '역할 프리셋 적용에 실패했습니다.');
    } finally {
      setApplying(false);
    }
  };

  const handleApplyDraft = async () => {
    if (totalDraft < 1) {
      setError('최소 1개 이상의 역할을 지정해 주세요.');
      return;
    }
    if (totalDraft > 9) {
      setError(`총합이 ${totalDraft}개입니다. 최대 9개 창까지 배정할 수 있습니다.`);
      return;
    }
    setError(null);
    setApplying(true);
    try {
      await onApplyRolePlan(draftCounts);
    } catch (err) {
      setError(err instanceof Error ? err.message : '역할 배정 저장에 실패했습니다.');
    } finally {
      setApplying(false);
    }
  };

  return (
    <div
      className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
      data-testid="role-team-allocator"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Users className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
          <div>
            <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              에이전트 역할 편성 (9개 창 일괄 배정)
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              권장 비율: 개발 3~5 · 감리 1~2 · 디자인 1~2 · 마케팅 1~3 · 빌드 1~2 — 각 창 카드에서도 개별 변경 가능
            </p>
          </div>
        </div>

        {/* 원클릭 팀 프리셋 */}
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="역할 팀 프리셋">
          {ROLE_TEAM_PRESETS.map((preset) => {
            const pNorm = normalizeRoleCounts(preset.counts);
            const matchesCurrent = PRIMARY_TEAM_ROLES.every((r) => activeSummary[r] === pNorm[r]);
            return (
              <button
                key={preset.id}
                type="button"
                disabled={applying}
                onClick={() => void applyPreset(preset.counts)}
                title={preset.summary}
                className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap disabled:opacity-50 ${
                  matchesCurrent
                    ? 'border-blue-600 bg-blue-600 text-white'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-300 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800'
                }`}
              >
                {preset.name}
              </button>
            );
          })}
        </div>
      </div>

      {/* 역할별 인원 수 스테퍼 */}
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {PRIMARY_TEAM_ROLES.map((role) => {
          const meta = AGENT_ROLE_META[role];
          const count = draftCounts[role];
          return (
            <div
              key={role}
              className="flex items-center justify-between gap-2 rounded-md border border-slate-200 bg-slate-50/80 px-2.5 py-2 dark:border-slate-800 dark:bg-slate-950"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className={`inline-block rounded border px-1.5 py-0.5 text-[11px] font-semibold ${meta.badgeClass}`}>
                    {meta.label}
                  </span>
                </div>
                <div className="mt-0.5 text-[10px] text-slate-500 dark:text-slate-400">
                  권장 {meta.recommendedRange}
                </div>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  aria-label={`${meta.label} 인원 줄이기`}
                  disabled={count <= 0 || applying}
                  onClick={() => adjustRole(role, -1)}
                  className="flex h-6 w-6 items-center justify-center rounded border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-35 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Minus className="h-3 w-3" />
                </button>
                <span
                  data-testid={`role-count-${role}`}
                  className="w-5 text-center font-mono text-xs font-bold tabular-nums text-slate-900 dark:text-slate-100"
                >
                  {count}
                </span>
                <button
                  type="button"
                  aria-label={`${meta.label} 인원 늘리기`}
                  disabled={count >= 9 || applying}
                  onClick={() => adjustRole(role, 1)}
                  className="flex h-6 w-6 items-center justify-center rounded border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-35 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Plus className="h-3 w-3" />
                </button>
              </div>
            </div>
          );
        })}

        {/* 합계 & 적용 버튼 */}
        <div className="flex flex-col justify-between gap-1.5 rounded-md border border-slate-200 bg-slate-50/80 px-2.5 py-2 dark:border-slate-800 dark:bg-slate-950">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-slate-500 dark:text-slate-400">배정 합계</span>
            <span
              data-testid="role-count-total"
              className={`font-mono font-bold tabular-nums ${
                totalDraft > 9 || totalDraft < 1
                  ? 'text-red-600 dark:text-red-400'
                  : 'text-slate-900 dark:text-slate-100'
              }`}
            >
              {totalDraft} / 9
            </span>
          </div>
          <button
            type="button"
            disabled={applying || totalDraft < 1 || totalDraft > 9}
            onClick={() => void handleApplyDraft()}
            className={`inline-flex w-full items-center justify-center gap-1 rounded px-2.5 py-1 text-xs font-semibold transition-colors whitespace-nowrap disabled:opacity-50 ${
              isDirty
                ? 'bg-blue-600 text-white hover:bg-blue-700'
                : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800'
            }`}
          >
            <Check className="h-3.5 w-3.5" />
            {applying ? '적용 중...' : '9개 창에 적용'}
          </button>
        </div>
      </div>

      {error && (
        <p role="alert" className="mt-2 text-xs font-medium text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </div>
  );
};
