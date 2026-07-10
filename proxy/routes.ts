// proxy/routes.ts
// AI route handlers for POST /chat, /analyze, /summarize (SPEC section 6.1-6.3). Each: zod-validate
// the body -> 400 on failure; in fake mode return canned JSON/SSE; otherwise build the nonce-fenced
// prompt, call the hardened `claude` spawn, and shape the reply into the exact contract fields
// (reply/insight/summary + verdict). Streaming filters out the trailing suggested-verdict marker.

import type { ServerResponse } from 'node:http';
import {
  ChatRequestSchema,
  AnalyzeRequestSchema,
  SummarizeRequestSchema,
  SSE_EVENT,
  type Verdict,
  type ProxyErrorCode,
  type ChatRequest,
  type AnalyzeRequest,
  type SummarizeRequest,
} from '@shared/proxy-contracts';
import type { ProxyConfig } from './config';
import type { AiRoute } from './prompts';
import { buildPrompt } from './prompts';
import { parseModelReply, makeReplyStreamFilter } from './parse';
import { runClaudeJson, runClaudeStream, ClaudeError } from './claude';
import { fakeResult } from './fake';
import { sendJson, sendError, startSse, writeSse, type HttpHeaders } from './http';

interface Reply {
  reply: string;
  verdict: Verdict | null;
}

const SCHEMAS = {
  chat: ChatRequestSchema,
  analyze: AnalyzeRequestSchema,
  summarize: SummarizeRequestSchema,
} as const;

/** SSE terminal `done` payload per route (SPEC section 6.1-6.3). */
function doneData(route: AiRoute, r: Reply): Record<string, unknown> {
  if (route === 'chat') return { reply: r.reply, verdict: null };
  if (route === 'analyze') return { insight: r.reply, verdict: r.verdict ?? 'unsure' };
  return { summary: r.reply };
}

/** Non-stream success body per route (SPEC section 6.1-6.3). */
function nonStreamBody(route: AiRoute, r: Reply, model: string | null): Record<string, unknown> {
  if (route === 'chat') return { ok: true, reply: r.reply, verdict: null, model };
  if (route === 'analyze') return { ok: true, insight: r.reply, verdict: r.verdict ?? 'unsure', model };
  return { ok: true, summary: r.reply, model };
}

/** Split canned text into small groups so fake mode still exercises the SSE delta path. */
function chunkText(text: string): string[] {
  const parts = text.split(/(\s+)/);
  const chunks: string[] = [];
  let buf = '';
  let words = 0;
  for (const p of parts) {
    buf += p;
    if (p.trim().length > 0) words++;
    if (words >= 4) {
      chunks.push(buf);
      buf = '';
      words = 0;
    }
  }
  if (buf) chunks.push(buf);
  return chunks.length > 0 ? chunks : [text];
}

function toError(e: unknown): { code: ProxyErrorCode; message: string } {
  if (e instanceof ClaudeError) return { code: e.code, message: e.message };
  return { code: 'INTERNAL', message: 'Internal proxy error.' };
}

export async function handleAiRoute(
  route: AiRoute,
  rawBody: unknown,
  config: ProxyConfig,
  res: ServerResponse,
  cors: HttpHeaders,
): Promise<void> {
  const parsed = SCHEMAS[route].safeParse(rawBody);
  if (!parsed.success) {
    sendError(res, 'BAD_REQUEST', 'Request body failed validation.', cors);
    return;
  }
  const body = parsed.data as ChatRequest | AnalyzeRequest | SummarizeRequest;
  const stream = body.stream !== false;
  const model = body.model ?? config.model;
  const timeoutMs = route === 'summarize' ? config.summarizeTimeoutMs : config.chatTimeoutMs;

  // Fake mode: deterministic canned response, no spawn.
  if (config.fake) {
    const r = fakeResult(route, body);
    if (stream) {
      startSse(res, cors);
      for (const c of chunkText(r.reply)) writeSse(res, SSE_EVENT.delta, { text: c });
      writeSse(res, SSE_EVENT.done, doneData(route, r));
      res.end();
    } else {
      sendJson(res, 200, nonStreamBody(route, r, model), cors);
    }
    return;
  }

  const prompt = buildPrompt(route, body);

  if (stream) {
    startSse(res, cors);
    const filter = makeReplyStreamFilter();
    try {
      const full = await runClaudeStream(prompt, model, timeoutMs, config, (t) => {
        const safe = filter.feed(t);
        if (safe) writeSse(res, SSE_EVENT.delta, { text: safe });
      });
      const tail = filter.flush();
      if (tail) writeSse(res, SSE_EVENT.delta, { text: tail });
      const r = parseModelReply(full, { analyze: route === 'analyze' });
      writeSse(res, SSE_EVENT.done, doneData(route, r));
      res.end();
    } catch (e) {
      const { code, message } = toError(e);
      writeSse(res, SSE_EVENT.error, { code, message });
      res.end();
    }
    return;
  }

  try {
    const full = await runClaudeJson(prompt, model, timeoutMs, config);
    const r = parseModelReply(full, { analyze: route === 'analyze' });
    sendJson(res, 200, nonStreamBody(route, r, model), cors);
  } catch (e) {
    const { code, message } = toError(e);
    sendError(res, code, message, cors);
  }
}
