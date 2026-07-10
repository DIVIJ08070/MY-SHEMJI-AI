// Momo content-script entry (SPEC §4/§8). Injected into the TOP frame of http/https pages.
// Responsibilities:
//   1. Gate on stored state — global on/off + per-site allow/block. If disabled, mount nothing
//      (self-remove); privacy mode does NOT hide the mascot (SPEC §12: "mascot still roams
//      offline" — privacy only kills AI, which is T8's concern).
//   2. When enabled, mount the closed Shadow-DOM overlay + the mascot engine and start the
//      single rAF loop.
//   3. Stay resident and reconcile live: `chrome.storage.onChanged` lets the popup enable/
//      disable or retune Momo without a page reload (SPEC §6 SETTINGS_CHANGED semantics).
//   4. Reliability (SPEC §8): all engine/DOM work is guarded; repeated errors tear the overlay
//      down and leave the host page untouched (auto-disable on conflict).
//
// Storage is read directly here (content scripts have the `storage` permission) so the engine
// is self-contained and does not block on the service worker (T5). The SW remains the storage
// OWNER; this entry only reads for the gate + reflects live changes.

import {
  STORAGE_KEYS,
  SettingsSchema,
  SitesMapSchema,
  RemovalsMapSchema,
  DEFAULT_SETTINGS,
  type Settings,
  type SitesMap,
  type RemovalRule,
} from '@shared/storage';
import { SIZE_SCALE } from '@shared/constants';
import { SwPushSchema, type CsRequest, type SwResponse } from '@shared/messages';
import { loadCharacter, type LoadedCharacter } from './sprites/loader';
import { OverlayHost } from './overlay-host';
import { TrackingManager } from './engine/tracking';
import { Mascot } from './engine/mascot';
import { EngineLoop } from './engine/loop';
import { ElementPicker } from './picker/picker';
import { RestoreTray } from './throw/restore-tray';
import { ThrowController, type RemovalPersistence } from './throw/throw';
import { AiUiController } from './ui/ai-ui';
import { mountCoachmarks, type CoachmarksHandle } from './ui/Coachmarks';
import { mountDegradedBubble, type DegradedBubbleHandle } from './ui/DegradedBubble';
import type { Rect } from './ui/anchor';

const MAX_ENGINE_ERRORS = 6;

// ── Shared content-script context (T7↔T8 seam) ─────────────────────────────
// A tiny live registry of the mounted overlay + engine handles plus the picker & throw
// controllers, so sibling feature modules (T8's AI UI) can hook in WITHOUT editing the engine
// wiring: subscribe to `momoContext.picker.onSelect(...)` to start an analyze, and call
// `momoContext.throwController.throwElement(el)` for a verdict-driven throw. Populated on mount(),
// cleared on teardown(). Import it from `extension/content/index.ts`.
export interface MomoContentContext {
  overlay: OverlayHost | null;
  /** The AI "lead" mascot (handles chat/analyze); `null` when unmounted. */
  lead: Mascot | null;
  picker: ElementPicker | null;
  throwController: ThrowController | null;
  origin: string;
}
export const momoContext: MomoContentContext = {
  overlay: null,
  lead: null,
  picker: null,
  throwController: null,
  origin: location.origin,
};

