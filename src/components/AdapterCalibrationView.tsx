import React, { useEffect, useState } from 'react';
import { Check, Crosshair, RotateCcw, Save } from 'lucide-react';
import type { SiteAdapterConfig } from '../core/types';
import { generateRobustSelector, type DomElementDescriptor } from '../core/selectorGen';
import { isSafeHttpUrl } from '../core/roles';

interface AdapterCalibrationViewProps {
  sites: Record<string, SiteAdapterConfig>;
  initialSiteId?: string;
  onSaveSite: (siteId: string, patch: Partial<SiteAdapterConfig>) => Promise<void>;
}

type CalibrateStep = 'input' | 'send' | 'response' | 'stop';

const STEP_LABELS: Record<CalibrateStep, string> = {
  input: '1단계: 입력창 클릭',
  send: '2단계: 전송 버튼 클릭',
  response: '3단계: 응답 말풍선 클릭',
  stop: '4단계: 중지 버튼 클릭 (선택)',
};

const MOCK_FIXTURES: Array<{
  id: 'textarea' | 'contenteditable' | 'streaming';
  name: string;
  desc: string;
  elements: Record<CalibrateStep, DomElementDescriptor>;
}> = [
  {
    id: 'textarea',
    name: '픽스처 1 · Textarea + 전송 버튼',
    desc: '표준 textarea 입력과 명시적 data-testid 전송 버튼 구조',
    elements: {
      input: { tagName: 'textarea', dataTestId: 'chat-prompt-textarea', id: 'prompt-box', ariaLabel: '메시지 입력' },
      send: { tagName: 'button', dataTestId: 'send-message-btn', ariaLabel: '메시지 전송' },
      response: { tagName: 'article', dataTestId: 'assistant-message', classList: ['assistant-bubble', 'css-9a8f2c'] },
      stop: { tagName: 'button', dataTestId: 'stop-generating-btn', ariaLabel: '응답 중지' },
    },
  },
  {
    id: 'contenteditable',
    name: '픽스처 2 · ContentEditable + Enter',
    desc: 'ProseMirror 계열 contenteditable(role=textbox) 및 해시 클래스 제외 검증',
    elements: {
      input: { tagName: 'div', role: 'textbox', accessibleName: '프롬프트 입력창', id: 'pm-192837', classList: ['ProseMirror', 'css-1ab23c'] },
      send: { tagName: 'button', ariaLabel: '프롬프트 보내기', id: 'btn-88412' },
      response: { tagName: 'div', classList: ['markdown-response-body', 'sc-88912a', 'flex'] },
      stop: { tagName: 'button', ariaLabel: '생성 중단' },
    },
  },
  {
    id: 'streaming',
    name: '픽스처 3 · 스트리밍 지연 + 중지 버튼',
    desc: 'S2(중지 버튼 소멸) + S4(텍스트 안정) 복합 완료 판정 테스트용 DOM',
    elements: {
      input: { tagName: 'textarea', id: 'composer-input', ariaLabel: '질문 입력' },
      send: { tagName: 'button', role: 'button', accessibleName: '전송', classList: ['submit-trigger'] },
      response: { tagName: 'section', structuralPath: ['main', 'div.chat-thread', 'article.turn', 'section.assistant-output'] },
      stop: { tagName: 'button', id: 'stream-stop-button', ariaLabel: '스트리밍 중지' },
    },
  },
];

