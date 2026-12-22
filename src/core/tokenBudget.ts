/**
 * 1/9 토큰 절약 엔진 (Token-Efficient 9-Way Sharding & Compression)
 *
 * 9개 AI 슬롯을 순진하게(naive 9x) 호출하면 전체 프롬프트 + 전체 선행 컨텍스트 + 장문 출력이
 * 9배로 중복 과금된다. 본 모듈은 다음 5가지 결정론적 기법으로 전체 토큰을 최대 1/9(~89% 절감) 수준으로 압축한다:
 *   1) 1/N 출력 예산 분배 (전체 단일 AI 예산 ÷ 참여 슬롯 수 → 슬롯당 max_output_tokens / max_chars 강제)
 *   2) 1/N 컨텍스트 샤딩 & 목표 앵커 압축 (각 워커에 전체 원문 대신 1줄 목표 앵커 + 핵심 지시만 전달)
 *   3) 선행 의존성 추출 압축 (선행 결과에서 중복·장식 제거 후 핵심 불릿만 전달)
 *   4) 로컬 중복 제거 사전 압축 (통합기 투입 전 9개 결과의 중복 문장·공백을 로컬에서 제거)
 *   5) 정규화 키 기반 중복 하위작업 캐시 (동일/유사 프롬프트 재호출 0토큰 처리)
 */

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
  /** 기준 대비 절감 배수 (예: 9.0 이면 1/9.0 토큰) */
  reductionFactor: number;
  cacheHits: number;
  dedupedLines: number;
  dedupedSubtasks?: number;
  localZeroTokenMerge?: boolean;
  perSlotMaxOutputTokens: number;
  apiBilledTokens: number;
}

export interface TokenBudgetAllocation {
  mode: TokenEfficiencyMode;
  activeSlots: number;
  plannerMaxOutputTokens: number;
  workerMaxOutputTokens: number;
  workerMaxChars: number;
  debateMaxOutputTokens: number;
  mergerMaxOutputTokens: number;
  goalAnchorMaxChars: number;
  depSliceMaxChars: number;
  mergeEntryMaxChars: number;
  preferredWorkerModel: 'gemini-3.5-flash-lite' | 'gemini-4-hydrogen';
  preferredPlannerModel: 'gemini-3.5-flash-lite' | 'gemini-4-hydrogen';
  preferredMergerModel: 'gemini-3.5-flash-lite' | 'gemini-4-hydrogen';
  useCompactPrompts: boolean;
  useLocalMergePrecompress: boolean;
  useLocalZeroTokenMerge: boolean;
  useTaskCache: boolean;
}

export const TOKEN_EFFICIENCY_META: Record<
  TokenEfficiencyMode,
  { label: string; shortLabel: string; targetRatio: string; desc: string }
> = {
  eco_1_9: {
    label: '1/9 초절약',
    shortLabel: '1/9 절약',
    targetRatio: '≈ 1/9 토큰',
    desc: '1/N 컨텍스트 샤딩 · 슬롯별 출력 상한 · 로컬 중복 압축 · 경량 모델 라우팅으로 최대 89% 토큰 절감',
  },
  balanced: {
    label: '균형 절약 (1/3)',
    shortLabel: '1/3 절약',
    targetRatio: '≈ 1/3 토큰',
    desc: '핵심 압축과 캐시를 적용하면서 중간 분량(슬롯당 ~500토큰)으로 품질·비용 균형 유지',
  },
  standard: {
    label: '기본 (1x)',
    shortLabel: '기본',
    targetRatio: '1x 표준',
    desc: '기존 전체 컨텍스트와 넉넉한 출력 분량으로 실행 (압축 최소화)',
  },
};

/** 한국어·영문 혼합 텍스트의 보수적 토큰 수를 추정한다(한글 ~1.8자/토큰, 영문/기호 ~3.8자/토큰). */
export function estimateTokens(text: string): number {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  let cjkCount = 0;
  for (let i = 0; i < cleaned.length; i++) {
    const code = cleaned.charCodeAt(i);
    if (
      (code >= 0xac00 && code <= 0xd7a3) || // Hangul syllables
      (code >= 0x3131 && code <= 0x318e) || // Hangul Jamo
      (code >= 0x4e00 && code <= 0x9fff) // CJK
    ) {
      cjkCount += 1;
    }
  }
  const otherCount = cleaned.length - cjkCount;
  return Math.max(1, Math.ceil(cjkCount / 1.8 + otherCount / 3.8));
}

