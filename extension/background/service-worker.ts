// Momo service worker (MV3) — message router + storage owner + quota bookkeeper +
// context-menu registrar + the SOLE proxy client (all AI network egress).
//
// Foundation stub (T2): keeps the MV3 bundle building. The full router, storage, quota,
// streaming ports, and proxy client land in T5. Everything persistent lives in
// chrome.storage so an SW teardown/restart loses nothing.
import { PROXY_PORT } from '@shared/constants';

console.debug('[momo] service worker loaded (foundation stub) — proxy default port', PROXY_PORT);

export {};
