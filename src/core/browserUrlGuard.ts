/**
 * 라이브 내장 브라우저 URL · SSRF 보안 검증기 (순수 함수)
 * 서버 측 Chromium이 내부망(루프백·사설 IP·클라우드 메타데이터)이나 위험 스킴에 접근하지 못하도록 차단합니다.
 */

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  '0.0.0.0',
  '::1',
  '[::1]',
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
]);

/** IPv4 또는 IPv6 문자열이 루프백·사설·링크로컬·메타데이터 대역인지 판별한다. */
export function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean) return true;

  // IPv4-mapped IPv6 (::ffff:127.0.0.1 등)
  const v4Mapped = clean.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (v4Mapped) {
    return isPrivateOrReservedIp(v4Mapped[1]);
  }

  // IPv4 검사
  const v4 = clean.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b, c, d] = [Number(v4[1]), Number(v4[2]), Number(v4[3]), Number(v4[4])];
    if ([a, b, c, d].some((n) => n < 0 || n > 255)) return true;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a >= 224) return true; // multicast / reserved
    return false;
  }

  // IPv6 검사
  if (clean.includes(':')) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('fc') || clean.startsWith('fd')) return true; // fc00::/7 ULA
    if (/^fe[89ab]/i.test(clean)) return true; // fe80::/10 link-local
    if (clean.startsWith('ff')) return true; // multicast
    return false;
  }

  return false;
}

/** 호스트명이 내부·로컬·차단 대상인지 동기적으로 판별한다. */
export function isBlockedBrowserHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (!host) return true;
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  if (
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa')
  ) {
    return true;
  }
  // 10진수 단일 정수 IP 우회 (예: http://2130706433) 또는 16진수/8진수 IP 차단
  if (/^(0x[0-9a-f]+|\d+)$/i.test(host)) return true;
  if (isPrivateOrReservedIp(host)) return true;
  return false;
}

/**
 * 라이브 내장 브라우저로 이동할 URL이 안전한 공개 http/https 주소인지 검증한다.
 */
export function validateSafePublicBrowserUrl(
  rawUrl: string
): { ok: true; url: string; hostname: string } | { ok: false; error: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) {
    return { ok: false, error: '유효한 웹 주소를 입력해 주세요.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: '올바른 URL 형식이 아닙니다.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'http:// 또는 https:// 웹 주소만 열 수 있습니다.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: '인증 정보가 포함된 URL은 보안상 차단됩니다.' };
  }
  if (isBlockedBrowserHostname(parsed.hostname)) {
    return { ok: false, error: '로컬·내부망 주소는 내장 브라우저 보안 정책상 차단됩니다.' };
  }
  return { ok: true, url: parsed.toString(), hostname: parsed.hostname };
}
