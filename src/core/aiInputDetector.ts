/**
 * MultiWeb Grid 9 — AI 대화 입력창 · 전송 버튼 · 캡챠/로그인 상태 정밀 감지기
 * (freefall / opensky 화면·DOM 타겟팅 + Dry-Run + 안전 중단 아키텍처 반영)
 *
 * - ChatGPT / Claude / Gemini / Perplexity / DeepSeek / Grok / Copilot / Mistral
 *   및 한국 검색포털(다음·네이버)별 전용 셀렉터 + Deep Shadow DOM 탐색 + 다중 점수화
 * - CAPTCHA(Cloudflare Turnstile / reCAPTCHA / hCaptcha) 및 로그인 벽 구조화 감지
 * - 웹뷰(Electron <webview>.executeJavaScript)와 서버 Chromium(CDP Runtime.evaluate) 공용 스크립트 생성
 */

export type PanePageState = 'ready_input' | 'captcha' | 'login_required' | 'browsing';

export interface NormalizedRect {
  nx: number;
  ny: number;
  nw: number;
  nh: number;
}

export interface DetectedInputTarget {
  found: boolean;
  siteKey: string;
  selector: string | null;
  tag: string | null;
  placeholder: string | null;
  isContentEditable: boolean;
  rect: NormalizedRect | null;
  sendButtonFound: boolean;
  sendButtonSelector: string | null;
  confidence: number;
}

export interface PageInspectionResult {
  pageState: PanePageState;
  challengeReason: string | null;
  input: DetectedInputTarget;
}

export interface AiSiteInputProfile {
  siteKey: string;
  hostPatterns: string[];
  inputSelectors: string[];
  sendButtonSelectors: string[];
}

