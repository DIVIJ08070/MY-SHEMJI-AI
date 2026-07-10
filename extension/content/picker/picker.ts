// Element picker (SPEC §9 FR-D1, DESIGN §5.6). Arms a hover-highlight + click-to-select overlay:
//   • a transparent full-viewport CATCHER (inside Momo's closed Shadow root, pointer-events:auto)
//     swallows pointer moves/clicks so the host page never acts on them while picking;
//   • on move it hit-tests the PAGE element under the cursor (temporarily disabling the catcher so
//     `elementFromPoint` sees through the overlay) and draws a double-stroke highlight + a
//     tag/role LABEL chip; a top-center HINT banner explains "click to pick · Esc to cancel";
//   • click SELECTS, Esc / right-click CANCELS; it never selects nodes inside our own shadow root.
//
// This is the picker half of the T7↔T8 seam: `picker.onSelect(cb)` fires (in analyze mode) with
// the selected element — T8 subscribes to kick off the analyze request + insight bubble, while
// T7's own default handler makes the mascot leap onto it and sit. Throw-mode selects are guarded
// (blocked targets show the "Can't throw that" state) and routed to the throw controller.

import { checkGuard, isOwnUi, type GuardResult } from './guard';

const STYLE_ID = 'momo-picker-style';

export type PickerMode = 'analyze' | 'throw';
export type PickerSource = 'contextMenu' | 'command' | 'popup' | 'direct';

export interface PickerContext {
  mode: PickerMode;
  source: PickerSource;
}

export interface PickerDeps {
  /** Overlay layer (inside the closed shadow root) to mount picker UI into. */
  layer: HTMLElement;
  /** Where to inject picker CSS (the shadow root). */
  styleRoot: ShadowRoot | Document;
  /** Hit-test a viewport point → topmost PAGE element (default hides the catcher + elementFromPoint). */
  hitTest?: (x: number, y: number) => Element | null;
  guard?: (el: Element) => GuardResult;
  /** Called when a guard-blocked element is picked in throw mode (T10 nudge). */
  onBlocked?: (el: Element, result: GuardResult) => void;
  doc?: Document;
}

const PICKER_CSS = `
.momo-picker-catcher {
  position: fixed; inset: 0; z-index: var(--z-picker-catcher, 39);
  pointer-events: auto; cursor: crosshair; background: transparent;
}
.momo-picker-highlight {
  position: fixed; z-index: var(--z-picker-highlight, 40); pointer-events: none;
  border-radius: 4px; background: rgba(232,88,51,.08);
  box-shadow: 0 0 0 2px var(--momo-accent, #E85833), 0 0 0 4px rgba(255,255,255,.9);
  transition: left .06s linear, top .06s linear, width .06s linear, height .06s linear;
  will-change: left, top, width, height;
}
.momo-picker-highlight[data-blocked="true"] {
  background: rgba(183,40,31,.10);
  box-shadow: 0 0 0 2px #B7281F, 0 0 0 4px rgba(255,255,255,.9);
}
.momo-picker-label {
  position: absolute; left: 0; top: -22px; max-width: 90vw;
  background: var(--momo-primary, #C7431F); color: #fff;
  font-size: 11px; font-weight: 600; letter-spacing: .02em;
  border-radius: 6px; padding: 2px 8px; white-space: nowrap;
  overflow: hidden; text-overflow: ellipsis;
}
.momo-picker-highlight[data-flip="true"] .momo-picker-label { top: 2px; }
.momo-picker-highlight[data-blocked="true"] .momo-picker-label { background: #B7281F; }
.momo-picker-hint {
  position: fixed; top: 16px; left: 50%; transform: translateX(-50%);
  z-index: calc(var(--z-picker-highlight, 40) + 1); pointer-events: none;
  display: inline-flex; align-items: center; gap: 8px;
  max-width: min(420px, 100vw - 24px);
  background: var(--momo-surface, #FFFFFF); color: var(--momo-text, #1F2430);
  border: 1px solid var(--momo-border-strong, #CDD2DB);
  border-radius: 999px; padding: 8px 16px; font-size: 13px; font-weight: 500;
  box-shadow: 0 12px 32px rgba(16,20,30,.18), 0 4px 8px rgba(16,20,30,.10);
}
.momo-picker-hint svg { width: 16px; height: 16px; flex: none; }
.momo-picker-hint kbd {
  font: inherit; font-weight: 600; background: var(--momo-surface-sunken, #F1F3F6);
  border-radius: 4px; padding: 1px 5px;
}
@media (prefers-color-scheme: dark) {
  .momo-picker-hint {
    --momo-surface: #1B1E27; --momo-text: #EEF0F4; --momo-border-strong: #3C4150;
    --momo-surface-sunken: #232733;
  }
}
`;

