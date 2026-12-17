import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Download,
  History,
  Home,
  Menu,
  Monitor,
  Moon,
  Power,
  Settings,
  Sun,
  X,
} from 'lucide-react';
import { gridApi, type GridSnapshot } from './api';
import type { LayoutPreset, OrchestrationMode, SlotConfig } from './core/types';
import { SlotGrid } from './components/SlotGrid';
import { RoleTeamAllocator } from './components/RoleTeamAllocator';
import { SlotConfigDrawer } from './components/SlotConfigDrawer';
import { SlotConfigTable } from './components/SlotConfigTable';
import { OrchestrationPanel } from './components/OrchestrationPanel';
import { LayoutBrowserView } from './components/LayoutBrowserView';
import { AdapterCalibrationView } from './components/AdapterCalibrationView';
import { HistoryLogsView } from './components/HistoryLogsView';
import type { RoleCounts } from './core/roles';

type NavSection = 'home' | 'layout' | 'history' | 'advanced';

const NAV_ITEMS: Array<{ id: NavSection; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'home', label: '간편 실행', icon: Home },
  { id: 'layout', label: '9창 배치 · 브라우저', icon: Monitor },
  { id: 'history', label: '실행 기록', icon: History },
  { id: 'advanced', label: '고급 설정', icon: Settings },
];