export const AI_SITE_INPUT_PROFILES: AiSiteInputProfile[] = [
  {
    siteKey: 'chatgpt',
    hostPatterns: ['chatgpt.com', 'chat.openai.com'],
    inputSelectors: [
      '#prompt-textarea',
      'div.ProseMirror[id="prompt-textarea"]',
      'div[contenteditable="true"][data-id="root"]',
      'form div[contenteditable="true"]',
      'textarea[data-testid="prompt-textarea"]',
    ],
    sendButtonSelectors: [
      'button[data-testid="send-button"]',
      'button[aria-label*="Send" i]',
      'button[aria-label*="프롬프트 보내기"]',
      'button[aria-label*="전송"]',
      'form button[type="submit"]',
    ],
  },
  {
    siteKey: 'claude',
    hostPatterns: ['claude.ai'],
    inputSelectors: [
      'div.ProseMirror[contenteditable="true"]',
      'fieldset div[contenteditable="true"]',
      'div[contenteditable="true"][role="textbox"]',
      'textarea[placeholder]',
    ],
    sendButtonSelectors: [
      'button[aria-label*="Send Message" i]',
      'button[aria-label*="Send" i]',
      'button[aria-label*="메시지 보내기"]',
      'button[aria-label*="전송"]',
    ],
  },
  {
    siteKey: 'gemini',
    hostPatterns: ['gemini.google.com'],
    inputSelectors: [
      'rich-textarea div.ql-editor[contenteditable="true"]',
      'rich-textarea [contenteditable="true"]',
      'div.ql-editor[role="textbox"]',
      'div[role="textbox"][aria-label*="프롬프트"]',
      'div[role="textbox"][aria-label*="prompt" i]',
      'div[contenteditable="true"][role="textbox"]',
    ],
    sendButtonSelectors: [
      'button.send-button',
      'button[aria-label*="메시지 보내기"]',
      'button[aria-label*="보내기"]',
      'button[aria-label*="Send message" i]',
      'button[aria-label*="Submit" i]',
    ],
  },
  {
    siteKey: 'perplexity',
    hostPatterns: ['perplexity.ai'],
    inputSelectors: [
      '#ask-input',
      'div[id="ask-input"][contenteditable="true"]',
      'textarea[placeholder*="Ask" i]',
      'textarea[placeholder*="무엇이든"]',
      'div[contenteditable="true"][role="textbox"]',
      'textarea',
    ],
    sendButtonSelectors: [
      'button[aria-label*="Submit" i]',
      'button[aria-label*="제출"]',
      'button[aria-label*="전송"]',
      'button[data-testid="submit-button"]',
    ],
  },
  {
    siteKey: 'deepseek',
    hostPatterns: ['chat.deepseek.com', 'deepseek.com'],
    inputSelectors: [
      'textarea#chat-input',
      'textarea[placeholder*="DeepSeek" i]',
      'textarea[placeholder*="메시지"]',
      'textarea',
    ],
    sendButtonSelectors: [
      'div[role="button"][aria-disabled="false"]',
      'button[aria-label*="Send" i]',
      'button[type="submit"]',
    ],
  },
  {
    siteKey: 'grok',
    hostPatterns: ['grok.com', 'x.com'],
    inputSelectors: [
      'textarea[aria-label*="Grok" i]',
      'div.ProseMirror[contenteditable="true"]',
      'form textarea',
      'div[contenteditable="true"][role="textbox"]',
    ],
    sendButtonSelectors: [
      'button[aria-label*="Submit" i]',
      'button[aria-label*="Send" i]',
      'button[type="submit"]',
    ],
  },
  {
    siteKey: 'copilot',
    hostPatterns: ['copilot.microsoft.com', 'copilot.com'],
    inputSelectors: [
      'textarea#userInput',
      'textarea[data-testid="composer-input"]',
      'textarea[placeholder*="Copilot" i]',
      'textarea[placeholder*="메시지"]',
      'div[contenteditable="true"][role="textbox"]',
    ],
    sendButtonSelectors: [
      'button[data-testid="submit-button"]',
      'button[aria-label*="Submit" i]',
      'button[aria-label*="전송"]',
      'button[aria-label*="제출"]',
    ],
  },
  {
    siteKey: 'mistral',
    hostPatterns: ['chat.mistral.ai'],
    inputSelectors: [
      'div.ProseMirror[contenteditable="true"]',
      'textarea[placeholder*="Ask" i]',
      'textarea[placeholder*="Mistral" i]',
      'form textarea',
    ],
    sendButtonSelectors: [
      'button[type="submit"]',
      'button[aria-label*="Send" i]',
    ],
  },
  {
    siteKey: 'daum',
    hostPatterns: ['search.daum.net', 'daum.net'],
    inputSelectors: ['input#q', 'input[name="q"]', 'input[type="search"]'],
    sendButtonSelectors: ['button#daumBtnSearch', 'button[type="submit"]'],
  },
  {
    siteKey: 'naver',
    hostPatterns: ['search.naver.com', 'naver.com'],
    inputSelectors: ['input#nx_query', 'input#query', 'input[name="query"]', 'input[type="search"]'],
    sendButtonSelectors: ['button.bt_search', 'button#search-btn', 'button[type="submit"]'],
  },
];

/** URL 호스트명에 맞는 AI 사이트 프로파일을 반환한다. */
export function resolveSiteInputProfile(rawUrl: string): AiSiteInputProfile | null {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
    for (const profile of AI_SITE_INPUT_PROFILES) {
      if (profile.hostPatterns.some((p) => host === p || host.endsWith(`.${p}`))) {
        return profile;
      }
    }
    return null;
  } catch {
    return null;
  }
}

