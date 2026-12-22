import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FolderOpen,
  Globe,
  Monitor,
  Package,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  AppConfig,
  DetectedBrowser,
  LayoutPreset,
  ScreenArea,
  SiteAdapterConfig,
  SlotConfig,
} from '../core/types';
import {
  computeGridLayout,
  generateWindowsBatchScript,
  SCREEN_PRESETS,
} from '../core/layout';

interface LayoutBrowserViewProps {
  config: AppConfig;
  browsers: DetectedBrowser[];
  slots: SlotConfig[];
  sites: Record<string, SiteAdapterConfig>;
  onApplyLayout: (layout: LayoutPreset, monitorIndex: number, gap: number) => Promise<void>;
  onDownloadBundle: () => Promise<void>;
  onScanBrowsers: () => Promise<{
    hostPlatform: string;
    scannedAt: string;
    detectedCount: number;
    message: string;
    browsers: DetectedBrowser[];
  }>;
  onImportBrowsers: (
    browsers: Array<{
      id?: string;
      name: string;
      exePath: string;
      version?: string;
      engine?: 'chromium' | 'gecko';
      cdp?: boolean;
    }>
  ) => Promise<{ importedCount: number; browsers: DetectedBrowser[] }>;
  onAddCustomBrowser: (payload: {
    name: string;
    exePath: string;
    engine?: 'chromium' | 'gecko';
    version?: string;
    cdp?: boolean;
  }) => Promise<{ browser: DetectedBrowser; browsers: DetectedBrowser[] }>;
  onRemoveCustomBrowser: (id: string) => Promise<void>;
  onAutoAssignBrowsers: (
    strategy: 'round-robin' | 'single',
    browserId?: string,
    installedOnly?: boolean
  ) => Promise<{ updatedCount: number; usedBrowsers: string[] }>;
  onDownloadScannerBat: () => Promise<void>;
  onDownloadExeBuilderBat: () => Promise<void>;
  onOpenMultiBrowser?: () => void;
}

const SOURCE_LABELS: Record<NonNullable<DetectedBrowser['source']>, string> = {
  registry: 'Windows 레지스트리 감지',
  filesystem: 'PC 폴더 스캔 감지',
  path: '시스템 PATH 감지',
  imported: 'PC 스캔 결과 가져옴',
  custom: '사용자 직접 등록',
  catalog: '표준 경로 카탈로그 (미확인)',
};

