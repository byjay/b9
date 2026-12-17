/**
 * 보정 모드용 안정 CSS 셀렉터 생성기 (명세 3.6)
 * 우선순위: data-testid > 안정 id > aria-label > role+접근성이름 > 안정 클래스 > 구조 경로(최대 4단계)
 */

export interface DomElementDescriptor {
  tagName: string;
  dataTestId?: string;
  id?: string;
  ariaLabel?: string;
  role?: string;
  accessibleName?: string;
  classList?: string[];
  /** 상위 요소부터 현재 요소까지의 구조 경로(최대 4단계 사용) */
  structuralPath?: string[];
}

/** CSS-in-JS 해시 클래스나 동적 생성 ID처럼 불안정한 식별자인지 판별한다. */
export function isHashedOrUnstableIdentifier(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  // 숫자 포함 id 또는 css-xxxx / sc-xxxx / Mui-xxxx-123 / 임의 6자 이상 영숫자 해시 패턴 제외
  if (/\d/.test(trimmed)) return true;
  if (/^(css|sc|emotion|tw|jsx)-[a-z0-9_-]+$/i.test(trimmed)) return true;
  if (/^[a-f0-9]{6,}$/i.test(trimmed)) return true;
  return false;
}

/** 안정 클래스(해시형 클래스·유틸리티 클래스 제외)를 필터링한다. */
export function filterStableClasses(classList: string[]): string[] {
  return classList.filter((cls) => {
    const c = cls.trim();
    if (!c || c.length < 3) return false;
    if (isHashedOrUnstableIdentifier(c)) return false;
    // Tailwind 단축 유틸리티(flex, p-4, text-sm 등) 제외
    if (/^(flex|grid|block|inline|hidden|relative|absolute|fixed|w-|h-|p-|px-|py-|m-|mx-|my-|bg-|text-|border|rounded|gap-|items-|justify-)/.test(c)) {
      return false;
    }
    return /^[a-zA-Z][a-zA-Z0-9_-]*$/.test(c);
  });
}

function escapeAttrValue(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/** DOM 요소 메타데이터로부터 우선순위 규칙에 따른 최적의 안정 CSS 셀렉터를 생성한다. */
export function generateRobustSelector(desc: DomElementDescriptor): {
  selector: string;
  strategy: 'data-testid' | 'id' | 'aria-label' | 'role' | 'class' | 'structure';
  confidence: number;
} {
  const tag = desc.tagName.toLowerCase();

  // 1순위: data-testid
  if (desc.dataTestId && desc.dataTestId.trim()) {
    return {
      selector: `[data-testid="${escapeAttrValue(desc.dataTestId.trim())}"]`,
      strategy: 'data-testid',
      confidence: 0.98,
    };
  }

  // 2순위: 숫자·해시가 없는 안정 id
  if (desc.id && !isHashedOrUnstableIdentifier(desc.id)) {
    return {
      selector: `#${desc.id.trim()}`,
      strategy: 'id',
      confidence: 0.94,
    };
  }

  // 3순위: aria-label
  if (desc.ariaLabel && desc.ariaLabel.trim()) {
    return {
      selector: `${tag}[aria-label="${escapeAttrValue(desc.ariaLabel.trim())}"]`,
      strategy: 'aria-label',
      confidence: 0.9,
    };
  }

  // 4순위: role + 접근성 이름
  if (desc.role && desc.role.trim()) {
    if (desc.accessibleName && desc.accessibleName.trim()) {
      return {
        selector: `[role="${escapeAttrValue(desc.role.trim())}"][aria-label="${escapeAttrValue(desc.accessibleName.trim())}"]`,
        strategy: 'role',
        confidence: 0.85,
      };
    }
    return {
      selector: `${tag}[role="${escapeAttrValue(desc.role.trim())}"]`,
      strategy: 'role',
      confidence: 0.78,
    };
  }

  // 5순위: 안정 클래스
  const stableClasses = filterStableClasses(desc.classList ?? []);
  if (stableClasses.length > 0) {
    return {
      selector: `${tag}.${stableClasses.slice(0, 2).join('.')}`,
      strategy: 'class',
      confidence: 0.74,
    };
  }

  // 6순위: 구조 경로(최대 4단계)
  const segments = (desc.structuralPath ?? [tag]).slice(-4);
  return {
    selector: segments.join(' > '),
    strategy: 'structure',
    confidence: 0.6,
  };
}
