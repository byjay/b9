/**
 * 기본 9종 사이트 어댑터 JSON 설정(실사이트 셀렉터는 비워 두고 보정 모드로 채움, 명세 6.2) 및 9슬롯 기본 구성
 */
import type { SiteAdapterConfig, SlotConfig } from './types.ts';
import { buildIsolatedProfileDir, DEFAULT_WINDOWS_BROWSERS } from './detector.ts';

function createEmptySiteConfig(params: {
  id: string;
  name: string;
  url: string;
  newChatUrl?: string;
  defaultSkills: string[];
  newlineMode?: 'insertText' | 'shiftEnter';
}): SiteAdapterConfig {
  return {
    id: params.id,
    name: params.name,
    url: params.url,
    newChatUrl: params.newChatUrl ?? params.url,
    // 명세 3·6.2: 실사이트 셀렉터는 코드에 하드코딩하지 않고 빈 값으로 출발해 보정 모드로 채움
    selectors: {
      input: '',
      send: '',
      stop: '',
      response: '',
      loginButton: '',
    },
    newlineMode: params.newlineMode ?? 'insertText',
    loginUrlPatterns: ['/auth', '/login', 'accounts.google.com', 'login.live.com'],
    rateLimitPatterns: ['limit', '한도', 'try again later', 'too many requests'],
    maxInputChars: 30000,
    stableMs: 2500,
    hardTimeoutMs: 300000,
    cooldownMs: 600000,
    defaultSkills: params.defaultSkills,
    calibratedAt: null,
    browserVersion: null,
  };
}

export const DEFAULT_SITE_ADAPTERS: SiteAdapterConfig[] = [
  createEmptySiteConfig({
    id: 'chatgpt',
    name: 'ChatGPT',
    url: 'https://chatgpt.com/',
    defaultSkills: ['planning', 'coding', 'general'],
  }),
  createEmptySiteConfig({
    id: 'claude',
    name: 'Claude',
    url: 'https://claude.ai/new',
    defaultSkills: ['architecture', 'coding', 'review', 'writing'],
  }),
  createEmptySiteConfig({
    id: 'gemini',
    name: 'Gemini',
    url: 'https://gemini.google.com/app',
    defaultSkills: ['planning', 'analysis', 'research'],
  }),
  createEmptySiteConfig({
    id: 'perplexity',
    name: 'Perplexity',
    url: 'https://www.perplexity.ai/',
    defaultSkills: ['research', 'analysis'],
  }),
  createEmptySiteConfig({
    id: 'grok',
    name: 'Grok',
    url: 'https://grok.com/',
    defaultSkills: ['research', 'review', 'general'],
  }),
  createEmptySiteConfig({
    id: 'deepseek',
    name: 'DeepSeek',
    url: 'https://chat.deepseek.com/',
    defaultSkills: ['coding', 'architecture', 'analysis'],
  }),
  createEmptySiteConfig({
    id: 'copilot',
    name: 'Copilot',
    url: 'https://copilot.microsoft.com/',
    defaultSkills: ['writing', 'translation', 'general'],
  }),
  createEmptySiteConfig({
    id: 'mistral',
    name: 'Mistral Le Chat',
    url: 'https://chat.mistral.ai/chat',
    defaultSkills: ['coding', 'qa', 'translation'],
  }),
  createEmptySiteConfig({
    id: 'custom',
    name: '사용자 지정 웹 AI',
    url: 'https://example.com/',
    defaultSkills: ['qa', 'review', 'general'],
  }),
];

/** 9개 슬롯 초기 구성 (기본 역할 편성: 개발 3 · 감리 2 · 디자인 1 · 마케팅 2 · 빌드 1) */
export function createDefaultSlots(): SlotConfig[] {
  const browserById = new Map(DEFAULT_WINDOWS_BROWSERS.map((b) => [b.id, b]));
  const presets: Array<{
    id: number;
    role: SlotConfig['role'];
    browserId: string;
    siteId: string;
    label: string;
    skills: string[];
    mode: 'web' | 'api';
  }> = [
    { id: 1, role: 'dev', browserId: 'chrome', siteId: 'chatgpt', label: '개발 1 · 지휘/백엔드', skills: ['coding', 'architecture', 'planning'], mode: 'web' },
    { id: 2, role: 'dev', browserId: 'chrome', siteId: 'claude', label: '개발 2 · 프론트엔드', skills: ['coding', 'architecture'], mode: 'web' },
    { id: 3, role: 'dev', browserId: 'msedge', siteId: 'deepseek', label: '개발 3 · 로직/알고리즘', skills: ['coding', 'architecture'], mode: 'web' },
    { id: 4, role: 'audit', browserId: 'chrome', siteId: 'gemini', label: '감리 1 · 코드/보안 감사', skills: ['review', 'qa'], mode: 'api' },
    { id: 5, role: 'audit', browserId: 'msedge', siteId: 'grok', label: '감리 2 · 교차 검증/QA', skills: ['review', 'qa'], mode: 'web' },
    { id: 6, role: 'design', browserId: 'whale', siteId: 'claude', label: '디자인 1 · UI/UX 설계', skills: ['design', 'writing'], mode: 'web' },
    { id: 7, role: 'marketing', browserId: 'msedge', siteId: 'perplexity', label: '마케팅 1 · 시장/경쟁 리서치', skills: ['marketing', 'research', 'writing'], mode: 'web' },
    { id: 8, role: 'marketing', browserId: 'whale', siteId: 'copilot', label: '마케팅 2 · 카피/론칭 전략', skills: ['marketing', 'writing'], mode: 'web' },
    { id: 9, role: 'build', browserId: 'brave', siteId: 'mistral', label: '빌드 1 · 패키징/배포 점검', skills: ['build', 'qa', 'coding'], mode: 'web' },
  ];

  return presets.map((p) => {
    const browser = browserById.get(p.browserId) ?? DEFAULT_WINDOWS_BROWSERS[0];
    return {
      id: p.id,
      enabled: true,
      mode: p.mode,
      role: p.role,
      browserId: browser.id,
      browserPath: browser.exePath,
      profileDir: buildIsolatedProfileDir(p.id, browser.id),
      siteId: p.siteId,
      accountId: '',
      loginStatus: 'unknown',
      label: p.label,
      skills: p.skills,
      hourlyCap: 30,
      concurrency: 1,
      apiModel: 'gemini-4-hydrogen',
    };
  });
}
