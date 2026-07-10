// Throw → hide → restore controller (SPEC §9 FR-E1/E2/E3, DESIGN §5.7). The mascot leaps to the
// target (`jumpTo(el,'grab')`), grabs it, the element shakes and is hurled off-screen, and is then
// HIDDEN via `visibility:hidden` + `pointer-events:none` + a marker attribute — NEVER removed from
// the DOM (SPEC §3/§9: the page is never bricked; layout is preserved; restore is trivial).
//
// This module is the THROW half of the T7↔T8 seam: `throwController.throwElement(el)` is the clean
// entry point T8's analyze "Throw it away" verdict button calls (it must not duplicate this logic).
// It also drives the restore tray, persistent per-site rules (via T5), and re-application on
// revisit. Layout-affecting motion is bounded so it never introduces horizontal/downward page
// scroll (the hurl exits UPWARD and stays within the viewport width — DESIGN global invariant).
//
// The engine coupling is via a structural `ThrowMascot` interface (not the concrete `Mascot`
// class) so the controller is unit-testable with a fake mascot in jsdom.

import { checkGuard, type GuardResult } from '../picker/guard';
import { buildStableSelector } from '../picker/selector';
import { elementLabel } from '../picker/extract';
import type { RestoreTray } from './restore-tray';

/** Marker attribute placed on a hidden element (never deleted from the DOM). */
export const THROWN_MARKER = 'data-momo-thrown';

const shakeKeyframes: Keyframe[] = [
  { transform: 'translateX(0) rotate(0)', offset: 0 },
  { transform: 'translateX(-4px) rotate(-1.5deg)', offset: 0.2 },
  { transform: 'translateX(4px) rotate(1.5deg)', offset: 0.5 },
  { transform: 'translateX(-3px) rotate(-1deg)', offset: 0.75 },
  { transform: 'translateX(0) rotate(0)', offset: 1 },
];

/** The mascot surface the controller needs (a real `Mascot` satisfies this structurally). */
export interface ThrowMascot {
  jumpTo(el: Element, after: 'sit' | 'grab'): void;
  endDrag(v: { x: number; y: number }): void;
  onGrabComplete?: ((el: Element | null) => void) | undefined;
}

/** Persistent per-site removal storage (backed by T5's REMOVAL_* messages). */
export interface RemovalPersistence {
  pin(selector: string, label: string): void | Promise<void>;
  unpin(selector: string): void | Promise<void>;
}

export interface ThrowDeps {
  /** The AI "lead" mascot that performs the grab (or `null` if none is mounted). */
  getLead(): ThrowMascot | null;
  tray: RestoreTray;
  /** Reduced-motion / calm mode (DESIGN §8): fade instead of shake+hurl. */
  reducedMotion(): boolean;
  guard?: (el: Element) => GuardResult;
  buildSelector?: (el: Element) => string;
  label?: (el: Element) => string;
  persistence?: RemovalPersistence;
  /** Called when a target is guard-blocked (T7/T10 show the "Can't throw that" nudge). */
  onBlocked?: (el: Element, result: GuardResult) => void;
  doc?: Document;
}

interface ThrownItem {
  id: string;
  element: Element;
  label: string;
  selector: string;
  pinned: boolean;
  hurled: boolean;
  saved: { visibility: string; pointerEvents: string };
}

/** Public view of a thrown item (returned to T8 so it can react to a verdict-driven throw). */
export interface ThrownRecord {
  id: string;
  label: string;
  selector: string;
}

// ── Bounded, scroll-safe WAAPI helpers ─────────────────────────────────────
function playAnimation(el: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (): void => {
      if (!done) {
        done = true;
        resolve();
      }
    };
    const animate = (el as HTMLElement).animate as unknown;
    if (typeof animate !== 'function') {
      finish(); // jsdom / no WAAPI → skip straight to the final state
      return;
    }
    try {
      const anim = (el as HTMLElement).animate(keyframes, options);
      anim.addEventListener?.('finish', finish, { once: true });
      anim.addEventListener?.('cancel', finish, { once: true });
      const fin = (anim as { finished?: Promise<unknown> }).finished;
      if (fin && typeof fin.then === 'function') fin.then(finish).catch(finish);
    } catch {
      finish();
      return;
    }
    const dur = typeof options.duration === 'number' ? options.duration : 0;
    setTimeout(finish, dur + 80); // guarantee resolution even if 'finish' never fires
  });
}

