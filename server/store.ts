/**
 * MultiWeb Grid 9 영속 상태 저장소 (명세 6.1 SQLite 스키마 동일 구조 + config/app.json & config/sites/*.json 동기화)
 */
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import {
  AppConfigSchema,
  SiteAdapterSchema,
  SlotUpdateSchema,
  type AgentRole,
  type AppConfig,
  type DetectedBrowser,
  type GridEvent,
  type JobRecord,
  type PaneState,
  type SiteAdapterConfig,
  type SlotConfig,
  type SlotRuntime,
  type SlotStats,
} from '../src/core/types';
import {
  allocateCdpPort,
  buildIsolatedProfileDir,
  DEFAULT_WINDOWS_BROWSERS,
} from '../src/core/detector';
import { createDefaultSlots, DEFAULT_SITE_ADAPTERS } from '../src/core/sites';
import {
  AGENT_ROLE_META,
  buildRoleAssignment,
  DEFAULT_SLOT_ROLES,
  getDefaultSkillsForRole,
  type RoleCounts,
} from '../src/core/roles';
import { assertPaneTransition } from '../src/core/pane';
import { updateSlotStats } from '../src/core/dispatcher';

interface PersistedState {
  schemaVersion: number;
  config: AppConfig;
  browsers: DetectedBrowser[];
  sites: Record<string, SiteAdapterConfig>;
  slots: SlotConfig[];
  stats: Record<number, SlotStats>;
  jobs: JobRecord[];
  events: GridEvent[];
  nextEventId: number;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DATA_FILE = path.join(DATA_DIR, 'multigrid9.json');
const CONFIG_DIR = path.resolve(process.cwd(), 'config');
const SITES_DIR = path.join(CONFIG_DIR, 'sites');

export class GridStore extends EventEmitter {
  private state: PersistedState;
  private runtimes: Record<number, SlotRuntime> = {};

  constructor() {
    super();
    this.state = this.loadInitialState();
    this.initRuntimes();
    this.syncConfigFiles();
  }

  private loadInitialState(): PersistedState {
    if (fs.existsSync(DATA_FILE)) {
      try {
        const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) as Partial<PersistedState>;
        const config = AppConfigSchema.parse(raw.config ?? {});
        const sites: Record<string, SiteAdapterConfig> = {};
        for (const def of DEFAULT_SITE_ADAPTERS) {
          const loaded = raw.sites?.[def.id];
          sites[def.id] = loaded ? SiteAdapterSchema.parse(loaded) : def;
        }
        const defaultSlots = createDefaultSlots();
        const slots: SlotConfig[] =
          Array.isArray(raw.slots) && raw.slots.length === 9
            ? raw.slots.map((s, idx) => {
                const fallbackRole: AgentRole = DEFAULT_SLOT_ROLES[idx] ?? 'dev';
                const hasValidRole =
                  typeof s.role === 'string' && s.role in AGENT_ROLE_META;
                const role: AgentRole = hasValidRole ? (s.role as AgentRole) : fallbackRole;
                return {
                  ...defaultSlots[idx],
                  ...s,
                  role,
                  accountId: typeof s.accountId === 'string' ? s.accountId : '',
                  loginStatus:
                    s.loginStatus === 'logged_in' ||
                    s.loginStatus === 'needs_login' ||
                    s.loginStatus === 'unknown'
                      ? s.loginStatus
                      : 'logged_in',
                  skills:
                    Array.isArray(s.skills) && s.skills.length > 0
                      ? s.skills
                      : getDefaultSkillsForRole(role),
                };
              })
            : defaultSlots;
        const stats: Record<number, SlotStats> = {};
        for (let id = 1; id <= 9; id++) {
          stats[id] = raw.stats?.[id] ?? {
            slotId: id,
            success: 0,
            fail: 0,
            emaLatencyMs: null,
            recent: [],
            updatedAt: Date.now(),
          };
        }
        return {
          schemaVersion: 1,
          config,
          browsers: Array.isArray(raw.browsers) && raw.browsers.length > 0 ? raw.browsers : DEFAULT_WINDOWS_BROWSERS,
          sites,
          slots,
          stats,
          jobs: Array.isArray(raw.jobs) ? raw.jobs : [],
          events: Array.isArray(raw.events) ? raw.events.slice(-400) : [],
          nextEventId: typeof raw.nextEventId === 'number' ? raw.nextEventId : 1,
        };
      } catch (err) {
        console.warn('[GridStore] 저장 파일 복원 실패 — 기본값으로 초기화합니다:', err);
        try {
          fs.copyFileSync(DATA_FILE, `${DATA_FILE}.corrupt.${Date.now()}.bak`);
        } catch {
          // 백업 실패 시 무시
        }
      }
    }

