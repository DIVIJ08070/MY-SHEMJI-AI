import { describe, it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  loadCharacter,
  loadManifest,
  loadIndex,
  parseManifest,
  resolveActions,
  buildFrameUrls,
  frameFileName,
  framesForAction,
  SpriteLoadError,
  type LoaderDeps,
} from '../../extension/content/sprites/loader';
import { AI_ACTIONS } from '@shared/sprite';

// Sprite-loader suite (SPEC §7 / §13). Exercises the REAL committed Momo pack: the loader
// fetches character.json + the 46 PNG frames from disk and "decodes" them via an injected
// primitive that reads the PNG IHDR header (dependency-free) — proving the committed files
// are genuine 128×128 PNGs and that the loader collects exactly 46 frames. Fallback and
// error paths use in-memory manifests.

// vitest runs from the package root, so cwd is the repo root (where characters/ lives).
const ROOT = process.cwd();

/** Parse width/height from a PNG's IHDR chunk (bytes 16–23, big-endian). Throws on non-PNG. */
function pngSize(buf: Buffer): { width: number; height: number } {
  const SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 8; i++) {
    if (buf[i] !== SIG[i]) throw new Error('not a PNG');
  }
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/** LoaderDeps that read the real repo files off disk and "decode" via the PNG header. */
function diskDeps(overrides?: Partial<LoaderDeps>): LoaderDeps {
  return {
    getURL: (path: string) => join(ROOT, path),
    fetch: async (filePath: string) => {
      try {
        const buf = await readFile(filePath);
        return {
          ok: true,
          status: 200,
          blob: async () =>
            ({
              arrayBuffer: async () => buf,
              text: async () => buf.toString('utf8'),
            }) as unknown as Blob,
        };
      } catch {
        return { ok: false, status: 404, blob: async () => ({}) as Blob };
      }
    },
    createImageBitmap: async (blob: Blob) => {
      const buf = Buffer.from(await (blob as unknown as { arrayBuffer: () => Promise<Buffer> }).arrayBuffer());
      const { width, height } = pngSize(buf);
      return { width, height, close() {} } as unknown as ImageBitmap;
    },
    ...overrides,
  };
}

/** A minimal, valid in-memory manifest (classic actions only — every AI pose is absent). */
function classicOnlyManifest() {
  return {
    id: 'legacy',
    name: 'Legacy',
    version: '1.0.0',
    author: 'someone',
    license: 'CC-BY-4.0',
    frameSize: { width: 128, height: 128 },
    anchor: { x: 64, y: 120 },
    frameDir: 'frames',
    frameCount: 4,
    defaultFps: 8,
    persona: 'p',
    actions: {
      stand: { frames: [1], fps: 2, loop: true },
      walk: { frames: [2, 3], fps: 8, loop: true },
      sit: { frames: [4], fps: 2, loop: true },
    },
  };
}

describe('sprite loader — index registry', () => {
  it('loads and validates characters/index.json (data-only registration)', async () => {
    const index = await loadIndex(diskDeps());
    expect(index).toContain('momo');
    expect(Array.isArray(index)).toBe(true);
  });
});

describe('sprite loader — real Momo pack', () => {
  it('validates the manifest and reports 46 frames', async () => {
    const manifest = await loadManifest('momo', diskDeps());
    expect(manifest.id).toBe('momo');
    expect(manifest.frameCount).toBe(46);
    expect(manifest.frameSize).toEqual({ width: 128, height: 128 });
    expect(manifest.anchor).toEqual({ x: 64, y: 120 });
  });

  it('resolves 46 zero-padded frame URLs', async () => {
    const manifest = await loadManifest('momo', diskDeps());
    const urls = buildFrameUrls((p) => p, 'momo', manifest);
    expect(urls).toHaveLength(46);
    expect(urls[0]).toMatch(/characters\/momo\/frames\/0001\.png$/);
    expect(urls[45]).toMatch(/characters\/momo\/frames\/0046\.png$/);
  });

  it('decodes Momo to exactly 46 real 128×128 bitmaps', async () => {
    const loaded = await loadCharacter('momo', diskDeps());
    expect(loaded.frames).toHaveLength(46);
    for (const frame of loaded.frames) {
      expect(frame.width).toBe(128);
      expect(frame.height).toBe(128);
    }
    // Action frames map back onto decoded bitmaps.
    const walk = framesForAction(loaded, 'walk');
    expect(walk).toHaveLength(8);
    expect(walk.every((b) => b.width === 128)).toBe(true);
  });

  it('carries the real AI poses (no fallback needed) with aiPose set', async () => {
    const loaded = await loadCharacter('momo', diskDeps());
    for (const ai of AI_ACTIONS) {
      expect(loaded.actions[ai]).toBeDefined();
      expect(loaded.actions[ai].aiPose).toBe(true);
      expect(loaded.actions[ai].fallbackFrom).toBeUndefined(); // Momo ships them, no substitution
    }
    expect(loaded.actions.analyzing.frames).toEqual([35, 36, 37, 38]);
  });
});