function playHurl(el: Element, reduced: boolean): Promise<void> {
  if (reduced) {
    return playAnimation(el, [{ opacity: 1 }, { opacity: 0 }], {
      duration: 120,
      easing: 'cubic-bezier(.2,.8,.2,1)',
      fill: 'none',
    });
  }
  const view = el.ownerDocument?.defaultView ?? window;
  const rect = el.getBoundingClientRect();
  const vw = view.innerWidth || 0;
  // Exit UP-and-right, clamped so the element never extends past the viewport width → no
  // horizontal scrollbar (DESIGN global invariant); upward exit avoids growing vertical scroll.
  const dx = Math.min(140, Math.max(24, vw - rect.right - 8));
  const dy = -(rect.bottom + 240);
  return playAnimation(el, shakeKeyframes, {
    duration: 320,
    easing: 'cubic-bezier(.4,0,.2,1)',
    fill: 'none',
  }).then(() =>
    playAnimation(
      el,
      [
        { transform: 'translate(0,0) rotate(0) scale(1)', opacity: 1, offset: 0 },
        { transform: `translate(${dx}px, ${dy}px) rotate(35deg) scale(.6)`, opacity: 0, offset: 1 },
      ],
      { duration: 420, easing: 'cubic-bezier(.2,.9,.1,1)', fill: 'none' },
    ),
  );
}

function playDropIn(el: Element, reduced: boolean): Promise<void> {
  if (reduced) return Promise.resolve();
  return playAnimation(
    el,
    [
      { transform: 'translateY(-8px)', opacity: 0 },
      { transform: 'translateY(0)', opacity: 1 },
    ],
    { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'none' },
  );
}

function setOrRemove(style: CSSStyleDeclaration, prop: string, saved: string): void {
  if (saved) style.setProperty(prop, saved);
  else style.removeProperty(prop);
}

export class ThrowController {
  private readonly items = new Map<string, ThrownItem>();
  private readonly byElement = new WeakMap<Element, ThrownItem>();
  private readonly doc: Document;
  private counter = 0;

  private readonly guard: (el: Element) => GuardResult;
  private readonly buildSelector: (el: Element) => string;
  private readonly label: (el: Element) => string;

  constructor(private readonly deps: ThrowDeps) {
    this.doc = deps.doc ?? document;
    this.guard = deps.guard ?? ((el) => checkGuard(el));
    this.buildSelector = deps.buildSelector ?? ((el) => buildStableSelector(el));
    this.label = deps.label ?? ((el) => elementLabel(el));
  }

  /** Number of currently-thrown (hidden) elements. */
  get count(): number {
    return this.items.size;
  }

  /**
   * Throw an element: guard-check → mascot grab → shake → hurl → hide (never delete) + restore
   * chip. Returns the thrown record, or `null` if the guard refused it. This is the seam T8's
   * analyze "Throw it away" verdict calls.
   */
  throwElement(el: Element, opts: { animate?: boolean } = {}): ThrownRecord | null {
    const existing = this.byElement.get(el);
    if (existing) return toRecord(existing);
    if (el.hasAttribute(THROWN_MARKER)) return null;

    const result = this.guard(el);
    if (!result.throwable) {
      this.deps.onBlocked?.(el, result);
      return null;
    }

    const item: ThrownItem = {
      id: `throw-${++this.counter}`,
      element: el,
      label: this.label(el),
      selector: '',
      pinned: false,
      hurled: false,
      saved: { visibility: '', pointerEvents: '' },
    };
    this.items.set(item.id, item);
    this.byElement.set(el, item);

    const mascot = this.deps.getLead();
    const animate = opts.animate ?? true;
    if (mascot && animate) {
      // Leap onto the element and grab it; the hurl fires when the grab animation completes.
      mascot.onGrabComplete = () => this.onGrabComplete(item, mascot);
      mascot.jumpTo(el, 'grab');
    } else {
      // No mascot (edge) or animation suppressed → hurl straight away.
      void this.performHurl(item, animate);
    }
    return toRecord(item);
  }

  private onGrabComplete(item: ThrownItem, mascot: ThrowMascot): void {
    if (item.hurled) return;
    // Send the mascot back to the floor via the public engine API (release → fall → roam). Leave
    // `onGrabComplete` assigned (non-null) so the engine's internal auto-hop stays disabled; the
    // next throw reassigns it. State changes to 'fall', so this fires exactly once.
    mascot.endDrag({ x: 0, y: 0 });
    // Always run the hurl (reduced-motion is handled inside as a fade, not a fling).
    void this.performHurl(item, true);
  }

