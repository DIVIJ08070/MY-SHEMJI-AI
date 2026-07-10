// Playwright global setup (SPEC §13). Runs once in the runner process before any spec:
//   1. Ensures the extension is built (`dist/`) — a clean checkout has no dist (it is gitignored),
//      so `npm run test:e2e` is self-sufficient from a fresh checkout.
//   2. Starts the instrumented fake proxy on 127.0.0.1:8790 in MOMO_FAKE_CLAUDE-equivalent mode
//      (deterministic canned SSE, no `claude`, no login) + a request-log side channel.
//   3. Starts a static server for test/fixtures so the demo page is served over http (content
//      scripts don't match file://).
// Both servers live in this runner process for the whole run; the specs (separate worker processes)
// reach them over loopback. Handles are stashed on globalThis and closed in global-teardown.

import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startFakeProxy, type FakeProxyHandle } from './fake-proxy';
import { startFixtureServer, type FixtureServerHandle } from './fixture-server';

export interface MomoE2EGlobals {
  proxy: FakeProxyHandle;
  fixtures: FixtureServerHandle;
}

declare global {
  var __momoE2E: MomoE2EGlobals | undefined;
}

export default async function globalSetup(): Promise<void> {
  const distManifest = fileURLToPath(new URL('../../dist/manifest.json', import.meta.url));
  if (!existsSync(distManifest)) {
    // Build the unpacked extension so the persistent context can --load-extension dist/.
    // (Freshness in dev: run `npm run build` yourself; this only kicks in on a clean checkout.)
    process.stdout.write('[momo-e2e] dist/ missing — running `npm run build`…\n');
    execSync('npm run build', { stdio: 'inherit' });
  }

  const proxy = await startFakeProxy();
  const fixtures = await startFixtureServer();
  globalThis.__momoE2E = { proxy, fixtures };
  process.stdout.write(
    `[momo-e2e] fake proxy on :${proxy.port} · fixtures on ${fixtures.url}\n`,
  );
}
