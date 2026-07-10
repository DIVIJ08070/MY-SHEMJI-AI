// Mascot state machine (SPEC §8). The *behaviour* of each state lives in `mascot.ts`; this
// module owns the small PURE pieces: the state vocabulary, the weighted roam scheduler over
// {idle, walk, sit, sleep}, and per-state hold durations. Keeping these pure keeps the
// transition logic deterministic under a seeded RNG (testable, no DOM).

import type { RoamIntensity } from './physics';

/** Every mascot state (SPEC §8 table). `roam` is the scheduler, not a state. */
export type MascotState =
  | 'idle'
  | 'walk'
  | 'sit'
  | 'sleep'
  | 'climb'
  | 'drag'
  | 'fall'
  | 'throw'
  | 'jumpTo'
  | 'grab';

/** Roam-schedulable states (the weighted-random idle behaviours, FR-A1). */
export type RoamState = 'idle' | 'walk' | 'sit' | 'sleep';

/** States that cost ~zero physics — the loop can early-return its physics work (SPEC §8). */
export const STATIC_STATES: ReadonlySet<MascotState> = new Set(['idle', 'sit', 'sleep']);

/**
 * Roam weights by intensity (SPEC §8: "calm favors idle/sit; chaotic favors walk").
 * Reduced-motion / calm mode forces `calm` weights upstream.
 */
export const ROAM_WEIGHTS: Record<RoamIntensity, Record<RoamState, number>> = {
  calm: { idle: 5, sit: 4, sleep: 2, walk: 1 },
  normal: { idle: 3, walk: 4, sit: 2, sleep: 1 },
  chaotic: { idle: 1.5, walk: 7, sit: 1, sleep: 0.5 },
};

/** Hold-duration ranges per roam state (ms) — how long the mascot stays before re-rolling. */
export const HOLD_MS: Record<RoamState, [number, number]> = {
  idle: [1000, 4000],
  walk: [1500, 4500],
  sit: [2000, 6000],
  sleep: [4000, 9000],
};

/** Chance (0–1) that hitting a viewport wall while walking starts a climb (FR-A2). */
export const CLIMB_CHANCE = 0.35;

/** Pick a roam state by weight for the given intensity. `rng` returns [0,1). */
export function pickRoamState(intensity: RoamIntensity, rng: () => number = Math.random): RoamState {
  const weights = ROAM_WEIGHTS[intensity];
  const total = weights.idle + weights.walk + weights.sit + weights.sleep;
  let r = rng() * total;
  const order: RoamState[] = ['idle', 'walk', 'sit', 'sleep'];
  for (const s of order) {
    r -= weights[s];
    if (r < 0) return s;
  }
  return 'idle';
}

/** A random hold duration (ms) for a roam state, within its `HOLD_MS` range. */
export function holdMs(state: RoamState, rng: () => number = Math.random): number {
  const [lo, hi] = HOLD_MS[state];
  return lo + rng() * (hi - lo);
}

/** The classic pose (character.json action) that renders a given state. */
export function poseForState(state: MascotState): string {
  switch (state) {
    case 'idle':
      return 'stand';
    case 'walk':
      return 'walk';
    case 'sit':
      return 'sit';
    case 'sleep':
      return 'sleep';
    case 'climb':
      return 'climb';
    case 'drag':
      return 'drag';
    case 'fall':
      return 'fall';
    case 'throw':
      return 'throw';
    case 'grab':
      return 'grab';
    case 'jumpTo':
      return 'fall'; // airborne pose during a jump arc
    default:
      return 'stand';
  }
}
