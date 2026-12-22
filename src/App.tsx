import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import {
  Download,
  Globe,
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
import { OrchestrationPanel } from './components/OrchestrationPanel';
import type { RoleCounts } from './core/roles';
import {
  deduplicateJobsById,
  summarizeCumulativeTokenSavings,
  upsertJobInList,
} from './core/tokenBudget';

const MultiBrowserGrid = lazy(() =>
  import('./components/MultiBrowserGrid').then((m) => ({ default: m.MultiBrowserGrid }))
);
const LayoutBrowserView = lazy(() =>
  import('./components/LayoutBrowserView').then((m) => ({ default: m.LayoutBrowserView }))
);
const HistoryLogsView = lazy(() =>
  import('./components/HistoryLogsView').then((m) => ({ default: m.HistoryLogsView }))
);
const SlotConfigTable = lazy(() =>
  import('./components/SlotConfigTable').then((m) => ({ default: m.SlotConfigTable }))
);
const AdapterCalibrationView = lazy(() =>
  import('./components/AdapterCalibrationView').then((m) => ({ default: m.AdapterCalibrationView }))
);
const SlotConfigDrawer = lazy(() =>
  import('./components/SlotConfigDrawer').then((m) => ({ default: m.SlotConfigDrawer }))
);
const SlotLoginModal = lazy(() =>
  import('./components/SlotLoginModal').then((m) => ({ default: m.SlotLoginModal }))
);

const LazyPanelFallback: React.FC<{ label?: string }> = ({ label = '화면 불러오는 중...' }) => (
  <div
    role="status"
    aria-live="polite"
    className="rounded-lg border border-slate-200 bg-white p-6 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300"
  >
    {label}
  </div>
);

type NavSection = 'home' | 'browsers' | 'layout' | 'history' | 'advanced';

const NAV_ITEMS: Array<{ id: NavSection; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'home', label: '간편 실행', icon: Home },
  { id: 'browsers', label: '9창 브라우저', icon: Globe },
  { id: 'layout', label: '9창 배치 · 브라우저', icon: Monitor },
  { id: 'history', label: '실행 기록', icon: History },
  { id: 'advanced', label: '고급 설정', icon: Settings },
];

