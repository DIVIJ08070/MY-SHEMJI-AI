// e2e — mascot engine on the demo page (SPEC §8/§13, FR-A1/A3/A7). Proves the extension loads, the
// mascot mounts inside the CLOSED Shadow-DOM overlay, roams (single rAF loop actually runs under the
// non-throttled headless flags), drag→drop works, and the overlay never blocks the host page
// (clicks / scroll / text selection all pass through).

import { test, expect } from '@playwright/test';
import { launchMomo, type MomoHandles } from '../support/ext';

let h: MomoHandles;

test.beforeAll(async () => {
  // Chaotic roam + motion on so the walk state is exercised and the loop is visibly busy.
  h = await launchMomo({ roamIntensity: 'chaotic', reducedMotion: 'off' });
  await h.shadow.waitForMascotOnScreen();
});

test.afterAll(async () => {
  await h?.cleanup();
});

test('extension loads and the mascot mounts in the closed shadow overlay', async () => {
  // The overlay host lives in the page's light DOM; its closed shadow root is unreachable from
  // page JS (proves the isolation contract), so we confirm the canvas via the pierced tree.
  await expect(h.page.locator('[data-momo-overlay]')).toHaveCount(1);
  const shadowReach = await h.page.evaluate(
    () => (document.querySelector('[data-momo-overlay]') as HTMLElement | null)?.shadowRoot,
  );
  expect(shadowReach).toBeNull(); // closed → page cannot reach in

  const canvas = await h.shadow.find(h.shadow.mascotCanvas);
  expect(canvas).not.toBeNull();
  const box = await h.shadow.mascotBox();
  expect(box).not.toBeNull();
  // On-screen (not the initial off-screen -1000 transform).
  expect(box!.top).toBeGreaterThanOrEqual(0);
  expect(box!.top).toBeLessThan(800);
});

test('mascot roams (the rAF loop moves it under non-throttled headless)', async () => {
  const first = await h.shadow.mascotBox();
  expect(first).not.toBeNull();
  let maxDelta = 0;
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline && maxDelta <= 10) {
    const b = await h.shadow.mascotBox();
    if (b) maxDelta = Math.max(maxDelta, Math.abs(b.left - first!.left));
    await h.page.waitForTimeout(200);
  }
  // A stationary (throttled/frozen) mascot never moves; a roaming one walks well past 10px.
  expect(maxDelta).toBeGreaterThan(10);
});

test('drag → drop: the mascot follows the pointer, then falls and settles', async () => {
  const before = await h.shadow.mascotBox();
  expect(before).not.toBeNull();

  // Press on the sprite, drag straight up (crossing the drag threshold), pause so the release
  // velocity is ~0 → a gentle drop (fall), not a throw.
  await h.page.mouse.move(before!.cx, before!.cy);
  await h.page.mouse.down();
  const targetY = Math.max(before!.cy - 300, 60);
  for (let i = 1; i <= 12; i++) {
    await h.page.mouse.move(before!.cx, before!.cy + ((targetY - before!.cy) * i) / 12);
  }
  await h.page.waitForTimeout(150);
  const during = await h.shadow.mascotBox();
  expect(during).not.toBeNull();
  expect(during!.cy).toBeLessThan(before!.cy - 100); // it followed the pointer upward

  await h.page.mouse.up();

  // It should fall back down and settle near the floor.
  let landed = false;
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && !landed) {
    const b = await h.shadow.mascotBox();
    if (b && b.cy > during!.cy + 150) landed = true;
    await h.page.waitForTimeout(150);
  }
  expect(landed).toBe(true);
  // Still mounted (never broke the page / itself).
  await expect(h.page.locator('[data-momo-overlay]')).toHaveCount(1);
});

test('non-interference: page clicks, scroll and text selection are not blocked', async () => {
  // (1) A click on a page element under the overlay still reaches the page.
  await h.page.evaluate(() => {
    (window as unknown as { __momoClicks: number }).__momoClicks = 0;
    document
      .getElementById('overview')
      ?.addEventListener('click', () => ((window as unknown as { __momoClicks: number }).__momoClicks += 1));
  });
  const h1 = await h.page.locator('#overview').boundingBox();
  expect(h1).not.toBeNull();
  await h.page.mouse.click(h1!.x + h1!.width / 2, h1!.y + h1!.height / 2);
  expect(await h.page.evaluate(() => (window as unknown as { __momoClicks: number }).__momoClicks)).toBe(1);

  // (2) Text selection works through the overlay (drag-select across the lede paragraph).
  await h.page.evaluate(() => window.getSelection()?.removeAllRanges());
  const lede = await h.page.locator('p.lede').boundingBox();
  expect(lede).not.toBeNull();
  const y = lede!.y + lede!.height / 2;
  await h.page.mouse.move(lede!.x + 12, y);
  await h.page.mouse.down();
  await h.page.mouse.move(lede!.x + lede!.width * 0.7, y, { steps: 10 });
  await h.page.mouse.up();
  const selection = await h.page.evaluate(() => window.getSelection()?.toString() ?? '');
  expect(selection.trim().length).toBeGreaterThan(3);

  // (3) Wheel scroll reaches the page (the fixed overlay is pointer-events:none).
  await h.page.evaluate(() => window.scrollTo(0, 0));
  const y0 = await h.page.evaluate(() => window.scrollY);
  await h.page.mouse.move(640, 400);
  await h.page.mouse.wheel(0, 800);
  await expect.poll(() => h.page.evaluate(() => window.scrollY)).toBeGreaterThan(y0);
});