/** 제목·URL·본문 텍스트 기반으로 CAPTCHA / 봇 검증 / 로그인 벽을 판별하는 순수 분류기 */
export function classifyPageChallenge(input: {
  url: string;
  title: string;
  bodyTextSample: string;
  hasTurnstileFrame: boolean;
  hasRecaptchaFrame: boolean;
  hasChatInput: boolean;
}): { pageState: PanePageState; challengeReason: string | null } {
  const urlLower = (input.url || '').toLowerCase();
  const titleLower = (input.title || '').toLowerCase();
  const bodyLower = (input.bodyTextSample || '').toLowerCase().slice(0, 2000);

  const isCloudflareTitle =
    titleLower.includes('just a moment') ||
    titleLower.includes('잠시만 기다리십시오') ||
    titleLower.includes('attention required') ||
    titleLower.includes('checking your browser');

  const isCaptchaBody =
    bodyLower.includes('사람인지 확인') ||
    bodyLower.includes('verify you are human') ||
    bodyLower.includes('로봇이 아닙니다') ||
    bodyLower.includes('마지막 한 단계') ||
    bodyLower.includes('cf-turnstile') ||
    bodyLower.includes('unusual traffic from your computer');

  const isCaptchaUrl =
    urlLower.includes('/sorry/index') ||
    urlLower.includes('challenges.cloudflare.com') ||
    urlLower.includes('cdn-cgi/challenge-platform');

  if (
    isCloudflareTitle ||
    isCaptchaUrl ||
    (!input.hasChatInput && (input.hasTurnstileFrame || input.hasRecaptchaFrame || isCaptchaBody))
  ) {
    return {
      pageState: 'captcha',
      challengeReason:
        input.hasTurnstileFrame || isCloudflareTitle
          ? 'Cloudflare 사람 확인(캡챠)이 표시되었습니다. 클라우드 서버 IP에서는 통과가 제한되므로 내 PC 브라우저나 Windows 설치 파일(.exe)에서 열면 캡챠 없이 이용할 수 있습니다.'
          : '자동화 방지(캡챠) 화면이 감지되었습니다. 내 PC 브라우저 또는 Windows 설치 파일(.exe)에서 열어주세요.',
    };
  }

  if (input.hasChatInput) {
    return { pageState: 'ready_input', challengeReason: null };
  }

  const isLoginUrl =
    urlLower.includes('/login') ||
    urlLower.includes('/signin') ||
    urlLower.includes('/sign-in') ||
    urlLower.includes('/sign_in') ||
    urlLower.includes('/auth/') ||
    urlLower.includes('accounts.google.com') ||
    urlLower.includes('login.microsoftonline.com');
  const isLoginTitle =
    titleLower.includes('로그인') ||
    titleLower.includes('sign in') ||
    titleLower.includes('log in');

  if (isLoginUrl || isLoginTitle) {
    return {
      pageState: 'login_required',
      challengeReason: '이 AI 서비스는 로그인 후 대화창이 열립니다.',
    };
  }

  return { pageState: 'browsing', challengeReason: null };
}

/**
 * 브라우저 내부(CDP Runtime.evaluate 또는 Electron <webview>.executeJavaScript)에서 실행되는
 * Deep Shadow DOM 지원 입력창 감지 + 캡챠 판별 스크립트를 생성한다.
 */
