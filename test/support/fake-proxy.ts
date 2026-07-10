// Instrumented fake proxy for the e2e suite (SPEC §6 / §13). Speaks the exact local-proxy wire
// contract the service worker's proxy-client expects — GET /health, POST /chat|/analyze|/summarize
// with SSE `event: delta` / `event: done` frames — while running fully offline (no `claude`, no
// login), exactly like the production proxy in `MOMO_FAKE_CLAUDE=1` mode.
//
// It adds ONE thing the production proxy can't give a test: a request-log SIDE CHANNEL. Every AI
// POST is counted, and two control routes expose/reset that count so `privacy.spec.ts` can PROVE
// that Privacy Mode makes ZERO network requests to the proxy (the SW short-circuits before any
// fetch) — and that turning it off lets the request through. Because this is test support (not the
// shipped proxy), instrumenting it here keeps the production `proxy/server.ts` untouched.
//
// Self-contained on purpose: it depends only on Node built-ins (no `@shared/*` alias), so it loads
// cleanly through Playwright's globalSetup TS loader regardless of tsconfig path resolution. The
// literals below (route paths, SSE event names, health shape) mirror shared/proxy-contracts.ts.

import http from 'node:http';

/** Must match shared/constants.ts PROXY_PORT + the extension's default settings.proxyPort. */
export const FAKE_PROXY_PORT = 8790;

/** Control-route paths (never called by the extension — a private side channel for the specs). */
export const REQUESTS_ROUTE = '/__momo/requests';
export const RESET_ROUTE = '/__momo/reset';

/** Deterministic canned bodies the specs assert on (mirror proxy/fake.ts shape, fixed text). */
export const FAKE_ANALYZE_INSIGHT =
  'Momo took a look: this element reads as real, useful content — worth keeping around.';
export const FAKE_ANALYZE_MARKER = 'worth keeping';
export const FAKE_CHAT_REPLY = 'Momo here — this page looks fine to me. Ask away!';
export const FAKE_SUMMARY = 'In short: a quarterly business review. Revenue is up and things look healthy.';

interface RouteCounts {
  chat: number;
  analyze: number;
  summarize: number;
}

export interface FakeProxyHandle {
  port: number;
  close: () => Promise<void>;
}

function corsHeaders(origin: string | undefined): Record<string, string> {
  // Mirror proxy/server.ts: echo any chrome-extension:// origin (dev CORS), never a web origin.
  if (!origin) return {};
  return { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' };
}

/** Split canned text into a few SSE deltas so the streaming path is genuinely exercised. */
function chunk(text: string): string[] {
  const words = text.split(/(\s+)/);
  const out: string[] = [];
  let buf = '';
  let n = 0;
  for (const w of words) {
    buf += w;
    if (w.trim()) n++;
    if (n >= 4) {
      out.push(buf);
      buf = '';
      n = 0;
    }
  }
  if (buf) out.push(buf);
  return out.length ? out : [text];
}

function writeSse(res: http.ServerResponse, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function streamReply(
  res: http.ServerResponse,
  cors: Record<string, string>,
  text: string,
  done: Record<string, unknown>,
): void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    ...cors,
  });
  for (const c of chunk(text)) writeSse(res, 'delta', { text: c });
  writeSse(res, 'done', done);
  res.end();
}

function sendJson(res: http.ServerResponse, status: number, body: unknown, cors: Record<string, string> = {}): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    ...cors,
  });
  res.end(payload);
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => resolve(''));
  });
}

/** Start the instrumented fake proxy on FAKE_PROXY_PORT. Resolves once it is listening. */
export function startFakeProxy(port: number = FAKE_PROXY_PORT): Promise<FakeProxyHandle> {
  const counts: RouteCounts = { chat: 0, analyze: 0, summarize: 0 };

  const server = http.createServer((req, res) => {
    void (async () => {
      const origin = req.headers.origin;
      const cors = corsHeaders(origin);
      const method = req.method ?? 'GET';
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;

      // CORS preflight (the extension has host_permissions so it usually skips this, but be safe).
      if (method === 'OPTIONS') {
        res.writeHead(204, {
          ...cors,
          'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
          'Access-Control-Max-Age': '600',
        });
        res.end();
        return;
      }

      // ── Control side channel (specs only) ──────────────────────────────────
      if (pathname === REQUESTS_ROUTE && method === 'GET') {
        sendJson(res, 200, { ...counts, total: counts.chat + counts.analyze + counts.summarize });
        return;
      }
      if (pathname === RESET_ROUTE && method === 'POST') {
        counts.chat = 0;
        counts.analyze = 0;
        counts.summarize = 0;
        sendJson(res, 200, { ok: true });
        return;
      }

      // ── Contract routes (SPEC §6) ──────────────────────────────────────────
      if (pathname === '/health' && method === 'GET') {
        sendJson(res, 200, { ok: true, claude: { available: true, version: 'fake' }, model: null, fake: true }, cors);
        return;
      }

      if (method === 'POST' && (pathname === '/chat' || pathname === '/analyze' || pathname === '/summarize')) {
        await readBody(req); // drain the request body (kept for parity; content not needed in fake mode)
        if (pathname === '/chat') {
          counts.chat++;
          streamReply(res, cors, FAKE_CHAT_REPLY, { reply: FAKE_CHAT_REPLY, verdict: null });
        } else if (pathname === '/analyze') {
          counts.analyze++;
          streamReply(res, cors, FAKE_ANALYZE_INSIGHT, { insight: FAKE_ANALYZE_INSIGHT, verdict: 'keep' });
        } else {
          counts.summarize++;
          streamReply(res, cors, FAKE_SUMMARY, { summary: FAKE_SUMMARY });
        }
        return;
      }

      sendJson(res, 404, { ok: false, error: { code: 'BAD_REQUEST', message: 'Unknown route.' } }, cors);
    })();
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => {
      resolve({
        port,
        close: () =>
          new Promise<void>((res) => {
            server.close(() => res());
          }),
      });
    });
  });
}
