// AI streaming transport for the injected UI (SPEC §5). The chat window + insight bubble never
// fetch the proxy directly (SPEC §4/§15): they open a long-lived Port to the service worker
// (`chrome.runtime.connect({ name: "ai:<id>" })`), post ONE `AiStreamRequest`, and the SW streams
// back `AI_DELTA…` → `AI_QUOTA` (once, after the single quota decrement) → `AI_DONE` (or `AI_ERROR`,
// or a privacy/quota short-circuit BEFORE any network). This module owns that Port lifecycle and a
// stable per-tab id for per-tab chat memory; the components own the rendering.

import {
  aiPortName,
  AiStreamEventSchema,
  type AiStreamRequest,
  type MsgErrorCode,
  type Verdict,
  type PageContext,
  type ExtractedElement,
  type SwResponse,
  type ChatTurn,
} from '@shared/messages';

/**
 * A stable per-content-script-instance id used as the "tabId" for per-tab chat memory (SPEC §11).
 * A content script cannot read its real chrome tab id without a `tabs` round-trip the §5 contract
 * doesn't expose, so we mint ONE synthetic id per page-load and share it across chat + analyze +
 * summarize — the SW keys a single `momo:chat:<id>` session bucket per instance (survives chat
 * reopen within the tab; a navigation spins up a fresh instance = a fresh conversation, a superset
 * of "cleared on tab close"). Non-colliding with real integer tab ids in practice. See the T8
 * Agent Log seam note.
 */
export const MOMO_TAB_ID = Math.floor(Math.random() * 0x7fffffff);

let portSeq = 0;

export interface AiStreamHandlers {
  onDelta?(text: string): void;
  /** Emitted exactly once, after the SW decrements quota (SPEC §5). */
  onQuota?(used: number, remaining: number): void;
  /** Terminal success: `verdict` is set only for analyze (null for chat/summarize). */
  onDone?(reply: string, verdict: Verdict | null): void;
  onError?(code: MsgErrorCode, message: string): void;
}

export interface AiStream {
  /** Cancel: disconnect the Port. The SW's `onDisconnect` aborts the call — no decrement, no more
   * events (SPEC §5: a failed/aborted call never consumes quota). */
  cancel(): void;
}

/**
 * Open a streaming AI Port to the SW and dispatch its events to `handlers`. Returns a handle to
 * cancel. Exactly one of `onDone`/`onError` fires per request; a premature Port close (SW crash)
 * surfaces as an error.
 */
export function streamAiRequest(request: AiStreamRequest, handlers: AiStreamHandlers): AiStream {
  const port = chrome.runtime.connect({ name: aiPortName(`t8-${MOMO_TAB_ID}-${++portSeq}`) });
  let settled = false;

  port.onMessage.addListener((raw: unknown) => {
    const parsed = AiStreamEventSchema.safeParse(raw);
    if (!parsed.success) return;
    const ev = parsed.data;
    switch (ev.type) {
      case 'AI_DELTA':
        handlers.onDelta?.(ev.text);
        break;
      case 'AI_QUOTA':
        handlers.onQuota?.(ev.used, ev.remaining);
        break;
      case 'AI_DONE':
        settled = true;
        handlers.onDone?.(ev.reply, ev.verdict);
        break;
      case 'AI_ERROR':
        settled = true;
        handlers.onError?.(ev.code, ev.message);
        break;
    }
  });

  port.onDisconnect.addListener(() => {
    if (!settled) {
      settled = true;
      handlers.onError?.('INTERNAL', 'The AI connection closed unexpectedly.');
    }
  });

  try {
    port.postMessage(request);
  } catch {
    settled = true;
    handlers.onError?.('PROXY_UNREACHABLE', "Couldn't reach Momo’s service worker.");
  }

  return {
    cancel(): void {
      settled = true; // suppress the onDisconnect error for a user-initiated cancel
      try {
        port.disconnect();
      } catch {
        /* already disconnected */
      }
    },
  };
}

// ── Typed request builders (share MOMO_TAB_ID so all AI actions hit one memory bucket) ──

export function chatRequest(prompt: string, pageContext: PageContext, persona: string): AiStreamRequest {
  return { type: 'AI_CHAT', tabId: MOMO_TAB_ID, prompt, pageContext, persona };
}

export function analyzeRequest(
  element: ExtractedElement,
  pageContext: PageContext,
  persona: string,
): AiStreamRequest {
  return { type: 'AI_ANALYZE', tabId: MOMO_TAB_ID, element, pageContext, persona };
}

export function summarizeRequest(pageContext: PageContext, persona: string): AiStreamRequest {
  return { type: 'AI_SUMMARIZE', tabId: MOMO_TAB_ID, pageContext, persona };
}

// ── One-shot SW reads used by the panels (quota banner + per-tab memory) ──
export interface QuotaSnapshot {
  used: number;
  limit: number;
  remaining: number;
  resetsAt: string;
}

/** Peek the daily quota (does NOT decrement) for the chat banner / out-of-quota gate. */
export async function getQuota(): Promise<QuotaSnapshot | null> {
  try {
    const res = (await chrome.runtime.sendMessage({ type: 'QUOTA_GET' })) as SwResponse;
    if (res?.ok && res.type === 'QUOTA') {
      return { used: res.used, limit: res.limit, remaining: res.remaining, resetsAt: res.resetsAt };
    }
  } catch {
    /* SW asleep / unavailable */
  }
  return null;
}

/** Read this instance's per-tab chat memory (SPEC §11) to restore the conversation on chat open. */
export async function getChatHistory(): Promise<ChatTurn[]> {
  try {
    const res = (await chrome.runtime.sendMessage({
      type: 'CHAT_HISTORY_GET',
      tabId: MOMO_TAB_ID,
    })) as SwResponse;
    if (res?.ok && res.type === 'CHAT_HISTORY') return res.messages;
  } catch {
    /* SW asleep / unavailable */
  }
  return [];
}

// ── Human-readable AI error copy (graceful degradation — SPEC §11 governing invariant 6) ──
export function aiErrorText(code: MsgErrorCode): { title: string; body: string } {
  switch (code) {
    case 'PRIVACY_MODE':
      return {
        title: 'Privacy mode is on',
        body: "AI is off — I'm fully offline but still roaming. Flip it in the popup to chat.",
      };
    case 'QUOTA_EXCEEDED':
      return {
        title: "That's my AI for today",
        body: 'You’ve used all your messages for today. Raise the daily limit in the popup, or come back after midnight.',
      };
    case 'PROXY_UNREACHABLE':
      return {
        title: "Can't reach my helper",
        body: 'Start the local proxy (npm run proxy) to turn AI back on. I’ll keep roaming.',
      };
    case 'CLAUDE_UNAVAILABLE':
      return {
        title: 'AI is offline right now',
        body: 'The claude CLI isn’t available. Everything else still works!',
      };
    case 'CLAUDE_TIMEOUT':
      return { title: 'That took too long', body: 'The model timed out. Want me to try again?' };
    case 'BAD_REQUEST':
      return { title: 'I got confused', body: 'Something about that request was off. Try again?' };
    default:
      return { title: 'Something went wrong', body: 'Momo couldn’t answer. Retry?' };
  }
}
