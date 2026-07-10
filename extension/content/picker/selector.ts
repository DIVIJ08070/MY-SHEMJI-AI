// Stable CSS-selector generation for persistent per-site removal (SPEC §9 FR-E3).
//
// A "Pin for this site" removal must survive reloads, so we need a selector that re-matches the
// SAME element on the next visit. Preference order (SPEC §9): a unique `#id` → a unique
// `[data-testid]`/`[data-test]`/`[data-qa]` → otherwise an `nth-of-type` path from the nearest
// stable ancestor, capped at depth ≤6 so selectors stay short and resilient to deep trees.
//
// Pure over the DOM (only reads), so it is unit-testable in jsdom.

const STABLE_DATA_ATTRS = ['data-testid', 'data-test', 'data-qa', 'data-cy'] as const;
const MAX_DEPTH = 6;

/** Escape a string for use inside a CSS selector (uses native `CSS.escape` when present). */
function cssEscape(value: string): string {
  const g = globalThis as unknown as { CSS?: { escape?: (s: string) => string } };
  if (typeof g.CSS?.escape === 'function') return g.CSS.escape(value);
  // Minimal fallback: escape non-word characters.
  return value.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`);
}

/** True when `selector` matches exactly `el` and nothing else in `root`. */
function isUnique(root: Document | Element, selector: string, el: Element): boolean {
  try {
    const nodes = root.querySelectorAll(selector);
    return nodes.length === 1 && nodes[0] === el;
  } catch {
    return false; // invalid selector (e.g. weird id) → not usable
  }
}

/** 1-based index of `el` among its same-tag element siblings (for `:nth-of-type`). */
function nthOfType(el: Element): number {
  let n = 1;
  let sib = el.previousElementSibling;
  while (sib) {
    if (sib.tagName === el.tagName) n++;
    sib = sib.previousElementSibling;
  }
  return n;
}

/** A valid, non-numeric-leading HTML id we can use as `#id`. */
function usableId(id: string): boolean {
  return id.length > 0 && !/\s/.test(id);
}

/**
 * Build a stable CSS selector that uniquely identifies `el` on this page (and hopefully future
 * visits). Best-effort: always returns *some* selector, preferring the most durable form.
 */
export function buildStableSelector(el: Element, doc: Document = el.ownerDocument ?? document): string {
  // 1. Unique #id.
  if (el.id && usableId(el.id)) {
    const sel = `#${cssEscape(el.id)}`;
    if (isUnique(doc, sel, el)) return sel;
  }

  // 2. Unique stable data-* attribute.
  for (const attr of STABLE_DATA_ATTRS) {
    const v = el.getAttribute(attr);
    if (v) {
      const sel = `[${attr}="${cssEscape(v)}"]`;
      if (isUnique(doc, sel, el)) return sel;
    }
  }

  // 3. nth-of-type path from the nearest stable ancestor (or the document), depth ≤6.
  const parts: string[] = [];
  let node: Element | null = el;
  let depth = 0;
  while (node && node.nodeType === 1 && depth < MAX_DEPTH && node.tagName !== 'HTML') {
    // Anchor on the first ancestor with a unique id — keeps the path short + robust.
    if (node.id && usableId(node.id)) {
      const idSel = `#${cssEscape(node.id)}`;
      if (isUnique(doc, idSel, node)) {
        parts.unshift(idSel);
        node = null;
        break;
      }
    }
    const tag = node.tagName.toLowerCase();
    parts.unshift(`${tag}:nth-of-type(${nthOfType(node)})`);
    node = node.parentElement;
    depth++;
  }

  return parts.join(' > ') || el.tagName.toLowerCase();
}
