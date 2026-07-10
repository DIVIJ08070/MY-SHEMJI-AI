// Onboarding coach-marks (SPEC §10a.7 / FR-F2, DESIGN §5.10). First-run-only 3-step tour where the
// mascot itself teaches its three superpowers — Chat → Analyze → Throw — on the current page. Shown
// exactly once (the caller gates on `settings.onboardingDone` and persists it via `onDone`);
// skippable; keyboard-navigable; a focus-trapped modal (the ONE intentional trap — the mascot never
// traps focus). Esc / click-out = Skip. A soft spotlight (the scrim is the spotlight's outward
// box-shadow cut-out) follows the mascot; the card anchors near it. Reduced-motion → no ring pulse,
// opacity-only card entrance (DESIGN §8). All copy renders as TEXT (no dangerouslySetInnerHTML).

import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { injectAiStyles } from './styles';
import { ChatIcon, MagnifierIcon, TrashIcon } from './icons';
import type { Rect } from './anchor';

interface CoachStep {
  key: 'chat' | 'analyze' | 'throw';
  title: string;
  body: ComponentChildren;
  icon: () => ComponentChildren;
}

const STEPS: CoachStep[] = [
  {
    key: 'chat',
    title: 'Chat with me',
    body: (
      <>
        Click me to <strong>chat</strong> — I know what&rsquo;s on this page.
      </>
    ),
    icon: ChatIcon,
  },
  {
    key: 'analyze',
    title: 'Explain anything',
    body: (
      <>
        Hit the <strong>magnifier</strong> or right-click &rarr; <em>Ask Momo about this</em> to{' '}
        <strong>explain</strong> any element.
      </>
    ),
    icon: MagnifierIcon,
  },
  {
    key: 'throw',
    title: 'Toss the junk',
    body: (
      <>
        Don&rsquo;t like something? I&rsquo;ll <strong>throw it away</strong> — and you can always
        bring it back.
      </>
    ),
    icon: TrashIcon,
  },
];

const SPOT_PAD = 10;
const CARD_GAP = 14;
const MARGIN = 8;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export interface CoachmarksProps {
  /** Live viewport rect of the lead mascot (read every frame so the spotlight follows it). */
  getMascotRect: () => Rect;
  /** Called when the tour completes or is skipped — persist `onboardingDone` + unmount. */
  onDone: () => void;
}