    const defaultConfig = AppConfigSchema.parse({});
    const defaultSites = Object.fromEntries(DEFAULT_SITE_ADAPTERS.map((s) => [s.id, s]));
    const defaultSlots = createDefaultSlots();
    const defaultStats: Record<number, SlotStats> = {};
    for (let id = 1; id <= 9; id++) {
      defaultStats[id] = {
        slotId: id,
        success: 2,
        fail: 0,
        emaLatencyMs: 1400 + id * 120,
        recent: [1, 1],
        updatedAt: Date.now(),
      };
    }

    return {
      schemaVersion: 1,
      config: defaultConfig,
      browsers: DEFAULT_WINDOWS_BROWSERS,
      sites: defaultSites,
      slots: defaultSlots,
      stats: defaultStats,
      jobs: [],
      events: [],
      nextEventId: 1,
    };
  }

  private initRuntimes(): void {
    const occupied = new Set<number>();
    const now = Date.now();
    for (const slot of this.state.slots) {
      const port = allocateCdpPort(slot.id, this.state.config.basePort, occupied);
      occupied.add(port);
      const initialState: PaneState = !slot.enabled
        ? 'OFFLINE'
        : slot.loginStatus === 'needs_login'
          ? 'LOGIN_REQUIRED'
          : 'READY';
      this.runtimes[slot.id] = {
        slotId: slot.id,
        state: initialState,
        cdpPort: port,
        currentTaskId: null,
        currentTaskTitle: null,
        startedAt: null,
        lastUsedAt: now - (10 - slot.id) * 1000,
        hourlyUsed: this.computeHourlySent(slot.id),
        cooldownUntil: null,
        pauseReason:
          initialState === 'LOGIN_REQUIRED'
            ? '이 창에서 계정 로그인을 완료한 뒤 로그인 완료로 전환하세요.'
            : null,
        lastError: null,
        lastOutputPreview: '',
        activeTasks: 0,
      };
    }
  }

  /** 최근 3600초 내 task:sent 이벤트 개수로 슬롯의 시간당 사용량을 계산한다(명세 6.1). */
  public computeHourlySent(slotId: number): number {
    const cutoff = Date.now() - 3600_000;
    return this.state.events.filter(
      (ev) => ev.slotId === slotId && ev.type === 'task:sent' && ev.ts >= cutoff
    ).length;
  }

  /** 원자적 파일 교체로 저장소를 영속화한다. */
  public persist(): void {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${DATA_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmp, DATA_FILE);
  }

  /** config/app.json과 config/sites/*.json 파일도 명세 디렉토리 구조에 맞춰 동기화한다. */
  public syncConfigFiles(): void {
    try {
      fs.mkdirSync(SITES_DIR, { recursive: true });
      fs.writeFileSync(
        path.join(CONFIG_DIR, 'app.json'),
        JSON.stringify(this.state.config, null, 2),
        'utf8'
      );
      for (const site of Object.values(this.state.sites)) {
        if (!/^[a-z0-9_-]+$/.test(site.id)) continue;
        const targetPath = path.resolve(SITES_DIR, `${site.id}.json`);
        if (!targetPath.startsWith(SITES_DIR + path.sep)) continue;
        fs.writeFileSync(targetPath, JSON.stringify(site, null, 2), 'utf8');
      }
    } catch (err) {
      console.warn('[GridStore] 설정 파일 동기화 경고:', err);
    }
  }

