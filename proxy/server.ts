// proxy/server.ts
// The local claude-CLI proxy HTTP server (SPEC section 6). Binds 127.0.0.1:8790 ONLY, locks CORS to
// the extension origin (any chrome-extension:// in dev, the pinned origin in prod, never a web
// origin), answers the OPTIONS preflight, and routes POST /chat|/analyze|/summarize + GET /health.
// Bodies are size-capped (413) and JSON-parsed (400) before the route handlers run.

import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { PROXY_ROUTES } from '@shared/proxy-contracts';
import { loadConfig, type ProxyConfig } from './config';
import { handleAiRoute } from './routes';
import { probeClaude } from './claude';
import { sendJson, sendError, type HttpHeaders } from './http';
import type { AiRoute } from './prompts';

const AI_ROUTES: Record<string, AiRoute> = {
  [PROXY_ROUTES.chat]: 'chat',
  [PROXY_ROUTES.analyze]: 'analyze',
  [PROXY_ROUTES.summarize]: 'summarize',
};

/** Loopback-bound + this allowlist is the CORS lock (SPEC section 6). Never a web origin. */
function isOriginAllowed(origin: string | undefined, config: ProxyConfig): boolean {
  if (!origin) return true; // non-CORS caller (curl, same process) -- safe given loopback bind
  if (config.allowedOrigin) return origin === config.allowedOrigin;
  return origin.startsWith('chrome-extension://');
}

function corsHeaders(origin: string | undefined): HttpHeaders {
  if (!origin) return {};
  return { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' };
}

function readBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<{ tooLarge: boolean; text: string }> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let aborted = false;
    req.on('data', (c: Buffer) => {
      if (aborted) return;
      size += c.length;
      if (size > maxBytes) {
        aborted = true;
        // BUG-004: do NOT destroy the socket here. Destroying it in the same tick we resolve
        // tears the connection down before the caller can flush the 413 envelope (sendError
        // runs a microtask later). Just stop consuming the still-arriving body and hand back
        // { tooLarge:true }; the caller flushes the 413, THEN tears the request down.
        req.pause();
        resolveBody({ tooLarge: true, text: '' });
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!aborted) resolveBody({ tooLarge: false, text: Buffer.concat(chunks).toString('utf8') });
    });
    req.on('error', (e) => {
      if (!aborted) rejectBody(e);
    });
  });
}

async function handleHealth(
  config: ProxyConfig,
  res: ServerResponse,
  cors: HttpHeaders,
): Promise<void> {
  if (config.fake) {
    sendJson(
      res,
      200,
      { ok: true, claude: { available: true, version: 'fake' }, model: config.model, fake: true },
      cors,
    );
    return;
  }
  const claude = await probeClaude();
  sendJson(res, 200, { ok: true, claude, model: config.model, fake: false }, cors);
}

async function handle(req: IncomingMessage, res: ServerResponse, config: ProxyConfig): Promise<void> {
  try {
    const origin = req.headers.origin;
    if (!isOriginAllowed(origin, config)) {
      sendError(res, 'FORBIDDEN_ORIGIN', 'Origin is not allowed.');
      return;
    }
    const cors = corsHeaders(origin);
    const method = req.method ?? 'GET';
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;

    if (method === 'OPTIONS') {
      res.writeHead(204, {
        ...cors,
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '600',
      });
      res.end();
      return;
    }

    if (pathname === PROXY_ROUTES.health) {
      if (method !== 'GET') {
        sendError(res, 'METHOD_NOT_ALLOWED', 'Use GET for /health.', { ...cors, Allow: 'GET, OPTIONS' });
        return;
      }
      await handleHealth(config, res, cors);
      return;
    }

    const aiRoute = AI_ROUTES[pathname];
    if (aiRoute) {
      if (method !== 'POST') {
        sendError(res, 'METHOD_NOT_ALLOWED', 'Use POST for AI routes.', {
          ...cors,
          Allow: 'POST, OPTIONS',
        });
        return;
      }
      const body = await readBody(req, config.maxBodyBytes);
      if (body.tooLarge) {
        // BUG-004: flush the 413 envelope FIRST, then tear the request down. `Connection: close`
        // makes the server close the socket after the response is sent (the client is still
        // uploading); destroying the request only AFTER the response has flushed ('finish')
        // discards the unread body without racing the 413 to the client.
        res.on('finish', () => req.destroy());
        sendError(res, 'PAYLOAD_TOO_LARGE', 'Request body exceeds the size limit.', {
          ...cors,
          Connection: 'close',
        });
        return;
      }
      let json: unknown;
      try {
        json = JSON.parse(body.text);
      } catch {
        sendError(res, 'BAD_REQUEST', 'Body is not valid JSON.', cors);
        return;
      }
      await handleAiRoute(aiRoute, json, config, res, cors);
      return;
    }

    sendJson(res, 404, { ok: false, error: { code: 'BAD_REQUEST', message: 'Unknown route.' } }, cors);
  } catch {
    if (!res.headersSent) {
      sendError(res, 'INTERNAL', 'Internal proxy error.');
    } else {
      try {
        res.end();
      } catch {
        /* ignore */
      }
    }
  }
}

export function createServer(config: ProxyConfig): http.Server {
  return http.createServer((req, res) => {
    void handle(req, res, config);
  });
}

export function start(config: ProxyConfig = loadConfig()): http.Server {
  const server = createServer(config);
  server.listen(config.port, config.host, () => {
    process.stdout.write(
      `Momo proxy listening on http://${config.host}:${config.port} (fake=${config.fake})\n`,
    );
  });
  return server;
}

// Start only when executed directly (e.g. `tsx proxy/server.ts`), not when imported by tests.
const entryArg = process.argv[1] ?? '';
const invokedDirectly =
  entryArg.endsWith('server.ts') ||
  entryArg.endsWith('server.js') ||
  (() => {
    try {
      return pathToFileURL(resolve(entryArg)).href === import.meta.url;
    } catch {
      return false;
    }
  })();

if (invokedDirectly) start();
