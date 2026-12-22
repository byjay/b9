import React, { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { OrchestrationPanel } from './OrchestrationPanel';
import { SlotGrid } from './SlotGrid';
import { SlotLoginModal } from './SlotLoginModal';
import { HistoryLogsView } from './HistoryLogsView';
import { SafeMarkdownView } from './SafeMarkdownView';
import { MultiBrowserGrid } from './MultiBrowserGrid';
import type {
  AppConfig,
  DetectedBrowser,
  GridEvent,
  JobRecord,
  SiteAdapterConfig,
  SlotConfig,
  SlotRuntime,
} from '../core/types';

function makeSites(): Record<string, SiteAdapterConfig> {
  const entries: Array<[string, string, string]> = [
    ['chatgpt', 'ChatGPT', 'https://chatgpt.com/'],
    ['claude', 'Claude', 'https://claude.ai/'],
    ['gemini', 'Gemini', 'https://gemini.google.com/'],
    ['perplexity', 'Perplexity', 'https://www.perplexity.ai/'],
    ['deepseek', 'DeepSeek', 'https://chat.deepseek.com/'],
    ['grok', 'Grok', 'https://grok.com/'],
    ['copilot', 'Copilot', 'https://copilot.microsoft.com/'],
    ['mistral', 'Mistral', 'https://chat.mistral.ai/'],
    ['poe', 'Poe', 'https://poe.com/'],
  ];
  const map: Record<string, SiteAdapterConfig> = {};
  for (const [id, name, url] of entries) {
    map[id] = {
      id,
      name,
      url,
      newChatUrl: url,
      selectors: { input: 'textarea', send: 'button', stop: '', response: '.msg', loginButton: '' },
      newlineMode: 'insertText',
      loginUrlPatterns: ['/login'],
      rateLimitPatterns: ['limit'],
      maxInputChars: 30000,
      stableMs: 2500,
      hardTimeoutMs: 300000,
      cooldownMs: 600000,
      defaultSkills: ['general'],
      calibratedAt: null,
      browserVersion: null,
    };
  }
  return map;
}

const SAMPLE_BROWSERS: DetectedBrowser[] = [
  {
    id: 'chrome',
    name: 'Google Chrome',
    exePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    version: '미확인',
    engine: 'chromium',
    cdp: true,
  },
];

function makeSlots(overrides?: Partial<SlotConfig> | ((id: number) => Partial<SlotConfig>)): SlotConfig[] {
  const siteIds = ['chatgpt', 'claude', 'gemini', 'perplexity', 'deepseek', 'grok', 'copilot', 'mistral', 'poe'];
  return siteIds.map((siteId, idx) => {
    const id = idx + 1;
    const extra = typeof overrides === 'function' ? overrides(id) : overrides ?? {};
    return {
      id,
      enabled: true,
      mode: 'web',
      role: 'dev',
      browserId: 'chrome',
      browserPath: SAMPLE_BROWSERS[0].exePath,
      profileDir: `C:\\Users\\Public\\MultiGrid9\\slot-${id}`,
      siteId,
      accountId: '',
      loginStatus: 'unknown',
      label: `슬롯 ${id}`,
      skills: ['coding', 'general'],
      hourlyCap: 40,
      concurrency: 1,
      apiModel: 'gemini-2.5-flash-lite',
      ...extra,
    };
  });
}

function makeRuntimes(slots: SlotConfig[]): Record<number, SlotRuntime> {
  const map: Record<number, SlotRuntime> = {};
  for (const s of slots) {
    map[s.id] = {
      slotId: s.id,
      state: s.enabled ? 'READY' : 'OFFLINE',
      cdpPort: 9220 + s.id,
      currentTaskId: null,
      currentTaskTitle: null,
      startedAt: null,
      lastUsedAt: 0,
      hourlyUsed: 0,
      cooldownUntil: null,
      pauseReason: null,
      lastError: null,
      lastOutputPreview: '',
      activeTasks: 0,
      lastJobTokens: 0,
    };
  }
  return map;
}

const BASE_CONFIG: AppConfig = {
  port: 3000,
  basePort: 9222,
  layout: '3x3',
  gap: 8,
  monitorIndex: 0,
  commanderSlot: 1,
  mergerSlot: 2,
  maxTasks: 9,
  retryMax: 2,
  debateMaxRounds: 2,
  dispatchWeights: { S: 0.35, R: 0.25, L: 0.15, T: 0.15, F: 0.1 },
  browserHints: [],
  closeBrowsersOnExit: false,
  tosAccepted: true,
};

function makeDebateJob(): JobRecord {
  const now = Date.parse('2026-12-20T12:00:00.000Z');
  return {
    id: 'job-debate-1',
    mode: 'debate',
    engine: 'mock',
    tokenMode: 'eco_1_9',
    goal: '결제 장애 복구 아키텍처 교차 검증',
    createdAt: now,
    completedAt: now + 5000,
    status: 'DONE',
    selectedSlots: [1, 2, 3, 4, 5, 6, 7, 8, 9],
    commanderSlot: 1,
    mergerSlot: 2,
    tasks: [
      {
        jobId: 'job-debate-1',
        id: 'D1',
        title: '초안 제안',
        instruction: '초안 작성',
        skills: ['architecture'],
        dependsOn: [],
        assignedSlot: 1,
        dispatchScore: 0.95,
        status: 'DONE',
        attempts: 1,
        failedSlots: [],
        startedAt: now,
        endedAt: now + 120,
        output: '복구 초안 내용입니다.',
        error: null,
        tokensUsed: 180,
        feedback: null,
      },
      {
        jobId: 'job-debate-1',
        id: 'D2',
        title: '반박 검토',
        instruction: '반박 작성',
        skills: ['review'],
        dependsOn: ['D1'],
        assignedSlot: 2,
        dispatchScore: 0.92,
        status: 'DONE',
        attempts: 1,
        failedSlots: [],
        startedAt: now + 120,
        endedAt: now + 250,
        output: '반박 검토 내용입니다.',
        error: null,
        tokensUsed: 170,
        feedback: null,
      },
    ],
    finalOutput:
      '### 판정표 (라운드 1)\n\n| 쟁점 | 판정 |\n| --- | --- |\n| 타임아웃 | 채택 |\n\n> 핵심 결론 요약\n\n- 자동 폴백 적용',
    totalTokens: 350,
    tokenReport: {
      mode: 'eco_1_9',
      activeSlots: 9,
      actualInputTokens: 150,
      actualOutputTokens: 200,
      actualTotalTokens: 350,
      naiveBaselineTokens: 32000,
      savedTokens: 31650,
      savingsPercent: 98.9,
      reductionFactor: 91.4,
      cacheHits: 0,
      dedupedLines: 0,
      localZeroTokenMerge: true,
      perSlotMaxOutputTokens: 512,
      apiBilledTokens: 0,
    },
    error: null,
    notice: null,
  };
}

describe('OrchestrationPanel', () => {
  it('빈 입력과 1자 입력을 차단하고 입력창으로 포커스를 이동한다', async () => {
    const user = userEvent.setup();
    const onStartJob = vi.fn().mockResolvedValue(undefined);
    const slots = makeSlots();
    render(
      <OrchestrationPanel
        config={BASE_CONFIG}
        slots={slots}
        runtimes={makeRuntimes(slots)}
        sites={makeSites()}
        activeJob={null}
        onStartJob={onStartJob}
        onCancelJob={vi.fn().mockResolvedValue(undefined)}
        onFeedback={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const submitBtn = screen.getByRole('button', { name: /AI 체험 실행/ });
    const goalInput = screen.getByLabelText('AI에게 시킬 작업 내용');

    await user.click(submitBtn);
    expect(screen.getByRole('alert')).toHaveTextContent('먼저 AI들에게 맡길 내용을 입력해 주세요.');
    expect(document.activeElement).toBe(goalInput);
    expect(onStartJob).not.toHaveBeenCalled();

    await user.type(goalInput, 'a');
    await user.click(submitBtn);
    expect(screen.getByRole('alert')).toHaveTextContent('최소 2자 이상');
    expect(onStartJob).not.toHaveBeenCalled();
  });

  it('슬롯이 모두 꺼져 있으면 0/9 안내와 전체 슬롯 켜기 복구 버튼을 제공한다', async () => {
    const user = userEvent.setup();
    const onStartJob = vi.fn().mockResolvedValue(undefined);
    const onEnableAllSlots = vi.fn().mockResolvedValue(undefined);
    const slots = makeSlots({ enabled: false });
    render(
      <OrchestrationPanel
        config={BASE_CONFIG}
        slots={slots}
        runtimes={makeRuntimes(slots)}
        sites={makeSites()}
        activeJob={null}
        onStartJob={onStartJob}
        onCancelJob={vi.fn().mockResolvedValue(undefined)}
        onFeedback={vi.fn().mockResolvedValue(undefined)}
        onEnableAllSlots={onEnableAllSlots}
      />
    );

    expect(screen.getByText('선택된 슬롯 없음 (0/9)')).toBeInTheDocument();

    await user.type(screen.getByLabelText('AI에게 시킬 작업 내용'), '신규 서비스 전략 수립');
    await user.click(screen.getByRole('button', { name: /AI 체험 실행/ }));

    expect(screen.getByRole('alert')).toHaveTextContent('켜져 있는 AI 슬롯이 없습니다');
    expect(onStartJob).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '전체 슬롯 켜기' }));
    expect(onEnableAllSlots).toHaveBeenCalledTimes(1);
  });

  it('작업 방식 탭 전환(클릭·키보드)과 이전 결과 방식 불일치 배너·토큰 상한 표기를 정합성 있게 처리한다', async () => {
    const user = userEvent.setup();
    const slots = makeSlots();
    render(
      <OrchestrationPanel
        config={BASE_CONFIG}
        slots={slots}
        runtimes={makeRuntimes(slots)}
        sites={makeSites()}
        activeJob={makeDebateJob()}
        onStartJob={vi.fn().mockResolvedValue(undefined)}
        onCancelJob={vi.fn().mockResolvedValue(undefined)}
        onFeedback={vi.fn().mockResolvedValue(undefined)}
      />
    );

    // 기본 선택 '자동 분배' vs 이전 결과 '토론 검증' 불일치 배너 표시
    expect(screen.getByTestId('mode-mismatch-notice')).toHaveTextContent('자동 분배');
    expect(screen.getByTestId('mode-mismatch-notice')).toHaveTextContent('토론 검증');
    expect(screen.getByRole('tab', { name: '토론 단계 (2단계)' })).toBeInTheDocument();
    expect(screen.getByText(/실행 당시 단계당 상한 512tok/)).toBeInTheDocument();

    // 키보드 ArrowRight로 탭 전환 (자동 분배 -> 동시 비교)
    const splitTab = screen.getByRole('tab', { name: '자동 분배' });
    splitTab.focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: '동시 비교' })).toHaveAttribute('aria-selected', 'true');

    // 토론 검증 탭으로 전환 시 불일치 배너 사라지고 상단 효율 바에 단계당 상한 512tok 표기
    await user.click(screen.getByRole('tab', { name: '토론 검증' }));
    expect(screen.queryByTestId('mode-mismatch-notice')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('token-efficiency-bar')).getByText(/단계당 상한 512tok/)).toBeInTheDocument();
  });
});

