import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  KeyRound,
  Play,
  SlidersHorizontal,
  UserRound,
} from 'lucide-react';
import type {
  AgentRole,
  DetectedBrowser,
  LayoutPreset,
  PaneState,
  SiteAdapterConfig,
  SlotConfig,
  SlotRuntime,
} from '../core/types';
import {
  AGENT_ROLE_META,
  ALL_AGENT_ROLES,
  getDefaultSkillsForRole,
  resolveSlotLoginUrl,
} from '../core/roles';

interface SlotGridProps {
  slots: SlotConfig[];
  runtimes: Record<number, SlotRuntime>;
  sites: Record<string, SiteAdapterConfig>;
  browsers: DetectedBrowser[];
  commanderSlot: number;
  layout: LayoutPreset;
  onQuickUpdateSlot: (slotId: number, patch: Partial<SlotConfig>) => Promise<void>;
  onEditSlot: (slot: SlotConfig) => void;
  onSlotAction: (slotId: number, action: string) => void;
}

function getSimpleStateText(state: PaneState): string {
  switch (state) {
    case 'READY':
      return '준비됨';
    case 'SENDING':
    case 'GENERATING':
    case 'EXTRACTING':
      return '작업 중';
    case 'LAUNCHING':
    case 'CONNECTING':
      return '연결 중';
    case 'LOGIN_REQUIRED':
      return '로그인 필요';
    case 'PAUSED':
      return '일시정지';
    case 'CALIBRATION_NEEDED':
      return '보정 필요';
    case 'ERROR':
      return '오류';
    default:
      return '꺼짐';
  }
}

function getStateColorClass(state: PaneState): string {
  switch (state) {
    case 'READY':
      return 'text-emerald-600 dark:text-emerald-400';
    case 'SENDING':
    case 'GENERATING':
    case 'EXTRACTING':
    case 'LAUNCHING':
    case 'CONNECTING':
      return 'text-blue-600 dark:text-blue-400';
    case 'PAUSED':
    case 'LOGIN_REQUIRED':
    case 'CALIBRATION_NEEDED':
      return 'text-amber-600 dark:text-amber-400';
    case 'ERROR':
      return 'text-red-600 dark:text-red-400';
    default:
      return 'text-slate-400 dark:text-slate-500';
  }
}

function getCardBorderClass(state: PaneState, enabled: boolean): string {
  if (!enabled) return 'border-slate-200/80 dark:border-slate-800/70';
  if (state === 'LOGIN_REQUIRED' || state === 'PAUSED') {
    return 'border-amber-400/80 dark:border-amber-500/60';
  }
  if (state === 'ERROR') {
    return 'border-red-400/80 dark:border-red-500/60';
  }
  if (state === 'GENERATING' || state === 'SENDING' || state === 'EXTRACTING') {
    return 'border-blue-500 dark:border-blue-400';
  }
  return 'border-slate-200 dark:border-slate-800';
}

