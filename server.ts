/**
 * MultiWeb Grid 9 풀스택 Express 서버 + Vite 개발 미들웨어 (포트 3000)
 */
import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { z } from 'zod';
import { gridStore } from './server/store.ts';
import { cancelOrchestrationJob, startOrchestrationJob } from './server/orchestrator.ts';
import {
  computeGridLayout,
  generateSingleSlotBatchScript,
  generateWindowsBatchScript,
  SCREEN_PRESETS,
} from './src/core/layout.ts';
import {
  buildIsolatedProfileDir,
  classifyBrowserExe,
  generateWindowsBrowserScannerBat,
} from './src/core/detector.ts';
import {
  AutoAssignBrowsersSchema,
  CustomBrowserSchema,
  ImportBrowsersSchema,
  RolePlanApplySchema,
} from './src/core/types.ts';
import {
  generateWindowsExeBuilderBat,
  normalizeSlugId,
  scanLocalInstalledBrowsers,
} from './server/browserScanner.ts';
import {
  liveBrowserPool,
  type LivePaneMetadata,
} from './server/liveBrowserPool.ts';
import { validateSafePublicBrowserUrl } from './src/core/browserUrlGuard.ts';

const PORT = Number(process.env.PORT) || 3000;

async function createApp() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      const errObj = err as { status?: number; type?: string } | null;
      if (errObj?.type === 'entity.too.large' || errObj?.status === 413) {
        return res.status(413).json({ error: '요청 본문이 너무 큽니다 (최대 2MB).' });
      }
      if (err instanceof SyntaxError && 'body' in err) {
        return res.status(400).json({ error: '유효하지 않은 JSON 요청 본문입니다.' });
      }
      return next(err);
    }
  );

  const formatErr = (err: unknown, fallback: string) =>
    err instanceof z.ZodError
      ? err.issues.map((i) => i.message).join(', ')
      : err instanceof Error
        ? err.message
        : fallback;

  const parseSlotIdParam = (raw: string): number | null => {
    const id = Number(raw);
    return Number.isInteger(id) && id >= 1 && id <= 9 ? id : null;
  };

  // IP별 슬라이딩 윈도우 레이트리밋 (상태 변경 API 보호 · 메모리 상한 적용)
  const rateLimitBuckets = new Map<string, number[]>();
  const MAX_RATE_LIMIT_BUCKETS = 1000;
  const checkRateLimit = (key: string, maxRequests: number, windowMs: number): number | null => {
    const now = Date.now();
    const cutoff = now - windowMs;
    const recent = (rateLimitBuckets.get(key) ?? []).filter((ts) => ts >= cutoff);
    if (recent.length >= maxRequests) {
      rateLimitBuckets.set(key, recent);
      return Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000));
    }
    recent.push(now);
    rateLimitBuckets.set(key, recent);
    if (rateLimitBuckets.size > 500) {
      for (const [bucketKey, timestamps] of rateLimitBuckets) {
        if (timestamps.length === 0 || timestamps[timestamps.length - 1] < cutoff) {
          rateLimitBuckets.delete(bucketKey);
        }
      }
      while (rateLimitBuckets.size > MAX_RATE_LIMIT_BUCKETS) {
        const oldestKey = rateLimitBuckets.keys().next().value;
        if (oldestKey === undefined) break;
        rateLimitBuckets.delete(oldestKey);
      }
    }
    return null;
  };

  const trustProxy = process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true';

  // 상태 변경 API 보안 가드: 커스텀 헤더(X-Requested-With) 필수 + Origin 엄격 검증 + 레이트리밋
  app.use('/api', (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
      return next();
    }

    if (req.headers['x-requested-with'] !== 'MultiGrid9') {
      return res
        .status(403)
        .json({ error: '허용되지 않은 요청입니다(필수 요청 헤더 누락).' });
    }

    const origin = req.headers.origin;
    if (origin) {
      try {
        const parsedOrigin = new URL(origin);
        const host = req.headers.host;
        const forwardedHost =
          trustProxy && typeof req.headers['x-forwarded-host'] === 'string'
            ? req.headers['x-forwarded-host'].split(',')[0].trim()
            : '';

        let appOrigin: string | null = null;
        let pairedPreviewOrigin: string | null = null;
        if (process.env.APP_URL) {
          try {
            const appUrl = new URL(process.env.APP_URL);
            appOrigin = appUrl.origin;
            if (appUrl.hostname.startsWith('ais-dev-')) {
              pairedPreviewOrigin = `${appUrl.protocol}//${appUrl.host.replace(/^ais-dev-/, 'ais-pre-')}`;
            } else if (appUrl.hostname.startsWith('ais-pre-')) {
              pairedPreviewOrigin = `${appUrl.protocol}//${appUrl.host.replace(/^ais-pre-/, 'ais-dev-')}`;
            }
          } catch {
            // 잘못된 APP_URL 환경변수는 무시하고 호스트 비교로 폴백
          }
        }

        const isSameHost = Boolean(
          (host && parsedOrigin.host === host) ||
            (forwardedHost && parsedOrigin.host === forwardedHost)
        );
        const isLoopback =
          parsedOrigin.hostname === 'localhost' || parsedOrigin.hostname === '127.0.0.1';
        const isAppOrigin = Boolean(
          (appOrigin && parsedOrigin.origin === appOrigin) ||
            (pairedPreviewOrigin && parsedOrigin.origin === pairedPreviewOrigin)
        );
        if (!isSameHost && !isLoopback && !isAppOrigin) {
          return res.status(403).json({ error: '허용되지 않은 출처(Origin)의 요청입니다.' });
        }
      } catch {
        return res.status(403).json({ error: '유효하지 않은 Origin 헤더입니다.' });
      }
    }

    const forwardedFor =
      trustProxy && typeof req.headers['x-forwarded-for'] === 'string'
        ? req.headers['x-forwarded-for'].split(',')[0].trim()
        : '';
    const clientIp = forwardedFor || req.socket.remoteAddress || 'unknown';
    const isJobCreate = req.method === 'POST' && req.path === '/jobs';
    const isBrowserFrameInteractive = req.path.startsWith('/browser-frames/');
    const retryAfter = isJobCreate
      ? checkRateLimit(`jobs:${clientIp}`, 20, 60_000)
      : isBrowserFrameInteractive
        ? checkRateLimit(`frames:${clientIp}`, 600, 60_000)
        : checkRateLimit(`mut:${clientIp}`, 120, 60_000);
    if (retryAfter !== null) {
      res.setHeader('Retry-After', String(retryAfter));
      return res
        .status(429)
        .json({ error: `요청이 너무 많습니다. ${retryAfter}초 후 다시 시도해 주세요.` });
    }

    return next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, status: 'ready' });
  });

  // 실시간 상태 푸시용 SSE 스트림 (연결 상한 + 안전 정리)
  let activeSseClients = 0;
  const MAX_SSE_CLIENTS = 50;

  app.get('/api/stream', (req, res) => {
    if (activeSseClients >= MAX_SSE_CLIENTS) {
      return res.status(503).json({ error: '실시간 스트림 동시 연결 한도를 초과했습니다.' });
    }
    activeSseClients += 1;

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      activeSseClients = Math.max(0, activeSseClients - 1);
      clearInterval(heartbeat);
      gridStore.off('update', onUpdate);
    };

    const sendEvent = (payload: unknown) => {
      if (cleaned || res.writableEnded || res.destroyed) {
        cleanup();
        return;
      }
      try {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      } catch {
        cleanup();
      }
    };

    const onUpdate = (payload: unknown) => {
      sendEvent(payload);
    };
    gridStore.on('update', onUpdate);

    const heartbeat = setInterval(() => {
      if (cleaned || res.writableEnded || res.destroyed) {
        cleanup();
        return;
      }
      try {
        res.write(': ping\n\n');
      } catch {
        cleanup();
      }
    }, 20000);

    sendEvent({ type: 'init', snapshot: gridStore.getSnapshot() });

    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
  });

  // 전체 상태 스냅샷 조회
  app.get('/api/state', (_req, res) => {
    res.json(gridStore.getSnapshot());
  });

  // 브라우저 탐지 결과 조회 (명세 6.4)
  app.get('/api/browsers', (_req, res) => {
    res.json({ browsers: gridStore.getBrowsers() });
  });

  // 앱 설정 수정 (레이아웃, 지휘/통합 슬롯, 가중치, 약관 동의 등)
  app.put('/api/config', (req, res) => {
    try {
      const updated = gridStore.updateConfig(req.body ?? {});
      res.json({ config: updated });
    } catch (err) {
      res.status(400).json({ error: formatErr(err, '설정 검증 실패') });
    }
  });

  // 슬롯 목록 조회 및 개별 수정
  app.get('/api/slots', (_req, res) => {
    res.json({ slots: gridStore.getSlots(), runtimes: gridStore.getSnapshot().runtimes });
  });

  app.put('/api/slots/:id', (req, res) => {
    try {
      const slotId = Number(req.params.id);
      if (!Number.isInteger(slotId) || slotId < 1 || slotId > 9) {
        return res.status(400).json({ error: '슬롯 번호는 1~9 사이여야 합니다.' });
      }
      const updated = gridStore.updateSlot(slotId, req.body ?? {});
      return res.json({ slot: updated, runtime: gridStore.getRuntime(slotId) });
    } catch (err) {
      return res.status(400).json({ error: formatErr(err, '슬롯 수정 실패') });
    }
  });

  // 9개 슬롯 에이전트 역할 일괄 배정 (개발 · 감리 · 디자인 · 마케팅 · 빌드)
  app.post('/api/slots/apply-roles', (req, res) => {
    try {
      const parsed = RolePlanApplySchema.parse(req.body ?? {});
      gridStore.applyRolePlan(parsed.counts, Boolean(parsed.enableAssignedOnly));
      return res.json({ snapshot: gridStore.getSnapshot() });
    } catch (err) {
      return res.status(400).json({ error: formatErr(err, '역할 일괄 적용 실패') });
    }
  });

  // 슬롯 제어 액션 (launch, stop, restart, front, pause, resume, reset-profile, 상태 시뮬레이션)
  app.post('/api/slots/:id/:action', (req, res) => {
    try {
      const slotId = parseSlotIdParam(req.params.id);
      if (slotId === null) {
        return res.status(400).json({ error: '슬롯 번호는 1~9 사이여야 합니다.' });
      }
      const action = req.params.action;
      const slot = gridStore.getSlot(slotId);
      const rt = gridStore.getRuntime(slotId);

      switch (action) {
        case 'launch': {
          if (rt.state === 'OFFLINE' || rt.state === 'ERROR') {
            gridStore.setPaneState(slotId, 'LAUNCHING', '사용자 실행');
            gridStore.setPaneState(slotId, 'CONNECTING', `CDP :${rt.cdpPort} 연결`);
            gridStore.setPaneState(slotId, 'READY', '준비 완료');
          }
          break;
        }
        case 'stop': {
          gridStore.setPaneState(slotId, 'OFFLINE', '사용자 종료', {
            currentTaskId: null,
            currentTaskTitle: null,
            startedAt: null,
            activeTasks: 0,
          });
          break;
        }
        case 'restart': {
          if (rt.state !== 'OFFLINE') {
            gridStore.setPaneState(slotId, 'OFFLINE', '재시작 종료');
          }
          gridStore.setPaneState(slotId, 'LAUNCHING', '재시작 기동');
          gridStore.setPaneState(slotId, 'CONNECTING', `CDP :${rt.cdpPort} 재연결`);
          gridStore.setPaneState(slotId, 'READY', '재시작 완료');
          break;
        }
        case 'front': {
          gridStore.addEvent({
            slotId,
            jobId: null,
            taskId: null,
            level: 'info',
            type: 'log',
            message: `슬롯 ${slotId}(${slot.browserId} :${rt.cdpPort}) 창을 최상단(bringToFront)으로 전환했습니다.`,
          });
          break;
        }
        case 'pause': {
          gridStore.setPaneState(slotId, 'PAUSED', '사용자 일시정지', {
            pauseReason: '사용자가 수동 일시정지함',
          });
          break;
        }
        case 'resume': {
          if (slot.loginStatus === 'needs_login') {
            gridStore.updateSlot(slotId, { loginStatus: 'logged_in' });
          } else {
            gridStore.setPaneState(slotId, 'READY', '사용자 재개 / 상태 해소', {
              pauseReason: null,
              cooldownUntil: null,
            });
          }
          break;
        }
        case 'reset-profile': {
          const freshDir = buildIsolatedProfileDir(slotId, slot.browserId);
          gridStore.updateSlot(slotId, { profileDir: freshDir, loginStatus: 'needs_login' });
          gridStore.addEvent({
            slotId,
            jobId: null,
            taskId: null,
            level: 'warn',
            type: 'log',
            message: `슬롯 ${slotId} 프로필(${freshDir}) 초기화 요청 기록됨 — 재실행 시 재로그인이 필요합니다.`,
          });
          break;
        }
        case 'simulate-captcha': {
          gridStore.setPaneState(slotId, 'PAUSED', 'BLOCKED(CAPTCHA 감지)', {
            pauseReason: 'CAPTCHA/봇 차단 감지 — 자동 우회 금지 정책으로 일시정지됨',
          });
          break;
        }
        case 'simulate-login': {
          gridStore.setPaneState(slotId, 'LOGIN_REQUIRED', '세션 만료 / 로그인 필요', {
            pauseReason: '해당 브라우저 창에서 사용자가 직접 로그인해야 합니다.',
          });
          break;
        }
        case 'simulate-ratelimit': {
          const cooldownMs = gridStore.getSites()[slot.siteId]?.cooldownMs ?? 600000;
          gridStore.setPaneState(slotId, 'PAUSED', 'RATE_LIMITED(사용 한도 감지)', {
            cooldownUntil: Date.now() + cooldownMs,
            pauseReason: `사용 한도 응답 감지 (${Math.round(cooldownMs / 60000)}분 쿨다운 · 타 슬롯 자동 재배정)`,
          });
          break;
        }
        case 'kill': {
          gridStore.setPaneState(slotId, 'ERROR', '프로세스 강제 종료 감지(재기동 실패)', {
            lastError: '브라우저 CDP 연결이 강제 종료되었습니다.',
          });
          break;
        }
        default:
          return res.status(400).json({ error: `지원하지 않는 슬롯 액션입니다: ${action}` });
      }

      return res.json({ runtime: gridStore.getRuntime(slotId) });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : '슬롯 제어 실패' });
    }
  });

  // 전체 그리드 제어 (launch-all, stop-all, layout)
  app.post('/api/grid/:action', (req, res) => {
    try {
      const action = req.params.action;
      if (action === 'launch-all') {
        for (const slot of gridStore.getSlots()) {
          if (!slot.enabled) continue;
          const rt = gridStore.getRuntime(slot.id);
          if (rt.state === 'OFFLINE' || rt.state === 'ERROR') {
            gridStore.setPaneState(slot.id, 'LAUNCHING', '전체 실행');
            gridStore.setPaneState(slot.id, 'CONNECTING', 'CDP 연결');
            gridStore.setPaneState(slot.id, 'READY', '준비 완료');
          } else if (rt.state === 'PAUSED' || rt.state === 'LOGIN_REQUIRED') {
            gridStore.setPaneState(slot.id, 'READY', '전체 실행 복귀');
          }
        }
      } else if (action === 'stop-all') {
        for (const slot of gridStore.getSlots()) {
          const rt = gridStore.getRuntime(slot.id);
          if (rt.state !== 'OFFLINE') {
            gridStore.setPaneState(slot.id, 'OFFLINE', '전체 종료', {
              currentTaskId: null,
              currentTaskTitle: null,
              startedAt: null,
              activeTasks: 0,
            });
          }
        }
      } else if (action === 'layout') {
        const preset = req.body?.layout ?? gridStore.getConfig().layout;
        const monitorIndex = Number(req.body?.monitorIndex ?? gridStore.getConfig().monitorIndex);
        const gap = Number(req.body?.gap ?? gridStore.getConfig().gap);
        gridStore.updateConfig({ layout: preset, monitorIndex, gap });
        const screen = SCREEN_PRESETS[monitorIndex] ?? SCREEN_PRESETS[0];
        const rects = computeGridLayout(screen, preset, gap);
        gridStore.addEvent({
          slotId: null,
          jobId: null,
          taskId: null,
          level: 'info',
          type: 'log',
          message: `전체 창 재배치 적용: ${preset} (${screen.label}, gap=${gap}px)`,
        });
        return res.json({ rects, config: gridStore.getConfig() });
      } else {
        return res.status(400).json({ error: `알 수 없는 그리드 액션: ${action}` });
      }
      return res.json({ snapshot: gridStore.getSnapshot() });
    } catch (err) {
      return res.status(400).json({ error: formatErr(err, '그리드 제어 실패') });
    }
  });

  // PC 설치 브라우저 자동 검색 · 가져오기 · 커스텀 등록 · 9창 자동 배정
  app.post('/api/browsers/scan', (_req, res) => {
    try {
      const result = scanLocalInstalledBrowsers();
      const browsers =
        result.browsers.length > 0
          ? gridStore.mergeBrowsers(result.browsers, `호스트(${result.hostPlatform}) 브라우저 스캔`)
          : gridStore.getBrowsers();
      return res.json({
        hostPlatform: result.hostPlatform,
        scannedAt: result.scannedAt,
        detectedCount: result.browsers.length,
        message: result.message,
        browsers,
      });
    } catch (err) {
      return res.status(500).json({ error: formatErr(err, 'PC 브라우저 스캔 실패') });
    }
  });

  app.post('/api/browsers/import', (req, res) => {
    try {
      const parsed = ImportBrowsersSchema.parse(req.body ?? {});
      const scannedAt = new Date().toISOString();
      const mapped = parsed.browsers.map((b, idx) => {
        const meta = classifyBrowserExe(b.exePath);
        const engine = b.engine ?? meta?.engine ?? 'chromium';
        const cdp = b.cdp ?? (engine === 'chromium');
        const id = b.id ?? meta?.id ?? normalizeSlugId(b.name, `pc-browser-${idx + 1}`);
        return {
          id,
          name: b.name.trim(),
          exePath: b.exePath.trim(),
          version: b.version?.trim() || 'detected',
          engine,
          cdp,
          unsupportedReason: cdp
            ? undefined
            : 'Gecko 엔진은 크로미움 CDP 자동 제어를 지원하지 않습니다(외부 창 실행만 가능).',
          installed: true,
          source: 'imported' as const,
          detectedAt: scannedAt,
        };
      });
      const browsers = gridStore.mergeBrowsers(mapped, 'Windows PC 스캔 결과 가져오기');
      return res.json({ importedCount: mapped.length, browsers });
    } catch (err) {
      return res.status(400).json({ error: formatErr(err, '브라우저 목록 가져오기 실패') });
    }
  });

  app.post('/api/browsers/custom', (req, res) => {
    try {
      const parsed = CustomBrowserSchema.parse(req.body ?? {});
      const browser = gridStore.addCustomBrowser(parsed);
      return res.status(201).json({ browser, browsers: gridStore.getBrowsers() });
    } catch (err) {
      return res.status(400).json({ error: formatErr(err, '브라우저 등록 실패') });
    }
  });

  app.delete('/api/browsers/custom/:id', (req, res) => {
    try {
      const browsers = gridStore.removeCustomBrowser(req.params.id);
      return res.json({ browsers });
    } catch (err) {
      return res.status(400).json({ error: formatErr(err, '브라우저 삭제 실패') });
    }
  });

  app.post('/api/browsers/auto-assign', (req, res) => {
    try {
      const parsed = AutoAssignBrowsersSchema.parse(req.body ?? {});
      const slots = gridStore.autoAssignBrowsersToSlots(
        parsed.strategy,
        parsed.browserId,
        parsed.installedOnly
      );
      return res.json({ slots, snapshot: gridStore.getSnapshot() });
    } catch (err) {
      return res.status(400).json({ error: formatErr(err, '브라우저 자동 배정 실패') });
    }
  });

  // 사이트 어댑터 JSON 조회/저장 (보정 결과 포함)
  app.put('/api/sites/:id', (req, res) => {
    try {
      const updated = gridStore.updateSite(req.params.id, req.body ?? {});
      return res.json({ site: updated });
    } catch (err) {
      return res.status(400).json({ error: formatErr(err, '어댑터 저장 실패') });
    }
  });

  // 오케스트레이션 Job 투입 및 조회
  const CreateJobSchema = z.object({
    mode: z.enum(['broadcast', 'split', 'pipeline', 'debate', 'ensemble']),
    goal: z.string().trim().min(2, '작업 목표를 2자 이상 입력하세요.').max(10000, '작업 목표는 10,000자 이하로 입력하세요.'),
    engine: z.enum(['gemini', 'mock']).default('mock'),
    tokenMode: z.enum(['eco_1_9', 'balanced', 'standard']).default('eco_1_9'),
    slots: z.array(z.number().int().min(1).max(9)).optional(),
    commanderSlot: z.number().int().min(1).max(9).optional(),
    mergerSlot: z.number().int().min(1).max(9).nullable().optional(),
    debateRoles: z
      .object({
        A: z.number().int().min(1).max(9).optional(),
        B: z.number().int().min(1).max(9).optional(),
        C: z.number().int().min(1).max(9).optional(),
        D: z.number().int().min(1).max(9).optional(),
        E: z.number().int().min(1).max(9).optional(),
      })
      .optional(),
    injectDebateRejection: z.boolean().optional(),
  });

  app.get('/api/jobs', (_req, res) => {
    res.json({ jobs: gridStore.getJobs() });
  });

  app.post('/api/jobs', (req, res) => {
    try {
      const parsed = CreateJobSchema.parse(req.body);
      const job = startOrchestrationJob(parsed);
      return res.status(201).json({ jobId: job.id, job });
    } catch (err) {
      const msg =
        err instanceof z.ZodError
          ? err.issues.map((i) => i.message).join(', ')
          : err instanceof Error
            ? err.message
            : '작업 생성 실패';
      const status = msg.includes('이미 실행 중인 작업') ? 409 : 400;
      return res.status(status).json({ error: msg });
    }
  });

  app.get('/api/jobs/:id', (req, res) => {
    const job = gridStore.getJob(req.params.id);
    if (!job) return res.status(404).json({ error: '작업을 찾을 수 없습니다.' });
    return res.json({ job });
  });

  app.post('/api/jobs/:id/cancel', (req, res) => {
    try {
      const job = cancelOrchestrationJob(req.params.id);
      return res.json({ job });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '취소 실패';
      const status = msg.includes('이미 종료된 작업') ? 409 : 400;
      return res.status(status).json({ error: msg });
    }
  });

  // 좋아요/싫어요 피드백 → slot_stats 반영 (명세 4.6, 6.4)
  app.post('/api/jobs/:jobId/tasks/:taskId/feedback', (req, res) => {
    try {
      const { jobId, taskId } = req.params;
      const good = Boolean(req.body?.good);
      const job = gridStore.getJob(jobId);
      if (!job) return res.status(404).json({ error: '작업을 찾을 수 없습니다.' });
      const task = job.tasks.find((t) => t.id === taskId);
      if (!task) return res.status(404).json({ error: '하위작업을 찾을 수 없습니다.' });

      const nextFeedback = good ? 'good' : 'bad';
      if (task.feedback !== nextFeedback) {
        task.feedback = nextFeedback;
        if (task.assignedSlot) {
          gridStore.recordSlotOutcome(task.assignedSlot, { success: good });
        }
        gridStore.upsertJob(job);
      }
      return res.json({ task, stats: task.assignedSlot ? gridStore.getStats(task.assignedSlot) : null });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : '피드백 반영 실패' });
    }
  });

  // Windows start.bat 및 설정 번들 내보내기
  app.get('/api/export/batch', (req, res) => {
    const config = gridStore.getConfig();
    const monitorIndex = Number(req.query.monitorIndex ?? config.monitorIndex);
    const screen = SCREEN_PRESETS[monitorIndex] ?? SCREEN_PRESETS[0];
    const script = generateWindowsBatchScript({
      slots: gridStore.getSlots(),
      sites: gridStore.getSites(),
      screen,
      preset: config.layout,
      gap: config.gap,
      basePort: config.basePort,
      controlPort: config.port,
    });
    if (req.query.format === 'json') {
      return res.json({ filename: 'start-multigrid9.bat', script });
    }
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="start-multigrid9.bat"');
    return res.send(script);
  });

  // 단일 슬롯 전용 계정 로그인 창 실행 스크립트 (.bat) 다운로드
  app.get('/api/export/slot-batch/:id', (req, res) => {
    const slotId = Number(req.params.id);
    if (!Number.isInteger(slotId) || slotId < 1 || slotId > 9) {
      return res.status(400).json({ error: '슬롯 번호는 1~9 사이여야 합니다.' });
    }
    const config = gridStore.getConfig();
    const slot = gridStore.getSlot(slotId);
    const site = gridStore.getSites()[slot.siteId];
    const monitorIndex = Number(req.query.monitorIndex ?? config.monitorIndex);
    const screen = SCREEN_PRESETS[monitorIndex] ?? SCREEN_PRESETS[0];
    const script = generateSingleSlotBatchScript({
      slot,
      site,
      screen,
      preset: config.layout,
      gap: config.gap,
      basePort: config.basePort,
    });
    const padded = String(slotId).padStart(2, '0');
    const filename = `slot-${padded}-login.bat`;
    if (req.query.format === 'json') {
      const startLine =
        script
          .split('\r\n')
          .find((line) => line.startsWith('start "MultiGrid9-Slot')) ?? '';
      return res.json({
        filename,
        script,
        command: startLine,
        profileDir: slot.profileDir,
      });
    }
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(script);
  });

  app.get('/api/export/browser-scanner', (req, res) => {
    const script = generateWindowsBrowserScannerBat();
    const filename = 'scan-pc-browsers.bat';
    if (req.query.format === 'json') {
      return res.json({ filename, script });
    }
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(script);
  });

  app.get('/api/export/exe-builder', (req, res) => {
    const script = generateWindowsExeBuilderBat();
    const filename = 'build-multiweb-grid9-exe.bat';
    if (req.query.format === 'json') {
      return res.json({ filename, script });
    }
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(script);
  });

  app.get('/api/export/bundle', (_req, res) => {
    const decisionsPath = path.resolve(process.cwd(), 'docs', 'DECISIONS.md');
    const decisions = fs.existsSync(decisionsPath) ? fs.readFileSync(decisionsPath, 'utf8') : '';
    res.json({
      exportedAt: new Date().toISOString(),
      appConfig: gridStore.getConfig(),
      browsers: gridStore.getBrowsers(),
      sites: gridStore.getSites(),
      slots: gridStore.getSlots(),
      decisions,
    });
  });

  // === 서버 내장 실시간 9창 멀티 브라우저 (Chromium CDP Screencast + 인터랙티브 입력) ===
  const LiveNavigateSchema = z.object({
    url: z.string().trim().min(1).max(2048),
  });
  const LiveActionSchema = z.object({
    action: z.enum(['back', 'forward', 'reload', 'capture']),
  });
  const LiveResizeSchema = z.object({
    width: z.number().int().min(480).max(1280),
    height: z.number().int().min(320).max(820),
  });
  const LiveInputSchema = z.discriminatedUnion('type', [
    z.object({
      type: z.literal('click'),
      nx: z.number().min(0).max(1),
      ny: z.number().min(0).max(1),
      button: z.enum(['left', 'right']).optional(),
      clickCount: z.number().int().min(1).max(2).optional(),
    }),
    z.object({
      type: z.literal('move'),
      nx: z.number().min(0).max(1),
      ny: z.number().min(0).max(1),
    }),
    z.object({
      type: z.literal('wheel'),
      nx: z.number().min(0).max(1),
      ny: z.number().min(0).max(1),
      deltaX: z.number().min(-1200).max(1200),
      deltaY: z.number().min(-1200).max(1200),
    }),
    z.object({
      type: z.literal('text'),
      text: z.string().min(1).max(2000),
      autoFocus: z.boolean().optional(),
    }),
    z.object({
      type: z.literal('key'),
      key: z.string().min(1).max(32),
      code: z.string().max(32).optional(),
      ctrl: z.boolean().optional(),
      shift: z.boolean().optional(),
      alt: z.boolean().optional(),
    }),
  ]);
  const LiveBootAllSchema = z.object({
    items: z
      .array(
        z.object({
          slotId: z.number().int().min(1).max(9),
          url: z.string().trim().min(1).max(2048),
        })
      )
      .min(1)
      .max(9),
    force: z.boolean().optional(),
  });

  const LivePromptSchema = z.object({
    text: z.string().trim().min(1, '전송할 프롬프트를 입력해 주세요.').max(4000, '프롬프트는 4,000자 이하로 입력해 주세요.'),
    submit: z.boolean().default(true),
    clearFirst: z.boolean().optional(),
  });
  const LiveBroadcastPromptSchema = z.object({
    slotIds: z.array(z.number().int().min(1).max(9)).min(1).max(9),
    text: z.string().trim().min(1, '전송할 프롬프트를 입력해 주세요.').max(4000, '프롬프트는 4,000자 이하로 입력해 주세요.'),
    submit: z.boolean().default(true),
    clearFirst: z.boolean().optional(),
  });
  const LiveCalibrateSchema = z.object({
    nx: z.number().min(0).max(1),
    ny: z.number().min(0).max(1),
  });

  app.get('/api/browser-frames/status', (_req, res) => {
    res.json(liveBrowserPool.getStatus());
  });

  let activeFrameSseClients = 0;
  app.get('/api/browser-frames/stream', (req, res) => {
    if (activeFrameSseClients >= MAX_SSE_CLIENTS) {
      return res.status(503).json({ error: '실시간 브라우저 스트림 연결 한도에 도달했습니다.' });
    }
    activeFrameSseClients += 1;

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      activeFrameSseClients = Math.max(0, activeFrameSseClients - 1);
      clearInterval(heartbeat);
      liveBrowserPool.off('update', onUpdate);
    };

    const writeEvent = (payload: unknown) => {
      if (cleaned || res.writableEnded || res.destroyed) {
        cleanup();
        return;
      }
      try {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      } catch {
        cleanup();
      }
    };

    const onUpdate = (meta: LivePaneMetadata) => writeEvent({ type: 'update', meta });
    liveBrowserPool.on('update', onUpdate);

    const heartbeat = setInterval(() => {
      if (cleaned || res.writableEnded || res.destroyed) {
        cleanup();
        return;
      }
      try {
        res.write(': ping\n\n');
      } catch {
        cleanup();
      }
    }, 20_000);

    writeEvent({
      type: 'init',
      status: liveBrowserPool.getStatus(),
      metas: liveBrowserPool.getAllPaneMetas(),
    });

    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
    return undefined;
  });

  app.get('/api/browser-frames/:slotId/screenshot', async (req, res) => {
    const slotId = parseSlotIdParam(req.params.slotId);
    if (slotId === null) {
      return res.status(400).json({ error: '유효하지 않은 슬롯 번호입니다.' });
    }
    // ?refresh=1: 캐시된 마지막 프레임 대신 활성 페이지를 즉시 새로 캡처해 반환한다.
    if (req.query.refresh === '1' || req.query.refresh === 'true') {
      const meta = liveBrowserPool.getPaneMeta(slotId);
      if (meta?.activePage) {
        await liveBrowserPool.captureOnce(slotId).catch(() => null);
      }
    }
    const latest = liveBrowserPool.getLatestJpeg(slotId);
    if (!latest) {
      return res.status(404).json({ error: '아직 캡처된 화면이 없습니다.' });
    }
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'no-store');
    return res.send(latest.buffer);
  });

  app.post('/api/browser-frames/boot-all', (req, res) => {
    try {
      const parsed = LiveBootAllSchema.parse(req.body);
      if (!liveBrowserPool.isAvailable()) {
        return res.status(503).json({
          error: '서버 환경에 실행 가능한 내장 Chromium이 없습니다.',
        });
      }
      for (const item of parsed.items) {
        const check = validateSafePublicBrowserUrl(item.url);
        if (!check.ok) {
          return res.status(400).json({ error: `창 #${item.slotId}: ${check.error}` });
        }
      }
      liveBrowserPool.queueBootSlots(parsed.items, { force: Boolean(parsed.force) });
      return res.json({
        status: liveBrowserPool.getStatus(),
        queued: parsed.items.length,
      });
    } catch (err) {
      return res.status(400).json({ error: formatErr(err, '9창 브라우저 부팅 실패') });
    }
  });

  app.post('/api/browser-frames/prompt-all', async (req, res) => {
    try {
      const parsed = LiveBroadcastPromptSchema.parse(req.body);
      if (!liveBrowserPool.isAvailable()) {
        return res.status(503).json({
          error: '서버 환경에 실행 가능한 내장 Chromium이 없습니다.',
        });
      }
      const outcome = await liveBrowserPool.broadcastPromptToSlots(parsed.slotIds, {
        text: parsed.text,
        submit: parsed.submit,
        clearFirst: parsed.clearFirst,
      });
      return res.json(outcome);
    } catch (err) {
      return res.status(400).json({ error: formatErr(err, 'AI 대화창 동시 전송 실패') });
    }
  });

  app.post('/api/browser-frames/emergency-stop', (_req, res) => {
    const stopped = liveBrowserPool.emergencyStop();
    return res.json({ ok: true, ...stopped });
  });

  app.post('/api/browser-frames/:slotId/navigate', async (req, res) => {
    try {
      const slotId = parseSlotIdParam(req.params.slotId);
      if (slotId === null) {
        return res.status(400).json({ error: '슬롯 번호는 1~9 사이여야 합니다.' });
      }
      const parsed = LiveNavigateSchema.parse(req.body);
      const meta = await liveBrowserPool.navigate(slotId, parsed.url);
      return res.json({ meta });
    } catch (err) {
      return res.status(400).json({ error: formatErr(err, '페이지 이동 실패') });
    }
  });

  app.post('/api/browser-frames/:slotId/action', async (req, res) => {
    try {
      const slotId = parseSlotIdParam(req.params.slotId);
      if (slotId === null) {
        return res.status(400).json({ error: '슬롯 번호는 1~9 사이여야 합니다.' });
      }
      const parsed = LiveActionSchema.parse(req.body);
      let meta: LivePaneMetadata | null = null;
      if (parsed.action === 'back') meta = await liveBrowserPool.goBack(slotId);
      else if (parsed.action === 'forward') meta = await liveBrowserPool.goForward(slotId);
      else if (parsed.action === 'reload') meta = await liveBrowserPool.reload(slotId);
      else if (parsed.action === 'capture') {
        const snap = await liveBrowserPool.captureOnce(slotId);
        meta = snap ?? liveBrowserPool.getPaneMeta(slotId);
      }
      return res.json({ meta });
    } catch (err) {
      return res.status(400).json({ error: formatErr(err, '브라우저 제어 실패') });
    }
  });

  app.post('/api/browser-frames/:slotId/resize', async (req, res) => {
    try {
      const slotId = parseSlotIdParam(req.params.slotId);
      if (slotId === null) {
        return res.status(400).json({ error: '슬롯 번호는 1~9 사이여야 합니다.' });
      }
      const parsed = LiveResizeSchema.parse(req.body);
      const meta = await liveBrowserPool.resize(slotId, parsed.width, parsed.height);
      return res.json({ meta });
    } catch (err) {
      return res.status(400).json({ error: formatErr(err, '창 크기 조정 실패') });
    }
  });

  app.post('/api/browser-frames/:slotId/input', async (req, res) => {
    try {
      const slotId = parseSlotIdParam(req.params.slotId);
      if (slotId === null) {
        return res.status(400).json({ error: '슬롯 번호는 1~9 사이여야 합니다.' });
      }
      const parsed = LiveInputSchema.parse(req.body);
      await liveBrowserPool.dispatchInput(slotId, parsed);
      return res.json({ ok: true });
    } catch (err) {
      return res.status(400).json({ error: formatErr(err, '브라우저 입력 전달 실패') });
    }
  });

  app.post('/api/browser-frames/:slotId/inspect', async (req, res) => {
    try {
      const slotId = parseSlotIdParam(req.params.slotId);
      if (slotId === null) {
        return res.status(400).json({ error: '슬롯 번호는 1~9 사이여야 합니다.' });
      }
      const meta = await liveBrowserPool.inspectPane(slotId, true);
      return res.json({ meta });
    } catch (err) {
      return res.status(400).json({ error: formatErr(err, '입력창 검사 실패') });
    }
  });

  app.post('/api/browser-frames/:slotId/calibrate', async (req, res) => {
    try {
      const slotId = parseSlotIdParam(req.params.slotId);
      if (slotId === null) {
        return res.status(400).json({ error: '슬롯 번호는 1~9 사이여야 합니다.' });
      }
      const parsed = LiveCalibrateSchema.parse(req.body);
      const meta = await liveBrowserPool.calibrateInputAt(slotId, parsed.nx, parsed.ny);
      return res.json({ meta });
    } catch (err) {
      return res.status(400).json({ error: formatErr(err, '입력창 좌표 보정 실패') });
    }
  });

  app.post('/api/browser-frames/:slotId/prompt', async (req, res) => {
    try {
      const slotId = parseSlotIdParam(req.params.slotId);
      if (slotId === null) {
        return res.status(400).json({ error: '슬롯 번호는 1~9 사이여야 합니다.' });
      }
      const parsed = LivePromptSchema.parse(req.body);
      const result = await liveBrowserPool.sendPromptToSlot(slotId, {
        text: parsed.text,
        submit: parsed.submit,
        clearFirst: parsed.clearFirst,
      });
      return res.json({ result });
    } catch (err) {
      return res.status(400).json({ error: formatErr(err, 'AI 대화창 입력 전송 실패') });
    }
  });

  // Vite 미들웨어 (개발) 또는 정적 dist 서빙 (프로덕션)
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = process.env.MULTIGRID9_DIST_DIR
      ? path.resolve(process.env.MULTIGRID9_DIST_DIR)
      : path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const host = process.env.MULTIGRID9_HOST || '0.0.0.0';
  app.listen(PORT, host, () => {
    console.log(`MultiWeb Grid 9 관제 서버 실행 중: http://127.0.0.1:${PORT}`);
  });
}

process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason);
});

const flushAndExit = () => {
  try {
    liveBrowserPool.shutdown();
    gridStore.flushPersist();
  } finally {
    process.exit(0);
  }
};
process.on('SIGINT', flushAndExit);
process.on('SIGTERM', flushAndExit);

void createApp();
