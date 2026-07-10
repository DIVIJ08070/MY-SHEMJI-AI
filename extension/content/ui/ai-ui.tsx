// AI UI controller (SPEC §10a, DESIGN §5.4/§5.5). Owns the Preact bootstrap for the injected AI
// panels (chat window + analyze/summary bubble) inside Momo's closed Shadow root, plus the panel
// lifecycle and its couplings to the reused engine/picker/throw seams:
//   • mascot single-click → open chat (wired in index.ts via `mascot.onClick`);
//   • picker analyze-select → open the insight bubble (wired via `momoContext.picker.onSelect`);
//   • verdict "Throw it away" → `throwController.throwElement(el)` (T7); "Tell me more" → seeded chat;
//   • "Summarize this page" → mascot leaps to the top edge, whole-page summary bubble (FR-D6).
// Only ONE panel is shown at a time; replacing it unmounts the previous panel, which cancels its
// in-flight AI stream (no quota decrement for an aborted call — SPEC §5).

import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { Mascot } from '../engine/mascot';
import type { ThrowController } from '../throw/throw';
import type { OverlayHost } from '../overlay-host';
import { injectAiStyles } from './styles';
import { ChatWindow, type ChatSeed } from './ChatWindow';
import { AnalyzeBubble, SummaryBubble } from './AnalyzeBubble';
import type { Rect } from './anchor';

export interface AiUiDeps {
  overlay: OverlayHost;
  /** The AI "lead" mascot (handles chat/analyze); others just roam (FR-A6). */
  getLead: () => Mascot | null;
  throwController: ThrowController;
  /** The active character's base persona (from its manifest); the SW composes tone on top. */
  persona: string;
  /** Live reduced-motion / calm resolution (DESIGN §8) — toggles opacity-only animations. */
  reducedMotion: () => boolean;
}

type PanelState =
  | { kind: 'none' }
  | { kind: 'chat'; seed?: ChatSeed }
  | { kind: 'analyze'; element: Element }
  | { kind: 'summary' };

// Approx sprite box around the feet anchor (fx,fy are public on Mascot); good enough to anchor a
// bubble "near the mascot" across S/M/L without reading the private canvas.
const SPRITE_BOX = 128;

export class AiUiController {
  private readonly container: HTMLElement;
  private readonly listeners = new Set<() => void>();
  private panel: PanelState = { kind: 'none' };
  private topAnchor: HTMLElement | null = null;
  private disposed = false;

  constructor(private readonly deps: AiUiDeps) {
    injectAiStyles(deps.overlay.shadowRoot);
    this.container = (deps.overlay.host.ownerDocument ?? document).createElement('div');
    this.container.setAttribute('data-momo-ai-ui', '');
    deps.overlay.layer.appendChild(this.container);
    render(<AiRoot controller={this} />, this.container);
  }

  // ── Reactive plumbing for AiRoot ──
  getPanel(): PanelState {
    return this.panel;
  }
  isReduced(): boolean {
    return this.deps.reducedMotion();
  }
  getPersona(): string {
    return this.deps.persona;
  }
  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
  private setPanel(next: PanelState): void {
    if (this.disposed) return;
    this.panel = next;
    for (const cb of [...this.listeners]) cb();
  }

  // ── Anchors ──
  mascotRect(): Rect {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const lead = this.deps.getLead();
    if (!lead) return { left: vw / 2 - SPRITE_BOX / 2, top: vh - 200, width: SPRITE_BOX, height: SPRITE_BOX };
    return { left: lead.fx - SPRITE_BOX / 2, top: lead.fy - SPRITE_BOX, width: SPRITE_BOX, height: SPRITE_BOX };
  }

  // ── Panel entry points ──
  openChat(seed?: ChatSeed): void {
    this.faceLeadInward();
    this.setPanel({ kind: 'chat', seed });
  }

  /** Called from the picker analyze subscriber (index.ts). The mascot already leapt + sat (T7). */
  startAnalyze(element: Element): void {
    this.setPanel({ kind: 'analyze', element });
  }

