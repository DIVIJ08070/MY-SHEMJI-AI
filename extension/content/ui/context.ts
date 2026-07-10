// Page-aware context builder (SPEC §5 PageContext / FR-C2). Turns the current page into the
// sanitized, capped `PageContext` the SW forwards to the proxy with every AI request. Page content
// is UNTRUSTED: every field is run through the same sanitizer the proxy uses (`sanitizeExtracted`
// from picker/extract — control-char strip + nonce-fence defuse + caps) BEFORE it leaves the
// content script, so page text can never forge a prompt boundary (SPEC §6.7/§12). The payload only
// leaves the browser on an explicit AI action (send chat / confirm analyze / summarize) — never on
// load — and `dataControls` redaction is applied downstream in the SW.

import {
  MAX_CONTEXT_CHARS,
  MAX_SELECTION_CHARS,
  MAX_SUMMARY_CHARS,
} from '@shared/constants';
import type { PageContext } from '@shared/messages';
import { sanitizeExtracted } from '../picker/extract';

/** Raw, unsanitized page signals read straight from the DOM. */
export interface RawPageContext {
  title: string;
  url: string;
  metaDescription: string;
  contentText: string;
  selectedText?: string;
}

// Field caps: title/meta/url are short metadata; contentText is the big one (chat/analyze 6k,
// summarize 16k); selection is 2k. All enforced by the sanitizer's `maxChars`.
const TITLE_CAP = 300;
const URL_CAP = 2048;
const META_CAP = 500;

/**
 * Sanitize + cap every field of a page context. PURE (no DOM) so the cap/sanitize contract is
 * unit-tested. `contentCap` widens for summarize (whole-page). An empty selection is dropped so the
 * optional field is absent rather than `""`.
 */
export function capPageContext(
  raw: RawPageContext,
  contentCap: number = MAX_CONTEXT_CHARS,
): PageContext {
  const ctx: PageContext = {
    title: sanitizeExtracted(raw.title, TITLE_CAP),
    url: sanitizeExtracted(raw.url, URL_CAP),
    metaDescription: sanitizeExtracted(raw.metaDescription, META_CAP),
    contentText: sanitizeExtracted(raw.contentText, contentCap),
  };
  const selection = sanitizeExtracted(raw.selectedText, MAX_SELECTION_CHARS);
  if (selection) ctx.selectedText = selection;
  return ctx;
}

// ── DOM readers ──────────────────────────────────────────────────────────────

/** Main page text — prefer `<main>`/`<article>`/`role=main`, fall back to `<body>`. */
function readMainText(doc: Document): string {
  const main = doc.querySelector('main, article, [role="main"]');
  const el = (main as HTMLElement | null) ?? doc.body;
  if (!el) return '';
  const inner = (el as HTMLElement).innerText;
  const raw = typeof inner === 'string' ? inner : (el.textContent ?? '');
  return raw.replace(/\s+/g, ' ').trim();
}

function readMetaDescription(doc: Document): string {
  const m = doc.querySelector('meta[name="description"], meta[property="og:description"]');
  return (m?.getAttribute('content') ?? '').trim();
}

function readSelection(win: Window): string {
  const sel = win.getSelection?.();
  const text = sel ? sel.toString() : '';
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Build the page-aware `PageContext` for an AI request (SPEC §5/§C2). `forSummary` widens the
 * content cap to the whole-page limit (SPEC §6.3). Reads title/url/meta/main-text/selection and
 * returns them sanitized + capped.
 */
export function buildPageContext(
  opts: { forSummary?: boolean } = {},
  doc: Document = document,
  win: Window = window,
): PageContext {
  const raw: RawPageContext = {
    title: doc.title ?? '',
    url: win.location?.href ?? '',
    metaDescription: readMetaDescription(doc),
    contentText: readMainText(doc),
    selectedText: readSelection(win) || undefined,
  };
  return capPageContext(raw, opts.forSummary ? MAX_SUMMARY_CHARS : MAX_CONTEXT_CHARS);
}
