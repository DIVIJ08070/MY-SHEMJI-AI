// Never-throw guard list (SPEC §9 FR-E4, DESIGN §5.6/§5.8). Some elements must NEVER be
// hidden, or the page would be bricked: the document roots, Momo's own overlay UI, a critical
// fixed/sticky top nav, and any container so large it is effectively the page shell. Throwing is
// only offered/allowed for elements this module clears.
//
// Layout access (rect / computed position / viewport) is injected via `GuardEnv` so the pure
// decision logic is unit-testable off-browser (jsdom returns zeros for `getBoundingClientRect`
// and '' for computed `position`); production defaults bind the real DOM globals.

/** Why a target was refused (each pairs with an icon + text label in the UI — DESIGN §7.3). */
export type GuardReason = 'root' | 'own-ui' | 'fixed-nav' | 'too-big';

export interface GuardResult {
  /** True when the element is safe to throw. */
  throwable: boolean;
  reason?: GuardReason;
  /** User-facing nudge (DESIGN §5.6 "Can't throw that" / §9 "too big to throw"). */
  message?: string;
}

/** A minimal rect shape (a real `DOMRect` satisfies this). */
export interface GuardRect {
  top: number;
  left: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

/** Injected layout access so the guard runs identically in the content script and in tests. */
export interface GuardEnv {
  rect(el: Element): GuardRect;
  /** Computed `position` value (`static` | `fixed` | `sticky` | …). */
  position(el: Element): string;
  viewport(): { vw: number; vh: number };
}

// ── Heuristic thresholds (SPEC §9) ─────────────────────────────────────────
/** A critical fixed nav spans ≥60% of the viewport width. */
export const FIXED_NAV_MIN_WIDTH_RATIO = 0.6;
/** …and sits within 8px of the top edge. */
export const FIXED_NAV_MAX_TOP = 8;
/** A container covering ≥85% of the viewport area is treated as the page shell. */
export const TOO_BIG_AREA_RATIO = 0.85;

const ROOT_TAGS = new Set(['HTML', 'BODY', 'HEAD']);
const NAV_TAGS = new Set(['HEADER', 'NAV']);
const NAV_ROLES = new Set(['banner', 'navigation']);

/** Live-DOM implementation of `GuardEnv`. */
export function defaultGuardEnv(): GuardEnv {
  return {
    rect: (el) => el.getBoundingClientRect(),
    position: (el) => {
      const view = el.ownerDocument?.defaultView ?? window;
      try {
        return view.getComputedStyle(el).position || 'static';
      } catch {
        return 'static';
      }
    },
    viewport: () => ({ vw: window.innerWidth || 0, vh: window.innerHeight || 0 }),
  };
}

/** True when `el` is Momo's own overlay host or lives inside it (never throw our own UI). */
export function isOwnUi(el: Element): boolean {
  if (el.hasAttribute?.('data-momo-overlay')) return true;
  return typeof el.closest === 'function' && el.closest('[data-momo-overlay]') !== null;
}

/**
 * Decide whether `el` may be thrown. Never mutates the DOM; pure over the injected `GuardEnv`.
 * Order matters: cheap identity checks first, then the layout-dependent heuristics.
 */
export function checkGuard(el: Element, env: GuardEnv = defaultGuardEnv()): GuardResult {
  // 1. Document roots — hiding these blanks the page.
  if (ROOT_TAGS.has(el.tagName)) {
    return { throwable: false, reason: 'root', message: "Can't throw that" };
  }

  // 2. Momo's own overlay/UI — must never turn on itself.
  if (isOwnUi(el)) {
    return { throwable: false, reason: 'own-ui', message: "Can't throw that" };
  }

  const { vw, vh } = env.viewport();
  const rect = env.rect(el);
  const position = env.position(el);

  // 3. Critical fixed/sticky top nav — hiding the site chrome breaks navigation.
  const pinned = position === 'fixed' || position === 'sticky';
  const isNav = NAV_TAGS.has(el.tagName) || NAV_ROLES.has((el.getAttribute('role') || '').toLowerCase());
  const widthCovers = vw > 0 && rect.width >= vw * FIXED_NAV_MIN_WIDTH_RATIO;
  const atTop = rect.top <= FIXED_NAV_MAX_TOP;
  if (pinned && isNav && widthCovers && atTop) {
    return { throwable: false, reason: 'fixed-nav', message: "Can't throw that" };
  }

  // 4. Too-big container — likely <main>/page shell.
  if (vw > 0 && vh > 0) {
    const area = rect.width * rect.height;
    if (area >= vw * vh * TOO_BIG_AREA_RATIO) {
      return { throwable: false, reason: 'too-big', message: "That's too big to throw" };
    }
  }

  return { throwable: true };
}
