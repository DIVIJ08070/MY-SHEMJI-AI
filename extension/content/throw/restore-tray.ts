// On-page restore tray (SPEC §9 FR-E2, DESIGN §5.8). A fixed bottom-left surface, inside Momo's
// closed Shadow root, that lists every thrown element as a "Bring back …" chip and offers
// Restore all. It only exists while ≥1 item is thrown (fades out when the last is restored).
//
// Vanilla DOM (no Preact) so it stays cheap and fully self-contained inside the overlay layer.
// All colour tokens are declared locally (light + dark) so the tray does not depend on any other
// module's token block; labels are rendered as text nodes (never innerHTML) — the labels are
// already sanitized upstream, and text nodes are belt-and-braces against markup injection.

const STYLE_ID = 'momo-tray-style';

const TRAY_CSS = `
.momo-tray {
  --tray-surface: #FFFFFF; --tray-sunken: #F1F3F6; --tray-text: #1F2430;
  --tray-text-2: #5A6172; --tray-border: #E4E7EC; --tray-primary: #C7431F;
  --tray-accent-weak: #FFF3EE;
  position: fixed; left: 16px; bottom: 16px; z-index: var(--z-tray, 20);
  pointer-events: auto; max-width: min(300px, 100vw - 32px);
  font-family: inherit; color: var(--tray-text);
}
@media (prefers-color-scheme: dark) {
  .momo-tray {
    --tray-surface: #1B1E27; --tray-sunken: #232733; --tray-text: #EEF0F4;
    --tray-text-2: #AEB4C2; --tray-border: #2E323E; --tray-primary: #C7431F;
    --tray-accent-weak: #241812;
  }
}
.momo-tray[hidden] { display: none; }
.momo-tray button { font: inherit; cursor: pointer; border: 0; background: none; color: inherit; }
.momo-tray :focus-visible {
  outline: 2px solid var(--momo-focus, #2563EB); outline-offset: 2px; border-radius: inherit;
}

.momo-tray-pill {
  display: inline-flex; align-items: center; gap: 8px;
  background: var(--tray-surface); color: var(--tray-text);
  border-radius: 999px; padding: 8px 12px; min-height: 40px;
  box-shadow: 0 12px 32px rgba(16,20,30,.18), 0 4px 8px rgba(16,20,30,.10);
  border: 1px solid var(--tray-border);
  font-size: 13px; font-weight: 500;
}
.momo-tray-card {
  background: var(--tray-surface); border-radius: 14px; padding: 12px;
  box-shadow: 0 16px 48px rgba(16,20,30,.24), 0 6px 12px rgba(16,20,30,.12);
  border: 1px solid var(--tray-border); width: min(300px, 100vw - 32px);
}
.momo-tray-card-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
.momo-tray-card-title { font-size: 16px; font-weight: 600; }
.momo-tray-restore-all { color: var(--tray-primary); font-size: 13px; font-weight: 600; padding: 4px 6px; border-radius: 6px; }
.momo-tray-restore-all:hover { background: var(--tray-accent-weak); text-decoration: underline; }
.momo-tray-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; max-height: min(40vh, 240px); overflow-y: auto; }
.momo-tray-chip {
  display: flex; align-items: center; gap: 6px;
  background: var(--tray-sunken); border-radius: 999px; padding: 6px 8px 6px 12px;
}
.momo-tray-chip-label { flex: 1; min-width: 0; max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 500; }
.momo-tray-chip[data-pinned="true"] .momo-tray-chip-label::after { content: " · pinned"; color: var(--tray-text-2); font-weight: 500; }
.momo-tray-iconbtn {
  display: inline-flex; align-items: center; justify-content: center;
  width: 28px; height: 28px; border-radius: 999px; color: var(--tray-text-2); flex: none;
}
.momo-tray-iconbtn:hover { background: var(--tray-accent-weak); color: var(--tray-text); }
.momo-tray-iconbtn[aria-pressed="true"] { color: var(--tray-primary); }
.momo-tray svg { width: 16px; height: 16px; display: block; }
.momo-tray-pill svg { width: 18px; height: 18px; }
`;

const ICONS: Record<string, string> = {
  restore:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>',
  pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 3h6l-1 6 3 3H7l3-3-1-6z"/></svg>',
  chevronUp:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 15 6-6 6 6"/></svg>',
  chevronDown:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>',
};

export interface TrayHandlers {
  onRestore(id: string): void;
  onRestoreAll(): void;
  /** Toggle "Pin for this site" (persistent removal, FR-E3). */
  onTogglePin(id: string, next: boolean): void;
}

interface TrayItem {
  id: string;
  label: string;
  pinned: boolean;
}

function injectStyleOnce(root: ShadowRoot | Document): void {
  const host = root instanceof Document ? root.head : root;
  if (!host || (host as ParentNode).querySelector?.(`#${STYLE_ID}`)) return;
  const style = (root instanceof Document ? root : (root.ownerDocument ?? document)).createElement('style');
  style.id = STYLE_ID;
  style.textContent = TRAY_CSS;
  host.appendChild(style);
}

