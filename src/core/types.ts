/**
 * MultiWeb Grid 9 핵심 도메인 타입 및 Zod 스키마 정의
 */
import { z } from 'zod';
import { isSafeChromiumBrowserPath, isSafeDetectedBrowserPath } from './skillLabels.ts';

export type BrowserEngine = 'chromium' | 'gecko';
export type BrowserDetectSource = 'registry' | 'filesystem' | 'path' | 'imported' | 'custom' | 'catalog';

export interface DetectedBrowser {
  id: string;
  name: string;
  exePath: string;
  version: string;
  engine: BrowserEngine;
  cdp: boolean;
  unsupportedReason?: string;
  installed?: boolean;
  source?: BrowserDetectSource;
  detectedAt?: string | null;
}

export type SlotRunMode = 'web' | 'api';

export type PaneState =
  | 'OFFLINE'
  | 'LAUNCHING'
  | 'CONNECTING'
  | 'LOGIN_REQUIRED'
  | 'CALIBRATION_NEEDED'
  | 'READY'
  | 'SENDING'
  | 'GENERATING'
  | 'EXTRACTING'
  | 'PAUSED'
  | 'ERROR';

export type PaneHealth =
  | 'READY'
  | 'LOGIN_REQUIRED'
  | 'CALIBRATION_NEEDED'
  | 'BLOCKED'
  | 'RATE_LIMITED';

export type LayoutPreset = '3x3' | '4+5' | '1+8';

export type OrchestrationMode =
  | 'broadcast'
  | 'split'
  | 'pipeline'
  | 'debate'
  | 'ensemble';

export type WorkMode =
  | 'chat'
  | 'search'
  | 'coding'
  | 'image'
  | 'video'
  | 'analysis'
  | 'create';

export type AgentRole =
  | 'dev'
  | 'audit'
  | 'design'
  | 'marketing'
  | 'build'
  | 'planning'
  | 'research';

export type SlotLoginStatus = 'logged_in' | 'needs_login' | 'unknown';

export type JobStatus =
  | 'QUEUED'
  | 'PLANNING'
  | 'RUNNING'
  | 'MERGING'
  | 'DONE'
  | 'FAILED'
  | 'CANCELED';

export type TaskStatus = 'WAITING' | 'READY' | 'RUNNING' | 'DONE' | 'FAILED';

export interface SiteSelectors {
  input: string;
  send: string;
  stop: string;
  response: string;
  loginButton: string;
}

export interface SiteAdapterConfig {
  id: string;
  name: string;
  url: string;
  newChatUrl: string;
  selectors: SiteSelectors;
  newlineMode: 'insertText' | 'shiftEnter';
  loginUrlPatterns: string[];
  rateLimitPatterns: string[];
  maxInputChars: number;
  stableMs: number;
  hardTimeoutMs: number;
  cooldownMs: number;
  defaultSkills: string[];
  calibratedAt: string | null;
  browserVersion: string | null;
}

export interface SlotConfig {
  id: number; // 1..9
  enabled: boolean;
  mode: SlotRunMode;
  role: AgentRole;
  browserId: string;
  browserPath: string;
  profileDir: string;
  siteId: string;
  customUrl?: string;
  loginUrl?: string;
  accountId: string; // 로그인 계정 ID 또는 이메일 메모 (비밀번호 저장 금지)
  loginStatus: SlotLoginStatus;
  label: string; // 계정 메모 (비밀번호 저장 금지)
  skills: string[];
  hourlyCap: number;
  concurrency: number;
  apiModel: string;
}

export interface SlotRuntime {
  slotId: number;
  state: PaneState;
  cdpPort: number;
  currentTaskId: string | null;
  currentTaskTitle: string | null;
  startedAt: number | null;
  lastUsedAt: number;
  hourlyUsed: number;
  cooldownUntil: number | null;
  pauseReason: string | null;
  lastError: string | null;
  lastOutputPreview: string;
  activeTasks: number;
  lastJobTokens?: number | null;
}

