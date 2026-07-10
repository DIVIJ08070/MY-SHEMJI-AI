// Degraded / apology bubble (SPEC §10a.8, DESIGN §5.9). ONE component, variant by reason:
//   proxy unreachable · claude unavailable · quota exhausted · privacy mode · host-page conflict
//   (auto-disable) · strict-CSP limited.
//
// Placement split (no duplication with T8): T8's ChatWindow / AnalyzeBubble render the degraded
// state INLINE (replacing the compose row / as an error footer) when the user triggers an AI action
// while AI is off — that path is unchanged. THIS component is the STANDALONE, near-page apology
// speech bubble that must appear WITHOUT a user AI action — most importantly the host-page-conflict
// auto-disable ("Momo must never break the host page"): when the engine repeatedly errors the
// content entry tears the overlay down and `mountDegradedBubble('conflict', …)` shows this apology
// with a "Re-enable" action, all inside its own tiny closed-shadow host so it survives the teardown.
//
// Colour + icon + title always co-encode the reason (DESIGN §7.3 — colour is never the only
// channel). role="alert" for the host-page conflict; role="status" for the informational variants.

import { render } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { injectAiStyles } from './styles';
import {
  AlertIcon,
  CloseIcon,
  GaugeIcon,
  GearIcon,
  InfoIcon,
  LockIcon,
  PlugIcon,
  RetryIcon,
  ShieldIcon,
} from './icons';

export type DegradedReason = 'proxy' | 'claude' | 'quota' | 'privacy' | 'conflict' | 'csp';

export interface DegradedBubbleProps {
  reason: DegradedReason;
  /** Quota reset time (already formatted, e.g. "12:00 AM") — only used by the `quota` variant. */
  resetTime?: string;
  /** Daily limit — only used by the `quota` variant. */
  limit?: number;
  /** Reduced-motion / calm (DESIGN §8) — opacity-only entrance, no ring pulse. */
  reduced?: boolean;
  /** The primary action (Retry / Re-enable). Omitted → the bubble is dismiss-only. */
  onAction?: () => void;
  onClose: () => void;
}

type Severity = 'warning' | 'privacy' | 'conflict';

interface VariantMeta {
  severity: Severity;
  icon: () => ComponentChildren;
  title: string;
  body: (p: DegradedBubbleProps) => string;
  actionLabel?: string;
  actionIcon?: () => ComponentChildren;
  /** DESIGN §7.4: host-page conflict is an alert; the rest are informational. */
  role: 'alert' | 'status';
}

const VARIANTS: Record<DegradedReason, VariantMeta> = {
  proxy: {
    severity: 'warning',
    icon: PlugIcon,
    title: "Can't reach my helper",
    body: () => "Start the local proxy (npm run proxy) to turn AI back on. I'll keep roaming.",
    actionLabel: 'Retry',
    actionIcon: RetryIcon,
    role: 'status',
  },
  claude: {
    severity: 'warning',
    icon: AlertIcon,
    title: 'AI is offline right now',
    body: () => "The claude CLI isn't available. Everything else still works!",
    actionLabel: 'Retry',
    actionIcon: RetryIcon,
    role: 'status',
  },
  quota: {
    severity: 'warning',
    icon: GaugeIcon,
    title: "That's my AI for today",
    body: (p) => {
      const count = p.limit ? `all ${p.limit} messages` : 'all your messages';
      const when = p.resetTime ? ` Resets at ${p.resetTime}.` : '';
      return `You've used ${count} for today.${when} Raise the limit in settings — I'll keep roaming.`;
    },
    actionLabel: 'Open settings',
    actionIcon: GearIcon,
    role: 'status',
  },
  privacy: {
    severity: 'privacy',
    icon: LockIcon,
    title: 'Privacy mode is on',
    body: () => "AI is off — I'm fully offline but still roaming. Flip it in the popup to chat.",
    role: 'status',
  },
  conflict: {
    severity: 'conflict',
    icon: ShieldIcon,
    title: 'Stepping aside here',
    body: () =>
      "This page didn't play nice, so I switched off to keep it working. Re-enable anytime.",
    actionLabel: 'Re-enable',
    actionIcon: RetryIcon,
    role: 'alert',
  },
  csp: {
    severity: 'warning',
    icon: InfoIcon,
    title: 'Limited view here',
    body: () => 'This page blocks some content, so my analysis might be partial.',
    role: 'status',
  },
};

