// Element extraction (SPEC §9 FR-D3 / §6.2). Turns a picked element into an `ExtractedElement`
// payload for /analyze: visible text, table→CSV, alt/ARIA signals, nearest-heading context, and
// the graceful VISION STUB flag for canvas/img charts with no machine-readable data (FR-D4 — the
// proxy then refuses to fabricate numbers).
//
// SECURITY (SPEC §6.7/§12): every extracted string is passed through the SAME untrusted-text
// sanitizer the proxy uses (`proxy/sanitize.ts`) BEFORE it leaves the content script — control
// chars stripped, nonce-fence sentinels + the verdict marker defused, and per-field caps
// enforced — so page content can never forge a prompt boundary. The rules below are kept
// byte-identical to `proxy/sanitize.ts`; the extract unit test pins them.

import { MAX_ELEMENT_TEXT_CHARS, MAX_SELECTION_CHARS } from '@shared/constants';
import type { ExtractedElement, ElementKind } from '@shared/proxy-contracts';

// ── Sanitizer (mirror of proxy/sanitize.ts UNTRUSTED path — SPEC §6.7) ──────
// eslint-disable-next-line no-control-regex -- stripping raw control chars is the whole point
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const FENCE_BRACKETS = /<{2,}|>{2,}/g;
const SENTINEL_TOKENS =
  /UNTRUSTED_PAGE|END_UNTRUSTED_PAGE|UNTRUSTED_ELEMENT|END_UNTRUSTED_ELEMENT|@@VERDICT/gi;

/** Neutralize + cap untrusted page text (identical rules to the proxy's `sanitizeUntrusted`). */
export function sanitizeExtracted(input: string | null | undefined, maxChars: number): string {
  if (!input) return '';
  let s = String(input)
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL_CHARS, ' ')
    .replace(FENCE_BRACKETS, ' ')
    .replace(SENTINEL_TOKENS, '[filtered]');
  if (s.length > maxChars) s = s.slice(0, maxChars);
  return s;
}

// ── DOM readers ─────────────────────────────────────────────────────────────

/** Visible text; prefers `innerText` (respects visibility) with a `textContent` fallback (jsdom). */
function visibleText(el: Element): string {
  const inner = (el as HTMLElement).innerText;
  const raw = typeof inner === 'string' ? inner : (el.textContent ?? '');
  return raw.replace(/\s+/g, ' ').trim();
}

function attr(el: Element, name: string): string {
  return (el.getAttribute(name) ?? '').trim();
}

/** Resolve `aria-labelledby` id refs → their text; plus `aria-label` and `role`. */
function collectAria(el: Element): { labels: string[]; hasAria: boolean } {
  const labels: string[] = [];
  const label = attr(el, 'aria-label');
  if (label) labels.push(label);
  const labelledby = attr(el, 'aria-labelledby');
  if (labelledby) {
    const doc = el.ownerDocument ?? document;
    for (const id of labelledby.split(/\s+/)) {
      const ref = id ? doc.getElementById(id) : null;
      const t = ref ? visibleText(ref) : '';
      if (t) labels.push(t);
    }
  }
  const role = attr(el, 'role');
  return { labels, hasAria: labels.length > 0 || role.length > 0 };
}

/** True when the element carries any non-empty `data-*` attribute (a machine-readable signal). */
function hasDataValues(el: Element): boolean {
  for (const a of Array.from(el.attributes)) {
    if (a.name.startsWith('data-') && a.value.trim() !== '') return true;
  }
  return false;
}

