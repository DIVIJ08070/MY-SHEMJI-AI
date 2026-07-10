// extension/background/service-worker.ts
// Momo MV3 service worker — the extension's control plane (SPEC §4/§5/§9/§11):
//   • message router  — every one-shot §5 CsRequest (settings / sites / quota / characters /
//     chat-history / removals), zod-validated at the boundary, → the keyed SwResponse.
//   • AI streaming    — long-lived Ports ("ai:<id>"): validate → privacy short-circuit → quota
//     check → proxy SSE relay (AI_DELTA…) → decrement ONCE → AI_QUOTA → AI_DONE. Privacy mode and
//     out-of-quota short-circuit BEFORE any fetch; a failed/aborted call never decrements.
//   • storage owner   — chrome.storage.local (settings/sites/quota/removals/activeChar) +
//     chrome.storage.session per-tab chat memory, evicted on tab close.
//   • context menu + keyboard commands + live SwPush sync to content scripts.
// Everything durable lives in chrome.storage, so an SW teardown/restart loses nothing.

import {
  CsRequestSchema,
  AiStreamRequestSchema,
  type CsRequest,
  type SwResponse,
  type SwPush,
  type AiStreamRequest,
  type AiStreamEvent,
  type ChatTurn,
  isAiPortName,
} from '@shared/messages';
import {
  CharacterManifestSchema,
  CharacterIndexSchema,
  type CharacterManifest,
} from '@shared/sprite';
import { buildPersona } from '@shared/persona';
import {
  getSettings,
  setSettings,
  ensureSettings,
  getSites,
  getRemovals,
  addRemoval,
  removeRemoval,
  clearRemovals,
  getChatMemory,
  appendChatTurns,
  clearChatMemory,
} from './store';
import { effectiveEnabled, isSiteEnabled, setSiteEnabled } from './sites';
import { checkQuota, decrementQuota } from './quota';
import { streamAi, ProxyClientError, type ProxyRoute } from './proxy-client';
import { registerContextMenu, handleContextMenuClick } from './context-menu';

console.debug('[momo] service worker loaded');

// ── SwPush helpers (SW → content script) ───────────────────────────────────
async function pushToTab(tabId: number, msg: SwPush): Promise<void> {
  try {
    await chrome.tabs.sendMessage(tabId, msg);
  } catch {
    /* tab has no content script / restricted page */
  }
}

async function broadcast(msg: SwPush, filter?: (tab: chrome.tabs.Tab) => boolean): Promise<void> {
  try {
    const tabs = await chrome.tabs.query({});
    await Promise.all(
      tabs.map((t) => (t.id !== undefined && (!filter || filter(t)) ? pushToTab(t.id, msg) : undefined)),
    );
  } catch {
    /* tabs API unavailable */
  }
}

function tabMatchesOrigin(origin: string): (tab: chrome.tabs.Tab) => boolean {
  return (tab) => {
    if (!tab.url) return false;
    try {
      return new URL(tab.url).origin === origin;
    } catch {
      return false;
    }
  };
}

