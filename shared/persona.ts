import { MAX_PERSONA_CHARS } from './constants';
import type { PersonaTone } from './storage';

// Default persona-prompt helpers (SPEC §6.1, §7). The persona is a trusted first-party wrapper
// (the character's `persona` from its manifest, adjusted by the user's tone setting) and is
// always capped to MAX_PERSONA_CHARS before it reaches the proxy.

/** Fallback persona if a character manifest omits one. */
export const DEFAULT_PERSONA =
  'You are Momo, a playful peach cat-blob. Keep replies short, warm, a little cheeky. ≤3 sentences.';

/** One-line tone modifier appended to the character's base persona. */
const TONE_FLAVOR: Record<PersonaTone, string> = {
  playful: 'Stay upbeat and a little cheeky.',
  dry: 'Keep it deadpan and wry; go easy on the exclamation marks.',
  cheerful: 'Be bright, encouraging, and warm.',
};

/**
 * Compose the persona system-prompt from a character's base persona and the user's tone,
 * capped to MAX_PERSONA_CHARS. `base` empty/undefined falls back to DEFAULT_PERSONA.
 */
export function buildPersona(base: string | undefined, tone: PersonaTone = 'playful'): string {
  const core = base?.trim() || DEFAULT_PERSONA;
  const persona = `${core} ${TONE_FLAVOR[tone]}`.trim();
  return persona.length > MAX_PERSONA_CHARS ? persona.slice(0, MAX_PERSONA_CHARS) : persona;
}
