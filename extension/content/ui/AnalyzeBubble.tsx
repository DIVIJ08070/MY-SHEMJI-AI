// Analyze insight bubble + whole-page summary bubble (SPEC §10a.3 / §9 / FR-D5 / FR-D6, DESIGN
// §5.5). On a picker select the mascot leaps onto the element and sits (T7's default onSelect);
// this bubble shows the "Analyzing…" state, streams the 2–4 sentence insight, then presents the
// suggested verdict + Keep / Throw it away / Tell me more. Throw calls T7's `throwElement`; Tell me
// more opens the chat pre-seeded with the element context + insight. Summarize reuses the shell.
// All AI/page strings render as TEXT (Preact auto-escape) — no `dangerouslySetInnerHTML` (SPEC §12).

import { useMemo, useRef, useState } from 'preact/hooks';
import type { Verdict, MsgErrorCode } from '@shared/messages';
import { analyzeRequest, summarizeRequest, aiErrorText } from './ai';
import { buildPageContext } from './context';
import { useAiStream } from './useAiStream';
import { useAnchoredPosition, type Rect } from './anchor';
import { extractElement, elementLabel } from '../picker/extract';
import type { ChatSeed } from './ChatWindow';
import {
  CloseIcon,
  KeepIcon,
  TrashIcon,
  SparkleIcon,
  CopyIcon,
  MagnifierIcon,
  AlertIcon,
  RetryIcon,
} from './icons';

// ── Small copy-to-clipboard control (DESIGN §6 copy affordance) ────────────
function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  function copy(): void {
    try {
      void navigator.clipboard?.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      /* clipboard unavailable — no-op */
    }
  }
  return (
    <button
      type="button"
      class="momo-iconbtn"
      aria-label={copied ? 'Copied' : 'Copy'}
      onClick={copy}
    >
      {copied ? <KeepIcon /> : <CopyIcon />}
    </button>
  );
}

const VERDICT_META: Record<Verdict, { cls: string; label: string; icon: 'keep' | 'trash' | 'q' }> = {
  keep: { cls: 'momo-pill--keep', label: 'Looks useful', icon: 'keep' },
  throw: { cls: 'momo-pill--throw', label: 'Probably junk', icon: 'trash' },
  unsure: { cls: 'momo-pill--unsure', label: 'Not sure', icon: 'q' },
};

function VerdictPill({ verdict }: { verdict: Verdict }) {
  const m = VERDICT_META[verdict];
  return (
    <span class={`momo-pill ${m.cls}`}>
      {m.icon === 'keep' ? <KeepIcon /> : m.icon === 'trash' ? <TrashIcon /> : <span aria-hidden="true">?</span>}
      {m.label}
    </span>
  );
}

/** Error footer shared by both bubbles: privacy/quota show graceful copy; transient errors retry. */
function BubbleError({
  code,
  message,
  onRetry,
  onClose,
}: {
  code: MsgErrorCode | null;
  message: string;
  onRetry: () => void;
  onClose: () => void;
}) {
  const soft = code === 'PRIVACY_MODE' || code === 'QUOTA_EXCEEDED';
  const copy = code ? aiErrorText(code) : { title: 'Something went wrong', body: message };
  return (
    <>
      <div class="momo-error" role="alert">
        <AlertIcon />
        <div>
          <strong>{copy.title}</strong>
          <div>{copy.body}</div>
        </div>
      </div>
      <div class="momo-insight__actions">
        {!soft && (
          <button type="button" class="momo-btn momo-btn--secondary" onClick={onRetry}>
            <RetryIcon />
            Retry
          </button>
        )}
        <button type="button" class="momo-btn momo-btn--ghost" onClick={onClose}>
          Close
        </button>
      </div>
    </>
  );
}

function Analyzing({ kind }: { kind: string }) {
  return (
    <div class="momo-analyzing" role="status" aria-live="polite">
      <span class="momo-spinner" aria-hidden="true" />
      <span class="momo-analyzing__text">
        <span class="momo-analyzing__title">Analyzing…</span>
        <span class="momo-analyzing__sub">Reading this {kind}…</span>
      </span>
    </div>
  );
}

// ── Analyze insight bubble ─────────────────────────────────────────────────
export interface AnalyzeBubbleProps {
  element: Element;
  persona: string;
  getAnchor: () => Rect;
  onKeep: () => void;
  onThrow: (element: Element) => void;
  onTellMore: (seed: ChatSeed) => void;
  onClose: () => void;
}

