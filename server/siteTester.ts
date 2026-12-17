/**
 * 100개 AI 사이트 실시간 연결성 · 어댑터 스키마 · 배치 안전성 일괄 테스트 엔진
 * 보안: 하드코딩된 AI_SITES_100 화이트리스트 ID만 허용하여 SSRF를 원천 차단한다.
 */
import {
  AI_SITES_100,
  AI_SITES_100_MAP,
  createAdapterFromCatalogSite,
  type AiCatalogSite,
} from '../src/core/aiCatalog100';
import { SiteAdapterSchema } from '../src/core/types';
import { generateWindowsBatchScript, SCREEN_PRESETS } from '../src/core/layout';
import { createDefaultSlots } from '../src/core/sites';

export type SiteTestStatus = 'PASS' | 'PROTECTED' | 'ERROR';

export interface SiteTestResult {
  rank: number;
  id: string;
  name: string;
  url: string;
  category: AiCatalogSite['category'];
  status: SiteTestStatus;
  httpStatus: number | null;
  latencyMs: number;
  adapterValid: boolean;
  batchSafe: boolean;
  note: string;
  checkedAt: number;
}

export interface SiteSuiteSummary {
  total: number;
  pass: number;
  protectedCount: number;
  errorCount: number;
  adapterValidCount: number;
  batchSafeCount: number;
  avgLatencyMs: number;
  durationMs: number;
  ranAt: number;
  results: SiteTestResult[];
}

let cachedSuite: SiteSuiteSummary | null = null;

export function getCachedSiteSuite(): SiteSuiteSummary | null {
  return cachedSuite;
}

async function probeSingleSite(site: AiCatalogSite): Promise<SiteTestResult> {
  const started = Date.now();
  let adapterValid = false;
  let batchSafe = false;

  // 1. 어댑터 스키마 검증
  try {
    const adapter = createAdapterFromCatalogSite(site);
    SiteAdapterSchema.parse(adapter);
    adapterValid = true;

    // 2. Windows 배치 런처 주입 안전성 검증
    const slot = createDefaultSlots()[0];
    const bat = generateWindowsBatchScript({
      slots: [{ ...slot, siteId: site.id }],
      sites: { [site.id]: adapter },
      screen: SCREEN_PRESETS[0],
      preset: '3x3',
      gap: 4,
      basePort: 9301,
      controlPort: 7777,
    });
    batchSafe = bat.includes(site.url) && !bat.includes('&') && !bat.includes('|');
  } catch {
    adapterValid = false;
    batchSafe = false;
  }

  // 3. 실제 HTTPS 연결 및 HTTP 응답 프로브 (HEAD 우선, 405/403/501 시 GET 폴백)
  const tryFetch = async (method: 'HEAD' | 'GET') => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(site.url, {
        method,
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
        },
      });
      // 바디는 즉시 취소해 메모리·대역폭 낭비 방지
      res.body?.cancel().catch(() => {});
      return res;
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    let res = await tryFetch('HEAD');
    if (res.status === 405 || res.status === 403 || res.status === 501 || res.status === 400) {
      res = await tryFetch('GET');
    }
    const latencyMs = Date.now() - started;

    if (res.status >= 200 && res.status < 400) {
      return {
        rank: site.rank,
        id: site.id,
        name: site.name,
        url: site.url,
        category: site.category,
        status: 'PASS',
        httpStatus: res.status,
        latencyMs,
        adapterValid,
        batchSafe,
        note: `HTTPS 연결 정상 (HTTP ${res.status})`,
        checkedAt: Date.now(),
      };
    }

    if (res.status === 401 || res.status === 403 || res.status === 429 || res.status === 503) {
      return {
        rank: site.rank,
        id: site.id,
        name: site.name,
        url: site.url,
        category: site.category,
        status: 'PROTECTED',
        httpStatus: res.status,
        latencyMs,
        adapterValid,
        batchSafe,
        note: `봇/로그인 보호 응답 (HTTP ${res.status} — 실제 PC 브라우저 로그인 시 정상 동작)`,
        checkedAt: Date.now(),
      };
    }

    return {
      rank: site.rank,
      id: site.id,
      name: site.name,
      url: site.url,
      category: site.category,
      status: 'ERROR',
      httpStatus: res.status,
      latencyMs,
      adapterValid,
      batchSafe,
      note: `비정상 응답 (HTTP ${res.status})`,
      checkedAt: Date.now(),
    };
  } catch (err) {
    const latencyMs = Date.now() - started;
    const msg = err instanceof Error ? err.message : '네트워크 연결 실패';
    const isAbort = msg.toLowerCase().includes('abort');
    return {
      rank: site.rank,
      id: site.id,
      name: site.name,
      url: site.url,
      category: site.category,
      status: 'ERROR',
      httpStatus: null,
      latencyMs,
      adapterValid,
      batchSafe,
      note: isAbort ? '응답 시간 초과 (5초)' : `연결 실패 (${msg.slice(0, 60)})`,
      checkedAt: Date.now(),
    };
  }
}

/** 100개 AI 사이트(또는 지정된 화이트리스트 부분집합)를 동시 워커 풀로 일괄 테스트한다. */
export async function runAiSitesTestSuite(ids?: string[]): Promise<SiteSuiteSummary> {
  const started = Date.now();
  const targets: AiCatalogSite[] =
    Array.isArray(ids) && ids.length > 0
      ? ids.map((id) => AI_SITES_100_MAP.get(id)).filter((s): s is AiCatalogSite => Boolean(s))
      : AI_SITES_100;

  const results: SiteTestResult[] = new Array(targets.length);
  const concurrency = 16;
  let cursor = 0;

  const worker = async () => {
    while (cursor < targets.length) {
      const idx = cursor++;
      results[idx] = await probeSingleSite(targets[idx]);
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, () => worker()));

  const pass = results.filter((r) => r.status === 'PASS').length;
  const protectedCount = results.filter((r) => r.status === 'PROTECTED').length;
  const errorCount = results.filter((r) => r.status === 'ERROR').length;
  const adapterValidCount = results.filter((r) => r.adapterValid).length;
  const batchSafeCount = results.filter((r) => r.batchSafe).length;
  const avgLatencyMs =
    results.length > 0
      ? Math.round(results.reduce((sum, r) => sum + r.latencyMs, 0) / results.length)
      : 0;

  const summary: SiteSuiteSummary = {
    total: results.length,
    pass,
    protectedCount,
    errorCount,
    adapterValidCount,
    batchSafeCount,
    avgLatencyMs,
    durationMs: Date.now() - started,
    ranAt: Date.now(),
    results,
  };

  if (!ids || ids.length === 0 || ids.length === AI_SITES_100.length) {
    cachedSuite = summary;
  }

  return summary;
}
