/// <reference types="chrome" />
// e2e harness (SPEC §13). Launches a Chromium persistent context with the built extension loaded
// (`--load-extension dist/`), drives the committed demo page served over http, and pierces Momo's
// CLOSED Shadow-DOM overlay via CDP so the specs can read/click UI that page JS cannot reach.
//
// Two hard-won details baked in (see the T6/T8/T10 Agent Log):
//   • rAF THROTTLING: headless Chromium throttles requestAnimationFrame, which would freeze the
//     mascot engine. We run new-headless (`--headless=new`) with the three throttle/backgrounding
//     disable flags so the single rAF loop runs at speed.
//   • CLOSED shadow root: `momoContext` is a module-scoped export in the content script's isolated
//     world — unreachable from `page.evaluate`. So we walk the pierced DOM tree (DOM.getDocument
//     { pierce:true }) to find nodes inside the closed root and dispatch TRUSTED pointer input at
//     their box centers via `page.mouse` (CDP Input) — exactly as prior QA did.

import { chromium, type BrowserContext, type Page, type Worker, type CDPSession } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEMO_URL } from './fixture-server';
import { FAKE_PROXY_PORT, REQUESTS_ROUTE, RESET_ROUTE } from './fake-proxy';

export { DEMO_URL };
export const DIST_DIR = fileURLToPath(new URL('../../dist', import.meta.url));

const PROXY_BASE = `http://127.0.0.1:${FAKE_PROXY_PORT}`;
export const REQUESTS_URL = PROXY_BASE + REQUESTS_ROUTE;
export const RESET_URL = PROXY_BASE + RESET_ROUTE;

/** Mirrors shared/storage.ts DEFAULT_SETTINGS so a complete, schema-valid object is always seeded. */
const DEFAULT_SETTINGS = {
  globalEnabled: true,
  characterId: 'momo',
  size: 'M',
  count: 1,
  roamIntensity: 'normal',
  sounds: false,
  personaTone: 'playful',
  dataControls: { allowPageText: true, allowSelection: true },
  privacyMode: false,
  reducedMotion: 'auto',
  proxyPort: FAKE_PROXY_PORT,
  onboardingDone: false,
};
export type MomoSettings = typeof DEFAULT_SETTINGS;

// ── Pierced-DOM helpers over CDP ─────────────────────────────────────────────
interface DomNode {
  nodeId: number;
  backendNodeId: number;
  nodeType: number;
  nodeName: string;
  localName?: string;
  nodeValue?: string;
  attributes?: string[];
  children?: DomNode[];
  shadowRoots?: DomNode[];
  contentDocument?: DomNode;
}

export interface Box {
  cx: number;
  cy: number;
  left: number;
  top: number;
  width: number;
  height: number;
}

export type NodePredicate = (n: DomNode, ctx: { attr: (name: string) => string | undefined; classes: string[]; text: string }) => boolean;

function attrOf(n: DomNode, name: string): string | undefined {
  const a = n.attributes;
  if (!a) return undefined;
  for (let i = 0; i < a.length; i += 2) if (a[i] === name) return a[i + 1];
  return undefined;
}

function classesOf(n: DomNode): string[] {
  return (attrOf(n, 'class') ?? '').split(/\s+/).filter(Boolean);
}

function textOf(n: DomNode): string {
  let out = '';
  const stack: DomNode[] = [n];
  while (stack.length) {
    const cur = stack.pop() as DomNode;
    if (cur.nodeType === 3 && cur.nodeValue) out += cur.nodeValue;
    if (cur.children) for (const c of cur.children) stack.push(c);
    if (cur.shadowRoots) for (const c of cur.shadowRoots) stack.push(c);
    if (cur.contentDocument) stack.push(cur.contentDocument);
  }
  return out.replace(/\s+/g, ' ').trim();
}

/** Depth-first walk that descends into children, closed shadow roots, and iframe documents. */
function collect(root: DomNode): DomNode[] {
  const all: DomNode[] = [];
  const stack: DomNode[] = [root];
  while (stack.length) {
    const cur = stack.pop() as DomNode;
    all.push(cur);
    if (cur.children) for (const c of cur.children) stack.push(c);
    if (cur.shadowRoots) for (const c of cur.shadowRoots) stack.push(c);
    if (cur.contentDocument) stack.push(cur.contentDocument);
  }
  return all;
}

