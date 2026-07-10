// extension/background/proxy-client.ts
// The SOLE network egress for the whole extension (SPEC §4/§5/§15). Only the service worker
// imports this; content scripts never fetch the proxy directly. Because the SW's requests carry
// an `Origin: chrome-extension://<id>` header, the local proxy's CORS lock accepts them and page
// CSP `connect-src` can never block AI calls.
//
// NOTE on the Origin header: `Origin` is a Fetch "forbidden header" — the browser sets it to the
// extension's own origin automatically and it cannot be overridden from `headers`. So we do NOT
// set it manually (that would be silently dropped); the proxy still receives the correct origin.
//
// Talks to 127.0.0.1:<port> → POST /chat|/analyze|/summarize (SSE stream) + GET /health.
// Streaming: reads the SSE body (`event:`/`data:` frames), relays each `delta.text` via onDelta,
// resolves on the terminal `done` event, and throws a typed ProxyClientError on an `error` event,
// a non-200 envelope, or a network failure — mapped to the §5 MsgErrorCode vocabulary.

import {
  PROXY_ROUTES,
  SSE_EVENT,
  ProxyErrorSchema,
  HealthResponseSchema,
  type Verdict,
  type ProxyErrorCode,
  type HealthResponse,
} from '@shared/proxy-contracts';
import { proxyBaseUrl } from '@shared/constants';
import type { MsgErrorCode } from '@shared/messages';

export type ProxyRoute = 'chat' | 'analyze' | 'summarize';

/** Normalized terminal result for the SW: reply text + (analyze-only) suggested verdict. */
export interface StreamResult {
  reply: string;
  verdict: Verdict | null;
}

/** Carries a §5 messaging error code so the SW can forward it verbatim as AI_ERROR. */
export class ProxyClientError extends Error {
  constructor(
    public readonly code: MsgErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ProxyClientError';
  }
}

/** Map a proxy HTTP error code (SPEC §6.5) → the §5 content↔SW messaging code. */
function mapProxyCode(code: ProxyErrorCode | string | undefined): MsgErrorCode {
  switch (code) {
    case 'CLAUDE_UNAVAILABLE':
      return 'CLAUDE_UNAVAILABLE';
    case 'CLAUDE_TIMEOUT':
      return 'CLAUDE_TIMEOUT';
    case 'CLAUDE_ERROR':
      return 'CLAUDE_UNAVAILABLE'; // non-zero exit / unparseable envelope → treat as claude unavailable
    case 'BAD_REQUEST':
    case 'PAYLOAD_TOO_LARGE':
    case 'METHOD_NOT_ALLOWED':
      return 'BAD_REQUEST';
    case 'FORBIDDEN_ORIGIN':
      return 'PROXY_UNREACHABLE'; // CORS reject — the SW can't usefully reach the proxy
    default:
      return 'INTERNAL';
  }
}

interface SseFrame {
  event: string;
  data: string;
}

/** Parse one raw SSE frame ("event: x\n data: y\n data: z") into { event, data }. */
function parseFrame(chunk: string): SseFrame {
  let event = 'message';
  const dataLines: string[] = [];
  for (const rawLine of chunk.split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    if (line.startsWith(':')) continue; // comment
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    // Per the SSE spec a single leading space after the colon is stripped.
    const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '');
    if (field === 'event') event = value;
    else if (field === 'data') dataLines.push(value);
  }
  return { event, data: dataLines.join('\n') };
}

/** Find the next SSE frame boundary (blank line — LF or CRLF) and its length. */
function findBoundary(buf: string): { index: number; length: number } | null {
  const lf = buf.indexOf('\n\n');
  const crlf = buf.indexOf('\r\n\r\n');
  if (lf === -1 && crlf === -1) return null;
  if (crlf !== -1 && (lf === -1 || crlf < lf)) return { index: crlf, length: 4 };
  return { index: lf, length: 2 };
}

/** Async-iterate SSE frames from a fetch response body, split on the blank-line boundary. */
async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<SseFrame> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let boundary = findBoundary(buf);
      while (boundary) {
        const frame = buf.slice(0, boundary.index);
        buf = buf.slice(boundary.index + boundary.length);
        if (frame.trim()) yield parseFrame(frame);
        boundary = findBoundary(buf);
      }
    }
    if (buf.trim()) yield parseFrame(buf);
  } finally {
    reader.releaseLock();
  }
}

/** Normalize a route's terminal `done` payload into { reply, verdict }. */
function normalizeDone(route: ProxyRoute, data: Record<string, unknown>): StreamResult {
  if (route === 'analyze') {
    const verdict = data.verdict;
    return {
      reply: typeof data.insight === 'string' ? data.insight : '',
      verdict:
        verdict === 'keep' || verdict === 'throw' || verdict === 'unsure' ? verdict : 'unsure',
    };
  }
  if (route === 'summarize') {
    return { reply: typeof data.summary === 'string' ? data.summary : '', verdict: null };
  }
  return { reply: typeof data.reply === 'string' ? data.reply : '', verdict: null };
}

/**
 * POST an AI request to the proxy with `stream:true` and relay the SSE.
 * @param onDelta called with each streamed text chunk (already contract-validated shape)
 * @param signal  abort when the client Port disconnects (no decrement, no further posting)
 */
export async function streamAi(
  route: ProxyRoute,
  body: Record<string, unknown>,
  port: number,
  onDelta: (text: string) => void,
  signal?: AbortSignal,
): Promise<StreamResult> {
  const url = proxyBaseUrl(port) + PROXY_ROUTES[route];
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, stream: true }),
      signal,
    });
  } catch (e) {
    if (signal?.aborted) throw e; // caller-initiated abort — surfaced, then swallowed by the SW
    throw new ProxyClientError('PROXY_UNREACHABLE', 'Could not reach the local Momo proxy.');
  }

  if (!res.ok) {
    // Non-2xx bodies are the §6.5 JSON error envelope (never SSE).
    const envelope = ProxyErrorSchema.safeParse(await res.json().catch(() => null));
    const code = envelope.success ? envelope.data.error.code : undefined;
    const message = envelope.success ? envelope.data.error.message : `Proxy HTTP ${res.status}.`;
    throw new ProxyClientError(mapProxyCode(code), message);
  }
  if (!res.body) throw new ProxyClientError('PROXY_UNREACHABLE', 'Proxy returned no response body.');

  let result: StreamResult | null = null;
  for await (const frame of readSse(res.body)) {
    if (frame.event === SSE_EVENT.delta) {
      const parsed = safeJson(frame.data);
      const text = parsed && typeof parsed.text === 'string' ? parsed.text : null;
      if (text) onDelta(text);
    } else if (frame.event === SSE_EVENT.done) {
      result = normalizeDone(route, safeJson(frame.data) ?? {});
    } else if (frame.event === SSE_EVENT.error) {
      const parsed = safeJson(frame.data) ?? {};
      throw new ProxyClientError(
        mapProxyCode(typeof parsed.code === 'string' ? parsed.code : undefined),
        typeof parsed.message === 'string' ? parsed.message : 'Proxy stream error.',
      );
    }
  }

  if (!result) throw new ProxyClientError('INTERNAL', 'Stream ended without a done event.');
  return result;
}

function safeJson(s: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(s);
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** GET /health for the popup's proxy-status indicator (SPEC §6.4). Returns null if unreachable. */
export async function checkHealth(port: number): Promise<HealthResponse | null> {
  try {
    const res = await fetch(proxyBaseUrl(port) + PROXY_ROUTES.health, { method: 'GET' });
    if (!res.ok) return null;
    const parsed = HealthResponseSchema.safeParse(await res.json());
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
