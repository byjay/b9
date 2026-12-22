/**
 * 에이전트 역할(개발 · 감리 · 디자인 · 마케팅 · 빌드 · 기획 · 리서치) 정의 및 9슬롯 팀 편성 순수 로직
 */
import type { AgentRole, SlotConfig } from './types.ts';

export interface AgentRoleMeta {
  id: AgentRole;
  label: string;
  shortLabel: string;
  description: string;
  recommendedRange: string;
  defaultSkills: string[];
  badgeClass: string;
}

export const PRIMARY_TEAM_ROLES: AgentRole[] = [
  'dev',
  'audit',
  'design',
  'marketing',
  'build',
];

export const ALL_AGENT_ROLES: AgentRole[] = [
  'dev',
  'audit',
  'design',
  'marketing',
  'build',
  'planning',
  'research',
];

export const AGENT_ROLE_META: Record<AgentRole, AgentRoleMeta> = {
  dev: {
    id: 'dev',
    label: '개발',
    shortLabel: '개발',
    description: '기능 구현, 아키텍처 설계, API·프론트엔드 코드 작성',
    recommendedRange: '3~5명',
    defaultSkills: ['coding', 'architecture'],
    badgeClass:
      'border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300',
  },
  audit: {
    id: 'audit',
    label: '감리',
    shortLabel: '감리',
    description: '코드·설계 결함 감사, 보안·엣지케이스 교차 검증',
    recommendedRange: '1~2명',
    defaultSkills: ['review', 'qa'],
    badgeClass:
      'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
  },
  design: {
    id: 'design',
    label: '디자인',
    shortLabel: '디자인',
    description: 'UI/UX 화면 설계, 디자인 시스템, 시각 카피 구성',
    recommendedRange: '1~2명',
    defaultSkills: ['design', 'writing'],
    badgeClass:
      'border-violet-300 bg-violet-50 text-violet-700 dark:border-violet-800 dark:bg-violet-950/60 dark:text-violet-300',
  },
  marketing: {
    id: 'marketing',
    label: '마케팅',
    shortLabel: '마케팅',
    description: '시장 조사, 브랜딩·카피라이팅, 런칭·그로스 전략',
    recommendedRange: '1~3명',
    defaultSkills: ['marketing', 'research', 'writing'],
    badgeClass:
      'border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-300',
  },
  build: {
    id: 'build',
    label: '빌드',
    shortLabel: '빌드',
    description: '빌드 파이프라인, CI/CD, 배포·패키징 및 릴리즈 검증',
    recommendedRange: '1~2명',
    defaultSkills: ['build', 'qa', 'coding'],
    badgeClass:
      'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300',
  },
  planning: {
    id: 'planning',
    label: '기획',
    shortLabel: '기획',
    description: '요구사항 분해, 일정 수립, 지휘·최종 통합',
    recommendedRange: '선택',
    defaultSkills: ['planning', 'architecture', 'analysis'],
    badgeClass:
      'border-sky-300 bg-sky-50 text-sky-700 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-300',
  },
  research: {
    id: 'research',
    label: '리서치',
    shortLabel: '리서치',
    description: '자료 조사, 경쟁사 비교, 데이터 근거 수집',
    recommendedRange: '선택',
    defaultSkills: ['research', 'analysis'],
    badgeClass:
      'border-cyan-300 bg-cyan-50 text-cyan-700 dark:border-cyan-800 dark:bg-cyan-950/60 dark:text-cyan-300',
  },
};

export type RoleCounts = Record<AgentRole, number>;

export interface RoleTeamPreset {
  id: string;
  name: string;
  summary: string;
  counts: Partial<RoleCounts>;
}

export const ROLE_TEAM_PRESETS: RoleTeamPreset[] = [
  {
    id: 'balanced',
    name: '기본 풀스택 팀',
    summary: '개발 3 · 감리 2 · 디자인 1 · 마케팅 2 · 빌드 1',
    counts: { dev: 3, audit: 2, design: 1, marketing: 2, build: 1 },
  },
  {
    id: 'dev-heavy',
    name: '개발 집중 팀',
    summary: '개발 5 · 감리 2 · 디자인 1 · 빌드 1',
    counts: { dev: 5, audit: 2, design: 1, marketing: 0, build: 1 },
  },
  {
    id: 'marketing-launch',
    name: '마케팅·론칭 팀',
    summary: '개발 3 · 감리 1 · 디자인 1 · 마케팅 3 · 빌드 1',
    counts: { dev: 3, audit: 1, design: 1, marketing: 3, build: 1 },
  },
  {
    id: 'design-product',
    name: '디자인·제품 팀',
    summary: '개발 3 · 감리 1 · 디자인 2 · 마케팅 2 · 빌드 1',
    counts: { dev: 3, audit: 1, design: 2, marketing: 2, build: 1 },
  },
];

/** 기본 9슬롯 역할 배정표 (개발 3 · 감리 2 · 디자인 1 · 마케팅 2 · 빌드 1) */
export const DEFAULT_SLOT_ROLES: AgentRole[] = [
  'dev',
  'dev',
  'dev',
  'audit',
  'audit',
  'design',
  'marketing',
  'marketing',
  'build',
];

/** 역할별 인원 수 맵을 정규화해 7개 키 모두를 채운다. */
export function normalizeRoleCounts(partial: Partial<RoleCounts>): RoleCounts {
  return {
    dev: Math.max(0, Math.floor(partial.dev ?? 0)),
    audit: Math.max(0, Math.floor(partial.audit ?? 0)),
    design: Math.max(0, Math.floor(partial.design ?? 0)),
    marketing: Math.max(0, Math.floor(partial.marketing ?? 0)),
    build: Math.max(0, Math.floor(partial.build ?? 0)),
    planning: Math.max(0, Math.floor(partial.planning ?? 0)),
    research: Math.max(0, Math.floor(partial.research ?? 0)),
  };
}

