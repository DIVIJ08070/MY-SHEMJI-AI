import { describe, it, expect } from 'vitest';
import {
  PROXY_PORT,
  DEFAULT_QUOTA_LIMIT,
  MOMO_FRAME_COUNT,
  BREAKPOINTS,
  proxyBaseUrl,
} from '@shared/constants';
import { CsRequestSchema, AiStreamEventSchema } from '@shared/messages';
import { ChatRequestSchema, PROXY_ERROR_STATUS } from '@shared/proxy-contracts';
import { SettingsSchema, DEFAULT_SETTINGS } from '@shared/storage';
import { CharacterManifestSchema, AI_POSE_FALLBACK } from '@shared/sprite';
import { buildPersona } from '@shared/persona';

// Foundation smoke tests (T2): exercise every shared/ module so a scaffold regression is
// caught. The full per-domain suites (physics, loader, extract, guard, quota, proxy-prompt)
// live under this directory and land with their owning tasks (T3–T11).

describe('shared/constants', () => {
  it('pins the load-bearing constants', () => {
    expect(PROXY_PORT).toBe(8790);
    expect(DEFAULT_QUOTA_LIMIT).toBe(30);
    expect(MOMO_FRAME_COUNT).toBe(46);
    expect(BREAKPOINTS).toEqual({ mobile: 375, tablet: 768, desktop: 1280 });
    expect(proxyBaseUrl()).toBe('http://127.0.0.1:8790');
  });
});

describe('shared/storage', () => {
  it('parses documented defaults from an empty object', () => {
    const s = SettingsSchema.parse({});
    expect(s.globalEnabled).toBe(true);
    expect(s.characterId).toBe('momo');
    expect(s.size).toBe('M');
    expect(s.count).toBe(1);
    expect(s.proxyPort).toBe(8790);
    expect(s.dataControls).toEqual({ allowPageText: true, allowSelection: true });
    expect(DEFAULT_SETTINGS).toEqual(s);
  });
});

describe('shared/messages', () => {
  it('validates a well-formed CS request and rejects an unknown type', () => {
    expect(CsRequestSchema.safeParse({ type: 'SETTINGS_GET' }).success).toBe(true);
    expect(CsRequestSchema.safeParse({ type: 'SITE_STATE_SET', origin: 'https://x', enabled: false }).success).toBe(true);
    expect(CsRequestSchema.safeParse({ type: 'NOPE' }).success).toBe(false);
  });

  it('validates AI stream events including a null verdict on done', () => {
    expect(AiStreamEventSchema.safeParse({ type: 'AI_DELTA', text: 'hi' }).success).toBe(true);
    expect(AiStreamEventSchema.safeParse({ type: 'AI_DONE', reply: 'r', verdict: null }).success).toBe(true);
    expect(AiStreamEventSchema.safeParse({ type: 'AI_DONE', reply: 'r', verdict: 'throw' }).success).toBe(true);
    expect(AiStreamEventSchema.safeParse({ type: 'AI_DONE', reply: 'r', verdict: 'nope' }).success).toBe(false);
  });
});

describe('shared/proxy-contracts', () => {
  it('defaults stream:true on a chat request and maps error codes to status', () => {
    const parsed = ChatRequestSchema.parse({
      messages: [{ role: 'user', content: 'what is this page about?' }],
      pageContext: { title: 'T', url: 'https://x', metaDescription: '', contentText: '' },
      persona: 'You are Momo.',
    });
    expect(parsed.stream).toBe(true);
    expect(PROXY_ERROR_STATUS.CLAUDE_TIMEOUT).toBe(504);
    expect(PROXY_ERROR_STATUS.FORBIDDEN_ORIGIN).toBe(403);
  });
});

describe('shared/sprite', () => {
  it('accepts a minimal valid manifest and rejects a malformed one', () => {
    const manifest = {
      id: 'x',
      name: 'X',
      version: '1.0.0',
      author: 'a',
      license: 'CC-BY-4.0',
      frameSize: { width: 128, height: 128 },
      anchor: { x: 64, y: 120 },
      frameDir: 'frames',
      frameCount: 2,
      defaultFps: 12,
      persona: 'p',
      actions: { stand: { frames: [1, 2], fps: 2, loop: true } },
    };
    expect(CharacterManifestSchema.safeParse(manifest).success).toBe(true);
    expect(CharacterManifestSchema.safeParse({ ...manifest, frameCount: -1 }).success).toBe(false);
    expect(AI_POSE_FALLBACK.analyzing).toBe('sit');
  });
});

describe('shared/persona', () => {
  it('falls back to the default persona and caps length', () => {
    expect(buildPersona(undefined, 'playful')).toContain('Momo');
    expect(buildPersona('x'.repeat(5000)).length).toBeLessThanOrEqual(1500);
  });
});