export const SlotGrid: React.FC<SlotGridProps> = ({
  slots,
  runtimes,
  sites,
  browsers,
  commanderSlot,
  layout,
  onQuickUpdateSlot,
  onEditSlot,
  onSlotAction,
}) => {
  const [now, setNow] = useState(() => Date.now());
  const [accountDrafts, setAccountDrafts] = useState<Record<number, string>>({});

  useEffect(() => {
    const hasRunning = Object.values(runtimes).some((r) => r.startedAt !== null);
    if (!hasRunning) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [runtimes]);

  const commitAccountId = async (slot: SlotConfig) => {
    const draft = accountDrafts[slot.id];
    if (draft === undefined) return;
    const trimmed = draft.trim();
    setAccountDrafts((prev) => {
      const next = { ...prev };
      delete next[slot.id];
      return next;
    });
    if (trimmed !== (slot.accountId ?? '')) {
      await onQuickUpdateSlot(slot.id, { accountId: trimmed });
    }
  };

  const siteList = Object.values(sites);

  const renderCard = (slot: SlotConfig, extraClass = '') => {
    const rt = runtimes[slot.id];
    const state = rt?.state ?? 'OFFLINE';
    const elapsedSec = rt?.startedAt ? Math.max(0, (now - rt.startedAt) / 1000) : null;
    const isCommander = slot.id === commanderSlot;
    const isPaused = state === 'PAUSED' || state === 'LOGIN_REQUIRED';
    const isError = state === 'ERROR';
    const role: AgentRole = slot.role && slot.role in AGENT_ROLE_META ? slot.role : 'dev';
    const roleMeta = AGENT_ROLE_META[role];
    const accountValue = accountDrafts[slot.id] ?? slot.accountId ?? '';
    const needsLogin = slot.loginStatus === 'needs_login' || state === 'LOGIN_REQUIRED';
    const loginTargetUrl = resolveSlotLoginUrl(slot, sites[slot.siteId]?.url);
    const paddedId = String(slot.id).padStart(2, '0');

    return (
      <article
        key={slot.id}
        data-testid={`slot-card-${slot.id}`}
        className={`flex flex-col justify-between rounded-lg border bg-white p-3.5 transition-colors dark:bg-slate-900 ${getCardBorderClass(
          state,
          slot.enabled
        )} ${!slot.enabled ? 'opacity-60' : ''} ${extraClass}`}
      >
        <div className="space-y-2.5">
          {/* 상단 행: 슬롯 번호 + 역할 선택 + 상태 + 켜기/끄기 스위치 */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="font-mono text-xs font-bold text-slate-900 dark:text-slate-100 tabular-nums shrink-0">
                #{slot.id}
              </span>
              <label htmlFor={`slot-${slot.id}-role`} className="sr-only">
                슬롯 {slot.id} 에이전트 역할
              </label>
              <select
                id={`slot-${slot.id}-role`}
                aria-label={`슬롯 ${slot.id} 에이전트 역할`}
                value={role}
                onChange={(e) => {
                  const nextRole = e.target.value as AgentRole;
                  void onQuickUpdateSlot(slot.id, {
                    role: nextRole,
                    skills: getDefaultSkillsForRole(nextRole),
                  });
                }}
                className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold focus:outline-none focus:ring-1 focus:ring-blue-500 ${roleMeta.badgeClass}`}
              >
                {ALL_AGENT_ROLES.map((r) => (
                  <option
                    key={r}
                    value={r}
                    className="bg-white text-slate-900 dark:bg-slate-950 dark:text-slate-100"
                  >
                    {AGENT_ROLE_META[r].label}
                  </option>
                ))}
              </select>
              {isCommander && (
                <span className="text-[11px] font-medium text-blue-600 dark:text-blue-400 whitespace-nowrap">
                  지휘
                </span>
              )}
              <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
              <span className={`truncate text-[11px] font-medium ${getStateColorClass(state)}`}>
                {getSimpleStateText(state)}
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                role="switch"
                aria-checked={slot.enabled}
                aria-label={`슬롯 ${slot.id} 사용 ${slot.enabled ? '끄기' : '켜기'}`}
                onClick={() => void onQuickUpdateSlot(slot.id, { enabled: !slot.enabled })}
                className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-blue-500 ${
                  slot.enabled ? 'bg-blue-600' : 'bg-slate-300 dark:bg-slate-700'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                    slot.enabled ? 'translate-x-4.5' : 'translate-x-1'
                  }`}
                />
              </button>
              <button
                type="button"
                onClick={() => onEditSlot(slot)}
                aria-label={`슬롯 ${slot.id} 상세 설정`}
                title="계정 URL, 강점 태그, 프로필 초기화 등 상세 설정"
                className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* 1클릭 AI 서비스 & PC 설치 브라우저 선택 */}
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label htmlFor={`slot-${slot.id}-site`} className="sr-only">
                슬롯 {slot.id} AI 서비스
              </label>
              <select
                id={`slot-${slot.id}-site`}
                aria-label={`슬롯 ${slot.id} AI 서비스`}
                value={slot.siteId}
                onChange={(e) => {
                  const nextSiteId = e.target.value;
                  void onQuickUpdateSlot(slot.id, { siteId: nextSiteId });
                }}
                className="block w-full rounded-md border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs font-medium text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:bg-slate-950"
              >
                {siteList.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor={`slot-${slot.id}-browser`} className="sr-only">
                슬롯 {slot.id} 브라우저
              </label>
              <select
                id={`slot-${slot.id}-browser`}
                aria-label={`슬롯 ${slot.id} 브라우저`}
                value={slot.browserId}
                onChange={(e) => void onQuickUpdateSlot(slot.id, { browserId: e.target.value })}
                className="block w-full rounded-md border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs text-slate-700 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:focus:bg-slate-950"
              >
                {browsers.map((b) => (
                  <option key={b.id} value={b.id} disabled={!b.cdp}>
                    {b.name}
                    {!b.cdp ? ' (미지원)' : ''}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* 각 창 개별 계정 ID 및 로그인 제어 */}
          <div className="space-y-1.5 rounded-md border border-slate-100 bg-slate-50/70 p-2 dark:border-slate-800 dark:bg-slate-950/60">
            <div className="relative">
              <UserRound className="pointer-events-none absolute top-1/2 left-2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <label htmlFor={`slot-${slot.id}-account`} className="sr-only">
                슬롯 {slot.id} 로그인 계정 ID 또는 이메일
              </label>
              <input
                id={`slot-${slot.id}-account`}
                type="text"
                value={accountValue}
                onChange={(e) =>
                  setAccountDrafts((prev) => ({ ...prev, [slot.id]: e.target.value }))
                }
                onBlur={() => void commitAccountId(slot)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.currentTarget.blur();
                  }
                }}
                placeholder="로그인 계정 ID / 이메일 (예: dev1@company.com)"
                className="block w-full rounded border border-slate-200 bg-white py-1 pr-2 pl-7 text-xs text-slate-800 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:bg-slate-950"
              />
            </div>

            <div className="flex items-center justify-between gap-1.5">
              <button
                type="button"
                aria-label={`슬롯 ${slot.id} 로그인 상태 전환`}
                onClick={() =>
                  void onQuickUpdateSlot(slot.id, {
                    loginStatus: needsLogin ? 'logged_in' : 'needs_login',
                  })
                }
                className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                  needsLogin
                    ? 'bg-amber-500/15 text-amber-700 hover:bg-amber-500/25 dark:text-amber-300'
                    : 'bg-emerald-500/15 text-emerald-700 hover:bg-emerald-500/25 dark:text-emerald-300'
                }`}
              >
                {needsLogin ? (
                  <>
                    <KeyRound className="h-3 w-3 shrink-0" />
                    로그인 필요
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="h-3 w-3 shrink-0" />
                    로그인됨
                  </>
                )}
              </button>

              <div className="flex items-center gap-1 shrink-0">
                <a
                  href={loginTargetUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`슬롯 ${slot.id} 웹 로그인 열기`}
                  title={`${loginTargetUrl} 로그인 페이지 열기`}
                  className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:border-blue-400 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-blue-500 dark:hover:text-blue-400 whitespace-nowrap"
                >
                  <ExternalLink className="h-3 w-3 shrink-0" />
                  로그인 열기
                </a>
                <a
                  href={`/api/export/slot-batch/${slot.id}`}
                  download={`slot-${paddedId}-login.bat`}
                  aria-label={`슬롯 ${slot.id} 단독 로그인 창 실행 파일 받기`}
                  title="이 슬롯 전용 독립 프로필(--user-data-dir) 브라우저만 단독 실행"
                  className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:border-blue-400 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-blue-500 dark:hover:text-blue-400 whitespace-nowrap"
                >
                  <Download className="h-3 w-3 shrink-0" />
                  창 (.bat)
                </a>
              </div>
            </div>
          </div>
        </div>

        {/* 실시간 작업 진행 · 경고 · 최근 결과 (필요할 때만 노출) */}
        {(rt?.currentTaskId || rt?.pauseReason || rt?.lastError || rt?.lastOutputPreview) && (
          <div className="mt-2.5 border-t border-slate-100 pt-2 text-xs dark:border-slate-800">
            {rt?.currentTaskId ? (
              <div className="flex items-center justify-between gap-2 text-blue-600 dark:text-blue-400">
                <span className="truncate font-medium">{rt.currentTaskTitle || rt.currentTaskId}</span>
                {elapsedSec !== null && (
                  <span className="font-mono text-[11px] tabular-nums shrink-0">
                    {elapsedSec.toFixed(1)}s
                  </span>
                )}
              </div>
            ) : isPaused || isError ? (
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1 truncate text-amber-700 dark:text-amber-300">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{rt.pauseReason || rt.lastError}</span>
                </span>
                <button
                  type="button"
                  onClick={() => onSlotAction(slot.id, isError ? 'launch' : 'resume')}
                  className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-emerald-700 whitespace-nowrap shrink-0"
                >
                  <Play className="h-2.5 w-2.5" />
                  {state === 'LOGIN_REQUIRED' ? '로그인 완료' : '재개'}
                </button>
              </div>
            ) : (
              <p className="line-clamp-1 text-slate-500 dark:text-slate-400">
                {rt.lastOutputPreview.replace(/[#*>`]/g, '').replace(/\s+/g, ' ').trim()}
              </p>
            )}
          </div>
        )}
      </article>
    );
  };

  // 레이아웃 프리셋 반영 (3x3, 4+5, 1+8)
  if (layout === '1+8') {
    const first = slots[0];
    const rest = slots.slice(1);
    return (
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-12" data-testid="slot-grid">
        <div className="lg:col-span-4">{first && renderCard(first, 'h-full')}</div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:col-span-8">
          {rest.map((slot) => renderCard(slot))}
        </div>
      </div>
    );
  }

  if (layout === '4+5') {
    return (
      <div className="space-y-3" data-testid="slot-grid">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {slots.slice(0, 4).map((slot) => renderCard(slot))}
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
          {slots.slice(4, 9).map((slot) => renderCard(slot))}
        </div>
      </div>
    );
  }

  return (
    <div
      className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3"
      data-testid="slot-grid"
    >
      {slots.map((slot) => renderCard(slot))}
    </div>
  );
};
