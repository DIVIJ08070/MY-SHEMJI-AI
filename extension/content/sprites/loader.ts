// Sprite-pack loader (SPEC §7, FR-B1/B2/B4).
//
// Runs INSIDE the content script. A pack is pure DATA: one `character.json`
// (CharacterManifest) + zero-padded numbered PNG frames in a `frames/` folder — the
// classic shimeji format. The loader:
//   1. fetches `characters/<id>/character.json` via `chrome.runtime.getURL` and
//      zod-validates it (a malformed pack fails gracefully, never crashes the page);
//   2. resolves every frame to `characters/<id>/<frameDir>/NNNN.png`, fetches the bytes
//      (the extension may load its own web-accessible resources) and decodes them to
//      `ImageBitmap`. Fetch-then-decode-then-canvas sidesteps the host page's CSP
//      `img-src`, so the mascot renders even on strict-CSP pages;
//   3. resolves the action table with **AI-pose fallback** (FR-B4): if a pack omits an
//      `aiPose` action (thinking/analyzing/talking/celebrating) the loader substitutes the
//      nearest classic pose, so legacy classic-only packs load unchanged.
//
// Drop-in rule (SPEC §7): a new standard-format pack = a folder `characters/<id>/` +
// one line in `characters/index.json`. This loader is pack-agnostic — no code change.
//
// I/O primitives are injected via `LoaderDeps` so the loader is unit-testable off-browser
// (jsdom has no `chrome`/`createImageBitmap`); production defaults bind the real globals.

import {
  CharacterManifestSchema,
  CharacterIndexSchema,
  AI_ACTIONS,
  AI_POSE_FALLBACK,
  CLASSIC_ACTIONS,
  type CharacterManifest,
  type CharacterIndex,
  type ActionName,
} from '@shared/sprite';

/** Raised for any pack-load failure (bad JSON, schema violation, missing frame). */
export class SpriteLoadError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'SpriteLoadError';
  }
}

/** Injectable I/O so the loader runs identically in the content script and in unit tests. */
export interface LoaderDeps {
  /** Map a bundle-relative resource path to a loadable URL (prod: `chrome.runtime.getURL`). */
  getURL: (path: string) => string;
  /** Fetch a URL to a Response-like object (prod: the global `fetch`). */
  fetch: (url: string) => Promise<{ ok: boolean; status: number; blob: () => Promise<Blob> }>;
  /** Decode image bytes to an `ImageBitmap` (prod: the global `createImageBitmap`). */
  createImageBitmap: (blob: Blob) => Promise<ImageBitmap>;
}

/** A manifest action after fallback resolution — always concrete, always renderable. */
export interface ResolvedAction {
  /** Canonical pose name (classic or AI). */
  name: string;
  /** 1-based frame indices into the decoded frame array. */
  frames: number[];
  fps: number;
  loop: boolean;
  /** True for AI poses (thinking/analyzing/talking/celebrating). */
  aiPose: boolean;
  /** Set when this AI pose was substituted from a classic pose because the pack omitted it. */
  fallbackFrom?: string;
}

/** A fully-loaded pack: validated manifest, decoded frames, and resolved action table. */
export interface LoadedCharacter {
  manifest: CharacterManifest;
  /** Decoded frames, 0-based: `frames[n - 1]` is the 1-based frame `n` (file `NNNN.png`). */
  frames: ImageBitmap[];
  /** Resolved URL of every frame, parallel to `frames`. */
  frameUrls: string[];
  /** Every action (classic + AI) with AI poses guaranteed present via fallback. */
  actions: Record<string, ResolvedAction>;
}

/** Zero-pad a 1-based frame number to the classic 4-digit filename (1 → "0001.png"). */
export function frameFileName(n: number): string {
  return `${String(n).padStart(4, '0')}.png`;
}

/** Bundle-relative path to a pack's manifest. */
export function manifestPath(id: string): string {
  return `characters/${id}/character.json`;
}

/** Bundle-relative path to a single frame file. */
export function framePath(id: string, frameDir: string, n: number): string {
  return `characters/${id}/${frameDir}/${frameFileName(n)}`;
}

/** Resolve all `frameCount` frame URLs (1-based order) for a pack. */
export function buildFrameUrls(
  getURL: LoaderDeps['getURL'],
  id: string,
  manifest: CharacterManifest,
): string[] {
  const urls: string[] = [];
  for (let n = 1; n <= manifest.frameCount; n++) {
    urls.push(getURL(framePath(id, manifest.frameDir, n)));
  }
  return urls;
}

/** Parse + zod-validate raw JSON into a CharacterManifest, throwing SpriteLoadError on any fault. */
export function parseManifest(raw: unknown): CharacterManifest {
  const result = CharacterManifestSchema.safeParse(raw);
  if (!result.success) {
    throw new SpriteLoadError(`Invalid character manifest: ${result.error.message}`, result.error);
  }
  const manifest = result.data;
  // Cross-field checks the schema can't express: every referenced frame is within range.
  for (const [action, spec] of Object.entries(manifest.actions)) {
    for (const frame of spec.frames) {
      if (frame > manifest.frameCount) {
        throw new SpriteLoadError(
          `Action "${action}" references frame ${frame} but frameCount is ${manifest.frameCount}.`,
        );
      }
    }
  }
  return manifest;
}

/**
 * Build the concrete action table with AI-pose fallback (FR-B4).
 * Classic actions are copied as declared. For each AI pose the pack omits, substitute the
 * nearest classic pose: its declared `fallback` if that classic action exists, else the
 * default map (thinking/analyzing→sit, talking/celebrating→stand), degrading to any present
 * classic action so the table is always renderable.
 */
