import { defineConfig } from '@playwright/test';
import { fileURLToPath, URL } from 'node:url';

// E2E loads the unpacked extension via a persistent context (see test/support/ext.ts) and
// drives test/fixtures/demo-page.html. `globalSetup` starts the proxy in MOMO_FAKE_CLAUDE
// mode so no live site and no `claude` login are needed. Specs + full setup land with T11.
export default defineConfig({
  testDir: './test/e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  reporter: 'list',
  globalSetup: fileURLToPath(new URL('./test/support/global-setup.ts', import.meta.url)),
  use: {
    headless: true,
    trace: 'on-first-retry',
  },
});
