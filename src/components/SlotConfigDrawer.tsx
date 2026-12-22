import React, { useRef, useState } from 'react';
import { CheckCircle2, CircleHelp, Download, ExternalLink, KeyRound, Trash2, X } from 'lucide-react';
import type {
  AgentRole,
  DetectedBrowser,
  SiteAdapterConfig,
  SlotConfig,
  SlotLoginStatus,
} from '../core/types';
import { ALL_SKILL_TAGS, SKILL_LABELS } from '../core/skillLabels';
import { buildIsolatedProfileDir } from '../core/detector';
import {
  AGENT_ROLE_META,
  ALL_AGENT_ROLES,
  getDefaultSkillsForRole,
  isSafeHttpUrl,
  resolveSafeSlotLinkUrl,
} from '../core/roles';
import { useDialogA11y } from '../hooks/useDialogA11y';

interface SlotConfigDrawerProps {
  slot: SlotConfig;
  browsers: DetectedBrowser[];
  sites: Record<string, SiteAdapterConfig>;
  onClose: () => void;
  onSave: (slotId: number, patch: Partial<SlotConfig>) => Promise<void>;
  onResetProfile: (slotId: number) => Promise<void>;
}

export const SlotConfigDrawer: React.FC<SlotConfigDrawerProps> = ({
  slot,
  browsers,
  sites,
  onClose,
  onSave,
  onResetProfile,
}) => {
  const [enabled, setEnabled] = useState(slot.enabled);
  const [mode, setMode] = useState<'web' | 'api'>(slot.mode);
  const [role, setRole] = useState<AgentRole>(slot.role ?? 'dev');
  const [browserId, setBrowserId] = useState(slot.browserId);
  const [browserPath, setBrowserPath] = useState(slot.browserPath);
  const [siteId, setSiteId] = useState(slot.siteId);
  const [customUrl, setCustomUrl] = useState(slot.customUrl ?? '');
  const [accountId, setAccountId] = useState(slot.accountId ?? '');
  const [loginUrl, setLoginUrl] = useState(slot.loginUrl ?? '');
  const [loginStatus, setLoginStatus] = useState<SlotLoginStatus>(slot.loginStatus ?? 'unknown');
  const [label, setLabel] = useState(slot.label);
  const [skills, setSkills] = useState<string[]>(slot.skills);
  const [hourlyCap, setHourlyCap] = useState(slot.hourlyCap);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogA11y(dialogRef, onClose);

  const previewProfileDir = buildIsolatedProfileDir(slot.id, browserId);
  const effectiveLoginUrl = resolveSafeSlotLinkUrl(
    { siteId, customUrl, loginUrl },
    sites[siteId]?.url
  );
  const paddedId = String(slot.id).padStart(2, '0');

  const handleBrowserChange = (nextId: string) => {
    setBrowserId(nextId);
    const meta = browsers.find((b) => b.id === nextId);
    if (meta) {
      setBrowserPath(meta.exePath);
    }
  };

  const handleRoleChange = (nextRole: AgentRole) => {
    setRole(nextRole);
    setSkills(getDefaultSkillsForRole(nextRole));
  };

  const toggleSkill = (tag: string) => {
    setSkills((prev) => (prev.includes(tag) ? prev.filter((s) => s !== tag) : [...prev, tag]));
  };

  const cycleLoginStatus = () => {
    setLoginStatus((prev) =>
      prev === 'unknown' ? 'logged_in' : prev === 'logged_in' ? 'needs_login' : 'unknown'
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (siteId === 'custom' && !isSafeHttpUrl(customUrl)) {
      setError('사용자 지정 사이트는 유효한 http:// 또는 https:// URL을 입력해야 합니다.');
      return;
    }
    if (loginUrl.trim() && !isSafeHttpUrl(loginUrl)) {
      setError('로그인 URL은 유효한 http:// 또는 https:// 형식이어야 합니다.');
      return;
    }
    if (!Number.isInteger(hourlyCap) || hourlyCap < 1 || hourlyCap > 200) {
      setError('시간당 최대 전송 한도는 1~200 사이의 정수여야 합니다.');
      return;
    }
    setSaving(true);
    try {
      await onSave(slot.id, {
        enabled,
        mode,
        role,
        browserId,
        browserPath: browserPath.trim(),
        profileDir: previewProfileDir,
        siteId,
        customUrl: siteId === 'custom' ? customUrl.trim() : undefined,
        accountId: accountId.trim(),
        loginUrl: loginUrl.trim() || undefined,
        loginStatus,
        label: label.trim(),
        skills: skills.length > 0 ? skills : getDefaultSkillsForRole(role),
        hourlyCap,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '저장에 실패했습니다.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-950/60 backdrop-blur-[1px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="slot-drawer-title"
        tabIndex={-1}
        className="flex h-full w-full max-w-md flex-col border-l border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div>
            <h2 id="slot-drawer-title" className="text-base font-semibold text-slate-900 dark:text-slate-100">
              슬롯 #{slot.id} 계정 로그인 · 역할 설정
            </h2>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
              비밀번호는 저장하지 않으며 독립 프로필 폴더로 계정 세션을 분리합니다.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="설정 창 닫기"
            className="rounded-md p-1.5 text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
          {error && (
            <div
              role="alert"
              className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/60 dark:text-red-300"
            >
              {error}
            </div>
          )}

          {/* 사용 여부 & 실행 모드 */}
          <div className="flex items-center justify-between gap-4">
            <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-800 dark:text-slate-200">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              이 슬롯 활성화
            </label>

            <div className="flex rounded-lg bg-slate-100 p-1 dark:bg-slate-800">
              {(['web', 'api'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={mode === m}
                  onClick={() => setMode(m)}
                  className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                    mode === m
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                  }`}
                >
                  {m === 'web' ? '웹 모드 (CDP)' : 'API 모드'}
                </button>
              ))}
            </div>
          </div>

          {/* 에이전트 역할 부여 */}
          <div>
            <label htmlFor="slot-role-select" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              에이전트 담당 역할
            </label>
            <select
              id="slot-role-select"
              value={role}
              onChange={(e) => handleRoleChange(e.target.value as AgentRole)}
              className="mt-1.5 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:bg-slate-950"
            >
              {ALL_AGENT_ROLES.map((r) => (
                <option key={r} value={r}>
                  {AGENT_ROLE_META[r].label} — {AGENT_ROLE_META[r].description}
                </option>
              ))}
            </select>
          </div>

          {/* 개별 창 계정 로그인 설정 섹션 */}
          <div className="space-y-3 rounded-lg border border-blue-200/80 bg-blue-50/40 p-3.5 dark:border-blue-900/60 dark:bg-blue-950/20">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                이 창 계정 · 로그인 수동 메모
              </span>
              <button
                type="button"
                onClick={cycleLoginStatus}
                title="외부 AI 사이트의 실제 로그인 여부는 자동 확인할 수 없습니다. 클릭해 수동 표시를 전환하세요."
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium ${
                  loginStatus === 'needs_login'
                    ? 'bg-amber-500/20 text-amber-800 dark:text-amber-300'
                    : loginStatus === 'logged_in'
                      ? 'bg-emerald-500/20 text-emerald-800 dark:text-emerald-300'
                      : 'bg-slate-200/80 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                }`}
              >
                {loginStatus === 'needs_login' ? (
                  <>
                    <KeyRound className="h-3 w-3" />
                    로그인 필요 (수동)
                  </>
                ) : loginStatus === 'logged_in' ? (
                  <>
                    <CheckCircle2 className="h-3 w-3" />
                    로그인 표시 (수동)
                  </>
                ) : (
                  <>
                    <CircleHelp className="h-3 w-3" />
                    미확인 (수동)
                  </>
                )}
              </button>
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-400">
              외부 AI 사이트의 실제 로그인 여부는 자동 감지할 수 없으며, 위 상태는 사용자가 직접 기록하는 수동 메모입니다.
            </p>

            <div>
              <label htmlFor="slot-account-id" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                로그인 계정 ID / 이메일 (구분 표시용)
              </label>
              <input
                id="slot-account-id"
                type="text"
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                placeholder="예: dev1@company.com 또는 personal-a"
                className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:bg-slate-950"
              />
            </div>

            <div>
              <label htmlFor="slot-login-url" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                전용 로그인 URL (선택 — 비우면 AI 서비스 기본 주소)
              </label>
              <input
                id="slot-login-url"
                type="url"
                value={loginUrl}
                onChange={(e) => setLoginUrl(e.target.value)}
                placeholder={sites[siteId]?.url ?? 'https://chatgpt.com/'}
                className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:bg-slate-950"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              {effectiveLoginUrl ? (
                <a
                  href={effectiveLoginUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:border-blue-500 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:text-blue-400"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  사이트 열기
                </a>
              ) : (
                <span
                  aria-disabled="true"
                  className="inline-flex cursor-not-allowed items-center gap-1.5 rounded-md border border-slate-200 bg-slate-100 px-2.5 py-1.5 text-xs font-medium text-slate-400 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-500"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  유효하지 않은 URL
                </span>
              )}
              <a
                href={`/api/export/slot-batch/${slot.id}`}
                download={`slot-${paddedId}-login.bat`}
                className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
              >
                <Download className="h-3.5 w-3.5" />
                이 창 단독 실행 (.bat)
              </a>
            </div>
          </div>

          {/* 대상 브라우저 선택 */}
          <div>
            <label htmlFor="slot-browser-select" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              대상 브라우저 (표준 경로 · 크로미움 CDP 지원)
            </label>
            <select
              id="slot-browser-select"
              value={browserId}
              onChange={(e) => handleBrowserChange(e.target.value)}
              className="mt-1.5 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:bg-slate-950"
            >
              {browsers.map((b) => (
                <option key={b.id} value={b.id} disabled={!b.cdp}>
                  {b.name}{' '}
                  {b.cdp
                    ? b.version && /^\d+\.\d+/.test(b.version)
                      ? `(v${b.version})`
                      : '(표준 경로 · 설치 미확인)'
                    : '— v1 비지원 (CDP 미지원)'}
                </option>
              ))}
            </select>
            <p className="mt-1 font-mono text-[11px] text-slate-500 dark:text-slate-400 break-all">
              표준 실행 경로: {browserPath}
            </p>
          </div>

          {/* AI 사이트 어댑터 선택 */}
          <div>
            <label htmlFor="slot-site-select" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              AI 서비스 사이트 어댑터
            </label>
            <select
              id="slot-site-select"
              value={siteId}
              onChange={(e) => setSiteId(e.target.value)}
              className="mt-1.5 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:bg-slate-950"
            >
              {Object.values(sites).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.url})
                </option>
              ))}
            </select>
          </div>

          {siteId === 'custom' && (
            <div>
              <label htmlFor="slot-custom-url" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                사용자 지정 URL
              </label>
              <input
                id="slot-custom-url"
                type="url"
                value={customUrl}
                onChange={(e) => setCustomUrl(e.target.value)}
                placeholder="https://your-ai-portal.example.com/"
                className="mt-1.5 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:bg-slate-950"
              />
            </div>
          )}

          {/* 슬롯 메모 */}
          <div>
            <label htmlFor="slot-account-label" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              역할 · 슬롯 메모 (예: 개발 1 · 백엔드 전담)
            </label>
            <input
              id="slot-account-label"
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="슬롯 역할이나 용도를 구분할 메모 입력"
              className="mt-1.5 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:bg-slate-950"
            />
          </div>

          {/* 능력 태그 */}
          <div>
            <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              업무분장 강점 태그 (배정 점수 S 가중치 0.45 반영)
            </span>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {ALL_SKILL_TAGS.map((tag) => {
                const active = skills.includes(tag);
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => toggleSkill(tag)}
                    className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'border-blue-600 bg-blue-600 text-white'
                        : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300 dark:hover:bg-slate-800'
                    }`}
                  >
                    {SKILL_LABELS[tag] ?? tag}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 시간당 전송 한도 */}
          <div>
            <label htmlFor="slot-hourly-cap" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              시간당 최대 전송 한도 (hourlyCap)
            </label>
            <input
              id="slot-hourly-cap"
              type="number"
              min={1}
              max={200}
              value={hourlyCap}
              onChange={(e) => setHourlyCap(Number(e.target.value))}
              className="mt-1.5 block w-32 rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:bg-slate-950"
            />
          </div>

          {/* 독립 프로필 경로 및 초기화 */}
          <div className="rounded-md border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950">
            <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
              독립 프로필 디렉토리 (--user-data-dir)
            </div>
            <p className="mt-1 font-mono text-[11px] text-slate-600 dark:text-slate-400 break-all">
              {previewProfileDir}
            </p>
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              슬롯 전용 폴더에 쿠키가 분리 저장되어 같은 AI 서비스에도 9개 계정을 동시 로그인할 수 있습니다.
            </p>
            <div className="mt-2.5">
              {!confirmReset ? (
                <button
                  type="button"
                  onClick={() => setConfirmReset(true)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-red-600 hover:text-red-700 dark:text-red-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  프로필 초기화 (재로그인 전환)
                </button>
              ) : (
                <div className="flex items-center gap-2">
                  <span className="text-xs text-red-600 dark:text-red-400">세션을 초기화할까요?</span>
                  <button
                    type="button"
                    onClick={async () => {
                      await onResetProfile(slot.id);
                      setLoginStatus('needs_login');
                      setConfirmReset(false);
                    }}
                    className="rounded bg-red-600 px-2 py-1 text-xs font-medium text-white hover:bg-red-700"
                  >
                    초기화 확인
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmReset(false)}
                    className="rounded px-2 py-1 text-xs text-slate-600 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    취소
                  </button>
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-slate-200 pt-4 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              취소
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-md bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {saving ? '저장 중...' : '슬롯 설정 저장'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
