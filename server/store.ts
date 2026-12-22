/**
 * MultiWeb Grid 9 영속 상태 저장소 (명세 6.1 SQLite 스키마 동일 구조 + config/app.json & config/sites/*.json 동기화)
 */
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import {
  AppConfigSchema,
  isSafeChromiumBrowserPath,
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
} from '../src/core/types.ts';
import {
  allocateCdpPort,
  buildIsolatedProfileDir,
  classifyBrowserExe,
  DEFAULT_WINDOWS_BROWSERS,
  LEGACY_FABRICATED_BROWSER_VERSIONS,
  mergeDetectedBrowsers,
} from '../src/core/detector.ts';
import { createDefaultSlots, DEFAULT_SITE_ADAPTERS } from '../src/core/sites.ts';
import {
  AGENT_ROLE_META,
  buildRoleAssignment,
  DEFAULT_SLOT_ROLES,
  getDefaultSkillsForRole,
  type RoleCounts,
} from '../src/core/roles.ts';
import { assertPaneTransition } from '../src/core/pane.ts';
import { updateSlotStats } from '../src/core/dispatcher.ts';
import { deduplicateJobsById } from '../src/core/tokenBudget.ts';

interface PersistedState {
  schemaVersion: number;
  config: AppConfig;
  browsers: DetectedBrowser[];
  sites: Record<string, SiteAdapterConfig>;
  slots: SlotConfig[];
  stats: Record<number, SlotStats>;
  jobs: JobRecord[];
  events: GridEvent[];
  hourlySentTimestamps: Record<number, number[]>;
  nextEventId: number;
}

const DATA_DIR = process.env.MULTIGRID9_DATA_DIR
  ? path.resolve(process.env.MULTIGRID9_DATA_DIR)
  : path.resolve(process.cwd(), 'data');
const DATA_FILE = path.join(DATA_DIR, 'multigrid9.json');
const CONFIG_DIR = process.env.MULTIGRID9_CONFIG_DIR
  ? path.resolve(process.env.MULTIGRID9_CONFIG_DIR)
  : path.resolve(process.cwd(), 'config');
const SITES_DIR = path.join(CONFIG_DIR, 'sites');

