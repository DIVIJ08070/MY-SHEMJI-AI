import { z } from 'zod';
import { SettingsSchema, RemovalRuleSchema, ChatTurnSchema } from './storage';
import { CharacterManifestSchema } from './sprite';
import { PageContextSchema, ExtractedElementSchema, VerdictSchema } from './proxy-contracts';

// content ↔ service-worker message contracts (SPEC §5). Discriminated unions on `type`, with
// zod schemas validated at the SW boundary. Two transports:
//   • one-shot   → chrome.runtime.sendMessage(CsRequest) => Promise<SwResponse>
//   • streaming  → chrome.runtime.connect({ name: `ai:<requestId>` }), AiStreamRequest first,
//                  then AiStreamEvent deltas back over the same port.

// ── Messaging error codes (SPEC §5) ────────────────────────────────────────
export const MsgErrorCodeSchema = z.enum([
  'QUOTA_EXCEEDED',
  'PRIVACY_MODE',
  'PROXY_UNREACHABLE',
  'CLAUDE_UNAVAILABLE',
  'CLAUDE_TIMEOUT',
  'BAD_REQUEST',
  'INTERNAL',
]);
export type MsgErrorCode = z.infer<typeof MsgErrorCodeSchema>;

// ── CS → SW : one-shot request union ───────────────────────────────────────
export const CsRequestSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('SETTINGS_GET') }),
  z.object({ type: z.literal('SETTINGS_SET'), patch: SettingsSchema.partial() }),
  z.object({ type: z.literal('SITE_STATE_GET'), origin: z.string() }),
  z.object({ type: z.literal('SITE_STATE_SET'), origin: z.string(), enabled: z.boolean() }),
  z.object({ type: z.literal('QUOTA_GET') }),
  z.object({ type: z.literal('QUOTA_CHECK') }), // peek, does NOT decrement
  z.object({ type: z.literal('CHARACTER_GET') }), // active pack manifest + resolved frame URLs
  z.object({ type: z.literal('CHARACTER_LIST') }), // gallery
  z.object({ type: z.literal('CHARACTER_SET'), id: z.string() }),
  z.object({ type: z.literal('CHAT_HISTORY_GET'), tabId: z.number() }),
  z.object({ type: z.literal('CHAT_HISTORY_CLEAR'), tabId: z.number() }),
  z.object({ type: z.literal('REMOVALS_GET'), origin: z.string() }),
  z.object({ type: z.literal('REMOVAL_ADD'), origin: z.string(), selector: z.string() }),
  z.object({ type: z.literal('REMOVAL_REMOVE'), origin: z.string(), selector: z.string() }),
  z.object({ type: z.literal('REMOVALS_CLEAR'), origin: z.string() }),
]);
export type CsRequest = z.infer<typeof CsRequestSchema>;

// ── SW → CS : one-shot response union (keyed to request) ───────────────────
export const CharacterListItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  previewFrameUrl: z.string(),
});
export type CharacterListItem = z.infer<typeof CharacterListItemSchema>;

// ok:true variants are discriminated on `type`; the ok:false error variant has no `type`.
const SwOkResponseSchema = z.discriminatedUnion('type', [
  z.object({ ok: z.literal(true), type: z.literal('SETTINGS'), settings: SettingsSchema }),
  z.object({
    ok: z.literal(true),
    type: z.literal('SITE_STATE'),
    origin: z.string(),
    enabled: z.boolean(),
  }),
  z.object({
    ok: z.literal(true),
    type: z.literal('QUOTA'),
    used: z.number(),
    limit: z.number(),
    remaining: z.number(),
    resetsAt: z.string(),
  }),
  z.object({
    ok: z.literal(true),
    type: z.literal('CHARACTER'),
    manifest: CharacterManifestSchema,
    frameUrls: z.array(z.string()),
  }),
  z.object({
    ok: z.literal(true),
    type: z.literal('CHARACTER_LIST'),
    characters: z.array(CharacterListItemSchema),
  }),
  z.object({
    ok: z.literal(true),
    type: z.literal('CHAT_HISTORY'),
    messages: z.array(ChatTurnSchema),
  }),
  z.object({ ok: z.literal(true), type: z.literal('REMOVALS'), rules: z.array(RemovalRuleSchema) }),
  z.object({ ok: z.literal(true), type: z.literal('OK') }),
]);

export const SwErrorResponseSchema = z.object({
  ok: z.literal(false),
  error: z.object({ code: MsgErrorCodeSchema, message: z.string() }),
});

export const SwResponseSchema = z.union([SwOkResponseSchema, SwErrorResponseSchema]);
export type SwResponse = z.infer<typeof SwResponseSchema>;

// ── SW → CS : pushed events (no request) ───────────────────────────────────
export const SwPushSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('PICKER_ACTIVATE'),
    source: z.enum(['contextMenu', 'command', 'popup']),
  }),
  z.object({ type: z.literal('SETTINGS_CHANGED'), settings: SettingsSchema }),
  z.object({ type: z.literal('SITE_TOGGLED'), enabled: z.boolean() }),
]);
export type SwPush = z.infer<typeof SwPushSchema>;

// ── Streaming AI over a Port ────────────────────────────────────────────────
export const AiStreamRequestSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('AI_CHAT'),
    tabId: z.number(),
    prompt: z.string(),
    pageContext: PageContextSchema,
    persona: z.string(),
  }),
  z.object({
    type: z.literal('AI_ANALYZE'),
    tabId: z.number(),
    element: ExtractedElementSchema,
    pageContext: PageContextSchema,
    persona: z.string(),
  }),
  z.object({
    type: z.literal('AI_SUMMARIZE'),
    tabId: z.number(),
    pageContext: PageContextSchema,
    persona: z.string(),
  }),
]);
export type AiStreamRequest = z.infer<typeof AiStreamRequestSchema>;

export const AiStreamEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('AI_DELTA'), text: z.string() }),
  // verdict only for AI_ANALYZE; null otherwise
  z.object({ type: z.literal('AI_DONE'), reply: z.string(), verdict: VerdictSchema.nullable() }),
  // emitted once, after decrement
  z.object({ type: z.literal('AI_QUOTA'), used: z.number(), remaining: z.number() }),
  z.object({ type: z.literal('AI_ERROR'), code: MsgErrorCodeSchema, message: z.string() }),
]);
export type AiStreamEvent = z.infer<typeof AiStreamEventSchema>;

// ── AI streaming port naming ────────────────────────────────────────────────
export const AI_PORT_PREFIX = 'ai:';
export const aiPortName = (requestId: string): string => `${AI_PORT_PREFIX}${requestId}`;
export const isAiPortName = (name: string): boolean => name.startsWith(AI_PORT_PREFIX);

// ── Convenience re-exports so consumers can import the whole vocabulary here ─
export type { Settings, ChatTurn, RemovalRule } from './storage';
export type { Verdict, PageContext, ExtractedElement } from './proxy-contracts';
