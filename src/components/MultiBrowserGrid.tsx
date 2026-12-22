import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Crosshair,
  Eye,
  ExternalLink,
  Globe,
  Home,
  Loader2,
  Lock,
  Maximize2,
  Minimize2,
  Monitor,
  OctagonX,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import { gridApi, type LivePaneMeta } from '../api';
import type {
  DetectedBrowser,
  LayoutPreset,
  SiteAdapterConfig,
  SlotConfig,
  SlotRuntime,
} from '../core/types';
import { AGENT_ROLE_META, isSafeHttpUrl, resolveSafeSlotLinkUrl } from '../core/roles';
import {
  buildWebviewInjectPromptScript,
  type DetectedInputTarget,
  type PanePageState,
} from '../core/aiInputDetector';

interface MultiBrowserGridProps {
  slots: SlotConfig[];
  runtimes: Record<number, SlotRuntime>;
  sites: Record<string, SiteAdapterConfig>;
  browsers: DetectedBrowser[];
  layout: LayoutPreset;
  onChangeLayout: (layout: LayoutPreset) => void;
  onQuickUpdateSlot: (slotId: number, patch: Partial<SlotConfig>) => Promise<void>;
  onEditSlot: (slot: SlotConfig) => void;
  onOpenLoginModal: (slot: SlotConfig) => void;
  onDownloadSlotBatch: (slotId: number) => Promise<void>;
  onLaunchAllPC: () => Promise<void>;
  onOpenBrowserScanner: () => void;
}

interface PaneNavState {
  history: string[];
  index: number;
  addressDraft: string;
  reloadKey: number;
  zoom: number;
  renderMode: 'live' | 'iframe';
  addressError: string | null;
}

interface LiveFrameState {
  hasFrame: boolean;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  error: string | null;
  seq: number;
  pageState: PanePageState;
  challengeReason: string | null;
  detectedInput: DetectedInputTarget | null;
}

/** 사용자 입력 주소(도메인 또는 검색어)를 안전한 http/https URL로 정규화한다. */
export function normalizeBrowserAddressInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^(javascript|data|vbscript|file|blob):/i.test(trimmed)) return null;
  const candidate = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : trimmed.includes('.') && !trimmed.includes(' ')
      ? `https://${trimmed}`
      : `https://search.daum.net/search?q=${encodeURIComponent(trimmed)}`;
  return isSafeHttpUrl(candidate) ? candidate : null;
}