export const AdapterCalibrationView: React.FC<AdapterCalibrationViewProps> = ({
  sites,
  initialSiteId,
  onSaveSite,
}) => {
  const siteList = Object.values(sites);
  const [selectedId, setSelectedId] = useState<string>(initialSiteId || siteList[0]?.id || 'chatgpt');
  const current = sites[selectedId] ?? siteList[0];

  const [url, setUrl] = useState(current.url);
  const [newlineMode, setNewlineMode] = useState<'insertText' | 'shiftEnter'>(current.newlineMode);
  const [maxInputChars, setMaxInputChars] = useState(current.maxInputChars);
  const [stableMs, setStableMs] = useState(current.stableMs);
  const [selectors, setSelectors] = useState(current.selectors);
  const [fixtureId, setFixtureId] = useState<'textarea' | 'contenteditable' | 'streaming'>('textarea');
  const [activeStep, setActiveStep] = useState<CalibrateStep>('input');
  const [lastPickInfo, setLastPickInfo] = useState<{
    step: CalibrateStep;
    selector: string;
    strategy: string;
    confidence: number;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (initialSiteId && sites[initialSiteId]) {
      setSelectedId(initialSiteId);
    }
  }, [initialSiteId, sites]);

  useEffect(() => {
    const s = sites[selectedId];
    if (!s) return;
    setUrl(s.url);
    setNewlineMode(s.newlineMode);
    setMaxInputChars(s.maxInputChars);
    setStableMs(s.stableMs);
    setSelectors(s.selectors);
    setSaveError(null);
    setSavedToast(null);
  }, [selectedId, sites]);

  const fixture = MOCK_FIXTURES.find((f) => f.id === fixtureId)!;

  const handleMockElementClick = (targetStep: CalibrateStep) => {
    const desc = fixture.elements[targetStep];
    const generated = generateRobustSelector(desc);
    setSelectors((prev) => ({ ...prev, [activeStep]: generated.selector }));
    setLastPickInfo({
      step: activeStep,
      selector: generated.selector,
      strategy: generated.strategy,
      confidence: generated.confidence,
    });
    const order: CalibrateStep[] = ['input', 'send', 'response', 'stop'];
    const nextIdx = order.indexOf(activeStep) + 1;
    if (nextIdx < order.length) {
      setActiveStep(order[nextIdx]);
    }
  };

  const handleSave = async () => {
    setSavedToast(null);
    setSaveError(null);
    if (!isSafeHttpUrl(url)) {
      setSaveError('사이트 URL은 유효한 http:// 또는 https:// 주소여야 합니다.');
      return;
    }
    if (!Number.isInteger(maxInputChars) || maxInputChars < 500 || maxInputChars > 200000) {
      setSaveError('최대 입력 문자 수(maxInputChars)는 500~200,000 사이의 정수여야 합니다.');
      return;
    }
    if (!Number.isInteger(stableMs) || stableMs < 500 || stableMs > 30000) {
      setSaveError('텍스트 안정 기준(stableMs)은 500~30,000 사이의 정수여야 합니다.');
      return;
    }
    setSaving(true);
    try {
      await onSaveSite(selectedId, {
        url: url.trim(),
        newlineMode,
        maxInputChars,
        stableMs,
        selectors,
        calibratedAt: selectors.input ? new Date().toISOString() : null,
        browserVersion: null,
      });
      setSavedToast(`config/sites/${selectedId}.json에 보정 결과가 저장되었습니다.`);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : '어댑터 설정 저장에 실패했습니다.');
    } finally {
      setSaving(false);
    }
  };

  const handleClearSelectors = () => {
    setSelectors({ input: '', send: '', stop: '', response: '', loginButton: '' });
    setActiveStep('input');
    setLastPickInfo(null);
  };

  return (
    <div className="space-y-5">
      {/* 사이트 선택 탭 */}
      <div className="flex flex-wrap gap-1.5 rounded-lg border border-slate-200 bg-white p-2 dark:border-slate-800 dark:bg-slate-900">
        {siteList.map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={() => setSelectedId(s.id)}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              selectedId === s.id
                ? 'bg-blue-600 text-white'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            {s.name}
            {s.selectors.input ? ' (보정됨)' : ''}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* 좌측: 사이트 JSON 설정 폼 */}
        <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 xl:col-span-6">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {current.name} 어댑터 (config/sites/{current.id}.json)
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                실사이트 셀렉터는 코드에 하드코딩하지 않고 보정 모드 결과를 JSON에 저장합니다.
              </p>
            </div>
            <button
              type="button"
              onClick={handleClearSelectors}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              셀렉터 초기화
            </button>
          </div>

          <div className="mt-4 space-y-3.5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="site-url-input" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  사이트 URL
                </label>
                <input
                  id="site-url-input"
                  type="url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label htmlFor="site-newline-select" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  개행 주입 방식 (newlineMode)
                </label>
                <select
                  id="site-newline-select"
                  value={newlineMode}
                  onChange={(e) => setNewlineMode(e.target.value as 'insertText' | 'shiftEnter')}
                  className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  <option value="insertText">insertText (기본 · textarea/ProseMirror 공용)</option>
                  <option value="shiftEnter">줄 단위 insertText + Shift+Enter 폴백</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="site-max-chars" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  최대 입력 문자 (maxInputChars)
                </label>
                <input
                  id="site-max-chars"
                  type="number"
                  min={500}
                  max={200000}
                  value={maxInputChars}
                  onChange={(e) => setMaxInputChars(Number(e.target.value))}
                  className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label htmlFor="site-stable-ms" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  S4 텍스트 안정 기준 (stableMs)
                </label>
                <input
                  id="site-stable-ms"
                  type="number"
                  min={500}
                  max={30000}
                  value={stableMs}
                  onChange={(e) => setStableMs(Number(e.target.value))}
                  className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
            </div>

            <div className="space-y-2.5 border-t border-slate-100 pt-3 dark:border-slate-800">
              {(
                [
                  { key: 'input', label: '입력창 셀렉터 (필수 · 1개 매치)' },
                  { key: 'send', label: '전송 버튼 셀렉터 (1개 매치)' },
                  { key: 'response', label: '응답 말풍선 셀렉터 (1개 이상 매치)' },
                  { key: 'stop', label: '중지 버튼 셀렉터 (선택 · S2 신호)' },
                  { key: 'loginButton', label: '로그인 버튼 셀렉터 (선택 · 상태 감지)' },
                ] as const
              ).map((field) => (
                <div key={field.key}>
                  <label
                    htmlFor={`selector-${field.key}`}
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    {field.label}
                  </label>
                  <input
                    id={`selector-${field.key}`}
                    type="text"
                    value={selectors[field.key]}
                    onChange={(e) => setSelectors((prev) => ({ ...prev, [field.key]: e.target.value }))}
                    placeholder="우측 보정 모드에서 요소를 클릭해 자동 생성하거나 직접 입력"
                    className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
              ))}
            </div>

            {saveError && (
              <div
                role="alert"
                className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/60 dark:text-red-300"
              >
                {saveError}
              </div>
            )}

            {savedToast && (
              <div className="flex items-center gap-1.5 rounded-md border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300">
                <Check className="h-3.5 w-3.5 shrink-0" />
                {savedToast}
              </div>
            )}

            <div className="flex items-center justify-between pt-2">
              <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                {current.calibratedAt ? `최근 보정: ${new Date(current.calibratedAt).toLocaleString('ko-KR')}` : '미보정 상태'}
              </span>
              <button
                type="button"
                onClick={handleSave}
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                {saving ? '저장 중...' : '어댑터 JSON 저장'}
              </button>
            </div>
          </div>
        </section>

        {/* 우측: 대화형 보정 모드 & Mock Chat 3종 시뮬레이터 */}
        <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 xl:col-span-6">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                인터랙티브 보정 모드 · Mock 사이트 3종
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                단계 선택 후 아래 채팅 화면의 요소를 클릭하면 우선순위 규칙(data-testid &gt; id &gt; aria-label &gt; role &gt; 안정 클래스)으로 셀렉터를 자동 생성합니다.
              </p>
            </div>
          </div>

          {/* Mock 픽스처 선택 */}
          <div className="mt-3 flex flex-wrap gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800">
            {MOCK_FIXTURES.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFixtureId(f.id)}
                className={`flex-1 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  fixtureId === f.id
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                }`}
              >
                {f.name.split(' · ')[0]}
              </button>
            ))}
          </div>
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">{fixture.desc}</p>

          {/* 보정 단계 버튼 */}
          <div className="mt-3 grid grid-cols-2 gap-1.5 sm:grid-cols-4">
            {(['input', 'send', 'response', 'stop'] as const).map((step) => (
              <button
                key={step}
                type="button"
                onClick={() => setActiveStep(step)}
                className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  activeStep === step
                    ? 'border-blue-600 bg-blue-600 text-white'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300'
                }`}
              >
                {STEP_LABELS[step].split(': ')[1]}
              </button>
            ))}
          </div>

          {/* 모의 AI 채팅 DOM 캔버스 */}
          <div className="mt-4 rounded-lg border border-slate-300 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-950">
            <div className="flex items-center justify-between border-b border-slate-200 pb-2 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
              <span className="inline-flex items-center gap-1.5 font-medium text-blue-600 dark:text-blue-400">
                <Crosshair className="h-3.5 w-3.5" />
                현재 보정 대상: {STEP_LABELS[activeStep]}
              </span>
              <span className="font-mono text-[11px]">{fixture.name}</span>
            </div>

            <div className="mt-4 space-y-3">
              <div className="ml-auto max-w-[80%] rounded-lg bg-slate-200/80 px-3 py-2 text-xs text-slate-800 dark:bg-slate-800 dark:text-slate-200">
                테스트 질문: MultiWeb Grid 9 응답 추출 검증용 코드블록을 출력해줘.
              </div>

              <button
                type="button"
                onClick={() => handleMockElementClick('response')}
                className="block w-full rounded-lg border border-dashed border-slate-300 bg-white p-3 text-left text-xs text-slate-700 hover:border-blue-500 hover:ring-2 hover:ring-blue-500/20 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <div className="font-semibold text-slate-900 dark:text-slate-100">
                  [클릭 가능 · 응답 말풍선 요소]
                </div>
                <p className="mt-1 leading-relaxed">
                  여기는 AI 응답 영역입니다. 클릭하면 Turndown HTML→Markdown 변환 및 종결 마커 판정용 셀렉터를 자동 추출합니다.
                </p>
              </button>

              <div className="flex items-center justify-end">
                <button
                  type="button"
                  onClick={() => handleMockElementClick('stop')}
                  className="rounded-md border border-dashed border-amber-400 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-800 hover:border-blue-500 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
                >
                  [클릭 가능 · 응답 중지 버튼 (S2)]
                </button>
              </div>

              <div className="flex items-stretch gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => handleMockElementClick('input')}
                  className="flex-1 rounded-md border border-dashed border-slate-300 bg-white px-3 py-2.5 text-left text-xs text-slate-500 hover:border-blue-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400"
                >
                  [클릭 가능 · 프롬프트 입력창 ({fixture.elements.input.tagName})]
                </button>
                <button
                  type="button"
                  onClick={() => handleMockElementClick('send')}
                  className="rounded-md border border-dashed border-blue-500 bg-blue-600/10 px-4 py-2 text-xs font-semibold text-blue-700 hover:bg-blue-600/20 dark:text-blue-300 whitespace-nowrap"
                >
                  전송 버튼
                </button>
              </div>
            </div>
          </div>

          {lastPickInfo && (
            <div className="mt-3 rounded-md border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-800 dark:bg-slate-950">
              <div className="flex items-center justify-between font-medium text-slate-900 dark:text-slate-100">
                <span>생성된 셀렉터 ({lastPickInfo.step})</span>
                <span className="font-mono text-emerald-600 dark:text-emerald-400 tabular-nums">
                  전략: {lastPickInfo.strategy} · 신뢰도 {Math.round(lastPickInfo.confidence * 100)}%
                </span>
              </div>
              <code className="mt-1.5 block font-mono text-xs text-blue-600 dark:text-blue-400">
                {lastPickInfo.selector}
              </code>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
