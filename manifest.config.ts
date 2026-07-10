import { defineManifest } from '@crxjs/vite-plugin';

// MV3 manifest — single source of truth (SPEC §4). @crxjs emits `dist/manifest.json`
// with rewritten paths. Least-privilege permissions; loopback-only host permission
// (the SW's fetch to the local proxy is the ONLY network egress); no remote code.
//
// NOTE: `key` (pinned public key → stable extension id, for the proxy CORS allowlist in
// SPEC §6) is intentionally omitted while unpacked/dev — in that mode the proxy allows any
// `chrome-extension://` origin on loopback (SPEC §6 CORS). The key is pinned before a CWS
// build so the proxy can lock `MOMO_ALLOWED_ORIGIN` to Momo's exact origin.
export default defineManifest({
  manifest_version: 3,
  name: 'Momo — AI Shimeji',
  version: '0.1.0',
  minimum_chrome_version: '110',
  description:
    'An AI mascot that roams your page, chats, explains elements, and throws away the junk.',
  action: {
    default_popup: 'extension/popup/index.html',
    default_icon: {
      '16': 'extension/icons/icon-16.png',
      '32': 'extension/icons/icon-32.png',
    },
  },
  background: {
    service_worker: 'extension/background/service-worker.ts',
    type: 'module',
  },
  content_scripts: [
    {
      matches: ['http://*/*', 'https://*/*'],
      exclude_matches: [
        '*://chromewebstore.google.com/*',
        '*://chrome.google.com/webstore/*',
      ],
      js: ['extension/content/index.ts'],
      run_at: 'document_idle',
      all_frames: false,
    },
  ],
  permissions: ['activeTab', 'scripting', 'storage', 'contextMenus'],
  host_permissions: ['http://127.0.0.1/*', 'http://localhost/*'],
  web_accessible_resources: [
    {
      // Emit + expose pack DATA only (index registry, each pack's manifest + numbered PNG
      // frames), so @crxjs recurses into `characters/<id>/` while build-time tooling like
      // `generate.mjs` never ships. Generic globs keep the drop-in rule (new pack = folder +
      // one line in index.json, zero code change — SPEC §7).
      resources: ['characters/*.json', 'characters/*/character.json', 'characters/*/frames/*'],
      matches: ['http://*/*', 'https://*/*'],
    },
  ],
  commands: {
    'toggle-picker': {
      suggested_key: { default: 'Ctrl+Shift+Y', mac: 'Command+Shift+Y' },
      description: 'Ask Momo about an element',
    },
    'toggle-momo': {
      suggested_key: { default: 'Ctrl+Shift+U', mac: 'Command+Shift+U' },
      description: 'Toggle Momo on this site',
    },
  },
  icons: {
    '16': 'extension/icons/icon-16.png',
    '48': 'extension/icons/icon-48.png',
    '128': 'extension/icons/icon-128.png',
  },
});