export default function App() {
  const [snapshot, setSnapshot] = useState<GridSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeNav, setActiveNav] = useState<NavSection>(() => {
    if (typeof window === 'undefined') return 'home';
    const saved = window.sessionStorage.getItem('mg9-active-nav');
    return saved === 'home' ||
      saved === 'browsers' ||
      saved === 'layout' ||
      saved === 'history' ||
      saved === 'advanced'
      ? saved
      : 'home';
  });
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [editingSlotId, setEditingSlotId] = useState<number | null>(null);
  const [loginModalSlotId, setLoginModalSlotId] = useState<number | null>(null);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);
  const [sseDisconnected, setSseDisconnected] = useState(false);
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
    if (typeof window !== 'undefined') {
      window.sessionStorage.setItem('mg9-active-nav', activeNav);
    }
  }, [activeNav]);

  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileNavOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [mobileNavOpen]);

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
      const normalized = { ...data, jobs: deduplicateJobsById(data.jobs) };
      setSnapshot(normalized);
      setLoadError(null);
      setActiveJobId((prev) => prev ?? normalized.jobs[0]?.id ?? null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '서버 상태를 불러오지 못했습니다.');
    } finally {
      setLoading(false);
    }
  }, []);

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
        setSseDisconnected(false);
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
            browsers?: GridSnapshot['browsers'];
            stats?: GridSnapshot['stats'][number];
            event?: GridSnapshot['events'][number];
          };
          if (msg.type === 'init' && msg.snapshot) {
            const normalized = {
              ...msg.snapshot,
              jobs: deduplicateJobsById(msg.snapshot.jobs),
            };
            setSnapshot(normalized);
            setLoadError(null);
            setLoading(false);
            setActiveJobId((prev) => prev ?? normalized.jobs[0]?.id ?? null);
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
            if (msg.type === 'browsers' && msg.browsers) {
              return { ...prev, browsers: msg.browsers };
            }
            if (msg.type === 'stats' && msg.slotId && msg.stats) {
              return { ...prev, stats: { ...prev.stats, [msg.slotId]: msg.stats } };
            }
            if (msg.type === 'job:update' && msg.job) {
              return { ...prev, jobs: upsertJobInList(prev.jobs, msg.job) };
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
          if (retryMs >= 2000) {
            setSseDisconnected(true);
          }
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
  };

  const handleQuickUpdateSlot = async (slotId: number, patch: Partial<SlotConfig>) => {
    try {
      await handleSaveSlot(slotId, patch);
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : '슬롯 설정을 저장하지 못했습니다.');
    }
  };

  const handleApplyRolePlan = async (counts: Partial<RoleCounts>) => {
    const res = await gridApi.applyRolePlan(counts);
    if (res.snapshot) {
      setSnapshot({
        ...res.snapshot,
        jobs: deduplicateJobsById(res.snapshot.jobs),
      });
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

  const handleEnableAllSlots = async () => {
    if (!snapshot) return;
    try {
      const disabled = snapshot.slots.filter((s) => !s.enabled);
      await Promise.all(disabled.map((s) => gridApi.updateSlot(s.id, { enabled: true })));
      await handleGridToggleAll(true);
      await fetchState();
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : '전체 슬롯 활성화에 실패했습니다.');
    }
  };

  const handleGridToggleAll = async (turnOn: boolean) => {
    try {
      const action = turnOn ? 'launch-all' : 'stop-all';
      const res = await gridApi.gridAction(action);
      if (res.snapshot) {
        setSnapshot({
          ...res.snapshot,
          jobs: deduplicateJobsById(res.snapshot.jobs),
        });
      }
      flashNotice(
        turnOn ? '켜진 AI 슬롯을 모두 준비 상태로 전환했습니다.' : '모든 AI 슬롯을 일시 종료했습니다.'
      );
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : '전체 슬롯 제어에 실패했습니다.');
    }
  };

  const handleApplyLayout = async (layout: LayoutPreset, monitorIndex: number, gap: number) => {
    try {
      const res = await gridApi.gridAction('layout', { layout, monitorIndex, gap });
      if (res.config) {
        setSnapshot((prev) => (prev ? { ...prev, config: res.config! } : prev));
      }
      flashNotice(`화면 배치가 ${layout}으로 변경되었습니다.`);
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : '화면 배치 변경에 실패했습니다.');
    }
  };

  const handleStartJob = async (payload: {
    mode: OrchestrationMode;
    goal: string;
    engine: 'gemini' | 'mock';
    tokenMode?: 'eco_1_9' | 'balanced' | 'standard';
    slots: number[];
    commanderSlot: number;
    mergerSlot: number;
    debateRoles?: Partial<Record<'A' | 'B' | 'C' | 'D' | 'E', number>>;
    injectDebateRejection?: boolean;
  }) => {
    const res = await gridApi.createJob(payload);
    setActiveJobId(res.jobId);
    setSnapshot((prev) => (prev ? { ...prev, jobs: upsertJobInList(prev.jobs, res.job) } : prev));
  };

  const handleCancelJob = async (jobId: string) => {
    try {
      await gridApi.cancelJob(jobId);
      flashNotice('진행 중인 작업을 중지했습니다.');
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : '작업 중지에 실패했습니다.');
    }
  };

  const handleFeedback = async (jobId: string, taskId: string, good: boolean) => {
    try {
      await gridApi.sendFeedback(jobId, taskId, good);
      await fetchState();
      flashNotice('평가 의견이 반영되었습니다.');
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : '평가 저장에 실패했습니다.');
    }
  };

  const triggerTextFileDownload = (filename: string, content: string) => {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleDownloadBatch = async () => {
    try {
      const res = await fetch('/api/export/batch?format=json');
      if (!res.ok) throw new Error('배치 스크립트 생성 실패');
      const data = (await res.json()) as { filename: string; script: string };
      triggerTextFileDownload(data.filename || 'start-multigrid9.bat', data.script);
      flashNotice('Windows 9창 실행 파일(start-multigrid9.bat)을 내려받았습니다. PC에서 더블클릭해 실행하세요.');
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : '실행 파일 다운로드에 실패했습니다.');
    }
  };

  const handleLaunchAllPC = async () => {
    if (
      typeof window !== 'undefined' &&
      window.multiGridDesktop?.isElectron &&
      window.multiGridDesktop.launchAllBrowsers &&
      snapshot
    ) {
      try {
        const items = snapshot.slots
          .filter((s) => s.enabled)
          .map((s) => {
            const site = snapshot.sites[s.siteId];
            return {
              slotId: s.id,
              exePath: s.browserPath,
              url: s.loginUrl || site?.url || 'https://example.com',
              profileDir: s.profileDir,
              cdpPort: snapshot.config.basePort + s.id - 1,
            };
          });
        const res = await window.multiGridDesktop.launchAllBrowsers(items);
        if (res.launched > 0) {
          flashNotice(`PC에 설치된 브라우저 창 ${res.launched}개를 독립 세션으로 실행했습니다.`);
          return;
        }
      } catch (err) {
        flashNotice(err instanceof Error ? err.message : '네이티브 브라우저 실행에 실패했습니다.');
      }
    }
    await handleDownloadBatch();
  };

  const handleDownloadScannerBat = async () => {
    try {
      const res = await fetch('/api/export/browser-scanner?format=json');
      if (!res.ok) throw new Error('브라우저 자동 검색 스크립트 생성 실패');
      const data = (await res.json()) as { filename: string; script: string };
      triggerTextFileDownload(data.filename || 'scan-pc-browsers.bat', data.script);
      flashNotice(
        'Windows PC 브라우저 검색기(scan-pc-browsers.bat)를 내려받았습니다. 실행 후 복사된 JSON을 가져오기에 붙여넣으세요.'
      );
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : '검색기 다운로드에 실패했습니다.');
    }
  };

  const handleDownloadExeBuilderBat = async () => {
    try {
      const res = await fetch('/api/export/exe-builder?format=json');
      if (!res.ok) throw new Error('Windows .exe 빌드 스크립트 생성 실패');
      const data = (await res.json()) as { filename: string; script: string };
      triggerTextFileDownload(data.filename || 'build-multiweb-grid9-exe.bat', data.script);
      flashNotice(
        'Windows .exe 설치 파일 빌드 스크립트(build-multiweb-grid9-exe.bat)를 내려받았습니다. 프로젝트 폴더에서 실행하세요.'
      );
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : '빌드 스크립트 다운로드에 실패했습니다.');
    }
  };

  const handleScanBrowsers = async () => {
    const res = await gridApi.scanBrowsers();
    setSnapshot((prev) => (prev ? { ...prev, browsers: res.browsers } : prev));
    return res;
  };

  const handleImportBrowsers = async (
    list: Parameters<typeof gridApi.importBrowsers>[0]
  ) => {
    const res = await gridApi.importBrowsers(list);
    setSnapshot((prev) => (prev ? { ...prev, browsers: res.browsers } : prev));
    flashNotice(`PC 브라우저 ${res.importedCount}종을 목록에 반영했습니다.`);
    return res;
  };

  const handleAddCustomBrowser = async (
    payload: Parameters<typeof gridApi.addCustomBrowser>[0]
  ) => {
    const res = await gridApi.addCustomBrowser(payload);
    setSnapshot((prev) => (prev ? { ...prev, browsers: res.browsers } : prev));
    flashNotice(`브라우저 '${res.browser.name}'이(가) 등록되었습니다.`);
    return res;
  };

  const handleRemoveCustomBrowser = async (id: string) => {
    const res = await gridApi.removeCustomBrowser(id);
    setSnapshot((prev) => (prev ? { ...prev, browsers: res.browsers } : prev));
    flashNotice('사용자 등록 브라우저가 삭제되었습니다.');
  };

  const handleAutoAssignBrowsers = async (
    strategy: 'round-robin' | 'single',
    browserId?: string,
    installedOnly?: boolean
  ) => {
    const res = await gridApi.autoAssignBrowsers({ strategy, browserId, installedOnly });
    const usedBrowsers = Array.from(new Set(res.slots.map((s) => s.browserId)));
    setSnapshot((prev) =>
      res.snapshot
        ? { ...res.snapshot, jobs: deduplicateJobsById(res.snapshot.jobs) }
        : prev
          ? { ...prev, slots: res.slots }
          : prev
    );
    flashNotice(`9개 슬롯에 브라우저(${usedBrowsers.join(', ')})를 배정했습니다.`);
    return { updatedCount: res.slots.length, usedBrowsers };
  };

  const handleDownloadSlotBatch = async (slotId: number) => {
    try {
      const res = await fetch(`/api/export/slot-batch/${slotId}?format=json`);
      if (!res.ok) throw new Error('단독 실행 파일 생성 실패');
      const data = (await res.json()) as { filename: string; script: string };
      triggerTextFileDownload(data.filename || `slot-0${slotId}-login.bat`, data.script);
      flashNotice(`슬롯 #${slotId} 단독 로그인 실행 파일(${data.filename})을 내려받았습니다.`);
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : '단독 실행 파일 다운로드에 실패했습니다.');
    }
  };

  const handleDownloadBundle = async () => {
    try {
      const bundle = await gridApi.getBundle();
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'multiweb-grid-9-config-bundle.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : '설정 번들 다운로드에 실패했습니다.');
    }
  };

  if (loading) {
    return (
      <div
        role="status"
        aria-live="polite"
        aria-busy="true"
        data-testid="app-loading-skeleton"
        className="flex min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100"
      >
        <div className="hidden w-56 shrink-0 border-r border-slate-200 bg-white p-5 lg:block dark:border-slate-800 dark:bg-slate-900">
          <div className="text-base font-bold tracking-tight">MultiWeb Grid 9</div>
          <div className="mt-6 space-y-2">
            <div className="h-9 rounded-md bg-slate-200/80 dark:bg-slate-800 animate-pulse" />
            <div className="h-9 rounded-md bg-slate-200/60 dark:bg-slate-800/70 animate-pulse" />
            <div className="h-9 rounded-md bg-slate-200/60 dark:bg-slate-800/70 animate-pulse" />
            <div className="h-9 rounded-md bg-slate-200/60 dark:bg-slate-800/70 animate-pulse" />
          </div>
        </div>
        <div className="flex-1">
          <div className="flex h-14 items-center justify-between border-b border-slate-200 bg-white px-4 sm:px-6 dark:border-slate-800 dark:bg-slate-900">
            <span className="text-sm font-semibold">MultiWeb Grid 9 불러오는 중...</span>
            <div className="h-7 w-32 rounded-md bg-slate-200 dark:bg-slate-800 animate-pulse" />
          </div>
          <div className="mx-auto max-w-[1360px] space-y-5 p-4 sm:p-6">
            <div className="h-44 rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 animate-pulse" />
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {Array.from({ length: 9 }).map((_, idx) => (
                <div
                  key={idx}
                  className="h-36 rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 animate-pulse"
                />
              ))}
            </div>
          </div>
        </div>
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

  const enabledSlotCount = snapshot.slots.filter((s) => s.enabled).length;
  const readyCount = Object.values(snapshot.runtimes).filter(
    (r) => r.state === 'READY' || r.state === 'GENERATING' || r.state === 'SENDING' || r.state === 'EXTRACTING'
  ).length;
  const cumulativeSavings = summarizeCumulativeTokenSavings(snapshot.jobs);
  const activeJob = snapshot.jobs.find((j) => j.id === activeJobId) ?? snapshot.jobs[0] ?? null;
  const activeNavLabel = NAV_ITEMS.find((n) => n.id === activeNav)?.label ?? '';
  const editingSlot =
    editingSlotId !== null ? snapshot.slots.find((s) => s.id === editingSlotId) ?? null : null;
  const loginModalSlot =
    loginModalSlotId !== null ? snapshot.slots.find((s) => s.id === loginModalSlotId) ?? null : null;

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-blue-600 focus:px-3 focus:py-2 focus:text-xs focus:font-semibold focus:text-white focus:shadow-lg"
      >
        본문으로 바로가기
      </a>
      {/* 좌측 심플 사이드바 */}
      <aside
        aria-label="사이드바 내비게이션"
        className={`fixed inset-y-0 left-0 z-40 flex w-56 flex-col border-r border-slate-200 bg-white transition-transform duration-200 dark:border-slate-800 dark:bg-slate-900 lg:sticky lg:top-0 lg:h-screen lg:translate-x-0 ${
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
            <span>사용 설정된 슬롯</span>
            <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
              {enabledSlotCount} / 9
            </span>
          </div>

          {cumulativeSavings.jobsMeasured > 0 ? (
            <div
              data-testid="cumulative-token-savings"
              className="rounded-md border border-emerald-200/80 bg-emerald-50/70 px-2.5 py-2 dark:border-emerald-900/60 dark:bg-emerald-950/35"
            >
              <div className="flex items-center justify-between text-[11px] font-semibold text-emerald-800 dark:text-emerald-300">
                <span>누적 추정 절감</span>
                <span className="font-mono tabular-nums">1/{cumulativeSavings.avgReductionFactor}</span>
              </div>
              <div className="mt-1 font-mono text-xs font-bold text-emerald-900 dark:text-emerald-200 tabular-nums">
                약 {cumulativeSavings.totalSavedTokens.toLocaleString()} tok 절감(추정)
              </div>
              <div className="mt-0.5 text-[10px] text-emerald-700/90 dark:text-emerald-400">
                실사용 {cumulativeSavings.totalActualTokens.toLocaleString()} tok(실측) · 평균 약{' '}
                {cumulativeSavings.avgSavingsPercent}% 절감(추정) · Gemini {cumulativeSavings.jobsMeasured}회
              </div>
            </div>
          ) : (
            <div
              data-testid="cumulative-token-savings"
              className="rounded-md border border-slate-200 bg-slate-50/80 px-2.5 py-2 dark:border-slate-800 dark:bg-slate-950/50"
            >
              <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                누적 추정 절감
              </div>
              <div className="mt-0.5 font-mono text-xs font-semibold text-slate-600 dark:text-slate-400 tabular-nums">
                0 tok
              </div>
              <div className="mt-0.5 text-[10px] text-slate-500 dark:text-slate-400">
                Gemini 실시간 완료 후 집계 (체험·취소 제외)
              </div>
            </div>
          )}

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
              <span className="hidden text-slate-500 sm:inline dark:text-slate-400 whitespace-nowrap">MultiWeb Grid 9</span>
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
              onClick={() => void handleDownloadBatch()}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 sm:px-3 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              <span className="sm:hidden">9창 열기 (.bat)</span>
              <span className="hidden sm:inline">Windows 9창 열기 (.bat)</span>
            </button>
          </div>
        </header>

        <main id="main-content" tabIndex={-1} className="mx-auto w-full max-w-[1360px] flex-1 space-y-5 p-4 sm:p-6 focus:outline-none">
          {sseDisconnected && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-300 bg-amber-50 px-4 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-200"
            >
              <span>실시간 연결이 일시 중단되어 자동 재연결 중입니다.</span>
              <button
                type="button"
                onClick={() => void fetchState()}
                className="rounded border border-amber-400 px-2.5 py-1 font-medium hover:bg-amber-100 dark:border-amber-700 dark:hover:bg-amber-900/50"
              >
                상태 새로고침
              </button>
            </div>
          )}

          {bannerMsg && (
            <div
              role="status"
              aria-live="polite"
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
                    <span>1. 아래 9칸에서 역할·AI·브라우저 고르기</span>
                    <span aria-hidden="true" className="text-slate-400 dark:text-slate-600">→</span>
                    <span>2. &lsquo;사이트 열기&rsquo;로 직접 로그인 후 수동 표시 기록(자동 확인 불가)</span>
                    <span aria-hidden="true" className="text-slate-400 dark:text-slate-600">→</span>
                    <span>3. 바로 아래에서 체험 예시 또는 Gemini 실시간 선택 후 실행</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setShowGuide(false);
                      window.localStorage.setItem('mg9-hide-guide', '1');
                    }}
                    className="text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 whitespace-nowrap"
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
                onEnableAllSlots={handleEnableAllSlots}
              />

              {/* 2순위: 9개 AI 슬롯 간편 설정 그리드 */}
              <section className="space-y-3" aria-label="9개 AI 브라우저 슬롯">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      9개 AI 창 · 계정 로그인 &amp; 역할 구성
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      창마다 에이전트 역할과 계정 ID를 설정하고, &lsquo;사이트 열기&rsquo;로 서비스에 바로 이동하거나 &lsquo;로그인 도우미&rsquo;·&lsquo;창 (.bat)&rsquo;으로 독립 세션 로그인을 준비하세요.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setActiveNav('browsers')}
                      className="inline-flex items-center gap-1.5 rounded-md border border-blue-300 bg-blue-50 px-2.5 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300 dark:hover:bg-blue-950 whitespace-nowrap"
                    >
                      <Globe className="h-3.5 w-3.5" />
                      9창 브라우저로 보기
                    </button>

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
                  onQuickUpdateSlot={handleQuickUpdateSlot}
                  onEditSlot={(slot) => setEditingSlotId(slot.id)}
                  onOpenLoginModal={(slot) => setLoginModalSlotId(slot.id)}
                  onDownloadSlotBatch={handleDownloadSlotBatch}
                  onSlotAction={(slotId, action) => void handleSlotAction(slotId, action)}
                />
              </section>
            </>
          )}

          {activeNav === 'browsers' && (
            <Suspense fallback={<LazyPanelFallback label="9창 브라우저 화면 불러오는 중..." />}>
              <MultiBrowserGrid
                slots={snapshot.slots}
                runtimes={snapshot.runtimes}
                sites={snapshot.sites}
                browsers={snapshot.browsers}
                layout={snapshot.config.layout}
                onChangeLayout={(preset) =>
                  void handleApplyLayout(preset, snapshot.config.monitorIndex, snapshot.config.gap)
                }
                onQuickUpdateSlot={handleQuickUpdateSlot}
                onEditSlot={(slot) => setEditingSlotId(slot.id)}
                onOpenLoginModal={(slot) => setLoginModalSlotId(slot.id)}
                onDownloadSlotBatch={handleDownloadSlotBatch}
                onLaunchAllPC={handleLaunchAllPC}
                onOpenBrowserScanner={() => setActiveNav('layout')}
              />
            </Suspense>
          )}

          {activeNav === 'layout' && (
            <Suspense fallback={<LazyPanelFallback label="9창 배치 · 브라우저 화면 불러오는 중..." />}>
              <LayoutBrowserView
                config={snapshot.config}
                browsers={snapshot.browsers}
                slots={snapshot.slots}
                sites={snapshot.sites}
                onApplyLayout={handleApplyLayout}
                onDownloadBundle={handleDownloadBundle}
                onScanBrowsers={handleScanBrowsers}
                onImportBrowsers={handleImportBrowsers}
                onAddCustomBrowser={handleAddCustomBrowser}
                onRemoveCustomBrowser={handleRemoveCustomBrowser}
                onAutoAssignBrowsers={handleAutoAssignBrowsers}
                onDownloadScannerBat={handleDownloadScannerBat}
                onDownloadExeBuilderBat={handleDownloadExeBuilderBat}
                onOpenMultiBrowser={() => setActiveNav('browsers')}
              />
            </Suspense>
          )}

          {activeNav === 'history' && (
            <Suspense fallback={<LazyPanelFallback label="실행 기록 화면 불러오는 중..." />}>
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
            </Suspense>
          )}

          {activeNav === 'advanced' && (
            <Suspense fallback={<LazyPanelFallback label="고급 설정 화면 불러오는 중..." />}>
              <div className="space-y-6">
                <section className="space-y-2">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    9개 슬롯 일괄 편집표
                  </h2>
                  <SlotConfigTable
                    slots={snapshot.slots}
                    browsers={snapshot.browsers}
                    sites={snapshot.sites}
                    onUpdateSlot={handleQuickUpdateSlot}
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
            </Suspense>
          )}
        </main>
      </div>

      {/* 슬롯 상세 설정 드로어 */}
      {editingSlot && (
        <Suspense fallback={null}>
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
        </Suspense>
      )}

      {/* 개별 창 계정 로그인 도우미 모달 */}
      {loginModalSlot && (
        <Suspense fallback={null}>
          <SlotLoginModal
            slot={loginModalSlot}
            site={snapshot.sites[loginModalSlot.siteId]}
            onClose={() => setLoginModalSlotId(null)}
            onSave={handleSaveSlot}
            onDownloadSlotBatch={handleDownloadSlotBatch}
          />
        </Suspense>
      )}
    </div>
  );
}
