// proxy/sanitize.ts
// Neutralizes UNTRUSTED page/element text before it is embedded in a prompt (SPEC section 6.7,
// section 12). Strips control chars, removes the nonce-fence sentinels and the verdict marker so
// page content can never forge a block boundary or a suggested verdict, and enforces the caps.

// Control chars to drop. Keeps TAB (0x09), LF, and CR (CR is normalized to LF first).
// eslint-disable-next-line no-control-regex -- stripping raw control chars is the whole point
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
// Any run of >=2 angle brackets (defuses the <<< / >>> fence delimiters).
const FENCE_BRACKETS = /<{2,}|>{2,}/g;
// The sentinel keywords + the first-party verdict marker.
const SENTINEL_TOKENS =
  /UNTRUSTED_PAGE|END_UNTRUSTED_PAGE|UNTRUSTED_ELEMENT|END_UNTRUSTED_ELEMENT|@@VERDICT/gi;

export function stripControlChars(input: string): string {
  return input.replace(/\r\n?/g, '\n').replace(CONTROL_CHARS, ' ');
}

export function stripSentinels(input: string): string {
  return input.replace(FENCE_BRACKETS, ' ').replace(SENTINEL_TOKENS, '[filtered]');
}

/** Full clean for untrusted page/element text: control chars + sentinels + cap. */
export function sanitizeUntrusted(input: string | undefined | null, maxChars: number): string {
  if (!input) return '';
  let s = stripSentinels(stripControlChars(String(input)));
  if (s.length > maxChars) s = s.slice(0, maxChars);
  return s;
}

/** Lighter clean for first-party text (persona, the user own chat turns): control chars + cap. */
export function sanitizeTrusted(input: string | undefined | null, maxChars: number): string {
  if (!input) return '';
  let s = stripControlChars(String(input));
  if (s.length > maxChars) s = s.slice(0, maxChars);
  return s;
}