export default function App() {
  const [snapshot, setSnapshot] = useState<GridSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeNav, setActiveNav] = useState<NavSection>('home');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [editingSlotId, setEditingSlotId] = useState<number | null>(null);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);
  const bannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [showGuide, setShowGuide] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    return window.localStorage.getItem('mg9-hide-guide') !== '1';
  });

  const [darkMode, setDarkMode] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    const saved = window.localStorage.getItem('mg9-theme');
    return saved ? saved === 'dark' : true;
  });

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    window.localStorage.setItem('mg9-theme', darkMode ? 'dark' : 'light');
  }, [darkMode]);

  useEffect(() => {
    return () => {
      if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
    };
  }, []);

  const flashNotice = useCallback((msg: string) => {
    setBannerMsg(msg);
    if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
    bannerTimerRef.current = setTimeout(() => {
      setBannerMsg(null);
      bannerTimerRef.current = null;
    }, 3200);
  }, []);

  const fetchState = useCallback(async () => {
    try {
      const data = await gridApi.getState();
      setSnapshot(data);
      setLoadError(null);
      if (data.jobs.length > 0 && !activeJobId) {
        setActiveJobId(data.jobs[0].id);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '서버 상태를 불러오지 못했습니다.');
    } finally {
      setLoading(false);
    }
  }, [activeJobId]);

  useEffect(() => {
    void fetchState();
  }, [fetchState]);

  // SSE 실시간 스트림 + 지수 백오프 재연결
  useEffect(() => {
    let es: EventSource | null = null;
    let retryMs = 1000;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let closed = false;

    const connect = () => {
      if (closed) return;
      es = new EventSource('/api/stream');
      es.onmessage = (ev) => {
        retryMs = 1000;
        try {
          const msg = JSON.parse(ev.data) as {
            type: string;
            snapshot?: GridSnapshot;
            job?: GridSnapshot['jobs'][number];
            runtime?: GridSnapshot['runtimes'][number];
            slotId?: number;
            slot?: SlotConfig;
            config?: GridSnapshot['config'];
            site?: GridSnapshot['sites'][string];
            stats?: GridSnapshot['stats'][number];
            event?: GridSnapshot['events'][number];
          };
          if (msg.type === 'init' && msg.snapshot) {
            setSnapshot(msg.snapshot);
            return;
          }
          setSnapshot((prev) => {
            if (!prev) return prev;
            if (msg.type === 'pane:state' && msg.slotId && msg.runtime) {
              return { ...prev, runtimes: { ...prev.runtimes, [msg.slotId]: msg.runtime } };
            }
            if (msg.type === 'slot' && msg.slot && msg.runtime) {
              return {
                ...prev,
                slots: prev.slots.map((s) => (s.id === msg.slot!.id ? msg.slot! : s)),
                runtimes: { ...prev.runtimes, [msg.slot.id]: msg.runtime },
              };
            }
            if (msg.type === 'config' && msg.config) {
              return { ...prev, config: msg.config };
            }
            if (msg.type === 'site' && msg.site) {
              return { ...prev, sites: { ...prev.sites, [msg.site.id]: msg.site } };
            }
            if (msg.type === 'stats' && msg.slotId && msg.stats) {
              return { ...prev, stats: { ...prev.stats, [msg.slotId]: msg.stats } };
            }
            if (msg.type === 'job:update' && msg.job) {
              const exists = prev.jobs.some((j) => j.id === msg.job!.id);
              const nextJobs = exists
                ? prev.jobs.map((j) => (j.id === msg.job!.id ? msg.job! : j))
                : [msg.job, ...prev.jobs];
              return { ...prev, jobs: nextJobs };
            }
            if (msg.type === 'log' && msg.event) {
              return { ...prev, events: [...prev.events.slice(-119), msg.event] };
            }
            return prev;
          });
        } catch {
          // 잘못된 SSE 프레임 무시
        }
      };
      es.onerror = () => {
        es?.close();
        if (!closed) {
          retryTimer = setTimeout(() => {
            retryMs = Math.min(30000, retryMs * 2);
            connect();
          }, retryMs);
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      es?.close();
    };
  }, []);

  const handleSaveSlot = async (slotId: number, patch: Partial<SlotConfig>) => {
    try {
      const res = await gridApi.updateSlot(slotId, patch);
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              slots: prev.slots.map((s) => (s.id === slotId ? res.slot : s)),
              runtimes: { ...prev.runtimes, [slotId]: res.runtime },
            }
          : prev
      );
      flashNotice(`슬롯 #${slotId} 설정이 바로 저장되었습니다.`);
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : '슬롯 설정을 저장하지 못했습니다.');
    }
  };

  const handleApplyRolePlan = async (counts: Partial<RoleCounts>) => {
    const res = await gridApi.applyRolePlan(counts);
    if (res.snapshot) {
      setSnapshot(res.snapshot);
    }
    flashNotice('9개 AI 창의 에이전트 역할 편성이 적용되었습니다.');
  };

  const handleSlotAction = async (slotId: number, action: string) => {
    try {
      const res = await gridApi.slotAction(slotId, action);
      setSnapshot((prev) =>
        prev ? { ...prev, runtimes: { ...prev.runtimes, [slotId]: res.runtime } } : prev
      );
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : '슬롯 제어 오류');
    }
  };

  const handleGridToggleAll = async (turnOn: boolean) => {
    const action = turnOn ? 'launch-all' : 'stop-all';
    const res = await gridApi.gridAction(action);
    if (res.snapshot) setSnapshot(res.snapshot);
    flashNotice(turnOn ? '켜진 AI 슬롯을 모두 준비 상태로 전환했습니다.' : '모든 AI 슬롯을 일시 종료했습니다.');
  };

  const handleApplyLayout = async (layout: LayoutPreset, monitorIndex: number, gap: number) => {
    const res = await gridApi.gridAction('layout', { layout, monitorIndex, gap });
    if (res.config) {
      setSnapshot((prev) => (prev ? { ...prev, config: res.config! } : prev));
    }
    flashNotice(`화면 배치가 ${layout}으로 변경되었습니다.`);
  };

  const handleStartJob = async (payload: {
    mode: OrchestrationMode;
    goal: string;
    engine: 'gemini' | 'mock';
    slots: number[];
    commanderSlot: number;
    mergerSlot: number;
    debateRoles?: Partial<Record<'A' | 'B' | 'C' | 'D' | 'E', number>>;
    injectDebateRejection?: boolean;
  }) => {
    const res = await gridApi.createJob(payload);
    setActiveJobId(res.jobId);
    setSnapshot((prev) => (prev ? { ...prev, jobs: [res.job, ...prev.jobs] } : prev));
  };

  const handleCancelJob = async (jobId: string) => {
    await gridApi.cancelJob(jobId);
    flashNotice('진행 중인 작업을 중지했습니다.');
  };

  const handleFeedback = async (jobId: string, taskId: string, good: boolean) => {
    await gridApi.sendFeedback(jobId, taskId, good);
    await fetchState();
    flashNotice('평가 의견이 반영되었습니다.');
  };

  const handleDownloadBatch = () => {
    const a = document.createElement('a');
    a.href = '/api/export/batch';
    a.download = 'start-multigrid9.bat';
    a.click();
    flashNotice('Windows 9창 실행 파일(start-multigrid9.bat)을 내려받았습니다. PC에서 더블클릭해 실행하세요.');
  };

  const handleDownloadBundle = async () => {
    const bundle = await gridApi.getBundle();
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'multiweb-grid-9-config-bundle.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-600 dark:bg-slate-950 dark:text-slate-300">
        MultiWeb Grid 9를 불러오는 중...
      </div>
    );
  }

  if (loadError || !snapshot) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-slate-50 px-6 text-center dark:bg-slate-950">
        <p className="text-sm font-medium text-red-600 dark:text-red-400">
          {loadError || '데이터를 불러오지 못했습니다.'}
        </p>
        <button
          type="button"
          onClick={() => void fetchState()}
          className="rounded-md bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
        >
          다시 시도
        </button>
      </div>
    );
  }

  const readyCount = Object.values(snapshot.runtimes).filter(
    (r) => r.state === 'READY' || r.state === 'GENERATING' || r.state === 'SENDING' || r.state === 'EXTRACTING'
  ).length;
  const activeJob = snapshot.jobs.find((j) => j.id === activeJobId) ?? snapshot.jobs[0] ?? null;
  const activeNavLabel = NAV_ITEMS.find((n) => n.id === activeNav)?.label ?? '';
  const editingSlot =
    editingSlotId !== null ? snapshot.slots.find((s) => s.id === editingSlotId) ?? null : null;

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* 좌측 심플 사이드바 */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-56 flex-col border-r border-slate-200 bg-white transition-transform duration-200 dark:border-slate-800 dark:bg-slate-900 lg:static lg:translate-x-0 ${
          mobileNavOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex h-14 items-center justify-between border-b border-slate-200 px-5 dark:border-slate-800">
          <span className="text-base font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0">
            MultiWeb Grid 9
          </span>
          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            aria-label="메뉴 닫기"
            className="rounded p-1 text-slate-500 hover:bg-slate-100 lg:hidden dark:text-slate-400 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="flex-1 space-y-1 px-3 py-4" aria-label="주 메뉴">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeNav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveNav(item.id);
                  setMobileNavOpen(false);
                }}
                aria-current={active ? 'page' : undefined}
                className={`flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="space-y-3 border-t border-slate-200 p-4 text-xs dark:border-slate-800">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
            <span>준비된 AI</span>
            <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
              {readyCount} / 9
            </span>
          </div>

          <button
            type="button"
            onClick={() => setDarkMode((d) => !d)}
            className="flex w-full items-center justify-center gap-2 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            {darkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            {darkMode ? '밝은 화면' : '어두운 화면'}
          </button>
        </div>
      </aside>

      {mobileNavOpen && (
        <div
          onClick={() => setMobileNavOpen(false)}
          className="fixed inset-0 z-30 bg-slate-950/50 lg:hidden"
          aria-hidden="true"
        />
      )}

      {/* 우측 메인 워크스페이스 */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-4 border-b border-slate-200 bg-white/95 px-4 backdrop-blur-xs sm:px-6 dark:border-slate-800 dark:bg-slate-900/95">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="메뉴 열기"
              className="rounded-md p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex min-w-0 items-center gap-2 text-sm">
              <span className="hidden text-slate-400 sm:inline whitespace-nowrap">MultiWeb Grid 9</span>
              <span className="hidden text-slate-300 sm:inline dark:text-slate-700" aria-hidden="true">/</span>
              <h1 className="truncate font-semibold text-slate-900 dark:text-slate-100">
                {activeNavLabel}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleGridToggleAll(readyCount === 0)}
              aria-label={readyCount > 0 ? '전체 끄기' : '전체 켜기'}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 sm:px-3 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <Power className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{readyCount > 0 ? '전체 끄기' : '전체 켜기'}</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadBatch}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 sm:px-3 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              <span className="sm:hidden">9창 열기 (.bat)</span>
              <span className="hidden sm:inline">Windows 9창 열기 (.bat)</span>
            </button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1360px] flex-1 space-y-5 p-4 sm:p-6">
          {bannerMsg && (
            <div
              role="status"
              className="rounded-md border border-blue-200 bg-blue-50 px-4 py-2.5 text-xs font-medium text-blue-800 dark:border-blue-900/70 dark:bg-blue-950/60 dark:text-blue-200"
            >
              {bannerMsg}
            </div>
          )}

          {activeNav === 'home' && (
            <>
              {/* 3단계 초간단 사용 가이드 (한 줄 요약 · 닫기 가능) */}
              {showGuide && (
                <section
                  aria-label="3단계 간편 사용법"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 text-xs dark:border-slate-800 dark:bg-slate-900"
                >
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-700 dark:text-slate-200">
                    <span className="font-semibold text-blue-600 dark:text-blue-400">간편 사용법</span>
                    <span>1. 아래 9칸에서 AI·브라우저 고르기</span>
                    <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">→</span>
                    <span>2. 상단 &lsquo;Windows 9창 열기&rsquo; 실행 후 각 창 로그인</span>
                    <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">→</span>
                    <span>3. 바로 아래에 할 일 적고 실행</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setShowGuide(false);
                      window.localStorage.setItem('mg9-hide-guide', '1');
                    }}
                    className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 whitespace-nowrap"
                  >
                    안내 숨기기
                  </button>
                </section>
              )}

              {/* 1순위: 작업 입력 & 통합 결과 (가장 먼저 보이도록 최상단 배치) */}
              <OrchestrationPanel
                config={snapshot.config}
                slots={snapshot.slots}
                runtimes={snapshot.runtimes}
                sites={snapshot.sites}
                activeJob={activeJob}
                onStartJob={handleStartJob}
                onCancelJob={handleCancelJob}
                onFeedback={handleFeedback}
              />

              {/* 2순위: 9개 AI 슬롯 간편 설정 그리드 */}
              <section className="space-y-3" aria-label="9개 AI 브라우저 슬롯">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      9개 AI 창 · 계정 로그인 &amp; 역할 구성
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      창마다 에이전트 역할과 로그인 계정 ID를 입력하고, &lsquo;로그인 열기&rsquo; 또는 &lsquo;창 (.bat)&rsquo;으로 독립 세션 로그인을 완료하세요.
                    </p>
                  </div>

                  <div
                    className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-1 dark:bg-slate-800"
                    role="group"
                    aria-label="창 배치 모양"
                  >
                    {(['3x3', '4+5', '1+8'] as const).map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => void handleApplyLayout(preset, snapshot.config.monitorIndex, snapshot.config.gap)}
                        className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                          snapshot.config.layout === preset
                            ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                            : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                        }`}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </div>

                <RoleTeamAllocator
                  slots={snapshot.slots}
                  onApplyRolePlan={handleApplyRolePlan}
                />

                <SlotGrid
                  slots={snapshot.slots}
                  runtimes={snapshot.runtimes}
                  sites={snapshot.sites}
                  browsers={snapshot.browsers}
                  commanderSlot={snapshot.config.commanderSlot}
                  layout={snapshot.config.layout}
                  onQuickUpdateSlot={handleSaveSlot}
                  onEditSlot={(slot) => setEditingSlotId(slot.id)}
                  onSlotAction={(slotId, action) => void handleSlotAction(slotId, action)}
                />
              </section>
            </>
          )}

          {activeNav === 'layout' && (
            <LayoutBrowserView
              config={snapshot.config}
              browsers={snapshot.browsers}
              slots={snapshot.slots}
              sites={snapshot.sites}
              onApplyLayout={handleApplyLayout}
              onDownloadBundle={handleDownloadBundle}
            />
          )}

          {activeNav === 'history' && (
            <HistoryLogsView
              jobs={snapshot.jobs}
              events={snapshot.events}
              slots={snapshot.slots}
              sites={snapshot.sites}
              onSelectJobInWorkspace={(jobId) => {
                setActiveJobId(jobId);
                setActiveNav('home');
              }}
            />
          )}

          {activeNav === 'advanced' && (
            <div className="space-y-6">
              <section className="space-y-2">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  9개 슬롯 일괄 편집표
                </h2>
                <SlotConfigTable
                  slots={snapshot.slots}
                  browsers={snapshot.browsers}
                  sites={snapshot.sites}
                  onUpdateSlot={handleSaveSlot}
                />
              </section>

              <section className="space-y-2">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  사이트 어댑터 · 셀렉터 보정
                </h2>
                <AdapterCalibrationView
                  sites={snapshot.sites}
                  onSaveSite={async (siteId, patch) => {
                    const res = await gridApi.updateSite(siteId, patch);
                    setSnapshot((prev) =>
                      prev ? { ...prev, sites: { ...prev.sites, [siteId]: res.site } } : prev
                    );
                    flashNotice(`${res.site.name} 어댑터 설정이 저장되었습니다.`);
                  }}
                />
              </section>
            </div>
          )}
        </main>
      </div>

      {/* 슬롯 상세 설정 드로어 */}
      {editingSlot && (
        <SlotConfigDrawer
          slot={editingSlot}
          browsers={snapshot.browsers}
          sites={snapshot.sites}
          onClose={() => setEditingSlotId(null)}
          onSave={handleSaveSlot}
          onResetProfile={async (slotId) => {
            await handleSlotAction(slotId, 'reset-profile');
            flashNotice(`슬롯 #${slotId} 프로필 초기화가 기록되었습니다.`);
          }}
        />
      )}
    </div>
  );
}
