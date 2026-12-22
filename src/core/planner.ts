/**
 * 작업 분해기 JSON 추출·Zod 검증 및 Kahn 위상정렬 순환 검출 (명세 4.3)
 */
import { PlanSchema, type SubtaskSpec } from './types.ts';

export interface ParsedPlanResult {
  ok: true;
  goal: string;
  subtasks: SubtaskSpec[];
  waves: SubtaskSpec[][];
}

export interface ParsedPlanError {
  ok: false;
  error: string;
}

/** AI 텍스트 응답에서 첫 ```json 코드블록 또는 짝이 맞는 첫 { ... } JSON 문자열을 추출한다. */
export function extractJsonFromResponse(rawText: string): string | null {
  const fencedMatch = rawText.match(/```json\s*([\s\S]*?)```/i);
  if (fencedMatch && fencedMatch[1].trim()) {
    return fencedMatch[1].trim();
  }

  const firstBrace = rawText.indexOf('{');
  if (firstBrace === -1) return null;

  let depth = 0;
  let inString = false;
  let escapeNext = false;

  for (let i = firstBrace; i < rawText.length; i++) {
    const ch = rawText[i];
    if (escapeNext) {
      escapeNext = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escapeNext = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;

    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return rawText.slice(firstBrace, i + 1);
      }
    }
  }

  return null;
}

/** Kahn 위상정렬 알고리즘으로 순환 의존성을 검출하고 병렬 실행 웨이브(Wave) 배열을 계산한다. */
export function computeExecutionWaves(
  subtasks: SubtaskSpec[]
): { ok: true; waves: SubtaskSpec[][] } | { ok: false; error: string } {
  const idMap = new Map<string, SubtaskSpec>();
  for (const task of subtasks) {
    if (idMap.has(task.id)) {
      return { ok: false, error: `중복된 하위작업 ID가 존재합니다: ${task.id}` };
    }
    idMap.set(task.id, task);
  }

  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();

  for (const task of subtasks) {
    inDegree.set(task.id, 0);
    adjacency.set(task.id, []);
  }

  for (const task of subtasks) {
    for (const dep of task.depends_on) {
      if (!idMap.has(dep)) {
        return {
          ok: false,
          error: `하위작업 ${task.id}가 존재하지 않는 선행 작업(${dep})을 참조합니다.`,
        };
      }
      if (dep === task.id) {
        return {
          ok: false,
          error: `하위작업 ${task.id}가 자기 자신을 순환 참조합니다.`,
        };
      }
      adjacency.get(dep)!.push(task.id);
      inDegree.set(task.id, (inDegree.get(task.id) ?? 0) + 1);
    }
  }

  const waves: SubtaskSpec[][] = [];
  let remaining = subtasks.length;
  let currentQueue = subtasks.filter((t) => inDegree.get(t.id) === 0);

  while (currentQueue.length > 0) {
    waves.push(currentQueue);
    const nextQueue: SubtaskSpec[] = [];

    for (const node of currentQueue) {
      remaining -= 1;
      for (const neighborId of adjacency.get(node.id) ?? []) {
        const nextDeg = (inDegree.get(neighborId) ?? 1) - 1;
        inDegree.set(neighborId, nextDeg);
        if (nextDeg === 0) {
          nextQueue.push(idMap.get(neighborId)!);
        }
      }
    }
    currentQueue = nextQueue;
  }

  if (remaining > 0) {
    return { ok: false, error: '하위작업 의존성 그래프에 순환(Cycle)이 감지되었습니다.' };
  }

  return { ok: true, waves };
}

/** 지휘 슬롯의 원시 출력에서 작업 분해 JSON을 추출하고 스키마·의존성·순환을 검증한다. */
export function parseAndValidatePlan(
  rawText: string,
  maxTasks = 8
): ParsedPlanResult | ParsedPlanError {
  const jsonStr = extractJsonFromResponse(rawText);
  if (!jsonStr) {
    return { ok: false, error: '응답에서 유효한 JSON 객체를 찾을 수 없습니다.' };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(jsonStr);
  } catch (err) {
    return {
      ok: false,
      error: `JSON 구문 파싱 실패: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const validation = PlanSchema.safeParse(parsedJson);
  if (!validation.success) {
    const issueMsg = validation.error.issues
      .map((i) => `${i.path.join('.') || 'root'}: ${i.message}`)
      .join('; ');
    return { ok: false, error: `PlanSchema 검증 실패: ${issueMsg}` };
  }

  if (validation.data.subtasks.length > maxTasks) {
    return {
      ok: false,
      error: `하위작업 수(${validation.data.subtasks.length})가 maxTasks(${maxTasks})를 초과했습니다.`,
    };
  }

  const topo = computeExecutionWaves(validation.data.subtasks);
  if (!topo.ok) {
    return topo;
  }

  return {
    ok: true,
    goal: validation.data.goal,
    subtasks: validation.data.subtasks,
    waves: topo.waves,
  };
}
