import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AGENT_ROLE_META,
  buildRoleAssignment,
  getDefaultSkillsForRole,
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
