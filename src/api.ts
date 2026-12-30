/**
 * 프론트엔드 API 클라이언트 및 스냅샷 타입 정의
 */
import type {
  AppConfig,
  DetectedBrowser,
  GridEvent,
  JobRecord,
  OrchestrationMode,
  SiteAdapterConfig,
  SlotConfig,
  SlotRuntime,
  SlotStats,
} from './core/types';

export interface GridSnapshot {
  config: AppConfig;
  browsers: DetectedBrowser[];
  sites: Record<string, SiteAdapterConfig>;
  slots: SlotConfig[];
  runtimes: Record<number, SlotRuntime>;
  stats: Record<number, SlotStats>;
  jobs: JobRecord[];
  events: GridEvent[];
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'MultiGrid9',
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw new Error(data.error || `요청 실패 (HTTP ${res.status})`);
  }
  return data;
}

export const gridApi = {
  getState: () => requestJson<GridSnapshot>('/api/state'),
  updateConfig: (patch: Partial<AppConfig>) =>
    requestJson<{ config: AppConfig }>('/api/config', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  updateSlot: (slotId: number, patch: Partial<SlotConfig>) =>
    requestJson<{ slot: SlotConfig; runtime: SlotRuntime }>(`/api/slots/${slotId}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  applyRolePlan: (counts: Partial<Record<SlotConfig['role'], number>>, enableAssignedOnly = false) =>
    requestJson<{ snapshot: GridSnapshot }>('/api/slots/apply-roles', {
      method: 'POST',
      body: JSON.stringify({ counts, enableAssignedOnly }),
    }),
  slotAction: (slotId: number, action: string) =>
    requestJson<{ runtime: SlotRuntime }>(`/api/slots/${slotId}/${action}`, {
      method: 'POST',
    }),
  gridAction: (action: 'launch-all' | 'stop-all' | 'layout', body?: Record<string, unknown>) =>
    requestJson<{ snapshot?: GridSnapshot; config?: AppConfig }>(`/api/grid/${action}`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }),
  updateSite: (siteId: string, patch: Partial<SiteAdapterConfig>) =>
    requestJson<{ site: SiteAdapterConfig }>(`/api/sites/${siteId}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  createJob: (payload: {
    mode: OrchestrationMode;
    goal: string;
    engine: 'gemini' | 'mock';
    tokenMode?: 'eco_1_9' | 'balanced' | 'standard';
    slots?: number[];
    commanderSlot?: number;
    mergerSlot?: number | null;
    debateRoles?: Partial<Record<'A' | 'B' | 'C' | 'D' | 'E', number>>;
    injectDebateRejection?: boolean;
  }) =>
    requestJson<{ jobId: string; job: JobRecord }>('/api/jobs', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  cancelJob: (jobId: string) =>
    requestJson<{ job: JobRecord }>(`/api/jobs/${jobId}/cancel`, {
      method: 'POST',
    }),
  sendFeedback: (jobId: string, taskId: string, good: boolean) =>
    requestJson<{ task: unknown }>(`/api/jobs/${jobId}/tasks/${taskId}/feedback`, {
      method: 'POST',
      body: JSON.stringify({ good }),
    }),
  scanBrowsers: () =>
    requestJson<{
      hostPlatform: string;
      scannedAt: string;
      detectedCount: number;
      message: string;
      browsers: DetectedBrowser[];
    }>('/api/browsers/scan', { method: 'POST' }),
  importBrowsers: (
    browsers: Array<{
      id?: string;
      name: string;
      exePath: string;
      version?: string;
      engine?: 'chromium' | 'gecko';
      cdp?: boolean;
    }>
  ) =>
    requestJson<{ importedCount: number; browsers: DetectedBrowser[] }>('/api/browsers/import', {
      method: 'POST',
      body: JSON.stringify({ browsers }),
    }),
  addCustomBrowser: (payload: {
    name: string;
    exePath: string;
    version?: string;
    engine?: 'chromium' | 'gecko';
    cdp?: boolean;
  }) =>
    requestJson<{ browser: DetectedBrowser; browsers: DetectedBrowser[] }>('/api/browsers/custom', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  removeCustomBrowser: (browserId: string) =>
    requestJson<{ browsers: DetectedBrowser[] }>(`/api/browsers/custom/${encodeURIComponent(browserId)}`, {
      method: 'DELETE',
    }),
  autoAssignBrowsers: (payload: {
    strategy: 'round-robin' | 'single';
    browserId?: string;
    installedOnly?: boolean;
  }) =>
    requestJson<{ slots: SlotConfig[]; snapshot: GridSnapshot }>('/api/browsers/auto-assign', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getBundle: () => requestJson<Record<string, unknown>>('/api/export/bundle'),
  getLiveBrowserStatus: () =>
    requestJson<{
      available: boolean;
      activeSlots: number[];
      engine: string | null;
      maxActivePages: number;
      rendererProcessLimit: number;
    }>('/api/browser-frames/status'),
  bootLiveBrowsers: (items: Array<{ slotId: number; url: string }>, force = false) =>
    requestJson<{
      status: {
        available: boolean;
        activeSlots: number[];
        engine: string | null;
        maxActivePages: number;
        rendererProcessLimit: number;
      };
      queued: number;
    }>('/api/browser-frames/boot-all', {
      method: 'POST',
      body: JSON.stringify({ items, force }),
    }),
  navigateLiveBrowser: (slotId: number, url: string) =>
    requestJson<{ meta: Record<string, unknown> }>(`/api/browser-frames/${slotId}/navigate`, {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),
  actionLiveBrowser: (slotId: number, action: 'back' | 'forward' | 'reload' | 'capture') =>
    requestJson<{ meta: Record<string, unknown> | null }>(`/api/browser-frames/${slotId}/action`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),
  resizeLiveBrowser: (slotId: number, width: number, height: number) =>
    requestJson<{ meta: Record<string, unknown> }>(`/api/browser-frames/${slotId}/resize`, {
      method: 'POST',
      body: JSON.stringify({ width, height }),
    }),
  sendLiveBrowserInput: (
    slotId: number,
    input:
      | { type: 'click'; nx: number; ny: number; button?: 'left' | 'right'; clickCount?: number }
      | { type: 'move'; nx: number; ny: number }
      | { type: 'wheel'; nx: number; ny: number; deltaX: number; deltaY: number }
      | { type: 'text'; text: string; autoFocus?: boolean }
      | { type: 'key'; key: string; code?: string; ctrl?: boolean; shift?: boolean; alt?: boolean }
  ) =>
    requestJson<{ ok: boolean }>(`/api/browser-frames/${slotId}/input`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  inspectLiveBrowser: (slotId: number) =>
    requestJson<{ meta: LivePaneMeta }>(`/api/browser-frames/${slotId}/inspect`, {
      method: 'POST',
    }),
  calibrateLiveBrowserInput: (slotId: number, nx: number, ny: number) =>
    requestJson<{ meta: LivePaneMeta }>(`/api/browser-frames/${slotId}/calibrate`, {
      method: 'POST',
      body: JSON.stringify({ nx, ny }),
    }),
  sendLiveBrowserPrompt: (
    slotId: number,
    payload: { text: string; submit: boolean; clearFirst?: boolean }
  ) =>
    requestJson<{ result: LivePromptSendResult }>(`/api/browser-frames/${slotId}/prompt`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  broadcastLiveBrowserPrompt: (payload: {
    slotIds: number[];
    text: string;
    submit: boolean;
    clearFirst?: boolean;
  }) =>
    requestJson<{ results: LivePromptSendResult[]; stopped: boolean }>(
      '/api/browser-frames/prompt-all',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),
  emergencyStopLiveBrowsers: () =>
    requestJson<{ ok: boolean; stoppedAt: number }>('/api/browser-frames/emergency-stop', {
      method: 'POST',
    }),
};

export interface LivePaneMeta {
  slotId: number;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  width: number;
  height: number;
  seq: number;
  hasFrame: boolean;
  activePage: boolean;
  updatedAt: number;
  error: string | null;
  pageState: 'ready_input' | 'captcha' | 'login_required' | 'browsing';
  challengeReason: string | null;
  detectedInput: {
    found: boolean;
    siteKey: string;
    selector: string | null;
    tag: string | null;
    placeholder: string | null;
    isContentEditable: boolean;
    rect: { nx: number; ny: number; nw: number; nh: number } | null;
    sendButtonFound: boolean;
    sendButtonSelector: string | null;
    confidence: number;
  } | null;
}

export interface LivePromptSendResult {
  slotId: number;
  ok: boolean;
  submitted: boolean;
  dryRun: boolean;
  pageState: 'ready_input' | 'captcha' | 'login_required' | 'browsing';
  reason?: string;
  meta: LivePaneMeta;
}
