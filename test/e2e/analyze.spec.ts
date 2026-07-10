// e2e — Explain This / analyze flow (SPEC §9/§13, FR-D1/D2/D5). Arm the picker, select a demo
// element, watch the mascot leap onto it and sit, the insight stream in from the fake proxy, and the
// three verdict actions (Keep it / Throw it away / Tell me more) appear. Then "Tell me more" opens
// the chat pre-seeded with that insight.

import { test, expect } from '@playwright/test';
import { launchMomo, pickAt, byClass, byText, buttonWithText, type MomoHandles } from '../support/ext';
import { FAKE_ANALYZE_MARKER } from '../support/fake-proxy';

let h: MomoHandles;

test.beforeAll(async () => {
  h = await launchMomo({ reducedMotion: 'off' });
  await h.shadow.waitForMascotOnScreen();
});

test.afterAll(async () => {
  await h?.cleanup();
});

async function analyzeMetricsTable(): Promise<void> {
  await h.page.locator('#metrics-table').scrollIntoViewIfNeeded();
  const box = await h.page.locator('#metrics-table').boundingBox();
  expect(box).not.toBeNull();
  await pickAt(h, box!.x + box!.width / 2, box!.y + 30);
}

test('picker → select → mascot sits → insight + 3 verdict actions', async () => {
  const floor = await h.shadow.mascotBox();
  expect(floor).not.toBeNull();

  await analyzeMetricsTable();

  // Insight bubble appears with the streamed (fake) insight text.
  await h.shadow.waitFor(byClass('momo-insight'));
  await h.shadow.waitFor(byText(FAKE_ANALYZE_MARKER));

  // The three verdict actions are all present (SPEC §9 / FR-D5).
  expect(await h.shadow.find(buttonWithText('Keep it'))).not.toBeNull();
  expect(await h.shadow.find(buttonWithText('Throw it away'))).not.toBeNull();
  expect(await h.shadow.find(buttonWithText('Tell me more'))).not.toBeNull();

  // The mascot leapt off the floor and sat on the element (well above its resting floor position).
  let satUp = false;
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline && !satUp) {
    const b = await h.shadow.mascotBox();
    if (b && b.cy < floor!.cy - 80) satUp = true;
    await h.page.waitForTimeout(150);
  }
  expect(satUp).toBe(true);
});

test('“Tell me more” opens the chat pre-seeded with the insight', async () => {
  await analyzeMetricsTable();
  await h.shadow.waitFor(buttonWithText('Tell me more'));
  await h.shadow.click(buttonWithText('Tell me more'));

  // Chat window opens, seeded with the element context + the analyze insight (FR-D5).
  await h.shadow.waitFor(byClass('momo-chat'));
  await h.shadow.waitFor(byText(FAKE_ANALYZE_MARKER));
  expect(await h.shadow.find(byText('About this'))).not.toBeNull(); // the seed's quote label
});
