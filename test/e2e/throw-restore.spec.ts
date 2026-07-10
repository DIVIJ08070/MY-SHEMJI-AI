// e2e — throw → hide → restore + guard (SPEC §9/§13, FR-E1/E2/E4). Analyze the ad block, hit "Throw
// it away": it is HIDDEN (visibility:hidden + marker), never removed from the DOM; a restore chip
// appears and brings it fully back. The never-throw guard refuses the critical fixed nav.

import { test, expect } from '@playwright/test';
import { launchMomo, pickAt, byClass, byText, buttonWithText, byAriaLabelPrefix, type MomoHandles } from '../support/ext';

let h: MomoHandles;

test.beforeEach(async () => {
  h = await launchMomo({ reducedMotion: 'off' });
  await h.shadow.waitForMascotOnScreen();
});

test.afterEach(async () => {
  await h?.cleanup();
});

/** Computed visibility of a page element by id (or 'gone' if it was deleted from the DOM). */
function visibility(page: MomoHandles['page'], id: string): Promise<string> {
  return page.evaluate((elId) => {
    const el = document.getElementById(elId);
    return el ? getComputedStyle(el).visibility : 'gone';
  }, id);
}

async function analyzeThenThrow(id: string, xOffset: number, yOffset: number): Promise<void> {
  await h.page.evaluate(() => window.scrollTo(0, 0));
  await h.page.locator(`#${id}`).scrollIntoViewIfNeeded();
  const box = await h.page.locator(`#${id}`).boundingBox();
  expect(box).not.toBeNull();
  // Click the element's own padding (not a child) so the analyzed/thrown node is the element itself.
  await pickAt(h, box!.x + xOffset, box!.y + yOffset);
  await h.shadow.waitFor(byClass('momo-insight'));
  await h.shadow.click(buttonWithText('Throw it away'));
}

test('throw hides the ad (node kept, not deleted), then the restore chip brings it back', async () => {
  await analyzeThenThrow('ad-banner', 10, 10);

  // Hidden via visibility (grab → hurl → hide is async: it plays after the mascot's grab lands).
  await expect.poll(() => visibility(h.page, 'ad-banner'), { timeout: 10_000 }).toBe('hidden');
  // Never removed from the DOM (page not bricked) + carries the thrown marker.
  await expect(h.page.locator('#ad-banner')).toHaveCount(1);
  expect(
    await h.page.evaluate(() => document.getElementById('ad-banner')?.hasAttribute('data-momo-thrown')),
  ).toBe(true);

  // A restore chip surfaces in the tray.
  await h.shadow.waitFor(byText('Thrown'));

  // Expand the tray pill, then click this item's restore ("Bring back …") chip.
  await h.shadow.click(byClass('momo-tray-pill'));
  await h.shadow.click(byAriaLabelPrefix('Bring back'));

  // Fully restored: visible again, marker cleared.
  await expect.poll(() => visibility(h.page, 'ad-banner'), { timeout: 8000 }).not.toBe('hidden');
  expect(
    await h.page.evaluate(() => document.getElementById('ad-banner')?.hasAttribute('data-momo-thrown')),
  ).toBe(false);
});

test('the guard refuses to throw the critical fixed nav', async () => {
  // Click the nav's empty right area so the picked node is <nav id="site-nav"> itself, not a link.
  const nav = await h.page.locator('#site-nav').boundingBox();
  expect(nav).not.toBeNull();
  await pickAt(h, nav!.x + nav!.width - 40, nav!.y + nav!.height / 2);
  await h.shadow.waitFor(byClass('momo-insight'));
  await h.shadow.click(buttonWithText('Throw it away'));

  // The guard (fixed + nav + full-width + top) blocks it: the nav stays visible and unmarked.
  await h.page.waitForTimeout(1500);
  expect(await visibility(h.page, 'site-nav')).not.toBe('hidden');
  expect(
    await h.page.evaluate(() => document.getElementById('site-nav')?.hasAttribute('data-momo-thrown')),
  ).toBe(false);
});
