import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CircleHelp,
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
  findDuplicateSlotAccounts,
  getDefaultSkillsForRole,
  resolveSafeSlotLinkUrl,
} from '../core/roles';
import { formatSlotOutputPreview } from '../core/tokenBudget';

interface SlotGridProps {
  slots: SlotConfig[];
  runtimes: Record<number, SlotRuntime>;
  sites: Record<string, SiteAdapterConfig>;
  browsers: DetectedBrowser[];
  commanderSlot: number;
  layout: LayoutPreset;
  onQuickUpdateSlot: (slotId: number, patch: Partial<SlotConfig>) => Promise<void>;
  onEditSlot: (slot: SlotConfig) => void;
  onOpenLoginModal: (slot: SlotConfig) => void;
  onDownloadSlotBatch: (slotId: number) => Promise<void>;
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
      return 'text-emerald-700 dark:text-emerald-400';
    case 'SENDING':
    case 'GENERATING':
    case 'EXTRACTING':
    case 'LAUNCHING':
    case 'CONNECTING':
      return 'text-blue-700 dark:text-blue-400';
    case 'PAUSED':
    case 'LOGIN_REQUIRED':
    case 'CALIBRATION_NEEDED':
      return 'text-amber-700 dark:text-amber-400';
    case 'ERROR':
      return 'text-red-700 dark:text-red-400';
    default:
      return 'text-slate-600 dark:text-slate-400';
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

function nextManualLoginStatus(
  current: 'unknown' | 'logged_in' | 'needs_login'
): 'unknown' | 'logged_in' | 'needs_login' {
  if (current === 'unknown') return 'logged_in';
  if (current === 'logged_in') return 'needs_login';
  return 'unknown';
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
  onOpenLoginModal,
  onDownloadSlotBatch,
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

  const duplicateAccounts = useMemo(() => findDuplicateSlotAccounts(slots), [slots]);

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
    const effectiveLoginStatus =
      state === 'LOGIN_REQUIRED' ? 'needs_login' : (slot.loginStatus ?? 'unknown');
    const directSiteUrl = resolveSafeSlotLinkUrl(slot, sites[slot.siteId]?.url);
    const dupInfo = duplicateAccounts.get(slot.id);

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
                className="rounded-md p-1 text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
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
              <UserRound className="pointer-events-none absolute top-1/2 left-2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500 dark:text-slate-400" />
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
                className="block w-full rounded border border-slate-200 bg-white py-1 pr-2 pl-7 text-xs text-slate-800 placeholder:text-slate-500 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:bg-slate-950"
              />
            </div>

            {dupInfo && (
              <div
                data-testid={`slot-${slot.id}-duplicate-badge`}
                className="flex items-center gap-1 rounded border border-amber-300/80 bg-amber-50 px-2 py-1 text-[11px] font-medium text-amber-900 dark:border-amber-800/80 dark:bg-amber-950/50 dark:text-amber-300"
              >
                <AlertTriangle className="h-3 w-3 shrink-0" />
                <span className="truncate">
                  동일 서비스 중복 계정 ({dupInfo.peerSlotIds.map((id) => `#${id}`).join(', ')})
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <button
                type="button"
                title="외부 AI 사이트의 실제 로그인 여부는 자동 확인할 수 없습니다. 클릭해 수동 메모 상태를 전환하세요."
                aria-label={`슬롯 ${slot.id} ${
                  effectiveLoginStatus === 'needs_login'
                    ? '로그인 필요 (수동)'
                    : effectiveLoginStatus === 'logged_in'
                      ? '로그인 표시 (수동)'
                      : '미확인 (수동)'
                } 전환`}
                onClick={() =>
                  void onQuickUpdateSlot(slot.id, {
                    loginStatus: nextManualLoginStatus(effectiveLoginStatus),
                  })
                }
                className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                  effectiveLoginStatus === 'needs_login'
                    ? 'bg-amber-500/15 text-amber-800 hover:bg-amber-500/25 dark:text-amber-300'
                    : effectiveLoginStatus === 'logged_in'
                      ? 'bg-emerald-500/15 text-emerald-800 hover:bg-emerald-500/25 dark:text-emerald-300'
                      : 'bg-slate-200/80 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                }`}
              >
                {effectiveLoginStatus === 'needs_login' ? (
                  <>
                    <KeyRound className="h-3 w-3 shrink-0" />
                    로그인 필요 (수동)
                  </>
                ) : effectiveLoginStatus === 'logged_in' ? (
                  <>
                    <CheckCircle2 className="h-3 w-3 shrink-0" />
                    로그인 표시 (수동)
                  </>
                ) : (
                  <>
                    <CircleHelp className="h-3 w-3 shrink-0" />
                    미확인 (수동)
                  </>
                )}
              </button>

              <div className="flex flex-wrap items-center gap-1">
                {directSiteUrl ? (
                  <a
                    href={directSiteUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid={`slot-${slot.id}-site-link`}
                    aria-label={`슬롯 ${slot.id} 사이트 열기`}
                    title={`${directSiteUrl} 새 탭에서 바로 열기`}
                    className="inline-flex items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2 py-1 text-[11px] font-semibold text-blue-700 hover:border-blue-400 hover:bg-blue-100 dark:border-blue-800/80 dark:bg-blue-950/60 dark:text-blue-300 dark:hover:border-blue-600 dark:hover:bg-blue-950 whitespace-nowrap"
                  >
                    <ExternalLink className="h-3 w-3 shrink-0" />
                    사이트 열기
                  </a>
                ) : (
                  <span
                    aria-disabled="true"
                    data-testid={`slot-${slot.id}-site-link-disabled`}
                    title="유효한 http/https URL이 아니므로 링크를 열 수 없습니다"
                    className="inline-flex cursor-not-allowed items-center gap-1 rounded border border-slate-200 bg-slate-100 px-2 py-1 text-[11px] font-medium text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400 whitespace-nowrap"
                  >
                    <ExternalLink className="h-3 w-3 shrink-0" />
                    URL 확인
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => onOpenLoginModal(slot)}
                  data-testid={`slot-${slot.id}-login-helper`}
                  aria-label={`슬롯 ${slot.id} 로그인 도우미`}
                  title="로그인 URL 설정, .bat 다운로드, CMD 실행 명령 복사"
                  className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:border-blue-400 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-blue-500 dark:hover:text-blue-400 whitespace-nowrap"
                >
                  <KeyRound className="h-3 w-3 shrink-0" />
                  로그인 도우미
                </button>
                <button
                  type="button"
                  onClick={() => void onDownloadSlotBatch(slot.id)}
                  aria-label={`슬롯 ${slot.id} 단독 로그인 창 실행 파일 받기`}
                  title="이 슬롯 전용 독립 프로필(--user-data-dir) 브라우저만 단독 실행 (.bat)"
                  className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:border-blue-400 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-blue-500 dark:hover:text-blue-400 whitespace-nowrap"
                >
                  <Download className="h-3 w-3 shrink-0" />
                  창 (.bat)
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* 실시간 작업 진행 · 경고 · 최근 결과 · 슬롯 실사용 토큰 (필요할 때만 노출) */}
        {(rt?.currentTaskId ||
          rt?.pauseReason ||
          rt?.lastError ||
          rt?.lastOutputPreview ||
          (typeof rt?.lastJobTokens === 'number' && rt.lastJobTokens > 0)) && (
          <div className="mt-2.5 border-t border-slate-100 pt-2 text-xs dark:border-slate-800">
            {rt?.currentTaskId ? (
              <div className="flex items-center justify-between gap-2 text-blue-700 dark:text-blue-400">
                <span className="truncate font-medium">{rt.currentTaskTitle || rt.currentTaskId}</span>
                {elapsedSec !== null && (
                  <span className="font-mono text-[11px] tabular-nums shrink-0">
                    {elapsedSec.toFixed(1)}s
                  </span>
                )}
              </div>
            ) : isPaused || isError ? (
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1 truncate text-amber-800 dark:text-amber-300">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{rt.pauseReason || rt.lastError}</span>
                </span>
                <button
                  type="button"
                  onClick={() => onSlotAction(slot.id, isError ? 'launch' : 'resume')}
                  className="inline-flex items-center gap-1 rounded bg-emerald-700 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-emerald-800 whitespace-nowrap shrink-0"
                >
                  <Play className="h-2.5 w-2.5" />
                  {state === 'LOGIN_REQUIRED' ? '준비 전환' : '재개'}
                </button>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-2">
                <p className="min-w-0 flex-1 line-clamp-1 text-slate-600 dark:text-slate-400">
                  {formatSlotOutputPreview(rt?.lastOutputPreview ?? '')}
                </p>
                {typeof rt?.lastJobTokens === 'number' && rt.lastJobTokens > 0 && (
                  <span
                    data-testid={`slot-${slot.id}-tokens`}
                    className="shrink-0 font-mono text-[11px] font-medium text-emerald-700 dark:text-emerald-400 tabular-nums"
                  >
                    실사용 {rt.lastJobTokens.toLocaleString()}tok
                  </span>
                )}
              </div>
            )}
          </div>
        )}
      </article>
    );
  };

  const duplicateBanner =
    duplicateAccounts.size > 0 ? (
      <div
        role="status"
        data-testid="duplicate-account-banner"
        className="mb-3 flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200"
      >
        <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
        <span>
          같은 AI 서비스에 동일한 계정 ID가 중복 입력된 슬롯이 있습니다(
          {Array.from(duplicateAccounts.keys())
            .sort((a, b) => a - b)
            .map((id) => `#${id}`)
            .join(', ')}
          ). 동시 로그인 충돌을 피하려면 슬롯별 계정을 구분해 주세요.
        </span>
      </div>
    ) : null;

  // 레이아웃 프리셋 반영 (3x3, 4+5, 1+8)
  if (layout === '1+8') {
    const first = slots[0];
    const rest = slots.slice(1);
    return (
      <div>
        {duplicateBanner}
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12" data-testid="slot-grid">
          <div className="lg:col-span-4">{first && renderCard(first, 'h-full')}</div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:col-span-8">
            {rest.map((slot) => renderCard(slot))}
          </div>
        </div>
      </div>
    );
  }

  if (layout === '4+5') {
    return (
      <div>
        {duplicateBanner}
        <div className="space-y-3" data-testid="slot-grid">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {slots.slice(0, 4).map((slot) => renderCard(slot))}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
            {slots.slice(4, 9).map((slot) => renderCard(slot))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      {duplicateBanner}
      <div
        className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3"
        data-testid="slot-grid"
      >
        {slots.map((slot) => renderCard(slot))}
      </div>
    </div>
  );
};
