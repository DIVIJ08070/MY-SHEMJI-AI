// proxy/http.ts
// Small response helpers shared by server.ts and routes.ts: JSON bodies, the SPEC section 6.5 error
// envelope with its canonical status code, and Server-Sent Events for the streaming routes.

import type { ServerResponse } from 'node:http';
import { PROXY_ERROR_STATUS, type ProxyErrorCode } from '@shared/proxy-contracts';

export type HttpHeaders = Record<string, string>;

export function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: HttpHeaders = {},
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    ...headers,
  });
  res.end(payload);
}

export function sendError(
  res: ServerResponse,
  code: ProxyErrorCode,
  message: string,
  headers: HttpHeaders = {},
): void {
  const status = PROXY_ERROR_STATUS[code] ?? 500;
  sendJson(res, status, { ok: false, error: { code, message } }, headers);
}

export function startSse(res: ServerResponse, headers: HttpHeaders = {}): void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    ...headers,
  });
}

export function writeSse(res: ServerResponse, event: string, data: unknown): void {
  if (res.writableEnded) return;
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch {
    /* client disconnected mid-stream */
  }
}
