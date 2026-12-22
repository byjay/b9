import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  Terminal,
  X,
} from 'lucide-react';
import type { SiteAdapterConfig, SlotConfig } from '../core/types';
import { AGENT_ROLE_META, isSafeHttpUrl, resolveSafeSlotLinkUrl } from '../core/roles';
import { useDialogA11y } from '../hooks/useDialogA11y';

interface SlotLoginModalProps {
  slot: SlotConfig;
  site?: SiteAdapterConfig;
  onClose: () => void;
  onSave: (slotId: number, patch: Partial<SlotConfig>) => Promise<void>;
  onDownloadSlotBatch: (slotId: number) => Promise<void>;
}

export const SlotLoginModal: React.FC<SlotLoginModalProps> = ({
  slot,
  site,
  onClose,
  onSave,
  onDownloadSlotBatch,
}) => {
  const [accountId, setAccountId] = useState(slot.accountId ?? '');
  const [loginUrl, setLoginUrl] = useState(slot.loginUrl ?? '');
  const [command, setCommand] = useState('');
  const [scriptText, setScriptText] = useState('');
  const [loadingScript, setLoadingScript] = useState(true);
  const [copiedKey, setCopiedKey] = useState<'url' | 'cmd' | 'bat' | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogA11y(dialogRef, onClose);

  const effectiveUrl = resolveSafeSlotLinkUrl(
    { siteId: slot.siteId, customUrl: slot.customUrl, loginUrl },
    site?.url
  );
  const roleLabel = AGENT_ROLE_META[slot.role]?.label ?? '개발';

  useEffect(() => {
    let active = true;
    setLoadingScript(true);
    fetch(`/api/export/slot-batch/${slot.id}?format=json`)
      .then((res) => res.json())
      .then((data: { command?: string; script?: string }) => {
        if (!active) return;
        setCommand(data.command ?? '');
        setScriptText(data.script ?? '');
      })
      .catch(() => {
        if (!active) return;
        setCommand('');
      })
      .finally(() => {
        if (active) setLoadingScript(false);
      });
    return () => {
      active = false;
    };
  }, [slot.id, slot.browserId, slot.siteId, slot.profileDir, slot.loginUrl]);

  const copyText = async (key: 'url' | 'cmd' | 'bat', value: string) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      setError('클립보드 복사가 차단되었습니다. 아래 텍스트를 직접 드래그해 복사하세요.');
    }
  };

  const handleCompleteLogin = async (nextStatus: 'logged_in' | 'needs_login') => {
    setError(null);
    if (loginUrl.trim() && !isSafeHttpUrl(loginUrl)) {
      setError('로그인 URL은 유효한 http:// 또는 https:// 형식이어야 합니다.');
      return;
    }
    setSaving(true);
    try {
      await onSave(slot.id, {
        accountId: accountId.trim(),
        loginUrl: loginUrl.trim() || undefined,
        loginStatus: nextStatus,
      });
      if (nextStatus === 'logged_in') {
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '계정 설정 저장에 실패했습니다.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-[1px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="slot-login-modal-title"
        tabIndex={-1}
        className="w-full max-w-lg rounded-xl border border-slate-200 bg-white shadow-xl dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div>
            <h2
              id="slot-login-modal-title"
              className="text-base font-semibold text-slate-900 dark:text-white"
            >
              슬롯 #{slot.id} [{roleLabel}] 로그인 도우미
            </h2>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
              {site?.name ?? slot.siteId} · 외부 사이트 로그인 여부는 자동 확인이 불가해 아래 버튼으로 수동 표시합니다.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="로그인 도우미 닫기"
            className="rounded-md p-1.5 text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4">
          {error && (
            <div
              role="alert"
              className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/60 dark:text-red-300"
            >
              {error}
            </div>
          )}

          {/* 1. 계정 정보 입력 */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="modal-slot-account"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                이 창에 로그인할 계정 ID / 이메일
              </label>
              <input
                id="modal-slot-account"
                type="text"
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                placeholder="예: dev1@company.com"
                className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:bg-slate-950"
              />
            </div>

            <div>
              <label
                htmlFor="modal-slot-login-url"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                로그인 URL (비우면 서비스 기본 주소)
              </label>
              <input
                id="modal-slot-login-url"
                type="url"
                value={loginUrl}
                onChange={(e) => setLoginUrl(e.target.value)}
                placeholder={site?.url ?? 'https://chatgpt.com/'}
                className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:bg-slate-950"
              />
            </div>
          </div>

          {/* 2. 바로 로그인 페이지 열기 */}
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950">
            <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
              방법 1. 웹 브라우저에서 바로 로그인 페이지 열기
            </div>
            <p className="mt-1 font-mono text-[11px] text-slate-500 dark:text-slate-400 break-all">
              {effectiveUrl ?? '유효한 http:// 또는 https:// URL을 입력해 주세요.'}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {effectiveUrl ? (
                <a
                  href={effectiveUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  새 탭에서 사이트 열기
                </a>
              ) : (
                <span
                  aria-disabled="true"
                  className="inline-flex cursor-not-allowed items-center gap-1.5 rounded-md bg-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  유효하지 않은 URL
                </span>
              )}
              <button
                type="button"
                disabled={!effectiveUrl}
                onClick={() => effectiveUrl && void copyText('url', effectiveUrl)}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                {copiedKey === 'url' ? (
                  <Check className="h-3.5 w-3.5 text-emerald-500" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                {copiedKey === 'url' ? '주소 복사됨' : '주소 복사'}
              </button>
            </div>
          </div>

          {/* 3. Windows PC 독립 프로필 창 실행 */}
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                방법 2. 내 PC 독립 브라우저 창으로 띄우기 (계정 9개 분리)
              </span>
            </div>
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              독립 프로필: <span className="font-mono">{slot.profileDir}</span>
            </p>

            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void onDownloadSlotBatch(slot.id)}
                className="inline-flex items-center gap-1.5 rounded-md border border-blue-500/50 bg-blue-600/10 px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-600/20 dark:text-blue-300"
              >
                <Download className="h-3.5 w-3.5" />
                이 창 실행파일 (.bat) 받기
              </button>
              <button
                type="button"
                disabled={!command}
                onClick={() => void copyText('cmd', command)}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                {copiedKey === 'cmd' ? (
                  <Check className="h-3.5 w-3.5 text-emerald-500" />
                ) : (
                  <Terminal className="h-3.5 w-3.5" />
                )}
                {copiedKey === 'cmd' ? 'CMD 명령 복사됨' : 'Windows CMD 한 줄 복사'}
              </button>
              {scriptText && (
                <button
                  type="button"
                  onClick={() => void copyText('bat', scriptText)}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  {copiedKey === 'bat' ? (
                    <Check className="h-3.5 w-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {copiedKey === 'bat' ? '배치 전체 복사됨' : '.bat 코드 복사'}
                </button>
              )}
            </div>

            {!loadingScript && command && (
              <pre
                tabIndex={0}
                className="mt-2 max-h-20 overflow-x-auto rounded bg-slate-900 p-2 font-mono text-[10px] leading-relaxed text-slate-200 dark:bg-black/60"
              >
                {command}
              </pre>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleCompleteLogin('needs_login')}
            className="inline-flex items-center gap-1 rounded-md border border-amber-400/70 px-3 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-50 dark:border-amber-700 dark:text-amber-300 dark:hover:bg-amber-950/40"
          >
            <KeyRound className="h-3.5 w-3.5" />
            로그인 필요로 표시 (수동)
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              닫기
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleCompleteLogin('logged_in')}
              className="inline-flex items-center gap-1.5 rounded-md bg-emerald-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              {saving ? '저장 중...' : '저장 후 로그인 표시 (수동)'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
