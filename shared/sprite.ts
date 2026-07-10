import { z } from 'zod';

// CharacterManifest schema (SPEC §7). One JSON file per pack; frames are zero-padded
// numbered PNGs in a `frames/` folder — the classic shimeji format, drop-in with no code
// change. Validated with zod at load time so a malformed pack fails gracefully.

/** One animation, referencing 1-based frame indices. */
export const ActionSpecSchema = z.object({
  /** 1-based frame numbers (map to frames/NNNN.png). */
  frames: z.array(z.number().int().positive()).min(1),
  fps: z.number().positive(),
  loop: z.boolean(),
  /** AI poses (thinking/analyzing/talking/celebrating) fall back when a pack lacks them. */
  aiPose: z.boolean().optional(),
  /** Classic pose to substitute if this AI pose is missing (FR-B4). */
  fallback: z.string().optional(),
});
export type ActionSpec = z.infer<typeof ActionSpecSchema>;

export const CharacterManifestSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  version: z.string().min(1),
  author: z.string(),
  /** FR-B6: original/licensed art only. */
  license: z.string(),
  frameSize: z.object({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  }),
  /** Feet anchor within the frame, for floor/element seating. */
  anchor: z.object({ x: z.number(), y: z.number() }),
  /** Folder holding the numbered PNG frames (relative to the pack dir). */
  frameDir: z.string().min(1),
  frameCount: z.number().int().positive(),
  defaultFps: z.number().positive(),
  /** Default persona system-prompt for this character. */
  persona: z.string(),
  actions: z.record(z.string(), ActionSpecSchema),
});
export type CharacterManifest = z.infer<typeof CharacterManifestSchema>;

/** `characters/index.json` — the data-only pack registry (drop-in rule, SPEC §7). */
export const CharacterIndexSchema = z.array(z.string().min(1));
export type CharacterIndex = z.infer<typeof CharacterIndexSchema>;

// Canonical pose names. Every pack must supply the CLASSIC actions; AI poses fall back to a
// nearest classic pose when a pack omits them (FR-B4), so legacy classic-only packs load
// unchanged.
export const CLASSIC_ACTIONS = [
  'stand',
  'walk',
  'climb',
  'sit',
  'fall',
  'drag',
  'grab',
  'throw',
  'sleep',
] as const;
export const AI_ACTIONS = ['thinking', 'analyzing', 'talking', 'celebrating'] as const;

/** Default nearest-classic-pose substitution when an AI pose (and its declared `fallback`) is absent. */
export const AI_POSE_FALLBACK: Record<(typeof AI_ACTIONS)[number], (typeof CLASSIC_ACTIONS)[number]> =
  {
    thinking: 'sit',
    analyzing: 'sit',
    talking: 'stand',
    celebrating: 'stand',
  };

export type ClassicAction = (typeof CLASSIC_ACTIONS)[number];
export type AiAction = (typeof AI_ACTIONS)[number];
export type ActionName = ClassicAction | AiAction;