export function buildInspectPageScript(
  customHint?: { selector?: string | null; nx?: number; ny?: number } | null
): string {
  const profilesJson = JSON.stringify(AI_SITE_INPUT_PROFILES);
  const hintJson = JSON.stringify(customHint ?? null);

  return `(() => {
    const PROFILES = ${profilesJson};
    const HINT = ${hintJson};
    const vw = Math.max(window.innerWidth || 1, 1);
    const vh = Math.max(window.innerHeight || 1, 1);

    const queryAllDeep = (selector, root = document) => {
      const results = [];
      const visited = new Set();
      const walk = (node) => {
        if (!node || visited.has(node)) return;
        visited.add(node);
        try {
          if (node.querySelectorAll) {
            const found = node.querySelectorAll(selector);
            for (const el of found) results.push(el);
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

    const AUTH_INPUT_RE = /email|e-mail|phone|tel|mobile|user.?name|login|sign.?in|pass|otp|verify.?code|이메일|전화|휴대폰|아이디|비밀번호|인증번호/i;
    const isAuthInput = (el) => {
      if (!el || (el.tagName || '').toUpperCase() !== 'INPUT') return false;
      const t = (el.type || 'text').toLowerCase();
      if (t === 'email' || t === 'tel' || t === 'password') return true;
      const sig = [
        el.getAttribute('name') || '',
        el.getAttribute('id') || '',
        el.getAttribute('autocomplete') || '',
        el.getAttribute('placeholder') || '',
        el.getAttribute('aria-label') || '',
      ].join(' ');
      return AUTH_INPUT_RE.test(sig);
    };

    const isEditable = (el) => {
      if (!el || el === document.body || el === document.documentElement) return false;
      const tag = (el.tagName || '').toUpperCase();
      if (tag === 'TEXTAREA') return !el.disabled && !el.readOnly;
      if (tag === 'INPUT') {
        const t = (el.type || 'text').toLowerCase();
        const nonText = new Set(['button','submit','reset','checkbox','radio','file','hidden','image','range','color','password','email','tel']);
        return !nonText.has(t) && !isAuthInput(el) && !el.disabled && !el.readOnly;
      }
      if (el.isContentEditable) return true;
      const role = (el.getAttribute && el.getAttribute('role')) || '';
      return role === 'textbox' || role === 'searchbox' || role === 'combobox';
    };

    const isVisible = (el) => {
      try {
        const s = window.getComputedStyle(el);
        if (!s || s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
        const r = el.getBoundingClientRect();
        return r.width >= 48 && r.height >= 16 && r.bottom > 0 && r.top < vh * 1.4;
      } catch {
        return false;
      }
    };

    const host = (location.hostname || '').toLowerCase().replace(/^www\\./, '');
    const profile = PROFILES.find((p) => p.hostPatterns.some((hp) => host === hp || host.endsWith('.' + hp))) || null;

    let bestEl = null;
    let bestSelector = null;
    let bestConfidence = 0;

    // 0. 사용자 수동 지정 좌표/셀렉터 최우선
    if (HINT && HINT.selector) {
      const list = queryAllDeep(HINT.selector);
      const hit = list.find((el) => isEditable(el) && isVisible(el));
      if (hit) {
        bestEl = hit;
        bestSelector = HINT.selector;
        bestConfidence = 1.0;
      }
    }
    if (!bestEl && HINT && typeof HINT.nx === 'number' && typeof HINT.ny === 'number') {
      const elAt = document.elementFromPoint(Math.round(HINT.nx * vw), Math.round(HINT.ny * vh));
      let cur = elAt;
      for (let depth = 0; depth < 6 && cur; depth++) {
        if (isEditable(cur) && isVisible(cur)) {
          bestEl = cur;
          bestSelector = '@calibrated';
          bestConfidence = 0.98;
          break;
        }
        cur = cur.parentElement;
      }
    }

    // 1. 사이트별 전용 셀렉터 매칭 (Deep Shadow DOM 포함)
    if (!bestEl && profile) {
      for (const sel of profile.inputSelectors) {
        const found = queryAllDeep(sel).filter((el) => isEditable(el) && isVisible(el));
        if (found.length > 0) {
          found.sort((a, b) => {
            const ra = a.getBoundingClientRect();
            const rb = b.getBoundingClientRect();
            return (rb.width * rb.height) - (ra.width * ra.height);
          });
          bestEl = found[0];
          bestSelector = sel;
          bestConfidence = 0.95;
          break;
        }
      }
    }

    // 2. 범용 다중 신호 점수화 (textarea / contenteditable / role=textbox / search input)
    if (!bestEl) {
      const pathLower = (location.pathname || '').toLowerCase();
      const onAuthPath = /\\/(login|signin|sign_in|sign-in|auth|oauth)/.test(pathLower);
      const genericSelectors = onAuthPath
        ? ['textarea', '[contenteditable="true"]', '[role="textbox"]']
        : [
            'textarea',
            '[contenteditable="true"]',
            '[role="textbox"]',
            'input[type="search"]',
            'input[type="text"]',
            'input:not([type])',
          ];
      const scored = [];
      const seen = new Set();
      for (const sel of genericSelectors) {
        for (const el of queryAllDeep(sel)) {
          if (seen.has(el) || !isEditable(el) || !isVisible(el)) continue;
          seen.add(el);
          const r = el.getBoundingClientRect();
          const label = (
            (el.getAttribute('placeholder') || '') + ' ' +
            (el.getAttribute('aria-label') || '') + ' ' +
            (el.getAttribute('data-placeholder') || '')
          ).toLowerCase();
          let score = Math.min(40, (r.width * r.height) / 1000);
          if (el.tagName === 'TEXTAREA' || el.isContentEditable) score += 28;
          if (/ask|message|prompt|chat|물어|질문|프롬프트|메시지|검색|입력/.test(label)) score += 32;
          if (r.width >= vw * 0.35) score += 15;
          scored.push({ el, sel, score });
        }
      }
      scored.sort((a, b) => b.score - a.score);
      if (scored[0]) {
        bestEl = scored[0].el;
        bestSelector = scored[0].sel;
        bestConfidence = Math.min(0.85, Math.max(0.45, scored[0].score / 100));
      }
    }

    // 전송 버튼 탐색
    let sendSelector = null;
    const sendCandidates = [
      ...(profile ? profile.sendButtonSelectors : []),
      'button[data-testid*="send" i]',
      'button[aria-label*="send" i]',
      'button[aria-label*="submit" i]',
      'button[aria-label*="보내기"]',
      'button[aria-label*="전송"]',
      'button[type="submit"]',
    ];
    for (const sel of sendCandidates) {
      const btns = queryAllDeep(sel).filter((el) => {
        try {
          const s = window.getComputedStyle(el);
          const r = el.getBoundingClientRect();
          return s.display !== 'none' && s.visibility !== 'hidden' && r.width >= 14 && r.height >= 14;
        } catch {
          return false;
        }
      });
      if (btns.length > 0) {
        sendSelector = sel;
        break;
      }
    }

    // 캡챠 프레임 감지
    const iframes = queryAllDeep('iframe');
    let hasTurnstileFrame = false;
    let hasRecaptchaFrame = false;
    for (const f of iframes) {
      const src = (f.getAttribute('src') || '').toLowerCase();
      if (src.includes('challenges.cloudflare.com') || src.includes('turnstile')) hasTurnstileFrame = true;
      if (src.includes('recaptcha') || src.includes('hcaptcha')) hasRecaptchaFrame = true;
    }

    let rect = null;
    let placeholder = null;
    let tag = null;
    let isContentEditable = false;
    if (bestEl) {
      const r = bestEl.getBoundingClientRect();
      rect = {
        nx: Math.max(0, Math.min(1, r.left / vw)),
        ny: Math.max(0, Math.min(1, r.top / vh)),
        nw: Math.max(0, Math.min(1, r.width / vw)),
        nh: Math.max(0, Math.min(1, r.height / vh)),
      };
      placeholder =
        bestEl.getAttribute('placeholder') ||
        bestEl.getAttribute('aria-label') ||
        bestEl.getAttribute('data-placeholder') ||
        null;
      tag = bestEl.tagName || null;
      isContentEditable = Boolean(bestEl.isContentEditable);
    }

    return {
      url: location.href,
      title: document.title || '',
      bodyTextSample: (document.body?.innerText || '').slice(0, 1600),
      hasTurnstileFrame,
      hasRecaptchaFrame,
      siteKey: profile ? profile.siteKey : 'generic',
      found: Boolean(bestEl),
      selector: bestSelector,
      tag,
      placeholder,
      isContentEditable,
      rect,
      sendButtonFound: Boolean(sendSelector),
      sendButtonSelector: sendSelector,
      confidence: bestConfidence,
    };
  })()`;
}

