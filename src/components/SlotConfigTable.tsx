import React, { useMemo } from 'react';
import type { AgentRole, DetectedBrowser, SiteAdapterConfig, SlotConfig } from '../core/types';
import {
  AGENT_ROLE_META,
  ALL_AGENT_ROLES,
  findDuplicateSlotAccounts,
  getDefaultSkillsForRole,
} from '../core/roles';

interface SlotConfigTableProps {
  slots: SlotConfig[];
  browsers: DetectedBrowser[];
  sites: Record<string, SiteAdapterConfig>;
  onUpdateSlot: (slotId: number, patch: Partial<SlotConfig>) => Promise<void>;
}

export const SlotConfigTable: React.FC<SlotConfigTableProps> = ({
  slots,
  browsers,
  sites,
  onUpdateSlot,
}) => {
  const siteList = Object.values(sites);
  const duplicateAccounts = useMemo(() => findDuplicateSlotAccounts(slots), [slots]);

  return (
    <div tabIndex={0} className="overflow-x-auto rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <table className="w-full text-left text-xs">
        <thead>
          <tr className="border-b border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
            <th className="px-3 py-2.5 font-medium">슬롯</th>
            <th className="px-3 py-2.5 font-medium">사용</th>
            <th className="px-3 py-2.5 font-medium">역할</th>
            <th className="px-3 py-2.5 font-medium">대상 브라우저</th>
            <th className="px-3 py-2.5 font-medium">AI 사이트</th>
            <th className="px-3 py-2.5 font-medium">로그인 계정 ID</th>
            <th className="px-3 py-2.5 font-medium">로그인 표시 (수동)</th>
            <th className="px-3 py-2.5 font-medium">메모</th>
            <th className="px-3 py-2.5 font-medium">한도</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
          {slots.map((slot) => {
            const dup = duplicateAccounts.get(slot.id);
            return (
              <tr key={slot.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                <td className="px-3 py-2 font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  #{slot.id}
                </td>
                <td className="px-3 py-2">
                  <input
                    type="checkbox"
                    aria-label={`슬롯 ${slot.id} 사용 여부`}
                    checked={slot.enabled}
                    onChange={(e) => void onUpdateSlot(slot.id, { enabled: e.target.checked })}
                    className="h-4 w-4 rounded border-slate-300 text-blue-600"
                  />
                </td>
                <td className="px-3 py-2">
                  <select
                    aria-label={`슬롯 ${slot.id} 역할`}
                    value={slot.role ?? 'dev'}
                    onChange={(e) => {
                      const nextRole = e.target.value as AgentRole;
                      void onUpdateSlot(slot.id, {
                        role: nextRole,
                        skills: getDefaultSkillsForRole(nextRole),
                      });
                    }}
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  >
                    {ALL_AGENT_ROLES.map((r) => (
                      <option key={r} value={r}>
                        {AGENT_ROLE_META[r].label}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="px-3 py-2">
                  <select
                    aria-label={`슬롯 ${slot.id} 브라우저`}
                    value={slot.browserId}
                    onChange={(e) => void onUpdateSlot(slot.id, { browserId: e.target.value })}
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  >
                    {browsers.map((b) => (
                      <option key={b.id} value={b.id} disabled={!b.cdp}>
                        {b.name}
                        {b.cdp ? '' : ' (v1 비지원)'}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="px-3 py-2">
                  <select
                    aria-label={`슬롯 ${slot.id} AI 사이트`}
                    value={slot.siteId}
                    onChange={(e) => void onUpdateSlot(slot.id, { siteId: e.target.value })}
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  >
                    {siteList.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="px-3 py-2">
                  <input
                    key={`${slot.id}-acc-${slot.accountId ?? ''}`}
                    type="text"
                    aria-label={`슬롯 ${slot.id} 계정 ID`}
                    defaultValue={slot.accountId ?? ''}
                    placeholder="이메일 / ID"
                    onBlur={(e) => {
                      const next = e.target.value.trim();
                      if (next !== (slot.accountId ?? '')) {
                        void onUpdateSlot(slot.id, { accountId: next });
                      }
                    }}
                    className={`w-36 rounded border bg-white px-2 py-1 text-xs text-slate-900 dark:bg-slate-950 dark:text-slate-100 ${
                      dup
                        ? 'border-amber-500 dark:border-amber-600'
                        : 'border-slate-300 dark:border-slate-700'
                    }`}
                  />
                  {dup && (
                    <div className="mt-0.5 text-[10px] font-medium text-amber-800 dark:text-amber-300">
                      중복 ({dup.peerSlotIds.map((id) => `#${id}`).join(', ')})
                    </div>
                  )}
                </td>
                <td className="px-3 py-2">
                  <select
                    aria-label={`슬롯 ${slot.id} 로그인 수동 표시`}
                    title="외부 사이트 실제 로그인 여부는 자동 확인 불가(수동 표시)"
                    value={slot.loginStatus ?? 'unknown'}
                    onChange={(e) =>
                      void onUpdateSlot(slot.id, {
                        loginStatus: e.target.value as SlotConfig['loginStatus'],
                      })
                    }
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  >
                    <option value="unknown">미확인 (수동)</option>
                    <option value="logged_in">로그인 표시 (수동)</option>
                    <option value="needs_login">로그인 필요 (수동)</option>
                  </select>
                </td>
                <td className="px-3 py-2">
                  <input
                    key={`${slot.id}-lbl-${slot.label}`}
                    type="text"
                    aria-label={`슬롯 ${slot.id} 계정 메모`}
                    defaultValue={slot.label}
                    onBlur={(e) => {
                      if (e.target.value.trim() !== slot.label) {
                        void onUpdateSlot(slot.id, { label: e.target.value.trim() });
                      }
                    }}
                    className="w-36 rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </td>
                <td className="px-3 py-2">
                  <input
                    key={`${slot.id}-cap-${slot.hourlyCap}`}
                    type="number"
                    min={1}
                    max={200}
                    aria-label={`슬롯 ${slot.id} 시간당 한도`}
                    defaultValue={slot.hourlyCap}
                    onBlur={(e) => {
                      const num = Math.round(Number(e.target.value));
                      if (Number.isInteger(num) && num >= 1 && num <= 200 && num !== slot.hourlyCap) {
                        void onUpdateSlot(slot.id, { hourlyCap: num });
                      }
                    }}
                    className="w-16 rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs tabular-nums text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};
