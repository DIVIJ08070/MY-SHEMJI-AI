import { z } from 'zod';
import { MAX_PERSONA_CHARS } from './constants';

// Local proxy request/response/error contracts (SPEC §6). One zod source shared by the proxy
// (which validates every inbound body) and the service-worker proxy-client (which parses
// responses). Caps on contentText differ per route (chat 6000 / summarize 16000) and are
// enforced by sanitize.ts before embedding — not pinned in these schemas.

// ── Shared value types (also used by shared/messages.ts) ───────────────────
export const VerdictSchema = z.enum(['keep', 'throw', 'unsure']);
export type Verdict = z.infer<typeof VerdictSchema>;

export const ElementKindSchema = z.enum(['text', 'table', 'image', 'chart', 'mixed']);
export type ElementKind = z.infer<typeof ElementKindSchema>;

/** Sanitized page context built by the content script (SPEC §5). */
export const PageContextSchema = z.object({
  title: z.string(),
  url: z.string(),
  metaDescription: z.string(),
  contentText: z.string(),
  selectedText: z.string().optional(),
});
export type PageContext = z.infer<typeof PageContextSchema>;

/** A picked element's extracted signals (SPEC §6.2, §9). */
export const ExtractedElementSchema = z.object({
  kind: ElementKindSchema,
  text: z.string().optional(), // text/mixed
  csv: z.string().optional(), // table
  altText: z.string().optional(),
  ariaLabels: z.array(z.string()).optional(),
  headingContext: z.string().optional(), // e.g. "H2: Quarterly revenue"
  visionStub: z.boolean().optional(), // canvas/img with no readable data (FR-D4)
});
export type ExtractedElement = z.infer<typeof ExtractedElementSchema>;

export const ChatMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

// ── Requests (SPEC §6.1–6.3) ───────────────────────────────────────────────
export const ChatRequestSchema = z.object({
  messages: z.array(ChatMessageSchema).min(1), // full per-tab history, capped
  pageContext: PageContextSchema,
  persona: z.string().max(MAX_PERSONA_CHARS),
  stream: z.boolean().default(true),
  model: z.string().optional(), // omitted => MOMO_MODEL / CLI default
});
export type ChatRequest = z.infer<typeof ChatRequestSchema>;

export const AnalyzeRequestSchema = z.object({
  element: ExtractedElementSchema,
  pageContext: PageContextSchema,
  persona: z.string().max(MAX_PERSONA_CHARS),
  stream: z.boolean().default(true),
  model: z.string().optional(),
});
export type AnalyzeRequest = z.infer<typeof AnalyzeRequestSchema>;

export const SummarizeRequestSchema = z.object({
  pageContext: PageContextSchema,
  persona: z.string().max(MAX_PERSONA_CHARS),
  stream: z.boolean().default(true),
  model: z.string().optional(),
});
export type SummarizeRequest = z.infer<typeof SummarizeRequestSchema>;

// ── Non-stream success responses (SPEC §6.1–6.4) ───────────────────────────
export const ChatResponseSchema = z.object({
  ok: z.literal(true),
  reply: z.string(),
  verdict: VerdictSchema.nullable(), // always null for chat
  model: z.string().nullable(),
});
export type ChatResponse = z.infer<typeof ChatResponseSchema>;

export const AnalyzeResponseSchema = z.object({
  ok: z.literal(true),
  insight: z.string(), // 2–4 sentences (FR-D5)
  verdict: VerdictSchema, // SUGGESTION only; the user confirms
  model: z.string().nullable(),
});
export type AnalyzeResponse = z.infer<typeof AnalyzeResponseSchema>;

export const SummarizeResponseSchema = z.object({
  ok: z.literal(true),
  summary: z.string(),
  model: z.string().nullable(),
});
export type SummarizeResponse = z.infer<typeof SummarizeResponseSchema>;

export const HealthResponseSchema = z.object({
  ok: z.literal(true),
  claude: z.object({ available: z.boolean(), version: z.string().optional() }),
  model: z.string().nullable(),
  fake: z.boolean(),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

// ── SSE stream events (SPEC §6.1); the `done` payload differs per route ─────
export const SseDeltaSchema = z.object({ text: z.string() });
export type SseDelta = z.infer<typeof SseDeltaSchema>;

export const SseChatDoneSchema = z.object({ reply: z.string(), verdict: VerdictSchema.nullable() });
export type SseChatDone = z.infer<typeof SseChatDoneSchema>;

export const SseAnalyzeDoneSchema = z.object({ insight: z.string(), verdict: VerdictSchema });
export type SseAnalyzeDone = z.infer<typeof SseAnalyzeDoneSchema>;

export const SseSummarizeDoneSchema = z.object({ summary: z.string() });
export type SseSummarizeDone = z.infer<typeof SseSummarizeDoneSchema>;

/** SSE event names emitted by the proxy. */
export const SSE_EVENT = { delta: 'delta', done: 'done', error: 'error' } as const;

// ── Error envelope + HTTP status map (SPEC §6.5) ───────────────────────────
export const ProxyErrorCodeSchema = z.enum([
  'BAD_REQUEST',
  'FORBIDDEN_ORIGIN',
  'PAYLOAD_TOO_LARGE',
  'METHOD_NOT_ALLOWED',
  'CLAUDE_UNAVAILABLE',
  'CLAUDE_TIMEOUT',
  'CLAUDE_ERROR',
  'INTERNAL',
]);
export type ProxyErrorCode = z.infer<typeof ProxyErrorCodeSchema>;

export const ProxyErrorSchema = z.object({
  ok: z.literal(false),
  error: z.object({ code: ProxyErrorCodeSchema, message: z.string() }),
});
export type ProxyError = z.infer<typeof ProxyErrorSchema>;

/** Canonical HTTP status for each proxy error code (SPEC §6.5). */
export const PROXY_ERROR_STATUS: Record<ProxyErrorCode, number> = {
  BAD_REQUEST: 400,
  FORBIDDEN_ORIGIN: 403,
  PAYLOAD_TOO_LARGE: 413,
  METHOD_NOT_ALLOWED: 405,
  CLAUDE_UNAVAILABLE: 503,
  CLAUDE_TIMEOUT: 504,
  CLAUDE_ERROR: 502,
  INTERNAL: 500,
};

/** Proxy route paths. */
export const PROXY_ROUTES = {
  chat: '/chat',
  analyze: '/analyze',
  summarize: '/summarize',
  health: '/health',
} as const;