export function Coachmarks({ getMascotRect, onDone }: CoachmarksProps) {
  const [step, setStep] = useState(0);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const spotRef = useRef<HTMLDivElement | null>(null);
  const prevFocus = useRef<Element | null>(null);

  const isLast = step === STEPS.length - 1;

  // Position the spotlight over the mascot + the card near it, every animation frame while open.
  useEffect(() => {
    let raf = 0;
    const place = (): void => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const m = getMascotRect();
      const spot = spotRef.current;
      if (spot) {
        const left = clamp(m.left - SPOT_PAD, MARGIN, Math.max(MARGIN, vw - MARGIN));
        const top = clamp(m.top - SPOT_PAD, MARGIN, Math.max(MARGIN, vh - MARGIN));
        const width = Math.min(m.width + SPOT_PAD * 2, vw - MARGIN * 2);
        const height = Math.min(m.height + SPOT_PAD * 2, vh - MARGIN * 2);
        spot.style.left = `${Math.round(left)}px`;
        spot.style.top = `${Math.round(top)}px`;
        spot.style.width = `${Math.round(width)}px`;
        spot.style.height = `${Math.round(height)}px`;
      }
      const card = cardRef.current;
      if (card) {
        const cw = card.offsetWidth;
        const ch = card.offsetHeight;
        const cx = clamp(m.left + m.width / 2 - cw / 2, MARGIN, Math.max(MARGIN, vw - cw - MARGIN));
        // Prefer above the mascot (it usually roams near the bottom); flip below if it would clip.
        let cy = m.top - SPOT_PAD - CARD_GAP - ch;
        if (cy < MARGIN) cy = m.top + m.height + SPOT_PAD + CARD_GAP;
        cy = clamp(cy, MARGIN, Math.max(MARGIN, vh - ch - MARGIN));
        card.style.left = `${Math.round(cx)}px`;
        card.style.top = `${Math.round(cy)}px`;
      }
      raf = requestAnimationFrame(place);
    };
    raf = requestAnimationFrame(place);
    return () => cancelAnimationFrame(raf);
  }, [getMascotRect]);

  // Focus trap: remember what had focus, move focus into the card, restore on unmount (DESIGN §7.5).
  useEffect(() => {
    prevFocus.current = (document.activeElement as Element | null) ?? null;
    // Focus the card container (labelled by the step title) so SRs announce the dialog.
    cardRef.current?.focus();
    return () => {
      const prev = prevFocus.current;
      if (prev && prev instanceof HTMLElement && document.contains(prev)) {
        try {
          prev.focus();
        } catch {
          /* element gone — nothing to restore */
        }
      }
    };
  }, []);

  function focusables(): HTMLElement[] {
    const card = cardRef.current;
    if (!card) return [];
    return Array.from(
      card.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((el) => el.offsetParent !== null || el === card);
  }

  function next(): void {
    if (isLast) onDone();
    else setStep((s) => Math.min(s + 1, STEPS.length - 1));
  }
  function prev(): void {
    setStep((s) => Math.max(s - 1, 0));
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onDone();
      return;
    }
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      next();
      return;
    }
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      prev();
      return;
    }
    if (e.key === 'Tab') {
      // Trap: keep Tab within the card (the one intentional focus trap — first-run modal).
      const items = focusables().filter((el) => el !== cardRef.current);
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey && (active === first || active === cardRef.current)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  const current = STEPS[step];
  const Icon = current.icon;

  return (
    // The catcher captures click-out = Skip; it sits under the spotlight + card (which stop
    // propagation via their own pointer surface). Order matters for z-index (see styles.ts).
    <>
      <button
        type="button"
        class="momo-coach-catcher"
        aria-label="Skip the tour"
        tabIndex={-1}
        onClick={onDone}
      />
      <div class="momo-coach-spotlight" ref={spotRef} aria-hidden="true" />
      <div
        ref={cardRef}
        class="momo-coach-card"
        role="dialog"
        aria-modal="true"
        aria-label={`${current.title} (step ${step + 1} of ${STEPS.length})`}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <div class="momo-coach-card__head">
          <span class="momo-coach-badge">
            {step + 1} / {STEPS.length}
          </span>
          <span class="momo-coach-card__title">
            <Icon />
            {current.title}
          </span>
        </div>
        <p class="momo-coach-card__body">{current.body}</p>
        <div class="momo-coach-card__foot">
          <button type="button" class="momo-btn momo-btn--ghost" onClick={onDone}>
            Skip tour
          </button>
          <span class="momo-spacer" />
          <span class="momo-coach-dots" aria-hidden="true">
            {STEPS.map((s, i) => (
              <span key={s.key} class={`momo-coach-dot${i === step ? ' momo-coach-dot--on' : ''}`} />
            ))}
          </span>
          <span class="momo-spacer" />
          <button type="button" class="momo-btn momo-btn--primary" onClick={next}>
            {isLast ? 'Got it' : 'Next'}
          </button>
        </div>
      </div>
    </>
  );
}

export interface CoachmarksHandle {
  dispose(): void;
}

export interface MountCoachmarksOptions {
  /** Overlay layer (inside the closed shadow root) to render the tour into. */
  layer: HTMLElement;
  /** Where the AI-UI stylesheet lives (idempotent inject). */
  styleRoot: ShadowRoot | Document;
  getMascotRect: () => Rect;
  /** Reduced-motion / calm (DESIGN §8). */
  reduced: boolean;
  /** Fired once when the tour is completed or skipped — the helper disposes itself first. */
  onDone: () => void;
  doc?: Document;
}

/** Mount the first-run tour into the overlay layer; returns a handle to dispose it. */
export function mountCoachmarks(opts: MountCoachmarksOptions): CoachmarksHandle {
  const doc = opts.doc ?? opts.layer.ownerDocument ?? document;
  injectAiStyles(opts.styleRoot);
  const container = doc.createElement('div');
  container.className = 'momo-ai-root momo-coach-root';
  container.setAttribute('data-momo-coach', '');
  if (opts.reduced) container.dataset.reduced = 'true';
  opts.layer.appendChild(container);

  let disposed = false;
  const handle: CoachmarksHandle = {
    dispose(): void {
      if (disposed) return;
      disposed = true;
      try {
        render(null, container);
      } catch {
        /* already unmounted */
      }
      container.remove();
    },
  };

  render(
    <Coachmarks
      getMascotRect={opts.getMascotRect}
      onDone={() => {
        handle.dispose();
        opts.onDone();
      }}
    />,
    container,
  );

  return handle;
}
