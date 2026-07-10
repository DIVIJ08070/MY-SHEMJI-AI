import { defineConfig } from '@playwright/test';
import { fileURLToPath, URL } from 'node:url';

// E2E loads the unpacked extension via a per-test persistent context (see test/support/ext.ts) and
// drives test/fixtures/demo-page.html. `globalSetup` builds dist/ if missing, starts the proxy in
// MOMO_FAKE_CLAUDE mode (deterministic, offline — no live site, no `claude` login) + a static
// fixture server; `globalTeardown` reaps both. Contexts run serially (workers:1) so the one fake
// proxy + its request-count side channel are unambiguous per test.
export default defineConfig({
  testDir: './test/e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  reporter: 'list',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  globalSetup: fileURLToPath(new URL('./test/support/global-setup.ts', import.meta.url)),
  globalTeardown: fileURLToPath(new URL('./test/support/global-teardown.ts', import.meta.url)),
  use: {
    trace: 'on-first-retry',
  },
});