export function DegradedBubble(props: DegradedBubbleProps) {
  const { reason, onAction, onClose } = props;
  const meta = VARIANTS[reason];
  const ref = useRef<HTMLDivElement | null>(null);
  const Icon = meta.icon;
  const ActionIcon = meta.actionIcon;

  // Move focus to the bubble so a keyboard user reaches its controls immediately, and Esc closes it.
  useEffect(() => {
    ref.current?.focus();
  }, []);

  function onKeyDown(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  }

  const sevClass =
    meta.severity === 'privacy'
      ? ' momo-degraded-bubble--privacy'
      : meta.severity === 'conflict'
        ? ' momo-degraded-bubble--conflict'
        : '';

  return (
    <div class="momo-degraded-dock">
      <div
        ref={ref}
        class={`momo-degraded-bubble${sevClass}`}
        role={meta.role}
        aria-label={meta.title}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <span class="momo-degraded-bubble__icon" aria-hidden="true">
          <Icon />
        </span>
        <div class="momo-degraded-bubble__body">
          <span class="momo-degraded-bubble__title">{meta.title}</span>
          <span class="momo-degraded-bubble__text">{meta.body(props)}</span>
          {onAction && meta.actionLabel && (
            <div class="momo-degraded-bubble__actions">
              <button type="button" class="momo-btn momo-btn--secondary" onClick={onAction}>
                {ActionIcon && <ActionIcon />}
                {meta.actionLabel}
              </button>
            </div>
          )}
        </div>
        <button
          type="button"
          class="momo-iconbtn momo-degraded-bubble__close"
          aria-label="Dismiss"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>
    </div>
  );
}

export interface DegradedBubbleHandle {
  dispose(): void;
}

export interface MountDegradedOptions {
  resetTime?: string;
  limit?: number;
  reduced?: boolean;
  /** Retry / Re-enable. */
  onAction?: () => void;
  /** Called when the user dismisses (× or Esc). The helper disposes itself first. */
  onClose?: () => void;
  doc?: Document;
}

/**
 * Mount a standalone degraded/apology bubble in its OWN tiny closed-shadow overlay host, independent
 * of the engine overlay (so it survives an engine teardown — the host-page-conflict case). The host
 * is `pointer-events:none` and full-viewport transparent; only the bubble itself is interactive, so
 * it never blocks the host page. Returns a handle to dispose it.
 */
export function mountDegradedBubble(
  reason: DegradedReason,
  opts: MountDegradedOptions = {},
): DegradedBubbleHandle {
  const doc = opts.doc ?? document;
  const host = doc.createElement('div');
  host.setAttribute('data-momo-degraded', '');
  const s = host.style;
  s.setProperty('position', 'fixed', 'important');
  s.setProperty('inset', '0', 'important');
  s.setProperty('margin', '0', 'important');
  s.setProperty('padding', '0', 'important');
  s.setProperty('border', '0', 'important');
  s.setProperty('pointer-events', 'none', 'important');
  s.setProperty('background', 'transparent', 'important');
  s.setProperty('z-index', '2147483646', 'important');

  const root = host.attachShadow({ mode: 'closed' });
  injectAiStyles(root);
  const container = doc.createElement('div');
  container.className = 'momo-ai-root';
  if (opts.reduced) container.dataset.reduced = 'true';
  root.appendChild(container);
  (doc.documentElement || doc.body).appendChild(host);

  let disposed = false;
  const handle: DegradedBubbleHandle = {
    dispose(): void {
      if (disposed) return;
      disposed = true;
      try {
        render(null, container);
      } catch {
        /* already unmounted */
      }
      host.remove();
    },
  };

  render(
    <DegradedBubble
      reason={reason}
      resetTime={opts.resetTime}
      limit={opts.limit}
      reduced={opts.reduced}
      onAction={opts.onAction}
      onClose={() => {
        handle.dispose();
        opts.onClose?.();
      }}
    />,
    container,
  );

  return handle;
}
