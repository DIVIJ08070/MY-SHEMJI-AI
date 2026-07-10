// Playwright global setup — starts the local proxy in MOMO_FAKE_CLAUDE mode on the configured
// port so e2e needs no live site and no `claude` login.
//
// Foundation stub (T2): a no-op that keeps playwright.config.ts loadable. The real
// implementation (spawn `tsx proxy/server.ts` with MOMO_FAKE_CLAUDE=1, wait for /health,
// tear down in teardown) lands with T11 once the proxy (T3) exists.
export default async function globalSetup(): Promise<void> {
  // no-op scaffold
}