/**
 * 감지된 AI 입력창에 안전하게 포커스 + 기존 값 초기화(옵션) + 텍스트 주입 + 전송 버튼 클릭까지
 * 수행하는 브라우저 내부 스크립트를 생성한다. (CDP Input.insertText 및 Electron webview 공용)
 */
export function buildFocusAndPreparePromptScript(options: {
  selector?: string | null;
  nx?: number;
  ny?: number;
  clearFirst?: boolean;
}): string {
  const optsJson = JSON.stringify({
    selector: options.selector ?? null,
    nx: typeof options.nx === 'number' ? options.nx : null,
    ny: typeof options.ny === 'number' ? options.ny : null,
    clearFirst: Boolean(options.clearFirst),
  });
  const profilesJson = JSON.stringify(AI_SITE_INPUT_PROFILES);

  return `(() => {
    const OPTS = ${optsJson};
    const PROFILES = ${profilesJson};
    const vw = Math.max(window.innerWidth || 1, 1);
    const vh = Math.max(window.innerHeight || 1, 1);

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

    const AUTH_INPUT_RE = /email|e-mail|phone|tel|mobile|user.?name|login|sign.?in|pass|otp|verify.?code|이메일|전화|휴대폰|아이디|비밀번호|인증번호/i;
    const isAuthInput = (el) => {
      if (!el || (el.tagName || '').toUpperCase() !== 'INPUT') return false;
      const t = (el.type || 'text').toLowerCase();
      if (t === 'email' || t === 'tel' || t === 'password') return true;
      const sig = [
        el.getAttribute('name') || '',
        el.getAttribute('id') || '',
        el.getAttribute('autocomplete') || '',
        el.getAttribute('placeholder') || '',
        el.getAttribute('aria-label') || '',
      ].join(' ');
      return AUTH_INPUT_RE.test(sig);
    };

    const isEditable = (el) => {
      if (!el || el === document.body || el === document.documentElement) return false;
      const tag = (el.tagName || '').toUpperCase();
      if (tag === 'TEXTAREA') return !el.disabled && !el.readOnly;
      if (tag === 'INPUT') {
        const t = (el.type || 'text').toLowerCase();
        const nonText = new Set(['button','submit','reset','checkbox','radio','file','hidden','image','range','color','password','email','tel']);
        return !nonText.has(t) && !isAuthInput(el) && !el.disabled && !el.readOnly;
      }
      if (el.isContentEditable) return true;
      const role = (el.getAttribute && el.getAttribute('role')) || '';
      return role === 'textbox' || role === 'searchbox' || role === 'combobox';
    };

    const isVisible = (el) => {
      try {
        const s = window.getComputedStyle(el);
        if (!s || s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
        const r = el.getBoundingClientRect();
        return r.width >= 40 && r.height >= 14;
      } catch {
        return false;
      }
    };

    let target = null;
    if (OPTS.selector && OPTS.selector !== '@calibrated') {
      target = queryAllDeep(OPTS.selector).find((el) => isEditable(el) && isVisible(el)) || null;
    }
    if (!target && OPTS.nx !== null && OPTS.ny !== null) {
      let cur = document.elementFromPoint(Math.round(OPTS.nx * vw), Math.round(OPTS.ny * vh));
      for (let d = 0; d < 6 && cur; d++) {
        if (isEditable(cur) && isVisible(cur)) { target = cur; break; }
        cur = cur.parentElement;
      }
    }
    if (!target) {
      const host = (location.hostname || '').toLowerCase().replace(/^www\\./, '');
      const profile = PROFILES.find((p) => p.hostPatterns.some((hp) => host === hp || host.endsWith('.' + hp))) || null;
      const list = [
        ...(profile ? profile.inputSelectors : []),
        'textarea',
        '[contenteditable="true"]',
        '[role="textbox"]',
        'input[type="search"]',
        'input[type="text"]',
        'input:not([type])',
      ];
      for (const sel of list) {
        const hit = queryAllDeep(sel).find((el) => isEditable(el) && isVisible(el));
        if (hit) { target = hit; break; }
      }
    }

    if (!target) {
      return { ok: false, reason: '입력창을 찾지 못했습니다.' };
    }

    try { target.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch {}
    try { target.focus(); } catch {}
    try { target.click(); } catch {}

    if (OPTS.clearFirst) {
      const tag = (target.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA') {
        const proto = tag === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(target, '');
        else target.value = '';
        target.dispatchEvent(new Event('input', { bubbles: true }));
      } else if (target.isContentEditable) {
        const sel = window.getSelection();
        if (sel) {
          const range = document.createRange();
          range.selectNodeContents(target);
          sel.removeAllRanges();
          sel.addRange(range);
          document.execCommand('delete', false);
        }
      }
    }

    const r = target.getBoundingClientRect();
    return {
      ok: true,
      cx: Math.round(r.left + r.width * 0.5),
      cy: Math.round(r.top + r.height * 0.5),
      tag: target.tagName,
      isContentEditable: Boolean(target.isContentEditable),
    };
  })()`;
}

