/**
 * MultiWeb Grid 9 풀스택 Express 서버 + Vite 개발 미들웨어 (포트 3000)
 */
import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { createServer as createViteServer } from 'vite';
import { z } from 'zod';
import { gridStore } from './server/store';
import { cancelOrchestrationJob, startOrchestrationJob } from './server/orchestrator';
import {
  computeGridLayout,
  generateSingleSlotBatchScript,
  generateWindowsBatchScript,
  SCREEN_PRESETS,
} from './src/core/layout';
import { buildIsolatedProfileDir } from './src/core/detector';
import { RolePlanApplySchema } from './src/core/types';

const PORT = 3000;

async function createApp() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  const formatErr = (err: unknown, fallback: string) =>
    err instanceof z.ZodError
      ? err.issues.map((i) => i.message).join(', ')
      : err instanceof Error
        ? err.message
        : fallback;

  // Origin 검증 (명세 6.4: 외부 출처의 상태 변경 API 요청 차단)
  app.use('/api', (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
      return next();
    }
    const origin = req.headers.origin;
    if (origin) {
      try {
        const parsedOrigin = new URL(origin);
        const host = req.headers.host;
        const appUrl = process.env.APP_URL ? new URL(process.env.APP_URL) : null;
        const isSameHost = Boolean(host && parsedOrigin.host === host);
        const isLoopback =
          parsedOrigin.hostname === 'localhost' || parsedOrigin.hostname === '127.0.0.1';
        const isAppOrigin = Boolean(appUrl && parsedOrigin.origin === appUrl.origin);
        if (!isSameHost && !isLoopback && !isAppOrigin) {
          return res.status(403).json({ error: '허용되지 않은 출처(Origin)의 요청입니다.' });
        }
      } catch {
        return res.status(403).json({ error: '유효하지 않은 Origin 헤더입니다.' });
      }
    }
    return next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, status: 'ready' });
  });

  // 실시간 상태 푸시용 SSE 스트림
  app.get('/api/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (payload: unknown) => {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    sendEvent({ type: 'init', snapshot: gridStore.getSnapshot() });

    const onUpdate = (payload: unknown) => {
      sendEvent(payload);
    };
    gridStore.on('update', onUpdate);

    const heartbeat = setInterval(() => {
      res.write(': ping\n\n');
    }, 20000);

    req.on('close', () => {
      clearInterval(heartbeat);
      gridStore.off('update', onUpdate);
    });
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
      const slotId = Number(req.params.id);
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
      return res.status(400).json({ error: msg });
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
      return res.status(400).json({ error: err instanceof Error ? err.message : '취소 실패' });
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
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="start-multigrid9.bat"');
    res.send(script);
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
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="slot-${padded}-login.bat"`);
    return res.send(script);
  });

  app.get('/api/export/bundle', (_req, res) => {
    const decisionsPath = path.resolve(process.cwd(), 'docs', 'DECISIONS.md');
    const decisions = fs.existsSync(decisionsPath) ? fs.readFileSync(decisionsPath, 'utf8') : '';
    res.json({
      exportedAt: new Date().toISOString(),
      appConfig: gridStore.getConfig(),
      sites: gridStore.getSites(),
      slots: gridStore.getSlots(),
      decisions,
    });
  });

  // Vite 미들웨어 (개발) 또는 정적 dist 서빙 (프로덕션)
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`MultiWeb Grid 9 관제 서버 실행 중: http://127.0.0.1:${PORT}`);
  });
}

process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason);
});

void createApp();