// ── Character-pack resolution (reads in-bundle DATA via web_accessible_resources) ──
async function loadCharacterIndex(): Promise<string[]> {
  try {
    const res = await fetch(chrome.runtime.getURL('characters/index.json'));
    const parsed = CharacterIndexSchema.safeParse(await res.json());
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

async function loadManifest(id: string): Promise<CharacterManifest | null> {
  try {
    const res = await fetch(chrome.runtime.getURL(`characters/${id}/character.json`));
    const parsed = CharacterManifestSchema.safeParse(await res.json());
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function frameUrl(id: string, dir: string, n: number): string {
  return chrome.runtime.getURL(`characters/${id}/${dir}/${String(n).padStart(4, '0')}.png`);
}

function allFrameUrls(id: string, manifest: CharacterManifest): string[] {
  const urls: string[] = [];
  for (let i = 1; i <= manifest.frameCount; i++) urls.push(frameUrl(id, manifest.frameDir, i));
  return urls;
}

// ── One-shot request router (§5) ───────────────────────────────────────────
export async function handleCsRequest(req: CsRequest): Promise<SwResponse> {
  switch (req.type) {
    case 'SETTINGS_GET':
      return { ok: true, type: 'SETTINGS', settings: await getSettings() };

    case 'SETTINGS_SET': {
      const settings = await setSettings(req.patch);
      void broadcast({ type: 'SETTINGS_CHANGED', settings });
      return { ok: true, type: 'SETTINGS', settings };
    }

    case 'SITE_STATE_GET':
      return {
        ok: true,
        type: 'SITE_STATE',
        origin: req.origin,
        enabled: await isSiteEnabled(req.origin),
      };

    case 'SITE_STATE_SET': {
      await setSiteEnabled(req.origin, req.enabled);
      void broadcast({ type: 'SITE_TOGGLED', enabled: req.enabled }, tabMatchesOrigin(req.origin));
      return { ok: true, type: 'SITE_STATE', origin: req.origin, enabled: req.enabled };
    }

    case 'QUOTA_GET':
    case 'QUOTA_CHECK': {
      const q = await checkQuota();
      return { ok: true, type: 'QUOTA', used: q.used, limit: q.limit, remaining: q.remaining, resetsAt: q.resetsAt };
    }

    case 'CHARACTER_GET': {
      const id = (await getSettings()).characterId;
      const manifest = await loadManifest(id);
      if (!manifest) {
        return { ok: false, error: { code: 'INTERNAL', message: `Character "${id}" failed to load.` } };
      }
      return { ok: true, type: 'CHARACTER', manifest, frameUrls: allFrameUrls(id, manifest) };
    }

    case 'CHARACTER_LIST': {
      const ids = await loadCharacterIndex();
      const characters = [];
      for (const id of ids) {
        const manifest = await loadManifest(id);
        if (manifest) {
          characters.push({ id, name: manifest.name, previewFrameUrl: frameUrl(id, manifest.frameDir, 1) });
        }
      }
      return { ok: true, type: 'CHARACTER_LIST', characters };
    }

    case 'CHARACTER_SET': {
      const ids = await loadCharacterIndex();
      if (!ids.includes(req.id)) {
        return { ok: false, error: { code: 'BAD_REQUEST', message: `Unknown character "${req.id}".` } };
      }
      const settings = await setSettings({ characterId: req.id });
      void broadcast({ type: 'SETTINGS_CHANGED', settings });
      return { ok: true, type: 'OK' };
    }

    case 'CHAT_HISTORY_GET':
      return { ok: true, type: 'CHAT_HISTORY', messages: await getChatMemory(req.tabId) };

    case 'CHAT_HISTORY_CLEAR':
      await clearChatMemory(req.tabId);
      return { ok: true, type: 'OK' };

    case 'REMOVALS_GET':
      return { ok: true, type: 'REMOVALS', rules: await getRemovals(req.origin) };

    case 'REMOVAL_ADD':
      return { ok: true, type: 'REMOVALS', rules: await addRemoval(req.origin, req.selector) };

    case 'REMOVAL_REMOVE':
      return { ok: true, type: 'REMOVALS', rules: await removeRemoval(req.origin, req.selector) };

    case 'REMOVALS_CLEAR':
      await clearRemovals(req.origin);
      return { ok: true, type: 'REMOVALS', rules: [] };

    default: {
      // Exhaustiveness guard — a new CsRequest variant must be handled above.
      const _never: never = req;
      return { ok: false, error: { code: 'BAD_REQUEST', message: `Unhandled request: ${String((_never as { type?: string }).type)}` } };
    }
  }
}

// ── AI streaming over a Port (§5 "load-bearing sequence") ──────────────────
function post(port: chrome.runtime.Port, event: AiStreamEvent): void {
  try {
    port.postMessage(event);
  } catch {
    /* port already disconnected */
  }
}

const ROUTE_OF: Record<AiStreamRequest['type'], ProxyRoute> = {
  AI_CHAT: 'chat',
  AI_ANALYZE: 'analyze',
  AI_SUMMARIZE: 'summarize',
};

/** Build the exact proxy body per route, honoring per-tab history + data-control redaction. */
async function buildProxyBody(
  req: AiStreamRequest,
  persona: string,
  history: ChatTurn[],
): Promise<Record<string, unknown>> {
  const settings = await getSettings();
  const pageContext = { ...req.pageContext };
  if (!settings.dataControls.allowPageText) pageContext.contentText = '';
  if (!settings.dataControls.allowSelection) delete pageContext.selectedText;

  if (req.type === 'AI_CHAT') {
    const messages = [
      ...history.map((t) => ({ role: t.role, content: t.content })),
      { role: 'user' as const, content: req.prompt },
    ];
    return { messages, pageContext, persona, stream: true };
  }
  if (req.type === 'AI_ANALYZE') {
    return { element: req.element, pageContext, persona, stream: true };
  }
  return { pageContext, persona, stream: true };
}

/** Chat turns to append to per-tab memory after a successful call (pre-seeds "Tell me more"). */
function memoryTurns(req: AiStreamRequest, reply: string): ChatTurn[] {
  const ts = Date.now();
  if (req.type === 'AI_CHAT') {
    return [
      { role: 'user', content: req.prompt, ts },
      { role: 'assistant', content: reply, ts: ts + 1 },
    ];
  }
  if (req.type === 'AI_ANALYZE') {
    const label = req.element.headingContext || req.element.kind;
    return [
      { role: 'user', content: `Explain this ${label}.`, ts },
      { role: 'assistant', content: reply, ts: ts + 1 },
    ];
  }
  return [
    { role: 'user', content: 'Summarize this page.', ts },
    { role: 'assistant', content: reply, ts: ts + 1 },
  ];
}

async function runAiStream(
  port: chrome.runtime.Port,
  rawMsg: unknown,
  signal: AbortSignal,
): Promise<void> {
  const parsed = AiStreamRequestSchema.safeParse(rawMsg);
  if (!parsed.success) {
    post(port, { type: 'AI_ERROR', code: 'BAD_REQUEST', message: 'Invalid AI request.' });
    port.disconnect();
    return;
  }
  const req = parsed.data;
  const settings = await getSettings();

  // (1) Privacy mode → refuse BEFORE any fetch (zero network — SPEC §12 / FR-F5).
  if (settings.privacyMode) {
    post(port, { type: 'AI_ERROR', code: 'PRIVACY_MODE', message: 'Privacy mode is on — AI is disabled.' });
    port.disconnect();
    return;
  }

  // (2) Quota check (peek) → refuse BEFORE any fetch when exhausted.
  const quota = await checkQuota();
  if (quota.remaining <= 0) {
    post(port, { type: 'AI_ERROR', code: 'QUOTA_EXCEEDED', message: 'Daily AI limit reached.' });
    port.disconnect();
    return;
  }

  const persona = buildPersona(req.persona, settings.personaTone);
  const history = req.type === 'AI_CHAT' ? await getChatMemory(req.tabId) : [];
  const body = await buildProxyBody(req, persona, history);
  const route = ROUTE_OF[req.type];

  try {
    // (3) Stream from the proxy; relay each delta.
    const result = await streamAi(route, body, settings.proxyPort, (text) => {
      if (!signal.aborted) post(port, { type: 'AI_DELTA', text });
    }, signal);

    if (signal.aborted) return; // client Port closed mid-stream — no decrement, no posting

    // (4) Terminal: decrement EXACTLY once → AI_QUOTA → AI_DONE.
    const q = await decrementQuota();
    post(port, { type: 'AI_QUOTA', used: q.used, remaining: q.remaining });
    post(port, { type: 'AI_DONE', reply: result.reply, verdict: result.verdict });

    // Append to per-tab memory so "Tell me more" opens chat pre-seeded (SPEC §5.4).
    await appendChatTurns(req.tabId, memoryTurns(req, result.reply));
  } catch (e) {
    if (signal.aborted) return; // aborted → stay silent, port is gone
    if (e instanceof ProxyClientError) {
      post(port, { type: 'AI_ERROR', code: e.code, message: e.message });
    } else {
      post(port, { type: 'AI_ERROR', code: 'INTERNAL', message: 'Unexpected AI error.' });
    }
  } finally {
    port.disconnect();
  }
}

// ── Keyboard commands (§4 commands → §5 pushes) ────────────────────────────
async function handleCommand(command: string): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined || !tab.url) return;
  let origin: string;
  try {
    origin = new URL(tab.url).origin;
  } catch {
    return;
  }
  if (command === 'toggle-picker') {
    await pushToTab(tab.id, { type: 'PICKER_ACTIVATE', source: 'command' });
  } else if (command === 'toggle-momo') {
    const settings = await getSettings();
    const sites = await getSites();
    const enabled = effectiveEnabled(settings, sites, origin);
    await setSiteEnabled(origin, !enabled);
    await pushToTab(tab.id, { type: 'SITE_TOGGLED', enabled: !enabled });
  }
}

// ── Listener registration ──────────────────────────────────────────────────
chrome.runtime.onInstalled.addListener(() => {
  void ensureSettings();
  registerContextMenu();
});

chrome.runtime.onStartup.addListener(() => {
  registerContextMenu();
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const parsed = CsRequestSchema.safeParse(msg);
  if (!parsed.success) {
    sendResponse({ ok: false, error: { code: 'BAD_REQUEST', message: 'Unrecognized message.' } });
    return false;
  }
  handleCsRequest(parsed.data)
    .then(sendResponse)
    .catch((e: unknown) =>
      sendResponse({
        ok: false,
        error: { code: 'INTERNAL', message: e instanceof Error ? e.message : 'Internal error.' },
      }),
    );
  return true; // async sendResponse
});

chrome.runtime.onConnect.addListener((port) => {
  if (!isAiPortName(port.name)) return;
  const controller = new AbortController();
  let started = false;
  port.onMessage.addListener((msg) => {
    if (started) return; // first message is the request; ignore any extras
    started = true;
    void runAiStream(port, msg, controller.signal);
  });
  port.onDisconnect.addListener(() => controller.abort());
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void clearChatMemory(tabId);
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  void handleContextMenuClick(info, tab);
});

chrome.commands.onCommand.addListener((command) => {
  void handleCommand(command);
});

// Exported for verification/tests; the SW itself runs entirely via the listeners above.
export { runAiStream };
