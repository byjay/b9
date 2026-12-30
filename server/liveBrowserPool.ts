/**
 * MultiWeb Grid 9 — 저메모리 서버 내장 실시간 멀티 Chromium 브라우저 풀 (v2.3)
 *
 * - 단일 Chromium 프로세스 + 9개 독립 BrowserContext(독립 쿠키·세션)
 *   · 렌더러 프로세스 한도: MULTIGRID9_RENDERER_LIMIT (기본 3, 범위 1~9)
 * - LRU 활성 Page 타겟 유지: MULTIGRID9_MAX_ACTIVE_PAGES (기본 3, 범위 1~9). 9 지정 시 9개 슬롯 동시 활성
 *   · 유휴 창 페이지를 자동 회수하되 마지막 렌더링 JPEG·감지 메타·세션을 보존
 * - AI별 입력창·전송 버튼·Deep Shadow DOM·CAPTCHA 정밀 감지(aiInputDetector) 통합
 * - freefall/opensky 안전 패턴 반영: Dry-Run(미리 입력만), Click-to-Calibrate(입력창 수동 지정), 긴급 중지(Emergency Stop)
 * - Chrome 136 표준 User-Agent + Sec-CH-UA Client Hints 정합성 유지
 * - SSRF 방어: URL 검증 + DNS 조회 사설 IP 차단 + 네트워크 Document 리다이렉트 Fetch 가드
 */
import { spawn, type ChildProcess } from 'node:child_process';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {
  isPrivateOrReservedIp,
  validateSafePublicBrowserUrl,
} from '../src/core/browserUrlGuard.ts';
import {
  AI_SITE_INPUT_PROFILES,
  buildFocusAndPreparePromptScript,
  buildInspectPageScript,
  classifyPageChallenge,
  type DetectedInputTarget,
  type PanePageState,
} from '../src/core/aiInputDetector.ts';

export interface LivePaneMetadata {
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
  pageState: PanePageState;
  challengeReason: string | null;
  detectedInput: DetectedInputTarget | null;
}

export type LivePaneInputEvent =
  | { type: 'click'; nx: number; ny: number; button?: 'left' | 'right'; clickCount?: number }
  | { type: 'move'; nx: number; ny: number }
  | { type: 'wheel'; nx: number; ny: number; deltaX: number; deltaY: number }
  | { type: 'text'; text: string; autoFocus?: boolean }
  | { type: 'key'; key: string; code?: string; ctrl?: boolean; shift?: boolean; alt?: boolean };

export interface PromptSendResult {
  slotId: number;
  ok: boolean;
  submitted: boolean;
  dryRun: boolean;
  pageState: PanePageState;
  reason?: string;
  meta: LivePaneMetadata;
}

interface SlotRecord {
  slotId: number;
  browserContextId: string | null;
  targetId: string | null;
  sessionId: string | null;
  mainFrameId: string | null;
  width: number;
  height: number;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  seq: number;
  updatedAt: number;
  lastUsedAt: number;
  error: string | null;
  latestJpeg: Buffer | null;
  capturePromise: Promise<LivePaneMetadata | null> | null;
  captureTimers: Set<ReturnType<typeof setTimeout>>;
  loadWaiters: Set<() => void>;
  inputQueue: Promise<void>;
  pageState: PanePageState;
  challengeReason: string | null;
  detectedInput: DetectedInputTarget | null;
  calibratedHint: { selector?: string | null; nx?: number; ny?: number } | null;
}

const DEFAULT_WIDTH = 720;
const DEFAULT_HEIGHT = 580;
const MAX_WIDTH = 1240;
const MAX_HEIGHT = 780;
const DEFAULT_MAX_ACTIVE_PAGES = 3;
const DEFAULT_RENDERER_PROCESS_LIMIT = 3;
const MIN_ACTIVE_PAGES = 1;
const MAX_ACTIVE_PAGES = 9;
const MIN_RENDERER_PROCESS_LIMIT = 1;
const MAX_RENDERER_PROCESS_LIMIT = 9;
const BOOT_CONCURRENCY = 2;

/**
 * 정수 환경변수를 [min, max] 범위로 안전하게 읽는다. 값이 없거나 잘못되면 기본값을 사용한다.
 */
function readIntEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36';
const USER_AGENT_METADATA = {
  brands: [
    { brand: 'Chromium', version: '136' },
    { brand: 'Google Chrome', version: '136' },
    { brand: 'Not.A/Brand', version: '99' },
  ],
  fullVersionList: [
    { brand: 'Chromium', version: '136.0.0.0' },
    { brand: 'Google Chrome', version: '136.0.0.0' },
    { brand: 'Not.A/Brand', version: '99.0.0.0' },
  ],
  platform: 'Windows',
  platformVersion: '15.0.0',
  architecture: 'x86',
  model: '',
  mobile: false,
  bitness: '64',
  wow64: false,
};

const KEY_DEFINITIONS: Record<string, { key: string; code: string; keyCode: number; text?: string }> = {
  Enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  Tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  Delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  Home: { key: 'Home', code: 'Home', keyCode: 36 },
  End: { key: 'End', code: 'End', keyCode: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
  ' ': { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
};

/**
 * 전송 버튼 클릭 스크립트 (Deep Shadow DOM 지원 · AI별 전송 버튼 우선 탐색)
 */
function buildClickSendButtonScript(preferredSelector?: string | null): string {
  const prefJson = JSON.stringify(preferredSelector ?? null);
  const profilesJson = JSON.stringify(AI_SITE_INPUT_PROFILES);
  return `(() => {
    const PREF = ${prefJson};
    const PROFILES = ${profilesJson};
    const queryAllDeep = (selector, root = document) => {
      const results = [];
      const visited = new Set();
      const walk = (node) => {
        if (!node || visited.has(node)) return;
        visited.add(node);
        try {
          if (node.querySelectorAll) {
            for (const el of node.querySelectorAll(selector)) results.push(el);
          }
        } catch {}
        const children = node.querySelectorAll ? node.querySelectorAll('*') : [];
        for (const child of children) {
          if (child.shadowRoot) walk(child.shadowRoot);
        }
      };
      walk(root);
      return results;
    };
    const isClickable = (el) => {
      try {
        if (!el || el.disabled || el.getAttribute?.('aria-disabled') === 'true') return false;
        const s = window.getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity) !== 0 && r.width >= 14 && r.height >= 14;
      } catch {
        return false;
      }
    };
    const host = (location.hostname || '').toLowerCase().replace(/^www\\./, '');
    const profile = PROFILES.find((p) => p.hostPatterns.some((hp) => host === hp || host.endsWith('.' + hp))) || null;
    const selectors = [
      ...(PREF ? [PREF] : []),
      ...(profile ? profile.sendButtonSelectors : []),
      'button[data-testid*="send" i]',
      'button[aria-label*="Send" i]',
      'button[aria-label*="Submit" i]',
      'button[aria-label*="보내기"]',
      'button[aria-label*="전송"]',
      'button[type="submit"]',
    ];
    for (const sel of selectors) {
      const btn = queryAllDeep(sel).find(isClickable);
      if (btn) {
        btn.click();
        return { clicked: true, selector: sel };
      }
    }
    return { clicked: false, selector: null };
  })()`;
}

function findLiveChromiumExecutable(): string | null {
  const candidates: string[] = [];

  if (process.env.MULTIGRID9_CHROMIUM_PATH) {
    candidates.push(process.env.MULTIGRID9_CHROMIUM_PATH);
  }

  candidates.push(
    '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  );

  try {
    if (fs.existsSync('/ms-playwright')) {
      for (const entry of fs.readdirSync('/ms-playwright')) {
        if (entry.startsWith('chromium_headless_shell-')) {
          candidates.push(
            path.join('/ms-playwright', entry, 'chrome-headless-shell-linux64', 'chrome-headless-shell')
          );
        } else if (entry.startsWith('chromium-')) {
          candidates.push(path.join('/ms-playwright', entry, 'chrome-linux64', 'chrome'));
        }
      }
    }
  } catch {
    // 무시
  }

  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localApp = process.env.LOCALAPPDATA || '';
    candidates.push(
      path.win32.join(pf, 'Google\\Chrome\\Application\\chrome.exe'),
      path.win32.join(pf86, 'Google\\Chrome\\Application\\chrome.exe'),
      localApp ? path.win32.join(localApp, 'Google\\Chrome\\Application\\chrome.exe') : '',
      path.win32.join(pf86, 'Microsoft\\Edge\\Application\\msedge.exe'),
      path.win32.join(pf, 'Microsoft\\Edge\\Application\\msedge.exe')
    );
  }

  if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
    );
  }

  for (const exe of candidates) {
    if (exe && fs.existsSync(exe)) {
      return exe;
    }
  }
  return null;
}

function findFreeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 9444;
      srv.close(() => resolve(port));
    });
  });
}

async function assertPublicDnsResolution(hostname: string): Promise<void> {
  const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (isPrivateOrReservedIp(clean)) {
    throw new Error('사설·로컬 IP 주소는 보안상 차단됩니다.');
  }
  let records: Array<{ address: string }>;
  try {
    records = await dns.lookup(clean, { all: true });
  } catch {
    throw new Error(`도메인(${clean})을 찾을 수 없습니다.`);
  }
  if (!records.length) {
    throw new Error(`도메인(${clean})의 DNS 응답이 비어 있습니다.`);
  }
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error('내부망 IP로 연결되는 도메인은 보안상 차단됩니다.');
    }
  }
}

export class LiveBrowserPool extends EventEmitter {
  private proc: ChildProcess | null = null;
  private ws: WebSocket | null = null;
  private initPromise: Promise<void> | null = null;
  private nextCmdId = 1;
  private pending = new Map<
    number,
    { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private slots = new Map<number, SlotRecord>();
  private sessionById = new Map<string, SlotRecord>();
  private slotActivationPromises = new Map<number, Promise<SlotRecord>>();
  private lruLock: Promise<void> = Promise.resolve();
  private bootGeneration = 0;
  private emergencyStopGeneration = 0;
  private executablePath: string | null = findLiveChromiumExecutable();

  constructor() {
    super();
    this.setMaxListeners(100);
  }

  public isAvailable(): boolean {
    if (!this.executablePath) {
      this.executablePath = findLiveChromiumExecutable();
    }
    return Boolean(this.executablePath);
  }

  public getStatus(): {
    available: boolean;
    activeSlots: number[];
    engine: string | null;
    maxActivePages: number;
    rendererProcessLimit: number;
  } {
    const activeSlots = [...this.slots.values()]
      .filter((s) => s.targetId !== null)
      .map((s) => s.slotId)
      .sort((a, b) => a - b);
    return {
      available: this.isAvailable(),
      activeSlots,
      engine: this.executablePath ? path.basename(this.executablePath) : null,
      maxActivePages: this.getMaxActivePages(),
      rendererProcessLimit: this.getRendererProcessLimit(),
    };
  }

  private getMaxActivePages(): number {
    return readIntEnv(
      'MULTIGRID9_MAX_ACTIVE_PAGES',
      DEFAULT_MAX_ACTIVE_PAGES,
      MIN_ACTIVE_PAGES,
      MAX_ACTIVE_PAGES
    );
  }

  private getRendererProcessLimit(): number {
    return readIntEnv(
      'MULTIGRID9_RENDERER_LIMIT',
      DEFAULT_RENDERER_PROCESS_LIMIT,
      MIN_RENDERER_PROCESS_LIMIT,
      MAX_RENDERER_PROCESS_LIMIT
    );
  }

  public getPaneMeta(slotId: number): LivePaneMetadata | null {
    const s = this.slots.get(slotId);
    if (!s) return null;
    return this.toMeta(s);
  }

  public getAllPaneMetas(): LivePaneMetadata[] {
    return [...this.slots.values()]
      .sort((a, b) => a.slotId - b.slotId)
      .map((s) => this.toMeta(s));
  }

  public getLatestJpeg(slotId: number): { buffer: Buffer; meta: LivePaneMetadata } | null {
    const s = this.slots.get(slotId);
    if (!s || !s.latestJpeg) return null;
    return { buffer: s.latestJpeg, meta: this.toMeta(s) };
  }

  private toMeta(s: SlotRecord): LivePaneMetadata {
    return {
      slotId: s.slotId,
      url: s.url,
      title: s.title,
      loading: s.loading,
      canGoBack: s.canGoBack,
      canGoForward: s.canGoForward,
      width: s.width,
      height: s.height,
      seq: s.seq,
      hasFrame: Boolean(s.latestJpeg),
      activePage: Boolean(s.targetId),
      updatedAt: s.updatedAt,
      error: s.error,
      pageState: s.pageState,
      challengeReason: s.challengeReason,
      detectedInput: s.detectedInput,
    };
  }

  private getOrCreateRecord(slotId: number): SlotRecord {
    if (!Number.isInteger(slotId) || slotId < 1 || slotId > 9) {
      throw new Error('슬롯 번호는 1~9 사이여야 합니다.');
    }
    let rec = this.slots.get(slotId);
    if (!rec) {
      rec = {
        slotId,
        browserContextId: null,
        targetId: null,
        sessionId: null,
        mainFrameId: null,
        width: DEFAULT_WIDTH,
        height: DEFAULT_HEIGHT,
        url: 'about:blank',
        title: `창 #${slotId}`,
        loading: false,
        canGoBack: false,
        canGoForward: false,
        seq: 0,
        updatedAt: Date.now(),
        lastUsedAt: Date.now(),
        error: null,
        latestJpeg: null,
        capturePromise: null,
        captureTimers: new Set(),
        loadWaiters: new Set(),
        inputQueue: Promise.resolve(),
        pageState: 'browsing',
        challengeReason: null,
        detectedInput: null,
        calibratedHint: null,
      };
      this.slots.set(slotId, rec);
    }
    return rec;
  }

  private enqueueSlotInput<T>(slotId: number, fn: () => Promise<T>): Promise<T> {
    const slot = this.getOrCreateRecord(slotId);
    const run = slot.inputQueue.then(fn, fn);
    slot.inputQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private emitUpdate(slot: SlotRecord): void {
    this.emit('update', this.toMeta(slot));
  }

  private clearSlotTimers(slot: SlotRecord): void {
    for (const t of slot.captureTimers) {
      clearTimeout(t);
    }
    slot.captureTimers.clear();
  }

  private scheduleCapture(slot: SlotRecord, delayMs: number, alsoInspect = false): void {
    const timer = setTimeout(() => {
      slot.captureTimers.delete(timer);
      if (!slot.sessionId) return;
      if (alsoInspect) {
        void this.inspectSlotActive(slot).finally(() => {
          void this.captureOnce(slot.slotId);
        });
      } else {
        void this.captureOnce(slot.slotId);
      }
    }, delayMs);
    slot.captureTimers.add(timer);
  }

  private resolveLoadWaiters(slot: SlotRecord): void {
    if (slot.loadWaiters.size === 0) return;
    const waiters = [...slot.loadWaiters];
    slot.loadWaiters.clear();
    for (const fn of waiters) {
      fn();
    }
  }

  private async ensureBrowser(): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.proc && !this.proc.killed) {
      return;
    }
    if (this.initPromise) {
      return this.initPromise;
    }

    this.initPromise = this.launchBrowserInternal().finally(() => {
      this.initPromise = null;
    });
    return this.initPromise;
  }

