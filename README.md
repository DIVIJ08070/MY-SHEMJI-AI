# Momo — AI Shimeji Browser Extension

Momo is a Manifest V3 (Chrome 110+/Edge/Brave) browser **pet** — a "shimeji" mascot that
lives on the page you're reading. It roams, sits, sleeps, climbs, can be dragged around and
thrown, and on top of that classic shimeji engine it layers **three AI superpowers**, all
served by a **local Node proxy that shells to the `claude` CLI** (no API keys, no cloud):

1. **Chat** — single-click the mascot to open a bubble; it answers with page-aware context
   in a short, playful persona.
2. **Analyze ("Explain This")** — point Momo at any element (chart, table, paragraph,
   product); it leaps onto it, shows an "Analyzing…" pose, and explains it in plain language
   with a **Keep / Throw it away / Tell me more** verdict.
3. **Throw** — grab a disliked element, shake it, and hurl it off-screen (ad-block with
   personality). Throw *hides* (never deletes) the element, and a restore tray brings it
   back — the page is never bricked.

The default character is **Momo, an original peach-cat** whose 46 sprite frames are drawn
parametrically and committed to the repo (no third-party or copyrighted art — see
[Copyright, licensing & takedown](#copyright-art-licensing--takedown-fr-b6)).

> **This repository is the deliverable app.** Coordination artifacts (spec, task board,
> design spec, QA evidence) live in the framework repo under `features/momo-shimeji/`.

---

## How it fits together (one paragraph)

TypeScript + Vite + `@crxjs/vite-plugin` build the MV3 bundle into `dist/`. The
**service worker** is the *sole* network egress and talks only to a **local Node proxy** on
`http://127.0.0.1:8790` that shells to the `claude` CLI with a hardened, key-stripped
invocation. Injected UI (chat, analyze, restore tray, onboarding) is Preact rendered inside a
**closed Shadow-DOM overlay**; the mascot hot path is framework-free vanilla TS on a single
`requestAnimationFrame` loop (CSS-transform movement only). Shared message/proxy/storage/
sprite contracts live in [`shared/`](shared/) and are imported by both the extension and the
proxy, so the three boundaries can't drift. Sprite packs are **data** (PNG + JSON), never
code. See `features/momo-shimeji/SPEC.md` for the full design and [`docs/API.md`](docs/API.md)
for the proxy + messaging contracts.

---

## Prerequisites

- **Node ≥ 20**
- **Chrome / Edge / Brave 110+** (desktop)
- For **real AI**: the **`claude` CLI** installed and **logged in** (Claude Code). The proxy
  spawns `claude` locally and reads its existing login — there is **no API key** anywhere.
- For **offline / demo / test** (no CLI, no login): set **`MOMO_FAKE_CLAUDE=1`** when you
  start the proxy. It returns deterministic canned replies without spawning `claude`.

---

## Install / build / run

Run everything from the repo root.

```bash
# 1. install dependencies
npm install

# 2. build the extension → dist/
npm run build

# 3. start the local AI proxy (loopback only, port 8790, shells to the `claude` CLI)
npm run proxy
#    → Momo proxy listening on http://127.0.0.1:8790 (fake=false)
#
#    No login / offline demo (canned deterministic replies, no `claude` spawn):
MOMO_FAKE_CLAUDE=1 npm run proxy
```

Then **load the unpacked extension**:

4. Open `chrome://extensions` (or `edge://extensions`).
5. Turn **Developer mode** ON (top-right).
6. Click **Load unpacked** and select the **`dist/`** folder.
7. Momo now appears on any `http`/`https` page. Click its toolbar icon for the popup.

**Try it on the bundled demo page.** Content scripts inject only on `http`/`https` URLs (not
`file://`), so serve the fixtures over a local static server and open the printed URL:

```bash
npx serve test/fixtures      # then open http://localhost:3000/demo-page.html (or the URL it prints)
```

`test/fixtures/demo-page.html` contains headings, a data table, an SVG chart, a chart image
with no readable data (exercises the vision stub), a fixed nav (exercises the throw guard),
and an ad-like `<div>` — everything you need to exercise chat, analyze, and throw.

**Dev with HMR** (reloads content/popup on save):

```bash
npm run dev
```

**Regenerate Momo's sprites** (optional — the 46 PNG frames are committed, so this is only
needed if you change the generator):

```bash
npm run gen:momo             # draws characters/momo/frames/0001.png … 0046.png (deterministic)
```

---

## The popup / settings tour

Click the Momo toolbar icon to open the popup (a fixed 360px page). It exposes:

- **Global on/off** — master switch for Momo everywhere.
- **Per-site allow/block** — toggle Momo for the current tab's origin (overrides the global
  setting for that site). Disabled with a note on pages Momo can't run on (e.g. the Chrome
  Web Store, `chrome://` pages).