/** 참여 슬롯 수(1..9)와 효율 모드에 맞춰 슬롯당 1/N 토큰 예산을 계산한다. */
export function computeTokenBudgetAllocation(
  mode: TokenEfficiencyMode,
  activeSlots: number
): TokenBudgetAllocation {
  const n = Math.max(1, Math.min(9, Math.floor(activeSlots || 1)));

  if (mode === 'eco_1_9') {
    // 전체 9개 슬롯 합산 출력이 단일 호출(~1,350 토큰) 수준을 넘지 않도록 1/N 분할하되,
    // 한국어 불릿 2~3개가 단어 중간에서 잘리지 않도록 글자 예산은 출력 토큰 한도보다 보수적으로 잡는다.
    // 단, 구조화된 JSON 분해기(planner)와 토론(debate) 단계는 파싱 절단 방지를 위해 최소 토큰을 보장한다.
    const workerMaxOutputTokens = Math.max(120, Math.min(280, Math.floor(1350 / n)));
    const workerMaxChars = Math.max(200, Math.min(420, Math.round(workerMaxOutputTokens * 1.45)));
    return {
      mode,
      activeSlots: n,
      plannerMaxOutputTokens: 768,
      workerMaxOutputTokens,
      workerMaxChars,
      debateMaxOutputTokens: 512,
      mergerMaxOutputTokens: 480,
      goalAnchorMaxChars: 110,
      depSliceMaxChars: 220,
      mergeEntryMaxChars: Math.max(220, Math.floor(2160 / n)),
      preferredWorkerModel: 'gemini-3.5-flash-lite',
      preferredPlannerModel: 'gemini-3.5-flash-lite',
      preferredMergerModel: 'gemini-3.5-flash-lite',
      useCompactPrompts: true,
      useLocalMergePrecompress: true,
      useLocalZeroTokenMerge: true,
      useTaskCache: true,
    };
  }

  if (mode === 'balanced') {
    const workerMaxOutputTokens = Math.max(280, Math.min(600, Math.floor(3200 / n)));
    const workerMaxChars = Math.max(500, Math.min(1100, Math.round(workerMaxOutputTokens * 2.1)));
    return {
      mode,
      activeSlots: n,
      plannerMaxOutputTokens: 900,
      workerMaxOutputTokens,
      workerMaxChars,
      debateMaxOutputTokens: 900,
      mergerMaxOutputTokens: 1100,
      goalAnchorMaxChars: 260,
      depSliceMaxChars: 500,
      mergeEntryMaxChars: Math.max(450, Math.floor(4500 / n)),
      preferredWorkerModel: 'gemini-3.5-flash-lite',
      preferredPlannerModel: 'gemini-4-hydrogen',
      preferredMergerModel: 'gemini-4-hydrogen',
      useCompactPrompts: true,
      useLocalMergePrecompress: true,
      useLocalZeroTokenMerge: false,
      useTaskCache: true,
    };
  }

  return {
    mode: 'standard',
    activeSlots: n,
    plannerMaxOutputTokens: 1400,
    workerMaxOutputTokens: 1800,
    workerMaxChars: 3000,
    debateMaxOutputTokens: 1800,
    mergerMaxOutputTokens: 3200,
    goalAnchorMaxChars: 10000,
    depSliceMaxChars: 3000,
    mergeEntryMaxChars: 3000,
    preferredWorkerModel: 'gemini-4-hydrogen',
    preferredPlannerModel: 'gemini-4-hydrogen',
    preferredMergerModel: 'gemini-4-hydrogen',
    useCompactPrompts: false,
    useLocalMergePrecompress: false,
    useLocalZeroTokenMerge: false,
    useTaskCache: false,
  };
}

const COMPLETE_SINGLE_HANGUL_ENDINGS = new Set([
  '됨', '함', '음', '임', '짐', '끝', '등', '수', '율', '값', '법', '안',
  '망', '팀', '앱', '웹', '창', '건', '개', '명', '회', '원', '초', '분',
  '시', '일', '월', '년', '종', '층', '선', '권', '편', '형', '용', '별',
  '중', '내', '외', '전', '후', '상', '하', '간', '측', '점', '축',
]);

const TRAILING_INCOMPLETE_KO_TOKENS = new Set([
  '및', '또는', '혹은', '위한', '대한', '통해', '따른', '기반', '관련',
  '에서', '으로', '에게', '부터', '까지', '하고', '하며', '하여', '으나',
  '지만', '이며', '이고', '에는', '에도', '로의', '와의', '과의', '등의',
  '등에', '등을', '등은', '등이', '의', '을', '를', '은', '는', '이', '가', '와', '과',
]);

