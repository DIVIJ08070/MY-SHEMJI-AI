// The Shadow-DOM overlay host (SPEC §8 `overlay-host.ts`, FR-A7, DESIGN §1.0/§1.1).
//
// Isolation contract (both directions):
//   • The host <div> is `position:fixed; inset:0; pointer-events:none; z-index:2147483646` —
//     a full-viewport layer that is TRANSPARENT to the page: it never intercepts clicks,
//     text-selection, or scroll. Only the mascot canvas and open UI panels opt back in with
//     `pointer-events:auto`, so everything else passes straight through to the page.
//   • A CLOSED shadow root (`mode:'closed'`) means page CSS/JS can't reach in to style or
//     script the overlay, and our styles never leak out. The reference is kept private; the
//     engine/UI get it through `mount()` / `shadowRoot`.
//
// The critical isolation properties are set as INLINE styles on the host so they win over any
// page stylesheet and over the shadow `:host { all:initial }` reset, which is there for the
// injected UI (T8/T10) text rendering.

/** Base tokens + reset injected into the shadow root (DESIGN §1.0/§1.1 subset used by T6). */
const OVERLAY_CSS = `
:host {
  all: initial;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial,
    "Apple Color Emoji", "Segoe UI Emoji", sans-serif;
  font-size: 14px;
  line-height: 1.45;
  box-sizing: border-box;
  color-scheme: light dark;
  -webkit-font-smoothing: antialiased;
  text-align: left;
  direction: ltr;

  /* Core tokens (light) — full set lives in DESIGN §1.1; T8/T10 extend this block. */
  --momo-surface: #FFFFFF;
  --momo-surface-sunken: #F1F3F6;
  --momo-text: #1F2430;
  --momo-accent: #E85833;
  --momo-focus: #2563EB;

  --z-mascot: 10;
  --z-tray: 20;
  --z-panel: 30;
  --z-picker-catcher: 39;
  --z-picker-highlight: 40;
  --z-coach: 50;
}
:host *, :host *::before, :host *::after { box-sizing: border-box; }

.momo-layer {
  position: absolute;
  inset: 0;
  pointer-events: none;         /* transparent to the page by default */
  overflow: visible;
}

.momo-mascot {
  position: absolute;
  top: 0;
  left: 0;
  pointer-events: auto;         /* the ONE interactive surface: the sprite body */
  will-change: transform;       /* GPU-composite the transform, no layout */
  transform: translate3d(-1000px, -1000px, 0);  /* off-screen until first draw */
  image-rendering: auto;
  cursor: grab;
  z-index: var(--z-mascot);
  user-select: none;
  touch-action: none;
  contain: layout style paint;
}
.momo-mascot:active { cursor: grabbing; }

@media (prefers-color-scheme: dark) {
  :host {
    --momo-surface: #1B1E27;
    --momo-surface-sunken: #232733;
    --momo-text: #EEF0F4;
    --momo-accent: #FB9B74;
    --momo-focus: #7AA2FF;
  }
}
`;

export class OverlayHost {
  /** The fixed, page-transparent host element appended to the document. */
  readonly host: HTMLElement;
  /** Closed shadow root — kept private so the page can't reach it. */
  private readonly root: ShadowRoot;
  /** Container that mascots + panels live in (pointer-events:none; children opt in). */
  readonly layer: HTMLElement;
  private mounted = true;

  constructor(doc: Document = document) {
    this.host = doc.createElement('div');
    this.host.setAttribute('data-momo-overlay', '');
    // Inline critical isolation — beats any page CSS and the shadow :host reset.
    const s = this.host.style;
    s.setProperty('position', 'fixed', 'important');
    s.setProperty('inset', '0', 'important');
    s.setProperty('margin', '0', 'important');
    s.setProperty('padding', '0', 'important');
    s.setProperty('border', '0', 'important');
    s.setProperty('width', '100%', 'important');
    s.setProperty('height', '100%', 'important');
    s.setProperty('pointer-events', 'none', 'important');
    s.setProperty('background', 'transparent', 'important');
    s.setProperty('z-index', '2147483646', 'important');

    this.root = this.host.attachShadow({ mode: 'closed' });
    const style = doc.createElement('style');
    style.textContent = OVERLAY_CSS;
    this.root.appendChild(style);

    this.layer = doc.createElement('div');
    this.layer.className = 'momo-layer';
    this.root.appendChild(this.layer);

    (doc.documentElement || doc.body).appendChild(this.host);
  }

  /** Internal accessor for the engine/UI (the page can't get here — closed root). */
  get shadowRoot(): ShadowRoot {
    return this.root;
  }

  /** Create + attach a mascot canvas (the only page-interactive surface). */
  createMascotCanvas(): HTMLCanvasElement {
    const canvas = (this.host.ownerDocument ?? document).createElement('canvas');
    canvas.className = 'momo-mascot';
    this.layer.appendChild(canvas);
    return canvas;
  }

  /** Remove the whole overlay from the page (auto-disable / teardown). */
  teardown(): void {
    if (!this.mounted) return;
    this.mounted = false;
    this.host.remove();
  }

  get isMounted(): boolean {
    return this.mounted;
  }
}