  startSummarize(): void {
    this.moveLeadToTop();
    this.setPanel({ kind: 'summary' });
  }

  keepAndClose(): void {
    this.hopLeadToFloor(); // dismiss → mascot hops off the element back to roam (DESIGN §6)
    this.setPanel({ kind: 'none' });
  }

  throwAndClose(element: Element): void {
    // T7 owns the whole throw flow (grab → shake → hurl → hide → restore chip) + the mascot.
    this.deps.throwController.throwElement(element);
    this.setPanel({ kind: 'none' });
  }

  tellMore(seed: ChatSeed): void {
    this.hopLeadToFloor();
    this.openChat(seed);
  }

  closeSummary(): void {
    this.removeTopAnchor(); // removing the anchor makes the seated mascot hop back to the floor
    this.setPanel({ kind: 'none' });
  }

  close(): void {
    this.setPanel({ kind: 'none' });
  }

  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
    this.removeTopAnchor();
    render(null, this.container);
    this.container.remove();
  }

  // ── Mascot couplings (public engine API only — SPEC scope) ──
  private hopLeadToFloor(): void {
    // `endDrag({0,0})` is the public "release → fall → roam" path (also used by the throw flow).
    try {
      this.deps.getLead()?.endDrag({ x: 0, y: 0 });
    } catch {
      /* engine transient — non-fatal */
    }
  }

  private faceLeadInward(): void {
    const lead = this.deps.getLead();
    if (lead) lead.dir = lead.fx > window.innerWidth / 2 ? -1 : 1;
  }

  /** Seat the lead on a transient top-edge anchor so it "climbs to the top" for summarize (FR-D6).
   *  Removing the anchor later makes the mascot hop back down (seat.connected → false). */
  private moveLeadToTop(): void {
    const lead = this.deps.getLead();
    if (!lead) return;
    this.removeTopAnchor();
    const anchor = (document.documentElement.ownerDocument ?? document).createElement('div');
    anchor.setAttribute('data-momo-summary-anchor', '');
    const s = anchor.style;
    s.setProperty('position', 'fixed', 'important');
    s.setProperty('top', '8px', 'important');
    s.setProperty('left', '50%', 'important');
    s.setProperty('width', '1px', 'important');
    s.setProperty('height', '1px', 'important');
    s.setProperty('pointer-events', 'none', 'important');
    s.setProperty('opacity', '0', 'important');
    (document.documentElement || document.body).appendChild(anchor);
    this.topAnchor = anchor;
    try {
      lead.jumpTo(anchor, 'sit');
    } catch {
      /* the leap is a flourish; the summary still shows if it fails */
    }
  }

  private removeTopAnchor(): void {
    if (this.topAnchor) {
      this.topAnchor.remove();
      this.topAnchor = null;
    }
  }
}

// ── Preact root: renders whichever single panel is active ───────────────────
function AiRoot({ controller }: { controller: AiUiController }) {
  const [, force] = useState(0);
  useEffect(() => controller.subscribe(() => force((n) => n + 1)), [controller]);

  const panel = controller.getPanel();
  const persona = controller.getPersona();

  return (
    <div class="momo-ai-root" data-reduced={controller.isReduced() ? 'true' : undefined}>
      {panel.kind === 'chat' && (
        <ChatWindow
          persona={persona}
          getAnchor={() => controller.mascotRect()}
          seed={panel.seed}
          onClose={() => controller.close()}
          onSummarize={() => controller.startSummarize()}
        />
      )}
      {panel.kind === 'analyze' && (
        <AnalyzeBubble
          element={panel.element}
          persona={persona}
          getAnchor={() => panel.element.getBoundingClientRect()}
          onKeep={() => controller.keepAndClose()}
          onThrow={(el) => controller.throwAndClose(el)}
          onTellMore={(seed) => controller.tellMore(seed)}
          onClose={() => controller.keepAndClose()}
        />
      )}
      {panel.kind === 'summary' && (
        <SummaryBubble
          persona={persona}
          getAnchor={() => controller.mascotRect()}
          onClose={() => controller.closeSummary()}
        />
      )}
    </div>
  );
}
