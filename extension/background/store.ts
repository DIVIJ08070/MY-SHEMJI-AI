// extension/background/store.ts
// The service worker OWNS chrome.storage. This module is the single typed gateway to it:
//   • chrome.storage.local  → settings, per-site allow/block, removal rules, active character
//     (persistent; survives SW teardown so the stateless-durable SW loses nothing — SPEC §4/§11)
//   • chrome.storage.session → per-tab chat memory, keyed by tabId, evicted on tab close
//     (in-memory only, never hits disk, never leaves the device — FR-C4 / SPEC §11)
// Every read is zod-validated with a safe fallback so a corrupt/legacy value never throws.

import {
  STORAGE_KEYS,
  SettingsSchema,
  DEFAULT_SETTINGS,
  SitesMapSchema,
  RemovalsMapSchema,
  ChatMemorySchema,
  chatMemoryKey,
  type Settings,
  type SitesMap,
  type SiteState,
  type RemovalRule,
  type RemovalsMap,
  type ChatTurn,
} from '@shared/storage';

/** Cap per-tab chat memory so the assembled /chat body stays well under MAX_BODY_BYTES. */
export const MAX_CHAT_TURNS = 40;

// ── low-level chrome.storage.local helpers ─────────────────────────────────
async function getLocal(key: string): Promise<unknown> {
  const obj = await chrome.storage.local.get(key);
  return obj[key];
}
async function setLocal(key: string, value: unknown): Promise<void> {
  await chrome.storage.local.set({ [key]: value });
}

// ── Settings (momo:settings) ───────────────────────────────────────────────
export async function getSettings(): Promise<Settings> {
  const parsed = SettingsSchema.safeParse((await getLocal(STORAGE_KEYS.settings)) ?? {});
  return parsed.success ? parsed.data : { ...DEFAULT_SETTINGS };
}

/** Merge a partial patch into settings, persist, and mirror characterId → momo:activeChar. */
export async function setSettings(patch: Partial<Settings>): Promise<Settings> {
  const current = await getSettings();
  const merged = SettingsSchema.parse({
    ...current,
    ...patch,
    // nested object needs a shallow merge so a partial dataControls patch doesn't wipe the rest
    dataControls: { ...current.dataControls, ...(patch.dataControls ?? {}) },
  });
  await setLocal(STORAGE_KEYS.settings, merged);
  await setLocal(STORAGE_KEYS.activeChar, merged.characterId);
  return merged;
}

/** Seed factory defaults on first install if nothing is stored yet. */
export async function ensureSettings(): Promise<Settings> {
  const raw = await getLocal(STORAGE_KEYS.settings);
  if (raw === undefined) {
    await setLocal(STORAGE_KEYS.settings, DEFAULT_SETTINGS);
    await setLocal(STORAGE_KEYS.activeChar, DEFAULT_SETTINGS.characterId);
    return { ...DEFAULT_SETTINGS };
  }
  return getSettings();
}

// ── Per-site allow/block overrides (momo:sites) ────────────────────────────
export async function getSites(): Promise<SitesMap> {
  const parsed = SitesMapSchema.safeParse((await getLocal(STORAGE_KEYS.sites)) ?? {});
  return parsed.success ? parsed.data : {};
}

export async function setSiteOverride(origin: string, state: SiteState): Promise<void> {
  const sites = await getSites();
  sites[origin] = state;
  await setLocal(STORAGE_KEYS.sites, sites);
}

// ── Persistent per-site removal rules (momo:removals) ──────────────────────
async function getRemovalsMap(): Promise<RemovalsMap> {
  const parsed = RemovalsMapSchema.safeParse((await getLocal(STORAGE_KEYS.removals)) ?? {});
  return parsed.success ? parsed.data : {};
}

export async function getRemovals(origin: string): Promise<RemovalRule[]> {
  return (await getRemovalsMap())[origin] ?? [];
}

export async function addRemoval(origin: string, selector: string): Promise<RemovalRule[]> {
  const map = await getRemovalsMap();
  const list = map[origin] ?? [];
  if (!list.some((r) => r.selector === selector)) {
    // The §5 REMOVAL_ADD message carries only a selector; label defaults to it (T7 may enrich later).
    list.push({ selector, label: selector, createdAt: Date.now() });
  }
  map[origin] = list;
  await setLocal(STORAGE_KEYS.removals, map);
  return list;
}

export async function removeRemoval(origin: string, selector: string): Promise<RemovalRule[]> {
  const map = await getRemovalsMap();
  const list = (map[origin] ?? []).filter((r) => r.selector !== selector);
  if (list.length > 0) map[origin] = list;
  else delete map[origin];
  await setLocal(STORAGE_KEYS.removals, map);
  return list;
}

export async function clearRemovals(origin: string): Promise<void> {
  const map = await getRemovalsMap();
  delete map[origin];
  await setLocal(STORAGE_KEYS.removals, map);
}

// ── Per-tab chat memory (chrome.storage.session, evicted on tab close) ──────
export async function getChatMemory(tabId: number): Promise<ChatTurn[]> {
  const key = chatMemoryKey(tabId);
  const obj = await chrome.storage.session.get(key);
  const parsed = ChatMemorySchema.safeParse(obj[key]);
  return parsed.success ? parsed.data.messages : [];
}

export async function appendChatTurns(tabId: number, turns: ChatTurn[]): Promise<void> {
  if (turns.length === 0) return;
  const key = chatMemoryKey(tabId);
  const messages = [...(await getChatMemory(tabId)), ...turns].slice(-MAX_CHAT_TURNS);
  await chrome.storage.session.set({ [key]: { messages, updatedAt: Date.now() } });
}

export async function clearChatMemory(tabId: number): Promise<void> {
  await chrome.storage.session.remove(chatMemoryKey(tabId));
}