async function readSettings(): Promise<Settings> {
  try {
    const raw = await chrome.storage.local.get(STORAGE_KEYS.settings);
    const parsed = SettingsSchema.safeParse(raw[STORAGE_KEYS.settings] ?? {});
    return parsed.success ? parsed.data : DEFAULT_SETTINGS;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

async function readSites(): Promise<SitesMap> {
  try {
    const raw = await chrome.storage.local.get(STORAGE_KEYS.sites);
    const parsed = SitesMapSchema.safeParse(raw[STORAGE_KEYS.sites] ?? {});
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

/** Effective enable for this origin: explicit per-site override wins, else the global switch. */
function isEnabled(settings: Settings, sites: SitesMap, origin: string): boolean {
  const override = sites[origin];
  if (override === 'block') return false;
  if (override === 'allow') return true;
  return settings.globalEnabled;
}

/** The popup's restore-all ping (T9; not part of the §5 message union). */
function isRestoreAll(msg: unknown): boolean {
  return typeof msg === 'object' && msg !== null && (msg as { type?: unknown }).type === 'MOMO_RESTORE_ALL';
}

/** One-shot request to the service worker (settings/removals live in the SW — SPEC §4/§5). */
async function sendToSw(req: CsRequest): Promise<SwResponse | null> {
  try {
    return (await chrome.runtime.sendMessage(req)) as SwResponse;
  } catch {
    return null; // SW asleep/unavailable — caller degrades gracefully
  }
}

/** Resolve reduced-motion / calm mode (settings override, else the OS preference). */
function resolveReducedMotion(settings: Settings): boolean {
  if (settings.reducedMotion === 'on') return true;
  if (settings.reducedMotion === 'off') return false;
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

/** Owns the overlay + engine lifecycle and reconciles it against live storage changes. */
class MomoController {
  private overlay: OverlayHost | null = null;
  private loop: EngineLoop | null = null;
  private tracking: TrackingManager | null = null;
  private mascots: Mascot[] = [];
  private picker: ElementPicker | null = null;
  private tray: RestoreTray | null = null;
  private throwController: ThrowController | null = null;
  private aiUi: AiUiController | null = null;
  private coach: CoachmarksHandle | null = null;
  private degradedHandle: DegradedBubbleHandle | null = null;
  private settings: Settings = DEFAULT_SETTINGS;
  private mounted = false;
  private loadedCharacterId = '';
  private loadedCount = 0;
  private errorCount = 0;
  private disposed = false;
  private reducedMq: MediaQueryList | null = null;

  private readonly origin = location.origin;

  async init(): Promise<void> {
    this.settings = await readSettings();
    const sites = await readSites();
    chrome.storage.onChanged.addListener(this.onStorageChanged);
    // Pushed events from the SW (PICKER_ACTIVATE from context-menu / shortcut / popup — SPEC §9).
    chrome.runtime.onMessage.addListener(this.onRuntimeMessage);

    // React to OS reduced-motion changes while the setting is "auto".
    this.reducedMq = window.matchMedia?.('(prefers-reduced-motion: reduce)') ?? null;
    this.reducedMq?.addEventListener?.('change', this.onReducedMotionChange);

    if (isEnabled(this.settings, sites, location.origin)) await this.mount();
  }

  /** The AI "lead" mascot (handles chat/analyze/throw); others just roam (FR-A6). */
  private leadMascot(): Mascot | null {
    return this.mascots.find((m) => m.lead) ?? this.mascots[0] ?? null;
  }

  /** Persistent per-site removal storage, backed by T5's REMOVAL_* messages. */
  private readonly persistence: RemovalPersistence = {
    pin: (selector) => void sendToSw({ type: 'REMOVAL_ADD', origin: this.origin, selector }),
    unpin: (selector) => void sendToSw({ type: 'REMOVAL_REMOVE', origin: this.origin, selector }),
  };

  private async mount(): Promise<void> {
    if (this.mounted || this.disposed) return;
    let character: LoadedCharacter;
    try {
      character = await loadCharacter(this.settings.characterId);
    } catch (e) {
      console.warn('[momo] sprite pack failed to load; not mounting.', e);
      return;
    }
    if (this.disposed) return;

    this.overlay = new OverlayHost();
    this.tracking = new TrackingManager();
    this.tracking.attach();

    const scale = SIZE_SCALE[this.settings.size];
    const reducedMotion = resolveReducedMotion(this.settings);
    const count = this.settings.count;
    for (let i = 0; i < count; i++) {
      const canvas = this.overlay.createMascotCanvas();
      this.mascots.push(
        new Mascot({
          character,
          canvas,
          tracking: this.tracking,
          scale,
          roamIntensity: this.settings.roamIntensity,
          reducedMotion,
          lead: i === 0,
        }),
      );
    }

    this.loop = new EngineLoop(this.mascots, this.tracking);
    this.loop.onError = this.onEngineError;
    this.loop.start();

    // ── Picker + throw + restore tray (T7) ──────────────────────────────────
    this.tray = new RestoreTray(this.overlay.layer, this.overlay.shadowRoot, {
      onRestore: (id) => this.throwController?.restore(id),
      onRestoreAll: () => this.throwController?.restoreAll(),
      onTogglePin: (id, next) => void this.throwController?.togglePin(id, next),
    });
    this.throwController = new ThrowController({
      getLead: () => this.leadMascot(),
      tray: this.tray,
      reducedMotion: () => resolveReducedMotion(this.settings),
      persistence: this.persistence,
    });
    this.picker = new ElementPicker({
      layer: this.overlay.layer,
      styleRoot: this.overlay.shadowRoot,
    });
    // T7 default: on analyze-select the mascot leaps onto the element and sits; on throw-select it
    // routes to the throw controller. T8 ADDS its own analyze subscriber (kick off the AI request)
    // via `momoContext.picker.onSelect(...)` — it does not replace this line.
    this.picker.onSelect((el, ctx) => {
      if (ctx.mode === 'throw') {
        this.throwController?.throwElement(el);
        return;
      }
      this.leadMascot()?.jumpTo(el, 'sit');
    });

    // ── AI features UI (T8): chat window + analyze insight bubble + verdicts + summarize ─────────
    // Renders Preact panels into the closed shadow root and drives them off the reused seams: the
    // lead mascot's single-click opens chat; the picker's analyze-select opens the insight bubble;
    // the "Throw it away" verdict calls the T7 throw controller; "Summarize" leaps the mascot up top.
    this.aiUi = new AiUiController({
      overlay: this.overlay,
      getLead: () => this.leadMascot(),
      throwController: this.throwController,
      persona: character.manifest.persona,
      reducedMotion: () => resolveReducedMotion(this.settings),
    });
    // Single-click the lead mascot → open chat (T6 `mascot.onClick`; drag/throw are unaffected).
    const lead = this.leadMascot();
    if (lead) lead.onClick = () => this.aiUi?.openChat();
    // Analyze: T8 ADDS its own subscriber (analyze mode only) — T7's default onSelect above already
    // made the mascot leap onto the element and sit; this one kicks off the AI request + bubble.
    this.picker.onSelect((el, ctx) => {
      if (ctx.mode === 'analyze') this.aiUi?.startAnalyze(el);
    });

    // Re-apply persistent per-site removals on revisit (SPEC §9: hidden silently, restorable).
    void this.reapplyRemovals();

    // Publish the live seam for T8.
    momoContext.overlay = this.overlay;
    momoContext.lead = this.leadMascot();
    momoContext.picker = this.picker;
    momoContext.throwController = this.throwController;

    // ── First-run onboarding (T10, SPEC §10a.7 / FR-F2) ─────────────────────────
    // The mascot teaches its three superpowers (chat / analyze / throw) exactly once. Gated on the
    // persisted `onboardingDone` flag; on completion/skip we persist it through the SW so it never
    // shows again. It's a focus-trapped first-run modal (the ONE intentional trap; the mascot never
    // traps focus otherwise) with Esc / click-out = Skip.
    if (!this.settings.onboardingDone) {
      this.coach = mountCoachmarks({
        layer: this.overlay.layer,
        styleRoot: this.overlay.shadowRoot,
        getMascotRect: () => this.mascotRect(),
        reduced: resolveReducedMotion(this.settings),
        onDone: () => {
          this.coach = null;
          this.settings = { ...this.settings, onboardingDone: true };
          void sendToSw({ type: 'SETTINGS_SET', patch: { onboardingDone: true } });
        },
      });
    }

    this.mounted = true;
    this.loadedCharacterId = this.settings.characterId;
    this.loadedCount = count;
  }

  /** Viewport rect of the lead mascot for the coach-mark spotlight (falls back before placement). */
  private mascotRect(): Rect {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const scale = SIZE_SCALE[this.settings.size];
    const box = 128 * scale;
    const lead = this.leadMascot();
    if (!lead || lead.fy <= 0) {
      return { left: vw / 2 - box / 2, top: vh - box - 24, width: box, height: box };
    }
    return { left: lead.fx - 64 * scale, top: lead.fy - 120 * scale, width: box, height: box };
  }

  private async reapplyRemovals(): Promise<void> {
    try {
      const res = await sendToSw({ type: 'REMOVALS_GET', origin: this.origin });
      if (res?.ok && res.type === 'REMOVALS' && res.rules.length) {
        this.throwController?.reconcile(res.rules);
      }
    } catch {
      /* SW unavailable — removals just don't re-apply this load */
    }
  }

  private teardown(): void {
    this.loop?.stop();
    this.coach?.dispose(); // close the first-run tour if it's still open
    this.coach = null;
    this.aiUi?.dispose(); // unmount the Preact panels (cancels any in-flight AI stream)
    this.picker?.dispose();
    this.throwController?.dispose(); // restore thrown elements → leave the host page pristine
    this.tray?.dispose();
    for (const m of this.mascots) m.dispose();
    this.mascots = [];
    this.tracking?.detach();
    this.overlay?.teardown();
    this.loop = null;
    this.tracking = null;
    this.overlay = null;
    this.picker = null;
    this.throwController = null;
    this.tray = null;
    this.aiUi = null;
    this.mounted = false;
    momoContext.overlay = null;
    momoContext.lead = null;
    momoContext.picker = null;
    momoContext.throwController = null;
  }

  private readonly onEngineError = (e: unknown): void => {
    this.errorCount++;
    console.warn(`[momo] engine error (${this.errorCount}/${MAX_ENGINE_ERRORS})`, e);
    if (this.errorCount >= MAX_ENGINE_ERRORS) {
      // Never break the host page (SPEC §3/§8): tear the overlay down so the page is left pristine,
      // then show the standalone apology bubble (T10, DESIGN §5.9 host-page-conflict variant) with a
      // "Re-enable" action. The bubble lives in its OWN tiny closed-shadow host, so it survives the
      // engine teardown.
      this.disposed = true;
      this.teardown();
      this.showConflictApology();
    }
  };

  /** The host-page-conflict auto-disable apology (SPEC §3/§8, DESIGN §5.9). */
  private showConflictApology(): void {
    this.degradedHandle?.dispose();
    this.degradedHandle = mountDegradedBubble('conflict', {
      reduced: resolveReducedMotion(this.settings),
      onAction: () => {
        // Re-enable: give the page another chance (reset the error budget + remount).
        this.degradedHandle?.dispose();
        this.degradedHandle = null;
        this.disposed = false;
        this.errorCount = 0;
        void this.mount();
      },
      onClose: () => {
        this.degradedHandle = null;
      },
    });
  }

  private readonly onStorageChanged = (
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ): void => {
    if (area !== 'local') return;
    if (changes[STORAGE_KEYS.settings] || changes[STORAGE_KEYS.sites]) void this.reconcile();
    // Live-sync persistent removals (popup pin/unpin + "Restore all" via REMOVALS_CLEAR — SPEC §9).
    if (changes[STORAGE_KEYS.removals] && this.mounted) {
      const parsed = RemovalsMapSchema.safeParse(changes[STORAGE_KEYS.removals].newValue ?? {});
      const rules: RemovalRule[] = parsed.success ? (parsed.data[this.origin] ?? []) : [];
      this.throwController?.reconcile(rules);
    }
  };

  /**
   * SW/popup → CS pushes. PICKER_ACTIVATE (SwPush) arms the picker. MOMO_RESTORE_ALL is the
   * popup's restore-all ping (T9 — outside the §5 union; it also sends REMOVALS_CLEAR to clear
   * persistent rules, so this restores the live tray without re-touching storage).
   */
  private readonly onRuntimeMessage = (msg: unknown): void => {
    if (isRestoreAll(msg)) {
      this.throwController?.restoreAll(/* persist */ false);
      return;
    }
    const parsed = SwPushSchema.safeParse(msg);
    if (!parsed.success) return;
    if (parsed.data.type === 'PICKER_ACTIVATE') {
      this.picker?.activate({ mode: 'analyze', source: parsed.data.source });
    }
  };

  private readonly onReducedMotionChange = (): void => {
    if (this.mounted && this.settings.reducedMotion === 'auto') this.applyLiveConfig();
  };

  private async reconcile(): Promise<void> {
    if (this.disposed) return;
    this.settings = await readSettings();
    const sites = await readSites();
    const enabled = isEnabled(this.settings, sites, location.origin);
    if (enabled && !this.mounted) {
      await this.mount();
    } else if (!enabled && this.mounted) {
      this.teardown();
    } else if (enabled && this.mounted) {
      // A character or count change needs fresh frames/canvases → remount; the rest is live.
      if (this.settings.characterId !== this.loadedCharacterId || this.settings.count !== this.loadedCount) {
        this.teardown();
        await this.mount();
      } else {
        this.applyLiveConfig();
      }
    }
  }

  private applyLiveConfig(): void {
    const scale = SIZE_SCALE[this.settings.size];
    const reducedMotion = resolveReducedMotion(this.settings);
    for (const m of this.mascots) {
      m.setConfig({ scale, roamIntensity: this.settings.roamIntensity, reducedMotion });
    }
  }
}

// ── Bootstrap ────────────────────────────────────────────────────────────────
// Top frame only (manifest sets all_frames:false; belt-and-braces here too).
if (window.top === window.self) {
  const controller = new MomoController();
  controller.init().catch((e) => console.warn('[momo] init failed', e));
}

export {};