  public getSnapshot() {
    for (let id = 1; id <= 9; id++) {
      this.runtimes[id].hourlyUsed = this.computeHourlySent(id);
    }
    return {
      config: this.state.config,
      browsers: this.state.browsers,
      sites: this.state.sites,
      slots: this.state.slots,
      runtimes: this.runtimes,
      stats: this.state.stats,
      jobs: this.state.jobs.slice(0, 40),
      events: this.state.events.slice(-120),
    };
  }

  public getConfig(): AppConfig {
    return this.state.config;
  }

  public updateConfig(patch: Partial<AppConfig>): AppConfig {
    this.state.config = AppConfigSchema.parse({ ...this.state.config, ...patch });
    this.persist();
    this.syncConfigFiles();
    this.emit('update', { type: 'config', config: this.state.config });
    return this.state.config;
  }

  public getBrowsers(): DetectedBrowser[] {
    return this.state.browsers;
  }

  public getSites(): Record<string, SiteAdapterConfig> {
    return this.state.sites;
  }

  public updateSite(siteId: string, patch: Partial<SiteAdapterConfig>): SiteAdapterConfig {
    if (!/^[a-z0-9_-]+$/.test(siteId)) {
      throw new Error(`유효하지 않은 사이트 ID입니다: ${siteId}`);
    }
    const existing = this.state.sites[siteId];
    if (!existing) throw new Error(`알 수 없는 사이트 어댑터입니다: ${siteId}`);
    const next = SiteAdapterSchema.parse({
      ...existing,
      ...patch,
      id: siteId,
      selectors: { ...existing.selectors, ...(patch.selectors ?? {}) },
    });
    this.state.sites[siteId] = next;
    this.persist();
    this.syncConfigFiles();
    this.addEvent({
      slotId: null,
      jobId: null,
      taskId: null,
      level: 'info',
      type: 'log',
      message: `사이트 어댑터(${next.name}) 설정이 저장되었습니다.`,
    });
    this.emit('update', { type: 'site', site: next });
    return next;
  }

  public getSlots(): SlotConfig[] {
    return this.state.slots;
  }

  public getSlot(slotId: number): SlotConfig {
    const found = this.state.slots.find((s) => s.id === slotId);
    if (!found) throw new Error(`유효하지 않은 슬롯 번호입니다: ${slotId}`);
    return found;
  }

  public getRuntime(slotId: number): SlotRuntime {
    return this.runtimes[slotId];
  }

  public getStats(slotId: number): SlotStats {
    return this.state.stats[slotId];
  }

