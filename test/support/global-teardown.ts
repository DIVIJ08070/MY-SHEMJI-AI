// Playwright global teardown (SPEC §13): reap the fake proxy + fixture server started in
// global-setup so no listener is left bound to 8790/8123 after the run.

export default async function globalTeardown(): Promise<void> {
  const g = globalThis.__momoE2E;
  if (!g) return;
  await Promise.allSettled([g.proxy.close(), g.fixtures.close()]);
  globalThis.__momoE2E = undefined;
}
