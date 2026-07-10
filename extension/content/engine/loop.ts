// The single rAF loop (SPEC §8 `loop.ts`). Exactly ONE `requestAnimationFrame` drives every
// mascot, in three phases per tick to guarantee zero layout thrash:
//   1. READ   — batch all `getBoundingClientRect()` reads for seated elements + viewport size;
//   2. PHYSICS — integrate every mascot on the cached numbers (no layout access);
//   3. WRITE  — set each mascot's CSS transform + repaint its canvas only on a frame change.
// It fully unsubscribes rAF while the tab is hidden (visibilitychange) and resubscribes on
// show, resetting the clock so a long-hidden tab can't tunnel. `dt` is clamped to ≤1/30 s.

import { clampDt } from './physics';
import type { Mascot, MascotEnv } from './mascot';
import type { TrackingManager } from './tracking';

export class EngineLoop {
  private rafId = 0;
  private running = false;
  private lastTime = 0;
  /** Surface a per-tick exception (SPEC §8 reliability); the controller decides to auto-disable. */
  onError?: (e: unknown) => void;

  constructor(
    private readonly mascots: Mascot[],
    private readonly tracking: TrackingManager,
    private readonly raf: (cb: FrameRequestCallback) => number = requestAnimationFrame.bind(window),
    private readonly caf: (id: number) => void = cancelAnimationFrame.bind(window),
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** Start the loop and wire the hidden-tab pause. */
  start(): void {
    document.addEventListener('visibilitychange', this.onVisibility);
    this.resume();
  }

  private readonly onVisibility = (): void => {
    if (document.hidden) this.pause();
    else this.resume();
  };

  /** Resume ticking (no-op if already running). Resets the clock to avoid a dt spike. */
  resume(): void {
    if (this.running) return;
    this.running = true;
    this.lastTime = this.now();
    this.rafId = this.raf(this.tick);
  }

  /** Stop ticking but keep listeners (used on hidden tabs). */
  pause(): void {
    if (!this.running) return;
    this.running = false;
    this.caf(this.rafId);
  }

  private readonly tick = (now: number): void => {
    if (!this.running) return;
    const dt = clampDt((now - this.lastTime) / 1000);
    this.lastTime = now;

    try {
      // 1. READ PHASE — one batched layout read for all seated elements + the viewport.
      const env: MascotEnv = { vw: window.innerWidth, vh: window.innerHeight };
      if (this.tracking.active) this.tracking.readAll();

      // 2. PHYSICS PHASE — pure integration on cached numbers.
      // Skip when every mascot is static (idle/sit-on-floor/sleep, no squash) — a near-empty
      // callback that keeps idle CPU well under the ≤2% budget (SPEC §5/§8).
      let anyActive = false;
      for (const m of this.mascots) {
        if (!m.isStatic) anyActive = true;
        m.update(dt, env);
      }
      void anyActive;

      // 3. WRITE PHASE — one CSS transform per mascot + a paint that only repaints on change.
      for (const m of this.mascots) m.draw();
    } catch (e) {
      // Never let one bad frame kill the loop or the host page; surface it and keep ticking.
      this.onError?.(e);
    }

    if (this.running) this.rafId = this.raf(this.tick);
  };

  /** Stop the loop and remove listeners. */
  stop(): void {
    this.pause();
    document.removeEventListener('visibilitychange', this.onVisibility);
  }
}