  public updateSlot(slotId: number, patch: Partial<SlotConfig>): SlotConfig {
    const idx = this.state.slots.findIndex((s) => s.id === slotId);
    if (idx === -1) throw new Error(`유효하지 않은 슬롯 번호입니다: ${slotId}`);
    const current = this.state.slots[idx];

    const safePatch = SlotUpdateSchema.parse(patch);
    if (safePatch.siteId && !this.state.sites[safePatch.siteId]) {
      throw new Error(`알 수 없는 AI 서비스입니다: ${safePatch.siteId}`);
    }

    const nextBrowserId = safePatch.browserId ?? current.browserId;
    const browserChanged = nextBrowserId !== current.browserId;
    const browserMeta = this.state.browsers.find((b) => b.id === nextBrowserId);
    const nextRole = safePatch.role ?? current.role ?? 'dev';
    const roleChanged = safePatch.role !== undefined && safePatch.role !== current.role;

    const updated: SlotConfig = {
      ...current,
      ...safePatch,
      id: slotId,
      role: nextRole,
      skills:
        safePatch.skills ??
        (roleChanged ? getDefaultSkillsForRole(nextRole) : current.skills),
      browserId: nextBrowserId,
      browserPath:
        safePatch.browserPath ?? (browserChanged && browserMeta ? browserMeta.exePath : current.browserPath),
      // 명세 2.2: 브라우저가 바뀌면 프로필 폴더도 자동 분리
      profileDir:
        safePatch.profileDir ??
        (browserChanged ? buildIsolatedProfileDir(slotId, nextBrowserId) : current.profileDir),
      hourlyCap: Math.max(1, Math.min(200, safePatch.hourlyCap ?? current.hourlyCap)),
      concurrency: Math.max(1, Math.min(3, safePatch.concurrency ?? current.concurrency)),
    };

    this.state.slots[idx] = updated;
    const currentState = this.runtimes[slotId].state;
    if (!updated.enabled && currentState !== 'OFFLINE') {
      this.setPaneState(slotId, 'OFFLINE', '슬롯 비활성화');
    } else if (updated.enabled && currentState === 'OFFLINE') {
      this.setPaneState(slotId, 'LAUNCHING', '슬롯 활성화');
      this.setPaneState(slotId, 'CONNECTING', 'CDP 연결');
      if (updated.loginStatus === 'needs_login') {
        this.setPaneState(slotId, 'LOGIN_REQUIRED', '계정 로그인 필요', {
          pauseReason: '이 창에서 계정 로그인을 완료한 뒤 로그인 완료로 전환하세요.',
        });
      } else {
        this.setPaneState(slotId, 'READY', '준비 완료');
      }
    } else if (updated.enabled) {
      if (updated.loginStatus === 'needs_login' && currentState === 'READY') {
        this.setPaneState(slotId, 'LOGIN_REQUIRED', '계정 로그인 대기', {
          pauseReason: '이 창에서 계정 로그인을 완료한 뒤 로그인 완료로 전환하세요.',
        });
      } else if (updated.loginStatus === 'logged_in' && currentState === 'LOGIN_REQUIRED') {
        this.setPaneState(slotId, 'READY', '계정 로그인 완료');
      }
    }

    this.persist();
    this.emit('update', { type: 'slot', slot: updated, runtime: this.runtimes[slotId] });
    return updated;
  }

  /** 역할별 인원 수 구성을 9개 슬롯에 일괄 배정한다 (예: 개발 3~5, 감리 1~2, 디자인 1~2, 마케팅 1~3, 빌드). */
  public applyRolePlan(counts: Partial<RoleCounts>, enableAssignedOnly = false): SlotConfig[] {
    const plan = buildRoleAssignment(counts, this.state.slots.length);
    if (!plan.ok) {
      throw new Error(plan.error);
    }

    const roleIndexMap: Partial<Record<AgentRole, number>> = {};

    this.state.slots = this.state.slots.map((slot, idx) => {
      const assignedRole = plan.roles[idx];
      if (!assignedRole) {
        if (enableAssignedOnly && slot.enabled) {
          if (this.runtimes[slot.id].state !== 'OFFLINE') {
            this.setPaneState(slot.id, 'OFFLINE', '역할 미배정 슬롯 비활성화');
          }
          return { ...slot, enabled: false };
        }
        return slot;
      }

      const seq = (roleIndexMap[assignedRole] ?? 0) + 1;
      roleIndexMap[assignedRole] = seq;
      const roleMeta = AGENT_ROLE_META[assignedRole];
      const nextSlot: SlotConfig = {
        ...slot,
        enabled: true,
        role: assignedRole,
        skills: getDefaultSkillsForRole(assignedRole),
        label: slot.label?.trim() ? slot.label : `${roleMeta.label} ${seq}`,
      };

      if (this.runtimes[slot.id].state === 'OFFLINE') {
        this.setPaneState(slot.id, 'LAUNCHING', `역할(${roleMeta.label}) 배정 활성화`);
        this.setPaneState(slot.id, 'CONNECTING', 'CDP 연결');
        this.setPaneState(
          slot.id,
          nextSlot.loginStatus === 'needs_login' ? 'LOGIN_REQUIRED' : 'READY',
          nextSlot.loginStatus === 'needs_login' ? '계정 로그인 필요' : '준비 완료'
        );
      }
      return nextSlot;
    });

    this.addEvent({
      slotId: null,
      jobId: null,
      taskId: null,
      level: 'info',
      type: 'log',
      message: `9개 슬롯 역할 편성이 일괄 적용되었습니다 (${plan.total}개 에이전트 배정).`,
    });

    this.persist();
    this.emit('update', { type: 'init', snapshot: this.getSnapshot() });
    return this.state.slots;
  }