const MAGNIFIER_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>';

type SelectListener = (el: Element, ctx: PickerContext) => void;

/** Short descriptor for the label chip: `tag • role/heading/kind`. */
function describe(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const role = el.getAttribute('role');
  if (role) return `${tag} • ${role}`;
  if (tag === 'img' || tag === 'canvas' || tag === 'svg') return `${tag} • chart`;
  const aria = el.getAttribute('aria-label');
  if (aria) return `${tag} • ${aria.slice(0, 32)}`;
  return tag;
}

export class ElementPicker {
  private readonly doc: Document;
  private readonly layer: HTMLElement;
  private readonly guard: (el: Element) => GuardResult;
  private readonly hitTest: (x: number, y: number) => Element | null;

  private catcher: HTMLElement | null = null;
  private highlight: HTMLElement | null = null;
  private label: HTMLElement | null = null;
  private hint: HTMLElement | null = null;

  private isActive = false;
  private mode: PickerMode = 'analyze';
  private source: PickerSource = 'direct';
  private readonly listeners = new Set<SelectListener>();

  constructor(private readonly deps: PickerDeps) {
    this.doc = deps.doc ?? document;
    this.layer = deps.layer;
    this.guard = deps.guard ?? ((el) => checkGuard(el));
    this.hitTest = deps.hitTest ?? ((x, y) => this.defaultHitTest(x, y));
    injectStyleOnce(deps.styleRoot);
  }

  get active(): boolean {
    return this.isActive;
  }

