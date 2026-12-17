/**
 * 웹 어댑터 응답 완료 판정 엔진 (명세 3.3): S1~S4 복합 진리표 및 종결 마커 오탐 방지
 */

export interface CompletionSnapshot {
  taskId: string;
  /** 마지막 응답 말풍선 요소(response 셀렉터 마지막 매치)의 순수 텍스트 */
  lastResponseText: string;
  /** S2: 중지 버튼이 보였다가 사라졌는지 여부 */
  stopButtonDisappeared: boolean;
  /** S3: 전송 버튼이 다시 활성화되었는지 여부 */
  sendButtonReenabled: boolean;
  /** 마지막 응답 텍스트가 변하지 않고 유지된 시간(ms) */
  stableDurationMs: number;
  /** 전체 경과 시간(ms) */
  elapsedMs: number;
  /** 기본 안정 판정 기준(ms, 기본 2500) */
  stableMs: number;
  /** 하드 타임아웃(ms, 기본 300000) */
  hardTimeoutMs: number;
}

export interface CompletionEvaluation {
  done: boolean;
  reason: 'MARKER' | 'SIGNALS' | 'STABLE' | 'TIMEOUT' | 'PENDING';
  signals: {
    s1Marker: boolean;
    s2StopDone: boolean;
    s3SendEnabled: boolean;
    s4Stable: boolean;
  };
  elapsedMs: number;
}

/** 마지막 응답 요소의 끝부분이 정확히 <<END:taskId>> 종결 마커로 끝나는지 검사한다(프롬프트 본문 오탐 방지). */
export function hasEndMarkerAtTail(lastResponseText: string, taskId: string): boolean {
  const trimmed = lastResponseText.trimEnd();
  const marker = `<<END:${taskId}>>`;
  if (!trimmed.endsWith(marker)) return false;

  // 응답 본문이 지시문 원문 그대로 에코되어 끝난 경우가 아니라 실제 끝 마커인지 확인
  const withoutMarker = trimmed.slice(0, -marker.length).trim();
  return withoutMarker.length > 0;
}

/** 추출된 응답 본문에서 끝부분의 종결 마커를 제거한다. */
export function stripEndMarker(text: string, taskId: string): string {
  const marker = `<<END:${taskId}>>`;
  const trimmed = text.trimEnd();
  if (trimmed.endsWith(marker)) {
    return trimmed.slice(0, -marker.length).trim();
  }
  return text.trim();
}

/** S1~S4 네 가지 신호를 결합해 응답 생성 완료 여부를 판정한다. */
export function evaluateCompletion(snap: CompletionSnapshot): CompletionEvaluation {
  const s1Marker = hasEndMarkerAtTail(snap.lastResponseText, snap.taskId);
  const s2StopDone = snap.stopButtonDisappeared;
  const s3SendEnabled = snap.sendButtonReenabled;
  const s4Stable = snap.stableDurationMs >= snap.stableMs;

  if (s1Marker) {
    return {
      done: true,
      reason: 'MARKER',
      signals: { s1Marker, s2StopDone, s3SendEnabled, s4Stable },
      elapsedMs: snap.elapsedMs,
    };
  }

  if ((s2StopDone || s3SendEnabled) && s4Stable) {
    return {
      done: true,
      reason: 'SIGNALS',
      signals: { s1Marker, s2StopDone, s3SendEnabled, s4Stable },
      elapsedMs: snap.elapsedMs,
    };
  }

  if (snap.stableDurationMs >= snap.stableMs * 3) {
    return {
      done: true,
      reason: 'STABLE',
      signals: { s1Marker, s2StopDone, s3SendEnabled, s4Stable },
      elapsedMs: snap.elapsedMs,
    };
  }

  if (snap.elapsedMs >= snap.hardTimeoutMs) {
    return {
      done: true,
      reason: 'TIMEOUT',
      signals: { s1Marker, s2StopDone, s3SendEnabled, s4Stable },
      elapsedMs: snap.elapsedMs,
    };
  }

  return {
    done: false,
    reason: 'PENDING',
    signals: { s1Marker, s2StopDone, s3SendEnabled, s4Stable },
    elapsedMs: snap.elapsedMs,
  };
}