  private async launchBrowserInternal(): Promise<void> {
    const exe = this.executablePath ?? findLiveChromiumExecutable();
    if (!exe) {
      throw new Error('서버에서 실행 가능한 Chromium 브라우저를 찾지 못했습니다.');
    }
    this.executablePath = exe;

    const port = await findFreeLoopbackPort();
    const args = [
      '--headless',
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-background-timer-throttling',
      '--disable-component-update',
      '--disable-sync',
      '--disable-default-apps',
      '--disable-blink-features=AutomationControlled',
      `--renderer-process-limit=${this.getRendererProcessLimit()}`,
      '--js-flags=--max-old-space-size=192',
      '--lang=ko-KR',
      `--remote-debugging-port=${port}`,
      '--remote-debugging-address=127.0.0.1',
      'about:blank',
    ];

    const proc = spawn(exe, args, { stdio: 'ignore' });
    this.proc = proc;

    proc.on('exit', () => {
      if (this.proc === proc) {
        this.proc = null;
        this.cleanupSockets();
      }
    });

    let wsUrl = '';
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      if (proc.exitCode !== null) {
        throw new Error(`Chromium 프로세스가 비정상 종료되었습니다 (code=${proc.exitCode}).`);
      }
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/version`);
        if (res.ok) {
          const json = (await res.json()) as { webSocketDebuggerUrl?: string };
          if (json.webSocketDebuggerUrl) {
            wsUrl = json.webSocketDebuggerUrl;
            break;
          }
        }
      } catch {
        // 부팅 대기
      }
      await new Promise((r) => setTimeout(r, 120));
    }

    if (!wsUrl) {
      proc.kill('SIGKILL');
      throw new Error('내장 Chromium CDP 연결 시간 초과');
    }

    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP WebSocket 연결 시간 초과')), 5000);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('CDP WebSocket 오류'));
      });
    });

    ws.addEventListener('message', (ev) => {
      this.handleCdpMessage(String(ev.data));
    });
    ws.addEventListener('close', () => {
      if (this.ws === ws) {
        this.cleanupSockets();
      }
    });

    this.ws = ws;
  }

  private cleanupSockets(): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error('CDP 연결이 종료되었습니다.'));
    }
    this.pending.clear();
    for (const slot of this.slots.values()) {
      this.clearSlotTimers(slot);
      this.resolveLoadWaiters(slot);
      slot.browserContextId = null;
      slot.targetId = null;
      slot.sessionId = null;
      slot.mainFrameId = null;
      slot.loading = false;
      slot.capturePromise = null;
    }
    this.sessionById.clear();
    this.slotActivationPromises.clear();
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // 무시
      }
      this.ws = null;
    }
  }

  private sendCdp(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
    timeoutMs = 10000
  ): Promise<Record<string, unknown>> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('내장 브라우저 CDP 연결이 열려 있지 않습니다.'));
    }
    const id = this.nextCmdId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 명령 시간 초과: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      const payload: Record<string, unknown> = { id, method, params };
      if (sessionId) payload.sessionId = sessionId;
      try {
        this.ws!.send(JSON.stringify(payload));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error('CDP WebSocket 전송 실패'));
      }
    });
  }

  private handleCdpMessage(raw: string): void {
    let msg: {
      id?: number;
      method?: string;
      sessionId?: string;
      params?: Record<string, unknown>;
      result?: Record<string, unknown>;
      error?: { message?: string };
    };
    try {
      msg = JSON.parse(raw) as typeof msg;
    } catch {
      return;
    }

    if (typeof msg.id === 'number') {
      const entry = this.pending.get(msg.id);
      if (entry) {
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) {
          entry.reject(new Error(msg.error.message || 'CDP 오류'));
        } else {
          entry.resolve(msg.result ?? {});
        }
      }
      return;
    }

    if (!msg.method || !msg.sessionId) return;
    const slot = this.sessionById.get(msg.sessionId);
    if (!slot) return;

    if (msg.method === 'Fetch.requestPaused' && msg.params) {
      void this.handleInterceptedDocumentRequest(slot, msg.params);
      return;
    }

    if (msg.method === 'Page.frameStartedLoading') {
      slot.loading = true;
      this.emitUpdate(slot);
      return;
    }

    if (msg.method === 'Page.loadEventFired' || msg.method === 'Page.frameStoppedLoading') {
      slot.loading = false;
      this.resolveLoadWaiters(slot);
      void this.syncNavigationState(slot);
      this.scheduleCapture(slot, 280, true);
      return;
    }

    if (msg.method === 'Page.frameNavigated' && msg.params) {
      const frame = msg.params.frame as { id?: string; parentId?: string; url?: string } | undefined;
      if (frame && !frame.parentId) {
        if (frame.id) slot.mainFrameId = frame.id;
        if (frame.url && frame.url !== 'about:blank') {
          if (slot.url !== frame.url) {
            // 다른 호스트로 이동 시 기존 수동 보정 힌트 초기화
            try {
              const prevHost = new URL(slot.url).hostname;
              const nextHost = new URL(frame.url).hostname;
              if (prevHost !== nextHost) {
                slot.calibratedHint = null;
              }
            } catch {
              slot.calibratedHint = null;
            }
          }
          slot.url = frame.url;
          slot.error = null;
          void this.syncNavigationState(slot);
        }
      }
    }
  }

  /**
   * 네트워크 Document 요청에 대해 내부망/사설 IP 리다이렉트를 차단한다.
   * 비네트워크 내부 서브프레임(about:blank, about:srcdoc, blob:, data:)은 정상 렌더링을 위해 허용하고,
   * 숨은 서드파티 서브프레임 차단 시에는 최상위 창 오류 배너를 오염시키지 않는다.
   */
  private async handleInterceptedDocumentRequest(
    slot: SlotRecord,
    params: Record<string, unknown>
  ): Promise<void> {
    const requestId = String(params.requestId ?? '');
    const frameId = typeof params.frameId === 'string' ? params.frameId : '';
    const req = params.request as { url?: string } | undefined;
    const targetUrl = (req?.url ?? '').trim();
    const sessionId = slot.sessionId;
    if (!sessionId) return;

    const isMainFrame = !slot.mainFrameId || !frameId || frameId === slot.mainFrameId;

    if (
      !targetUrl ||
      targetUrl === 'about:blank' ||
      targetUrl === 'about:srcdoc' ||
      targetUrl.startsWith('blob:') ||
      targetUrl.startsWith('data:') ||
      (!isMainFrame && targetUrl.startsWith('javascript:'))
    ) {
      await this.sendCdp('Fetch.continueRequest', { requestId }, sessionId, 3000).catch(() => {});
      return;
    }

    const check = validateSafePublicBrowserUrl(targetUrl);
    if (!check.ok) {
      await this.sendCdp(
        'Fetch.failRequest',
        { requestId, errorReason: 'BlockedByClient' },
        sessionId,
        3000
      ).catch(() => {});
      if (isMainFrame) {
        slot.error = check.error;
        this.emitUpdate(slot);
      }
      return;
    }

    try {
      await assertPublicDnsResolution(check.hostname);
      await this.sendCdp('Fetch.continueRequest', { requestId }, sessionId, 3000).catch(() => {});
    } catch (err) {
      await this.sendCdp(
        'Fetch.failRequest',
        { requestId, errorReason: 'BlockedByClient' },
        sessionId,
        3000
      ).catch(() => {});
      if (isMainFrame) {
        slot.error = err instanceof Error ? err.message : '차단된 주소입니다.';
        this.emitUpdate(slot);
      }
    }
  }

  private async syncNavigationState(slot: SlotRecord): Promise<void> {
    const sessionId = slot.sessionId;
    if (!sessionId) return;
    try {
      const hist = (await this.sendCdp('Page.getNavigationHistory', {}, sessionId, 4000)) as {
        currentIndex?: number;
        entries?: Array<{ url?: string; title?: string }>;
      };
      const entries = Array.isArray(hist.entries) ? hist.entries : [];
      const idx = typeof hist.currentIndex === 'number' ? hist.currentIndex : 0;
      const cur = entries[idx];
      if (cur?.url && cur.url !== 'about:blank') {
        slot.url = cur.url;
      }
      if (cur?.title) {
        slot.title = cur.title;
      }
      slot.canGoBack = idx > 0 && entries[idx - 1]?.url !== 'about:blank';
      slot.canGoForward = idx < entries.length - 1;
      this.emitUpdate(slot);
    } catch {
      // 무시
    }
  }

  /** 활성 세션 페이지의 AI 대화 입력창 · 전송 버튼 · CAPTCHA/로그인 상태를 정밀 검사한다. */
  private async inspectSlotActive(slot: SlotRecord): Promise<LivePaneMetadata> {
    const sessionId = slot.sessionId;
    if (!sessionId) return this.toMeta(slot);
    try {
      const evalRes = (await this.sendCdp(
        'Runtime.evaluate',
        {
          expression: buildInspectPageScript(slot.calibratedHint),
          returnByValue: true,
        },
        sessionId,
        3500
      )) as {
        result?: {
          value?: {
            url?: string;
            title?: string;
            bodyTextSample?: string;
            hasTurnstileFrame?: boolean;
            hasRecaptchaFrame?: boolean;
            siteKey?: string;
            found?: boolean;
            selector?: string | null;
            tag?: string | null;
            placeholder?: string | null;
            isContentEditable?: boolean;
            rect?: { nx: number; ny: number; nw: number; nh: number } | null;
            sendButtonFound?: boolean;
            sendButtonSelector?: string | null;
            confidence?: number;
          };
        };
      };

      const v = evalRes.result?.value;
      if (v && typeof v === 'object') {
        if (v.url && v.url !== 'about:blank') slot.url = v.url;
        if (v.title) slot.title = v.title;

        const detected: DetectedInputTarget = {
          found: Boolean(v.found),
          siteKey: typeof v.siteKey === 'string' ? v.siteKey : 'generic',
          selector: typeof v.selector === 'string' ? v.selector : null,
          tag: typeof v.tag === 'string' ? v.tag : null,
          placeholder: typeof v.placeholder === 'string' ? v.placeholder : null,
          isContentEditable: Boolean(v.isContentEditable),
          rect: v.rect ?? null,
          sendButtonFound: Boolean(v.sendButtonFound),
          sendButtonSelector: typeof v.sendButtonSelector === 'string' ? v.sendButtonSelector : null,
          confidence: typeof v.confidence === 'number' ? v.confidence : 0,
        };

        const challenge = classifyPageChallenge({
          url: slot.url,
          title: slot.title,
          bodyTextSample: typeof v.bodyTextSample === 'string' ? v.bodyTextSample : '',
          hasTurnstileFrame: Boolean(v.hasTurnstileFrame),
          hasRecaptchaFrame: Boolean(v.hasRecaptchaFrame),
          hasChatInput: detected.found,
        });

        slot.detectedInput = detected;
        slot.pageState = challenge.pageState;
        slot.challengeReason = challenge.challengeReason;
        slot.updatedAt = Date.now();
        this.emitUpdate(slot);
      }
    } catch {
      // 검사 실패 시 기존 상태 유지
    }
    return this.toMeta(slot);
  }

  public async inspectPane(slotId: number, activateIfNeeded = true): Promise<LivePaneMetadata> {
    const slot = activateIfNeeded
      ? await this.ensureActivePage(slotId, true)
      : this.getOrCreateRecord(slotId);
    if (!slot.sessionId) return this.toMeta(slot);
    await this.syncNavigationState(slot);
    const meta = await this.inspectSlotActive(slot);
    void this.captureOnce(slotId);
    return meta;
  }

  public async calibrateInputAt(slotId: number, nx: number, ny: number): Promise<LivePaneMetadata> {
    const safeNx = Math.max(0, Math.min(1, nx));
    const safeNy = Math.max(0, Math.min(1, ny));
    return this.enqueueSlotInput(slotId, async () => {
      const slot = await this.ensureActivePage(slotId, true);
      const sessionId = slot.sessionId!;
      slot.calibratedHint = { nx: safeNx, ny: safeNy };
      slot.lastUsedAt = Date.now();

      await this.sendCdp('Page.bringToFront', {}, sessionId, 3000).catch(() => {});
      const x = Math.max(0, Math.min(slot.width - 1, Math.round(safeNx * slot.width)));
      const y = Math.max(0, Math.min(slot.height - 1, Math.round(safeNy * slot.height)));
      await this.sendCdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, sessionId);
      await this.sendCdp(
        'Input.dispatchMouseEvent',
        { type: 'mousePressed', x, y, button: 'left', clickCount: 1 },
        sessionId
      );
      await this.sendCdp(
        'Input.dispatchMouseEvent',
        { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 },
        sessionId
      );

      await new Promise((r) => setTimeout(r, 120));
      const meta = await this.inspectSlotActive(slot);
      await this.captureOnce(slotId, 3500);
      return meta;
    });
  }

  private async withLruLock<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.lruLock;
    let release!: () => void;
    this.lruLock = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private async evictLruIfNeeded(excludeSlotId: number): Promise<void> {
    const maxActive = this.getMaxActivePages();
    const active = [...this.slots.values()].filter((s) => s.targetId !== null);
    if (active.length < maxActive) return;

    const candidates = active
      .filter((s) => s.slotId !== excludeSlotId && !this.slotActivationPromises.has(s.slotId))
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt);

    const needed = active.length - maxActive + 1;
    for (const victim of candidates.slice(0, needed)) {
      if (victim.capturePromise) {
        await victim.capturePromise.catch(() => null);
      }
      if (!victim.latestJpeg && victim.sessionId) {
        await this.captureOnce(victim.slotId, 2200).catch(() => null);
      }
      this.clearSlotTimers(victim);
      this.resolveLoadWaiters(victim);
      const oldTargetId = victim.targetId;
      const oldSessionId = victim.sessionId;
      if (oldSessionId) {
        this.sessionById.delete(oldSessionId);
      }
      victim.targetId = null;
      victim.sessionId = null;
      victim.mainFrameId = null;
      victim.loading = false;
      victim.capturePromise = null;
      if (oldTargetId) {
        await this.sendCdp('Target.closeTarget', { targetId: oldTargetId }, undefined, 3000).catch(() => {});
      }
      this.emitUpdate(victim);
    }
  }

  private async ensureActivePage(slotId: number, restorePreviousUrl = true): Promise<SlotRecord> {
    const slot = this.getOrCreateRecord(slotId);
    slot.lastUsedAt = Date.now();
    if (slot.targetId && slot.sessionId && this.ws && this.ws.readyState === WebSocket.OPEN) {
      return slot;
    }

    const inflight = this.slotActivationPromises.get(slotId);
    if (inflight) return inflight;

    const promise = this.activateSlotTarget(slot, restorePreviousUrl).finally(() => {
      this.slotActivationPromises.delete(slotId);
    });
    this.slotActivationPromises.set(slotId, promise);
    return promise;
  }

  private async activateSlotTarget(slot: SlotRecord, restorePreviousUrl: boolean): Promise<SlotRecord> {
    await this.ensureBrowser();

    const sessionId = await this.withLruLock(async () => {
      await this.evictLruIfNeeded(slot.slotId);

      if (!slot.browserContextId) {
        const ctxRes = (await this.sendCdp('Target.createBrowserContext', {
          disposeOnDetach: true,
        })) as { browserContextId: string };
        slot.browserContextId = ctxRes.browserContextId;
      }

      const targetRes = (await this.sendCdp('Target.createTarget', {
        url: 'about:blank',
        browserContextId: slot.browserContextId,
        width: slot.width,
        height: slot.height,
      })) as { targetId: string };

      const attachRes = (await this.sendCdp('Target.attachToTarget', {
        targetId: targetRes.targetId,
        flatten: true,
      })) as { sessionId: string };

      slot.targetId = targetRes.targetId;
      slot.sessionId = attachRes.sessionId;
      slot.mainFrameId = null;
      slot.lastUsedAt = Date.now();
      this.sessionById.set(attachRes.sessionId, slot);
      return attachRes.sessionId;
    });

    await this.sendCdp('Page.enable', {}, sessionId);
    await this.sendCdp('Runtime.enable', {}, sessionId).catch(() => {});
    await this.sendCdp('Page.bringToFront', {}, sessionId).catch(() => {});
    await this.sendCdp(
      'Network.setUserAgentOverride',
      {
        userAgent: USER_AGENT,
        acceptLanguage: 'ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7',
        platform: 'Win32',
        userAgentMetadata: USER_AGENT_METADATA,
      },
      sessionId
    );
    await this.sendCdp(
      'Emulation.setDeviceMetricsOverride',
      {
        width: slot.width,
        height: slot.height,
        deviceScaleFactor: 1,
        mobile: false,
      },
      sessionId
    );
    await this.sendCdp(
      'Fetch.enable',
      {
        patterns: [{ resourceType: 'Document', requestStage: 'Request' }],
      },
      sessionId
    );

    if (restorePreviousUrl && slot.url && slot.url !== 'about:blank') {
      const check = validateSafePublicBrowserUrl(slot.url);
      if (check.ok) {
        try {
          await assertPublicDnsResolution(check.hostname);
          const loadPromise = this.waitForLoadOrTimeout(slot, 2800);
          const navRes = (await this.sendCdp('Page.navigate', { url: check.url }, sessionId, 10000)) as {
            frameId?: string;
          };
          if (navRes.frameId) slot.mainFrameId = navRes.frameId;
          await loadPromise;
          await new Promise((r) => setTimeout(r, 200));
        } catch {
          // 복원 실패는 무시하고 현재 상태 유지
        }
      }
    }

    return slot;
  }

  private waitForLoadOrTimeout(slot: SlotRecord, maxMs: number): Promise<void> {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        slot.loadWaiters.delete(finish);
        resolve();
      };
      const timer = setTimeout(finish, maxMs);
      slot.loadWaiters.add(finish);
    });
  }

  public async captureOnce(slotId: number, timeoutMs = 4500): Promise<LivePaneMetadata | null> {
    const slot = this.slots.get(slotId);
    if (!slot || !slot.sessionId) return slot ? this.toMeta(slot) : null;
    if (slot.capturePromise) return slot.capturePromise;

    const sessionId = slot.sessionId;
    let p: Promise<LivePaneMetadata | null> | null = null;
    p = (async (): Promise<LivePaneMetadata | null> => {
      try {
        const shot = (await this.sendCdp(
          'Page.captureScreenshot',
          { format: 'jpeg', quality: 58 },
          sessionId,
          timeoutMs
        )) as { data?: string };
        if (shot.data) {
          slot.latestJpeg = Buffer.from(shot.data, 'base64');
          slot.seq += 1;
          slot.updatedAt = Date.now();
          this.emitUpdate(slot);
        }
      } catch {
        // 캡처 실패 시 직전 프레임 유지
      } finally {
        if (slot.capturePromise === p) {
          slot.capturePromise = null;
        }
      }
      return this.toMeta(slot);
    })();
    slot.capturePromise = p;
    return p;
  }

  public async navigate(slotId: number, rawUrl: string): Promise<LivePaneMetadata> {
    const check = validateSafePublicBrowserUrl(rawUrl);
    if (!check.ok) {
      throw new Error(check.error);
    }
    await assertPublicDnsResolution(check.hostname);

    const slot = await this.ensureActivePage(slotId, false);
    this.clearSlotTimers(slot);
    slot.url = check.url;
    slot.loading = true;
    slot.error = null;
    slot.pageState = 'browsing';
    slot.challengeReason = null;
    slot.detectedInput = null;
    slot.calibratedHint = null;
    slot.lastUsedAt = Date.now();
    this.emitUpdate(slot);

    const sessionId = slot.sessionId;
    if (!sessionId) {
      throw new Error('브라우저 세션 활성화에 실패했습니다.');
    }

    const navRes = (await this.sendCdp('Page.navigate', { url: check.url }, sessionId, 15000)) as {
      frameId?: string;
      errorText?: string;
    };
    if (navRes.frameId) slot.mainFrameId = navRes.frameId;
    if (navRes.errorText) {
      slot.loading = false;
      slot.error = `페이지를 불러오지 못했습니다: ${navRes.errorText}`;
      this.emitUpdate(slot);
      return this.toMeta(slot);
    }

    this.scheduleCapture(slot, 1100, true);
    this.scheduleCapture(slot, 2800, true);
    return this.toMeta(slot);
  }

  public queueBootSlots(
    items: Array<{ slotId: number; url: string }>,
    options: { force?: boolean } = {}
  ): void {
    const force = Boolean(options.force);
    const gen = ++this.bootGeneration;

    const validQueue: Array<{ slotId: number; url: string }> = [];
    for (const item of items) {
      const check = validateSafePublicBrowserUrl(item.url);
      if (!check.ok) continue;
      const rec = this.getOrCreateRecord(item.slotId);
      if (!force && rec.latestJpeg && rec.url && rec.url !== 'about:blank') {
        this.emitUpdate(rec);
        continue;
      }
      rec.url = check.url;
      rec.loading = true;
      rec.error = null;
      rec.pageState = 'browsing';
      rec.challengeReason = null;
      rec.detectedInput = null;
      rec.calibratedHint = null;
      this.emitUpdate(rec);
      validQueue.push({ slotId: item.slotId, url: check.url });
    }

    if (validQueue.length === 0) return;

    let cursor = 0;
    const runWorker = async () => {
      while (cursor < validQueue.length) {
        if (gen !== this.bootGeneration) return;
        const item = validQueue[cursor++];
        if (!item) return;
        try {
          await assertPublicDnsResolution(new URL(item.url).hostname);
          if (gen !== this.bootGeneration) return;
          const slot = await this.ensureActivePage(item.slotId, false);
          if (gen !== this.bootGeneration) return;
          this.clearSlotTimers(slot);
          slot.url = item.url;
          slot.loading = true;
          slot.error = null;
          slot.lastUsedAt = Date.now();
          this.emitUpdate(slot);

          const sessionId = slot.sessionId;
          if (!sessionId) continue;

          const loadPromise = this.waitForLoadOrTimeout(slot, 3400);
          const navRes = (await this.sendCdp('Page.navigate', { url: item.url }, sessionId, 12000)) as {
            frameId?: string;
            errorText?: string;
          };
          if (navRes.frameId) slot.mainFrameId = navRes.frameId;
          if (navRes.errorText) {
            slot.loading = false;
            slot.error = `페이지를 불러오지 못했습니다: ${navRes.errorText}`;
            this.emitUpdate(slot);
            continue;
          }

          await loadPromise;
          if (gen !== this.bootGeneration) return;
          await new Promise((r) => setTimeout(r, 380));
          await this.syncNavigationState(slot);
          await this.inspectSlotActive(slot);
          await this.captureOnce(item.slotId, 4500);
          if (!slot.latestJpeg && gen === this.bootGeneration && slot.sessionId) {
            await new Promise((r) => setTimeout(r, 700));
            await this.syncNavigationState(slot);
            await this.inspectSlotActive(slot);
            await this.captureOnce(item.slotId, 4500);
          }
          slot.loading = false;
          this.emitUpdate(slot);
        } catch (err) {
          const rec = this.getOrCreateRecord(item.slotId);
          rec.loading = false;
          rec.error = err instanceof Error ? err.message : '페이지 로드 실패';
          this.emitUpdate(rec);
        }
      }
    };

    const workers = Array.from({ length: Math.min(BOOT_CONCURRENCY, validQueue.length) }, () =>
      runWorker()
    );
    void Promise.all(workers);
  }

  /**
   * 특정 슬롯의 감지/보정된 AI 대화 입력창에 텍스트를 정밀 주입하고(Dry-Run 지원),
   * submit=true일 때 전송 버튼 클릭 또는 Enter 키 전송까지 수행한다.
   */
  public sendPromptToSlot(
    slotId: number,
    options: { text: string; submit: boolean; clearFirst?: boolean }
  ): Promise<PromptSendResult> {
    const cleanText = options.text.slice(0, 4000);
    const submit = Boolean(options.submit);
    const clearFirst = options.clearFirst !== false;

    return this.enqueueSlotInput(slotId, async () => {
      const slot = await this.ensureActivePage(slotId, true);
      const sessionId = slot.sessionId;
      if (!sessionId) {
        return {
          slotId,
          ok: false,
          submitted: false,
          dryRun: !submit,
          pageState: slot.pageState,
          reason: '브라우저 세션이 활성화되지 않았습니다.',
          meta: this.toMeta(slot),
        };
      }

      slot.lastUsedAt = Date.now();
      await this.sendCdp('Page.bringToFront', {}, sessionId, 3000).catch(() => {});
      await this.inspectSlotActive(slot);

      if (slot.pageState === 'captcha') {
        return {
          slotId,
          ok: false,
          submitted: false,
          dryRun: !submit,
          pageState: 'captcha',
          reason: '캡챠 화면이 감지되어 자동 입력을 건너뛰었습니다.',
          meta: this.toMeta(slot),
        };
      }

      const hintNx =
        slot.calibratedHint?.nx ??
        (slot.detectedInput?.rect
          ? slot.detectedInput.rect.nx + slot.detectedInput.rect.nw * 0.5
          : undefined);
      const hintNy =
        slot.calibratedHint?.ny ??
        (slot.detectedInput?.rect
          ? slot.detectedInput.rect.ny + slot.detectedInput.rect.nh * 0.5
          : undefined);

      const prepRes = (await this.sendCdp(
        'Runtime.evaluate',
        {
          expression: buildFocusAndPreparePromptScript({
            selector: slot.detectedInput?.selector ?? null,
            nx: hintNx,
            ny: hintNy,
            clearFirst,
          }),
          returnByValue: true,
        },
        sessionId,
        4000
      )) as {
        result?: {
          value?: { ok?: boolean; cx?: number; cy?: number; reason?: string };
        };
      };

      const prep = prepRes.result?.value;
      if (!prep?.ok) {
        return {
          slotId,
          ok: false,
          submitted: false,
          dryRun: !submit,
          pageState: slot.pageState,
          reason:
            slot.pageState === 'login_required'
              ? '로그인 화면입니다. 로그인 후 다시 전송해 주세요.'
              : prep?.reason || "대화 입력창을 찾지 못했습니다. '입력창 지정'으로 클릭해 보정해 주세요.",
          meta: this.toMeta(slot),
        };
      }

      if (typeof prep.cx === 'number' && typeof prep.cy === 'number') {
        const x = Math.max(0, Math.min(slot.width - 1, Math.round(prep.cx)));
        const y = Math.max(0, Math.min(slot.height - 1, Math.round(prep.cy)));
        await this.sendCdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, sessionId).catch(() => {});
        await this.sendCdp(
          'Input.dispatchMouseEvent',
          { type: 'mousePressed', x, y, button: 'left', clickCount: 1 },
          sessionId
        ).catch(() => {});
        await this.sendCdp(
          'Input.dispatchMouseEvent',
          { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 },
          sessionId
        ).catch(() => {});
      }

      if (cleanText) {
        await this.sendCdp('Input.insertText', { text: cleanText }, sessionId);
      }

      let submitted = false;
      if (submit) {
        await new Promise((r) => setTimeout(r, 160));
        const btnEval = (await this.sendCdp(
          'Runtime.evaluate',
          {
            expression: buildClickSendButtonScript(slot.detectedInput?.sendButtonSelector ?? null),
            returnByValue: true,
          },
          sessionId,
          3000
        ).catch(() => ({}))) as { result?: { value?: { clicked?: boolean } } };

        if (btnEval.result?.value?.clicked) {
          submitted = true;
        } else {
          await this.sendCdp(
            'Input.dispatchKeyEvent',
            {
              type: 'keyDown',
              key: 'Enter',
              code: 'Enter',
              windowsVirtualKeyCode: 13,
              nativeVirtualKeyCode: 13,
              text: '\r',
              unmodifiedText: '\r',
            },
            sessionId
          );
          await this.sendCdp(
            'Input.dispatchKeyEvent',
            {
              type: 'keyUp',
              key: 'Enter',
              code: 'Enter',
              windowsVirtualKeyCode: 13,
              nativeVirtualKeyCode: 13,
            },
            sessionId
          );
          submitted = true;
        }
        this.scheduleCapture(slot, 350, false);
        this.scheduleCapture(slot, 1500, true);
        this.scheduleCapture(slot, 3000, false);
      } else {
        await new Promise((r) => setTimeout(r, 160));
        await this.captureOnce(slotId, 4000);
      }

      return {
        slotId,
        ok: true,
        submitted,
        dryRun: !submit,
        pageState: slot.pageState,
        meta: this.toMeta(slot),
      };
    });
  }

  /**
   * 여러 AI 창에 프롬프트를 안전하게 순차·병렬(최대 동시 2창) 전송한다.
   * 긴급 중지(emergencyStop)가 호출되면 남은 창 작업을 즉시 중단한다.
   */
  public async broadcastPromptToSlots(
    slotIds: number[],
    options: { text: string; submit: boolean; clearFirst?: boolean }
  ): Promise<{ results: PromptSendResult[]; stopped: boolean }> {
    const uniqueIds = [...new Set(slotIds)].filter((id) => Number.isInteger(id) && id >= 1 && id <= 9);
    const stopGen = this.emergencyStopGeneration;
    const results: PromptSendResult[] = [];
    let stopped = false;

    for (const slotId of uniqueIds) {
      if (this.emergencyStopGeneration !== stopGen) {
        stopped = true;
        break;
      }
      try {
        const r = await this.sendPromptToSlot(slotId, options);
        results.push(r);
      } catch (err) {
        const rec = this.getOrCreateRecord(slotId);
        results.push({
          slotId,
          ok: false,
          submitted: false,
          dryRun: !options.submit,
          pageState: rec.pageState,
          reason: err instanceof Error ? err.message : '프롬프트 전송 실패',
          meta: this.toMeta(rec),
        });
      }
    }

    return { results, stopped };
  }

  /** Double-Esc 긴급 중지: 진행 중인 9창 부팅 및 프롬프트 일괄 전송을 즉시 중단한다. */
  public emergencyStop(): { stoppedAt: number } {
    this.bootGeneration += 1;
    this.emergencyStopGeneration += 1;
    for (const slot of this.slots.values()) {
      this.clearSlotTimers(slot);
      this.resolveLoadWaiters(slot);
      if (slot.loading) {
        slot.loading = false;
        this.emitUpdate(slot);
      }
    }
    return { stoppedAt: Date.now() };
  }

  public async goBack(slotId: number): Promise<LivePaneMetadata> {
    const slot = await this.ensureActivePage(slotId, true);
    const sessionId = slot.sessionId!;
    const hist = (await this.sendCdp('Page.getNavigationHistory', {}, sessionId, 4000)) as {
      currentIndex?: number;
      entries?: Array<{ id: number; url?: string }>;
    };
    const entries = hist.entries ?? [];
    const idx = hist.currentIndex ?? 0;
    if (idx > 0 && entries[idx - 1] && entries[idx - 1].url !== 'about:blank') {
      await this.sendCdp('Page.navigateToHistoryEntry', { entryId: entries[idx - 1].id }, sessionId);
      this.scheduleCapture(slot, 650, true);
    }
    await this.syncNavigationState(slot);
    return this.toMeta(slot);
  }

  public async goForward(slotId: number): Promise<LivePaneMetadata> {
    const slot = await this.ensureActivePage(slotId, true);
    const sessionId = slot.sessionId!;
    const hist = (await this.sendCdp('Page.getNavigationHistory', {}, sessionId, 4000)) as {
      currentIndex?: number;
      entries?: Array<{ id: number; url?: string }>;
    };
    const entries = hist.entries ?? [];
    const idx = hist.currentIndex ?? 0;
    if (idx < entries.length - 1 && entries[idx + 1]) {
      await this.sendCdp('Page.navigateToHistoryEntry', { entryId: entries[idx + 1].id }, sessionId);
      this.scheduleCapture(slot, 650, true);
    }
    await this.syncNavigationState(slot);
    return this.toMeta(slot);
  }

  public async reload(slotId: number): Promise<LivePaneMetadata> {
    const slot = await this.ensureActivePage(slotId, true);
    slot.loading = true;
    slot.error = null;
    this.emitUpdate(slot);
    await this.sendCdp('Page.reload', {}, slot.sessionId!);
    this.scheduleCapture(slot, 950, true);
    this.scheduleCapture(slot, 2500, true);
    return this.toMeta(slot);
  }

  public async resize(slotId: number, width: number, height: number): Promise<LivePaneMetadata> {
    const slot = this.getOrCreateRecord(slotId);
    const w = Math.max(480, Math.min(MAX_WIDTH, Math.round(width)));
    const h = Math.max(320, Math.min(MAX_HEIGHT, Math.round(height)));
    if (slot.width === w && slot.height === h) {
      return this.toMeta(slot);
    }
    slot.width = w;
    slot.height = h;
    if (slot.sessionId) {
      await this.sendCdp(
        'Emulation.setDeviceMetricsOverride',
        { width: w, height: h, deviceScaleFactor: 1, mobile: false },
        slot.sessionId
      );
      this.scheduleCapture(slot, 280, true);
    }
    return this.toMeta(slot);
  }

  public dispatchInput(slotId: number, input: LivePaneInputEvent): Promise<void> {
    return this.enqueueSlotInput(slotId, async () => {
      const slot = await this.ensureActivePage(slotId, true);
      const sessionId = slot.sessionId!;
      slot.lastUsedAt = Date.now();
      await this.sendCdp('Page.bringToFront', {}, sessionId, 3000).catch(() => {});

      if (input.type === 'click') {
        const x = Math.max(0, Math.min(slot.width - 1, Math.round(input.nx * slot.width)));
        const y = Math.max(0, Math.min(slot.height - 1, Math.round(input.ny * slot.height)));
        const button = input.button === 'right' ? 'right' : 'left';
        const clickCount = input.clickCount === 2 ? 2 : 1;

        await this.sendCdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, sessionId);
        await this.sendCdp(
          'Input.dispatchMouseEvent',
          { type: 'mousePressed', x, y, button, clickCount },
          sessionId
        );
        await this.sendCdp(
          'Input.dispatchMouseEvent',
          { type: 'mouseReleased', x, y, button, clickCount },
          sessionId
        );
        this.scheduleCapture(slot, 180, false);
        this.scheduleCapture(slot, 950, true);
        return;
      }

      if (input.type === 'move') {
        const x = Math.max(0, Math.min(slot.width - 1, Math.round(input.nx * slot.width)));
        const y = Math.max(0, Math.min(slot.height - 1, Math.round(input.ny * slot.height)));
        await this.sendCdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, sessionId);
        return;
      }

      if (input.type === 'wheel') {
        const x = Math.max(0, Math.min(slot.width - 1, Math.round(input.nx * slot.width)));
        const y = Math.max(0, Math.min(slot.height - 1, Math.round(input.ny * slot.height)));
        const deltaX = Math.max(-1200, Math.min(1200, Math.round(input.deltaX)));
        const deltaY = Math.max(-1200, Math.min(1200, Math.round(input.deltaY)));
        await this.sendCdp(
          'Input.dispatchMouseEvent',
          { type: 'mouseWheel', x, y, deltaX, deltaY },
          sessionId
        );
        this.scheduleCapture(slot, 200, false);
        return;
      }

      if (input.type === 'text') {
        const text = input.text.slice(0, 2000);
        if (!text) return;
        if (input.autoFocus !== false) {
          await this.sendCdp(
            'Runtime.evaluate',
            {
              expression: buildFocusAndPreparePromptScript({
                selector: slot.detectedInput?.selector ?? null,
                nx: slot.calibratedHint?.nx,
                ny: slot.calibratedHint?.ny,
                clearFirst: false,
              }),
              returnByValue: true,
            },
            sessionId,
            3000
          ).catch(() => {});
        }
        await this.sendCdp('Input.insertText', { text }, sessionId);
        this.scheduleCapture(slot, 140, false);
        this.scheduleCapture(slot, 550, false);
        return;
      }

      if (input.type === 'key') {
        const modifiers = (input.alt ? 1 : 0) | (input.ctrl ? 2 : 0) | (input.shift ? 8 : 0);
        const def = KEY_DEFINITIONS[input.key];
        if (def) {
          await this.sendCdp(
            'Input.dispatchKeyEvent',
            {
              type: def.text ? 'keyDown' : 'rawKeyDown',
              key: def.key,
              code: def.code,
              windowsVirtualKeyCode: def.keyCode,
              nativeVirtualKeyCode: def.keyCode,
              modifiers,
              ...(def.text ? { text: def.text, unmodifiedText: def.text } : {}),
            },
            sessionId
          );
          await this.sendCdp(
            'Input.dispatchKeyEvent',
            {
              type: 'keyUp',
              key: def.key,
              code: def.code,
              windowsVirtualKeyCode: def.keyCode,
              nativeVirtualKeyCode: def.keyCode,
              modifiers,
            },
            sessionId
          );
        } else if (input.key.length === 1) {
          const keyCode = input.key.toUpperCase().charCodeAt(0);
          await this.sendCdp(
            'Input.dispatchKeyEvent',
            {
              type: 'keyDown',
              key: input.key,
              code: input.code || `Key${input.key.toUpperCase()}`,
              windowsVirtualKeyCode: keyCode,
              nativeVirtualKeyCode: keyCode,
              modifiers,
              ...(modifiers === 0 ? { text: input.key, unmodifiedText: input.key } : {}),
            },
            sessionId
          );
          await this.sendCdp(
            'Input.dispatchKeyEvent',
            {
              type: 'keyUp',
              key: input.key,
              code: input.code || `Key${input.key.toUpperCase()}`,
              windowsVirtualKeyCode: keyCode,
              nativeVirtualKeyCode: keyCode,
              modifiers,
            },
            sessionId
          );
        }
        this.scheduleCapture(slot, 180, false);
        if (input.key === 'Enter') {
          this.scheduleCapture(slot, 1200, true);
          this.scheduleCapture(slot, 2600, false);
        }
      }
    });
  }

  public shutdown(): void {
    this.bootGeneration += 1;
    this.emergencyStopGeneration += 1;
    this.cleanupSockets();
    if (this.proc && !this.proc.killed) {
      try {
        this.proc.kill('SIGTERM');
      } catch {
        // 무시
      }
      this.proc = null;
    }
  }
}

export const liveBrowserPool = new LiveBrowserPool();