export class MomoShadow {
  constructor(
    private readonly cdp: CDPSession,
    private readonly page: Page,
  ) {}

  private async tree(): Promise<DomNode> {
    const res = (await this.cdp.send('DOM.getDocument', { depth: -1, pierce: true })) as { root: DomNode };
    return res.root;
  }

  /** Find the first node (anywhere, including closed shadow roots) matching `pred`. */
  async find(pred: NodePredicate): Promise<DomNode | null> {
    const nodes = collect(await this.tree());
    for (const n of nodes) {
      if (pred(n, { attr: (name) => attrOf(n, name), classes: classesOf(n), text: textOf(n) })) return n;
    }
    return null;
  }

  async count(pred: NodePredicate): Promise<number> {
    const nodes = collect(await this.tree());
    let c = 0;
    for (const n of nodes) {
      if (pred(n, { attr: (name) => attrOf(n, name), classes: classesOf(n), text: textOf(n) })) c++;
    }
    return c;
  }

  /** Poll until a matching node appears (or timeout). */
  async waitFor(pred: NodePredicate, timeout = 8000): Promise<DomNode> {
    const start = Date.now();
    for (;;) {
      const n = await this.find(pred);
      if (n) return n;
      if (Date.now() - start > timeout) throw new Error('MomoShadow.waitFor: node not found within timeout');
      await this.page.waitForTimeout(120);
    }
  }

  /** Viewport box (center + rect) of a node, or null if it has no layout box yet. */
  async box(node: DomNode): Promise<Box | null> {
    try {
      const { model } = (await this.cdp.send('DOM.getBoxModel', { backendNodeId: node.backendNodeId })) as {
        model: { content: number[]; width: number; height: number };
      };
      const q = model.content;
      const cx = (q[0] + q[2] + q[4] + q[6]) / 4;
      const cy = (q[1] + q[3] + q[5] + q[7]) / 4;
      const left = Math.min(q[0], q[2], q[4], q[6]);
      const top = Math.min(q[1], q[3], q[5], q[7]);
      return { cx, cy, left, top, width: model.width, height: model.height };
    } catch {
      return null; // not rendered (display:none / detached) — caller may poll
    }
  }

  /** The lead mascot canvas inside the closed overlay. */
  mascotCanvas: NodePredicate = (n, c) => n.localName === 'canvas' && c.classes.includes('momo-mascot');

  async mascotBox(): Promise<Box | null> {
    const n = await this.find(this.mascotCanvas);
    return n ? this.box(n) : null;
  }

  /** Wait until the mascot has been placed on-screen (first rAF frame moves it off its -1000 spawn). */
  async waitForMascotOnScreen(timeout = 15000): Promise<Box> {
    const start = Date.now();
    for (;;) {
      const b = await this.mascotBox();
      if (b && b.top >= 0 && b.top < 900 && b.left > -200) return b;
      if (Date.now() - start > timeout) throw new Error('mascot never placed on-screen');
      await this.page.waitForTimeout(120);
    }
  }

  /** Dispatch a trusted click at the center of the first node matching `pred`. */
  async click(pred: NodePredicate, timeout = 8000): Promise<void> {
    const node = await this.waitFor(pred, timeout);
    const b = await this.box(node);
    if (!b) throw new Error('MomoShadow.click: node has no layout box');
    await this.page.mouse.click(b.cx, b.cy);
  }
}

// ── Predicate builders (readable spec assertions) ───────────────────────────
export const byText = (needle: string): NodePredicate => (_n, c) => c.text.includes(needle);
export const byClass = (cls: string): NodePredicate => (_n, c) => c.classes.includes(cls);
export const buttonWithText = (needle: string): NodePredicate => (n, c) =>
  n.localName === 'button' && c.text.includes(needle);
export const byAriaLabelPrefix = (prefix: string): NodePredicate => (_n, c) =>
  (c.attr('aria-label') ?? '').startsWith(prefix);

// ── Launch ───────────────────────────────────────────────────────────────────
export interface MomoHandles {
  context: BrowserContext;
  page: Page;
  sw: Worker;
  extensionId: string;
  cdp: CDPSession;
  shadow: MomoShadow;
  cleanup: () => Promise<void>;
}

async function getServiceWorker(context: BrowserContext): Promise<Worker> {
  const existing = context.serviceWorkers();
  if (existing.length) return existing[0];
  return context.waitForEvent('serviceworker');
}

