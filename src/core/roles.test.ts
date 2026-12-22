import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AGENT_ROLE_META,
  buildRoleAssignment,
  findDuplicateSlotAccounts,
  getDefaultSkillsForRole,
  resolveSafeSlotLinkUrl,
  resolveSlotLoginUrl,
  ROLE_TEAM_PRESETS,
  summarizeSlotRoles,
} from './roles';
import { createDefaultSlots, DEFAULT_SITE_ADAPTERS } from './sites';
import { generateSingleSlotBatchScript, SCREEN_PRESETS } from './layout';
import { RolePlanApplySchema, SlotUpdateSchema } from './types';

test('roles: 기본 9슬롯 구성은 개발 3 · 감리 2 · 디자인 1 · 마케팅 2 · 빌드 1 비율이다', () => {
  const slots = createDefaultSlots();
  const summary = summarizeSlotRoles(slots);
  assert.equal(summary.dev, 3);
  assert.equal(summary.audit, 2);
  assert.equal(summary.design, 1);
  assert.equal(summary.marketing, 2);
  assert.equal(summary.build, 1);
});

test('roles: 모든 팀 프리셋이 9슬롯 이내로 정상 배정된다', () => {
  for (const preset of ROLE_TEAM_PRESETS) {
    const plan = buildRoleAssignment(preset.counts, 9);
    assert.equal(plan.ok, true, `프리셋 ${preset.id} 실패`);
    if (plan.ok) {
      assert.equal(plan.total, 9);
      assert.equal(plan.roles.length, 9);
    }
  }
});

test('roles: 합계 0 또는 9 초과 및 음수 인원은 오류로 거부한다', () => {
  const zero = buildRoleAssignment({ dev: 0, audit: 0, design: 0, marketing: 0, build: 0 });
  assert.equal(zero.ok, false);

  const overflow = buildRoleAssignment({ dev: 5, audit: 2, design: 2, marketing: 2, build: 1 });
  assert.equal(overflow.ok, false);

  const negative = buildRoleAssignment({ dev: -1, audit: 2 });
  assert.equal(negative.ok, false);

  const devHeavy = buildRoleAssignment({ dev: 5, audit: 2, design: 1, build: 1 });
  assert.equal(devHeavy.ok, true);
  if (devHeavy.ok) {
    assert.equal(devHeavy.roles.filter((r) => r === 'dev').length, 5);
    assert.equal(devHeavy.roles.filter((r) => r === 'audit').length, 2);
    assert.equal(devHeavy.roles.filter((r) => r === 'design').length, 1);
    assert.equal(devHeavy.roles.filter((r) => r === 'build').length, 1);
  }
});

test('roles: 각 역할의 기본 스킬과 슬롯 로그인 URL 결정 규칙 검증', () => {
  assert.ok(getDefaultSkillsForRole('dev').includes('coding'));
  assert.ok(getDefaultSkillsForRole('audit').includes('review'));
  assert.ok(getDefaultSkillsForRole('design').includes('design'));
  assert.ok(getDefaultSkillsForRole('marketing').includes('marketing'));
  assert.ok(getDefaultSkillsForRole('build').includes('build'));
  assert.equal(AGENT_ROLE_META.build.label, '빌드');

  assert.equal(
    resolveSlotLoginUrl({ siteId: 'chatgpt', loginUrl: 'https://chatgpt.com/auth/login' }, 'https://chatgpt.com/'),
    'https://chatgpt.com/auth/login'
  );
  // 악성 javascript: URL은 무시하고 사이트 기본 주소로 폴백
  assert.equal(
    resolveSlotLoginUrl({ siteId: 'claude', loginUrl: 'javascript:alert(1)' }, 'https://claude.ai/new'),
    'https://claude.ai/new'
  );
});