function hasUnclosedDelimiter(text: string): boolean {
  const boldCount = (text.match(/\*\*/g) ?? []).length;
  if (boldCount % 2 === 1) return true;
  const codeCount = (text.match(/`/g) ?? []).length;
  if (codeCount % 2 === 1) return true;
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  for (const ch of text) {
    if (ch === '(') paren += 1;
    else if (ch === ')') paren -= 1;
    else if (ch === '[') bracket += 1;
    else if (ch === ']') bracket -= 1;
    else if (ch === '{') brace += 1;
    else if (ch === '}') brace -= 1;
  }
  return paren > 0 || bracket > 0 || brace > 0;
}

/** 줄 끝이 단어·문장 중간에서 절단된 미완성 조각인지 판별한다(예: '지하수·정', '수돗물·배수 설'). */
export function isIncompleteTrailingFragment(line: string): boolean {
  const s = line.trim();
  if (!s) return false;
  if (/[.!?。…]$/.test(s)) return false;
  if (hasUnclosedDelimiter(s)) return true;
  // 한글 자모 단독 종료 또는 구분자·접속기호로 종료
  if (/[\u3131-\u318e]$/.test(s)) return true;
  if (/[·/,;:\-—–+&(\[{]$/.test(s)) return true;
  // 중점/슬래시/쉼표 뒤에 1음절 한글만 남고 끝난 경우 (예: '지하수·정', 'API/보')
  const afterSepSingle = s.match(/[·/,:-]\s*([가-힣])$/);
  if (afterSepSingle && !COMPLETE_SINGLE_HANGUL_ENDINGS.has(afterSepSingle[1])) {
    return true;
  }
  // 공백 뒤에 1음절 한글만 남고 끝난 경우 (예: '수돗물·배수 설')
  const afterSpaceSingle = s.match(/\s([가-힣])$/);
  if (afterSpaceSingle && !COMPLETE_SINGLE_HANGUL_ENDINGS.has(afterSpaceSingle[1])) {
    return true;
  }
  // 접속사·조사·관형어로 문장이 미완결된 경우
  const lastWord = s.split(/\s+/).pop() ?? '';
  if (TRAILING_INCOMPLETE_KO_TOKENS.has(lastWord)) {
    return true;
  }
  // 공백 없는 어절이 미완결 조사/접속어로 끝나지는 않으나 마지막 토큰이 미완성 마커 조각인 경우
  if (/<<E(?:ND(?::[^>]*)?)?$/i.test(s)) return true;
  return false;
}

/** 단일 줄 끝의 미완성 조각·열린 괄호·잘린 단어를 문장/어절 경계로 정리한다. */
export function trimIncompleteSentenceTail(rawLine: string): string {
  // 잘린 <<END:... 꼬리 제거
  let s = rawLine.replace(/\s*<<E(?:ND(?::[^>]*)?)?$/i, '').trim();
  if (!s) return '';

  // 열려 있는 마크다운/괄호 꼬리 제거
  if ((s.match(/\*\*/g) ?? []).length % 2 === 1) {
    const idx = s.lastIndexOf('**');
    if (idx > 0) s = s.slice(0, idx).trimEnd();
    else s = s.replace(/\*\*/g, '').trim();
  }
  if ((s.match(/`/g) ?? []).length % 2 === 1) {
    const idx = s.lastIndexOf('`');
    if (idx > 0) s = s.slice(0, idx).trimEnd();
    else s = s.replace(/`/g, '').trim();
  }
  for (const [open, close] of [
    ['(', ')'],
    ['[', ']'],
    ['{', '}'],
  ] as const) {
    let depth = 0;
    let lastUnmatched = -1;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === open) {
        if (depth === 0) lastUnmatched = i;
        depth += 1;
      } else if (s[i] === close && depth > 0) {
        depth -= 1;
        if (depth === 0) lastUnmatched = -1;
      }
    }
    if (depth > 0 && lastUnmatched > 0) {
      s = s.slice(0, lastUnmatched).trimEnd();
    }
  }

  // 앞부분에 완결 문장(. ! ?)이 있고 그 뒤 꼬리가 미완성이라면 앞 완결 문장까지만 유지
  const lastPunctMatch = [...s.matchAll(/[.!?](?=\s|$)/g)].pop();
  if (lastPunctMatch && typeof lastPunctMatch.index === 'number') {
    const boundary = lastPunctMatch.index + 1;
    const tail = s.slice(boundary).trim();
    if (tail && (isIncompleteTrailingFragment(tail) || !/[.!?。…]$/.test(tail))) {
      return s.slice(0, boundary).trim();
    }
  }

  // 단어/구분자 경계에서 미완성 꼬리 반복 정리
  for (let guard = 0; guard < 6; guard++) {
    const before = s;
    s = s.replace(/[·/,;:\-—–+&(\[{\u3131-\u318e]+$/g, '').trimEnd();

    const sepSingle = s.match(/^(.*?)[·/,:-]\s*([가-힣])$/);
    if (sepSingle && !COMPLETE_SINGLE_HANGUL_ENDINGS.has(sepSingle[2])) {
      s = sepSingle[1].trimEnd();
      continue;
    }

    const spaceSingle = s.match(/^(.*?)\s+([가-힣])$/);
    if (spaceSingle && !COMPLETE_SINGLE_HANGUL_ENDINGS.has(spaceSingle[2])) {
      s = spaceSingle[1].trimEnd();
      continue;
    }

    const words = s.split(/\s+/);
    const lastWord = words[words.length - 1] ?? '';
    if (words.length > 1 && TRAILING_INCOMPLETE_KO_TOKENS.has(lastWord)) {
      words.pop();
      s = words.join(' ').trimEnd();
      continue;
    }

    if (s === before) break;
  }

  return s.replace(/[·/,;:\-—–+&(\[{]+$/g, '').trim();
}

/** 문자열을 단어·문장 중간에서 자르지 않고 maxChars 이내의 안전한 경계로 축약한다. */
export function truncateAtSafeBoundary(text: string, maxChars: number): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxChars) {
    return trimIncompleteSentenceTail(normalized) || normalized;
  }
  const limit = Math.max(12, maxChars - 1);
  const slice = normalized.slice(0, limit);

  // 1) 문장 종결 부호(. ! ?)가 45% 이후에 있으면 완결 문장으로 절단
  const sentenceMatches = [...slice.matchAll(/[.!?](?=\s|$)/g)];
  const lastSentence = sentenceMatches.pop();
  if (lastSentence && typeof lastSentence.index === 'number' && lastSentence.index >= Math.floor(limit * 0.45)) {
    return slice.slice(0, lastSentence.index + 1).trim();
  }

  // 2) 공백/구분자 경계에서 어절 단위로 절단
  let cut = slice;
  const lastSpace = slice.lastIndexOf(' ');
  if (lastSpace >= Math.floor(limit * 0.4)) {
    cut = slice.slice(0, lastSpace);
  }
  const cleaned = trimIncompleteSentenceTail(cut) || cut.trimEnd();
  if (!cleaned) return `${slice.trimEnd()}…`;
  return /[.!?。…]$/.test(cleaned) ? cleaned : `${cleaned}…`;
}

/**
 * 워커 출력 말미가 max_output_tokens로 단어·문장 중간에서 잘렸을 때
 * 미완성 꼬리 줄을 제거하거나 앞 완결 문장까지 다듬어 최종본 품질을 보장한다.
 */
export function cleanTruncatedWorkerOutput(text: string): string {
  const strippedMarker = text.replace(/\s*<<E(?:ND(?::[^>]*)?)?$/i, '').trim();
  if (!strippedMarker) return '';

  const lines = strippedMarker
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return '';

  const lastIdx = lines.length - 1;
  const lastRaw = lines[lastIdx];
  const prefixMatch = lastRaw.match(/^([-*•]\s+|\d+\.\s+|#+\s+)/);
  const prefix = prefixMatch ? prefixMatch[1] : '';
  const body = prefix ? lastRaw.slice(prefix.length).trim() : lastRaw;

  // 마지막 줄 앞부분에 이미 완결된 문장이 있으면 그 문장까지만 보존
  const punctMatch = [...body.matchAll(/[.!?](?=\s|$)/g)].pop();
  if (punctMatch && typeof punctMatch.index === 'number') {
    const boundary = punctMatch.index + 1;
    const tail = body.slice(boundary).trim();
    if (tail && (isIncompleteTrailingFragment(tail) || !/[.!?。…]$/.test(tail))) {
      lines[lastIdx] = `${prefix}${body.slice(0, boundary).trim()}`;
      return lines.join('\n');
    }
  }

  // 마지막 줄 전체가 미완성 조각이면:
  // - 앞선 완결 줄이 1개 이상 있으면 미완성 마지막 줄을 버리고
  // - 단독 줄이면 어절/구분자 경계까지 깔끔하게 다듬는다.
  if (isIncompleteTrailingFragment(body)) {
    if (lines.length > 1) {
      lines.pop();
    } else {
      const repaired = trimIncompleteSentenceTail(body);
      lines[0] = repaired ? `${prefix}${repaired}` : '';
    }
  }

  return lines.filter(Boolean).join('\n');
}

/** 슬롯 카드 미리보기용 요약 텍스트를 생성한다(planner 원본 JSON 노출 차단). */
export function formatSlotOutputPreview(
  rawText: string,
  roleKind?: 'planner' | 'worker' | 'merger' | 'debate',
  subtaskCount?: number
): string {
  const trimmed = (rawText ?? '').trim();
  if (!trimmed) return '';

  const looksLikePlannerJson =
    roleKind === 'planner' ||
    /^(?:```(?:json)?\s*)?\{[\s\S]*"subtasks"\s*:/i.test(trimmed);

  if (looksLikePlannerJson) {
    let count = typeof subtaskCount === 'number' && subtaskCount > 0 ? subtaskCount : 0;
    if (count === 0) {
      const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
      const jsonCandidate = fenced ? fenced[1].trim() : trimmed;
      try {
        const parsed = JSON.parse(jsonCandidate) as { subtasks?: unknown[] };
        if (Array.isArray(parsed?.subtasks)) {
          count = parsed.subtasks.length;
        }
      } catch {
        const idMatches = jsonCandidate.match(/"id"\s*:\s*"T\d+"/gi);
        if (idMatches) count = idMatches.length;
      }
    }
    return count > 0 ? `작업 분배 계획 수신 (${count}개 하위작업)` : '작업 분배 계획 수신';
  }

  const repaired = cleanTruncatedWorkerOutput(trimmed);
  const plain = (repaired || trimmed)
    .replace(/[#*>`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return truncateAtSafeBoundary(plain, 140);
}

/** 장문의 사용자 목표를 워커용 초압축 1줄 앵커로 축약한다. */
export function compressGoalAnchor(goal: string, maxChars: number): string {
  const normalized = goal.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxChars) return normalized;
  return truncateAtSafeBoundary(normalized, Math.max(24, maxChars));
}

/**
 * 선행 결과나 워커 출력을 핵심 불릿/문장 위주로 로컬 압축한다.
 * 빈 줄·장식 헤더·인사말·중복 라인·말미 미완성 조각을 제거하고 단어 경계를 지켜 maxChars 이하로 유지한다.
 */
export function extractCompactHighlights(
  text: string,
  maxChars: number,
  seenFingerprints?: Set<string>
): { compressed: string; dedupedLines: number } {
  const sanitized = cleanTruncatedWorkerOutput(text);
  const rawLines = sanitized
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const kept: string[] = [];
  let dedupedLines = 0;
  let charBudget = 0;

  for (const line of rawLines) {
    // 장식 구분선 및 의미 없는 인사말 제거
    if (/^[-=─━_*]{3,}$/.test(line)) {
      dedupedLines += 1;
      continue;
    }
    if (/^(안녕하세요|네,|물론입니다|알겠습니다|감사합니다|이상입니다|도움이 되셨)/.test(line)) {
      dedupedLines += 1;
      continue;
    }

    const strippedRaw = line.replace(/^#+\s*/, '').replace(/^[-*•]\s*/, '').replace(/\*\*/g, '').trim();
    const stripped = isIncompleteTrailingFragment(strippedRaw)
      ? trimIncompleteSentenceTail(strippedRaw)
      : strippedRaw;
    if (!stripped) {
      dedupedLines += 1;
      continue;
    }

    const fp = stripped
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, '')
      .slice(0, 64);

    if (fp.length >= 8 && seenFingerprints) {
      if (seenFingerprints.has(fp)) {
        dedupedLines += 1;
        continue;
      }
      seenFingerprints.add(fp);
    }

    const compactLine = stripped.length > 140 ? truncateAtSafeBoundary(stripped, 140) : stripped;
    const bullet = `- ${compactLine}`;
    if (charBudget + bullet.length + 1 > maxChars) {
      if (kept.length === 0) {
        kept.push(`- ${truncateAtSafeBoundary(compactLine, Math.max(20, maxChars - 2))}`);
      }
      break;
    }
    kept.push(bullet);
    charBudget += bullet.length + 1;
  }

  return { compressed: kept.join('\n'), dedupedLines };
}

/** 9개 워커 결과를 통합기에 넣기 전에 전역 중복 문장을 로컬에서 제거하고 슬롯당 길이를 정규화한다. */
export function precompressResultsForMerge(
  results: Array<{ taskId: string; title: string; slotId: number | null; siteId: string; output: string }>,
  entryMaxChars: number
): {
  results: Array<{ taskId: string; title: string; slotId: number | null; siteId: string; output: string }>;
  dedupedLines: number;
} {
  const seen = new Set<string>();
  let totalDeduped = 0;
  const compressed = results.map((item) => {
    const { compressed: text, dedupedLines } = extractCompactHighlights(item.output, entryMaxChars, seen);
    totalDeduped += dedupedLines;
    const fallback = truncateAtSafeBoundary(cleanTruncatedWorkerOutput(item.output), entryMaxChars);
    return {
      ...item,
      output: text || fallback,
    };
  });
  return { results: compressed, dedupedLines: totalDeduped };
}

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

/** 브라우저·Node 공용 순수 TS SHA-256 해시 (전체 프롬프트 캐시 키 충돌 방지용). */
function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const totalLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(totalLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(totalLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(totalLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 =
        ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
        ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
        (w[i - 15] >>> 3);
      const s1 =
        ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
        ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
        (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => v.toString(16).padStart(8, '0'))
    .join('');
}

/** 동일·유사 하위작업의 0토큰 캐시 조회용 전체 프롬프트 SHA-256 정규화 키를 생성한다. */
export function buildTaskCacheKey(params: {
  engine?: 'gemini' | 'mock';
  mode: TokenEfficiencyMode;
  role: string;
  goal?: string;
  instruction: string;
  depsText?: string;
}): string {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .replace(/[^\p{L}\p{N}\s]/gu, '')
      .trim();
  const engine = params.engine ?? 'gemini';
  const payload = [norm(params.goal ?? ''), norm(params.instruction), norm(params.depsText ?? '')].join(
    '\u0000'
  );
  return `${engine}|${params.mode}|${params.role}|${sha256Hex(payload)}`;
}

/**
 * 순진한 9분할 호출(naive 9x baseline) 대비 실제 토큰 사용량 및 1/N 절감 리포트를 계산한다.
 * naive 9x baseline: 모든 참여 슬롯이 전체 목표 + 장문 템플릿(~190 tok) + 표준 장문 출력(~1,450 tok) +
 * 미압축 통합 입력/출력을 그대로 소비했을 때의 보수적 기준 토큰 수.
 */
export function computeTokenEfficiencyReport(params: {
  mode: TokenEfficiencyMode;
  activeSlots: number;
  goal: string;
  actualInputTokens: number;
  actualOutputTokens: number;
  apiBilledTokens: number;
  cacheHits: number;
  dedupedLines: number;
  dedupedSubtasks?: number;
  localZeroTokenMerge?: boolean;
  perSlotMaxOutputTokens: number;
}): TokenEfficiencyReport {
  const n = Math.max(1, Math.min(9, params.activeSlots));
  const goalTokens = Math.max(30, estimateTokens(params.goal));

  // Naive 9-way full-context baseline:
  // - Planner: (goal + 240 boilerplate) in + 650 out
  // - N workers: N * ((goal + 220 boilerplate + 320 deps) in + 1350 out)
  // - Merger: (goal + N * 1350 raw outputs + 180 boilerplate) in + 1800 out
  const naivePlanner = goalTokens + 240 + 650;
  const naiveWorkers = n * (goalTokens + 220 + 320 + 1350);
  const naiveMerger = goalTokens + n * 1350 + 180 + 1800;
  const naiveBaselineTokens = Math.max(
    params.actualInputTokens + params.actualOutputTokens,
    naivePlanner + naiveWorkers + naiveMerger
  );

  const actualTotalTokens = Math.max(1, params.actualInputTokens + params.actualOutputTokens);
  const savedTokens = Math.max(0, naiveBaselineTokens - actualTotalTokens);
  const savingsPercent = Number(((savedTokens / naiveBaselineTokens) * 100).toFixed(1));
  const reductionFactor = Number((naiveBaselineTokens / actualTotalTokens).toFixed(1));

  return {
    mode: params.mode,
    activeSlots: n,
    actualInputTokens: params.actualInputTokens,
    actualOutputTokens: params.actualOutputTokens,
    actualTotalTokens,
    naiveBaselineTokens,
    savedTokens,
    savingsPercent,
    reductionFactor,
    cacheHits: params.cacheHits,
    dedupedLines: params.dedupedLines,
    dedupedSubtasks: params.dedupedSubtasks ?? 0,
    localZeroTokenMerge: Boolean(params.localZeroTokenMerge),
    perSlotMaxOutputTokens: params.perSlotMaxOutputTokens,
    apiBilledTokens: params.apiBilledTokens,
  };
}

function tokenizeForSimilarity(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2)
  );
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const w of a) {
    if (b.has(w)) inter += 1;
  }
  const union = a.size + b.size - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * 분해된 하위작업 중 지시 내용이 중복(Jaccard >= 0.80)되는 항목을 사전 제거해 불필요한 슬롯 호출을 막는다.
 * 제거된 작업 ID를 참조하던 depends_on은 살아남은 대표 ID로 자동 재매핑해 DAG 무결성을 유지한다.
 */
export function deduplicateSubtasks<
  T extends { id: string; title: string; instruction: string; depends_on: string[] },
>(subtasks: T[]): { subtasks: T[]; removedCount: number } {
  const kept: Array<{ item: T; tokens: Set<string> }> = [];
  const remap = new Map<string, string>();
  let removedCount = 0;

  for (const item of subtasks) {
    const tokens = tokenizeForSimilarity(`${item.title} ${item.instruction}`);
    const dup = kept.find((k) => jaccardSimilarity(k.tokens, tokens) >= 0.8);
    if (dup) {
      remap.set(item.id, dup.item.id);
      removedCount += 1;
      continue;
    }
    kept.push({ item, tokens });
  }

  const keptIds = new Set(kept.map((k) => k.item.id));
  const cleaned = kept.map(({ item }) => {
    const nextDeps = Array.from(
      new Set(
        item.depends_on
          .map((d) => remap.get(d) ?? d)
          .filter((d) => d !== item.id && keptIds.has(d))
      )
    );
    return { ...item, depends_on: nextDeps };
  });

  return { subtasks: cleaned, removedCount };
}

/**
 * 1/9 초절약 모드 전용 0토큰 로컬 통합기:
 * 통합 LLM 호출 없이 9개 슬롯 산출물에서 중복 문장을 제거하고 역할·작업별로 구조화한 최종 Markdown을 생성한다.
 */
export function synthesizeLocalZeroTokenMerge(params: {
  goal: string;
  results: Array<{
    taskId: string;
    title: string;
    slotId: number | null;
    roleLabel?: string;
    siteId: string;
    output: string;
    failed?: boolean;
  }>;
  entryMaxChars?: number;
}): { markdown: string; dedupedLines: number } {
  const seen = new Set<string>();
  let totalDeduped = 0;
  const maxChars = params.entryMaxChars ?? 360;
  const anchor = compressGoalAnchor(params.goal, 110);

  const sections: string[] = [
    `# 최종 통합 결과 (1/9 초절약 · 로컬 0토큰 통합)`,
    `> 목표: ${anchor} · 참여 산출물 ${params.results.length}건`,
    '',
  ];

  const missing: string[] = [];

  for (const item of params.results) {
    const hasRolePrefix = item.roleLabel && item.title.trim().startsWith(`[${item.roleLabel}]`);
    const rolePrefix = item.roleLabel && !hasRolePrefix ? `[${item.roleLabel}] ` : '';
    const slotTag = item.slotId ? `슬롯 #${item.slotId}` : '미배정';
    if (item.failed || item.output.startsWith('[누락:')) {
      missing.push(`- ${item.taskId} ${rolePrefix}${item.title}: ${item.output}`);
      continue;
    }
    const { compressed, dedupedLines } = extractCompactHighlights(item.output, maxChars, seen);
    totalDeduped += dedupedLines;
    const safeFallback = truncateAtSafeBoundary(cleanTruncatedWorkerOutput(item.output), maxChars);
    sections.push(`## ${item.taskId} · ${rolePrefix}${item.title} (${slotTag})`);
    sections.push(compressed || (safeFallback ? `- ${safeFallback}` : '- 핵심 요약 없음'));
    sections.push('');
  }

  if (missing.length > 0) {
    sections.push('## [누락] 미완료 항목');
    sections.push(...missing);
    sections.push('');
  }

  return { markdown: sections.join('\n').trim(), dedupedLines: totalDeduped };
}

const JOB_STATUS_RANK: Record<string, number> = {
  QUEUED: 1,
  PLANNING: 2,
  RUNNING: 3,
  MERGING: 4,
  DONE: 5,
  FAILED: 5,
  CANCELED: 5,
};

type MergeableJob = {
  id: string;
  status?: string;
  completedAt?: number | null;
  tasks?: unknown[];
  tokenReport?: TokenEfficiencyReport | null;
};

function pickNewerJob<T extends MergeableJob>(existing: T, incoming: T): T {
  const existingRank = JOB_STATUS_RANK[existing.status ?? ''] ?? 0;
  const incomingRank = JOB_STATUS_RANK[incoming.status ?? ''] ?? 0;
  if (incomingRank < existingRank) return existing;
  if (incomingRank > existingRank) return incoming;
  if (existing.completedAt && !incoming.completedAt) return existing;
  if (incoming.completedAt && !existing.completedAt) return incoming;
  if (existing.tokenReport && !incoming.tokenReport) return existing;
  if (incoming.tokenReport && !existing.tokenReport) return incoming;
  const existingTasks = existing.tasks?.length ?? 0;
  const incomingTasks = incoming.tasks?.length ?? 0;
  if (incomingTasks < existingTasks) return existing;
  return incoming;
}

/** 작업 목록에서 같은 job id 중복을 제거하고 최신 상태를 유지한다. */
export function deduplicateJobsById<T extends MergeableJob>(jobs: T[]): T[] {
  const order: string[] = [];
  const byId = new Map<string, T>();
  for (const job of jobs) {
    if (!job?.id) continue;
    const prev = byId.get(job.id);
    if (!prev) {
      order.push(job.id);
      byId.set(job.id, job);
    } else {
      byId.set(job.id, pickNewerJob(prev, job));
    }
  }
  return order.map((id) => byId.get(id)!);
}

/** SSE 수신 및 HTTP 응답 병합 시 동일 job id가 중복 삽입되지 않고 최신 상태를 보존하도록 병합한다. */
export function upsertJobInList<T extends MergeableJob>(jobs: T[], incoming: T): T[] {
  const deduped = deduplicateJobsById(jobs);
  const idx = deduped.findIndex((j) => j.id === incoming.id);
  if (idx === -1) {
    return [incoming, ...deduped];
  }
  const merged = pickNewerJob(deduped[idx], incoming);
  return deduped.map((j, i) => (i === idx ? merged : j));
}

export interface CumulativeTokenSavingsSummary {
  jobsMeasured: number;
  totalSavedTokens: number;
  totalActualTokens: number;
  totalBaselineTokens: number;
  avgSavingsPercent: number;
  avgReductionFactor: number;
  localZeroMergeCount: number;
}

/** 실제 완료된 Gemini 작업 이력의 누적 추정 토큰 절감량과 평균 1/N 효율만 집계한다(id 중복·체험·취소·실패 제외). */
export function summarizeCumulativeTokenSavings(
  jobs: Array<{
    id?: string;
    status?: string;
    engine?: 'gemini' | 'mock';
    completedAt?: number | null;
    tasks?: unknown[];
    tokenReport?: TokenEfficiencyReport | null;
  }>
): CumulativeTokenSavingsSummary {
  const uniqueById = new Map<string, (typeof jobs)[number]>();
  const anonymous: Array<(typeof jobs)[number]> = [];

  for (const job of jobs) {
    if (job.id) {
      const prev = uniqueById.get(job.id);
      if (!prev) {
        uniqueById.set(job.id, job);
      } else {
        uniqueById.set(
          job.id,
          pickNewerJob(
            prev as MergeableJob,
            job as MergeableJob
          ) as (typeof jobs)[number]
        );
      }
    } else {
      anonymous.push(job);
    }
  }

  const dedupedJobs = [...uniqueById.values(), ...anonymous];

  let jobsMeasured = 0;
  let totalSavedTokens = 0;
  let totalActualTokens = 0;
  let totalBaselineTokens = 0;
  let localZeroMergeCount = 0;

  for (const job of dedupedJobs) {
    const r = job.tokenReport;
    if (!r) continue;
    if (job.status !== 'DONE') continue;
    if (job.engine !== 'gemini') continue;
    jobsMeasured += 1;
    totalSavedTokens += r.savedTokens;
    totalActualTokens += r.actualTotalTokens;
    totalBaselineTokens += r.naiveBaselineTokens;
    if (r.localZeroTokenMerge) localZeroMergeCount += 1;
  }

  const avgSavingsPercent =
    totalBaselineTokens > 0
      ? Number(((totalSavedTokens / totalBaselineTokens) * 100).toFixed(1))
      : 0;
  const avgReductionFactor =
    totalActualTokens > 0 ? Number((totalBaselineTokens / totalActualTokens).toFixed(1)) : 1;

  return {
    jobsMeasured,
    totalSavedTokens,
    totalActualTokens,
    totalBaselineTokens,
    avgSavingsPercent,
    avgReductionFactor,
    localZeroMergeCount,
  };
}
