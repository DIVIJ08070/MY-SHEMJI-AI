// proxy/parse.ts
// Extracts the CLI JSON envelope and the model's reply into a zod-validated { reply, verdict }
// (SPEC section 6.6, 6.7). The model is asked to emit plain text plus, for analyze, a trailing
// suggested-verdict token. Anything off-contract is dropped: an unknown verdict token falls back
// to `unsure`, a chat/summarize reply never carries a verdict, and prose is used as-is.

import { z } from 'zod';
import { VerdictSchema, type Verdict } from '@shared/proxy-contracts';

/** The `claude --output-format json` result envelope (SPEC section 6.6). */
const CliResultEnvelopeSchema = z.object({
  type: z.literal('result'),
  subtype: z.string().optional(),
  is_error: z.boolean().optional(),
  result: z.string(),
});

/** Tolerated JSON reply shape if a model returns a structured object instead of the sentinel form. */
const ReplyJsonSchema = z.object({
  reply: z.string().optional(),
  insight: z.string().optional(),
  summary: z.string().optional(),
  verdict: z.unknown().optional(),
});

const VERDICT_RE = /@@VERDICT:(keep|throw|unsure)@@/i;
const STRAY_VERDICT_RE = /@@VERDICT:[a-z]+@@/gi;
const VERDICT_START = '@@VERDICT';

export interface ParsedReply {
  reply: string;
  verdict: Verdict | null;
}

export type StreamPiece = { kind: 'delta' | 'message' | 'result'; text: string } | null;

/** Parse the non-stream CLI JSON envelope and return the model's `result` text. Throws if absent. */
export function extractCliJson(raw: string): string {
  const attempt = (s: string): string | null => {
    let obj: unknown;
    try {
      obj = JSON.parse(s);
    } catch {
      return null;
    }
    const p = CliResultEnvelopeSchema.safeParse(obj);
    if (!p.success || p.data.is_error) return null;
    return p.data.result;
  };

  const whole = attempt(raw.trim());
  if (whole !== null) return whole;

  // Fallback: scan lines bottom-up for the result envelope (in case of leading log noise).
  const lines = raw
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const r = attempt(lines[i]);
    if (r !== null) return r;
  }
  throw new Error('No parseable claude result envelope.');
}

function stripCodeFences(input: string): string {
  const t = input.trim();
  const m = t.match(/^```[a-zA-Z0-9]*\n([\s\S]*?)\n```$/);
  return m ? m[1].trim() : t;
}

function tryJsonReply(raw: string): ParsedReply | null {
  const s = stripCodeFences(raw);
  if (!(s.startsWith('{') && s.endsWith('}'))) return null;
  let obj: unknown;
  try {
    obj = JSON.parse(s);
  } catch {
    return null;
  }
  const p = ReplyJsonSchema.safeParse(obj);
  if (!p.success) return null;
  const reply = p.data.reply ?? p.data.insight ?? p.data.summary;
  if (typeof reply !== 'string') return null;
  const v = VerdictSchema.safeParse(p.data.verdict);
  return { reply, verdict: v.success ? v.data : null };
}

/**
 * Turn the model's full text output into { reply, verdict }, zod-validated. For analyze, a missing
 * or off-contract verdict defaults to `unsure`; for chat/summarize, any verdict is dropped to null.
 */
export function parseModelReply(text: string, opts: { analyze: boolean }): ParsedReply {
  const raw = (text ?? '').toString().trim();
  let reply: string;
  let verdict: Verdict | null;

  const asJson = tryJsonReply(raw);
  if (asJson) {
    reply = asJson.reply;
    verdict = asJson.verdict;
  } else {
    const m = raw.match(VERDICT_RE);
    if (m && m.index !== undefined) {
      const v = VerdictSchema.safeParse(m[1].toLowerCase());
      verdict = v.success ? v.data : null;
      reply = raw.slice(0, m.index);
    } else {
      verdict = null;
      reply = raw;
    }
  }

  reply = stripCodeFences(reply).replace(STRAY_VERDICT_RE, '').trim();

  if (opts.analyze) return { reply, verdict: verdict ?? 'unsure' };
  return { reply, verdict: null };
}

/** Tolerantly classify one NDJSON line from `claude --output-format stream-json`. */
export function parseStreamLine(line: string): StreamPiece {
  const t = line.trim();
  if (!t) return null;
  let obj: unknown;
  try {
    obj = JSON.parse(t);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object') return null;
  const o = obj as Record<string, unknown>;

  if (o.type === 'result') {
    return { kind: 'result', text: typeof o.result === 'string' ? o.result : '' };
  }

  // Partial streaming event (content_block_delta text_delta), nested under `event` or flattened.
  const ev = (o.type === 'stream_event' ? o.event : (o.event ?? o)) as
    | Record<string, unknown>
    | undefined;
  if (ev && typeof ev === 'object' && ev.type === 'content_block_delta') {
    const delta = ev.delta as Record<string, unknown> | undefined;
    if (delta && delta.type === 'text_delta' && typeof delta.text === 'string') {
      return { kind: 'delta', text: delta.text };
    }
  }

  // A full assistant message (chunk-level fallback when no partials are emitted).
  if (o.type === 'assistant' && o.message && typeof o.message === 'object') {
    const content = (o.message as Record<string, unknown>).content;
    if (Array.isArray(content)) {
      const text = content
        .filter((b): b is Record<string, unknown> => !!b && typeof b === 'object')
        .filter((b) => b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text as string)
        .join('');
      if (text) return { kind: 'message', text };
    }
  }
  return null;
}

/**
 * Stateful filter for the streaming path: forwards reply text deltas but suppresses the trailing
 * suggested-verdict marker (and anything after it), holding back a partial-prefix tail across chunk
 * boundaries. `flush()` emits any held-back tail once the stream ends.
 */
export function makeReplyStreamFilter(): { feed(chunk: string): string; flush(): string } {
  let pending = '';
  let stopped = false;
  return {
    feed(chunk: string): string {
      if (stopped) return '';
      pending += chunk;
      const idx = pending.indexOf(VERDICT_START);
      if (idx >= 0) {
        const out = pending.slice(0, idx);
        pending = '';
        stopped = true;
        return out;
      }
      const maxHold = Math.min(VERDICT_START.length - 1, pending.length);
      let hold = 0;
      for (let k = maxHold; k > 0; k--) {
        if (pending.slice(pending.length - k) === VERDICT_START.slice(0, k)) {
          hold = k;
          break;
        }
      }
      const out = pending.slice(0, pending.length - hold);
      pending = hold ? pending.slice(pending.length - hold) : '';
      return out;
    },
    flush(): string {
      if (stopped) return '';
      const out = pending;
      pending = '';
      return out;
    },
  };
}
