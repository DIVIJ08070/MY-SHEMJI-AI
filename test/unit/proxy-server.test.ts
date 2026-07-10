import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { MAX_BODY_BYTES } from '@shared/constants';
import { createServer } from '../../proxy/server';
import type { ProxyConfig } from '../../proxy/config';

// T3 proxy server unit tests (SPEC section 6.5): the body-size cap must return the
// `413 PAYLOAD_TOO_LARGE` error envelope, NOT an empty reply / connection reset (BUG-004).
// Regression guard: the oversize path flushes the 413 BEFORE tearing the request down, and a
// normal small body still succeeds afterwards.

const baseConfig: ProxyConfig = {
  host: '127.0.0.1',
  port: 0, // ephemeral — never collides with a running proxy on 8790
  model: null,
  allowedOrigin: null,
  fake: true, // canned responses; oversize is caught before any route/spawn anyway
  maxBodyBytes: MAX_BODY_BYTES, // 256 KB, the real §6.5 cap
  chatTimeoutMs: 60_000,
  summarizeTimeoutMs: 90_000,
  maxBufferBytes: 16 * 1024 * 1024,
};

let server: http.Server | undefined;

afterEach(async () => {
  if (server) {
    await new Promise<void>((r) => server!.close(() => r()));
    server = undefined;
  }
});

function listen(config: ProxyConfig): Promise<number> {
  server = createServer(config);
  return new Promise((resolve) => {
    server!.listen(0, '127.0.0.1', () => {
      resolve((server!.address() as AddressInfo).port);
    });
  });
}

interface Res {
  status: number;
  body: string;
}

/** POST a raw body to the loopback proxy and collect the full HTTP response. */
function post(port: number, path: string, payload: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'chrome-extension://abcdefghijklmnop',
          'Content-Length': Buffer.byteLength(payload),
        },
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

describe('proxy body-size cap (BUG-004, SPEC §6.5)', () => {
  it('returns 413 PAYLOAD_TOO_LARGE with the error envelope for a >256 KB body', async () => {
    const port = await listen(baseConfig);
    // ~300 KB of valid JSON — comfortably over the 256 KB MAX_BODY_BYTES cap.
    const big = JSON.stringify({
      messages: [{ role: 'user', content: 'x'.repeat(300 * 1024) }],
      pageContext: { title: 'T', url: 'https://x', metaDescription: '', contentText: 'c' },
      persona: 'p',
      stream: false,
    });
    expect(Buffer.byteLength(big)).toBeGreaterThan(MAX_BODY_BYTES);

    const res = await post(port, '/chat', big);

    expect(res.status).toBe(413);
    const parsed = JSON.parse(res.body) as {
      ok: boolean;
      error: { code: string; message: string };
    };
    expect(parsed.ok).toBe(false);
    expect(parsed.error.code).toBe('PAYLOAD_TOO_LARGE');
    expect(typeof parsed.error.message).toBe('string');
  });

  it('stays healthy: a normal small body still returns 200 after an oversize request', async () => {
    const port = await listen(baseConfig);

    const big = JSON.stringify({
      messages: [{ role: 'user', content: 'x'.repeat(300 * 1024) }],
      pageContext: { title: 'T', url: 'https://x', metaDescription: '', contentText: 'c' },
      persona: 'p',
      stream: false,
    });
    const over = await post(port, '/chat', big);
    expect(over.status).toBe(413);

    const small = JSON.stringify({
      messages: [{ role: 'user', content: 'hi' }],
      pageContext: { title: 'T', url: 'https://x', metaDescription: '', contentText: 'c' },
      persona: 'p',
      stream: false,
    });
    const ok = await post(port, '/chat', small);
    expect(ok.status).toBe(200);
    expect((JSON.parse(ok.body) as { ok: boolean }).ok).toBe(true);
  });
});
