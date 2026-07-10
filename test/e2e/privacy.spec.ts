// e2e — Privacy Mode (SPEC §12/§13, FR-F5). With Privacy Mode ON the service worker short-circuits
// EVERY AI action (chat / analyze / summarize) BEFORE any fetch, so the proxy sees ZERO requests —
// verified via the fake proxy's request-count side channel (test/support/fake-proxy.ts). Control:
// with Privacy Mode OFF the same analyze reaches the proxy. The mascot roams either way.

import { test, expect } from '@playwright/test';
import {
  launchMomo,
  pickAt,
  byClass,
  byText,
  buttonWithText,
  resetProxyRequests,
  getProxyRequests,
  type MomoHandles,
} from '../support/ext';
import { FAKE_ANALYZE_MARKER } from '../support/fake-proxy';

let h: MomoHandles;

test.afterEach(async () => {
  await h?.cleanup();
});

async function analyzeMetricsTable(): Promise<void> {
  await h.page.evaluate(() => window.scrollTo(0, 0));
  await h.page.locator('#metrics-table').scrollIntoViewIfNeeded();
  const box = await h.page.locator('#metrics-table').boundingBox();
  expect(box).not.toBeNull();
  await pickAt(h, box!.x + box!.width / 2, box!.y + 30);
}

/** Click the (calm, mostly-stationary) mascot until the chat window opens. */
async function openChat(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    const b = await h.shadow.mascotBox();
    if (b) await h.page.mouse.click(b.cx, b.cy);
    if (await h.shadow.find(byClass('momo-chat'))) return;
    await h.page.waitForTimeout(300);
  }
  throw new Error('chat window did not open');
}

test('Privacy Mode ON → chat, analyze and summarize make ZERO proxy requests', async () => {
  h = await launchMomo({ privacyMode: true, roamIntensity: 'calm', reducedMotion: 'off' });
  await h.shadow.waitForMascotOnScreen();
  await resetProxyRequests();

  // ── chat ──
  await openChat();
  await h.shadow.click(byClass('momo-textarea'));
  await h.page.keyboard.type('what is this page about?');
  await h.page.keyboard.press('Enter');
  await h.shadow.waitFor(byText('Privacy mode is on')); // graceful degraded copy, no network
  expect((await getProxyRequests()).total).toBe(0);

  // ── summarize (from the chat's "Summarize this page" chip) ──
  await h.shadow.click(buttonWithText('Summarize this page'));
  await h.page.waitForTimeout(1000);
  expect((await getProxyRequests()).total).toBe(0);

  // ── analyze (picker → select) ──
  await analyzeMetricsTable();
  await h.shadow.waitFor(byText('Privacy mode is on'));
  const counts = await getProxyRequests();
  expect(counts).toMatchObject({ chat: 0, analyze: 0, summarize: 0, total: 0 });

  // Mascot still roams offline — the overlay is still mounted and live.
  await expect(h.page.locator('[data-momo-overlay]')).toHaveCount(1);
});

test('control — Privacy Mode OFF → analyze DOES reach the proxy', async () => {
  h = await launchMomo({ privacyMode: false, reducedMotion: 'off' });
  await h.shadow.waitForMascotOnScreen();
  await resetProxyRequests();

  await analyzeMetricsTable();
  // The insight streams back from the proxy (fake) → done.
  await h.shadow.waitFor(byText(FAKE_ANALYZE_MARKER));

  const counts = await getProxyRequests();
  expect(counts.analyze).toBeGreaterThanOrEqual(1);
});