export const LayoutBrowserView: React.FC<LayoutBrowserViewProps> = ({
  config,
  browsers,
  slots,
  sites,
  onApplyLayout,
  onDownloadBundle,
  onScanBrowsers,
  onImportBrowsers,
  onAddCustomBrowser,
  onRemoveCustomBrowser,
  onAutoAssignBrowsers,
  onDownloadScannerBat,
  onDownloadExeBuilderBat,
  onOpenMultiBrowser,
}) => {
  const [preset, setPreset] = useState<LayoutPreset>(config.layout);
  const [monitorIdx, setMonitorIdx] = useState<number>(config.monitorIndex);
  const [gap, setGap] = useState<number>(config.gap);
  const [customScreen, setCustomScreen] = useState<ScreenArea | null>(null);
  const [screenNotice, setScreenNotice] = useState<string | null>(null);
  const [copiedBat, setCopiedBat] = useState(false);
  const [copiedExeCmd, setCopiedExeCmd] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [applyingLayout, setApplyingLayout] = useState(false);
  const [appliedLayout, setAppliedLayout] = useState(false);

  // PC 브라우저 검색 · 가져오기 · 커스텀 등록 · 자동 배정 상태
  const [browserFilter, setBrowserFilter] = useState<'all' | 'installed' | 'cdp'>('all');
  const [scanning, setScanning] = useState(false);
  const [browserStatusMsg, setBrowserStatusMsg] = useState<string | null>(null);
  const [browserErrorMsg, setBrowserErrorMsg] = useState<string | null>(null);
  const [showImportPanel, setShowImportPanel] = useState(false);
  const [importJsonText, setImportJsonText] = useState('');
  const [importing, setImporting] = useState(false);
  const [showCustomPanel, setShowCustomPanel] = useState(false);
  const [customName, setCustomName] = useState('');
  const [customPath, setCustomPath] = useState('');
  const [customEngine, setCustomEngine] = useState<'chromium' | 'gecko'>('chromium');
  const [addingCustom, setAddingCustom] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [selectedSingleBrowserId, setSelectedSingleBrowserId] = useState<string>('chrome');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const isElectron =
    typeof window !== 'undefined' && Boolean(window.multiGridDesktop?.isElectron);

  useEffect(() => {
    setPreset(config.layout);
    setMonitorIdx(config.monitorIndex);
    setGap(config.gap);
  }, [config.layout, config.monitorIndex, config.gap]);

  const cdpBrowsers = useMemo(() => browsers.filter((b) => b.cdp), [browsers]);
  const installedBrowsers = useMemo(() => browsers.filter((b) => b.installed), [browsers]);
  const installedCdpBrowsers = useMemo(
    () => browsers.filter((b) => b.installed && b.cdp),
    [browsers]
  );

  useEffect(() => {
    if (cdpBrowsers.length > 0 && !cdpBrowsers.some((b) => b.id === selectedSingleBrowserId)) {
      setSelectedSingleBrowserId(cdpBrowsers[0].id);
    }
  }, [cdpBrowsers, selectedSingleBrowserId]);

  const filteredBrowsers = useMemo(() => {
    if (browserFilter === 'installed') return installedBrowsers;
    if (browserFilter === 'cdp') return cdpBrowsers;
    return browsers;
  }, [browsers, browserFilter, installedBrowsers, cdpBrowsers]);

  const activeScreen = customScreen ?? SCREEN_PRESETS[monitorIdx] ?? SCREEN_PRESETS[0];

  const rects = useMemo(
    () => computeGridLayout(activeScreen, preset, gap),
    [activeScreen, preset, gap]
  );

  const batchScript = useMemo(
    () =>
      generateWindowsBatchScript({
        slots,
        sites,
        screen: activeScreen,
        preset,
        gap,
        basePort: config.basePort,
        controlPort: config.port,
      }),
    [slots, sites, activeScreen, preset, gap, config.basePort, config.port]
  );

  const handleScanPC = async () => {
    setScanning(true);
    setBrowserErrorMsg(null);
    setBrowserStatusMsg(null);
    try {
      if (isElectron && window.multiGridDesktop?.scanInstalledBrowsers) {
        const nativeRes = await window.multiGridDesktop.scanInstalledBrowsers();
        if (nativeRes.browsers.length > 0) {
          await onImportBrowsers(
            nativeRes.browsers.map((b) => ({
              id: b.id,
              name: b.name,
              exePath: b.exePath,
              version: b.version || undefined,
              engine: b.engine,
              cdp: b.cdp,
            }))
          );
        }
        setBrowserStatusMsg(
          `Windows 데스크톱 앱에서 실제 설치된 브라우저 ${nativeRes.browsers.length}종을 감지해 목록에 반영했습니다.`
        );
      } else {
        const res = await onScanBrowsers();
        setBrowserStatusMsg(res.message);
      }
    } catch (err) {
      setBrowserErrorMsg(err instanceof Error ? err.message : 'PC 브라우저 검색에 실패했습니다.');
    } finally {
      setScanning(false);
    }
  };

  const handleImportJsonSubmit = async () => {
    setBrowserErrorMsg(null);
    setBrowserStatusMsg(null);
    const trimmed = importJsonText.trim();
    if (!trimmed) {
      setBrowserErrorMsg('가져올 JSON 내용을 붙여넣거나 detected-browsers.json 파일을 선택해 주세요.');
      return;
    }
    setImporting(true);
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : typeof parsed === 'object' &&
            parsed !== null &&
            'browsers' in parsed &&
            Array.isArray((parsed as { browsers: unknown }).browsers)
          ? (parsed as { browsers: unknown[] }).browsers
          : null;
      if (!list || list.length === 0) {
        throw new Error('유효한 브라우저 배열 JSON이 아닙니다. scan-pc-browsers.bat 출력 결과를 붙여넣어 주세요.');
      }
      const res = await onImportBrowsers(
        list.map((raw) => {
          const item = raw as Record<string, unknown>;
          return {
            id: typeof item.id === 'string' ? item.id : undefined,
            name: String(item.name ?? ''),
            exePath: String(item.exePath ?? ''),
            version: typeof item.version === 'string' && item.version.trim() ? item.version : undefined,
            engine: item.engine === 'gecko' ? 'gecko' : item.engine === 'chromium' ? 'chromium' : undefined,
            cdp: typeof item.cdp === 'boolean' ? item.cdp : undefined,
          };
        })
      );
      setBrowserStatusMsg(
        `내 PC 스캔 결과에서 브라우저 ${res.importedCount}종을 가져와 목록에 병합했습니다.`
      );
      setImportJsonText('');
      setShowImportPanel(false);
    } catch (err) {
      setBrowserErrorMsg(err instanceof Error ? err.message : 'JSON 가져오기에 실패했습니다.');
    } finally {
      setImporting(false);
    }
  };

  const handleImportFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      setImportJsonText(text);
      setBrowserErrorMsg(null);
      setBrowserStatusMsg(`파일(${file.name})을 불러왔습니다. '가져오기 적용' 버튼을 눌러 반영하세요.`);
    } catch {
      setBrowserErrorMsg('선택한 파일을 읽지 못했습니다.');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handlePickNativeBrowserExe = async () => {
    if (!window.multiGridDesktop?.pickBrowserExe) return;
    const picked = await window.multiGridDesktop.pickBrowserExe();
    if (picked) {
      setCustomPath(picked.exePath);
      setCustomEngine(picked.engine);
      if (!customName.trim() && picked.name) {
        setCustomName(picked.name);
      }
    }
  };

  const handleAddCustomSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBrowserErrorMsg(null);
    setBrowserStatusMsg(null);
    if (!customName.trim() || !customPath.trim()) {
      setBrowserErrorMsg('브라우저 이름과 실행 파일(.exe) 경로를 모두 입력해 주세요.');
      return;
    }
    setAddingCustom(true);
    try {
      const res = await onAddCustomBrowser({
        name: customName.trim(),
        exePath: customPath.trim(),
        engine: customEngine,
      });
      setBrowserStatusMsg(`'${res.browser.name}' 브라우저를 등록했습니다. 9창 슬롯에서 바로 선택할 수 있습니다.`);
      setCustomName('');
      setCustomPath('');
      setShowCustomPanel(false);
    } catch (err) {
      setBrowserErrorMsg(err instanceof Error ? err.message : '브라우저 등록에 실패했습니다.');
    } finally {
      setAddingCustom(false);
    }
  };

  const handleRemoveCustom = async (browser: DetectedBrowser) => {
    setBrowserErrorMsg(null);
    setBrowserStatusMsg(null);
    try {
      await onRemoveCustomBrowser(browser.id);
      setBrowserStatusMsg(`사용자 등록 브라우저 '${browser.name}'을(를) 제거했습니다.`);
    } catch (err) {
      setBrowserErrorMsg(err instanceof Error ? err.message : '브라우저 삭제에 실패했습니다.');
    }
  };

  const handleAutoAssign = async (strategy: 'round-robin' | 'single', browserId?: string) => {
    setBrowserErrorMsg(null);
    setBrowserStatusMsg(null);
    setAssigning(true);
    try {
      const res = await onAutoAssignBrowsers(
        strategy,
        browserId,
        strategy === 'round-robin' && installedCdpBrowsers.length > 0
      );
      setBrowserStatusMsg(
        strategy === 'round-robin'
          ? `9개 창에 브라우저(${res.usedBrowsers.join(', ')})를 골고루 자동 배정했습니다.`
          : `9개 창 전체를 선택한 브라우저(${res.usedBrowsers.join(', ')})로 통일했습니다.`
      );
    } catch (err) {
      setBrowserErrorMsg(err instanceof Error ? err.message : '9창 브라우저 자동 배정에 실패했습니다.');
    } finally {
      setAssigning(false);
    }
  };

  const handleDetectScreenDetails = async () => {
    setScreenNotice(null);
    const win = window as unknown as {
      getScreenDetails?: () => Promise<{
        currentScreen: {
          availLeft: number;
          availTop: number;
          availWidth: number;
          availHeight: number;
          devicePixelRatio: number;
          label?: string;
        };
      }>;
    };
    if (typeof win.getScreenDetails === 'function') {
      try {
        const details = await win.getScreenDetails();
        const cur = details.currentScreen;
        setCustomScreen({
          index: 99,
          label: `실측 모니터 (${cur.availWidth}×${cur.availHeight})`,
          availLeft: cur.availLeft,
          availTop: cur.availTop,
          availWidth: cur.availWidth,
          availHeight: cur.availHeight,
          devicePixelRatio: cur.devicePixelRatio || 1,
        });
        setScreenNotice('window.getScreenDetails()로 현재 모니터 DIP 작업 영역을 실측했습니다.');
        return;
      } catch {
        setScreenNotice('권한이 거부되어 기본 해상도 프리셋(PowerShell WorkingArea 폴백)을 사용합니다.');
        return;
      }
    }
    setCustomScreen({
      index: 99,
      label: `현재 브라우저 화면 (${window.screen.availWidth}×${window.screen.availHeight})`,
      availLeft: 0,
      availTop: 0,
      availWidth: window.screen.availWidth || 1920,
      availHeight: window.screen.availHeight || 1040,
      devicePixelRatio: window.devicePixelRatio || 1,
    });
    setScreenNotice('브라우저 window.screen.availWidth/Height 기준으로 작업 영역을 반영했습니다.');
  };

  const handleCopyBatch = async () => {
    setActionError(null);
    try {
      await navigator.clipboard.writeText(batchScript);
      setCopiedBat(true);
      setTimeout(() => setCopiedBat(false), 1800);
    } catch {
      setActionError('클립보드 복사가 차단되었습니다. 스크립트 영역에서 직접 복사해 주세요.');
    }
  };

  const handleCopyExeCmd = async () => {
    try {
      await navigator.clipboard.writeText('npm install && npm run desktop:build:exe');
      setCopiedExeCmd(true);
      setTimeout(() => setCopiedExeCmd(false), 1800);
    } catch {
      setActionError('클립보드 복사가 차단되었습니다.');
    }
  };

  const handleDownloadBatch = () => {
    const blob = new Blob([batchScript], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'start-multigrid9.bat';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleApply = async () => {
    setActionError(null);
    setApplyingLayout(true);
    try {
      await onApplyLayout(preset, monitorIdx, gap);
      setAppliedLayout(true);
      setTimeout(() => setAppliedLayout(false), 2000);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '레이아웃 설정 적용에 실패했습니다.');
    } finally {
      setApplyingLayout(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* 1. PC 설치 브라우저 전체 검색 · 등록 · 9창 자동 배정 */}
      <section
        aria-label="PC 설치 브라우저 전체 검색 및 9창 배정"
        className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              PC 설치 브라우저 전체 검색 · 9창 자동 배정
            </h2>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
              Chrome(정식·Beta·Dev·Canary), Edge, Naver Whale, Brave, Vivaldi, Opera/GX, Arc, Chromium, Firefox, Zen 등 20종 이상을 자동 검색하고 9개 창에 바로 배정합니다.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-slate-600 dark:text-slate-300 tabular-nums">
            <span>실제 감지 {installedBrowsers.length}종</span>
            <span aria-hidden="true">·</span>
            <span>CDP 지원 {cdpBrowsers.length}종</span>
            <span aria-hidden="true">·</span>
            <span>전체 {browsers.length}종</span>
          </div>
        </div>

        {/* 주요 검색/가져오기/등록 액션 바 */}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={scanning}
            onClick={() => void handleScanPC()}
            data-testid="scan-browsers-btn"
            className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap"
          >
            {scanning ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
            {scanning ? 'PC 브라우저 검색 중...' : isElectron ? '내 Windows PC 브라우저 전체 검색' : 'PC 브라우저 검색 실행'}
          </button>

          <button
            type="button"
            onClick={() => void onDownloadScannerBat()}
            data-testid="download-scanner-bat-btn"
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            Windows PC 자동 검색기 (.bat)
          </button>

          <button
            type="button"
            onClick={() => {
              setShowImportPanel((v) => !v);
              setShowCustomPanel(false);
            }}
            data-testid="toggle-import-browsers-btn"
            aria-expanded={showImportPanel}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <Upload className="h-3.5 w-3.5" />
            스캔 결과 JSON 가져오기
          </button>

          <button
            type="button"
            onClick={() => {
              setShowCustomPanel((v) => !v);
              setShowImportPanel(false);
            }}
            data-testid="toggle-custom-browser-btn"
            aria-expanded={showCustomPanel}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" />
            직접 경로 등록
          </button>
        </div>

        {/* 스캔 결과 JSON 가져오기 패널 */}
        {showImportPanel && (
          <div className="mt-4 rounded-md border border-blue-200 bg-blue-50/50 p-4 dark:border-blue-900/60 dark:bg-blue-950/20">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-medium text-slate-800 dark:text-slate-200">
                PC에서 <code className="font-mono">scan-pc-browsers.bat</code> 실행 후 클립보드에 자동 복사된 JSON을 붙여넣거나{' '}
                <code className="font-mono">detected-browsers.json</code> 파일을 불러오세요.
              </p>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800">
                <FolderOpen className="h-3.5 w-3.5" />
                JSON 파일 선택
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,application/json"
                  onChange={(e) => void handleImportFileChange(e)}
                  className="sr-only"
                />
              </label>
            </div>
            <label htmlFor="import-browsers-json" className="sr-only">
              PC 브라우저 검색 결과 JSON 입력
            </label>
            <textarea
              id="import-browsers-json"
              rows={4}
              value={importJsonText}
              onChange={(e) => setImportJsonText(e.target.value)}
              placeholder='[{"name":"Google Chrome","exePath":"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe","version":"136.0.0.0"}]'
              className="mt-2.5 block w-full rounded-md border border-slate-300 bg-white p-2.5 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
            <div className="mt-2.5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowImportPanel(false)}
                className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                취소
              </button>
              <button
                type="button"
                disabled={importing}
                onClick={() => void handleImportJsonSubmit()}
                data-testid="submit-import-browsers-btn"
                className="rounded-md bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {importing ? '반영 중...' : '가져오기 적용'}
              </button>
            </div>
          </div>
        )}

        {/* 커스텀 브라우저 직접 등록 패널 */}
        {showCustomPanel && (
          <form
            onSubmit={(e) => void handleAddCustomSubmit(e)}
            className="mt-4 rounded-md border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-950/60"
          >
            <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
              <div className="md:col-span-3">
                <label
                  htmlFor="custom-browser-name"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  브라우저 표시 이름
                </label>
                <input
                  id="custom-browser-name"
                  type="text"
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  placeholder="예: Chrome 포터블 / Naver Whale"
                  className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="md:col-span-6">
                <label
                  htmlFor="custom-browser-path"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  실행 파일(.exe) 경로 (허용된 브라우저 파일명만 등록 가능)
                </label>
                <div className="mt-1 flex gap-1.5">
                  <input
                    id="custom-browser-path"
                    type="text"
                    value={customPath}
                    onChange={(e) => setCustomPath(e.target.value)}
                    placeholder="C:\Program Files\Google\Chrome\Application\chrome.exe"
                    className="block flex-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  />
                  {isElectron && (
                    <button
                      type="button"
                      onClick={() => void handlePickNativeBrowserExe()}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      찾아보기
                    </button>
                  )}
                </div>
              </div>
              <div className="md:col-span-3">
                <label
                  htmlFor="custom-browser-engine"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  브라우저 엔진
                </label>
                <select
                  id="custom-browser-engine"
                  value={customEngine}
                  onChange={(e) => setCustomEngine(e.target.value as 'chromium' | 'gecko')}
                  className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                >
                  <option value="chromium">Chromium (CDP 자동제어 지원)</option>
                  <option value="gecko">Gecko (Firefox 계열 · 수동 실행)</option>
                </select>
              </div>
            </div>
            <div className="mt-3 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCustomPanel(false)}
                className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                취소
              </button>
              <button
                type="submit"
                disabled={addingCustom}
                data-testid="submit-custom-browser-btn"
                className="rounded-md bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {addingCustom ? '등록 중...' : '브라우저 등록'}
              </button>
            </div>
          </form>
        )}

        {/* 9창 자동 배정 바 */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-slate-200 bg-slate-50 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950/60">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={assigning || cdpBrowsers.length === 0}
              onClick={() => void handleAutoAssign('round-robin')}
              data-testid="auto-assign-round-robin-btn"
              className="inline-flex items-center gap-1.5 rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {installedCdpBrowsers.length > 0
                ? `감지된 브라우저(${installedCdpBrowsers.length}종)로 9창 골고루 배정`
                : 'CDP 브라우저로 9창 골고루 배정'}
            </button>

            <div className="flex items-center gap-1.5">
              <label htmlFor="single-assign-browser" className="sr-only">
                9창 통일 배정할 브라우저 선택
              </label>
              <select
                id="single-assign-browser"
                value={selectedSingleBrowserId}
                onChange={(e) => setSelectedSingleBrowserId(e.target.value)}
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              >
                {cdpBrowsers.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                    {b.installed ? ' (설치됨)' : ''}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={assigning || !selectedSingleBrowserId}
                onClick={() => void handleAutoAssign('single', selectedSingleBrowserId)}
                data-testid="auto-assign-single-btn"
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                9창 통일 배정
              </button>
            </div>
          </div>

          {/* 필터 탭 */}
          <div
            role="group"
            aria-label="브라우저 목록 필터"
            className="flex items-center gap-1 rounded-md bg-slate-200/70 p-0.5 text-[11px] dark:bg-slate-800"
          >
            {(
              [
                { id: 'all', label: `전체 (${browsers.length})` },
                { id: 'installed', label: `설치 감지 (${installedBrowsers.length})` },
                { id: 'cdp', label: `CDP 지원 (${cdpBrowsers.length})` },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setBrowserFilter(f.id)}
                className={`rounded px-2 py-1 font-medium whitespace-nowrap ${
                  browserFilter === f.id
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        {browserStatusMsg && (
          <div
            role="status"
            aria-live="polite"
            data-testid="browser-scan-status"
            className="mt-3 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200"
          >
            {browserStatusMsg}
          </div>
        )}

        {browserErrorMsg && (
          <div
            role="alert"
            className="mt-3 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/60 dark:text-red-300"
          >
            {browserErrorMsg}
          </div>
        )}

        <div tabIndex={0} className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-600 dark:border-slate-800 dark:text-slate-300">
                <th className="py-2.5 pr-4 font-medium">브라우저</th>
                <th className="py-2.5 pr-4 font-medium">엔진</th>
                <th className="py-2.5 pr-4 font-medium">CDP 제어</th>
                <th className="py-2.5 pr-4 font-medium">설치 · 감지 상태</th>
                <th className="py-2.5 pr-4 font-medium">실행 파일 경로</th>
                <th className="py-2.5 font-medium text-right">작업</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {filteredBrowsers.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-slate-500 dark:text-slate-400">
                    표시할 브라우저가 없습니다. &lsquo;PC 브라우저 검색 실행&rsquo; 또는 &lsquo;Windows PC 자동 검색기 (.bat)&rsquo;로 설치된 브라우저를 가져오세요.
                  </td>
                </tr>
              ) : (
                filteredBrowsers.map((b) => {
                  const sourceLabel = b.source ? SOURCE_LABELS[b.source] : SOURCE_LABELS.catalog;
                  return (
                    <tr key={b.id} className={!b.cdp ? 'bg-slate-50/80 dark:bg-slate-950/40' : ''}>
                      <td className="py-2.5 pr-4 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`h-2 w-2 rounded-full ${
                              b.installed
                                ? 'bg-emerald-500'
                                : b.cdp
                                  ? 'bg-slate-300 dark:bg-slate-600'
                                  : 'bg-red-400'
                            }`}
                            aria-hidden="true"
                          />
                          <span>{b.name}</span>
                        </div>
                      </td>
                      <td className="py-2.5 pr-4 font-mono text-slate-700 dark:text-slate-300">{b.engine}</td>
                      <td className="py-2.5 pr-4 whitespace-nowrap">
                        {b.cdp ? (
                          <span className="font-medium text-emerald-700 dark:text-emerald-400">
                            지원 (connectOverCDP)
                          </span>
                        ) : (
                          <span
                            title={b.unsupportedReason}
                            className="font-medium text-red-700 dark:text-red-400"
                          >
                            v1 비지원 (Gecko)
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 pr-4 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {b.installed ? (
                          <span className="font-medium text-emerald-700 dark:text-emerald-400">
                            설치됨{b.version ? ` v${b.version}` : ''} · {sourceLabel}
                          </span>
                        ) : (
                          <span>{sourceLabel}</span>
                        )}
                      </td>
                      <td className="py-2.5 pr-4 font-mono text-[11px] text-slate-600 dark:text-slate-300 break-all">
                        {b.exePath}
                      </td>
                      <td className="py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          {b.cdp && (
                            <button
                              type="button"
                              disabled={assigning}
                              onClick={() => void handleAutoAssign('single', b.id)}
                              className="rounded border border-slate-300 px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                            >
                              9창 적용
                            </button>
                          )}
                          {b.source === 'custom' && (
                            <button
                              type="button"
                              onClick={() => void handleRemoveCustom(b)}
                              aria-label={`${b.name} 삭제`}
                              className="rounded border border-red-300 p-1 text-red-700 hover:bg-red-50 dark:border-red-900 dark:text-red-400 dark:hover:bg-red-950/60"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* 2. Windows 설치 파일 (.exe) 데스크톱 앱 패키징 안내 */}
      <section
        aria-label="Windows 설치 파일 exe 빌드"
        data-testid="exe-installer-section"
        className="rounded-lg border border-blue-200 bg-blue-50/40 p-5 dark:border-blue-900/60 dark:bg-blue-950/20"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-3xl space-y-1.5">
            <div className="flex items-center gap-2">
              <Package className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Windows 데스크톱 설치 파일 (.exe) 패키징 · Electron 네이티브 9창 모드
              </h2>
            </div>
            <p className="text-xs leading-relaxed text-slate-700 dark:text-slate-300">
              프로젝트에 Electron 메인 프로세스(<code className="font-mono">electron/main.cjs</code>), NSIS 설치 관리자 설정(
              <code className="font-mono">electron-builder.json</code>), Windows 원클릭 빌드 스크립트(
              <code className="font-mono">scripts/build-win-exe.bat</code>), GitHub Actions 자동 빌드(
              <code className="font-mono">.github/workflows/build-windows-exe.yml</code>)가 모두 구성되어 있습니다.
            </p>
            <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
              현재 웹 프리뷰는 Linux 샌드박스에서 동작하므로 Windows 바이너리(<code className="font-mono">.exe</code>)를 서버 안에서 직접 컴파일할 수 없습니다.
              Windows PC에서 프로젝트 폴더에 <code className="font-mono">build-multiweb-grid9-exe.bat</code>을 실행하거나{' '}
              <code className="font-mono">npm run desktop:build:exe</code>를 실행하면{' '}
              <code className="font-mono">release/MultiWeb-Grid-9-Setup-1.0.0.exe</code> 설치 파일과 무설치 Portable{' '}
              <code className="font-mono">.exe</code>가 생성됩니다.
            </p>
            <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1 text-[11px] font-medium text-slate-700 dark:text-slate-300">
              <span>• 9창 네이티브 &lt;webview&gt; 독립 세션 (ChatGPT·Claude·Gemini 임베드 제한 해제)</span>
              <span>• Windows 레지스트리 기반 PC 브라우저 자동 탐색</span>
              <span>• 바탕화면 바로가기 · 설치 경로 선택 (NSIS)</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void onDownloadExeBuilderBat()}
              data-testid="download-exe-builder-btn"
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700 whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              Windows .exe 빌드 스크립트 (.bat)
            </button>
            <button
              type="button"
              onClick={() => void handleCopyExeCmd()}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              {copiedExeCmd ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedExeCmd ? '명령어 복사됨' : '빌드 명령어 복사'}
            </button>
            {onOpenMultiBrowser && (
              <button
                type="button"
                onClick={onOpenMultiBrowser}
                className="inline-flex items-center gap-1.5 rounded-md border border-blue-300 bg-white px-3 py-2 text-xs font-medium text-blue-700 hover:bg-blue-50 dark:border-blue-800 dark:bg-slate-900 dark:text-blue-300 dark:hover:bg-blue-950/60 whitespace-nowrap"
              >
                <Globe className="h-3.5 w-3.5" />
                9창 브라우저 화면 열기
              </button>
            )}
          </div>
        </div>
      </section>

      {/* 3. 모니터 배치 좌표 계산기 & 와이어프레임 미리보기 */}
      <section className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 xl:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                9창 타일 배치 좌표 계산기 (DIP 단위)
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                CDP Browser.setWindowBounds 호출 전 windowState: &apos;normal&apos; 전환 후 좌표를 적용합니다.
              </p>
            </div>
            <button
              type="button"
              onClick={handleDetectScreenDetails}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <Monitor className="h-3.5 w-3.5" />
              내 모니터 실측
            </button>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="layout-preset-select" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                레이아웃 프리셋
              </label>
              <select
                id="layout-preset-select"
                value={preset}
                onChange={(e) => setPreset(e.target.value as LayoutPreset)}
                className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                <option value="3x3">3×3 균등 9분할 (기본)</option>
                <option value="4+5">4+5 2행 분할</option>
                <option value="1+8">1+8 지휘 슬롯 대형</option>
              </select>
            </div>

            <div>
              <label htmlFor="monitor-preset-select" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                대상 모니터 해상도
              </label>
              <select
                id="monitor-preset-select"
                value={customScreen ? 'custom' : String(monitorIdx)}
                onChange={(e) => {
                  setCustomScreen(null);
                  setMonitorIdx(Number(e.target.value));
                }}
                className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                {SCREEN_PRESETS.map((sc) => (
                  <option key={sc.index} value={sc.index}>
                    {sc.label}
                  </option>
                ))}
                {customScreen && <option value="custom">{customScreen.label}</option>}
              </select>
            </div>

            <div>
              <label htmlFor="layout-gap-input" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                창 간격 gap ({gap}px)
              </label>
              <input
                id="layout-gap-input"
                type="range"
                min={0}
                max={24}
                value={gap}
                onChange={(e) => setGap(Number(e.target.value))}
                className="mt-2.5 block w-full accent-blue-600"
              />
            </div>
          </div>

          {screenNotice && (
            <p className="mt-2 text-xs text-blue-600 dark:text-blue-400">{screenNotice}</p>
          )}

          {/* 비례 모니터 와이어프레임 */}
          <div
            className="relative mt-4 w-full overflow-hidden rounded-md border border-slate-300 bg-slate-100 dark:border-slate-700 dark:bg-slate-950"
            style={{ aspectRatio: `${activeScreen.availWidth} / ${activeScreen.availHeight}` }}
            data-testid="layout-preview"
          >
            {rects.map((r) => {
              const slot = slots.find((s) => s.id === r.slotId);
              const leftPct = ((r.left - activeScreen.availLeft) / activeScreen.availWidth) * 100;
              const topPct = ((r.top - activeScreen.availTop) / activeScreen.availHeight) * 100;
              const widthPct = (r.width / activeScreen.availWidth) * 100;
              const heightPct = (r.height / activeScreen.availHeight) * 100;
              return (
                <div
                  key={r.slotId}
                  style={{
                    left: `${leftPct}%`,
                    top: `${topPct}%`,
                    width: `${widthPct}%`,
                    height: `${heightPct}%`,
                  }}
                  className="absolute flex flex-col justify-between rounded border border-blue-500/40 bg-white/95 p-2 text-[11px] dark:bg-slate-900/95"
                >
                  <div className="flex items-center justify-between gap-1 font-semibold text-slate-900 dark:text-slate-100">
                    <span>#{r.slotId} {slot ? sites[slot.siteId]?.name : ''}</span>
                    <span className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
                      {slot?.browserId}
                    </span>
                  </div>
                  <div className="font-mono text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                    ({r.left}, {r.top}) · {r.width}×{r.height}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
            {appliedLayout && (
              <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                <Check className="h-3.5 w-3.5" />
                레이아웃이 적용되었습니다.
              </span>
            )}
            <button
              type="button"
              disabled={applyingLayout}
              onClick={() => void handleApply()}
              className="rounded-md bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap"
            >
              {applyingLayout ? '적용 중...' : '이 레이아웃을 관제 설정에 적용'}
            </button>
          </div>
        </div>

        {/* 우측: Windows start-multigrid9.bat 런처 생성기 */}
        <div className="flex flex-col rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 xl:col-span-5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Windows 로컬 실행 런처 (start.bat)
              </h2>
              <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                PC에 설치된 브라우저 9개를 독립 프로필·루프백 CDP·300ms 간격으로 즉시 띄웁니다.
              </p>
            </div>
          </div>

          <pre
            tabIndex={0}
            data-testid="batch-script-preview"
            className="mt-3 flex-1 overflow-auto max-h-80 rounded-md border border-slate-200 bg-slate-950 p-3 font-mono text-[11px] leading-relaxed text-slate-200 dark:border-slate-800"
          >
            {batchScript}
          </pre>

          {actionError && (
            <div
              role="alert"
              className="mt-3 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/60 dark:text-red-300"
            >
              {actionError}
            </div>
          )}

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleDownloadBatch}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700 whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              start-multigrid9.bat 다운로드
            </button>
            <button
              type="button"
              onClick={handleCopyBatch}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              {copiedBat ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedBat ? '복사됨' : '스크립트 복사'}
            </button>
            <button
              type="button"
              onClick={onDownloadBundle}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              JSON 설정 번들
            </button>
          </div>
        </div>
      </section>
    </div>
  );
};
