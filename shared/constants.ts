// Shared numeric/string constants imported by BOTH the extension and the proxy.
// Single source so the three surfaces (content script, service worker, proxy) never drift.

// ── Local proxy (SPEC §6) ──────────────────────────────────────────────────
/** The proxy binds loopback only. */
export const PROXY_HOST = '127.0.0.1';
/** Fixed, memorable default port (override via MOMO_PROXY_PORT). */
export const PROXY_PORT = 8790;
/** Base URL for the local proxy at a given port. */
export const proxyBaseUrl = (port: number = PROXY_PORT): string => `http://${PROXY_HOST}:${port}`;

// ── Text / context caps in characters (SPEC §5, §6, §12) ───────────────────
/** Whole-page context sent with /chat + /analyze (FR-C2). */
export const MAX_CONTEXT_CHARS = 6000;
/** User's current selection, when included. */
export const MAX_SELECTION_CHARS = 2000;
/** A single extracted element's visible text / CSV (SPEC §6.2). */
export const MAX_ELEMENT_TEXT_CHARS = 4000;
/** Whole-page extract for /summarize (larger than chat context — SPEC §6.3). */
export const MAX_SUMMARY_CHARS = 16000;
/** Persona system-prompt cap (SPEC §6.1). */
export const MAX_PERSONA_CHARS = 1500;
/** Max request body the proxy will accept before 413 (SPEC §6.5). */
export const MAX_BODY_BYTES = 256 * 1024;

// ── Quota (SPEC §11, FR-C6) ────────────────────────────────────────────────
/** Default device-scoped daily AI action limit (user-editable in the popup). */
export const DEFAULT_QUOTA_LIMIT = 30;

// ── Sprite frame budget (SPEC §7) ──────────────────────────────────────────
/** Frame count of the default Momo pack ("~46" in the BRD, fully allocated in §7). */
export const MOMO_FRAME_COUNT = 46;
/** Default sprite frame size (px). */
export const DEFAULT_FRAME_SIZE = 128;

// ── Claude call deadlines in ms (SPEC §6.6) ────────────────────────────────
export const CLAUDE_TIMEOUT_MS = 60_000;
export const CLAUDE_SUMMARIZE_TIMEOUT_MS = 90_000;

// ── Responsive breakpoints (SPEC §10) ──────────────────────────────────────
export const BREAKPOINTS = { mobile: 375, tablet: 768, desktop: 1280 } as const;
export type Breakpoint = keyof typeof BREAKPOINTS;

// ── Mascot size → scale factor (SPEC §11) ──────────────────────────────────
export const SIZE_SCALE = { S: 0.75, M: 1, L: 1.35 } as const;
