import { describe, it, expect, beforeEach } from 'vitest';
import { STORAGE_KEYS, type QuotaState } from '@shared/storage';
import { DEFAULT_QUOTA_LIMIT } from '@shared/constants';
import {
  localDateKey,
  nextLocalMidnight,
  applyDailyReset,
  toView,
  checkQuota,
  decrementQuota,
  setQuotaLimit,
} from '../../extension/background/quota';

// Quota suite (SPEC §11 / FR-C6, testing strategy §13): local-midnight reset on date rollover,
// decrement-exactly-once, exhaustion, and editable daily limit. Pure date/math helpers are tested
// directly; the IO functions run against an in-memory chrome.storage.local stub.

// ── in-memory chrome.storage.local stub ────────────────────────────────────
let store: Map<string, unknown>;

function installChromeStub(): void {
  store = new Map<string, unknown>();
  (globalThis as unknown as { chrome: unknown }).chrome = {
    storage: {
      local: {
        get: async (key: string) => (store.has(key) ? { [key]: store.get(key) } : {}),
        set: async (obj: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(obj)) store.set(k, v);
        },
        remove: async (key: string) => {
          store.delete(key);
        },
      },
    },
  };
}

function seed(state: QuotaState): void {
  store.set(STORAGE_KEYS.quota, state);
}
function stored(): QuotaState | undefined {
  return store.get(STORAGE_KEYS.quota) as QuotaState | undefined;
}

beforeEach(() => {
  installChromeStub();
});

// ── pure helpers ────────────────────────────────────────────────────────────
describe('localDateKey / nextLocalMidnight (local, not UTC)', () => {
  it('formats the local calendar day as YYYY-MM-DD', () => {
    expect(localDateKey(new Date(2026, 6, 10, 15, 30))).toBe('2026-07-10');
    expect(localDateKey(new Date(2026, 0, 1, 0, 0))).toBe('2026-01-01');
    expect(localDateKey(new Date(2026, 11, 31, 23, 59))).toBe('2026-12-31');
  });

  it('nextLocalMidnight is the start of the following local day', () => {
    const m = nextLocalMidnight(new Date(2026, 6, 10, 15, 30, 45));
    expect(m.getFullYear()).toBe(2026);
    expect(m.getMonth()).toBe(6);
    expect(m.getDate()).toBe(11);
    expect(m.getHours()).toBe(0);
    expect(m.getMinutes()).toBe(0);
    expect(m.getSeconds()).toBe(0);
  });
});

describe('applyDailyReset (SPEC §11: reset at local midnight)', () => {
  const now = new Date(2026, 6, 10, 9, 0);

  it('seeds a fresh record when nothing is stored', () => {
    expect(applyDailyReset(undefined, now)).toEqual({
      date: '2026-07-10',
      used: 0,
      limit: DEFAULT_QUOTA_LIMIT,
    });
  });

  it('resets used to 0 but preserves the limit on a new local day', () => {
    const rolled = applyDailyReset({ date: '2026-07-09', used: 7, limit: 15 }, now);
    expect(rolled).toEqual({ date: '2026-07-10', used: 0, limit: 15 });
  });

  it('leaves same-day state untouched', () => {
    const same: QuotaState = { date: '2026-07-10', used: 4, limit: 30 };
    expect(applyDailyReset(same, now)).toBe(same);
  });
});

describe('toView', () => {
  const now = new Date(2026, 6, 10, 9, 0);
  it('computes remaining = limit - used (floored at 0) + next reset', () => {
    expect(toView({ date: '2026-07-10', used: 4, limit: 30 }, now)).toMatchObject({
      used: 4,
      limit: 30,
      remaining: 26,
      resetsAt: nextLocalMidnight(now).toISOString(),
    });
  });
  it('never reports negative remaining', () => {
    expect(toView({ date: '2026-07-10', used: 40, limit: 30 }, now).remaining).toBe(0);
  });
});

// ── IO behaviour ────────────────────────────────────────────────────────────
describe('checkQuota (peek, does not decrement)', () => {
  const now = new Date(2026, 6, 10, 9, 0);

  it('fresh install → used 0, default limit, full remaining, and seeds storage', async () => {
    const v = await checkQuota(now);
    expect(v).toMatchObject({ used: 0, limit: DEFAULT_QUOTA_LIMIT, remaining: DEFAULT_QUOTA_LIMIT });
    expect(stored()).toEqual({ date: '2026-07-10', used: 0, limit: DEFAULT_QUOTA_LIMIT });
  });

  it('does NOT change used across repeated peeks', async () => {
    seed({ date: '2026-07-10', used: 5, limit: 30 });
    await checkQuota(now);
    await checkQuota(now);
    expect(stored()?.used).toBe(5);
  });

  it('resets used at local midnight and persists the new day', async () => {
    seed({ date: '2026-07-09', used: 9, limit: 12 });
    const v = await checkQuota(now);
    expect(v).toMatchObject({ used: 0, limit: 12, remaining: 12 });
    expect(stored()).toEqual({ date: '2026-07-10', used: 0, limit: 12 });
  });
});

describe('decrementQuota (exactly once per successful AI call)', () => {
  const now = new Date(2026, 6, 10, 9, 0);

  it('spends one unit per call and persists', async () => {
    seed({ date: '2026-07-10', used: 0, limit: 30 });
    expect((await decrementQuota(now)).used).toBe(1);
    expect((await decrementQuota(now)).used).toBe(2);
    expect((await decrementQuota(now)).used).toBe(3);
    expect(stored()).toEqual({ date: '2026-07-10', used: 3, limit: 30 });
  });

  it('remaining reaches 0 at exhaustion and checkQuota agrees', async () => {
    seed({ date: '2026-07-10', used: 0, limit: 2 });
    expect((await decrementQuota(now)).remaining).toBe(1);
    expect((await decrementQuota(now)).remaining).toBe(0);
    expect((await checkQuota(now)).remaining).toBe(0);
  });

  it('a decrement on a rolled-over day resets first, then spends one', async () => {
    seed({ date: '2026-07-09', used: 30, limit: 30 });
    const v = await decrementQuota(now);
    expect(v).toMatchObject({ used: 1, limit: 30, remaining: 29 });
    expect(stored()?.date).toBe('2026-07-10');
  });
});

describe('setQuotaLimit (editable daily limit)', () => {
  const now = new Date(2026, 6, 10, 9, 0);

  it('changes the limit without disturbing today used', async () => {
    seed({ date: '2026-07-10', used: 5, limit: 30 });
    const v = await setQuotaLimit(50, now);
    expect(v).toMatchObject({ used: 5, limit: 50, remaining: 45 });
    expect(stored()).toEqual({ date: '2026-07-10', used: 5, limit: 50 });
  });

  it('floors and clamps the limit to a non-negative integer', async () => {
    seed({ date: '2026-07-10', used: 0, limit: 30 });
    expect((await setQuotaLimit(12.9, now)).limit).toBe(12);
    expect((await setQuotaLimit(-4, now)).limit).toBe(0);
  });

  it('lowering the limit below used yields 0 remaining', async () => {
    seed({ date: '2026-07-10', used: 10, limit: 30 });
    expect((await setQuotaLimit(5, now)).remaining).toBe(0);
  });
});