  /** Subscribe to selections (analyze mode). Returns an unsubscribe fn. T8 uses this. */
  onSelect(cb: SelectListener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** Arm the picker. Idempotent; re-activating just updates mode/source. */
  activate(opts: { mode?: PickerMode; source?: PickerSource } = {}): void {
    this.mode = opts.mode ?? 'analyze';
    this.source = opts.source ?? 'direct';
    if (this.isActive) return;
    this.isActive = true;
    this.mount();
  }

  /** Disarm the picker and remove all UI (Esc / right-click / after a select). */
  cancel(): void {
    if (!this.isActive) return;
    this.isActive = false;
    this.doc.removeEventListener('keydown', this.onKeyDown, true);
    this.catcher?.remove();
    this.highlight?.remove();
    this.hint?.remove();
    this.catcher = this.highlight = this.label = this.hint = null;
  }

  dispose(): void {
    this.cancel();
    this.listeners.clear();
  }

  // ── UI ──────────────────────────────────────────────────────────────────────
  private mount(): void {
    const catcher = this.doc.createElement('div');
    catcher.className = 'momo-picker-catcher';
    catcher.addEventListener('pointermove', this.onPointerMove);
    catcher.addEventListener('pointerdown', this.onPointerDown);
    catcher.addEventListener('click', this.onClick);
    catcher.addEventListener('contextmenu', this.onContextMenu);

    const highlight = this.doc.createElement('div');
    highlight.className = 'momo-picker-highlight';
    highlight.setAttribute('aria-hidden', 'true');
    highlight.style.display = 'none';
    const label = this.doc.createElement('span');
    label.className = 'momo-picker-label';
    highlight.appendChild(label);

    const hint = this.doc.createElement('div');
    hint.className = 'momo-picker-hint';
    hint.setAttribute('role', 'status');
    const icon = this.doc.createElement('span');
    icon.innerHTML = MAGNIFIER_SVG;
    const text = this.doc.createElement('span');
    text.append(
      this.mode === 'throw' ? 'Click an element to throw · ' : 'Click an element to analyze · ',
    );
    const kbd = this.doc.createElement('kbd');
    kbd.textContent = 'Esc';
    text.append(kbd, ' to cancel');
    hint.append(icon, text);

    this.layer.append(catcher, highlight, hint);
    this.doc.addEventListener('keydown', this.onKeyDown, true);

    this.catcher = catcher;
    this.highlight = highlight;
    this.label = label;
    this.hint = hint;
  }

  private defaultHitTest(x: number, y: number): Element | null {
    const catcher = this.catcher;
    const prev = catcher?.style.pointerEvents ?? '';
    if (catcher) catcher.style.pointerEvents = 'none';
    const el = this.doc.elementFromPoint(x, y);
    if (catcher) catcher.style.pointerEvents = prev || 'auto';
    return el;
  }

  private resolveTarget(x: number, y: number): Element | null {
    const el = this.hitTest(x, y);
    if (!el || isOwnUi(el)) return null;
    return el;
  }

  private paintHighlight(el: Element): void {
    if (!this.highlight || !this.label) return;
    const rect = el.getBoundingClientRect();
    const blocked = this.mode === 'throw' && !this.guard(el).throwable;
    const h = this.highlight;
    h.style.display = 'block';
    h.style.left = `${rect.left}px`;
    h.style.top = `${rect.top}px`;
    h.style.width = `${rect.width}px`;
    h.style.height = `${rect.height}px`;
    h.dataset.blocked = String(blocked);
    h.dataset.flip = String(rect.top < 24); // flip label inside when near the top edge
    this.label.textContent = blocked ? "Can't throw that" : describe(el);
  }

  private clearHighlight(): void {
    if (this.highlight) this.highlight.style.display = 'none';
  }

  // ── Events ────────────────────────────────────────────────────────────────
  private readonly onPointerMove = (e: PointerEvent): void => {
    const el = this.resolveTarget(e.clientX, e.clientY);
    if (!el) {
      this.clearHighlight();
      return;
    }
    this.paintHighlight(el);
  };

  private readonly onPointerDown = (e: PointerEvent): void => {
    // Swallow the press so the page never starts a selection/drag.
    if (e.button === 0) e.preventDefault();
  };

  private readonly onClick = (e: MouseEvent): void => {
    e.preventDefault();
    e.stopPropagation();
    const el = this.resolveTarget(e.clientX, e.clientY);
    if (!el) return;
    if (this.mode === 'throw' && !this.guard(el).throwable) {
      // Keep picking; show the block state + nudge, don't select.
      this.paintHighlight(el);
      this.deps.onBlocked?.(el, this.guard(el));
      return;
    }
    this.select(el);
  };

  private readonly onContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
    this.cancel();
  };

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.cancel();
    }
  };

  /** Commit a selection: tear down the picker UI, then notify subscribers. */
  select(el: Element): void {
    const ctx: PickerContext = { mode: this.mode, source: this.source };
    this.cancel();
    for (const cb of [...this.listeners]) {
      try {
        cb(el, ctx);
      } catch (err) {
        console.warn('[momo] picker onSelect listener threw', err);
      }
    }
  }
}

function injectStyleOnce(root: ShadowRoot | Document): void {
  const host = root instanceof Document ? root.head : root;
  if (!host || (host as ParentNode).querySelector?.(`#${STYLE_ID}`)) return;
  const style = (root instanceof Document ? root : (root.ownerDocument ?? document)).createElement('style');
  style.id = STYLE_ID;
  style.textContent = PICKER_CSS;
  host.appendChild(style);
}
