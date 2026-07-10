import { z } from 'zod';
import { DEFAULT_QUOTA_LIMIT, PROXY_PORT } from './constants';

// chrome.storage schema (SPEC §11). Keys are namespaced `momo:`. Every schema carries
// `.default(...)` so `SettingsSchema.parse({})` yields the documented defaults — handy for
// the service worker seeding fresh installs.

// ── Enums ──────────────────────────────────────────────────────────────────
export const SizeSchema = z.enum(['S', 'M', 'L']);
export type Size = z.infer<typeof SizeSchema>;

export const RoamIntensitySchema = z.enum(['calm', 'normal', 'chaotic']);
export type RoamIntensity = z.infer<typeof RoamIntensitySchema>;

export const PersonaToneSchema = z.enum(['playful', 'dry', 'cheerful']);
export type PersonaTone = z.infer<typeof PersonaToneSchema>;

export const ReducedMotionSchema = z.enum(['auto', 'on', 'off']);
export type ReducedMotion = z.infer<typeof ReducedMotionSchema>;

export const CountSchema = z.union([z.literal(1), z.literal(2), z.literal(3)]);
export type MascotCount = z.infer<typeof CountSchema>;

// ── momo:settings (chrome.storage.local, persistent) ───────────────────────
export const SettingsSchema = z.object({
  globalEnabled: z.boolean().default(true),
  characterId: z.string().default('momo'),
  size: SizeSchema.default('M'), // 0.75 / 1.0 / 1.35 scale (see SIZE_SCALE)
  count: CountSchema.default(1),
  roamIntensity: RoamIntensitySchema.default('normal'),
  sounds: z.boolean().default(false),
  personaTone: PersonaToneSchema.default('playful'),
  dataControls: z
    .object({
      allowPageText: z.boolean().default(true),
      allowSelection: z.boolean().default(true),
    })
    .default({ allowPageText: true, allowSelection: true }),
  privacyMode: z.boolean().default(false), // kills all network (FR-F5)
  reducedMotion: ReducedMotionSchema.default('auto'),
  proxyPort: z.number().int().positive().default(PROXY_PORT),
  onboardingDone: z.boolean().default(false),
});
export type Settings = z.infer<typeof SettingsSchema>;
/** The documented factory defaults (SPEC §11). */
export const DEFAULT_SETTINGS: Settings = SettingsSchema.parse({});

// ── momo:sites → per-origin allow/block overrides ──────────────────────────
export const SiteStateSchema = z.enum(['allow', 'block']);
export type SiteState = z.infer<typeof SiteStateSchema>;
export const SitesMapSchema = z.record(z.string(), SiteStateSchema);
export type SitesMap = z.infer<typeof SitesMapSchema>;

// ── momo:quota → device-scoped daily AI quota ──────────────────────────────
export const QuotaStateSchema = z.object({
  date: z.string(), // "YYYY-MM-DD" (local)
  used: z.number().int().nonnegative(),
  limit: z.number().int().nonnegative().default(DEFAULT_QUOTA_LIMIT),
});
export type QuotaState = z.infer<typeof QuotaStateSchema>;

// ── momo:removals → persistent per-site removal rules ──────────────────────
export const RemovalRuleSchema = z.object({
  selector: z.string(),
  label: z.string(),
  createdAt: z.number(),
});
export type RemovalRule = z.infer<typeof RemovalRuleSchema>;
export const RemovalsMapSchema = z.record(z.string(), z.array(RemovalRuleSchema));
export type RemovalsMap = z.infer<typeof RemovalsMapSchema>;

// ── chrome.storage.session per-tab chat memory (FR-C4) ─────────────────────
export const ChatTurnSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  ts: z.number(),
});
export type ChatTurn = z.infer<typeof ChatTurnSchema>;

export const ChatMemorySchema = z.object({
  messages: z.array(ChatTurnSchema),
  updatedAt: z.number(),
});
export type ChatMemory = z.infer<typeof ChatMemorySchema>;

// ── Storage keys (namespaced `momo:`) ──────────────────────────────────────
export const STORAGE_KEYS = {
  settings: 'momo:settings',
  sites: 'momo:sites',
  quota: 'momo:quota',
  removals: 'momo:removals',
  /** Mirrors settings.characterId for a fast SW read. */
  activeChar: 'momo:activeChar',
} as const;

/** Per-tab session chat-memory key, evicted on tab close. */
export const chatMemoryKey = (tabId: number): string => `momo:chat:${tabId}`;