function getHostnameLabel(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

const BROWSER_DOT_COLORS: Record<string, string> = {
  chrome: 'bg-emerald-500',
  'chrome-beta': 'bg-emerald-400',
  'chrome-canary': 'bg-amber-400',
  msedge: 'bg-sky-500',
  whale: 'bg-teal-500',
  brave: 'bg-orange-500',
  vivaldi: 'bg-rose-500',
  opera: 'bg-red-500',
  'opera-gx': 'bg-fuchsia-500',
  arc: 'bg-indigo-500',
  firefox: 'bg-amber-600',
};

type WebviewEl = HTMLElement & {
  canGoBack?: () => boolean;
  goBack?: () => void;
  canGoForward?: () => boolean;
  goForward?: () => void;
  reload?: () => void;
  executeJavaScript?: (code: string) => Promise<unknown>;
};

export const MultiBrowserGrid: React.FC<MultiBrowserGridProps> = ({
  slots,
  sites,
  browsers,
  layout,
  onChangeLayout,
  onQuickUpdateSlot,
  onEditSlot,
  onDownloadSlotBatch,
  onLaunchAllPC,
  onOpenBrowserScanner,
}) => {
  const isElectronDesktop =
    typeof window !== 'undefined' && Boolean(window.multiGridDesktop?.isElectron);

  const [maximizedSlotId, setMaximizedSlotId] = useState<number | null>(null);
  const [commandMode, setCommandMode] = useState<'prompt' | 'navigate'>('prompt');
  const [promptInput, setPromptInput] = useState('');
  const [dryRunMode, setDryRunMode] = useState(false);
  const [showTargetOverlay, setShowTargetOverlay] = useState(true);
  const [promptSending, setPromptSending] = useState(false);
  const [promptSummary, setPromptSummary] = useState<string | null>(null);
  const [calibratingSlotId, setCalibratingSlotId] = useState<number | null>(null);
  const [paneNotice, setPaneNotice] = useState<Record<number, string | null>>({});

  const [broadcastInput, setBroadcastInput] = useState('');
  const [broadcastError, setBroadcastError] = useState<string | null>(null);
  const [focusedSlotId, setFocusedSlotId] = useState<number>(1);
  const [gridDensity, setGridDensity] = useState<'standard' | 'tall'>('standard');
  const [liveEngineAvailable, setLiveEngineAvailable] = useState<boolean>(!isElectronDesktop);
  const [liveEngineName, setLiveEngineName] = useState<string | null>(null);
  const [liveFrames, setLiveFrames] = useState<Record<number, LiveFrameState>>({});
  const [typeDrafts, setTypeDrafts] = useState<Record<number, string>>({});

  const webviewRefs = useRef<Record<number, WebviewEl | null>>({});
  const imeInputRefs = useRef<Record<number, HTMLTextAreaElement | null>>({});
  const imeComposingRef = useRef<Record<number, boolean>>({});
  const wheelThrottleRef = useRef<Record<number, number>>({});
  const editingAddressSlotRef = useRef<number | null>(null);
  const bootedRef = useRef(false);
  const lastEscTimeRef = useRef(0);

  const initialNavMap = useMemo(() => {
    const map: Record<number, PaneNavState> = {};
    for (const slot of slots) {
      const homeUrl = resolveSafeSlotLinkUrl(slot, sites[slot.siteId]?.url) ?? 'https://search.daum.net/';
      map[slot.id] = {
        history: [homeUrl],
        index: 0,
        addressDraft: homeUrl,
        reloadKey: 0,
        zoom: 90,
        renderMode: 'live',
        addressError: null,
      };
    }
    return map;
  }, []);

  const [panes, setPanes] = useState<Record<number, PaneNavState>>(initialNavMap);

  const mergeIncomingMeta = useCallback((m: LivePaneMeta) => {
    setLiveFrames((prev) => ({
      ...prev,
      [m.slotId]: {
        hasFrame: Boolean(m.hasFrame) || Boolean(prev[m.slotId]?.hasFrame),
        url: m.url,
        title: m.title,
        loading: m.loading,
        canGoBack: m.canGoBack,
        canGoForward: m.canGoForward,
        error: m.error,
        seq: m.seq,
        pageState: m.pageState ?? prev[m.slotId]?.pageState ?? 'browsing',
        challengeReason: m.challengeReason ?? null,
        detectedInput: m.detectedInput ?? prev[m.slotId]?.detectedInput ?? null,
      },
    }));
  }, []);

  // 내장 실시간 Chromium SSE 스트림 구독 (지수 백오프 재연결) + 9창 자동 부팅
  useEffect(() => {
    if (isElectronDesktop) return;
    if (typeof window === 'undefined' || typeof EventSource === 'undefined') return;

    let closed = false;
    let es: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retryMs = 1000;

    const applyMetaToAddress = (m: LivePaneMeta) => {
      if (!m.url || m.url === 'about:blank') return;
      if (editingAddressSlotRef.current === m.slotId) return;
      setPanes((prev) => {
        const cur = prev[m.slotId];
        if (!cur || cur.addressDraft === m.url) return prev;
        return {
          ...prev,
          [m.slotId]: { ...cur, addressDraft: m.url },
        };
      });
    };

    const connect = () => {
      if (closed) return;
      es = new EventSource('/api/browser-frames/stream');
      es.onmessage = (ev) => {
        if (closed) return;
        retryMs = 1000;
        try {
          const msg = JSON.parse(ev.data) as {
            type: string;
            status?: { available: boolean; engine: string | null };
            metas?: LivePaneMeta[];
            meta?: LivePaneMeta;
          };

          if (msg.type === 'init') {
            if (msg.status) {
              setLiveEngineAvailable(msg.status.available);
              setLiveEngineName(msg.status.engine);
            }
            if (Array.isArray(msg.metas) && msg.metas.length > 0) {
              for (const m of msg.metas) {
                mergeIncomingMeta(m);
                applyMetaToAddress(m);
              }
            }
            return;
          }

          if (msg.type === 'update' && msg.meta) {
            mergeIncomingMeta(msg.meta);
            applyMetaToAddress(msg.meta);
          }
        } catch {
          // 잘못된 프레임 무시
        }
      };

      es.onerror = () => {
        es?.close();
        if (!closed) {
          retryTimer = setTimeout(() => {
            retryMs = Math.min(20_000, retryMs * 2);
            connect();
          }, retryMs);
        }
      };
    };

    connect();

    if (!bootedRef.current) {
      bootedRef.current = true;
      const bootItems = slots
        .filter((s) => s.enabled)
        .map((s) => ({
          slotId: s.id,
          url: resolveSafeSlotLinkUrl(s, sites[s.siteId]?.url) ?? 'https://search.daum.net/',
        }));
      if (bootItems.length > 0) {
        void gridApi
          .bootLiveBrowsers(bootItems)
          .then((res) => {
            if (closed) return;
            setLiveEngineAvailable(res.status.available);
            setLiveEngineName(res.status.engine);
          })
          .catch(() => {
            if (!closed) setLiveEngineAvailable(false);
          });
      }
    }

    return () => {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      es?.close();
    };
  }, [isElectronDesktop, mergeIncomingMeta]);

  // 슬롯의 사이트나 사용자 URL이 외부에서 바뀌면 해당 창을 즉시 이동
  const prevSlotHomeRef = useRef<Record<number, string>>({});
  useEffect(() => {
    const urlsToNavigate: Array<{ slotId: number; url: string }> = [];
    setPanes((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const slot of slots) {
        const homeUrl = resolveSafeSlotLinkUrl(slot, sites[slot.siteId]?.url) ?? 'https://search.daum.net/';
        const prevHome = prevSlotHomeRef.current[slot.id];
        if (!next[slot.id]) {
          next[slot.id] = {
            history: [homeUrl],
            index: 0,
            addressDraft: homeUrl,
            reloadKey: 0,
            zoom: 90,
            renderMode: 'live',
            addressError: null,
          };
          changed = true;
        } else if (prevHome && prevHome !== homeUrl) {
          const cur = next[slot.id];
          const trimmedHistory = cur.history.slice(0, cur.index + 1);
          trimmedHistory.push(homeUrl);
          next[slot.id] = {
            ...cur,
            history: trimmedHistory,
            index: trimmedHistory.length - 1,
            addressDraft: homeUrl,
            addressError: null,
          };
          urlsToNavigate.push({ slotId: slot.id, url: homeUrl });
          changed = true;
        }
        prevSlotHomeRef.current[slot.id] = homeUrl;
      }
      return changed ? next : prev;
    });

    if (!isElectronDesktop && liveEngineAvailable && urlsToNavigate.length > 0) {
      for (const item of urlsToNavigate) {
        void gridApi.navigateLiveBrowser(item.slotId, item.url).catch(() => {});
      }
    }
  }, [slots, sites, isElectronDesktop, liveEngineAvailable]);

  // 단일 창 확대 시 해상도 향상 / 복원 시 표준 해상도 복귀
  const prevMaxRef = useRef<number | null>(null);
  useEffect(() => {
    if (isElectronDesktop || !liveEngineAvailable) {
      prevMaxRef.current = maximizedSlotId;
      return;
    }
    const prev = prevMaxRef.current;
    prevMaxRef.current = maximizedSlotId;
    if (prev && prev !== maximizedSlotId) {
      void gridApi.resizeLiveBrowser(prev, 720, 580).catch(() => {});
    }
    if (maximizedSlotId) {
      void gridApi.resizeLiveBrowser(maximizedSlotId, 1200, 760).catch(() => {});
    }
  }, [maximizedSlotId, isElectronDesktop, liveEngineAvailable]);

  // 긴급 중지 핸들러 (freefall/opensky Double-Esc 안전 패턴)
  const handleEmergencyStop = useCallback(() => {
    setCalibratingSlotId(null);
    setPromptSending(false);
    setPromptSummary('긴급 중지(Esc×2): 진행 중인 자동 입력·부팅을 즉시 중단했습니다.');
    if (!isElectronDesktop && liveEngineAvailable) {
      void gridApi.emergencyStopLiveBrowsers().catch(() => {});
    }
  }, [isElectronDesktop, liveEngineAvailable]);

  // Esc 단일 입력(확대/보정 취소) + Esc 2연타(450ms 이내 긴급 중지)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const now = Date.now();
      if (now - lastEscTimeRef.current <= 450) {
        lastEscTimeRef.current = 0;
        handleEmergencyStop();
        return;
      }
      lastEscTimeRef.current = now;
      if (calibratingSlotId !== null) {
        setCalibratingSlotId(null);
      } else if (maximizedSlotId !== null) {
        setMaximizedSlotId(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [maximizedSlotId, calibratingSlotId, handleEmergencyStop]);

  const navigatePane = useCallback(
    (slotId: number, rawInput: string) => {
      const normalized = normalizeBrowserAddressInput(rawInput);
      if (!normalized) {
        setPanes((prev) => ({
          ...prev,
          [slotId]: {
            ...prev[slotId],
            addressError: '안전한 http:// 또는 https:// 주소만 이동할 수 있습니다.',
          },
        }));
        return;
      }
      setPanes((prev) => {
        const cur = prev[slotId];
        if (!cur) return prev;
        const nextHistory = cur.history.slice(0, cur.index + 1);
        if (nextHistory[nextHistory.length - 1] !== normalized) {
          nextHistory.push(normalized);
        }
        return {
          ...prev,
          [slotId]: {
            ...cur,
            history: nextHistory,
            index: nextHistory.length - 1,
            addressDraft: normalized,
            reloadKey: cur.reloadKey + 1,
            addressError: null,
          },
        };
      });

      if (!isElectronDesktop && liveEngineAvailable) {
        setLiveFrames((prev) => ({
          ...prev,
          [slotId]: {
            hasFrame: prev[slotId]?.hasFrame ?? false,
            url: normalized,
            title: prev[slotId]?.title ?? getHostnameLabel(normalized),
            loading: true,
            canGoBack: prev[slotId]?.canGoBack ?? false,
            canGoForward: prev[slotId]?.canGoForward ?? false,
            error: null,
            seq: prev[slotId]?.seq ?? 0,
            pageState: 'browsing',
            challengeReason: null,
            detectedInput: null,
          },
        }));
        void gridApi.navigateLiveBrowser(slotId, normalized).catch((err) => {
          const msg = err instanceof Error ? err.message : '페이지 이동 실패';
          setPanes((prev) =>
            prev[slotId] ? { ...prev, [slotId]: { ...prev[slotId], addressError: msg } } : prev
          );
        });
      }
    },
    [isElectronDesktop, liveEngineAvailable]
  );

  const goBackPane = (slotId: number) => {
    const wv = webviewRefs.current[slotId];
    if (isElectronDesktop && wv?.canGoBack?.()) {
      wv.goBack?.();
      return;
    }
    setPanes((prev) => {
      const cur = prev[slotId];
      if (!cur || cur.index <= 0) return prev;
      const nextIndex = cur.index - 1;
      const nextUrl = cur.history[nextIndex];
      return {
        ...prev,
        [slotId]: {
          ...cur,
          index: nextIndex,
          addressDraft: nextUrl,
          reloadKey: cur.reloadKey + 1,
          addressError: null,
        },
      };
    });
    if (!isElectronDesktop && liveEngineAvailable) {
      void gridApi.actionLiveBrowser(slotId, 'back').catch(() => {});
    }
  };

  const goForwardPane = (slotId: number) => {
    const wv = webviewRefs.current[slotId];
    if (isElectronDesktop && wv?.canGoForward?.()) {
      wv.goForward?.();
      return;
    }
    setPanes((prev) => {
      const cur = prev[slotId];
      if (!cur || cur.index >= cur.history.length - 1) return prev;
      const nextIndex = cur.index + 1;
      const nextUrl = cur.history[nextIndex];
      return {
        ...prev,
        [slotId]: {
          ...cur,
          index: nextIndex,
          addressDraft: nextUrl,
          reloadKey: cur.reloadKey + 1,
          addressError: null,
        },
      };
    });
    if (!isElectronDesktop && liveEngineAvailable) {
      void gridApi.actionLiveBrowser(slotId, 'forward').catch(() => {});
    }
  };

  const reloadPane = (slotId: number) => {
    const wv = webviewRefs.current[slotId];
    if (isElectronDesktop && wv?.reload) {
      wv.reload();
      return;
    }
    setPanes((prev) => {
      const cur = prev[slotId];
      if (!cur) return prev;
      return {
        ...prev,
        [slotId]: { ...cur, reloadKey: cur.reloadKey + 1 },
      };
    });
    if (!isElectronDesktop && liveEngineAvailable) {
      void gridApi.actionLiveBrowser(slotId, 'reload').catch(() => {});
    }
  };

  const goHomePane = (slot: SlotConfig) => {
    const homeUrl = resolveSafeSlotLinkUrl(slot, sites[slot.siteId]?.url) ?? 'https://search.daum.net/';
    navigatePane(slot.id, homeUrl);
  };

  const handleInspectPane = async (slotId: number) => {
    if (isElectronDesktop || !liveEngineAvailable) return;
    setPaneNotice((prev) => ({ ...prev, [slotId]: '입력창 검사 중...' }));
    try {
      const res = await gridApi.inspectLiveBrowser(slotId);
      mergeIncomingMeta(res.meta);
      setPaneNotice((prev) => ({
        ...prev,
        [slotId]: res.meta.detectedInput?.found
          ? `입력창 인식됨 (${res.meta.detectedInput.selector ?? res.meta.detectedInput.tag ?? 'ok'})`
          : res.meta.pageState === 'captcha'
            ? '캡챠 화면 감지됨'
            : res.meta.pageState === 'login_required'
              ? '로그인 후 대화창이 열립니다'
              : '입력창 미감지 — 입력창 지정 버튼으로 클릭 보정 가능',
      }));
    } catch (err) {
      setPaneNotice((prev) => ({
        ...prev,
        [slotId]: err instanceof Error ? err.message : '검사 실패',
      }));
    }
  };

  const queueLiveBatchNavigation = useCallback(
    (items: Array<{ slotId: number; url: string }>) => {
      if (items.length === 0) return;
      setPanes((prev) => {
        const next = { ...prev };
        for (const item of items) {
          const cur = next[item.slotId];
          if (!cur) continue;
          const nextHistory = cur.history.slice(0, cur.index + 1);
          if (nextHistory[nextHistory.length - 1] !== item.url) {
            nextHistory.push(item.url);
          }
          next[item.slotId] = {
            ...cur,
            history: nextHistory,
            index: nextHistory.length - 1,
            addressDraft: item.url,
            reloadKey: cur.reloadKey + 1,
            addressError: null,
          };
        }
        return next;
      });

      if (!isElectronDesktop && liveEngineAvailable) {
        setLiveFrames((prev) => {
          const next = { ...prev };
          for (const item of items) {
            next[item.slotId] = {
              hasFrame: prev[item.slotId]?.hasFrame ?? false,
              url: item.url,
              title: prev[item.slotId]?.title ?? getHostnameLabel(item.url),
              loading: true,
              canGoBack: prev[item.slotId]?.canGoBack ?? false,
              canGoForward: prev[item.slotId]?.canGoForward ?? false,
              error: null,
              seq: prev[item.slotId]?.seq ?? 0,
              pageState: 'browsing',
              challengeReason: null,
              detectedInput: null,
            };
          }
          return next;
        });
        void gridApi.bootLiveBrowsers(items, true).catch((err) => {
          const msg = err instanceof Error ? err.message : '일괄 이동 실패';
          setBroadcastError(msg);
        });
      }
    },
    [isElectronDesktop, liveEngineAvailable]
  );

  // 모드 1: 9개 AI 대화 입력창에 직접 프롬프트 동시 입력/전송 (Dry-Run 지원)
  const handleBroadcastAiPrompt = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = promptInput.trim();
    if (!text) {
      setBroadcastError('AI 대화창에 보낼 프롬프트를 입력해 주세요.');
      return;
    }
    if (promptSending) return;
    setBroadcastError(null);
    setPromptSending(true);
    setPromptSummary(
      dryRunMode
        ? 'Dry-Run 실행 중: 인식된 AI 대화창에 미리 입력만 채우는 중...'
        : '인식된 AI 대화창에 프롬프트를 전송하는 중...'
    );

    const enabledSlots = slots.filter((s) => s.enabled);

    try {
      if (isElectronDesktop) {
        const script = buildWebviewInjectPromptScript({
          text,
          submit: !dryRunMode,
          clearFirst: true,
        });
        let okCount = 0;
        let failCount = 0;
        for (const s of enabledSlots) {
          const wv = webviewRefs.current[s.id];
          if (!wv?.executeJavaScript) {
            failCount += 1;
            continue;
          }
          try {
            const res = (await wv.executeJavaScript(script)) as { ok?: boolean; reason?: string } | null;
            if (res?.ok) {
              okCount += 1;
              setPaneNotice((prev) => ({
                ...prev,
                [s.id]: dryRunMode ? 'Dry-Run 입력 완료' : '대화창 전송 완료',
              }));
            } else {
              failCount += 1;
              setPaneNotice((prev) => ({ ...prev, [s.id]: res?.reason || '입력창 미감지' }));
            }
          } catch {
            failCount += 1;
          }
        }
        setPromptSummary(
          `${dryRunMode ? 'Dry-Run 미리 입력' : 'AI 동시 전송'} 완료: 성공 ${okCount}창 · 미인식/대기 ${failCount}창`
        );
        return;
      }

      if (!liveEngineAvailable) {
        setBroadcastError('내장 브라우저 엔진이 비활성 상태입니다. Windows 설치 앱(.exe) 또는 PC 9창 실행을 이용해 주세요.');
        return;
      }

      const slotIds = enabledSlots.map((s) => s.id);
      const outcome = await gridApi.broadcastLiveBrowserPrompt({
        slotIds,
        text,
        submit: !dryRunMode,
        clearFirst: true,
      });

      let okCount = 0;
      let captchaCount = 0;
      let otherFailCount = 0;
      const nextNotices: Record<number, string | null> = {};

      for (const r of outcome.results) {
        if (r.meta) mergeIncomingMeta(r.meta);
        if (r.ok) {
          okCount += 1;
          nextNotices[r.slotId] = r.dryRun ? 'Dry-Run 미리 입력 완료' : 'AI 대화창 전송 완료';
        } else if (r.pageState === 'captcha') {
          captchaCount += 1;
          nextNotices[r.slotId] = '캡챠 감지 — 건너뜀';
        } else {
          otherFailCount += 1;
          nextNotices[r.slotId] = r.reason || '입력창 미감지';
        }
      }
      setPaneNotice((prev) => ({ ...prev, ...nextNotices }));

      if (outcome.stopped) {
        setPromptSummary(`긴급 중지됨: 중지 전까지 ${okCount}창 처리됨`);
      } else {
        setPromptSummary(
          `${dryRunMode ? 'Dry-Run 미리 입력' : 'AI 대화창 동시 전송'} 완료: 성공 ${okCount}창${
            captchaCount > 0 ? ` · 캡챠 건너뜀 ${captchaCount}창` : ''
          }${otherFailCount > 0 ? ` · 로그인/보정 필요 ${otherFailCount}창` : ''}`
        );
      }
    } catch (err) {
      setBroadcastError(err instanceof Error ? err.message : 'AI 동시 전송 실패');
    } finally {
      setPromptSending(false);
    }
  };

  // 모드 2: 9창 웹 주소 · 검색 이동
  const handleBroadcastNavigate = (e: React.FormEvent) => {
    e.preventDefault();
    const normalized = normalizeBrowserAddressInput(broadcastInput);
    if (!normalized) {
      setBroadcastError('안전한 웹 주소나 검색어를 입력해 주세요 (javascript:/data: 차단).');
      return;
    }
    setBroadcastError(null);
    const items = slots
      .filter((s) => s.enabled)
      .map((s) => ({ slotId: s.id, url: normalized }));
    queueLiveBatchNavigation(items);
  };

  const handleResetAllHome = () => {
    setBroadcastError(null);
    setPromptSummary(null);
    const items = slots
      .filter((s) => s.enabled)
      .map((s) => ({
        slotId: s.id,
        url: resolveSafeSlotLinkUrl(s, sites[s.siteId]?.url) ?? 'https://search.daum.net/',
      }));
    queueLiveBatchNavigation(items);
  };

  const handleReloadAll = () => {
    const items = slots
      .filter((s) => s.enabled)
      .map((s) => {
        const cur = panes[s.id];
        const fallback = resolveSafeSlotLinkUrl(s, sites[s.siteId]?.url) ?? 'https://search.daum.net/';
        const target = liveFrames[s.id]?.url || cur?.history[cur.index] || fallback;
        return { slotId: s.id, url: target === 'about:blank' ? fallback : target };
      });
    queueLiveBatchNavigation(items);
  };

  const handleLiveViewportClick = (
    slotId: number,
    e: React.MouseEvent<HTMLDivElement>,
    clickCount: 1 | 2 = 1
  ) => {
    setFocusedSlotId(slotId);
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));

    // 입력창 수동 보정(Click-to-Calibrate) 모드일 때는 좌표를 저장하고 즉시 입력창 고정
    if (calibratingSlotId === slotId) {
      setCalibratingSlotId(null);
      setPaneNotice((prev) => ({ ...prev, [slotId]: '클릭한 위치로 입력창 고정 중...' }));
      void gridApi
        .calibrateLiveBrowserInput(slotId, nx, ny)
        .then((res) => {
          mergeIncomingMeta(res.meta);
          setPaneNotice((prev) => ({
            ...prev,
            [slotId]: res.meta.detectedInput?.found
              ? '입력창 좌표 보정 완료!'
              : '좌표 저장됨 (편집창 내부를 한 번 더 클릭하면 정확도가 높아집니다)',
          }));
        })
        .catch((err) => {
          setPaneNotice((prev) => ({
            ...prev,
            [slotId]: err instanceof Error ? err.message : '보정 실패',
          }));
        });
      return;
    }

    imeInputRefs.current[slotId]?.focus({ preventScroll: true });
    void gridApi
      .sendLiveBrowserInput(slotId, {
        type: 'click',
        nx,
        ny,
        button: e.button === 2 ? 'right' : 'left',
        clickCount,
      })
      .catch(() => {});
  };

  const handleLiveViewportWheel = (slotId: number, e: React.WheelEvent<HTMLDivElement>) => {
    const now = Date.now();
    if (now - (wheelThrottleRef.current[slotId] ?? 0) < 90) return;
    wheelThrottleRef.current[slotId] = now;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    void gridApi
      .sendLiveBrowserInput(slotId, {
        type: 'wheel',
        nx,
        ny,
        deltaX: e.deltaX,
        deltaY: e.deltaY,
      })
      .catch(() => {});
  };

  const handleImeProxyKeyDown = (slotId: number, e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || imeComposingRef.current[slotId]) return;
    const specialKeys = new Set([
      'Enter',
      'Backspace',
      'Tab',
      'Escape',
      'Delete',
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight',
      'Home',
      'End',
      'PageUp',
      'PageDown',
    ]);
    if (e.key === 'Escape') return;

    if (specialKeys.has(e.key) || ((e.ctrlKey || e.metaKey) && e.key.length === 1)) {
      e.preventDefault();
      void gridApi
        .sendLiveBrowserInput(slotId, {
          type: 'key',
          key: e.key,
          code: e.code,
          ctrl: e.ctrlKey || e.metaKey,
          shift: e.shiftKey,
          alt: e.altKey,
        })
        .catch(() => {});
    }
  };

  const handleImeProxyChange = (slotId: number, e: React.ChangeEvent<HTMLTextAreaElement>) => {
    if (imeComposingRef.current[slotId]) return;
    const val = e.target.value;
    if (!val) return;
    e.target.value = '';
    void gridApi.sendLiveBrowserInput(slotId, { type: 'text', text: val, autoFocus: true }).catch(() => {});
  };

  const handleImeProxyCompositionEnd = (
    slotId: number,
    e: React.CompositionEvent<HTMLTextAreaElement>
  ) => {
    imeComposingRef.current[slotId] = false;
    const val = e.currentTarget.value || e.data || '';
    e.currentTarget.value = '';
    if (!val) return;
    void gridApi.sendLiveBrowserInput(slotId, { type: 'text', text: val, autoFocus: true }).catch(() => {});
  };

  const handleSendTextToPane = async (slotId: number, submitEnter: boolean) => {
    const text = (typeDrafts[slotId] ?? '').trim();
    if (isElectronDesktop) {
      const wv = webviewRefs.current[slotId];
      if (wv?.executeJavaScript && text) {
        const script = buildWebviewInjectPromptScript({
          text,
          submit: submitEnter && !dryRunMode,
          clearFirst: false,
        });
        await wv.executeJavaScript(script).catch(() => {});
        setTypeDrafts((prev) => ({ ...prev, [slotId]: '' }));
      }
      return;
    }

    if (text) {
      setTypeDrafts((prev) => ({ ...prev, [slotId]: '' }));
      try {
        const res = await gridApi.sendLiveBrowserPrompt(slotId, {
          text,
          submit: submitEnter && !dryRunMode,
          clearFirst: false,
        });
        if (res.result.meta) mergeIncomingMeta(res.result.meta);
        setPaneNotice((prev) => ({
          ...prev,
          [slotId]: res.result.ok
            ? res.result.dryRun
              ? '입력창에 미리 입력됨'
              : '대화창 전송 완료'
            : res.result.reason || '전송 실패',
        }));
      } catch (err) {
        setPaneNotice((prev) => ({
          ...prev,
          [slotId]: err instanceof Error ? err.message : '입력 전송 실패',
        }));
      }
    } else if (submitEnter) {
      void gridApi
        .sendLiveBrowserInput(slotId, { type: 'key', key: 'Enter', code: 'Enter' })
        .catch(() => {});
    }
  };

  const cdpBrowsers = useMemo(() => browsers.filter((b) => b.cdp), [browsers]);
  const installedCount = useMemo(() => browsers.filter((b) => b.installed).length, [browsers]);
  const siteList = useMemo(() => Object.values(sites), [sites]);

  const detectionCounts = useMemo(() => {
    let ready = 0;
    let captcha = 0;
    let login = 0;
    for (const s of slots) {
      if (!s.enabled) continue;
      const st = liveFrames[s.id]?.pageState;
      if (st === 'ready_input') ready += 1;
      else if (st === 'captcha') captcha += 1;
      else if (st === 'login_required') login += 1;
    }
    return { ready, captcha, login };
  }, [slots, liveFrames]);

  const viewportHeightClass = maximizedSlotId
    ? 'h-[640px]'
    : gridDensity === 'tall'
      ? 'h-[400px]'
      : 'h-[290px]';

  const renderBrowserPane = (slot: SlotConfig, extraSpanClass = '') => {
    const site = sites[slot.siteId];
    const browserMeta = browsers.find((b) => b.id === slot.browserId);
    const roleMeta = AGENT_ROLE_META[slot.role] ?? AGENT_ROLE_META.dev;
    const dotClass = BROWSER_DOT_COLORS[slot.browserId] ?? 'bg-blue-500';
    const pane = panes[slot.id] ?? {
      history: [resolveSafeSlotLinkUrl(slot, site?.url) ?? 'https://search.daum.net/'],
      index: 0,
      addressDraft: resolveSafeSlotLinkUrl(slot, site?.url) ?? 'https://search.daum.net/',
      reloadKey: 0,
      zoom: 90,
      renderMode: 'live' as const,
      addressError: null,
    };
    const live = liveFrames[slot.id];
    const currentUrl = pane.history[pane.index] ?? pane.addressDraft;
    const isMaximized = maximizedSlotId === slot.id;
    const isFocused = focusedSlotId === slot.id;
    const isCalibrating = calibratingSlotId === slot.id;
    const canGoBack = pane.index > 0 || Boolean(live?.canGoBack);
    const canGoForward = pane.index < pane.history.length - 1 || Boolean(live?.canGoForward);
    const useLiveChromium = !isElectronDesktop && liveEngineAvailable && pane.renderMode === 'live';
    const detectedRect = live?.detectedInput?.found ? live.detectedInput.rect : null;
    const pageState = live?.pageState ?? 'browsing';

    return (
      <section
        key={slot.id}
        data-testid={`browser-pane-${slot.id}`}
        aria-label={`브라우저 창 ${slot.id} - ${site?.name ?? slot.siteId}`}
        onMouseDown={() => setFocusedSlotId(slot.id)}
        className={`flex flex-col overflow-hidden rounded-lg border bg-white shadow-xs transition-colors dark:bg-slate-900 ${
          isCalibrating
            ? 'border-amber-500 ring-2 ring-amber-500/40'
            : isFocused
              ? 'border-blue-500 ring-1 ring-blue-500/30 dark:border-blue-500'
              : 'border-slate-200 dark:border-slate-800'
        } ${!slot.enabled ? 'opacity-65' : ''} ${extraSpanClass}`}
      >
        {/* 1. 브라우저 상단 탭 바 + AI 입력창/캡챠 상태 배지 */}
        <div className="flex items-center justify-between gap-1.5 border-b border-slate-200 bg-slate-100 px-2 py-1.5 dark:border-slate-800 dark:bg-slate-950">
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              className={`h-2.5 w-2.5 shrink-0 rounded-full ${slot.enabled ? dotClass : 'bg-slate-400'}`}
              aria-hidden="true"
            />
            <span className="font-mono text-[11px] font-bold text-slate-700 dark:text-slate-300 shrink-0">
              #{slot.id}
            </span>
            <div className="flex min-w-0 items-center gap-1.5 rounded-t-md border border-slate-200/90 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
              {live?.loading ? (
                <Loader2 className="h-3 w-3 shrink-0 animate-spin text-blue-600 dark:text-blue-400" aria-hidden="true" />
              ) : (
                <Globe className="h-3 w-3 shrink-0 text-blue-600 dark:text-blue-400" aria-hidden="true" />
              )}
              <span className="truncate max-w-[90px]">
                {site?.name ?? getHostnameLabel(currentUrl)}
              </span>
              <span className="rounded bg-slate-100 px-1 py-0.2 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300 shrink-0">
                {roleMeta.label}
              </span>
            </div>

            {useLiveChromium && pageState === 'ready_input' && (
              <span
                data-testid={`browser-pane-${slot.id}-state`}
                className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300 whitespace-nowrap shrink-0"
              >
                입력창 인식
              </span>
            )}
            {useLiveChromium && pageState === 'captcha' && (
              <span
                data-testid={`browser-pane-${slot.id}-state`}
                className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900 dark:bg-amber-950/70 dark:text-amber-300 whitespace-nowrap shrink-0"
              >
                캡챠 감지
              </span>
            )}
            {useLiveChromium && pageState === 'login_required' && (
              <span
                data-testid={`browser-pane-${slot.id}-state`}
                className="rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-800 dark:bg-slate-800 dark:text-slate-200 whitespace-nowrap shrink-0"
              >
                로그인 필요
              </span>
            )}
          </div>

          <div className="flex items-center gap-0.5 shrink-0">
            {useLiveChromium && (
              <button
                type="button"
                onClick={() => setCalibratingSlotId(isCalibrating ? null : slot.id)}
                aria-pressed={isCalibrating}
                aria-label={`창 ${slot.id} 입력창 수동 지정`}
                title="입력창 수동 지정 (화면의 대화창 클릭)"
                className={`rounded p-1 transition-colors ${
                  isCalibrating
                    ? 'bg-amber-800 text-white dark:bg-amber-300 dark:text-slate-950'
                    : 'text-slate-600 hover:bg-slate-200 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                <Crosshair className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setMaximizedSlotId(isMaximized ? null : slot.id)}
              aria-label={isMaximized ? `창 ${slot.id} 원래 크기로 복원` : `창 ${slot.id} 크게 보기`}
              title={isMaximized ? '9창 보기로 복원 (Esc)' : '이 창 크게 보기'}
              className="rounded p-1 text-slate-600 hover:bg-slate-200 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              {isMaximized ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            </button>
            <a
              href={currentUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`창 ${slot.id} 새 탭으로 열기`}
              title="내 브라우저 새 탭에서 열기 (캡챠 없음)"
              className="rounded p-1 text-slate-600 hover:bg-slate-200 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
            <button
              type="button"
              onClick={() => onEditSlot(slot)}
              aria-label={`창 ${slot.id} 브라우저 설정`}
              title="이 창 상세 설정"
              className="rounded p-1 text-slate-600 hover:bg-slate-200 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* 2. 브라우저 네비게이션 · 전체 폭 주소창 + PC 브라우저 / 사이트 바 */}
        <div className="space-y-1 border-b border-slate-200 bg-slate-50 px-2 py-1.5 dark:border-slate-800 dark:bg-slate-900/90">
          <div className="flex items-center gap-1">
            <div className="flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                disabled={!canGoBack}
                onClick={() => goBackPane(slot.id)}
                aria-label={`창 ${slot.id} 뒤로`}
                title="뒤로"
                className="rounded p-1 text-slate-700 hover:bg-slate-200 disabled:opacity-35 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={!canGoForward}
                onClick={() => goForwardPane(slot.id)}
                aria-label={`창 ${slot.id} 앞으로`}
                title="앞으로"
                className="rounded p-1 text-slate-700 hover:bg-slate-200 disabled:opacity-35 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => reloadPane(slot.id)}
                aria-label={`창 ${slot.id} 새로고침`}
                title="새로고침"
                className="rounded p-1 text-slate-700 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${live?.loading ? 'animate-spin' : ''}`} />
              </button>
              <button
                type="button"
                onClick={() => goHomePane(slot)}
                aria-label={`창 ${slot.id} 홈으로`}
                title="지정 AI 서비스 홈"
                className="rounded p-1 text-slate-700 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <Home className="h-3.5 w-3.5" />
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                navigatePane(slot.id, pane.addressDraft);
              }}
              className="relative flex min-w-0 flex-1 items-center"
            >
              <Lock
                className="pointer-events-none absolute left-2 h-3 w-3 text-emerald-700 dark:text-emerald-400"
                aria-hidden="true"
              />
              <input
                type="text"
                data-testid={`browser-pane-${slot.id}-address`}
                aria-label={`창 ${slot.id} 주소 표시줄`}
                value={pane.addressDraft}
                onFocus={() => {
                  editingAddressSlotRef.current = slot.id;
                }}
                onBlur={() => {
                  if (editingAddressSlotRef.current === slot.id) {
                    editingAddressSlotRef.current = null;
                  }
                }}
                onChange={(e) =>
                  setPanes((prev) => ({
                    ...prev,
                    [slot.id]: { ...pane, addressDraft: e.target.value, addressError: null },
                  }))
                }
                className="block w-full rounded-md border border-slate-300 bg-white py-1 pr-2 pl-6 font-mono text-[11px] text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                placeholder="https://... 주소 또는 검색어 입력 후 Enter"
              />
            </form>
          </div>

          <div className="flex items-center justify-between gap-1.5">
            <select
              aria-label={`창 ${slot.id} 할당 PC 브라우저`}
              data-testid={`browser-pane-${slot.id}-browser-select`}
              value={slot.browserId}
              onChange={(e) => void onQuickUpdateSlot(slot.id, { browserId: e.target.value })}
              className="min-w-0 flex-1 rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[11px] text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
              title="이 창에 배정된 PC 브라우저 선택"
            >
              {cdpBrowsers.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.installed ? '● ' : ''}
                  {b.name}
                </option>
              ))}
            </select>

            <select
              aria-label={`창 ${slot.id} AI 사이트 빠른 전환`}
              value={slot.siteId}
              onChange={(e) => void onQuickUpdateSlot(slot.id, { siteId: e.target.value })}
              className="w-[104px] shrink-0 rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[11px] text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
              title="AI 서비스 빠른 전환"
            >
              {siteList.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* 2.5. 수동 보정 안내 / CAPTCHA 해결 복구 바 / 주소 오류 배너 */}
        {isCalibrating && (
          <div className="flex items-center justify-between gap-2 border-b border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-medium text-amber-900 dark:border-amber-800 dark:bg-amber-950/70 dark:text-amber-200">
            <span>아래 화면에서 이 AI의 대화 입력창을 클릭해 지정하세요.</span>
            <button
              type="button"
              onClick={() => setCalibratingSlotId(null)}
              className="rounded border border-amber-400 px-1.5 py-0.5 text-[10px] hover:bg-amber-100 dark:border-amber-700 dark:hover:bg-amber-900"
            >
              취소
            </button>
          </div>
        )}

        {useLiveChromium && pageState === 'captcha' && (
          <div
            data-testid={`browser-pane-${slot.id}-captcha-bar`}
            className="flex flex-wrap items-center justify-between gap-1.5 border-b border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-950 dark:border-amber-900/80 dark:bg-amber-950/60 dark:text-amber-200"
          >
            <div className="flex min-w-0 items-center gap-1.5 font-medium">
              <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
              <span className="truncate">서버 IP 캡챠 감지 — 내 PC로 열면 캡챠 없음</span>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <a
                href={currentUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded bg-amber-800 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-amber-900 dark:bg-amber-300 dark:text-slate-950 dark:hover:bg-amber-200 whitespace-nowrap"
              >
                내 브라우저 열기
              </a>
              <button
                type="button"
                onClick={() => void onDownloadSlotBatch(slot.id)}
                className="rounded border border-amber-500/70 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-amber-900 hover:bg-amber-100 dark:border-amber-700 dark:bg-slate-900 dark:text-amber-200 whitespace-nowrap"
              >
                PC 독립 창 (.bat)
              </button>
              <button
                type="button"
                onClick={() => void handleInspectPane(slot.id)}
                className="rounded border border-amber-400/70 px-1.5 py-0.5 text-[10px] font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-700 dark:text-amber-200 whitespace-nowrap"
              >
                다시 검사
              </button>
            </div>
          </div>
        )}

        {(pane.addressError || live?.error) && (
          <div
            role="alert"
            className="border-b border-red-200 bg-red-50 px-2.5 py-1 text-[11px] text-red-700 dark:border-red-900 dark:bg-red-950/60 dark:text-red-300"
          >
            {pane.addressError || live?.error}
          </div>
        )}

        {/* 3. 실제 브라우저 프레임 뷰포트 (Electron 네이티브 webview / 서버 내장 실시간 Chromium / 직접 iframe) */}
        <div className={`relative w-full overflow-hidden bg-slate-100 dark:bg-slate-950 ${viewportHeightClass}`}>
          {!slot.enabled ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 p-4 text-center">
              <p className="text-xs font-medium text-slate-600 dark:text-slate-400">
                창 #{slot.id}가 꺼져 있습니다.
              </p>
              <button
                type="button"
                onClick={() => void onQuickUpdateSlot(slot.id, { enabled: true })}
                className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
              >
                이 창 켜기
              </button>
            </div>
          ) : isElectronDesktop ? (
            <webview
              ref={(el) => {
                webviewRefs.current[slot.id] = el as WebviewEl | null;
              }}
              key={`${slot.id}-${pane.reloadKey}`}
              src={currentUrl}
              partition={`persist:slot-${slot.id}`}
              allowpopups={true}
              className="h-full w-full bg-white"
            />
          ) : useLiveChromium ? (
            <div
              role="region"
              data-testid={`browser-pane-${slot.id}-viewport`}
              aria-label={`창 ${slot.id} 내장 브라우저 화면 (${getHostnameLabel(currentUrl)})`}
              onClick={(e) => handleLiveViewportClick(slot.id, e, 1)}
              onDoubleClick={(e) => handleLiveViewportClick(slot.id, e, 2)}
              onWheel={(e) => handleLiveViewportWheel(slot.id, e)}
              className={`relative flex h-full w-full items-center justify-center overflow-hidden bg-white select-none focus-within:ring-2 focus-within:ring-inset focus-within:ring-blue-500 ${
                isCalibrating ? 'cursor-crosshair' : 'cursor-pointer'
              }`}
            >
              <textarea
                ref={(el) => {
                  imeInputRefs.current[slot.id] = el;
                }}
                aria-label={`창 ${slot.id} 화면 직접 키보드·한글 입력`}
                data-testid={`browser-pane-${slot.id}-ime`}
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                onCompositionStart={() => {
                  imeComposingRef.current[slot.id] = true;
                }}
                onCompositionEnd={(e) => handleImeProxyCompositionEnd(slot.id, e)}
                onChange={(e) => handleImeProxyChange(slot.id, e)}
                onKeyDown={(e) => handleImeProxyKeyDown(slot.id, e)}
                className="sr-only"
              />
              {live?.hasFrame && live.seq > 0 ? (
                <img
                  src={`/api/browser-frames/${slot.id}/screenshot?v=${live.seq}`}
                  alt={`창 ${slot.id} 실시간 브라우저 화면 - ${live.title || getHostnameLabel(currentUrl)}`}
                  draggable={false}
                  className="h-full w-full object-fill pointer-events-none"
                />
              ) : (
                <div className="flex flex-col items-center justify-center gap-2 px-4 text-center text-xs text-slate-600">
                  <Loader2 className="h-5 w-5 animate-spin text-blue-600" aria-hidden="true" />
                  <span className="font-medium text-slate-800">
                    {site?.name ?? getHostnameLabel(currentUrl)} 내장 브라우저 연결 중...
                  </span>
                  <span className="font-mono text-[10px] text-slate-500 truncate max-w-[260px]">
                    {currentUrl}
                  </span>
                </div>
              )}

              {/* Visual Target Lock-On 오버레이: 감지된 AI 입력창 위치 실시간 표시 */}
              {showTargetOverlay && detectedRect && pageState === 'ready_input' && (
                <div
                  data-testid={`browser-pane-${slot.id}-target-box`}
                  aria-hidden="true"
                  className="pointer-events-none absolute rounded border-2 border-emerald-500 bg-emerald-500/10"
                  style={{
                    left: `${detectedRect.nx * 100}%`,
                    top: `${detectedRect.ny * 100}%`,
                    width: `${Math.max(detectedRect.nw * 100, 6)}%`,
                    height: `${Math.max(detectedRect.nh * 100, 6)}%`,
                  }}
                >
                  <span className="absolute -top-4 left-0 rounded bg-emerald-800 px-1 py-0 text-[9px] font-semibold text-white whitespace-nowrap">
                    AI 입력창
                  </span>
                </div>
              )}

              {live?.loading && live?.hasFrame && (
                <div className="pointer-events-none absolute top-1.5 right-1.5 rounded bg-slate-900/75 px-2 py-0.5 text-[10px] font-medium text-white">
                  불러오는 중...
                </div>
              )}
            </div>
          ) : (
            <div className="relative h-full w-full overflow-hidden bg-white">
              <iframe
                key={`${slot.id}-${pane.reloadKey}-${currentUrl}`}
                src={currentUrl}
                title={`브라우저 창 ${slot.id} - ${getHostnameLabel(currentUrl)}`}
                sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
                referrerPolicy="no-referrer"
                className="h-full w-full border-0 bg-white"
                style={
                  pane.zoom !== 100
                    ? {
                        width: `${(100 / pane.zoom) * 100}%`,
                        height: `${(100 / pane.zoom) * 100}%`,
                        transform: `scale(${pane.zoom / 100})`,
                        transformOrigin: 'top left',
                      }
                    : undefined
                }
              />
            </div>
          )}
        </div>

        {/* 3.5. AI 대화 입력창 직접 전송 바 */}
        {slot.enabled && (useLiveChromium || isElectronDesktop) && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSendTextToPane(slot.id, true);
            }}
            className="flex items-center gap-1 border-t border-slate-200 bg-slate-50 px-2 py-1 dark:border-slate-800 dark:bg-slate-900/90"
          >
            <input
              type="text"
              aria-label={`창 ${slot.id} AI 대화창으로 프롬프트 전송`}
              value={typeDrafts[slot.id] ?? ''}
              onChange={(e) =>
                setTypeDrafts((prev) => ({ ...prev, [slot.id]: e.target.value }))
              }
              placeholder={
                pageState === 'ready_input'
                  ? `${site?.name ?? 'AI'} 대화창에 바로 입력 → Enter ${dryRunMode ? '(Dry-Run)' : '전송'}`
                  : pageState === 'captcha'
                    ? '캡챠 통과 또는 내 브라우저 열기 후 입력 가능'
                    : '화면 클릭 또는 입력창 지정 후 입력 → Enter'
              }
              className="min-w-0 flex-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] text-slate-900 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-400"
            />
            <button
              type="submit"
              aria-label={`창 ${slot.id} 입력 전송`}
              className="inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-slate-700 dark:bg-slate-700 dark:hover:bg-slate-600 whitespace-nowrap"
            >
              <Send className="h-2.5 w-2.5" />
              {dryRunMode ? '미리입력' : '전송'}
            </button>
          </form>
        )}

        {/* 4. 하단 미니 상태 표시줄 */}
        <div className="flex items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-2.5 py-1 text-[10px] text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
          <span className="truncate font-mono" title={paneNotice[slot.id] || live?.detectedInput?.selector || ''}>
            {paneNotice[slot.id]
              ? paneNotice[slot.id]
              : isElectronDesktop
                ? `Electron 네이티브 웹뷰 · persist:slot-${slot.id}`
                : useLiveChromium
                  ? `${browserMeta?.name ?? slot.browserId} · ${getHostnameLabel(live?.url || currentUrl)}${
                      live?.detectedInput?.found && live.detectedInput.selector
                        ? ` · ${live.detectedInput.selector}`
                        : ''
                    }`
                  : `직접 iframe · ${getHostnameLabel(currentUrl)}`}
          </span>

          {!isElectronDesktop && (
            <div className="flex items-center gap-1 shrink-0">
              {useLiveChromium && (
                <button
                  type="button"
                  onClick={() => void handleInspectPane(slot.id)}
                  className="rounded border border-slate-300 px-1.5 py-0 text-[10px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  검사
                </button>
              )}
              {liveEngineAvailable && (
                <button
                  type="button"
                  onClick={() =>
                    setPanes((prev) => ({
                      ...prev,
                      [slot.id]: {
                        ...pane,
                        renderMode: pane.renderMode === 'live' ? 'iframe' : 'live',
                      },
                    }))
                  }
                  className="rounded border border-slate-300 px-1.5 py-0 text-[10px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  {pane.renderMode === 'live' ? 'iframe' : 'Chromium'}
                </button>
              )}
              {!useLiveChromium && (
                <select
                  aria-label={`창 ${slot.id} 배율`}
                  value={pane.zoom}
                  onChange={(e) =>
                    setPanes((prev) => ({
                      ...prev,
                      [slot.id]: { ...pane, zoom: Number(e.target.value) },
                    }))
                  }
                  className="rounded border border-slate-300 bg-white px-1 py-0 text-[10px] text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                >
                  <option value={75}>75%</option>
                  <option value={90}>90%</option>
                  <option value={100}>100%</option>
                </select>
              )}
            </div>
          )}
        </div>
      </section>
    );
  };

  const maximizedSlot = maximizedSlotId ? slots.find((s) => s.id === maximizedSlotId) ?? null : null;

  return (
    <div className="space-y-4" data-testid="multi-browser-grid">
      {/* 상단 9창 통합 브라우저 관제 툴바 */}
      <div className="rounded-lg border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              9창 실시간 내장 멀티 브라우저
            </h2>
            <span className="rounded-md bg-emerald-50 px-2 py-0.5 font-mono text-[11px] font-medium text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
              {isElectronDesktop
                ? 'Electron 네이티브 9창 웹뷰 (내 PC IP · 캡챠 없음)'
                : liveEngineAvailable
                  ? `내장 Chromium${liveEngineName ? ` (${liveEngineName})` : ''} · 입력창 ${detectionCounts.ready}창 인식${
                      detectionCounts.captcha > 0 ? ` · 캡챠 ${detectionCounts.captcha}창` : ''
                    }`
                  : `직접 iframe 모드 · PC 탐지 ${installedCount}종`}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <div
              role="group"
              aria-label="9창 분할 레이아웃"
              className="inline-flex items-center gap-1 rounded-md bg-slate-100 p-0.5 dark:bg-slate-800"
            >
              {(['3x3', '4+5', '1+8'] as const).map((preset) => (
                <button
                  key={preset}
                  type="button"
                  aria-pressed={layout === preset && maximizedSlotId === null}
                  onClick={() => {
                    setMaximizedSlotId(null);
                    onChangeLayout(preset);
                  }}
                  className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                    layout === preset && maximizedSlotId === null
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>

            <button
              type="button"
              aria-pressed={showTargetOverlay}
              onClick={() => setShowTargetOverlay((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap ${
                showTargetOverlay
                  ? 'border-emerald-500/60 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200'
              }`}
            >
              <Eye className="h-3.5 w-3.5" />
              타겟 표시
            </button>

            <button
              type="button"
              onClick={() => setGridDensity((d) => (d === 'standard' ? 'tall' : 'standard'))}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              {gridDensity === 'standard' ? '창 높이 크게' : '창 높이 기본'}
            </button>

            <button
              type="button"
              onClick={handleReloadAll}
              className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              9창 새로고침
            </button>

            <button
              type="button"
              onClick={onOpenBrowserScanner}
              className="inline-flex items-center gap-1 rounded-md border border-blue-500/50 bg-blue-50 px-2.5 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-300 dark:hover:bg-blue-950/80 whitespace-nowrap"
            >
              <Search className="h-3.5 w-3.5" />
              PC 브라우저
            </button>

            <button
              type="button"
              onClick={() => void onLaunchAllPC()}
              className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 whitespace-nowrap"
            >
              <Monitor className="h-3.5 w-3.5" />
              {isElectronDesktop ? '실제 PC 9창 띄우기' : 'PC 9창 실행 (.bat)'}
            </button>
          </div>
        </div>

        {/* 2모드 전환 탭: AI 대화창 동시 전송 (기본) vs 9창 웹 주소 · 검색 이동 */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
          <div
            role="tablist"
            aria-label="상단 제어 모드"
            className="inline-flex items-center gap-1 rounded-md bg-slate-100 p-0.5 dark:bg-slate-800"
          >
            <button
              type="button"
              role="tab"
              aria-selected={commandMode === 'prompt'}
              onClick={() => {
                setCommandMode('prompt');
                setBroadcastError(null);
              }}
              className={`rounded px-2.5 py-1 text-xs font-semibold transition-colors whitespace-nowrap ${
                commandMode === 'prompt'
                  ? 'bg-white text-blue-700 shadow-xs dark:bg-slate-700 dark:text-blue-300'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
              }`}
            >
              AI 대화창 동시 전송
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={commandMode === 'navigate'}
              onClick={() => {
                setCommandMode('navigate');
                setBroadcastError(null);
              }}
              className={`rounded px-2.5 py-1 text-xs font-semibold transition-colors whitespace-nowrap ${
                commandMode === 'navigate'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
              }`}
            >
              9창 웹 주소 · 검색 이동
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {commandMode === 'prompt' && (
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 select-none">
                <input
                  type="checkbox"
                  data-testid="dry-run-toggle"
                  checked={dryRunMode}
                  onChange={(e) => setDryRunMode(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                <span>미리 입력만 (Dry-Run)</span>
              </label>
            )}

            <button
              type="button"
              data-testid="emergency-stop-btn"
              onClick={handleEmergencyStop}
              className="inline-flex items-center gap-1 rounded-md border border-red-300 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-100 dark:border-red-900 dark:bg-red-950/60 dark:text-red-300 whitespace-nowrap"
              title="진행 중인 자동 입력·부팅을 즉시 중단 (단축키: Esc 2연타)"
            >
              <OctagonX className="h-3.5 w-3.5" />
              긴급 중지 (Esc×2)
            </button>
          </div>
        </div>

        {/* 선택된 모드에 따른 통합 명령 바 */}
        {commandMode === 'prompt' ? (
          <form onSubmit={(e) => void handleBroadcastAiPrompt(e)} className="mt-2.5 flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[220px]">
              <Sparkles
                className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-blue-600 dark:text-blue-400"
                aria-hidden="true"
              />
              <input
                type="text"
                data-testid="ai-broadcast-prompt-input"
                aria-label="9개 AI 대화창 동시 전송 프롬프트"
                value={promptInput}
                onChange={(e) => {
                  setPromptInput(e.target.value);
                  if (broadcastError) setBroadcastError(null);
                }}
                placeholder="9개 AI 대화 입력창에 동시에 보낼 질문 입력 (예: 내일 주가전망 핵심 3줄 요약)..."
                className="block w-full rounded-md border border-slate-300 bg-white py-1.5 pr-3 pl-8 text-xs text-slate-900 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-400"
              />
            </div>
            <button
              type="submit"
              disabled={promptSending}
              data-testid="ai-broadcast-prompt-submit"
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap"
            >
              {promptSending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              {dryRunMode ? '9창 미리 입력 (Dry-Run)' : 'AI 대화창 동시 전송'}
            </button>
            <button
              type="button"
              onClick={handleResetAllHome}
              className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              9창 기본 AI로 복귀
            </button>
          </form>
        ) : (
          <form onSubmit={handleBroadcastNavigate} className="mt-2.5 flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[220px]">
              <Globe
                className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-slate-500 dark:text-slate-400"
                aria-hidden="true"
              />
              <input
                type="text"
                data-testid="url-broadcast-input"
                aria-label="9창 동시 이동 주소 또는 검색어"
                value={broadcastInput}
                onChange={(e) => {
                  setBroadcastInput(e.target.value);
                  if (broadcastError) setBroadcastError(null);
                }}
                placeholder="9개 창에 동시에 열 주소 또는 검색어 입력 (예: https://www.naver.com, 검색어)..."
                className="block w-full rounded-md border border-slate-300 bg-white py-1.5 pr-3 pl-8 text-xs text-slate-900 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-400"
              />
            </div>
            <button
              type="submit"
              className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white whitespace-nowrap"
            >
              켜진 창 동시 이동
            </button>
            <button
              type="button"
              onClick={handleResetAllHome}
              className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              9창 기본 AI로 복귀
            </button>
          </form>
        )}

        {promptSummary && (
          <p
            role="status"
            aria-live="polite"
            data-testid="ai-broadcast-summary"
            className="mt-2 text-xs font-medium text-blue-700 dark:text-blue-300"
          >
            {promptSummary}
          </p>
        )}

        {broadcastError && (
          <p role="alert" className="mt-2 flex items-center gap-1.5 text-xs text-red-700 dark:text-red-400">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{broadcastError}</span>
          </p>
        )}
      </div>

      {/* 단일 창 확대 모드 vs 9창 분할 그리드 */}
      {maximizedSlot ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
            <span>
              창 #{maximizedSlot.id} 확대 보기 중 —{' '}
              <kbd className="rounded border border-slate-300 px-1 py-0.5 font-mono text-[10px] dark:border-slate-700">
                Esc
              </kbd>{' '}
              또는 축소 버튼으로 9창 보기로 돌아갑니다.
            </span>
            <button
              type="button"
              onClick={() => setMaximizedSlotId(null)}
              className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
            >
              9창 보기로 돌아가기
            </button>
          </div>
          {renderBrowserPane(maximizedSlot)}
        </div>
      ) : layout === '1+8' ? (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          <div className="lg:col-span-5">{renderBrowserPane(slots[0], 'h-full')}</div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:col-span-7">
            {slots.slice(1).map((slot) => renderBrowserPane(slot))}
          </div>
        </div>
      ) : layout === '4+5' ? (
        <div className="space-y-3">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
            {slots.slice(0, 4).map((slot) => renderBrowserPane(slot))}
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-5">
            {slots.slice(4).map((slot) => renderBrowserPane(slot))}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {slots.map((slot) => renderBrowserPane(slot))}
        </div>
      )}
    </div>
  );
};
