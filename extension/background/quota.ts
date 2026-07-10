// extension/background/quota.ts
// Device-scoped daily AI quota (SPEC §11 / FR-C6). One record in chrome.storage.local:
//   momo:quota = { date: "YYYY-MM-DD" (local), used: number, limit: number /* default 30 */ }
//
// Rules:
//   • RESET AT LOCAL MIDNIGHT — the first check/decrement of a new local calendar day zeroes
//     `used` (the stored `date` no longer equals today's local date). `resetsAt` is always the
//     NEXT local midnight, shown by the degraded/quota bubble.
//   • DECREMENT EXACTLY ONCE per successful AI action (chat send / confirmed analyze / summarize).
//     The SW calls decrementQuota() only after the proxy's terminal `done` event — never on a
//     failed/aborted call.
//   • EDITABLE LIMIT — the popup can raise/lower the daily limit (setQuotaLimit) without touching
//     today's `used`.
//
// The pure helpers below (localDateKey / nextLocalMidnight / applyDailyReset / toView) hold the
// date-rollover + remaining math so they can be unit-tested deterministically (test/unit/quota.test.ts).

import { STORAGE_KEYS, QuotaStateSchema, type QuotaState } from '@shared/storage';
import { DEFAULT_QUOTA_LIMIT } from '@shared/constants';

/** What every quota message reports back to the UI (SPEC §5 QUOTA / AI_QUOTA). */
export interface QuotaView {
  used: number;
  limit: number;
  remaining: number;
  /** ISO timestamp of the next local midnight (when `used` resets). */
  resetsAt: string;
}

// ── pure date/math helpers (deterministic, unit-tested) ────────────────────

/** Local calendar day as "YYYY-MM-DD" (NOT UTC — quota resets on the user's local midnight). */
export function localDateKey(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** The next local midnight after `now` (start of the following local day). */
export function nextLocalMidnight(now: Date = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);
}

/**
 * Apply the local-midnight reset. Returns the state that should be current for `now`:
 *   • no stored state            → fresh { today, used:0, limit: default }
 *   • stored.date !== today      → same limit, used reset to 0, date = today
 *   • stored.date === today      → unchanged
 * Pure — never touches storage.
 */
export function applyDailyReset(
  state: QuotaState | undefined,
  now: Date = new Date(),
  defaultLimit: number = DEFAULT_QUOTA_LIMIT,
): QuotaState {
  const today = localDateKey(now);
  if (!state) return { date: today, used: 0, limit: defaultLimit };
  if (state.date !== today) return { date: today, used: 0, limit: state.limit };
  return state;
}

/** Project a stored state into the UI-facing view (remaining clamped ≥ 0 + next reset time). */
export function toView(state: QuotaState, now: Date = new Date()): QuotaView {
  return {
    used: state.used,
    limit: state.limit,
    remaining: Math.max(0, state.limit - state.used),
    resetsAt: nextLocalMidnight(now).toISOString(),
  };
}

// ── storage IO ─────────────────────────────────────────────────────────────
async function readRaw(): Promise<QuotaState | undefined> {
  const obj = await chrome.storage.local.get(STORAGE_KEYS.quota);
  const parsed = QuotaStateSchema.safeParse(obj[STORAGE_KEYS.quota]);
  return parsed.success ? parsed.data : undefined;
}

async function writeRaw(state: QuotaState): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.quota]: state });
}

/**
 * Load the quota with the local-midnight reset applied, persisting the reset (or a first-run
 * seed) so subsequent reads/decrements agree. Returns the effective state for `now`.
 */
async function loadCurrent(now: Date = new Date()): Promise<QuotaState> {
  const stored = await readRaw();
  const current = applyDailyReset(stored, now);
  // Persist when we just reset the day or seeded a fresh record so `used` starts from a known base.
  if (!stored || stored.date !== current.date) await writeRaw(current);
  return current;
}

/** Peek at the quota (applies reset, does NOT decrement) — QUOTA_GET / QUOTA_CHECK. */
export async function checkQuota(now: Date = new Date()): Promise<QuotaView> {
  return toView(await loadCurrent(now), now);
}

/** Spend exactly one unit; call ONLY after a successful AI action. Returns the new view. */
export async function decrementQuota(now: Date = new Date()): Promise<QuotaView> {
  const current = await loadCurrent(now);
  const next: QuotaState = { ...current, used: current.used + 1 };
  await writeRaw(next);
  return toView(next, now);
}

/** Edit the daily limit from the popup without disturbing today's `used`. */
export async function setQuotaLimit(limit: number, now: Date = new Date()): Promise<QuotaView> {
  const current = await loadCurrent(now);
  const next: QuotaState = { ...current, limit: Math.max(0, Math.floor(limit)) };
  await writeRaw(next);
  return toView(next, now);
}