describe('SlotGrid', () => {
  it('9개 슬롯 모두 안전한 직접 링크를 제공하고 위험 URL(javascript:)은 링크로 만들지 않는다', () => {
    const sites = makeSites();
    const slots = makeSlots((id) => {
      if (id === 1) return { loginUrl: 'https://auth.example.com/chatgpt' };
      if (id === 2) return { customUrl: 'javascript:alert(1)', loginUrl: 'javascript:alert(1)' };
      return {};
    });

    render(
      <SlotGrid
        slots={slots}
        runtimes={makeRuntimes(slots)}
        sites={sites}
        browsers={SAMPLE_BROWSERS}
        commanderSlot={1}
        layout="3x3"
        onQuickUpdateSlot={vi.fn().mockResolvedValue(undefined)}
        onEditSlot={vi.fn()}
        onOpenLoginModal={vi.fn()}
        onDownloadSlotBatch={vi.fn().mockResolvedValue(undefined)}
        onSlotAction={vi.fn()}
      />
    );

    // 슬롯 1은 사용자 지정 loginUrl 우선
    const slot1Link = screen.getByTestId('slot-1-site-link');
    expect(slot1Link).toHaveAttribute('href', 'https://auth.example.com/chatgpt');
    expect(slot1Link).toHaveAttribute('target', '_blank');
    expect(slot1Link).toHaveAttribute('rel', 'noopener noreferrer');

    // 슬롯 2는 위험 스킴(javascript:)을 링크로 렌더링하지 않고 비활성 fallback으로 차단
    expect(screen.queryByTestId('slot-2-site-link')).not.toBeInTheDocument();
    expect(screen.getByTestId('slot-2-site-link-disabled')).toHaveAttribute('aria-disabled', 'true');

    // 나머지 3~9 슬롯 모두 각 사이트 URL과 일치
    for (let id = 3; id <= 9; id++) {
      const link = screen.getByTestId(`slot-${id}-site-link`);
      const expected = sites[slots[id - 1].siteId].url;
      expect(link).toHaveAttribute('href', expected);
    }
  });

  it('수동 로그인 표시 버튼 클릭 시 unknown -> logged_in으로 전환하고 동일 서비스 중복 계정을 경고한다', async () => {
    const user = userEvent.setup();
    const onQuickUpdateSlot = vi.fn().mockResolvedValue(undefined);
    const slots = makeSlots((id) => {
      if (id === 1 || id === 2) return { siteId: 'chatgpt', accountId: 'team@company.com' };
      return {};
    });

    render(
      <SlotGrid
        slots={slots}
        runtimes={makeRuntimes(slots)}
        sites={makeSites()}
        browsers={SAMPLE_BROWSERS}
        commanderSlot={1}
        layout="3x3"
        onQuickUpdateSlot={onQuickUpdateSlot}
        onEditSlot={vi.fn()}
        onOpenLoginModal={vi.fn()}
        onDownloadSlotBatch={vi.fn().mockResolvedValue(undefined)}
        onSlotAction={vi.fn()}
      />
    );

    expect(screen.getByTestId('duplicate-account-banner')).toHaveTextContent('#1, #2');
    expect(screen.getByTestId('slot-1-duplicate-badge')).toBeInTheDocument();

    const manualToggle = screen.getByRole('button', { name: /슬롯 1 미확인 \(수동\) 전환/ });
    await user.click(manualToggle);
    expect(onQuickUpdateSlot).toHaveBeenCalledWith(1, { loginStatus: 'logged_in' });
  });
});