/** Seed a complete settings object into the SW's chrome.storage.local before the page mounts. */
async function seedSettings(sw: Worker, overrides: Partial<MomoSettings>): Promise<void> {
  const settings: MomoSettings = {
    ...DEFAULT_SETTINGS,
    ...overrides,
    // Never show the first-run coach-mark modal in tests (it focus-traps and would block input).
    onboardingDone: true,
    dataControls: { ...DEFAULT_SETTINGS.dataControls, ...(overrides.dataControls ?? {}) },
  };
  await sw.evaluate(async (s) => {
    await chrome.storage.local.set({ 'momo:settings': s });
    // Guard against a late first-install default-seed clobber (ensureSettings only writes when absent).
    const cur = (await chrome.storage.local.get('momo:settings'))['momo:settings'] as { onboardingDone?: boolean } | undefined;
    if (!cur || cur.onboardingDone !== true) await chrome.storage.local.set({ 'momo:settings': s });
  }, settings);
}

/**
 * Launch a fresh persistent context with the built extension, seed settings, open the demo page,
 * and wait for the mascot to mount inside the closed overlay. Every test gets an isolated context.
 */
export async function launchMomo(overrides: Partial<MomoSettings> = {}): Promise<MomoHandles> {
  const userDataDir = await mkdtemp(join(tmpdir(), 'momo-e2e-'));
  const context = await chromium.launchPersistentContext(userDataDir, {
    // new-headless so the extension loads without a display AND rAF isn't throttled (with the flags).
    headless: false,
    viewport: { width: 1280, height: 800 },
    args: [
      '--headless=new',
      `--disable-extensions-except=${DIST_DIR}`,
      `--load-extension=${DIST_DIR}`,
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
    ],
  });

  const sw = await getServiceWorker(context);
  const extensionId = new URL(sw.url()).host;
  await seedSettings(sw, overrides);

  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('DOM.enable');
  const shadow = new MomoShadow(cdp, page);

  await page.goto(DEMO_URL, { waitUntil: 'load' });
  // Host lives in the page's light DOM (closed shadow inside); its presence proves mount started.
  await page.waitForSelector('[data-momo-overlay]', { timeout: 15000 });
  // Wait for the mascot canvas to actually paint on-screen inside the closed root.
  await shadow.waitFor(shadow.mascotCanvas, 15000);

  const cleanup = async (): Promise<void> => {
    await context.close().catch(() => undefined);
    await rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
  };

  return { context, page, sw, extensionId, cdp, shadow, cleanup };
}

// ── Privacy-mode toggle + proxy request side channel (privacy.spec) ─────────
export async function setPrivacyMode(sw: Worker, on: boolean): Promise<void> {
  await sw.evaluate(async (privacyMode) => {
    const cur = ((await chrome.storage.local.get('momo:settings'))['momo:settings'] ?? {}) as Record<string, unknown>;
    await chrome.storage.local.set({ 'momo:settings': { ...cur, privacyMode } });
  }, on);
}

export interface ProxyCounts {
  chat: number;
  analyze: number;
  summarize: number;
  total: number;
}

export async function resetProxyRequests(): Promise<void> {
  await fetch(RESET_URL, { method: 'POST' });
}

export async function getProxyRequests(): Promise<ProxyCounts> {
  const res = await fetch(REQUESTS_URL);
  return (await res.json()) as ProxyCounts;
}

/**
 * Arm the picker in analyze mode exactly as the real context-menu / popup / shortcut path does:
 * push PICKER_ACTIVATE from the SW to the active tab's content script (SwPush → picker.activate).
 */
export async function activatePicker(sw: Worker): Promise<void> {
  await sw.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((t) => t.url?.includes('/demo-page.html')) ?? tabs[0];
    if (tab?.id !== undefined) {
      await chrome.tabs.sendMessage(tab.id, { type: 'PICKER_ACTIVATE', source: 'popup' });
    }
  });
}

/** Arm the analyze picker and click a page point — the real select flow (hover-highlight → click). */
export async function pickAt(h: Pick<MomoHandles, 'sw' | 'page'>, x: number, y: number): Promise<void> {
  await activatePicker(h.sw);
  await h.page.waitForTimeout(150); // let the full-viewport catcher mount
  await h.page.mouse.move(x, y);
  await h.page.mouse.click(x, y);
}