  /** 상태머신 규칙을 검증하며 슬롯 상태를 전이하고 이벤트를 기록한다. */
  public setPaneState(
    slotId: number,
    nextState: PaneState,
    reason?: string,
    extra?: Partial<SlotRuntime>
  ): SlotRuntime {
    const rt = this.runtimes[slotId];
    const prev = rt.state;
    assertPaneTransition(prev, nextState);
    rt.state = nextState;
    if (extra) {
      Object.assign(rt, extra);
    }
    if (nextState === 'READY') {
      rt.pauseReason = null;
      rt.lastError = null;
      rt.cooldownUntil = null;
    }

    this.addEvent({
      slotId,
      jobId: null,
      taskId: rt.currentTaskId,
      level: nextState === 'ERROR' ? 'error' : nextState === 'PAUSED' || nextState === 'LOGIN_REQUIRED' ? 'warn' : 'info',
      type: 'pane:state',
      message: `슬롯 ${slotId} 상태 전이: ${prev} → ${nextState}${reason ? ` (${reason})` : ''}`,
      payload: { from: prev, to: nextState, reason },
    });

    rt.hourlyUsed = this.computeHourlySent(slotId);
    this.emit('update', { type: 'pane:state', slotId, runtime: { ...rt } });
    return rt;
  }

  public recordSlotOutcome(slotId: number, outcome: { success: boolean; latencyMs?: number }): SlotStats {
    const next = updateSlotStats(this.state.stats[slotId], outcome);
    this.state.stats[slotId] = next;
    this.persist();
    this.emit('update', { type: 'stats', slotId, stats: next });
    return next;
  }

  public getJobs(): JobRecord[] {
    return this.state.jobs;
  }

  public getJob(jobId: string): JobRecord | undefined {
    return this.state.jobs.find((j) => j.id === jobId);
  }

  public upsertJob(job: JobRecord): void {
    const idx = this.state.jobs.findIndex((j) => j.id === job.id);
    if (idx === -1) {
      this.state.jobs.unshift(job);
      this.state.jobs = this.state.jobs.slice(0, 50);
    } else {
      this.state.jobs[idx] = job;
    }
    this.persist();
    this.emit('update', { type: 'job:update', job });
  }

  public addEvent(input: Omit<GridEvent, 'id' | 'ts'>): GridEvent {
    const ev: GridEvent = {
      id: this.state.nextEventId++,
      ts: Date.now(),
      ...input,
    };
    this.state.events.push(ev);
    if (this.state.events.length > 400) {
      this.state.events = this.state.events.slice(-400);
    }
    if (ev.type === 'task:sent' && ev.slotId && this.runtimes[ev.slotId]) {
      this.runtimes[ev.slotId].hourlyUsed = this.computeHourlySent(ev.slotId);
      this.emit('update', {
        type: 'pane:state',
        slotId: ev.slotId,
        runtime: { ...this.runtimes[ev.slotId] },
      });
    }
    this.persist();
    this.emit('update', { type: 'log', event: ev });
    return ev;
  }
}

export const gridStore = new GridStore();
