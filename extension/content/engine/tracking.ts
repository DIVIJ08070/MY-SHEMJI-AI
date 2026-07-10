// Seated-element rect tracking (SPEC §8 `tracking.ts`, FR-A5). When a mascot sits on a page
// element it must follow that element through scroll and resize — but WITHOUT reading layout
// per frame per mascot (that would thrash). The rule:
//   • `scroll`/`resize` fire as PASSIVE listeners that only set a dirty flag (no layout read
//     in the handler);
//   • the engine's READ PHASE calls `readAll()` once per frame, which re-reads
//     `getBoundingClientRect()` for tracked elements only when dirty;
//   • the physics phase then reads the cached rect — never the live DOM.

/** Tracks one seated element's rect and its liveness (in-DOM, on-screen). */
export class ElementTracker {
  private rect: DOMRect | null = null;

  constructor(public readonly element: Element) {}

  /** Re-read the element's rect (called from the manager's read phase). */
  read(): void {
    this.rect = this.element.getBoundingClientRect();
  }

  /** Latest cached rect, or `null` if not yet read. */
  get(): DOMRect | null {
    return this.rect;
  }

  /** False once the element is detached from the document (SPEC: hop back to floor). */
  get connected(): boolean {
    return this.element.isConnected;
  }

  /** True while any part of the cached rect overlaps the viewport. */
  inViewport(vw: number, vh: number): boolean {
    const r = this.rect;
    if (!r) return false;
    return r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw;
  }
}

/**
 * Owns all active trackers plus one shared dirty flag driven by passive scroll/resize
 * listeners. `readAll()` in the engine's read phase re-reads rects only when something moved.
 */
export class TrackingManager {
  private trackers = new Set<ElementTracker>();
  private dirty = true;
  private attached = false;

  private readonly onDirty = (): void => {
    this.dirty = true;
  };

  /** Attach the passive scroll/resize listeners (idempotent). */
  attach(target: Window = window): void {
    if (this.attached) return;
    target.addEventListener('scroll', this.onDirty, { passive: true, capture: true });
    target.addEventListener('resize', this.onDirty, { passive: true });
    this.attached = true;
  }

  /** Detach listeners and drop all trackers. */
  detach(target: Window = window): void {
    if (this.attached) {
      target.removeEventListener('scroll', this.onDirty, { capture: true } as EventListenerOptions);
      target.removeEventListener('resize', this.onDirty);
      this.attached = false;
    }
    this.trackers.clear();
  }

  /** Begin tracking an element; returns its tracker. */
  track(element: Element): ElementTracker {
    const t = new ElementTracker(element);
    this.trackers.add(t);
    this.dirty = true; // force an immediate first read
    return t;
  }

  /** Stop tracking an element. */
  untrack(tracker: ElementTracker): void {
    this.trackers.delete(tracker);
  }

  /** Whether any tracker is active (the loop skips the read phase entirely when none). */
  get active(): boolean {
    return this.trackers.size > 0;
  }

  /**
   * Read phase: re-read every tracker's rect if a scroll/resize happened since the last read.
   * One batched pass keeps all layout reads at the top of the frame (no interleaved writes).
   */
  readAll(): void {
    if (!this.dirty || this.trackers.size === 0) return;
    for (const t of this.trackers) t.read();
    this.dirty = false;
  }

  /** Force a re-read on the next `readAll()` (e.g. right after seating a new element). */
  markDirty(): void {
    this.dirty = true;
  }
}