/** Electron <webview> 전용: 입력창에 텍스트를 직접 넣고 필요 시 전송 버튼까지 클릭하는 스크립트 */
export function buildWebviewInjectPromptScript(options: {
  text: string;
  submit: boolean;
  clearFirst?: boolean;
  sendButtonSelector?: string | null;
}): string {
  const payload = JSON.stringify(options);
  const profilesJson = JSON.stringify(AI_SITE_INPUT_PROFILES);

  return `(() => {
    const PAYLOAD = ${payload};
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
    const AUTH_INPUT_RE = /email|e-mail|phone|tel|mobile|user.?name|login|sign.?in|pass|otp|verify.?code|이메일|전화|휴대폰|아이디|비밀번호|인증번호/i;
    const isEditable = (el) => {
      if (!el) return false;
      const tag = (el.tagName || '').toUpperCase();
      if (tag === 'TEXTAREA') return !el.disabled && !el.readOnly;
      if (tag === 'INPUT') {
        const t = (el.type || 'text').toLowerCase();
        if (['button','submit','reset','checkbox','radio','file','hidden','image','password','email','tel'].includes(t)) return false;
        const sig = [
          el.getAttribute('name') || '',
          el.getAttribute('id') || '',
          el.getAttribute('autocomplete') || '',
          el.getAttribute('placeholder') || '',
          el.getAttribute('aria-label') || '',
        ].join(' ');
        return !AUTH_INPUT_RE.test(sig) && !el.disabled && !el.readOnly;
      }
      return Boolean(el.isContentEditable) || el.getAttribute?.('role') === 'textbox';
    };
    const isVisible = (el) => {
      const s = window.getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return s.display !== 'none' && s.visibility !== 'hidden' && r.width >= 40 && r.height >= 14;
    };
    const host = (location.hostname || '').toLowerCase().replace(/^www\\./, '');
    const profile = PROFILES.find((p) => p.hostPatterns.some((hp) => host === hp || host.endsWith('.' + hp))) || null;
    const selectors = [
      ...(profile ? profile.inputSelectors : []),
      'textarea',
      '[contenteditable="true"]',
      '[role="textbox"]',
      'input[type="search"]',
      'input[type="text"]',
    ];
    let target = null;
    for (const sel of selectors) {
      const hit = queryAllDeep(sel).find((el) => isEditable(el) && isVisible(el));
      if (hit) { target = hit; break; }
    }
    if (!target) return { ok: false, reason: '입력창을 찾지 못했습니다.' };

    target.focus();
    target.click();
    const tag = (target.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      const proto = tag === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      const nextVal = PAYLOAD.clearFirst ? PAYLOAD.text : (target.value || '') + PAYLOAD.text;
      if (setter) setter.call(target, nextVal);
      else target.value = nextVal;
      target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: PAYLOAD.text }));
      target.dispatchEvent(new Event('change', { bubbles: true }));
    } else if (target.isContentEditable) {
      if (PAYLOAD.clearFirst) {
        const sel = window.getSelection();
        if (sel) {
          const range = document.createRange();
          range.selectNodeContents(target);
          sel.removeAllRanges();
          sel.addRange(range);
          document.execCommand('delete', false);
        }
      }
      document.execCommand('insertText', false, PAYLOAD.text);
      target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: PAYLOAD.text }));
    }

    if (PAYLOAD.submit) {
      setTimeout(() => {
        const btnSelectors = [
          ...(PAYLOAD.sendButtonSelector ? [PAYLOAD.sendButtonSelector] : []),
          ...(profile ? profile.sendButtonSelectors : []),
          'button[data-testid*="send" i]',
          'button[aria-label*="Send" i]',
          'button[aria-label*="보내기"]',
          'button[aria-label*="전송"]',
          'button[type="submit"]',
        ];
        for (const sel of btnSelectors) {
          const btn = queryAllDeep(sel).find((el) => !el.disabled && el.getAttribute?.('aria-disabled') !== 'true' && isVisible(el));
          if (btn) { btn.click(); return; }
        }
        target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
      }, 120);
    }
    return { ok: true };
  })()`;
}
