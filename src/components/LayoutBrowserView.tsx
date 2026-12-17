import React, { useMemo, useState } from 'react';
import { Check, Copy, Download, Monitor } from 'lucide-react';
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
}

export const LayoutBrowserView: React.FC<LayoutBrowserViewProps> = ({
  config,
  browsers,
  slots,
  sites,
  onApplyLayout,
  onDownloadBundle,
}) => {
  const [preset, setPreset] = useState<LayoutPreset>(config.layout);
  const [monitorIdx, setMonitorIdx] = useState<number>(config.monitorIndex);
  const [gap, setGap] = useState<number>(config.gap);
  const [customScreen, setCustomScreen] = useState<ScreenArea | null>(null);
  const [screenNotice, setScreenNotice] = useState<string | null>(null);
  const [copiedBat, setCopiedBat] = useState(false);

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
    await navigator.clipboard.writeText(batchScript);
    setCopiedBat(true);
    setTimeout(() => setCopiedBat(false), 1800);
  };

  const handleDownloadBatch = () => {
    const blob = new Blob([batchScript], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'start-multigrid9.bat';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* 1. 설치 브라우저 탐지 카탈로그 */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Windows 설치 브라우저 탐지 카탈로그
            </h2>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              StartMenuInternet·App Paths 레지스트리 및 경로 힌트 기준으로 크로미움 계열만 CDP 자동 제어에 허용됩니다.
            </p>
          </div>
          <span className="font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            CDP 지원 {browsers.filter((b) => b.cdp).length}종 · 비지원 {browsers.filter((b) => !b.cdp).length}종
          </span>
        </div>

        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <th className="py-2.5 pr-4 font-medium">브라우저</th>
                <th className="py-2.5 pr-4 font-medium">엔진</th>
                <th className="py-2.5 pr-4 font-medium">CDP 제어</th>
                <th className="py-2.5 pr-4 font-medium">버전</th>
                <th className="py-2.5 font-medium">표준 실행 파일 경로</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {browsers.map((b) => (
                <tr key={b.id} className={!b.cdp ? 'opacity-65' : ''}>
                  <td className="py-2.5 pr-4 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {b.name}
                  </td>
                  <td className="py-2.5 pr-4 font-mono text-slate-600 dark:text-slate-400">{b.engine}</td>
                  <td className="py-2.5 pr-4 whitespace-nowrap">
                    {b.cdp ? (
                      <span className="font-medium text-emerald-600 dark:text-emerald-400">지원 (connectOverCDP)</span>
                    ) : (
                      <span
                        title={b.unsupportedReason}
                        className="font-medium text-red-600 dark:text-red-400"
                      >
                        v1 비지원 (Gecko)
                      </span>
                    )}
                  </td>
                  <td className="py-2.5 pr-4 font-mono tabular-nums text-slate-600 dark:text-slate-400">
                    {b.version}
                  </td>
                  <td className="py-2.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                    {b.exePath}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* 2. 모니터 배치 좌표 계산기 & 와이어프레임 미리보기 */}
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

          <div className="mt-4 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => onApplyLayout(preset, monitorIdx, gap)}
              className="rounded-md bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 whitespace-nowrap"
            >
              이 레이아웃을 관제 설정에 적용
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
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                PC에 설치된 브라우저 9개를 독립 프로필·루프백 CDP·300ms 간격으로 즉시 띄웁니다.
              </p>
            </div>
          </div>

          <pre
            data-testid="batch-script-preview"
            className="mt-3 flex-1 overflow-auto max-h-80 rounded-md border border-slate-200 bg-slate-950 p-3 font-mono text-[11px] leading-relaxed text-slate-200 dark:border-slate-800"
          >
            {batchScript}
          </pre>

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