test('roles: resolveSafeSlotLinkUrl은 9개 기본 슬롯 서비스 URL을 정확히 매핑하고 사용자 지정 URL 우선·위험 스킴을 차단한다', () => {
  const slots = createDefaultSlots();
  const siteMap = Object.fromEntries(DEFAULT_SITE_ADAPTERS.map((s) => [s.id, s]));

  // 1) 기본 9개 슬롯이 각 서비스 URL과 1:1 일치하는지 검증
  const expectedBySlot: Record<number, string> = {
    1: 'https://chatgpt.com/',
    2: 'https://claude.ai/new',
    3: 'https://chat.deepseek.com/',
    4: 'https://gemini.google.com/app',
    5: 'https://grok.com/',
    6: 'https://claude.ai/new',
    7: 'https://www.perplexity.ai/',
    8: 'https://copilot.microsoft.com/',
    9: 'https://chat.mistral.ai/chat',
  };
  assert.equal(slots.length, 9);
  for (const slot of slots) {
    const resolved = resolveSafeSlotLinkUrl(slot, siteMap[slot.siteId]?.url);
    assert.equal(resolved, expectedBySlot[slot.id], `슬롯 #${slot.id} URL 불일치`);
  }

  // 2) 사용자 지정 loginUrl 우선 적용
  assert.equal(
    resolveSafeSlotLinkUrl(
      { siteId: 'chatgpt', loginUrl: 'https://chatgpt.com/auth/login', customUrl: 'https://example.com/' },
      'https://chatgpt.com/'
    ),
    'https://chatgpt.com/auth/login'
  );

  // 3) custom 사이트는 customUrl 사용
  assert.equal(
    resolveSafeSlotLinkUrl(
      { siteId: 'custom', customUrl: 'https://internal-ai.company.kr/chat' },
      'https://example.com/'
    ),
    'https://internal-ai.company.kr/chat'
  );

  // 4) javascript:, data:, vbscript:, file: 등 위험 스킴은 링크를 생성하지 않음(null 반환)
  const dangerousSchemes = [
    'javascript:alert(1)',
    'JAVASCRIPT:void(0)',
    '  javascript:document.cookie ',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///C:/Windows/System32/cmd.exe',
  ];
  for (const bad of dangerousSchemes) {
    assert.equal(
      resolveSafeSlotLinkUrl({ siteId: 'chatgpt', loginUrl: bad }, 'https://chatgpt.com/'),
      null,
      `위험 loginUrl이 차단되지 않음: ${bad}`
    );
    assert.equal(
      resolveSafeSlotLinkUrl({ siteId: 'custom', customUrl: bad }, 'https://example.com/'),
      null,
      `위험 customUrl이 차단되지 않음: ${bad}`
    );
    assert.equal(
      resolveSafeSlotLinkUrl({ siteId: 'chatgpt' }, bad),
      null,
      `위험 siteUrl이 차단되지 않음: ${bad}`
    );
  }
});

test('layout: 단일 슬롯 로그인 창 배치 스크립트 생성 및 명령 주입 차단', () => {
  const slot = {
    ...createDefaultSlots()[0],
    accountId: 'dev1@company.com & whoami',
    loginUrl: 'https://chatgpt.com/auth/login',
  };
  const site = DEFAULT_SITE_ADAPTERS.find((s) => s.id === slot.siteId);
  const bat = generateSingleSlotBatchScript({
    slot,
    site,
    screen: SCREEN_PRESETS[0],
    preset: '3x3',
    gap: 4,
    basePort: 9301,
  });

  assert.ok(bat.includes('--remote-debugging-port=9301'));
  assert.ok(bat.includes('--user-data-dir="%LOCALAPPDATA%\\MultiGrid9\\profiles\\slot-01-chrome"'));
  assert.ok(bat.includes('https://chatgpt.com/auth/login'));
  assert.equal(bat.includes('&'), false);
  assert.ok(bat.includes('DisableDelayedExpansion'));
});

test('types: SlotUpdateSchema와 RolePlanApplySchema 신규 필드 검증', () => {
  const okSlot = SlotUpdateSchema.parse({
    role: 'marketing',
    accountId: 'mkt1@brand.co.kr',
    loginStatus: 'needs_login',
    loginUrl: 'https://claude.ai/login',
  });
  assert.equal(okSlot.role, 'marketing');
  assert.equal(okSlot.loginStatus, 'needs_login');

  assert.throws(() => SlotUpdateSchema.parse({ role: 'unknown-role' }));
  assert.throws(() => SlotUpdateSchema.parse({ loginUrl: 'javascript:evil()' }));
  assert.throws(() => SlotUpdateSchema.parse({ accountId: 'a & calc.exe' }));

  const okPlan = RolePlanApplySchema.parse({
    counts: { dev: 4, audit: 2, design: 1, marketing: 1, build: 1 },
  });
  assert.equal(okPlan.counts.dev, 4);
  assert.throws(() => RolePlanApplySchema.parse({ counts: { dev: 12 } }));
});

test('roles: findDuplicateSlotAccounts는 동일 서비스 중복 계정만 탐지하고 빈 값·비활성·타 서비스는 무시한다', () => {
  const result = findDuplicateSlotAccounts([
    { id: 1, enabled: true, siteId: 'chatgpt', accountId: 'Team@Company.com' },
    { id: 2, enabled: true, siteId: 'chatgpt', accountId: '  team@company.com  ' },
    { id: 3, enabled: false, siteId: 'chatgpt', accountId: 'team@company.com' },
    { id: 4, enabled: true, siteId: 'claude', accountId: 'team@company.com' },
    { id: 5, enabled: true, siteId: 'chatgpt', accountId: '' },
    { id: 6, enabled: true, siteId: 'chatgpt', accountId: '   ' },
  ]);

  assert.equal(result.size, 2);
  assert.deepEqual(result.get(1)?.peerSlotIds, [2]);
  assert.deepEqual(result.get(2)?.peerSlotIds, [1]);
  assert.equal(result.has(3), false);
  assert.equal(result.has(4), false);
  assert.equal(result.has(5), false);
});

