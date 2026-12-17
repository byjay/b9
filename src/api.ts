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
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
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
  getBundle: () => requestJson<Record<string, unknown>>('/api/export/bundle'),
};