describe('SlotLoginModal', () => {
  it('다이얼로그 포커스 트랩, Escape 닫기, 오프너 포커스 복원 및 위험 URL 차단을 검증한다', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ command: 'start chrome.exe', script: '@echo off' }),
    } as Response);

    const slot = makeSlots()[0];
    const site = makeSites().chatgpt;
    const onSave = vi.fn().mockResolvedValue(undefined);

    const Harness: React.FC = () => {
      const [open, setOpen] = useState(false);
      return (
        <div>
          <button type="button" onClick={() => setOpen(true)}>
            도우미 열기
          </button>
          {open && (
            <SlotLoginModal
              slot={slot}
              site={site}
              onClose={() => setOpen(false)}
              onSave={onSave}
              onDownloadSlotBatch={vi.fn().mockResolvedValue(undefined)}
            />
          )}
        </div>
      );
    };

    try {
      render(<Harness />);
      const trigger = screen.getByRole('button', { name: '도우미 열기' });
      await user.click(trigger);

      const dialog = screen.getByRole('dialog');
      expect(dialog).toHaveAttribute('aria-modal', 'true');
      expect(dialog.contains(document.activeElement)).toBe(true);

      // 위험 URL 입력 시 저장 차단
      const urlInput = within(dialog).getByLabelText('로그인 URL (비우면 서비스 기본 주소)');
      await user.type(urlInput, 'javascript:alert(1)');
      await user.click(within(dialog).getByRole('button', { name: /저장 후 로그인 표시/ }));
      expect(within(dialog).getByRole('alert')).toHaveTextContent('http:// 또는 https://');
      expect(onSave).not.toHaveBeenCalled();

      // Tab 순환 시 포커스가 다이얼로그 내부에 유지됨
      for (let i = 0; i < 12; i++) {
        await user.tab();
        expect(dialog.contains(document.activeElement)).toBe(true);
      }

      // Escape 키로 닫히고 트리거 버튼으로 포커스 복원
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(document.activeElement).toBe(trigger);
    } finally {
      fetchMock.mockRestore();
    }
  });
});

