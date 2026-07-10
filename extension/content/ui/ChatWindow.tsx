// Chat window (SPEC §10a.2 / FR-C1..C6, DESIGN §5.4/§5.11). Opens on a single mascot click, anchored
// near the mascot; streams the assistant reply live (AI_DELTA), keeps per-tab memory (SPEC §11),
// keeps replies short with a "tell me more" affordance, shows a quota banner when low and a graceful
// out-of-quota / privacy message when AI is off (the non-AI mascot stays fully functional). Page
// context is built + sanitized here (context.ts) and sent through the SW Port — the panel NEVER
// fetches the proxy directly (SPEC §4/§15). All AI/page strings render as TEXT (Preact auto-escape);
// there is no `dangerouslySetInnerHTML` anywhere (SPEC §12 security).

import { useEffect, useRef, useState } from 'preact/hooks';
import type { MsgErrorCode } from '@shared/messages';
import {
  streamAiRequest,
  chatRequest,
  getQuota,
  getChatHistory,
  aiErrorText,
  type AiStream,
  type QuotaSnapshot,
} from './ai';
import { buildPageContext } from './context';
import { useAnchoredPosition, type Rect } from './anchor';
import { ChatIcon, CloseIcon, SendIcon, SparkleIcon, MagnifierIcon, GaugeIcon, LockIcon, PlugIcon, AlertIcon, RetryIcon } from './icons';

interface UiMsg {
  role: 'user' | 'assistant';
  content: string;
  /** For the "Tell me more" seed: the element context this reply is about (quoted). */
  quoteLabel?: string;
}

export interface ChatSeed {
  label: string;
  insight: string;
}

export interface ChatWindowProps {
  persona: string;
  /** Viewport rect of the mascot to anchor near (DESIGN §3.2). */
  getAnchor: () => Rect;
  /** Pre-seed from analyze "Tell me more": show the element context + insight as the opener. */
  seed?: ChatSeed;
  onClose: () => void;
  /** Trigger the whole-page summarize flow (mascot climbs to the top — handled by the controller). */
  onSummarize: () => void;
}

type Phase = 'idle' | 'pending' | 'streaming';

interface Degraded {
  variant: 'quota' | 'privacy' | 'proxy';
  title: string;
  body: string;
  icon: 'gauge' | 'lock' | 'plug';
}

const LOW_QUOTA = 5;

function resetTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'midnight';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function degradedFor(code: MsgErrorCode, quota: QuotaSnapshot | null): Degraded {
  if (code === 'PRIVACY_MODE') {
    const t = aiErrorText(code);
    return { variant: 'privacy', title: t.title, body: t.body, icon: 'lock' };
  }
  if (code === 'QUOTA_EXCEEDED') {
    const when = quota ? ` Resets at ${resetTime(quota.resetsAt)}.` : '';
    const limit = quota ? `all ${quota.limit} messages` : 'all your messages';
    return {
      variant: 'quota',
      title: "That's my AI for today",
      body: `You’ve used ${limit} for today.${when} Raise the daily limit in the popup — I’ll keep roaming meanwhile.`,
      icon: 'gauge',
    };
  }
  const t = aiErrorText(code);
  return { variant: 'proxy', title: t.title, body: t.body, icon: 'plug' };
}