describe('sprite loader — AI-pose fallback (FR-B4)', () => {
  it('substitutes the nearest classic pose when a pack omits AI poses', () => {
    const resolved = resolveActions(classicOnlyManifest());
    // thinking/analyzing → sit ; talking/celebrating → stand (shared/sprite AI_POSE_FALLBACK)
    expect(resolved.thinking.fallbackFrom).toBe('sit');
    expect(resolved.thinking.frames).toEqual([4]); // sit's frames
    expect(resolved.thinking.aiPose).toBe(true);
    expect(resolved.analyzing.fallbackFrom).toBe('sit');
    expect(resolved.talking.fallbackFrom).toBe('stand');
    expect(resolved.talking.frames).toEqual([1]); // stand's frames
    expect(resolved.celebrating.fallbackFrom).toBe('stand');
    // Classic actions are preserved verbatim.
    expect(resolved.walk.frames).toEqual([2, 3]);
    expect(resolved.walk.aiPose).toBe(false);
  });

  it('a full pack (Momo) keeps its own AI poses — no fallback applied', () => {
    const resolved = resolveActions({
      ...classicOnlyManifest(),
      frameCount: 6,
      actions: {
        stand: { frames: [1], fps: 2, loop: true },
        sit: { frames: [2], fps: 2, loop: true },
        talking: { frames: [3, 4], fps: 10, loop: true, aiPose: true, fallback: 'stand' },
        analyzing: { frames: [5, 6], fps: 8, loop: true, aiPose: true, fallback: 'sit' },
      },
    });
    expect(resolved.talking.frames).toEqual([3, 4]);
    expect(resolved.talking.fallbackFrom).toBeUndefined();
    // The two AI poses NOT declared still fall back.
    expect(resolved.thinking.fallbackFrom).toBe('sit');
    expect(resolved.celebrating.fallbackFrom).toBe('stand');
  });
});

describe('sprite loader — graceful failure', () => {
  it('rejects a malformed manifest (bad frameCount) via parseManifest', () => {
    const bad = { ...classicOnlyManifest(), frameCount: -1 };
    expect(() => parseManifest(bad)).toThrow(SpriteLoadError);
  });

  it('rejects a manifest whose action references an out-of-range frame', () => {
    const bad = classicOnlyManifest();
    bad.actions.walk.frames = [2, 99]; // frameCount is 4
    expect(() => parseManifest(bad)).toThrow(/out of range|frame 99/);
  });

  it('rejects when a frame file is missing (HTTP not ok)', async () => {
    const deps = diskDeps({
      // Serve the real manifest but fail every frame fetch.
      fetch: async (filePath: string) => {
        if (filePath.endsWith('character.json')) {
          const buf = await readFile(filePath);
          return {
            ok: true,
            status: 200,
            blob: async () => ({ text: async () => buf.toString('utf8') }) as unknown as Blob,
          };
        }
        return { ok: false, status: 404, blob: async () => ({}) as Blob };
      },
    });
    await expect(loadCharacter('momo', deps)).rejects.toThrow(SpriteLoadError);
  });

  it('frameFileName zero-pads to the classic 4-digit format', () => {
    expect(frameFileName(1)).toBe('0001.png');
    expect(frameFileName(46)).toBe('0046.png');
  });
});