describe('HistoryLogsView & SafeMarkdownView', () => {
  it('실행 기록 필터링, 안전한 Markdown 렌더링(날것 기호 제거), 워크스페이스 이동을 수행한다', async () => {
    const user = userEvent.setup();
    const onSelectJobInWorkspace = vi.fn();
    const debateJob = makeDebateJob();
    const splitJob: JobRecord = {
      ...debateJob,
      id: 'job-split-2',
      mode: 'split',
      goal: 'B2B 마케팅 로드맵 정리',
      finalOutput: '## 마케팅 요약\n\n- 채널 A\n- 채널 B',
    };
    const events: GridEvent[] = [
      {
        id: 1,
        ts: Date.parse('2026-12-20T12:00:01.000Z'),
        level: 'info',
        slotId: 1,
        jobId: 'job-debate-1',
        taskId: 'D1',
        type: 'task:sent',
        message: '슬롯 1 시작',
      },
      {
        id: 2,
        ts: Date.parse('2026-12-20T12:00:02.000Z'),
        level: 'error',
        slotId: 2,
        jobId: 'job-debate-1',
        taskId: 'D2',
        type: 'task:fail',
        message: '슬롯 2 타임아웃',
      },
    ];

    render(
      <HistoryLogsView
        jobs={[debateJob, splitJob]}
        events={events}
        slots={makeSlots()}
        sites={makeSites()}
        onSelectJobInWorkspace={onSelectJobInWorkspace}
      />
    );

    // 최종 통합본이 날것의 '###'나 '>' 대신 구조화된 HTML(heading/table/blockquote)로 렌더링됨
    const md = screen.getByTestId('history-final-markdown');
    expect(within(md).getByRole('heading', { name: '판정표 (라운드 1)' })).toBeInTheDocument();
    expect(within(md).getByRole('table')).toBeInTheDocument();
    expect(md.textContent).not.toContain('###');
    expect(md.textContent).not.toContain('> 핵심');

    // 모드 필터 + 검색으로 '자동 분배' 작업만 필터링
    await user.selectOptions(screen.getByLabelText('모드 필터'), 'split');
    expect(screen.getByText('오케스트레이션 실행 기록 (1)')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /B2B 마케팅 로드맵 정리/ }));

    // 워크스페이스에서 열기 버튼 동작
    await user.click(screen.getByRole('button', { name: '워크스페이스에서 열기' }));
    expect(onSelectJobInWorkspace).toHaveBeenCalledWith('job-split-2');

    // 이벤트 로그 레벨 필터
    await user.selectOptions(screen.getByLabelText('로그 레벨 필터'), 'error');
    expect(screen.getByText('슬롯 2 타임아웃')).toBeInTheDocument();
    expect(screen.queryByText('슬롯 1 시작')).not.toBeInTheDocument();
  });

  it('SafeMarkdownView는 ##/###로 시작하는 문서도 헤딩 단계를 건너뛰지 않고 baseHeadingLevel부터 렌더링한다', () => {
    render(<SafeMarkdownView content={'## 1단계 제목\n\n### 2단계 제목'} baseHeadingLevel={3} />);
    const h3 = screen.getByRole('heading', { level: 3, name: '1단계 제목' });
    const h4 = screen.getByRole('heading', { level: 4, name: '2단계 제목' });
    expect(h3).toBeInTheDocument();
    expect(h4).toBeInTheDocument();
  });
});

