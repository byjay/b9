/**
 * 오케스트레이터 프롬프트 템플릿 생성기 (명세 5.1~5.4)
 * {{변수}} 단순 치환만 사용하며, 모든 작업자·통합 프롬프트 끝에 종결 마커를 요구한다.
 */

function interpolate(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) =>
    key in vars ? String(vars[key]) : ''
  );
}

/** 5.1 분해기 프롬프트를 생성한다. */
export function buildPlannerPrompt(params: {
  goal: string;
  maxTasks: number;
  skillTags: string[];
  roleRoster?: string;
}): string {
  const rosterBlock = params.roleRoster
    ? `\n현재 편성된 에이전트 역할 구성: ${params.roleRoster}\n각 역할에 맞게 하위작업을 분배하고 skills에 해당 능력 태그를 지정하라.`
    : '';

  const template = `너는 작업 분해기다. 아래 목표를 병렬 처리 가능한 하위작업 최대 {{maxTasks}}개로 나눠라.
사용 가능한 능력 태그: {{skillTags}}{{rosterBlock}}
규칙:
1) JSON 하나만 출력한다. 설명·머리말 금지.
2) instruction은 목표를 모르는 작업자도 단독으로 수행할 수 있게 구체적으로 쓴다.
3) 선행 결과가 꼭 필요할 때만 depends_on에 id를 넣는다.
4) 최종 통합 작업은 만들지 않는다(시스템이 수행).
스키마:
{"goal":"string","subtasks":[{"id":"T1","title":"string","instruction":"string","skills":["string"],"depends_on":[],"output":"markdown|code|json","max_chars":3000}]}
목표:
{{goal}}`;

  return interpolate(template, {
    maxTasks: params.maxTasks,
    skillTags: params.skillTags.join(', '),
    rosterBlock,
    goal: params.goal,
  });
}

/** 5.2 작업자 프롬프트를 생성한다. */
export function buildWorkerPrompt(params: {
  id: string;
  total: number;
  title: string;
  goal: string;
  depsText: string;
  instruction: string;
  output: string;
  maxChars: number;
}): string {
  const template = `[작업 {{id}} / 전체 {{total}}] {{title}}
전체 목표(맥락용): {{goal}}
선행 결과:
{{deps}}
지시: {{instruction}}
형식: {{output}}, {{max_chars}}자 이내. 머리말·맺음말 없이 핵심 항목만 완결된 문장으로 작성(문장·단어 중간 절단 금지).
마지막 줄에 정확히 <<END:{{id}}>> 를 출력하라.`;

  return interpolate(template, {
    id: params.id,
    total: params.total,
    title: params.title,
    goal: params.goal,
    deps: params.depsText.trim() ? params.depsText : '(없음)',
    instruction: params.instruction,
    output: params.output,
    max_chars: params.maxChars,
  });
}

/** 5.3 통합기 프롬프트를 생성한다. */
export function buildMergerPrompt(params: {
  goal: string;
  results: Array<{ taskId: string; title: string; slotId: number | null; siteId: string; output: string }>;
}): string {
  const formattedResults = params.results
    .map(
      (r) =>
        `### ${r.taskId} ${r.title} (슬롯 ${r.slotId ?? '-'} · ${r.siteId})\n${r.output}`
    )
    .join('\n\n');

  const template = `아래는 하위작업 결과다. 하나의 완성본으로 통합하라.
규칙: 중복 제거. 서로 모순되면 [충돌] 표시 후 근거 비교. 빠진 항목은 [누락] 표시. 원문에 없는 내용 추가 금지.
목표: {{goal}}
{{results}}
마지막 줄에 정확히 <<END:MERGE>> 를 출력하라.`;

  return interpolate(template, {
    goal: params.goal,
    results: formattedResults,
  });
}

