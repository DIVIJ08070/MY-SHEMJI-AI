// Mascot physics — PURE math (SPEC §8). No DOM, no globals, no side effects, so every
// number below is unit-testable in isolation (`test/unit/physics.test.ts`). The engine
// (loop/mascot) calls these during its physics phase on cached values only — never reading
// layout — so the write phase can move a mascot with a single CSS transform (zero thrash).
//
// Coordinate system: viewport pixels, y grows downward (screen coords). A mascot's logical
// position is its FEET anchor `(fx, fy)`; velocities are px/second.

export interface Vec2 {
  x: number;
  y: number;
}

// ── Constants (SPEC §8 "concrete constants") ──────────────────────────────────
/** Gravity acceleration (px/s²). */
export const GRAVITY = 2600;
/** Terminal fall speed (px/s). */
export const VY_MAX = 3200;
/** Roam walk speed by intensity (px/s). */
export const ROAM_SPEED = { calm: 30, normal: 55, chaotic: 90 } as const;
/** Climb ascent speed (px/s). */
export const CLIMB_SPEED = 60;
/** Per-axis clamp on a drag-release velocity (px/s). */
export const RELEASE_V_CLAMP = 2500;
/** Release speed above which a drop becomes a THROW (projectile) rather than a fall. */
export const THROW_V_MIN = 700;
/** Floor/wall restitution (bounce energy retained). */
export const RESTITUTION = 0.45;
/** Horizontal speed retained after a floor bounce (friction). */
export const H_FRICTION = 0.8;
/** Speed below which a mascot is "settled" and can come to rest (px/s). */
export const SETTLE_V = 40;
/** Time a mascot must stay below SETTLE_V before it lands (ms). */
export const SETTLE_MS = 200;
/** dt clamp — never integrate more than one 30fps step, so a stalled tab can't tunnel. */
export const DT_MAX = 1 / 30;
/** Fixed apex height of a `jumpTo` arc, above the higher of start/target (px). */
export const JUMP_APEX = 120;
/** Movement (px) within a press below which it's a click, at/above which it's a drag. */
export const DRAG_THRESHOLD = 4;
/** Land-squash duration (ms) — a canvas-only transform, never layout (SPEC §8 / DESIGN §4.1). */
export const LAND_SQUASH_MS = 120;
/** Window over which drag-release velocity is averaged (ms). */
export const RELEASE_WINDOW_MS = 100;
/** Max pointer samples retained for release-velocity estimation (SPEC §8: "last 5"). */
export const RELEASE_SAMPLES = 5;

export type RoamIntensity = keyof typeof ROAM_SPEED;

/** Clamp a frame delta to `[0, DT_MAX]` (SPEC §8: avoid tunneling after a stall). */
export function clampDt(dt: number): number {
  if (!Number.isFinite(dt) || dt < 0) return 0;
  return Math.min(dt, DT_MAX);
}

/** Integrate gravity for one step, clamped to terminal velocity. */
export function applyGravity(vy: number, dt: number): number {
  return Math.min(vy + GRAVITY * dt, VY_MAX);
}

/** Clamp one velocity component to the drag-release range (SPEC §8). */
export function clampVelocity(v: number): number {
  return Math.max(-RELEASE_V_CLAMP, Math.min(RELEASE_V_CLAMP, v));
}

/** Reflect a velocity component off a surface, losing energy to restitution. */
export function bounce(v: number): number {
  return -v * RESTITUTION;
}

/** Apply horizontal friction after a floor contact. */
export function applyFriction(vx: number): number {
  return vx * H_FRICTION;
}

/** True once total speed drops below the settle threshold. */
export function isSettled(v: Vec2): boolean {
  return Math.hypot(v.x, v.y) < SETTLE_V;
}

/** True when a release velocity is fast enough to fling the mascot (FR-A4 throw-with-inertia). */
export function isThrow(v: Vec2): boolean {
  return Math.hypot(v.x, v.y) > THROW_V_MIN;
}

