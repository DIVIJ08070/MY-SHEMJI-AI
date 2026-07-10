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
  DEFAULT_SETTINGS,
  type Settings,
  type SitesMap,
} from '@shared/storage';
import { SIZE_SCALE } from '@shared/constants';
import { loadCharacter, type LoadedCharacter } from './sprites/loader';
import { OverlayHost } from './overlay-host';
import { TrackingManager } from './engine/tracking';
import { Mascot } from './engine/mascot';
import { EngineLoop } from './engine/loop';

const MAX_ENGINE_ERRORS = 6;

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
  private settings: Settings = DEFAULT_SETTINGS;
  private mounted = false;
  private loadedCharacterId = '';
  private loadedCount = 0;
  private errorCount = 0;
  private disposed = false;
  private reducedMq: MediaQueryList | null = null;

  async init(): Promise<void> {
    this.settings = await readSettings();
    const sites = await readSites();
    chrome.storage.onChanged.addListener(this.onStorageChanged);

    // React to OS reduced-motion changes while the setting is "auto".
    this.reducedMq = window.matchMedia?.('(prefers-reduced-motion: reduce)') ?? null;
    this.reducedMq?.addEventListener?.('change', this.onReducedMotionChange);

    if (isEnabled(this.settings, sites, location.origin)) await this.mount();
  }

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

    this.mounted = true;
    this.loadedCharacterId = this.settings.characterId;
    this.loadedCount = count;
  }

  private teardown(): void {
    this.loop?.stop();
    for (const m of this.mascots) m.dispose();
    this.mascots = [];
    this.tracking?.detach();
    this.overlay?.teardown();
    this.loop = null;
    this.tracking = null;
    this.overlay = null;
    this.mounted = false;
  }

  private readonly onEngineError = (e: unknown): void => {
    this.errorCount++;
    console.warn(`[momo] engine error (${this.errorCount}/${MAX_ENGINE_ERRORS})`, e);
    if (this.errorCount >= MAX_ENGINE_ERRORS) {
      // Auto-disable: leave the host page pristine (SPEC §8 reliability). T10 adds the apology bubble.
      this.disposed = true;
      this.teardown();
    }
  };

  private readonly onStorageChanged = (
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ): void => {
    if (area !== 'local') return;
    if (changes[STORAGE_KEYS.settings] || changes[STORAGE_KEYS.sites]) void this.reconcile();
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