export interface SlotStats {
  slotId: number;
  success: number;
  fail: number;
  emaLatencyMs: number | null;
  recent: number[]; // 최근 10건: 1=성공, 0=실패
  updatedAt: number;
}

export interface ScreenArea {
  index: number;
  label: string;
  availLeft: number;
  availTop: number;
  availWidth: number;
  availHeight: number;
  devicePixelRatio: number;
}

export interface WindowRect {
  slotId: number;
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface DispatchWeights {
  S: number; // 능력 일치
  R: number; // 성공률
  L: number; // 부하
  T: number; // 지연
  F: number; // 최근 실패
}

export interface AppConfig {
  port: number;
  basePort: number;
  layout: LayoutPreset;
  gap: number;
  monitorIndex: number;
  commanderSlot: number;
  mergerSlot: number | null;
  maxTasks: number;
  retryMax: number;
  debateMaxRounds: number;
  dispatchWeights: DispatchWeights;
  browserHints: string[];
  closeBrowsersOnExit: boolean;
  tosAccepted: boolean;
}

export interface SubtaskSpec {
  id: string;
  title: string;
  instruction: string;
  skills: string[];
  depends_on: string[];
  output: 'markdown' | 'code' | 'json';
  max_chars: number;
}

export interface TaskRecord {
  jobId: string;
  id: string;
  title: string;
  instruction: string;
  skills: string[];
  dependsOn: string[];
  assignedSlot: number | null;
  dispatchScore: number | null;
  status: TaskStatus;
  attempts: number;
  failedSlots: number[];
  startedAt: number | null;
  endedAt: number | null;
  output: string | null;
  error: string | null;
  feedback?: 'good' | 'bad' | null;
  roleTag?: string; // 토론 A~E 또는 파이프라인 단계
  tokensUsed?: number;
}

export type TokenEfficiencyMode = 'eco_1_9' | 'balanced' | 'standard';

export interface TokenEfficiencyReport {
  mode: TokenEfficiencyMode;
  activeSlots: number;
  actualInputTokens: number;
  actualOutputTokens: number;
  actualTotalTokens: number;
  naiveBaselineTokens: number;
  savedTokens: number;
  savingsPercent: number;
  reductionFactor: number;
  cacheHits: number;
  dedupedLines: number;
  dedupedSubtasks?: number;
  localZeroTokenMerge?: boolean;
  perSlotMaxOutputTokens: number;
  apiBilledTokens: number;
}

export interface JobRecord {
  id: string;
  createdAt: number;
  completedAt: number | null;
  mode: OrchestrationMode;
  workMode?: WorkMode;
  crossVerify?: boolean;
  tokenMode?: TokenEfficiencyMode;
  tokenReport?: TokenEfficiencyReport | null;
  goal: string;
  status: JobStatus;
  engine: 'gemini' | 'mock';
  commanderSlot: number;
  mergerSlot: number;
  selectedSlots: number[];
  tasks: TaskRecord[];
  finalOutput: string | null;
  error: string | null;
  notice: string | null;
  debateRounds?: number;
  totalTokens?: number;
  slotTokens?: Record<number, number>;
}

export interface GridEvent {
  id: number;
  ts: number;
  slotId: number | null;
  jobId: string | null;
  taskId: string | null;
  level: 'info' | 'warn' | 'error';
  type: 'pane:state' | 'task:sent' | 'task:done' | 'task:fail' | 'api:tokens' | 'log';
  message: string;
  payload?: Record<string, unknown>;
}

export const DispatchWeightsSchema = z.object({
  S: z.number().min(0).max(2).default(0.45),
  R: z.number().min(0).max(2).default(0.2),
  L: z.number().min(0).max(2).default(0.15),
  T: z.number().min(0).max(2).default(0.1),
  F: z.number().min(0).max(2).default(0.1),
});

export const AppConfigSchema = z.object({
  port: z.number().int().min(1024).max(65535).default(7777),
  basePort: z.number().int().min(1024).max(65000).default(9301),
  layout: z.enum(['3x3', '4+5', '1+8']).default('3x3'),
  gap: z.number().int().min(0).max(48).default(4),
  monitorIndex: z.number().int().min(0).default(0),
  commanderSlot: z.number().int().min(1).max(9).default(1),
  mergerSlot: z.number().int().min(1).max(9).nullable().default(null),
  maxTasks: z.number().int().min(1).max(8).default(8),
  retryMax: z.number().int().min(0).max(5).default(2),
  debateMaxRounds: z.number().int().min(1).max(5).default(3),
  dispatchWeights: DispatchWeightsSchema.default({
    S: 0.45,
    R: 0.2,
    L: 0.15,
    T: 0.1,
    F: 0.1,
  }),
  browserHints: z.array(z.string()).default([
    '%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe',
    '%LOCALAPPDATA%\\Google\\Chrome\\Application\\chrome.exe',
    '%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe',
    '%ProgramFiles%\\Naver\\Naver Whale\\Application\\whale.exe',
    '%ProgramFiles%\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    '%LOCALAPPDATA%\\Vivaldi\\Application\\vivaldi.exe',
    '%LOCALAPPDATA%\\Programs\\Opera\\opera.exe',
  ]),
  closeBrowsersOnExit: z.boolean().default(true),
  tosAccepted: z.boolean().default(true),
});

export const SubtaskSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  instruction: z.string().min(1),
  skills: z.array(z.string()).default([]),
  depends_on: z.array(z.string()).default([]),
  output: z.enum(['markdown', 'code', 'json']).default('markdown'),
  max_chars: z.number().int().min(200).max(30000).default(3000),
});