/** 5.4 토론(A~E) 단계별 프롬프트를 생성한다. */
export function buildDebateStagePrompt(
  stage: 'A' | 'B' | 'C' | 'D' | 'E',
  params: {
    goal: string;
    draftA?: string;
    critiqueB?: string;
    verdictC?: string;
    reverseCheckD?: string;
    rejectionFeedback?: string;
  }
): string {
  if (stage === 'A') {
    return `목표에 대한 완전하고 구조화된 결과물을 한국어로 작성하라.\n목표: ${params.goal}\n마지막 줄에 정확히 <<END:A>> 를 출력하라.`;
  }
  if (stage === 'B') {
    const extra = params.rejectionFeedback
      ? `\n이전 라운드 거부·역검증 지적 사항(반드시 재검토):\n${params.rejectionFeedback}\n`
      : '';
    return `아래 A 작성본의 오류·누락·근거 없는 주장을 항목별로 지적하라. 칭찬 금지. 문제가 없으면 빈 배열 []만 출력하라.${extra}\nA 작성본:\n${params.draftA ?? ''}\n형식: JSON 배열 [{"issue":"string","where":"string","why":"string"}]\n마지막 줄에 정확히 <<END:B>> 를 출력하라.`;
  }
  if (stage === 'C') {
    return `A 작성본과 B 반박 목록을 비교해 쟁점별 채택/기각 판정표와 근거를 제시하고, 채택된 수정사항을 모두 반영한 전체본을 작성하라.\n목표: ${params.goal}\nA 작성본:\n${params.draftA ?? ''}\nB 반박:\n${params.critiqueB ?? ''}\n마지막 줄에 정확히 <<END:C>> 를 출력하라.`;
  }
  if (stage === 'D') {
    return `아래 C 전체본을 결론→전제 순서로 역추적하여 숨은 가정·부작용·논리 비약을 지적하라. 문제가 전혀 없으면 정확히 "이상없음" 한 줄만 출력하라.\nC 전체본:\n${params.verdictC ?? ''}\n마지막 줄에 정확히 <<END:D>> 를 출력하라.`;
  }
  return `아래 C 전체본과 D 역검증 결과를 읽고 최종 승인 여부를 판단하라. 승인 시 정확히 "서명", 거절 시 "거부: 사유 한 줄" 형식으로 출력하라.\nC 전체본:\n${params.verdictC ?? ''}\nD 역검증:\n${params.reverseCheckD ?? ''}\n마지막 줄에 정확히 <<END:E>> 를 출력하라.`;
}

/** 1/9 초절약 분해기 프롬프트: 보일러플레이트 70% 제거, 슬롯별 초압축 max_chars 강제. */
export function buildCompactPlannerPrompt(params: {
  goal: string;
  maxTasks: number;
  skillTags: string[];
  roleRoster?: string;
  workerMaxChars: number;
}): string {
  const roster = params.roleRoster ? `팀:${params.roleRoster}\n` : '';
  return `JSON만 출력(설명금지). 최대 ${params.maxTasks}개 비중복 병렬 분해. 각 max_chars<=${params.workerMaxChars}.
태그:${params.skillTags.join(',')}
${roster}형식:{"goal":"요약","subtasks":[{"id":"T1","title":"제목","instruction":"핵심지시 1문장","skills":["tag"],"depends_on":[],"output":"markdown","max_chars":${params.workerMaxChars}}]}
목표:${params.goal}`;
}

/** 1/9 초절약 작업자 프롬프트: 전체 목표 대신 1줄 앵커 + 압축 의존성 + 텔레그래픽 불릿 출력 강제. */
export function buildCompactWorkerPrompt(params: {
  id: string;
  title: string;
  goalAnchor: string;
  depsText: string;
  instruction: string;
  maxChars: number;
  roleLabel?: string;
}): string {
  const depBlock = params.depsText.trim() ? `\n참고:\n${params.depsText.trim()}` : '';
  const roleTag = params.roleLabel ? `[${params.roleLabel}]` : '';
  return `${params.id}${roleTag} ${params.title}
앵커:${params.goalAnchor}${depBlock}
지시:${params.instruction}
규칙:인사·서론·반복 금지. 핵심 불릿 2~3개만 완결된 한국어 문장으로 ${params.maxChars}자 이내 작성(단어·문장 중간 절단 금지). 끝줄 <<END:${params.id}>>`;
}

/** 1/9 초절약 통합기 프롬프트: 로컬 사전 압축된 델타 결과만 병합. */
export function buildCompactMergerPrompt(params: {
  goalAnchor: string;
  results: Array<{ taskId: string; title: string; output: string }>;
  maxChars: number;
}): string {
  const body = params.results.map((r) => `[${r.taskId}:${r.title}]\n${r.output}`).join('\n');
  return `중복제거 통합(모순=[충돌],누락=[누락],추측금지,${params.maxChars}자 이내,핵심 구조화).
목표:${params.goalAnchor}
${body}
끝줄 <<END:MERGE>>`;
}

