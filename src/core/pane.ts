/**
 * 패널 상태머신 (명세 4.2): 허용 표(ALLOWED_TRANSITIONS) 외의 전이는 예외를 발생시킨다.
 */
import type { PaneState } from './types.ts';

export const ALLOWED_TRANSITIONS: Record<PaneState, PaneState[]> = {
  OFFLINE: ['LAUNCHING', 'ERROR'],
  LAUNCHING: ['CONNECTING', 'PAUSED', 'ERROR', 'OFFLINE'],
  CONNECTING: ['LOGIN_REQUIRED', 'CALIBRATION_NEEDED', 'READY', 'PAUSED', 'ERROR', 'OFFLINE'],
  LOGIN_REQUIRED: ['READY', 'PAUSED', 'ERROR', 'OFFLINE'],
  CALIBRATION_NEEDED: ['READY', 'PAUSED', 'ERROR', 'OFFLINE'],
  READY: ['SENDING', 'PAUSED', 'LOGIN_REQUIRED', 'CALIBRATION_NEEDED', 'ERROR', 'OFFLINE'],
  SENDING: ['GENERATING', 'PAUSED', 'READY', 'ERROR', 'OFFLINE'],
  GENERATING: ['EXTRACTING', 'READY', 'PAUSED', 'ERROR', 'OFFLINE'],
  EXTRACTING: ['READY', 'PAUSED', 'ERROR', 'OFFLINE'],
  PAUSED: ['READY', 'ERROR', 'OFFLINE'],
  ERROR: ['LAUNCHING', 'OFFLINE'],
};

/** 현재 상태에서 목표 상태로의 전이가 상태머신 규격상 허용되는지 검사한다. */
export function canTransitionPaneState(from: PaneState, to: PaneState): boolean {
  if (from === to) return true;
  return ALLOWED_TRANSITIONS[from].includes(to);
}

/** 상태 전이를 수행하며 허용되지 않은 전이 시 명확한 한국어 오류를 던진다. */
export function assertPaneTransition(from: PaneState, to: PaneState): PaneState {
  if (!canTransitionPaneState(from, to)) {
    throw new Error(`허용되지 않은 패널 상태 전이입니다: ${from} → ${to}`);
  }
  return to;
}

/** 상태별 한국어 라벨을 반환한다. */
export const PANE_STATE_LABELS: Record<PaneState, string> = {
  OFFLINE: '오프라인',
  LAUNCHING: '브라우저 기동 중',
  CONNECTING: 'CDP 연결 중',
  LOGIN_REQUIRED: '로그인 필요',
  CALIBRATION_NEEDED: '셀렉터 보정 필요',
  READY: '대기 완료',
  SENDING: '프롬프트 전송 중',
  GENERATING: '응답 생성 중',
  EXTRACTING: '결과 추출 중',
  PAUSED: '일시정지',
  ERROR: '오류',
};