/** CSV-escape one cell value (RFC-4180: quote when it contains a comma, quote, or newline). */
function csvCell(v: string): string {
  const s = v.replace(/\s+/g, ' ').trim();
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Convert a `<table>` (or `role=table`/`grid`) into CSV. Handles both semantic + ARIA tables. */
export function tableToCsv(el: Element): string {
  const isSemantic = el.tagName === 'TABLE';
  const rows = Array.from(
    isSemantic ? el.querySelectorAll('tr') : el.querySelectorAll('[role="row"]'),
  );
  const cellSel = isSemantic
    ? 'th, td'
    : '[role="cell"], [role="columnheader"], [role="rowheader"], [role="gridcell"]';
  const lines: string[] = [];
  for (const row of rows) {
    const cells = Array.from(row.querySelectorAll(cellSel));
    if (cells.length === 0) continue;
    lines.push(cells.map((c) => csvCell(visibleText(c))).join(','));
  }
  return lines.join('\n');
}

/** The heading that precedes/contains `el` in document order (nearest ancestor-or-preceding). */
function nearestHeading(el: Element): Element | null {
  const doc = el.ownerDocument ?? document;
  const headings = Array.from(doc.querySelectorAll('h1, h2, h3, h4, h5, h6'));
  let best: Element | null = null;
  for (const h of headings) {
    const pos = el.compareDocumentPosition(h);
    const precedes =
      (pos & Node.DOCUMENT_POSITION_PRECEDING) !== 0 || (pos & Node.DOCUMENT_POSITION_CONTAINS) !== 0;
    if (precedes) best = h; // headings arrive in document order → last one that precedes wins
    else if ((pos & Node.DOCUMENT_POSITION_FOLLOWING) !== 0) break; // reached headings after el
  }
  return best;
}

function truncate(s: string, max = 60): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** A short human label for a thrown/analyzed element (chip labels, chat pre-seed). */
export function elementLabel(el: Element): string {
  const { labels } = collectAria(el);
  if (labels[0]) return sanitizeExtracted(truncate(labels[0], 40), 60);
  if (el.tagName === 'IMG') {
    const alt = attr(el, 'alt');
    if (alt) return sanitizeExtracted(truncate(alt, 40), 60);
  }
  const heading = nearestHeading(el);
  const headingText = heading ? visibleText(heading) : '';
  if (headingText) return sanitizeExtracted(truncate(headingText, 40), 60);
  const text = visibleText(el);
  if (text) return sanitizeExtracted(truncate(text, 40), 60);
  let s = el.tagName.toLowerCase();
  if (el.id) s += `#${el.id}`;
  else {
    const cls = (el.getAttribute('class') || '').split(/\s+/).filter(Boolean)[0];
    if (cls) s += `.${cls}`;
  }
  return sanitizeExtracted(s, 60);
}

// ── Main extraction ──────────────────────────────────────────────────────────

/**
 * Extract a picked element into the `/analyze` payload (SPEC §6.2). Client-side only; the result
 * leaves the browser only when the user confirms analyze (SPEC §12). Every string is sanitized.
 */
export function extractElement(el: Element): ExtractedElement {
  const tag = el.tagName.toLowerCase();
  const role = attr(el, 'role').toLowerCase();
  const { labels: ariaRaw, hasAria } = collectAria(el);
  const ariaLabels = ariaRaw.map((s) => sanitizeExtracted(s, MAX_SELECTION_CHARS)).filter(Boolean);
  const headingEl = nearestHeading(el);
  const headingContext = headingEl
    ? sanitizeExtracted(`${headingEl.tagName}: ${visibleText(headingEl)}`, 200)
    : undefined;

  const base = (kind: ElementKind, extra: Partial<ExtractedElement>): ExtractedElement => {
    const out: ExtractedElement = { kind };
    if (ariaLabels.length) out.ariaLabels = ariaLabels;
    if (headingContext) out.headingContext = headingContext;
    return { ...out, ...extra };
  };

  // ── Table → CSV ──
  if (tag === 'table' || role === 'table' || role === 'grid') {
    return base('table', { csv: sanitizeExtracted(tableToCsv(el), MAX_ELEMENT_TEXT_CHARS) });
  }

  // ── Image ── alt/title readable → real; otherwise vision stub (FR-D4).
  if (tag === 'img') {
    const alt = attr(el, 'alt');
    const title = attr(el, 'title');
    const readable = Boolean(alt || title || hasAria);
    const altText = sanitizeExtracted(alt || title, MAX_SELECTION_CHARS);
    return base('image', {
      ...(altText ? { altText } : {}),
      ...(readable ? {} : { visionStub: true }),
    });
  }

  // ── Canvas / SVG chart ── readable <text>/aria/data-* → real; else vision stub (FR-D4).
  if (tag === 'canvas' || tag === 'svg') {
    const svgTexts =
      tag === 'svg'
        ? Array.from(el.querySelectorAll('text'))
            .map((t) => visibleText(t))
            .filter(Boolean)
            .join(' ')
        : '';
    const readable = Boolean(svgTexts || hasAria || hasDataValues(el));
    if (!readable) {
      return base('chart', { visionStub: true });
    }
    const text = sanitizeExtracted(
      [svgTexts, ...ariaRaw].filter(Boolean).join(' '),
      MAX_ELEMENT_TEXT_CHARS,
    );
    return base('chart', { ...(text ? { text } : {}) });
  }

  // ── Text / mixed ── a container that also holds a table becomes "mixed" (text + CSV).
  const text = sanitizeExtracted(visibleText(el), MAX_ELEMENT_TEXT_CHARS);
  const innerTable = el.querySelector?.('table, [role="table"], [role="grid"]');
  if (innerTable && text) {
    return base('mixed', {
      ...(text ? { text } : {}),
      csv: sanitizeExtracted(tableToCsv(innerTable), MAX_ELEMENT_TEXT_CHARS),
    });
  }
  return base('text', { ...(text ? { text } : {}) });
}