export function ChatWindow({ persona, getAnchor, seed, onClose, onSummarize }: ChatWindowProps) {
  const [messages, setMessages] = useState<UiMsg[]>(
    seed ? [{ role: 'assistant', content: seed.insight, quoteLabel: seed.label }] : [],
  );
  const [input, setInput] = useState('');
  const [phase, setPhase] = useState<Phase>('idle');
  const [streamText, setStreamText] = useState('');
  const [quota, setQuota] = useState<QuotaSnapshot | null>(null);
  const [degraded, setDegraded] = useState<Degraded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [historyLoaded, setHistoryLoaded] = useState(Boolean(seed));

  const panelRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const streamRef = useRef<AiStream | null>(null);
  const lastPromptRef = useRef<string | null>(null);

  useAnchoredPosition(panelRef, getAnchor, 'above');

  // Open: focus compose, load quota (gate on exhaustion), and (unless seeded) restore per-tab memory.
  useEffect(() => {
    textareaRef.current?.focus();
    let live = true;
    void getQuota().then((q) => {
      if (!live) return;
      setQuota(q);
      if (q && q.remaining <= 0) setDegraded(degradedFor('QUOTA_EXCEEDED', q));
    });
    if (!seed) {
      void getChatHistory().then((turns) => {
        if (!live) return;
        if (turns.length) setMessages(turns.map((t) => ({ role: t.role, content: t.content })));
        setHistoryLoaded(true);
      });
    }
    return () => {
      live = false;
      streamRef.current?.cancel();
    };
  }, []);

  // Keep the transcript pinned to the latest message while it streams.
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, streamText, phase]);

  function doSend(prompt: string, isRetry: boolean): void {
    if (degraded) return;
    setError(null);
    if (!isRetry) {
      setMessages((m) => [...m, { role: 'user', content: prompt }]);
      setInput('');
    }
    lastPromptRef.current = prompt;
    setPhase('pending');
    setStreamText('');
    const pageContext = buildPageContext();
    streamRef.current = streamAiRequest(chatRequest(prompt, pageContext, persona), {
      onDelta: (t) => {
        setPhase('streaming');
        setStreamText((s) => s + t);
      },
      onQuota: (_used, remaining) => setQuota((q) => (q ? { ...q, remaining } : q)),
      onDone: (reply) => {
        streamRef.current = null;
        setStreamText('');
        setPhase('idle');
        setMessages((m) => [...m, { role: 'assistant', content: reply }]);
      },
      onError: (code, message) => {
        streamRef.current = null;
        setStreamText('');
        setPhase('idle');
        if (code === 'PRIVACY_MODE' || code === 'QUOTA_EXCEEDED') {
          setDegraded(degradedFor(code, quota));
        } else {
          setError(message);
        }
      },
    });
  }

  function send(): void {
    const text = input.trim();
    if (!text || phase !== 'idle') return;
    doSend(text, false);
  }

  function onTextareaInput(e: Event): void {
    const ta = e.currentTarget as HTMLTextAreaElement;
    setInput(ta.value);
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, 96)}px`;
  }

  function onComposeKeyDown(e: KeyboardEvent): void {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  }

  function onPanelKeyDown(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  }

  const busy = phase !== 'idle';
  const showEmpty = messages.length === 0 && phase === 'idle' && !streamText && historyLoaded && !seed;
  const lastIsAssistant = messages.length > 0 && messages[messages.length - 1].role === 'assistant';
  const showTellMore = lastIsAssistant && phase === 'idle' && !degraded;
  const showLowQuota = !degraded && quota !== null && quota.remaining > 0 && quota.remaining <= LOW_QUOTA;

  return (
    <div
      ref={panelRef}
      class="momo-panel momo-chat"
      role="dialog"
      aria-label="Chat with Momo"
      onKeyDown={onPanelKeyDown}
    >
      <div class="momo-chat__header">
        <span class="momo-avatar" aria-hidden="true">
          <ChatIcon />
        </span>
        <div class="momo-chat__names">
          <span class="momo-chat__title">Momo</span>
          <span class="momo-chat__status">{busy ? 'typing…' : 'here to help'}</span>
        </div>
        <span class="momo-spacer" />
        <button type="button" class="momo-iconbtn" aria-label="Close chat" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>

      <div class="momo-chat__list" ref={listRef} aria-live="polite" aria-busy={busy}>
        {showEmpty && (
          <div class="momo-msg momo-msg--assistant">
            Hi, I’m Momo! Ask me anything about this page, or tap <strong>Summarize</strong> and I’ll
            climb up top.
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} class={`momo-msg momo-msg--${m.role}`}>
            {m.quoteLabel && (
              <div class="momo-msg__quote">
                <span class="momo-msg__quote-label">About this {m.quoteLabel}:</span>
              </div>
            )}
            {m.content}
          </div>
        ))}
        {phase === 'pending' && (
          <div class="momo-msg momo-msg--assistant" aria-label="Momo is typing">
            <span class="momo-typing">
              <span />
              <span />
              <span />
            </span>
          </div>
        )}
        {phase === 'streaming' && (
          <div class="momo-msg momo-msg--assistant">
            {streamText}
            <span class="momo-caret" aria-hidden="true" />
          </div>
        )}
        {error && (
          <div class="momo-error" role="alert">
            <AlertIcon />
            <span>{error}</span>
            <span class="momo-spacer" />
            <button
              type="button"
              class="momo-btn momo-btn--ghost"
              onClick={() => lastPromptRef.current && doSend(lastPromptRef.current, true)}
            >
              <RetryIcon />
              Retry
            </button>
          </div>
        )}
      </div>

      <div class="momo-chips">
        <button type="button" class="momo-chip" onClick={onSummarize} disabled={busy}>
          <MagnifierIcon />
          Summarize this page
        </button>
        {showTellMore && (
          <button type="button" class="momo-chip" onClick={() => doSend('Tell me more.', false)}>
            <SparkleIcon />
            Tell me more
          </button>
        )}
      </div>

      {showLowQuota && quota && (
        <div class="momo-quota" role="status">
          <GaugeIcon />
          {quota.remaining} message{quota.remaining === 1 ? '' : 's'} left today
        </div>
      )}

      {degraded ? (
        <div class={`momo-degraded momo-degraded--${degraded.variant}`} role="status">
          <div class="momo-degraded__title">
            {degraded.icon === 'lock' ? <LockIcon /> : degraded.icon === 'plug' ? <PlugIcon /> : <GaugeIcon />}
            {degraded.title}
          </div>
          <div class="momo-degraded__body">{degraded.body}</div>
        </div>
      ) : (
        <div class="momo-chat__compose">
          <textarea
            ref={textareaRef}
            class="momo-textarea"
            rows={1}
            placeholder="Ask Momo about this page…"
            aria-label="Message Momo"
            value={input}
            disabled={busy}
            onInput={onTextareaInput}
            onKeyDown={onComposeKeyDown}
          />
          <button
            type="button"
            class="momo-btn momo-btn--primary momo-send"
            aria-label="Send"
            disabled={busy || input.trim().length === 0}
            onClick={send}
          >
            <SendIcon />
          </button>
        </div>
      )}
    </div>
  );
}