export class GridStore extends EventEmitter {
  private state: PersistedState;
  private runtimes: Record<number, SlotRuntime> = {};
  private persistTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    super();
    this.setMaxListeners(100);
    this.state = this.loadInitialState();
    this.initRuntimes();
    this.syncConfigFiles();
  }

  private loadInitialState(): PersistedState {
    const emptyHourlyMap = (): Record<number, number[]> => {
      const m: Record<number, number[]> = {};
      for (let id = 1; id <= 9; id++) m[id] = [];
      return m;
    };

    if (fs.existsSync(DATA_FILE)) {
      try {
        const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) as Partial<PersistedState>;
        const { state: loaded, migrated } = migratePersistedState(raw);
        if (migrated) {
          setTimeout(() => this.persist(), 0);
        }
        return loaded;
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
      schemaVersion: 4,
      config: defaultConfig,
      browsers: DEFAULT_WINDOWS_BROWSERS,
      sites: defaultSites,
      slots: defaultSlots,
      stats: defaultStats,
      jobs: [],
      events: [],
      hourlySentTimestamps: emptyHourlyMap(),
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
        lastJobTokens: null,
      };
    }
  }

  /** 슬롯 카드 미리보기 요약 텍스트만 갱신하고 SSE 클라이언트에 전파한다. */
  public setSlotPreview(slotId: number, preview: string): void {
    const rt = this.runtimes[slotId];
    if (!rt) return;
    rt.lastOutputPreview = preview;
    this.emit('update', { type: 'pane:state', slotId, runtime: { ...rt } });
  }

  /** 새 작업 시작 시 참여 슬롯의 직전 작업 토큰 표시를 초기화한다. */
  public resetSlotJobTokens(slotIds: number[]): void {
    for (const slotId of slotIds) {
      const rt = this.runtimes[slotId];
      if (!rt) continue;
      if (rt.lastJobTokens !== null) {
        rt.lastJobTokens = null;
        this.emit('update', { type: 'pane:state', slotId, runtime: { ...rt } });
      }
    }
  }

  /** 별도 전송 타임스탬프 버킷에 슬롯 전송 시각을 기록하고 1시간 이전 항목을 정리한다. */
  public recordHourlySent(slotId: number, ts = Date.now()): void {
    const cutoff = Date.now() - 3600_000;
    const prev = this.state.hourlySentTimestamps[slotId] ?? [];
    const pruned = prev.filter((t) => t >= cutoff);
    pruned.push(ts);
    this.state.hourlySentTimestamps[slotId] = pruned;
  }

  /** 최근 3600초 내 전송 횟수를 400줄 이벤트 로그 링버퍼와 무관하게 별도 타임스탬프 기록으로 계산한다. */
  public computeHourlySent(slotId: number): number {
    const cutoff = Date.now() - 3600_000;
    const prev = this.state.hourlySentTimestamps[slotId] ?? [];
    const pruned = prev.filter((t) => t >= cutoff);
    if (pruned.length !== prev.length) {
      this.state.hourlySentTimestamps[slotId] = pruned;
    }
    return pruned.length;
  }

  /** 150ms 디바운스 병합 후 PID 격리 임시 파일로 원자적 영속화를 수행한다. */
  public persist(): void {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.flushPersist();
    }, 150);
  }

  /** 대기 중인 변경을 즉시 디스크에 원자적 저장한다(종료 시 또는 중요 설정 저장용). */
  public flushPersist(): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = `${DATA_FILE}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state), 'utf8');
      fs.renameSync(tmp, DATA_FILE);
    } catch (err) {
      console.warn('[GridStore] 상태 저장 실패:', err);
    }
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

  /** 스캔 또는 가져오기된 PC 설치 브라우저 목록을 병합 저장하고 SSE로 전파한다. */
  public mergeBrowsers(incoming: DetectedBrowser[], sourceLabel: string): DetectedBrowser[] {
    this.state.browsers = mergeDetectedBrowsers(this.state.browsers, incoming);
    this.persist();
    this.addEvent({
      slotId: null,
      jobId: null,
      taskId: null,
      level: 'info',
      type: 'log',
      message: `${sourceLabel}: 브라우저 ${incoming.length}종 반영 (총 ${this.state.browsers.length}종)`,
    });
    this.emit('update', { type: 'browsers', browsers: this.state.browsers });
    return this.state.browsers;
  }

  /** 사용자 PC에 설치된 커스텀 브라우저 실행 경로를 직접 등록한다. */
  public addCustomBrowser(input: {
    id?: string;
    name: string;
    exePath: string;
    version?: string;
    engine?: 'chromium' | 'gecko';
    cdp?: boolean;
  }): DetectedBrowser {
    const meta = classifyBrowserExe(input.exePath);
    const engine = input.engine ?? meta?.engine ?? 'chromium';
    const cdp = input.cdp ?? (engine === 'chromium');
    const baseSlug =
      input.id ??
      (meta?.id && !this.state.browsers.some((b) => b.id === meta.id && b.exePath.toLowerCase() !== input.exePath.toLowerCase())
        ? meta.id
        : input.name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 28) || 'custom-browser');

    let uniqueId = baseSlug.length >= 2 ? baseSlug : `browser-${Date.now().toString(36).slice(-4)}`;
    const samePathExisting = this.state.browsers.find(
      (b) => b.exePath.trim().toLowerCase() === input.exePath.trim().toLowerCase()
    );
    if (samePathExisting) {
      uniqueId = samePathExisting.id;
    } else if (
      this.state.browsers.some((b) => b.id === uniqueId && b.installed && b.source === 'custom')
    ) {
      uniqueId = `${uniqueId}-${Date.now().toString(36).slice(-3)}`;
    }

    const entry: DetectedBrowser = {
      id: uniqueId,
      name: input.name.trim(),
      exePath: input.exePath.trim(),
      version: input.version?.trim() || '사용자 등록',
      engine,
      cdp,
      unsupportedReason: cdp
        ? undefined
        : 'Gecko 엔진은 크로미움 CDP 자동 제어를 지원하지 않습니다(외부 창 실행만 가능).',
      installed: true,
      source: 'custom',
      detectedAt: new Date().toISOString(),
    };
    this.mergeBrowsers([entry], `커스텀 브라우저 등록(${entry.name})`);
    return entry;
  }

  /** 사용자 등록 브라우저를 제거한다(기본 카탈로그 브라우저는 유지). */
  public removeCustomBrowser(browserId: string): DetectedBrowser[] {
    const target = this.state.browsers.find((b) => b.id === browserId);
    if (!target) {
      throw new Error(`존재하지 않는 브라우저 ID입니다: ${browserId}`);
    }
    if (target.source !== 'custom' && target.source !== 'imported') {
      throw new Error('기본 카탈로그 브라우저는 삭제할 수 없습니다.');
    }
    this.state.browsers = this.state.browsers.filter((b) => b.id !== browserId);
    this.persist();
    this.emit('update', { type: 'browsers', browsers: this.state.browsers });
    return this.state.browsers;
  }

  /** 탐지되거나 선택된 PC 브라우저를 9개 슬롯에 일괄 배정한다(라운드로빈 또는 단일 지정). */
  public autoAssignBrowsersToSlots(
    strategy: 'round-robin' | 'single',
    browserId?: string,
    installedOnly = false
  ): SlotConfig[] {
    const cdpBrowsers = this.state.browsers.filter((b) => b.cdp);
    let pool = installedOnly ? cdpBrowsers.filter((b) => b.installed) : cdpBrowsers;
    if (strategy === 'single' && browserId) {
      const picked = cdpBrowsers.find((b) => b.id === browserId);
      if (!picked) {
        throw new Error(`CDP 지원 브라우저를 찾을 수 없습니다: ${browserId}`);
      }
      pool = [picked];
    }
    if (pool.length === 0) {
      throw new Error(
        installedOnly
          ? '탐지된(설치 확인) 크로미움 브라우저가 없습니다. 먼저 PC 브라우저를 검색·가져오기 해주세요.'
          : '배정 가능한 크로미움 브라우저가 없습니다.'
      );
    }

    this.state.slots = this.state.slots.map((slot, idx) => {
      const chosen = pool[idx % pool.length];
      return {
        ...slot,
        browserId: chosen.id,
        browserPath: chosen.exePath,
        profileDir: buildIsolatedProfileDir(slot.id, chosen.id),
      };
    });

    this.persist();
    this.addEvent({
      slotId: null,
      jobId: null,
      taskId: null,
      level: 'info',
      type: 'log',
      message:
        strategy === 'single'
          ? `9개 슬롯 전체를 ${pool[0].name} 브라우저로 일괄 배정했습니다.`
          : `9개 슬롯에 PC 브라우저 ${pool.length}종(${pool.map((b) => b.name).join(', ')})을 순환 배정했습니다.`,
    });
    for (const slot of this.state.slots) {
      this.emit('update', { type: 'slot', slot, runtime: this.runtimes[slot.id] });
    }
    return this.state.slots;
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
      this.recordHourlySent(ev.slotId, ev.ts);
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

export const CURRENT_SCHEMA_VERSION = 4;

/** 영속 JSON 상태를 최신 스키마(v4)로 안전하게 마이그레이션한다(사용자 슬롯·로그인 표시는 보존). */
export function migratePersistedState(
  raw: Partial<PersistedState>,
  now = Date.now()
): { state: PersistedState; migrated: boolean } {
  const emptyHourlyMap = (): Record<number, number[]> => {
    const m: Record<number, number[]> = {};
    for (let id = 1; id <= 9; id++) m[id] = [];
    return m;
  };

  const prevVersion = typeof raw.schemaVersion === 'number' ? raw.schemaVersion : 1;
  const config = AppConfigSchema.parse(raw.config ?? {});
  const sites: Record<string, SiteAdapterConfig> = {};
  let siteRepaired = false;
  for (const def of DEFAULT_SITE_ADAPTERS) {
    const loaded = raw.sites?.[def.id];
    if (!loaded) {
      sites[def.id] = def;
      continue;
    }
    const parsedSite = SiteAdapterSchema.safeParse(loaded);
    if (parsedSite.success) {
      sites[def.id] = parsedSite.data;
    } else {
      siteRepaired = true;
      sites[def.id] = def;
    }
  }

  const defaultSlots = createDefaultSlots();
  const rawSlotById = new Map<number, SlotConfig>();
  if (Array.isArray(raw.slots)) {
    for (const s of raw.slots) {
      if (s && typeof s.id === 'number' && s.id >= 1 && s.id <= 9) {
        rawSlotById.set(s.id, s);
      }
    }
  }
  const slots: SlotConfig[] = defaultSlots.map((defSlot, idx) => {
    const s = rawSlotById.get(defSlot.id);
    if (!s) return defSlot;
    const fallbackRole: AgentRole = DEFAULT_SLOT_ROLES[idx] ?? 'dev';
    const hasValidRole = typeof s.role === 'string' && s.role in AGENT_ROLE_META;
    const role: AgentRole = hasValidRole ? (s.role as AgentRole) : fallbackRole;
    const accountId = typeof s.accountId === 'string' ? s.accountId : '';
    let loginStatus: SlotConfig['loginStatus'] =
      s.loginStatus === 'logged_in' ||
      s.loginStatus === 'needs_login' ||
      s.loginStatus === 'unknown'
        ? s.loginStatus
        : 'unknown';
    // v1→v2 마이그레이션: 계정 미입력 상태에서 기본값으로 박혀 있던 logged_in을 중립 unknown으로 정정
    if (prevVersion < 2 && !accountId.trim() && loginStatus === 'logged_in') {
      loginStatus = 'unknown';
    }
    const safeBrowserPath =
      typeof s.browserPath === 'string' && isSafeChromiumBrowserPath(s.browserPath)
        ? s.browserPath
        : defSlot.browserPath;
    return {
      ...defSlot,
      ...s,
      role,
      browserPath: safeBrowserPath,
      accountId,
      loginStatus,
      skills:
        Array.isArray(s.skills) && s.skills.length > 0
          ? s.skills
          : getDefaultSkillsForRole(role),
    };
  });

  const stats: Record<number, SlotStats> = {};
  for (let id = 1; id <= 9; id++) {
    stats[id] = raw.stats?.[id] ?? {
      slotId: id,
      success: 0,
      fail: 0,
      emaLatencyMs: null,
      recent: [],
      updatedAt: now,
    };
  }

  const rawJobs = Array.isArray(raw.jobs) ? raw.jobs : [];
  const normalizedJobs = rawJobs.map((j) => {
    if (
      j.status === 'QUEUED' ||
      j.status === 'PLANNING' ||
      j.status === 'RUNNING' ||
      j.status === 'MERGING'
    ) {
      return {
        ...j,
        status: 'CANCELED' as const,
        tokenReport: null,
        completedAt: j.completedAt ?? now,
        error: j.error ?? '서버 재시작으로 중단된 이전 작업입니다.',
      };
    }
    if (j.status === 'CANCELED' || j.status === 'FAILED') {
      return { ...j, tokenReport: null };
    }
    return j;
  });
  const jobs = deduplicateJobsById(normalizedJobs);
  const jobsDeduped = jobs.length !== normalizedJobs.length;

  const events = Array.isArray(raw.events) ? raw.events.slice(-400) : [];
  const cutoff = now - 3600_000;
  const hourlySentTimestamps = emptyHourlyMap();
  if (raw.hourlySentTimestamps && typeof raw.hourlySentTimestamps === 'object') {
    for (let id = 1; id <= 9; id++) {
      const list = raw.hourlySentTimestamps[id];
      hourlySentTimestamps[id] = Array.isArray(list)
        ? list.filter((ts): ts is number => typeof ts === 'number' && ts >= cutoff)
        : [];
    }
  } else {
    for (const ev of events) {
      if (ev.type === 'task:sent' && ev.slotId && ev.ts >= cutoff && hourlySentTimestamps[ev.slotId]) {
        hourlySentTimestamps[ev.slotId].push(ev.ts);
      }
    }
  }

  const hasFabricatedCatalogVersions =
    Array.isArray(raw.browsers) &&
    raw.browsers.some(
      (b) => typeof b?.version === 'string' && LEGACY_FABRICATED_BROWSER_VERSIONS.has(b.version)
    );
  const browsers =
    Array.isArray(raw.browsers) &&
    raw.browsers.length > 0 &&
    prevVersion >= 3 &&
    !hasFabricatedCatalogVersions
      ? raw.browsers
      : DEFAULT_WINDOWS_BROWSERS;

  const state: PersistedState = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    config,
    browsers,
    sites,
    slots,
    stats,
    jobs,
    events,
    hourlySentTimestamps,
    nextEventId: typeof raw.nextEventId === 'number' ? raw.nextEventId : 1,
  };

  const migrated =
    prevVersion < CURRENT_SCHEMA_VERSION ||
    hasFabricatedCatalogVersions ||
    siteRepaired ||
    jobsDeduped;
  return { state, migrated };
}

export const gridStore = new GridStore();