export interface PointerSample {
  x: number;
  y: number;
  /** Timestamp (ms), e.g. `event.timeStamp` / `performance.now()`. */
  t: number;
}

/**
 * Estimate a drag-release velocity (px/s) from recent pointer samples: the displacement
 * between the last sample and the oldest sample still within `windowMs`, divided by their
 * time gap, clamped per-axis. Returns zero when there isn't enough motion to measure.
 */
export function releaseVelocity(
  samples: readonly PointerSample[],
  windowMs = RELEASE_WINDOW_MS,
): Vec2 {
  if (samples.length < 2) return { x: 0, y: 0 };
  const last = samples[samples.length - 1];
  // Oldest sample within the window (samples are oldest→newest).
  let first = samples[samples.length - 2];
  for (const s of samples) {
    if (last.t - s.t <= windowMs) {
      first = s;
      break;
    }
  }
  const dt = (last.t - first.t) / 1000;
  if (dt <= 0) return { x: 0, y: 0 };
  return {
    x: clampVelocity((last.x - first.x) / dt),
    y: clampVelocity((last.y - first.y) / dt),
  };
}

/** Push a sample into a bounded ring buffer, trimming to the last `RELEASE_SAMPLES`. */
export function pushSample(buffer: PointerSample[], sample: PointerSample): PointerSample[] {
  buffer.push(sample);
  if (buffer.length > RELEASE_SAMPLES) buffer.splice(0, buffer.length - RELEASE_SAMPLES);
  return buffer;
}

/** A solved parabolic jump: launch velocity, flight time, and the apex y it reaches. */
export interface JumpArc {
  vx: number;
  /** Initial vertical velocity (negative = upward). */
  vy: number;
  /** Total flight time (s). */
  duration: number;
  /** The y-coordinate of the arc's apex (screen coords, smallest y). */
  apexY: number;
}

/**
 * Solve a parabolic `jumpTo(rect)` arc (FR-A5): from `start` to `target` under gravity `g`,
 * peaking `apexHeight` px above the higher of the two endpoints. Returns the launch velocity
 * and flight `duration` such that `arcPosition(start, arc, arc.duration) ≈ target`.
 */
export function solveJump(
  start: Vec2,
  target: Vec2,
  apexHeight = JUMP_APEX,
  g = GRAVITY,
): JumpArc {
  const apexY = Math.min(start.y, target.y) - apexHeight;
  const riseFromStart = Math.max(start.y - apexY, 0); // start → apex (upward)
  const dropToTarget = Math.max(target.y - apexY, 0); // apex → target (downward)
  const vy = -Math.sqrt(2 * g * riseFromStart); // launch upward
  const tUp = Math.abs(vy) / g;
  const tDown = Math.sqrt((2 * dropToTarget) / g);
  const duration = tUp + tDown;
  const vx = duration > 0 ? (target.x - start.x) / duration : 0;
  return { vx, vy, duration, apexY };
}

/** Position along a solved arc at time `t` seconds after launch (screen coords). */
export function arcPosition(start: Vec2, arc: JumpArc, t: number, g = GRAVITY): Vec2 {
  return {
    x: start.x + arc.vx * t,
    y: start.y + arc.vy * t + 0.5 * g * t * t,
  };
}

/**
 * Land-squash scale factors at `elapsed` ms into a landing (DESIGN §4.1: scaleY .82 /
 * scaleX 1.12 → 1/1 over LAND_SQUASH_MS, ease-out). Returns `{1,1}` once finished or when
 * `reducedMotion` (instant settle, SPEC §8).
 */
export function landSquash(elapsedMs: number, reducedMotion = false): { sx: number; sy: number } {
  if (reducedMotion || elapsedMs >= LAND_SQUASH_MS || elapsedMs < 0) return { sx: 1, sy: 1 };
  const p = elapsedMs / LAND_SQUASH_MS; // 0→1
  const eased = 1 - Math.pow(1 - p, 3); // ease-out cubic
  const sy = 0.82 + (1 - 0.82) * eased;
  const sx = 1.12 + (1 - 1.12) * eased;
  return { sx, sy };
}