export function resolveActions(manifest: CharacterManifest): Record<string, ResolvedAction> {
  const source = manifest.actions;
  const resolved: Record<string, ResolvedAction> = {};

  // 1. Copy every declared action verbatim.
  for (const [name, spec] of Object.entries(source)) {
    resolved[name] = {
      name,
      frames: [...spec.frames],
      fps: spec.fps,
      loop: spec.loop,
      aiPose: spec.aiPose ?? false,
    };
  }

  // 2. Guarantee each AI pose exists; substitute a classic pose when it's missing.
  for (const ai of AI_ACTIONS) {
    if (resolved[ai]) continue;
    const declared = source[ai]?.fallback;
    const fallbackName = pickFallback(ai, declared, source);
    const src = fallbackName ? source[fallbackName] : undefined;
    if (!src) continue; // pack has no classic pose at all — nothing renderable to fall back to.
    resolved[ai] = {
      name: ai,
      frames: [...src.frames],
      fps: src.fps,
      loop: src.loop,
      aiPose: true,
      fallbackFrom: fallbackName,
    };
  }

  return resolved;
}

/** Choose the best available classic pose to stand in for a missing AI pose. */
function pickFallback(
  ai: (typeof AI_ACTIONS)[number],
  declared: string | undefined,
  source: CharacterManifest['actions'],
): string | undefined {
  const candidates = [declared, AI_POSE_FALLBACK[ai], 'stand', 'sit', ...CLASSIC_ACTIONS];
  for (const c of candidates) {
    if (c && source[c]) return c;
  }
  // Last resort: any declared action at all.
  return Object.keys(source)[0];
}

/** Frames (decoded bitmaps) for a resolved action, in play order. */
export function framesForAction(loaded: LoadedCharacter, action: ActionName | string): ImageBitmap[] {
  const spec = loaded.actions[action];
  if (!spec) throw new SpriteLoadError(`Unknown action "${action}" for pack "${loaded.manifest.id}".`);
  return spec.frames.map((n) => loaded.frames[n - 1]);
}

// ── Default (production) I/O: bound to the real browser globals, evaluated lazily so
//    importing this module never touches `chrome` in a non-extension context (e.g. tests). ──
const defaultDeps: LoaderDeps = {
  getURL: (path) => chrome.runtime.getURL(path),
  fetch: (url) => fetch(url),
  createImageBitmap: (blob) => createImageBitmap(blob),
};

function withDefaults(deps?: Partial<LoaderDeps>): LoaderDeps {
  return { ...defaultDeps, ...deps };
}

/** Load + validate `characters/index.json` — the data-only pack registry (drop-in rule). */
export async function loadIndex(deps?: Partial<LoaderDeps>): Promise<CharacterIndex> {
  const d = withDefaults(deps);
  const url = d.getURL('characters/index.json');
  const res = await d.fetch(url);
  if (!res.ok) throw new SpriteLoadError(`Failed to fetch characters/index.json (HTTP ${res.status}).`);
  let json: unknown;
  try {
    json = JSON.parse(await (await res.blob()).text());
  } catch (e) {
    throw new SpriteLoadError('characters/index.json is not valid JSON.', e);
  }
  const parsed = CharacterIndexSchema.safeParse(json);
  if (!parsed.success) {
    throw new SpriteLoadError(`Invalid characters/index.json: ${parsed.error.message}`, parsed.error);
  }
  return parsed.data;
}

/** Fetch + validate a pack's manifest (no frame decoding). */
export async function loadManifest(id: string, deps?: Partial<LoaderDeps>): Promise<CharacterManifest> {
  const d = withDefaults(deps);
  const url = d.getURL(manifestPath(id));
  const res = await d.fetch(url);
  if (!res.ok) throw new SpriteLoadError(`Failed to fetch ${manifestPath(id)} (HTTP ${res.status}).`);
  let json: unknown;
  try {
    json = JSON.parse(await (await res.blob()).text());
  } catch (e) {
    throw new SpriteLoadError(`${manifestPath(id)} is not valid JSON.`, e);
  }
  return parseManifest(json);
}

/**
 * Fully load a pack: validate the manifest, decode all `frameCount` frames to `ImageBitmap`s,
 * and resolve the action table (AI-pose fallback applied). The returned `frames` array has
 * exactly `frameCount` entries — this is what the renderer (T6) draws from.
 */
export async function loadCharacter(id: string, deps?: Partial<LoaderDeps>): Promise<LoadedCharacter> {
  const d = withDefaults(deps);
  const manifest = await loadManifest(id, d);
  const frameUrls = buildFrameUrls(d.getURL, id, manifest);

  const frames = await Promise.all(
    frameUrls.map(async (url, i) => {
      let res;
      try {
        res = await d.fetch(url);
      } catch (e) {
        throw new SpriteLoadError(`Failed to fetch frame ${i + 1} (${url}).`, e);
      }
      if (!res.ok) {
        throw new SpriteLoadError(`Frame ${i + 1} unavailable (HTTP ${res.status}: ${url}).`);
      }
      try {
        return await d.createImageBitmap(await res.blob());
      } catch (e) {
        throw new SpriteLoadError(`Failed to decode frame ${i + 1} (${url}).`, e);
      }
    }),
  );

  return { manifest, frames, frameUrls, actions: resolveActions(manifest) };
}