- **Character gallery / switcher** — grid of installed packs enumerated from
  `characters/index.json`, with an animated walk preview; select one to switch.
- **Settings** — size (S/M/L), mascot count (1–3), roam intensity (calm/normal/chaotic),
  sounds on/off, persona tone (playful/dry/cheerful), **data controls** (allow page text /
  allow selected text), and a reduced-motion override (auto/on/off).
- **AI quota meter** — a progress bar showing `used / limit` and the reset time. The **daily
  limit is editable** (default **30/day**, device-scoped, resets at local midnight). No
  accounts, no billing — the quota is entirely local.
- **Restore-all** — brings back every element thrown on the current site and clears its
  persistent removal rules.
- **Privacy-mode switch** — one prominent toggle; see [Privacy model](#privacy-model) below.
- **Proxy status** — polls the proxy's `GET /health`: **green** "Connected" (proxy up +
  `claude` available), **amber** "No AI" (proxy up, `claude` unavailable), **red** "Offline"
  (proxy unreachable). Includes the port field and a Test button.

On first run, an **onboarding coach-mark tour** teaches the three superpowers
(chat → analyze → throw); it is skippable and shown once.

**Keyboard shortcuts** (default; editable at `chrome://extensions/shortcuts`):

| Shortcut | Action |
|---|---|
| `Ctrl+Shift+Y` (`⌘+Shift+Y` on macOS) | Ask Momo about an element (activate the picker) |
| `Ctrl+Shift+U` (`⌘+Shift+U` on macOS) | Toggle Momo on this site |

You can also right-click any element → **"Ask Momo about this"** to start an analyze.

---

## Adding a new character pack (drop-in rule)

A character pack is **data only** — no code change, no rebuild logic:

1. Create `characters/<id>/` with a `character.json` ([manifest schema](docs/API.md#3-character-manifest-schema))
   and a `frames/` folder of zero-padded PNGs (`0001.png`, `0002.png`, …).
2. Add the pack id to `characters/index.json`:

   ```json
   ["momo", "<id>"]
   ```

The loader and the popup gallery enumerate `index.json`, so the pack appears automatically.
A pack must supply the **classic** actions (`stand`, `walk`, `climb`, `sit`, `fall`, `drag`,
`grab`, `throw`, `sleep`); the four **AI poses** (`thinking`, `analyzing`, `talking`,
`celebrating`) are optional and **fall back** to the nearest classic pose when absent, so
classic-only packs load unchanged.

---

## Privacy model

- **Explicit-action egress only.** Page content leaves the browser on **exactly three user
  actions**: sending a chat message, confirming an analyze on a picked element, or tapping
  Summarize. Never on page load, never continuously. The **data controls** in Settings can
  further forbid sending page text or your current selection.
- **Privacy Mode** (popup switch) kills **all** network activity: the service worker refuses
  every AI call before any fetch, so DevTools shows **zero requests** to the proxy. The
  mascot keeps roaming — only the AI features go quiet.
- **Loopback-only backend.** The proxy binds `127.0.0.1` only; the extension's *only* host
  permission is `http://127.0.0.1/*` (+ `localhost`). CORS is locked to the extension's
  origin. There are no remote hosts, no analytics, no third-party network, and no
  browsing-history collection.
- **No accounts, local quota.** The daily AI quota is stored on-device and editable; nothing
  is synced to a server.
- **Per-tab chat memory** lives in `chrome.storage.session` (in-memory, never written to
  disk, never leaves the device) and is evicted when the tab closes.
- **Untrusted page text** is sanitized and nonce-fenced before it ever reaches `claude`, and
  the CLI is spawned with `ANTHROPIC_API_KEY` (and every other secret) stripped from its
  environment, in `plan` mode with all tools disallowed.

---

## Configuration

Copy `.env.example` → `.env` and adjust as needed. The proxy reads these; **never** put an
API key here — Momo's only AI backend is the local `claude` CLI.

| Variable | Meaning | Default |
|---|---|---|
| `MOMO_PROXY_PORT` | Port the proxy binds on (loopback only). If you change it, also set the port in the popup's proxy-status row so the extension talks to the right port. | `8790` |
| `MOMO_MODEL` | Model id passed to `claude --model`. Empty ⇒ the CLI default (a fast/low-cost model such as `claude-3-5-haiku-latest` is recommended). | *(empty)* |
| `MOMO_ALLOWED_ORIGIN` | CORS allowlist — the extension's `chrome-extension://<id>` origin. Empty ⇒ the proxy allows any `chrome-extension://` origin (dev), but **never** a web origin. | *(empty)* |
| `MOMO_FAKE_CLAUDE` | Set to `1` (or `true`) to return canned deterministic responses without spawning `claude` — used by e2e and for QA without a Claude login. | *(off)* |

---

## Tests

```bash
npm run test:unit    # Vitest — engine physics, sprite loader, extraction, guard, quota,
                     #          proxy prompt-build/parse, contracts
npm run test:e2e     # Playwright — loads the built extension on the demo page, drives
                     #          drag/roam, picker→analyze, throw→restore, and privacy-blocks-network.
                     #          Auto-starts the proxy in MOMO_FAKE_CLAUDE mode + serves the fixture,
                     #          so no live site and no `claude` login are needed.
npm test             # both suites
npm run typecheck    # tsc --noEmit (app + node projects)
npm run lint         # eslint
```

The e2e suite needs the new headless mode; the harness (`test/support/ext.ts`) already
passes the flags that keep the `requestAnimationFrame` loop running under headless Chromium.

---

## Repo layout

```
my-ai-shemji-chatbot/
├── manifest.config.ts   # MV3 manifest (single source of truth)
├── vite.config.ts       # @crxjs build → dist/
├── shared/              # contracts imported by BOTH extension and proxy (no drift)
├── extension/           # background/ (service worker), content/ (engine, picker, throw, ui),
│                        #   popup/, icons/, _locales/
├── proxy/               # local claude-CLI server (the only backend)
├── characters/          # sprite packs — DATA (index.json + momo/character.json + frames/)
├── test/                # unit (Vitest) + e2e (Playwright) + fixtures/demo-page.html
└── docs/API.md          # proxy API + content↔SW messaging + character manifest schema
```

---

## Copyright, art licensing & takedown (FR-B6)

The default **"Momo"** character art is **original**, generated parametrically by
`characters/momo/generate.mjs` (pure canvas primitives — no external asset loads) and
committed under `characters/momo/frames/`. Its licensing is declared in the pack's
`character.json` `license` field (`Original / CC-BY-4.0`). Momo ships **no third-party or
copyrighted character art**.

Sprite packs are **data only** (PNG + JSON), never executable code. If you believe a bundled
or user-added pack infringes your rights, contact the maintainers to request removal;
infringing packs will be taken down promptly. Users who add their own packs are responsible
for holding the rights to that art.

---

## Status & scope

MVP (version 0.1.0). **In scope and built:** the mascot engine + sprite system, the
original Momo peach-cat pack, the local `claude`-CLI proxy, chat / analyze / throw,
summarize, the popup + settings + privacy mode, onboarding, an accessibility pass, and unit
+ e2e test suites.

**Out of scope this run (intentionally absent):** accounts / sign-in, Pro / billing, a
character CDN, the creator pipeline, real vision chart-analysis (**stubbed** — Momo says it
can't read the pixels and reasons from the caption/heading instead), and non-Chrome / mobile
ports.
