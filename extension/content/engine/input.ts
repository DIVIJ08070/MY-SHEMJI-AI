// Pointer input for a single mascot (SPEC §8 `input.ts`, FR-A3/A7). Drives the
// single-click-vs-drag discrimination and drag-with-inertia:
//   • `pointerdown` captures the pointer on the mascot canvas via `setPointerCapture`, so the
//     drag keeps following the cursor even off the mascot body WITHOUT a full-screen catcher —
//     the page is never blocked during a drag (FR-A7 non-interference);
//   • motion < DRAG_THRESHOLD within the press → a single click (open chat, wake, etc.);
//   • motion ≥ DRAG_THRESHOLD → a drag; a ring buffer of recent samples yields the release
//     velocity so a fast flick becomes a throw (FR-A4) and a gentle drop becomes a fall.
// Only the mascot canvas is `pointer-events:auto`; everything else in the overlay is
// transparent to the page.

import {
  DRAG_THRESHOLD,
  releaseVelocity,
  pushSample,
  type PointerSample,
  type Vec2,
} from './physics';

export interface PointerHandlers {
  /** Press released with < DRAG_THRESHOLD motion → treat as a click. */
  onClick(): void;
  /** Drag threshold crossed → begin dragging (switch to dangle pose). `x,y` = pointer pos. */
  onDragStart(x: number, y: number): void;
  /** Pointer moved while dragging. `x,y` = current pointer viewport position. */
  onDragMove(x: number, y: number): void;
  /** Drag released with the measured release velocity (px/s). */
  onDragEnd(velocity: Vec2): void;
}

/** Attaches capture-based drag handling to a mascot canvas. Returns a disposer. */
export class PointerInput {
  private pressed = false;
  private dragging = false;
  private startX = 0;
  private startY = 0;
  private samples: PointerSample[] = [];
  private activePointerId: number | null = null;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly handlers: PointerHandlers,
  ) {
    canvas.addEventListener('pointerdown', this.onDown);
    canvas.addEventListener('pointermove', this.onMove);
    canvas.addEventListener('pointerup', this.onUp);
    canvas.addEventListener('pointercancel', this.onCancel);
    // Suppress the browser's native drag/selection on the sprite.
    canvas.style.touchAction = 'none';
    canvas.style.userSelect = 'none';
  }

  private readonly onDown = (e: PointerEvent): void => {
    if (e.button !== 0 && e.pointerType === 'mouse') return; // primary button only
    this.pressed = true;
    this.dragging = false;
    this.startX = e.clientX;
    this.startY = e.clientY;
    this.samples = [];
    this.activePointerId = e.pointerId;
    pushSample(this.samples, { x: e.clientX, y: e.clientY, t: e.timeStamp });
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      /* capture not available (e.g. jsdom) — drag still works off in-body moves */
    }
    e.preventDefault();
  };

  private readonly onMove = (e: PointerEvent): void => {
    if (!this.pressed || e.pointerId !== this.activePointerId) return;
    pushSample(this.samples, { x: e.clientX, y: e.clientY, t: e.timeStamp });
    if (!this.dragging) {
      const moved = Math.hypot(e.clientX - this.startX, e.clientY - this.startY);
      if (moved >= DRAG_THRESHOLD) {
        this.dragging = true;
        this.handlers.onDragStart(e.clientX, e.clientY);
      }
    }
    if (this.dragging) this.handlers.onDragMove(e.clientX, e.clientY);
  };

  private readonly onUp = (e: PointerEvent): void => {
    if (!this.pressed || e.pointerId !== this.activePointerId) return;
    pushSample(this.samples, { x: e.clientX, y: e.clientY, t: e.timeStamp });
    this.release(e.pointerId, /* cancelled */ false);
  };

  private readonly onCancel = (e: PointerEvent): void => {
    if (e.pointerId !== this.activePointerId) return;
    this.release(e.pointerId, /* cancelled */ true);
  };

  private release(pointerId: number, cancelled: boolean): void {
    try {
      this.canvas.releasePointerCapture(pointerId);
    } catch {
      /* no-op */
    }
    const wasDragging = this.dragging;
    this.pressed = false;
    this.dragging = false;
    this.activePointerId = null;
    if (cancelled) return;
    if (wasDragging) {
      this.handlers.onDragEnd(releaseVelocity(this.samples));
    } else {
      this.handlers.onClick();
    }
  }

  /** Remove all listeners (teardown). */
  dispose(): void {
    this.canvas.removeEventListener('pointerdown', this.onDown);
    this.canvas.removeEventListener('pointermove', this.onMove);
    this.canvas.removeEventListener('pointerup', this.onUp);
    this.canvas.removeEventListener('pointercancel', this.onCancel);
  }
}
