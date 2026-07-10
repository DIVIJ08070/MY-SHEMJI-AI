// extension/popup/api.ts
// Typed `chrome.runtime.sendMessage` client for the popup. Every one-shot control persists via
// the T5 service-worker §5 messages (imports the shared discriminated union — never re-declares
// a shape). Two seams from T5's advisories are handled HERE without touching the shared contract:
//
//   (1) PROXY STATUS — §5 has no HEALTH message. The popup is an extension page
//       (`chrome-extension://` origin, loopback host-permitted; the proxy CORS-allows the
//       extension origin), so we fetch `http://127.0.0.1:<port>/health` DIRECTLY and classify
//       the result. We do NOT route health through the SW and do NOT modify @shared/messages.
//
//   (2) EDITABLE QUOTA LIMIT — §5 has no dedicated message and `Settings` has no limit field, so
//       `SETTINGS_SET` cannot carry it. The T5 quota layer (`quota.ts`) reads the limit straight
//       out of the §11 `momo:quota` storage record. So the popup persists the edited limit by
//       writing that exact §11 shape into `chrome.storage.local` (preserving today's `date`/`used`).
//       The SW's next `QUOTA_GET`/decrement honors it — no shared-contract change.
//
// Character gallery reuses the T4 sprite loader (`loadIndex`/`loadManifest`/`buildFrameUrls`) to
// enumerate `characters/index.json` and resolve animated `walk`-frame URLs for the preview.

import type { CsRequest, SwResponse, Settings, RemovalRule } from '@shared/messages';
import { STORAGE_KEYS, QuotaStateSchema, type QuotaState } from '@shared/storage';
import { HealthResponseSchema, PROXY_ROUTES, type HealthResponse } from '@shared/proxy-contracts';
import { proxyBaseUrl } from '@shared/constants';
import { loadIndex, loadManifest, buildFrameUrls } from '../content/sprites/loader';

/** Send a §5 one-shot request to the service worker and get its keyed response. */
export async function send(req: CsRequest): Promise<SwResponse> {
  return (await chrome.runtime.sendMessage(req)) as SwResponse;
}

function fail(res: SwResponse, what: string): never {
  const msg = !res.ok ? res.error.message : `Unexpected response to ${what}.`;
  throw new Error(msg);
}

// ── Settings (SETTINGS_GET / SETTINGS_SET) ─────────────────────────────────
export async function getSettings(): Promise<Settings> {
  const res = await send({ type: 'SETTINGS_GET' });
  if (res.ok && res.type === 'SETTINGS') return res.settings;
  return fail(res, 'SETTINGS_GET');
}

export async function patchSettings(patch: Partial<Settings>): Promise<Settings> {
  const res = await send({ type: 'SETTINGS_SET', patch });
  if (res.ok && res.type === 'SETTINGS') return res.settings;
  return fail(res, 'SETTINGS_SET');
}

// ── Per-site allow/block (SITE_STATE_GET / SITE_STATE_SET) ──────────────────
export async function getSiteState(origin: string): Promise<boolean> {
  const res = await send({ type: 'SITE_STATE_GET', origin });
  if (res.ok && res.type === 'SITE_STATE') return res.enabled;
  return fail(res, 'SITE_STATE_GET');
}

export async function setSiteState(origin: string, enabled: boolean): Promise<boolean> {
  const res = await send({ type: 'SITE_STATE_SET', origin, enabled });
  if (res.ok && res.type === 'SITE_STATE') return res.enabled;
  return fail(res, 'SITE_STATE_SET');
}

// ── Quota (QUOTA_GET) ──────────────────────────────────────────────────────
export interface QuotaView {
  used: number;
  limit: number;
  remaining: number;
  resetsAt: string;
}

export async function getQuota(): Promise<QuotaView> {
  const res = await send({ type: 'QUOTA_GET' });
  if (res.ok && res.type === 'QUOTA') {
    return { used: res.used, limit: res.limit, remaining: res.remaining, resetsAt: res.resetsAt };
  }
  return fail(res, 'QUOTA_GET');
}