function iconSpan(doc: Document, name: string): HTMLSpanElement {
  const span = doc.createElement('span');
  span.innerHTML = ICONS[name] ?? '';
  return span;
}

/** The on-page restore tray. Rendered lazily; present only while items exist. */
export class RestoreTray {
  private readonly root: HTMLElement;
  private readonly doc: Document;
  private readonly items: TrayItem[] = [];
  private expanded = false;

  constructor(
    private readonly container: HTMLElement,
    styleRoot: ShadowRoot | Document,
    private readonly handlers: TrayHandlers,
  ) {
    this.doc = container.ownerDocument ?? document;
    injectStyleOnce(styleRoot);
    this.root = this.doc.createElement('div');
    this.root.className = 'momo-tray';
    this.root.setAttribute('role', 'region');
    this.root.setAttribute('aria-label', 'Restored items');
    this.root.hidden = true;
    this.container.appendChild(this.root);
  }

  get size(): number {
    return this.items.length;
  }

  has(id: string): boolean {
    return this.items.some((i) => i.id === id);
  }

  /** Add (or update) a thrown item's chip. */
  add(id: string, label: string, pinned = false): void {
    const existing = this.items.find((i) => i.id === id);
    if (existing) {
      existing.label = label;
      existing.pinned = pinned;
    } else {
      this.items.push({ id, label, pinned });
    }
    this.render();
  }

  remove(id: string): void {
    const idx = this.items.findIndex((i) => i.id === id);
    if (idx >= 0) this.items.splice(idx, 1);
    if (this.items.length === 0) this.expanded = false;
    this.render();
  }

  setPinned(id: string, pinned: boolean): void {
    const item = this.items.find((i) => i.id === id);
    if (item) {
      item.pinned = pinned;
      this.render();
    }
  }

  clear(): void {
    this.items.length = 0;
    this.expanded = false;
    this.render();
  }

  dispose(): void {
    this.root.remove();
  }

  // ── Rendering ─────────────────────────────────────────────────────────────
  private render(): void {
    this.root.textContent = '';
    if (this.items.length === 0) {
      this.root.hidden = true;
      return;
    }
    this.root.hidden = false;
    this.root.appendChild(this.expanded ? this.renderCard() : this.renderPill());
  }

  private renderPill(): HTMLElement {
    const pill = this.doc.createElement('button');
    pill.type = 'button';
    pill.className = 'momo-tray-pill';
    pill.setAttribute('aria-expanded', 'false');
    pill.appendChild(iconSpan(this.doc, 'restore'));
    const label = this.doc.createElement('span');
    label.textContent = `Thrown (${this.items.length})`;
    pill.appendChild(label);
    pill.appendChild(iconSpan(this.doc, 'chevronUp'));
    pill.addEventListener('click', () => {
      this.expanded = true;
      this.render();
    });
    return pill;
  }

  private renderCard(): HTMLElement {
    const card = this.doc.createElement('div');
    card.className = 'momo-tray-card';

    const head = this.doc.createElement('div');
    head.className = 'momo-tray-card-head';
    const title = this.doc.createElement('button');
    title.type = 'button';
    title.className = 'momo-tray-card-title';
    title.setAttribute('aria-expanded', 'true');
    title.style.cursor = 'pointer';
    title.textContent = `Thrown items (${this.items.length})`;
    title.addEventListener('click', () => {
      this.expanded = false;
      this.render();
    });
    const restoreAll = this.doc.createElement('button');
    restoreAll.type = 'button';
    restoreAll.className = 'momo-tray-restore-all';
    restoreAll.textContent = 'Restore all';
    restoreAll.addEventListener('click', () => this.handlers.onRestoreAll());
    head.append(title, restoreAll);

    const list = this.doc.createElement('ul');
    list.className = 'momo-tray-list';
    for (const item of this.items) list.appendChild(this.renderChip(item));

    card.append(head, list);
    return card;
  }

  private renderChip(item: TrayItem): HTMLElement {
    const li = this.doc.createElement('li');
    li.className = 'momo-tray-chip';
    li.dataset.pinned = String(item.pinned);

    const label = this.doc.createElement('span');
    label.className = 'momo-tray-chip-label';
    label.textContent = item.label;
    label.title = item.label;

    const pin = this.doc.createElement('button');
    pin.type = 'button';
    pin.className = 'momo-tray-iconbtn';
    pin.setAttribute('aria-pressed', String(item.pinned));
    pin.setAttribute(
      'aria-label',
      item.pinned ? `Unpin ${item.label} for this site` : `Pin ${item.label} for this site`,
    );
    pin.appendChild(iconSpan(this.doc, 'pin'));
    pin.addEventListener('click', () => this.handlers.onTogglePin(item.id, !item.pinned));

    const restore = this.doc.createElement('button');
    restore.type = 'button';
    restore.className = 'momo-tray-iconbtn';
    restore.setAttribute('aria-label', `Bring back ${item.label}`);
    restore.appendChild(iconSpan(this.doc, 'restore'));
    restore.addEventListener('click', () => this.handlers.onRestore(item.id));

    li.append(label, pin, restore);
    return li;
  }
}