  private async performHurl(item: ThrownItem, animate: boolean): Promise<void> {
    if (item.hurled) return;
    const el = item.element as HTMLElement;
    if (!item.selector) item.selector = this.buildSelector(el);
    item.saved = { visibility: el.style.visibility, pointerEvents: el.style.pointerEvents };
    if (animate) await playHurl(el, this.deps.reducedMotion());
    this.finalizeHide(item);
  }

  /** Hide the element (never delete) and surface its restore chip. */
  private finalizeHide(item: ThrownItem): void {
    item.hurled = true;
    const el = item.element as HTMLElement;
    el.style.setProperty('visibility', 'hidden', 'important');
    el.style.setProperty('pointer-events', 'none', 'important');
    el.setAttribute(THROWN_MARKER, '');
    this.deps.tray.add(item.id, item.label, item.pinned);
  }

  /** Restore one thrown element (un-hide + drop-in). `persist:false` skips storage (sync path). */
  restore(id: string, persist = true): void {
    const item = this.items.get(id);
    if (!item) return;
    const el = item.element as HTMLElement;
    el.removeAttribute(THROWN_MARKER);
    setOrRemove(el.style, 'visibility', item.saved.visibility);
    setOrRemove(el.style, 'pointer-events', item.saved.pointerEvents);
    void playDropIn(el, this.deps.reducedMotion());
    this.items.delete(id);
    this.byElement.delete(item.element);
    this.deps.tray.remove(id);
    if (persist && item.pinned) void this.deps.persistence?.unpin(item.selector);
  }

  /** Restore every thrown element (tray + popup "Restore all"). */
  restoreAll(persist = true): void {
    for (const id of [...this.items.keys()]) this.restore(id, persist);
  }

  /** Toggle "Pin for this site" on a thrown item → persistent removal rule (FR-E3). */
  async togglePin(id: string, next: boolean): Promise<void> {
    const item = this.items.get(id);
    if (!item) return;
    if (!item.selector) item.selector = this.buildSelector(item.element);
    item.pinned = next;
    this.deps.tray.setPinned(id, next);
    if (next) await this.deps.persistence?.pin(item.selector, item.label);
    else await this.deps.persistence?.unpin(item.selector);
  }

  /**
   * Apply one persistent rule on load: hide every current match SILENTLY (SPEC §9), each as a
   * pinned restore chip. Guard-checks each match so a rule can never brick a now-critical element.
   * Returns how many elements it hid.
   */
  applyRule(rule: { selector: string; label: string }): number {
    let nodes: Element[] = [];
    try {
      nodes = Array.from(this.doc.querySelectorAll(rule.selector));
    } catch {
      return 0; // stale/invalid selector — ignore
    }
    let n = 0;
    for (const el of nodes) {
      if (this.byElement.has(el) || el.hasAttribute(THROWN_MARKER)) continue;
      if (!this.guard(el).throwable) continue;
      const item: ThrownItem = {
        id: `throw-${++this.counter}`,
        element: el,
        // Prefer a fresh, human label over the stored one (T5 stores label = selector).
        label: this.label(el) || rule.label,
        selector: rule.selector,
        pinned: true,
        hurled: false,
        saved: { visibility: '', pointerEvents: '' },
      };
      this.items.set(item.id, item);
      this.byElement.set(el, item);
      void this.performHurl(item, false); // silent hide, no animation
      n++;
    }
    return n;
  }

  /**
   * Reconcile the live set of pinned removals with `rules` (from storage / popup edits): apply any
   * new rule, and restore any pinned item whose rule was removed (e.g. popup "Restore all" →
   * REMOVALS_CLEAR). Storage is the source of truth here, so restores don't re-persist.
   */
  reconcile(rules: { selector: string; label: string }[]): void {
    const wanted = new Set(rules.map((r) => r.selector));
    for (const item of [...this.items.values()]) {
      if (item.pinned && !wanted.has(item.selector)) this.restore(item.id, /* persist */ false);
    }
    const applied = new Set([...this.items.values()].filter((i) => i.pinned).map((i) => i.selector));
    for (const rule of rules) {
      if (!applied.has(rule.selector)) this.applyRule(rule);
    }
  }

  /** Restore all thrown elements without touching storage (teardown → leave the page pristine). */
  dispose(): void {
    this.restoreAll(/* persist */ false);
  }
}

function toRecord(item: ThrownItem): ThrownRecord {
  return { id: item.id, label: item.label, selector: item.selector };
}