describe('MultiBrowserGrid (9창 멀티 브라우저)', () => {
  it('9개 독립 브라우저 창을 렌더링하고 주소 이동·뒤로/앞으로/홈 히스토리, 위험 URL 차단, 브라우저 변경, 단일 창 확대(Escape 복귀), 9창 동시 이동을 처리한다', async () => {
    const user = userEvent.setup();
    const onQuickUpdateSlot = vi.fn().mockResolvedValue(undefined);
    const onChangeLayout = vi.fn();
    const onOpenBrowserScanner = vi.fn();
    const onLaunchAllPC = vi.fn().mockResolvedValue(undefined);
    const slots = makeSlots();

    const multiBrowsers: DetectedBrowser[] = [
      ...SAMPLE_BROWSERS,
      {
        id: 'msedge',
        name: 'Microsoft Edge',
        engine: 'chromium',
        cdp: true,
        exePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        version: '136.0.0.0',
        installed: true,
        source: 'registry',
      },
    ];

    render(
      <MultiBrowserGrid
        slots={slots}
        runtimes={makeRuntimes(slots)}
        sites={makeSites()}
        browsers={multiBrowsers}
        layout="3x3"
        onChangeLayout={onChangeLayout}
        onQuickUpdateSlot={onQuickUpdateSlot}
        onEditSlot={vi.fn()}
        onOpenLoginModal={vi.fn()}
        onDownloadSlotBatch={vi.fn().mockResolvedValue(undefined)}
        onLaunchAllPC={onLaunchAllPC}
        onOpenBrowserScanner={onOpenBrowserScanner}
      />
    );

    // 9개 브라우저 창 모두 렌더링
    for (let id = 1; id <= 9; id++) {
      expect(screen.getByTestId(`browser-pane-${id}`)).toBeInTheDocument();
    }

    // 창 #1 주소창에 도메인 입력 -> https://example.com 으로 이동 및 뒤로/앞으로/홈 동작
    const addr1 = screen.getByTestId('browser-pane-1-address') as HTMLInputElement;
    expect(addr1.value).toBe('https://chatgpt.com/');
    await user.clear(addr1);
    await user.type(addr1, 'example.com{Enter}');
    expect(addr1.value).toBe('https://example.com');

    const pane1 = screen.getByTestId('browser-pane-1');
    const backBtn = within(pane1).getByRole('button', { name: '창 1 뒤로' });
    const fwdBtn = within(pane1).getByRole('button', { name: '창 1 앞으로' });
    expect(backBtn).not.toBeDisabled();
    await user.click(backBtn);
    expect(addr1.value).toBe('https://chatgpt.com/');
    await user.click(fwdBtn);
    expect(addr1.value).toBe('https://example.com');

    // 위험 스킴(javascript:) 입력 시 차단되고 경고 표시
    await user.clear(addr1);
    await user.type(addr1, 'javascript:alert(1){Enter}');
    expect(within(pane1).getByRole('alert')).toHaveTextContent('http');

    // 창 #1 PC 브라우저 선택기 변경 시 onQuickUpdateSlot 호출
    const browserSelect = screen.getByTestId('browser-pane-1-browser-select');
    await user.selectOptions(browserSelect, 'msedge');
    expect(onQuickUpdateSlot).toHaveBeenCalledWith(1, { browserId: 'msedge' });

    // 단일 창 확대 -> 다른 창 숨김 -> Escape 키로 9창 복귀
    await user.click(within(pane1).getByRole('button', { name: '창 1 크게 보기' }));
    expect(screen.getByTestId('browser-pane-1')).toBeInTheDocument();
    expect(screen.queryByTestId('browser-pane-2')).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.getByTestId('browser-pane-2')).toBeInTheDocument();

    // 기본 모드는 'AI 대화창 동시 전송': Dry-Run 토글 및 긴급 중지 버튼 검증
    const dryRunToggle = screen.getByTestId('dry-run-toggle') as HTMLInputElement;
    expect(dryRunToggle.checked).toBe(false);
    await user.click(dryRunToggle);
    expect(dryRunToggle.checked).toBe(true);
    expect(screen.getByTestId('ai-broadcast-prompt-submit')).toHaveTextContent('Dry-Run');

    // 입력창 수동 지정(보정) 모드 진입 후 취소
    await user.click(within(pane1).getByRole('button', { name: '창 1 입력창 수동 지정' }));
    expect(within(pane1).getByText(/대화 입력창을 클릭해 지정하세요/)).toBeInTheDocument();
    await user.click(within(pane1).getByRole('button', { name: '취소' }));
    expect(within(pane1).queryByText(/대화 입력창을 클릭해 지정하세요/)).not.toBeInTheDocument();

    // 긴급 중지 버튼 동작
    await user.click(screen.getByTestId('emergency-stop-btn'));
    expect(screen.getByTestId('ai-broadcast-summary')).toHaveTextContent('긴급 중지');

    // '9창 웹 주소 · 검색 이동' 탭으로 전환 후 9창 동시 이동 브로드캐스트
    await user.click(screen.getByRole('tab', { name: '9창 웹 주소 · 검색 이동' }));
    const broadcastInput = screen.getByLabelText('9창 동시 이동 주소 또는 검색어');
    await user.type(broadcastInput, 'https://openai.com{Enter}');
    expect((screen.getByTestId('browser-pane-2-address') as HTMLInputElement).value).toBe('https://openai.com');
  });
});

