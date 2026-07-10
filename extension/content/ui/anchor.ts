// Anchoring for the injected panels (DESIGN §2/§3.1/§3.2). Panels are `position:fixed` inside the
// closed shadow root (whose host has no transform, so `fixed` maps to viewport coordinates). Every
// panel is width-clamped in CSS; this module positions it so its box stays within
// [margin, viewport-margin] with NO horizontal page scroll (DESIGN global invariant): the chat
// window / insight bubble prefer to sit ABOVE their anchor (the mascot or the seated element),
// flip BELOW if they'd clip the top, and on compact (≤375) the chat DOCKS to the bottom-center.

import { useLayoutEffect, useRef } from 'preact/hooks';
import { BREAKPOINTS } from '@shared/constants';

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export type Placement = 'above' | 'top-center';

const MARGIN = 8;
const GAP = 8;
const BOTTOM_DOCK = 12;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** Place a `w×h` panel above `anchor` (flip below if it clips the top), clamped into the viewport. */
export function placeAbove(
  anchor: Rect,
  w: number,
  h: number,
  vw: number,
  vh: number,
): { left: number; top: number } {
  const left = clamp(anchor.left + anchor.width / 2 - w / 2, MARGIN, Math.max(MARGIN, vw - w - MARGIN));
  let top = anchor.top - GAP - h;
  if (top < MARGIN) top = anchor.top + anchor.height + GAP; // flip below
  top = clamp(top, MARGIN, Math.max(MARGIN, vh - h - MARGIN));
  return { left, top };
}

/** The full position for a panel given its measured size, an anchor getter, and a placement. */
export function computePosition(
  placement: Placement,
  getAnchor: () => Rect,
  w: number,
  h: number,
  vw: number,
  vh: number,
): { left: number; top: number } {
  const compact = vw <= BREAKPOINTS.mobile;
  if (placement === 'top-center') {
    return { left: clamp(vw / 2 - w / 2, MARGIN, Math.max(MARGIN, vw - w - MARGIN)), top: 16 };
  }
  if (compact) {
    // Compact: dock to the bottom-center so the panel never leaves the viewport (DESIGN §3.1).
    return {
      left: clamp(vw / 2 - w / 2, MARGIN, Math.max(MARGIN, vw - w - MARGIN)),
      top: clamp(vh - h - BOTTOM_DOCK, MARGIN, Math.max(MARGIN, vh - h - MARGIN)),
    };
  }
  return placeAbove(getAnchor(), w, h, vw, vh);
}

/**
 * Keep `ref` positioned against `getAnchor` with `placement`. Repositions on every render (so a
 * panel that grows while streaming re-anchors, keeping its edge near the anchor) and on
 * scroll/resize (so it follows the mascot/element through the page). rAF-throttled.
 */
export function useAnchoredPosition(
  ref: { current: HTMLElement | null },
  getAnchor: () => Rect,
  placement: Placement,
): void {
  const placeRef = useRef<() => void>(() => {});
  placeRef.current = () => {
    const node = ref.current;
    if (!node) return;
    const { left, top } = computePosition(
      placement,
      getAnchor,
      node.offsetWidth,
      node.offsetHeight,
      window.innerWidth,
      window.innerHeight,
    );
    node.style.left = `${Math.round(left)}px`;
    node.style.top = `${Math.round(top)}px`;
  };

  // Re-place after every render (content growth during streaming).
  useLayoutEffect(() => {
    placeRef.current();
  });

  // Install viewport listeners once.
  useLayoutEffect(() => {
    let raf = 0;
    const schedule = (): void => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => placeRef.current());
    };
    window.addEventListener('resize', schedule, { passive: true });
    window.addEventListener('scroll', schedule, { passive: true, capture: true });
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
    };
  }, []);
}