export function AnalyzeBubble({
  element,
  persona,
  getAnchor,
  onKeep,
  onThrow,
  onTellMore,
  onClose,
}: AnalyzeBubbleProps) {
  const meta = useMemo(
    () => ({ extracted: extractElement(element), label: elementLabel(element) }),
    [element],
  );
  const stream = useAiStream(() => analyzeRequest(meta.extracted, buildPageContext(), persona));
  const panelRef = useRef<HTMLDivElement | null>(null);
  useAnchoredPosition(panelRef, getAnchor, 'above');

  function onPanelKeyDown(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  }

  const verdict: Verdict = stream.verdict ?? 'unsure';

  return (
    <div
      ref={panelRef}
      class="momo-panel momo-insight"
      role="dialog"
      aria-label="Momo’s take on this element"
      onKeyDown={onPanelKeyDown}
    >
      <div class="momo-insight__head">
        {stream.phase === 'done' ? (
          <VerdictPill verdict={verdict} />
        ) : (
          <span class="momo-insight__title">Explain this</span>
        )}
        <span class="momo-spacer" />
        {stream.phase === 'done' && <CopyButton text={stream.text} />}
        <button type="button" class="momo-iconbtn" aria-label="Close" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>

      {stream.phase === 'loading' && <Analyzing kind={meta.extracted.kind} />}

      {meta.extracted.visionStub && stream.phase !== 'error' && (
        <div class="momo-info">
          <AlertIcon />
          <span>
            I can’t read the pixels inside this {meta.extracted.kind}, so this is a partial read from
            its caption/heading.
          </span>
        </div>
      )}

      {(stream.phase === 'streaming' || stream.phase === 'done') && (
        <div class="momo-insight__text" aria-live="polite">
          {stream.text}
          {stream.phase === 'streaming' && <span class="momo-caret" aria-hidden="true" />}
        </div>
      )}

      {stream.phase === 'done' && (
        <div class="momo-insight__actions">
          <button type="button" class="momo-btn momo-btn--secondary" onClick={onKeep}>
            <KeepIcon />
            Keep it
          </button>
          <button type="button" class="momo-btn momo-btn--danger" onClick={() => onThrow(element)}>
            <TrashIcon />
            Throw it away
          </button>
          <button
            type="button"
            class="momo-btn momo-btn--primary"
            onClick={() => onTellMore({ label: meta.label, insight: stream.text })}
          >
            <SparkleIcon />
            Tell me more
          </button>
        </div>
      )}

      {stream.phase === 'error' && (
        <BubbleError code={stream.errorCode} message={stream.errorMessage} onRetry={stream.retry} onClose={onClose} />
      )}
    </div>
  );
}

// ── Whole-page summary bubble (FR-D6) ──────────────────────────────────────
export interface SummaryBubbleProps {
  persona: string;
  getAnchor: () => Rect;
  onClose: () => void;
}

export function SummaryBubble({ persona, getAnchor, onClose }: SummaryBubbleProps) {
  const stream = useAiStream(() => summarizeRequest(buildPageContext({ forSummary: true }), persona));
  const panelRef = useRef<HTMLDivElement | null>(null);
  useAnchoredPosition(panelRef, getAnchor, 'top-center');

  function onPanelKeyDown(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  }

  return (
    <div
      ref={panelRef}
      class="momo-panel momo-insight momo-insight--summary"
      role="dialog"
      aria-label="Page summary"
      onKeyDown={onPanelKeyDown}
    >
      <div class="momo-insight__head">
        <span class="momo-insight__title">
          <MagnifierIcon /> Page summary
        </span>
        <span class="momo-spacer" />
        {stream.phase === 'done' && <CopyButton text={stream.text} />}
        <button type="button" class="momo-iconbtn" aria-label="Close" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>

      {stream.phase === 'loading' && (
        <div class="momo-analyzing" role="status" aria-live="polite">
          <span class="momo-spinner" aria-hidden="true" />
          <span class="momo-analyzing__text">
            <span class="momo-analyzing__title">Summarizing…</span>
            <span class="momo-analyzing__sub">Reading the whole page…</span>
          </span>
        </div>
      )}

      {(stream.phase === 'streaming' || stream.phase === 'done') && (
        <div class="momo-insight__text" aria-live="polite">
          {stream.text}
          {stream.phase === 'streaming' && <span class="momo-caret" aria-hidden="true" />}
        </div>
      )}

      {stream.phase === 'error' && (
        <BubbleError code={stream.errorCode} message={stream.errorMessage} onRetry={stream.retry} onClose={onClose} />
      )}
    </div>
  );
}
