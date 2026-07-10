// A single mascot: state + physics integration + canvas render (SPEC §8). The engine's rAF
// loop calls `update(dt, env)` (physics phase — pure math on cached numbers, no layout reads)
// then `draw()` (write phase — one CSS transform + a frame paint that only repaints on change).
// Movement is CSS `transform: translate3d(...) scaleX(dir)` ONLY — never `top/left`.
//
// Logical position is the FEET anchor `(fx, fy)` in viewport pixels; the canvas top-left is
// derived from it and the manifest anchor, so seating on a floor/element edge is exact.

import {
  applyGravity,
  applyFriction,
  bounce,
  isSettled,
  isThrow,
  landSquash,
  solveJump,
  arcPosition,
  ROAM_SPEED,
  CLIMB_SPEED,
  SETTLE_V,
  SETTLE_MS,
  type Vec2,
  type JumpArc,
  type RoamIntensity,
} from './physics';
import {
  pickRoamState,
  holdMs,
  poseForState,
  CLIMB_CHANCE,
  STATIC_STATES,
  type MascotState,
} from './state-machine';
import { MascotRenderer } from '../sprites/renderer';
import { PointerInput } from './input';
import type { TrackingManager, ElementTracker } from './tracking';
import type { LoadedCharacter, ResolvedAction } from '../sprites/loader';

/** Per-frame environment supplied by the loop's read phase (viewport size). */
export interface MascotEnv {
  vw: number;
  vh: number;
}

/** Live-tunable config (mirrors popup settings; updated without reload via `setConfig`). */
export interface MascotConfig {
  /** Sprite scale from settings.size (SIZE_SCALE: S .75 / M 1 / L 1.35). */
  scale: number;
  roamIntensity: RoamIntensity;
  /** Reduced-motion / calm mode (SPEC §8, DESIGN §8): gentle idle, no squash/fling/sway. */
  reducedMotion: boolean;
}

export interface MascotOptions extends MascotConfig {
  character: LoadedCharacter;
  canvas: HTMLCanvasElement;
  tracking: TrackingManager;
  /** Whether this mascot is the AI "lead" (handles chat/analyze); others just roam (FR-A6). */
  lead?: boolean;
  /** Injectable RNG for deterministic tests. */
  rng?: () => number;
}