/** Local calendar day "YYYY-MM-DD" — mirrors quota.ts so a fresh seed uses today's local date. */
function localDateKey(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Popup quota-limit clamp (DESIGN §5.13.3: min 1, max 999). */
export const QUOTA_LIMIT_MIN = 1;
export const QUOTA_LIMIT_MAX = 999;

/**
 * SEAM (2): persist an edited daily limit into the §11 `momo:quota` storage shape directly.
 * Preserves today's `date`/`used`; only the `limit` changes (matches quota.ts `setQuotaLimit`).
 * The SW quota layer honors the stored limit on its next read/decrement. Returns the fresh
 * SW-projected view so the meter reflects the reset-adjusted state.
 */
export async function setQuotaLimit(limit: number): Promise<QuotaView> {
  const clamped = Math.max(QUOTA_LIMIT_MIN, Math.min(QUOTA_LIMIT_MAX, Math.floor(limit)));
  const raw = (await chrome.storage.local.get(STORAGE_KEYS.quota))[STORAGE_KEYS.quota];
  const parsed = QuotaStateSchema.safeParse(raw);
  const next: QuotaState = parsed.success
    ? { ...parsed.data, limit: clamped }
    : { date: localDateKey(), used: 0, limit: clamped };
  await chrome.storage.local.set({ [STORAGE_KEYS.quota]: next });
  // Re-read through the SW so date-rollover/remaining projection stays authoritative.
  return getQuota();
}

// ── Character gallery + switch (T4 loader + CHARACTER_SET) ──────────────────
export interface GalleryChar {
  id: string;
  name: string;
  /** Static first frame (shown at rest / in reduced-motion). */
  previewUrl: string;
  /** Ordered `walk`-action frame URLs, cycled for the animated preview on hover/selected. */
  walkUrls: string[];
}

/** Enumerate `characters/index.json` and resolve each pack's name + walk-preview frame URLs. */
export async function loadGallery(): Promise<GalleryChar[]> {
  const ids = await loadIndex();
  const out: GalleryChar[] = [];
  for (const id of ids) {
    try {
      const manifest = await loadManifest(id);
      const frameUrls = buildFrameUrls((p) => chrome.runtime.getURL(p), id, manifest);
      const walk = manifest.actions.walk?.frames ?? [1];
      const walkUrls = walk.map((n) => frameUrls[n - 1]).filter((u): u is string => Boolean(u));
      out.push({
        id,
        name: manifest.name,
        previewUrl: frameUrls[0] ?? '',
        walkUrls: walkUrls.length > 0 ? walkUrls : [frameUrls[0] ?? ''],
      });
    } catch {
      /* skip a malformed pack rather than break the whole gallery */
    }
  }
  return out;
}

export async function setCharacter(id: string): Promise<void> {
  const res = await send({ type: 'CHARACTER_SET', id });
  if (res.ok && res.type === 'OK') return;
  fail(res, 'CHARACTER_SET');
}

// ── Removals + restore-all (REMOVALS_GET / REMOVAL_REMOVE / REMOVALS_CLEAR) ──
export async function getRemovals(origin: string): Promise<RemovalRule[]> {
  const res = await send({ type: 'REMOVALS_GET', origin });
  if (res.ok && res.type === 'REMOVALS') return res.rules;
  return fail(res, 'REMOVALS_GET');
}

export async function removeRemoval(origin: string, selector: string): Promise<RemovalRule[]> {
  const res = await send({ type: 'REMOVAL_REMOVE', origin, selector });
  if (res.ok && res.type === 'REMOVALS') return res.rules;
  return fail(res, 'REMOVAL_REMOVE');
}

/**
 * Restore everything Momo hid on this site. Clears persistent per-site removal rules through the
 * SW (§5 REMOVALS_CLEAR — re-applied-on-revisit rules are undone), AND best-effort pings the
 * active tab's content script so any live session-thrown items pop back immediately. The content
 * ping is a popup→content message OUTSIDE the SW-routed §5 union (does not alter @shared/messages);
 * T7 owns the on-page restore tray, so if its listener isn't present the ping is a harmless no-op.
 */
export async function restoreAll(origin: string, tabId: number | undefined): Promise<void> {
  const res = await send({ type: 'REMOVALS_CLEAR', origin });
  if (!(res.ok && res.type === 'REMOVALS')) fail(res, 'REMOVALS_CLEAR');
  if (tabId !== undefined) {
    try {
      await chrome.tabs.sendMessage(tabId, { type: 'MOMO_RESTORE_ALL', source: 'popup' });
    } catch {
      /* no content script (restricted page) or T7 not loaded — best-effort */
    }
  }
}

// ── Proxy status — SEAM (1): fetch /health directly from the popup ──────────
export type ProxyStatus = 'connected' | 'no-ai' | 'offline';

export interface ProxyStatusResult {
  status: ProxyStatus;
  health: HealthResponse | null;
}

/**
 * Poll the local proxy's `GET /health` (SPEC §6.4) straight from the popup and classify it:
 *   • reachable + `claude.available`  → `connected` (green "Connected")
 *   • reachable + claude down         → `no-ai`     (amber "No AI")
 *   • unreachable / bad response      → `offline`   (red "Offline")
 * A 2.5s timeout keeps an unresponsive proxy from hanging the indicator.
 */
export async function checkProxyStatus(port: number): Promise<ProxyStatusResult> {
  try {
    const res = await fetch(proxyBaseUrl(port) + PROXY_ROUTES.health, {
      method: 'GET',
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return { status: 'offline', health: null };
    const parsed = HealthResponseSchema.safeParse(await res.json());
    if (!parsed.success) return { status: 'offline', health: null };
    return { status: parsed.data.claude.available ? 'connected' : 'no-ai', health: parsed.data };
  } catch {
    return { status: 'offline', health: null };
  }
}

// ── Active tab / origin (needs `activeTab`, available while the popup is invoked) ──
export interface ActiveTabInfo {
  id?: number;
  origin?: string;
  url?: string;
  /** True only for http/https pages where Momo can actually run (per-site toggle applies). */
  injectable: boolean;
}

export async function getActiveTab(): Promise<ActiveTabInfo> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.url) return { id: tab?.id, injectable: false };
  try {
    const u = new URL(tab.url);
    return {
      id: tab.id,
      url: tab.url,
      origin: u.origin,
      injectable: u.protocol === 'http:' || u.protocol === 'https:',
    };
  } catch {
    return { id: tab.id, url: tab.url, injectable: false };
  }
}

/** Short host label for the per-site toggle (origin without the scheme). */
export function hostLabel(origin: string | undefined): string {
  if (!origin) return 'this page';
  try {
    return new URL(origin).host || origin;
  } catch {
    return origin;
  }
}

/** Format an ISO reset timestamp as a local wall-clock time (e.g. "12:00 AM"). */
export function formatResetTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  } catch {
    return 'midnight';
  }
}
