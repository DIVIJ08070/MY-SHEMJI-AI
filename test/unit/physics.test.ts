import { describe, it, expect } from 'vitest';
import {
  GRAVITY,
  VY_MAX,
  THROW_V_MIN,
  RESTITUTION,
  RELEASE_V_CLAMP,
  DT_MAX,
  JUMP_APEX,
  clampDt,
  applyGravity,
  clampVelocity,
  bounce,
  applyFriction,
  isSettled,
  isThrow,
  releaseVelocity,
  pushSample,
  solveJump,
  arcPosition,
  landSquash,
  type PointerSample,
} from '../../extension/content/engine/physics';

// Physics suite (SPEC §8 / §13): gravity integration + terminal clamp, dt clamp, release-
// velocity clamp, bounce restitution, throw/settle thresholds, and the parabolic `jumpTo`
// arc landing on its target. All pure math — no DOM, deterministic.

describe('clampDt (SPEC §8: dt ≤ 1/30 to avoid tunneling)', () => {
  it('passes small deltas through', () => {
    expect(clampDt(1 / 60)).toBeCloseTo(1 / 60, 6);
  });
  it('caps a long stall at DT_MAX', () => {
    expect(clampDt(2.5)).toBe(DT_MAX);
  });
  it('floors negatives / NaN to 0', () => {
    expect(clampDt(-1)).toBe(0);
    expect(clampDt(NaN)).toBe(0);
  });
});

describe('applyGravity (integration + terminal velocity)', () => {
  it('adds G·dt each step', () => {
    expect(applyGravity(0, 0.1)).toBeCloseTo(GRAVITY * 0.1, 6);
    expect(applyGravity(100, 0.05)).toBeCloseTo(100 + GRAVITY * 0.05, 6);
  });
  it('never exceeds terminal VY_MAX', () => {
    expect(applyGravity(VY_MAX - 1, 1)).toBe(VY_MAX);
    expect(applyGravity(VY_MAX, 0.5)).toBe(VY_MAX);
  });
});

describe('clampVelocity (drag-release per-axis clamp)', () => {
  it('clamps beyond ±RELEASE_V_CLAMP', () => {
    expect(clampVelocity(99999)).toBe(RELEASE_V_CLAMP);
    expect(clampVelocity(-99999)).toBe(-RELEASE_V_CLAMP);
  });
  it('passes in-range values through', () => {
    expect(clampVelocity(500)).toBe(500);
  });
});

describe('bounce + friction (restitution e=0.45, friction 0.8)', () => {
  it('reflects and loses energy', () => {
    expect(bounce(1000)).toBeCloseTo(-1000 * RESTITUTION, 6);
    expect(bounce(-800)).toBeCloseTo(800 * RESTITUTION, 6);
  });
  it('friction retains 80% of horizontal speed', () => {
    expect(applyFriction(1000)).toBeCloseTo(800, 6);
  });
});

describe('isThrow / isSettled thresholds', () => {
  it('flags a flick above THROW_V_MIN as a throw', () => {
    expect(isThrow({ x: THROW_V_MIN + 1, y: 0 })).toBe(true);
    expect(isThrow({ x: 0, y: THROW_V_MIN - 1 })).toBe(false);
  });
  it('treats a near-stationary velocity as settled', () => {
    expect(isSettled({ x: 10, y: 10 })).toBe(true);
    expect(isSettled({ x: 100, y: 0 })).toBe(false);
  });
});

describe('releaseVelocity (SPEC §8: last samples within 100ms, clamped)', () => {
  it('computes px/s from the sample window', () => {
    const samples: PointerSample[] = [
      { x: 0, y: 0, t: 0 },
      { x: 50, y: 20, t: 50 }, // +50px x / +20px y over 50ms
    ];
    const v = releaseVelocity(samples);
    expect(v.x).toBeCloseTo(1000, 3); // 50px / 0.05s
    expect(v.y).toBeCloseTo(400, 3);
  });
  it('returns zero with fewer than two samples', () => {
    expect(releaseVelocity([{ x: 1, y: 1, t: 1 }])).toEqual({ x: 0, y: 0 });
  });
  it('clamps an extreme flick to ±RELEASE_V_CLAMP', () => {
    const v = releaseVelocity([
      { x: 0, y: 0, t: 0 },
      { x: 5000, y: 0, t: 10 }, // 500000 px/s raw
    ]);
    expect(v.x).toBe(RELEASE_V_CLAMP);
  });
  it('only measures over the trailing window, ignoring stale samples', () => {
    const v = releaseVelocity([
      { x: 0, y: 0, t: 0 }, // stale (>100ms before the last)
      { x: 10, y: 0, t: 900 },
      { x: 40, y: 0, t: 950 }, // 30px over 50ms → 600 px/s
    ]);
    expect(v.x).toBeCloseTo(600, 3);
  });
});

describe('pushSample (bounded ring buffer, keeps last 5)', () => {
  it('never grows beyond RELEASE_SAMPLES', () => {
    const buf: PointerSample[] = [];
    for (let i = 0; i < 12; i++) pushSample(buf, { x: i, y: 0, t: i });
    expect(buf.length).toBe(5);
    expect(buf[buf.length - 1].x).toBe(11); // newest retained
    expect(buf[0].x).toBe(7); // oldest of the last 5
  });
});

describe('solveJump + arcPosition (FR-A5 parabolic jumpTo lands on target)', () => {
  const cases: Array<[string, { x: number; y: number }, { x: number; y: number }]> = [
    ['upward-right (onto a higher element)', { x: 100, y: 700 }, { x: 500, y: 300 }],
    ['downward-left', { x: 600, y: 200 }, { x: 150, y: 650 }],
    ['same height', { x: 200, y: 400 }, { x: 900, y: 400 }],
    ['straight up', { x: 300, y: 800 }, { x: 300, y: 250 }],
  ];
  for (const [label, start, target] of cases) {
    it(`lands on the target: ${label}`, () => {
      const arc = solveJump(start, target);
      const end = arcPosition(start, arc, arc.duration);
      expect(end.x).toBeCloseTo(target.x, 2);
      expect(end.y).toBeCloseTo(target.y, 2);
      expect(arc.duration).toBeGreaterThan(0);
    });
    it(`peaks JUMP_APEX above the higher endpoint: ${label}`, () => {
      const arc = solveJump(start, target);
      // Apex y is the minimum y over the flight (screen coords → smallest y is highest point).
      let minY = Infinity;
      for (let t = 0; t <= arc.duration; t += arc.duration / 200) {
        minY = Math.min(minY, arcPosition(start, arc, t).y);
      }
      const expectedApex = Math.min(start.y, target.y) - JUMP_APEX;
      expect(minY).toBeCloseTo(expectedApex, 1);
      expect(arc.apexY).toBeCloseTo(expectedApex, 6);
    });
  }

  it('launches upward (negative vy)', () => {
    const arc = solveJump({ x: 0, y: 500 }, { x: 100, y: 500 });
    expect(arc.vy).toBeLessThan(0);
  });
});

describe('landSquash (DESIGN §4.1: .82/1.12 → 1/1, instant when reduced-motion)', () => {
  it('starts squashed and eases back to identity', () => {
    const s0 = landSquash(0);
    expect(s0.sy).toBeCloseTo(0.82, 2);
    expect(s0.sx).toBeCloseTo(1.12, 2);
    const sEnd = landSquash(120);
    expect(sEnd).toEqual({ sx: 1, sy: 1 });
  });
  it('is a no-op under reduced motion (instant settle)', () => {
    expect(landSquash(0, true)).toEqual({ sx: 1, sy: 1 });
  });
});