export const PlanSchema = z.object({
  goal: z.string().min(1),
  subtasks: z.array(SubtaskSchema).min(1).max(8),
});

const httpUrlRequiredField = z
  .string()
  .trim()
  .min(1, 'URL을 입력해 주세요.')
  .max(500)
  .refine(
    (v) => {
      try {
        const parsed = new URL(v);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'URL은 http:// 또는 https:// 형식이어야 합니다.' }
  );

export const SiteAdapterSchema = z.object({
  id: z.string().regex(/^[a-z0-9_-]+$/, '사이트 ID는 영문 소문자, 숫자, -, _만 허용됩니다.'),
  name: z.string().min(1).max(80),
  url: httpUrlRequiredField,
  newChatUrl: httpUrlRequiredField,
  selectors: z.object({
    input: z.string().default(''),
    send: z.string().default(''),
    stop: z.string().default(''),
    response: z.string().default(''),
    loginButton: z.string().default(''),
  }),
  newlineMode: z.enum(['insertText', 'shiftEnter']).default('insertText'),
  loginUrlPatterns: z.array(z.string()).default(['/auth', '/login']),
  rateLimitPatterns: z.array(z.string()).default(['limit', '한도', 'try again later']),
  maxInputChars: z.number().int().min(500).max(200000).default(30000),
  stableMs: z.number().int().min(500).max(30000).default(2500),
  hardTimeoutMs: z.number().int().min(5000).max(900000).default(300000),
  cooldownMs: z.number().int().min(10000).max(3600000).default(600000),
  defaultSkills: z.array(z.string()).default(['general']),
  calibratedAt: z.string().nullable().default(null),
  browserVersion: z.string().nullable().default(null),
});

export const AgentRoleSchema = z.enum([
  'dev',
  'audit',
  'design',
  'marketing',
  'build',
  'planning',
  'research',
]);

export const SlotLoginStatusSchema = z.enum(['logged_in', 'needs_login', 'unknown']);

const httpUrlOptionalField = z
  .string()
  .trim()
  .max(500)
  .refine(
    (v) => {
      if (!v) return true;
      try {
        const parsed = new URL(v);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'URL은 http:// 또는 https:// 형식이어야 합니다.' }
  )
  .optional();

export { isSafeChromiumBrowserPath };

export const SlotUpdateSchema = z
  .object({
    enabled: z.boolean().optional(),
    mode: z.enum(['web', 'api']).optional(),
    role: AgentRoleSchema.optional(),
    browserId: z
      .string()
      .trim()
      .min(1)
      .max(40)
      .refine((v) => v.toLowerCase() !== 'firefox', {
        message: 'Firefox는 v1에서 CDP 자동 제어를 지원하지 않습니다. 크로미움 계열 브라우저를 선택하세요.',
      })
      .optional(),
    browserPath: z
      .string()
      .max(300)
      .refine(
        (v) => isSafeChromiumBrowserPath(v),
        '허용된 로컬 크로미움 브라우저(.exe) 경로만 지정할 수 있습니다(UNC 경로 및 임의 실행파일 차단).'
      )
      .optional(),
    profileDir: z
      .string()
      .max(300)
      .refine((v) => !/[\r\n"&|<>^!]/.test(v), '프로필 경로에 허용되지 않은 제어 문자가 포함되어 있습니다.')
      .optional(),
    siteId: z.string().regex(/^[a-z0-9_-]+$/, '유효하지 않은 사이트 ID입니다.').optional(),
    customUrl: httpUrlOptionalField,
    loginUrl: httpUrlOptionalField,
    accountId: z
      .string()
      .trim()
      .max(120)
      .refine((v) => !/[\r\n"&|<>^!]/.test(v), '계정 ID에 허용되지 않은 제어 문자가 포함되어 있습니다.')
      .optional(),
    loginStatus: SlotLoginStatusSchema.optional(),
    label: z.string().max(80).optional(),
    skills: z.array(z.string().min(1).max(32)).min(1).max(12).optional(),
    hourlyCap: z.number().int().min(1).max(200).optional(),
    concurrency: z.number().int().min(1).max(3).optional(),
    apiModel: z.string().min(1).max(80).optional(),
  })
  .strict();

export const RolePlanApplySchema = z.object({
  counts: z.object({
    dev: z.number().int().min(0).max(9).optional(),
    audit: z.number().int().min(0).max(9).optional(),
    design: z.number().int().min(0).max(9).optional(),
    marketing: z.number().int().min(0).max(9).optional(),
    build: z.number().int().min(0).max(9).optional(),
    planning: z.number().int().min(0).max(9).optional(),
    research: z.number().int().min(0).max(9).optional(),
  }),
  enableAssignedOnly: z.boolean().optional(),
});

export const CustomBrowserSchema = z.object({
  id: z
    .string()
    .trim()
    .regex(/^[a-z0-9_-]{2,40}$/, '브라우저 ID는 영문 소문자·숫자·_- 2~40자여야 합니다.')
    .optional(),
  name: z.string().trim().min(1, '브라우저 이름을 입력하세요.').max(80),
  exePath: z
    .string()
    .trim()
    .min(3)
    .max(300)
    .refine(
      (v) => isSafeDetectedBrowserPath(v),
      '허용된 로컬 브라우저 실행 파일 경로만 등록할 수 있습니다(UNC 경로·임의 실행파일 차단).'
    ),
  version: z.string().trim().max(40).optional(),
  engine: z.enum(['chromium', 'gecko']).default('chromium'),
  cdp: z.boolean().optional(),
});

export const ImportBrowsersSchema = z.object({
  browsers: z.array(CustomBrowserSchema).min(1, '가져올 브라우저 항목이 없습니다.').max(60),
});

export const AutoAssignBrowsersSchema = z.object({
  strategy: z.enum(['round-robin', 'single']).default('round-robin'),
  browserId: z.string().trim().min(1).max(40).optional(),
  installedOnly: z.boolean().default(false),
});

export { ALL_SKILL_TAGS, SKILL_LABELS, isSafeDetectedBrowserPath } from './skillLabels.ts';