/** 역할별 인원 수를 슬롯 1~9 배정 배열로 변환한다. 총합이 1~9 범위를 벗어나면 오류를 반환한다. */
export function buildRoleAssignment(
  counts: Partial<RoleCounts>,
  maxSlots = 9
): { ok: true; roles: AgentRole[]; total: number } | { ok: false; error: string; total: number } {
  for (const role of ALL_AGENT_ROLES) {
    const raw = counts[role];
    if (raw !== undefined && (!Number.isFinite(raw) || raw < 0 || !Number.isInteger(raw))) {
      return {
        ok: false,
        error: `${AGENT_ROLE_META[role].label} 인원 수는 0 이상의 정수여야 합니다.`,
        total: 0,
      };
    }
  }

  const normalized = normalizeRoleCounts(counts);
  const total = ALL_AGENT_ROLES.reduce((acc, r) => acc + normalized[r], 0);
  if (total < 1) {
    return { ok: false, error: '최소 1개 이상의 역할 인원을 지정해 주세요.', total };
  }
  if (total > maxSlots) {
    return {
      ok: false,
      error: `전체 역할 인원 합계(${total}명)가 최대 슬롯 수(${maxSlots}개)를 초과했습니다.`,
      total,
    };
  }

  const orderedRoles: AgentRole[] = [];
  for (const role of ALL_AGENT_ROLES) {
    for (let i = 0; i < normalized[role]; i++) {
      orderedRoles.push(role);
    }
  }

  return { ok: true, roles: orderedRoles, total };
}

/** 현재 9개 슬롯의 역할 분포를 집계한다. */
export function summarizeSlotRoles(slots: Array<Pick<SlotConfig, 'role' | 'enabled'>>): RoleCounts {
  const counts = normalizeRoleCounts({});
  for (const slot of slots) {
    if (!slot.enabled) continue;
    const role = slot.role ?? 'dev';
    if (role in counts) {
      counts[role] += 1;
    }
  }
  return counts;
}

/** 역할별 기본 강점 스킬 태그 복사본을 반환한다. */
export function getDefaultSkillsForRole(role: AgentRole): string[] {
  return [...(AGENT_ROLE_META[role]?.defaultSkills ?? ['general'])];
}

/** http:// 또는 https:// 스킴만 허용하고 javascript:/data:/vbscript: 등 위험 스킴은 차단한다. */
export function isSafeHttpUrl(raw?: string): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * 슬롯 카드·모달의 직접 이동 링크(<a href>)용 안전 URL을 결정한다.
 * 우선순위: 사용자 지정 로그인 URL(slot.loginUrl) -> custom 사이트 URL(slot.customUrl) -> 서비스 기본 URL(siteUrl).
 * 명시된 URL이 javascript: 등 위험 스킴이거나 유효한 http/https URL이 없으면 null을 반환해 링크를 만들지 않는다.
 */
export function resolveSafeSlotLinkUrl(
  slot: Pick<SlotConfig, 'siteId' | 'customUrl' | 'loginUrl'>,
  siteUrl?: string
): string | null {
  if (slot.loginUrl?.trim()) {
    return isSafeHttpUrl(slot.loginUrl);
  }
  if (slot.siteId === 'custom' && slot.customUrl?.trim()) {
    return isSafeHttpUrl(slot.customUrl);
  }
  if (siteUrl?.trim()) {
    return isSafeHttpUrl(siteUrl);
  }
  return null;
}

/** 슬롯의 기본 로그인 URL을 결정한다 (slot.loginUrl -> customUrl -> site.url -> 안전 폴백). */
export function resolveSlotLoginUrl(
  slot: Pick<SlotConfig, 'siteId' | 'customUrl' | 'loginUrl'>,
  siteUrl?: string
): string {
  const candidates = [
    slot.loginUrl?.trim(),
    slot.siteId === 'custom' ? slot.customUrl?.trim() : undefined,
    siteUrl?.trim(),
    'https://chatgpt.com/',
  ];
  for (const raw of candidates) {
    const safe = isSafeHttpUrl(raw);
    if (safe) return safe;
  }
  return 'https://chatgpt.com/';
}

export interface DuplicateSlotAccountInfo {
  siteId: string;
  accountId: string;
  peerSlotIds: number[];
}

/**
 * 활성 슬롯 중 같은 AI 서비스(siteId)에 동일한 계정 ID(대소문자·공백 무시)가 중복 배정된 슬롯을 탐지한다.
 * 빈 계정 ID나 비활성 슬롯은 제외한다.
 */
export function findDuplicateSlotAccounts(
  slots: Array<Pick<SlotConfig, 'id' | 'enabled' | 'siteId' | 'accountId'>>
): Map<number, DuplicateSlotAccountInfo> {
  const groups = new Map<string, Array<{ id: number; siteId: string; accountId: string }>>();
  for (const slot of slots) {
    if (!slot.enabled) continue;
    const trimmed = (slot.accountId ?? '').trim();
    if (!trimmed) continue;
    const key = `${slot.siteId}::${trimmed.toLowerCase()}`;
    const list = groups.get(key) ?? [];
    list.push({ id: slot.id, siteId: slot.siteId, accountId: trimmed });
    groups.set(key, list);
  }

  const duplicates = new Map<number, DuplicateSlotAccountInfo>();
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    for (const item of list) {
      duplicates.set(item.id, {
        siteId: item.siteId,
        accountId: item.accountId,
        peerSlotIds: list.filter((other) => other.id !== item.id).map((other) => other.id),
      });
    }
  }
  return duplicates;
}
