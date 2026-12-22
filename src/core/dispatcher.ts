/**
 * 점수 기반 탐욕 배정기 및 슬롯 통계 EMA 학습기 (명세 4.4, 4.6)
 * score(p,t) = 0.45*S + 0.20*R - 0.15*L - 0.10*T - 0.10*F + P
 */
import type { DispatchWeights, SlotConfig, SlotRuntime, SlotStats } from './types.ts';

export interface DispatchCandidateInput {
  slot: SlotConfig;
  runtime: SlotRuntime;
  stats: SlotStats;
}

export interface DispatchTaskSpec {
  id: string;
  skills: string[];
  failedSlots?: number[];
  pinnedSlotId?: number | null;
  forbiddenSlotIds?: number[];
}

export interface DispatchScoreBreakdown {
  slotId: number;
  score: number;
  S: number;
  R: number;
  L: number;
  T: number;
  F: number;
  P: number;
  excludedReason?: string;
}

export const DEFAULT_DISPATCH_WEIGHTS: DispatchWeights = {
  S: 0.45,
  R: 0.2,
  L: 0.15,
  T: 0.1,
  F: 0.1,
};

/** 특정 슬롯과 하위작업 간의 배정 점수와 항목별 내역을 계산한다. */
export function scoreSlotForTask(
  candidate: DispatchCandidateInput,
  task: DispatchTaskSpec,
  maxEmaLatencyMs: number,
  weights: DispatchWeights = DEFAULT_DISPATCH_WEIGHTS
): DispatchScoreBreakdown {
  const { slot, runtime, stats } = candidate;

  // 후보 제외 규칙 (명세 4.4)
  if (!slot.enabled) {
    return { slotId: slot.id, score: -Infinity, S: 0, R: 0, L: 0, T: 0, F: 0, P: -Infinity, excludedReason: '비활성 슬롯' };
  }
  if (runtime.state !== 'READY') {
    return { slotId: slot.id, score: -Infinity, S: 0, R: 0, L: 0, T: 0, F: 0, P: -Infinity, excludedReason: `상태가 READY 아님(${runtime.state})` };
  }
  if (runtime.hourlyUsed >= slot.hourlyCap) {
    return { slotId: slot.id, score: -Infinity, S: 0, R: 0, L: 0, T: 0, F: 0, P: -Infinity, excludedReason: `시간당 한도 초과(${runtime.hourlyUsed}/${slot.hourlyCap})` };
  }
  if (task.failedSlots?.includes(slot.id)) {
    return { slotId: slot.id, score: -Infinity, S: 0, R: 0, L: 0, T: 0, F: 0, P: -Infinity, excludedReason: '동일 작업 기실패 슬롯' };
  }
  if (task.forbiddenSlotIds?.includes(slot.id)) {
    return { slotId: slot.id, score: -Infinity, S: 0, R: 0, L: 0, T: 0, F: 0, P: -Infinity, excludedReason: '사용자 금지 슬롯' };
  }

  // S: 능력 일치도 (교집합 / task.skills 수, 비어 있으면 0.5)
  let S = 0.5;
  if (task.skills.length > 0) {
    const slotSkills = new Set(slot.skills.map((s) => s.toLowerCase()));
    const matches = task.skills.filter((s) => slotSkills.has(s.toLowerCase())).length;
    S = matches / task.skills.length;
  }

  // R: 라플라스 스무딩 성공률 (성공 + 1) / (성공 + 실패 + 2)
  const R = (stats.success + 1) / (stats.success + stats.fail + 2);

  // L: 현재 부하 = 진행 중 Task 수 / 동시 처리 한도
  const L = runtime.activeTasks / Math.max(1, slot.concurrency);

  // T: 지연 비율 = 슬롯 EMA / 전체 슬롯 최대 EMA
  const slotEma = stats.emaLatencyMs ?? (maxEmaLatencyMs > 0 ? maxEmaLatencyMs * 0.5 : 0);
  const T = maxEmaLatencyMs > 0 ? Math.min(1, slotEma / maxEmaLatencyMs) : 0;

  // F: 최근 10건 중 실패 비율
  const recent = stats.recent.slice(-10);
  const F =
    recent.length > 0
      ? recent.filter((v) => v === 0).length / recent.length
      : 0;

  // P: 사용자 지정 (고정 +10, 금지 -Infinity는 위에서 제외 처리됨)
  const P = task.pinnedSlotId === slot.id ? 10 : 0;

  const rawScore =
    weights.S * S +
    weights.R * R -
    weights.L * L -
    weights.T * T -
    weights.F * F +
    P;

  return {
    slotId: slot.id,
    score: Number(rawScore.toFixed(6)),
    S,
    R,
    L,
    T,
    F,
    P,
  };
}

/** 후보 슬롯 목록에서 최고 점수를 얻은 슬롯을 선정하며 동점 시 가장 오래 쉰 슬롯(LRU)을 우선한다. */
export function selectBestSlot(
  candidates: DispatchCandidateInput[],
  task: DispatchTaskSpec,
  weights: DispatchWeights = DEFAULT_DISPATCH_WEIGHTS
): { selected: DispatchScoreBreakdown | null; rankings: DispatchScoreBreakdown[] } {
  const maxEma = candidates.reduce((acc, c) => {
    const ema = c.stats.emaLatencyMs ?? 0;
    return ema > acc ? ema : acc;
  }, 0);

  const scored = candidates.map((c) => ({
    breakdown: scoreSlotForTask(c, task, maxEma, weights),
    lastUsedAt: c.runtime.lastUsedAt,
  }));

  const eligible = scored.filter((item) => Number.isFinite(item.breakdown.score));

  eligible.sort((a, b) => {
    if (b.breakdown.score !== a.breakdown.score) {
      return b.breakdown.score - a.breakdown.score;
    }
    // 동점: 가장 오래 쉰 슬롯(LRU: lastUsedAt이 작은 순)
    if (a.lastUsedAt !== b.lastUsedAt) {
      return a.lastUsedAt - b.lastUsedAt;
    }
    return a.breakdown.slotId - b.breakdown.slotId;
  });

  return {
    selected: eligible.length > 0 ? eligible[0].breakdown : null,
    rankings: scored
      .map((s) => s.breakdown)
      .sort((a, b) => {
        if (!Number.isFinite(a.score) && !Number.isFinite(b.score)) return a.slotId - b.slotId;
        if (!Number.isFinite(a.score)) return 1;
        if (!Number.isFinite(b.score)) return -1;
        return b.score - a.score;
      }),
  };
}

/** Task 완료 또는 사용자 피드백 결과를 slot_stats(EMA α=0.3, 최근 10건)에 반영한다. */
export function updateSlotStats(
  current: SlotStats,
  outcome: { success: boolean; latencyMs?: number }
): SlotStats {
  const alpha = 0.3;
  const nextSuccess = current.success + (outcome.success ? 1 : 0);
  const nextFail = current.fail + (outcome.success ? 0 : 1);
  const nextRecent = [...current.recent, outcome.success ? 1 : 0].slice(-10);

  let nextEma = current.emaLatencyMs;
  if (typeof outcome.latencyMs === 'number' && outcome.latencyMs >= 0) {
    nextEma =
      current.emaLatencyMs === null
        ? outcome.latencyMs
        : Math.round((alpha * outcome.latencyMs + (1 - alpha) * current.emaLatencyMs) * 10) / 10;
  }

  return {
    slotId: current.slotId,
    success: nextSuccess,
    fail: nextFail,
    emaLatencyMs: nextEma,
    recent: nextRecent,
    updatedAt: Date.now(),
  };
}