/** What to do on arriving at the end of a `jumpTo` arc. */
type AfterJump = 'sit' | 'grab' | 'land';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export class Mascot {
  // ── Position / motion (feet anchor, viewport px) ──
  fx = 0;
  fy = 0;
  vx = 0;
  vy = 0;
  /** Facing: +1 right, -1 left (applied as scaleX). */
  dir: 1 | -1 = 1;
  state: MascotState = 'idle';

  readonly lead: boolean;
  /** Fired on a single click (no drag) — T8 opens the chat window here. */
  onClick?: () => void;
  /** Fired when a `grab` finishes — T7 hurls the grabbed element here. */
  onGrabComplete?: (element: Element | null) => void;

  private readonly character: LoadedCharacter;
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: MascotRenderer;
  private readonly tracking: TrackingManager;
  private readonly input: PointerInput;
  private readonly rng: () => number;
  private config: MascotConfig;

  // ── Animation ──
  private action = 'stand';
  private frameIdx = 0;
  private frameTime = 0;
  private animComplete = false;

  // ── Roam scheduling ──
  private stateTimer = 0; // ms remaining in the current roam state
  private placed = false;

  // ── Jump ──
  private jumpArc: JumpArc | null = null;
  private jumpStart: Vec2 = { x: 0, y: 0 };
  private jumpTarget: Vec2 = { x: 0, y: 0 };
  private jumpElapsed = 0;
  private jumpDuration = 0;
  private afterJump: AfterJump = 'land';
  private targetElement: Element | null = null;

  // ── Seating / climbing / settling / squash ──
  private seat: ElementTracker | null = null;
  private climbTargetY = 0;
  private settleTimer = 0;
  private squashElapsed = -1; // <0 = inactive
  private grabOffset: Vec2 = { x: 0, y: 0 };

  constructor(opts: MascotOptions) {
    this.character = opts.character;
    this.canvas = opts.canvas;
    this.tracking = opts.tracking;
    this.lead = opts.lead ?? false;
    this.rng = opts.rng ?? Math.random;
    this.config = { scale: opts.scale, roamIntensity: opts.roamIntensity, reducedMotion: opts.reducedMotion };

    const { width, height } = this.character.manifest.frameSize;
    this.renderer = new MascotRenderer(this.canvas, width, height);
    this.applyDisplaySize();
    this.canvas.style.transformOrigin = '50% 93.75%'; // flip about center-x, squash about feet
    this.dir = this.rng() < 0.5 ? 1 : -1;

    this.input = new PointerInput(this.canvas, {
      onClick: () => this.handleClick(),
      onDragStart: (x, y) => this.startDrag(x, y),
      onDragMove: (x, y) => this.dragTo(x, y),
      onDragEnd: (v) => this.endDrag(v),
    });
  }

  // ── Derived geometry (depend on current scale) ──
  private get scale(): number {
    return this.config.scale;
  }
  private get anchorX(): number {
    return this.character.manifest.anchor.x * this.scale;
  }
  private get anchorY(): number {
    return this.character.manifest.anchor.y * this.scale;
  }
  /** Feet x range so the sprite stays fully on-screen. */
  private leftWall(): number {
    return this.anchorX;
  }
  private rightWall(vw: number): number {
    return vw - (this.character.manifest.frameSize.width * this.scale - this.anchorX);
  }
  /** Feet y where the sprite rests on the viewport floor (bottom edge just visible). */
  private floorY(vh: number): number {
    const below = (this.character.manifest.frameSize.height - this.character.manifest.anchor.y) * this.scale;
    return vh - below;
  }
  private get reduced(): boolean {
    return this.config.reducedMotion;
  }
  private roamSpeed(): number {
    return ROAM_SPEED[this.effectiveIntensity()];
  }
  private effectiveIntensity(): RoamIntensity {
    return this.reduced ? 'calm' : this.config.roamIntensity;
  }

  /** Update live settings without a reload (SPEC §6 SETTINGS_CHANGED). */
  setConfig(patch: Partial<MascotConfig>): void {
    this.config = { ...this.config, ...patch };
    this.applyDisplaySize();
  }

  private applyDisplaySize(): void {
    const w = this.character.manifest.frameSize.width * this.scale;
    const h = this.character.manifest.frameSize.height * this.scale;
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
  }

  // ── Read/write phases (called by the loop) ─────────────────────────────────

  /** Physics phase (SPEC §8): integrate on cached numbers only — no layout reads here. */
  update(dtRaw: number, env: MascotEnv): void {
    const dt = dtRaw;
    if (!this.placed) this.place(env);
    this.advanceAnim(dt);
    this.advanceSquash(dt);

    switch (this.state) {
      case 'idle':
        this.vx = 0;
        this.vy = 0;
        this.fy = this.floorY(env.vh);
        this.tickRoamTimer(dt);
        break;
      case 'walk':
        this.updateWalk(dt, env);
        break;
      case 'sit':
        this.updateSit(dt, env);
        break;
      case 'sleep':
        this.vx = 0;
        this.fy = this.floorY(env.vh);
        this.tickRoamTimer(dt, 'idle');
        break;
      case 'climb':
        this.updateClimb(dt, env);
        break;
      case 'drag':
        // Position is driven by pointer events (dragTo); no physics.
        break;
      case 'fall':
        this.updateFall(dt, env);
        break;
      case 'throw':
        this.updateThrow(dt, env);
        break;
      case 'jumpTo':
        this.updateJump(dt, env);
        break;
      case 'grab':
        if (this.animComplete) this.finishGrab();
        break;
    }
  }

  /** Write phase (SPEC §8): ONE CSS transform + a frame paint that only repaints on change. */
  draw(): void {
    const left = this.fx - this.anchorX;
    const top = this.fy - this.anchorY;
    const sq = this.squashElapsed >= 0 ? landSquash(this.squashElapsed, this.reduced) : { sx: 1, sy: 1 };
    this.canvas.style.transform =
      `translate3d(${left.toFixed(2)}px, ${top.toFixed(2)}px, 0)` +
      ` scaleX(${(this.dir * sq.sx).toFixed(3)}) scaleY(${sq.sy.toFixed(3)})`;
    this.renderer.paint(this.currentBitmap());
  }

  /** True when this mascot needs no positional physics (loop may skip it). */
  get isStatic(): boolean {
    return STATIC_STATES.has(this.state) && this.squashElapsed < 0 && this.seat === null;
  }

  // ── State behaviours ────────────────────────────────────────────────────────

  private place(env: MascotEnv): void {
    this.fy = this.floorY(env.vh);
    this.fx = clamp(this.leftWall() + this.rng() * (this.rightWall(env.vw) - this.leftWall()), this.leftWall(), this.rightWall(env.vw));
    this.placed = true;
    this.enterRoam();
  }

  private tickRoamTimer(dt: number, next?: 'idle'): void {
    this.stateTimer -= dt * 1000;
    if (this.stateTimer <= 0) {
      if (next === 'idle') {
        this.setState('idle');
        this.stateTimer = holdMs('idle', this.rng);
      } else {
        this.enterRoam();
      }
    }
  }

  private enterRoam(): void {
    this.leaveSeat();
    const next = pickRoamState(this.effectiveIntensity(), this.rng);
    this.setState(next);
    this.stateTimer = holdMs(next, this.rng);
    if (next === 'walk') this.dir = this.rng() < 0.5 ? 1 : -1;
  }

  private updateWalk(dt: number, env: MascotEnv): void {
    this.fy = this.floorY(env.vh);
    this.vx = this.dir * this.roamSpeed();
    this.fx += this.vx * dt;
    const left = this.leftWall();
    const right = this.rightWall(env.vw);
    if (this.fx <= left) {
      this.fx = left;
      this.hitWall('left', env);
    } else if (this.fx >= right) {
      this.fx = right;
      this.hitWall('right', env);
    }
    this.tickRoamTimer(dt);
  }

  private hitWall(side: 'left' | 'right', env: MascotEnv): void {
    if (this.rng() < CLIMB_CHANCE) {
      // Climb this edge (FR-A2), ascending a random distance before letting go.
      this.setState('climb');
      const rise = 80 + this.rng() * (env.vh * 0.45);
      this.climbTargetY = Math.max(this.fy - rise, this.anchorY + 8);
      this.dir = side === 'left' ? 1 : -1; // face into the wall
    } else {
      this.dir = side === 'left' ? 1 : -1; // turn around
    }
  }

  private updateClimb(dt: number, env: MascotEnv): void {
    this.fy -= CLIMB_SPEED * dt;
    if (this.fy <= this.climbTargetY) {
      this.fy = this.climbTargetY;
      // Let go → fall back to the floor.
      this.vx = 0;
      this.vy = 0;
      this.settleTimer = 0;
      this.setState('fall');
    }
    // Safety: if the viewport shrank past us, clamp.
    this.fy = clamp(this.fy, this.anchorY, this.floorY(env.vh));
  }

  private updateSit(dt: number, env: MascotEnv): void {
    if (this.seat) {
      if (!this.seat.connected || !this.seat.inViewport(env.vw, env.vh)) {
        // The element left the DOM or scrolled off — hop back to the floor (SPEC §8 tracking).
        this.leaveSeat();
        this.hopToFloor(env);
        return;
      }
      const r = this.seat.get();
      if (r) {
        this.fx = clamp(r.left + r.width / 2, this.leftWall(), this.rightWall(env.vw));
        this.fy = r.top; // feet on the element's top edge
      }
      // Seated indefinitely until told to move (T7/T8 drive this); no roam timer.
      return;
    }
    this.fy = this.floorY(env.vh);
    this.vx = 0;
    this.tickRoamTimer(dt);
  }

  private updateFall(dt: number, env: MascotEnv): void {
    this.vy = applyGravity(this.vy, dt);
    this.fx += this.vx * dt;
    this.fy += this.vy * dt;
    this.bounceWalls(env, /* fling */ false);
    const floor = this.floorY(env.vh);
    if (this.fy >= floor) {
      this.fy = floor;
      this.land();
    }
  }

  private updateThrow(dt: number, env: MascotEnv): void {
    this.vy = applyGravity(this.vy, dt);
    this.fx += this.vx * dt;
    this.fy += this.vy * dt;
    this.bounceWalls(env, /* fling */ true);
    const floor = this.floorY(env.vh);
    if (this.fy >= floor) {
      this.fy = floor;
      if (Math.abs(this.vy) > SETTLE_V) {
        this.vy = bounce(this.vy); // floor bounce
        this.vx = applyFriction(this.vx);
      } else {
        this.vy = 0;
      }
    }
    // Settle when nearly stopped on the floor for SETTLE_MS.
    const onFloor = this.fy >= floor - 0.5;
    if (onFloor && isSettled({ x: this.vx, y: this.vy })) {
      this.settleTimer += dt * 1000;
      if (this.settleTimer >= SETTLE_MS) {
        this.vx = 0;
        this.vy = 0;
        this.land();
      }
    } else {
      this.settleTimer = 0;
    }
  }

  private bounceWalls(env: MascotEnv, fling: boolean): void {
    const left = this.leftWall();
    const right = this.rightWall(env.vw);
    if (this.fx <= left) {
      this.fx = left;
      this.vx = fling ? bounce(this.vx) : 0;
      if (this.vx < 0) this.vx = -this.vx;
    } else if (this.fx >= right) {
      this.fx = right;
      this.vx = fling ? bounce(this.vx) : 0;
      if (this.vx > 0) this.vx = -this.vx;
    }
  }

  private updateJump(dt: number, env: MascotEnv): void {
    this.jumpElapsed += dt;
    const t = Math.min(this.jumpElapsed, this.jumpDuration);
    if (this.reduced || !this.jumpArc) {
      // Direct (linear) move in reduced motion — reach the target, no bouncy arc (SPEC §8).
      const p = this.jumpDuration > 0 ? t / this.jumpDuration : 1;
      this.fx = this.jumpStart.x + (this.jumpTarget.x - this.jumpStart.x) * p;
      this.fy = this.jumpStart.y + (this.jumpTarget.y - this.jumpStart.y) * p;
    } else {
      const pos = arcPosition(this.jumpStart, this.jumpArc, t);
      this.fx = pos.x;
      this.fy = pos.y;
    }
    if (this.jumpElapsed >= this.jumpDuration) this.arrive(env);
  }

  private arrive(env: MascotEnv): void {
    this.fx = this.jumpTarget.x;
    this.fy = this.jumpTarget.y;
    this.vx = 0;
    this.vy = 0;
    if (this.afterJump === 'sit' && this.targetElement) {
      this.seat = this.tracking.track(this.targetElement);
      this.setState('sit');
    } else if (this.afterJump === 'grab') {
      this.setState('grab');
    } else {
      this.land();
    }
    void env;
  }

  private hopToFloor(env: MascotEnv): void {
    this.targetElement = null;
    this.afterJump = 'land';
    this.beginJump({ x: this.fx, y: this.floorY(env.vh) });
  }

  private land(): void {
    this.vx = 0;
    this.vy = 0;
    this.settleTimer = 0;
    if (!this.reduced) {
      this.squashElapsed = 0; // start land squash (canvas-only, no layout)
    }
    this.setState('idle');
    this.stateTimer = holdMs('idle', this.rng);
  }

  private finishGrab(): void {
    const el = this.targetElement;
    this.onGrabComplete?.(el);
    // Absent a T7 handler, just hop back down so the mascot never gets stuck.
    if (!this.onGrabComplete) {
      const env: MascotEnv = { vw: window.innerWidth, vh: window.innerHeight };
      this.hopToFloor(env);
    }
  }

  // ── Public engine API (drag from input; jumpTo from T7/analyze) ─────────────

  /** Begin a drag (dangle) from a pointer position (viewport px). */
  startDrag(px: number, py: number): void {
    this.leaveSeat();
    this.grabOffset = { x: this.fx - px, y: this.fy - py };
    this.setState('drag');
  }

  /** Follow the pointer during a drag. */
  dragTo(px: number, py: number): void {
    this.fx = px + this.grabOffset.x;
    this.fy = py + this.grabOffset.y;
  }

  /** Release a drag: fast flick → throw-with-inertia (FR-A4); gentle → fall. */
  endDrag(v: Vec2): void {
    if (this.reduced) {
      // Calm mode: no fling — just a gentle drop.
      this.vx = 0;
      this.vy = Math.max(v.y, 0);
      this.settleTimer = 0;
      this.setState('fall');
      return;
    }
    if (isThrow(v)) {
      this.vx = v.x;
      this.vy = v.y;
      this.settleTimer = 0;
      this.setState('throw');
    } else {
      this.vx = v.x * 0.5;
      this.vy = Math.max(v.y, 0);
      this.settleTimer = 0;
      this.setState('fall');
    }
  }

  private handleClick(): void {
    if (this.state === 'sleep') this.setState('idle'); // wake on interaction
    this.onClick?.();
  }

  /**
   * Leap onto a page element via a parabolic arc, then sit on it (analyze) or grab it (throw)
   * — FR-A5 / FR-D2 / FR-E1. Reads the element rect ONCE here (a user action, not per-frame).
   */
  jumpTo(element: Element, after: 'sit' | 'grab' = 'sit'): void {
    this.leaveSeat();
    const r = element.getBoundingClientRect();
    const vw = window.innerWidth;
    this.targetElement = element;
    this.afterJump = after;
    const target: Vec2 = {
      x: clamp(r.left + r.width / 2, this.leftWall(), vw - this.anchorX),
      y: r.top, // feet land on the element's top edge
    };
    this.beginJump(target);
  }

  private beginJump(target: Vec2): void {
    this.jumpStart = { x: this.fx, y: this.fy };
    this.jumpTarget = target;
    this.jumpElapsed = 0;
    if (this.reduced) {
      this.jumpArc = null;
      const dist = Math.hypot(target.x - this.fx, target.y - this.fy);
      this.jumpDuration = clamp(dist / 900, 0.25, 0.7); // direct move
    } else {
      this.jumpArc = solveJump(this.jumpStart, target);
      this.jumpDuration = this.jumpArc.duration;
    }
    this.setState('jumpTo');
  }

  private leaveSeat(): void {
    if (this.seat) {
      this.tracking.untrack(this.seat);
      this.seat = null;
    }
    this.targetElement = null;
  }

  // ── Animation helpers ───────────────────────────────────────────────────────

  private setState(s: MascotState): void {
    if (s === this.state) return;
    this.state = s;
    this.setAction(poseForState(s));
  }

  private setAction(name: string): void {
    if (name === this.action) return;
    this.action = name;
    this.frameIdx = 0;
    this.frameTime = 0;
    this.animComplete = false;
  }

  private resolvedAction(): ResolvedAction {
    return this.character.actions[this.action] ?? this.character.actions['stand'];
  }

  private advanceAnim(dt: number): void {
    const spec = this.resolvedAction();
    if (!spec || spec.frames.length === 0) return;
    const fps = this.reduced ? Math.max(spec.fps * 0.6, 1) : spec.fps;
    const frameDur = 1 / fps;
    this.frameTime += dt;
    let guard = 0;
    while (this.frameTime >= frameDur && guard++ < 240) {
      this.frameTime -= frameDur;
      if (this.frameIdx < spec.frames.length - 1) {
        this.frameIdx++;
      } else if (spec.loop) {
        this.frameIdx = 0;
      } else {
        this.animComplete = true;
        break;
      }
    }
  }

  private advanceSquash(dt: number): void {
    if (this.squashElapsed < 0) return;
    this.squashElapsed += dt * 1000;
    if (this.squashElapsed >= 120) this.squashElapsed = -1;
  }

  private currentBitmap(): ImageBitmap | null {
    const spec = this.resolvedAction();
    if (!spec) return null;
    const frameNum = spec.frames[Math.min(this.frameIdx, spec.frames.length - 1)];
    return this.character.frames[frameNum - 1] ?? null;
  }

  /** Tear down input + tracking for this mascot. */
  dispose(): void {
    this.input.dispose();
    this.leaveSeat();
    this.canvas.remove();
  }
}
