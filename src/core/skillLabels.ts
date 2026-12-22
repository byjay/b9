/**
 * 클라이언트 번들에서 Zod 의존성을 분리하기 위한 순수 스킬 상수·경로 검증 모듈
 */
export const ALL_SKILL_TAGS = [
  'planning',
  'research',
  'coding',
  'architecture',
  'design',
  'marketing',
  'build',
  'review',
  'writing',
  'analysis',
  'translation',
  'qa',
  'general',
] as const;

export const SKILL_LABELS: Record<string, string> = {
  planning: '기획·분해',
  research: '리서치',
  coding: '개발·구현',
  architecture: '아키텍처',
  design: '디자인·UX',
  marketing: '마케팅·그로스',
  build: '빌드·배포',
  review: '감리·검증',
  writing: '문서·카피',
  analysis: '데이터 분석',
  translation: '번역·요약',
  qa: 'QA·테스트',
  general: '범용',
};

const ALLOWED_CHROMIUM_EXE_RE =
  /(?:^|\\)(chrome|msedge|whale|brave|vivaldi|opera|launcher|arc|chromium|thorium|yandex|browser|sidekick|iridium|supermium|cent)\.exe$/i;
const ALLOWED_ANY_WIN_BROWSER_EXE_RE =
  /(?:^|\\)(chrome|msedge|whale|brave|vivaldi|opera|launcher|arc|chromium|thorium|yandex|browser|sidekick|iridium|supermium|cent|firefox|librewolf|waterfox|zen|floorp|palemoon)\.exe$/i;
const ALLOWED_POSIX_BROWSER_RE =
  /^\/(?:usr|opt|snap|Applications|var\/lib\/flatpak)\/[A-Za-z0-9._/ +-]*(?:chrome|chromium|msedge|edge|whale|brave|vivaldi|opera|firefox|librewolf|waterfox|zen|arc)(?:[A-Za-z0-9._-]*)?$/i;
const SAFE_WINDOWS_ROOT_RE =
  /^(?:[A-Za-z]:\\|%(?:ProgramFiles|ProgramFiles\(x86\)|LOCALAPPDATA|APPDATA)%\\)/i;

/**
 * Windows 배치 런처에 주입될 브라우저 실행 경로가 안전한 로컬 크로미움 브라우저인지 검증한다.
 * UNC 경로(\\\\host\\share), 경로 탐색(..), cmd/powershell 등 비브라우저 실행파일을 차단한다.
 */
export function isSafeChromiumBrowserPath(rawPath: string): boolean {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.length > 300) return false;
  if (/[\r\n"&|<>^!;`$|]/.test(trimmed)) return false;
  if (/^(\\\\|\/\/)/.test(trimmed)) return false;
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(trimmed)) return false;
  if (!SAFE_WINDOWS_ROOT_RE.test(trimmed)) return false;
  return ALLOWED_CHROMIUM_EXE_RE.test(trimmed);
}

/**
 * PC 설치 브라우저 검색/가져오기/사용자 등록에서 허용되는 안전한 로컬 브라우저 실행 경로인지 검증한다.
 * Chromium 계열뿐 아니라 Firefox/Zen/LibreWolf 등 Gecko 브라우저 및 Linux/macOS 로컬 브라우저 경로도 허용하되,
 * UNC 경로, 경로 탐색(..), 셸/스크립트 실행파일(cmd/powershell 등)은 엄격히 차단한다.
 */
export function isSafeDetectedBrowserPath(rawPath: string): boolean {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.length > 300) return false;
  if (/[\r\n"&|<>^!;`$]/.test(trimmed)) return false;
  if (/^(\\\\|\/\/)/.test(trimmed)) return false;
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(trimmed)) return false;
  if (SAFE_WINDOWS_ROOT_RE.test(trimmed)) {
    return ALLOWED_ANY_WIN_BROWSER_EXE_RE.test(trimmed);
  }
  return ALLOWED_POSIX_BROWSER_RE.test(trimmed);
}
