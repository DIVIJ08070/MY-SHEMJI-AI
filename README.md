# Momo — AI Shimeji Browser Extension

Momo is a Manifest V3 (Chrome 110+/Edge/Brave) extension that injects an animated sprite
mascot ("shimeji") into any web page via a closed Shadow-DOM overlay. On top of a classic
shimeji physics/animation engine it layers **three AI superpowers**, all served by a
**local `claude`-CLI proxy** (no API keys, no cloud):

1. **Chat** — single-click the mascot for a page-aware answer in a short playful persona.
2. **Analyze ("Explain This")** — point at any element; Momo leaps onto it and explains it in
   plain language with a **Keep / Throw it away / Tell me more** verdict.
3. **Throw** — grab a disliked element and hurl it off-screen (ad-block with personality); a
   restore tray brings it back. The page is never bricked.

> **This repository is the deliverable app.** Coordination artifacts (spec, task board,
> design spec, QA evidence) live in the framework repo under `features/momo-shimeji/`.

## Architecture (one paragraph)

TypeScript + Vite + `@crxjs/vite-plugin` build the MV3 bundle. The **service worker** is the
sole network egress and talks only to a **local Node proxy** on `http://127.0.0.1:8790` that
shells to the `claude` CLI with a hardened, key-stripped invocation. Injected UI (chat,
analyze, tray, popup) is Preact inside the closed shadow root; the mascot hot path is
framework-free vanilla TS on a single `requestAnimationFrame` loop. Shared message/proxy/
storage/sprite contracts live in [`shared/`](shared/) and are imported by both surfaces so the
three boundaries can never drift. See `features/momo-shimeji/SPEC.md` for the full design.

## Requirements

- **Node ≥ 20**
- **Chrome/Edge/Brave 110+** (desktop)
- For real AI: the **`claude` CLI** installed and logged in (Claude Code). Not required for
  tests or for a no-AI demo — use fake mode (below).

## Install / build / run

```bash
# 1. install
npm install

# 2. (optional) regenerate Momo's 46 sprite frames — output is committed, so this is only
#    needed if you change the generator.
npm run gen:momo

# 3. build the extension → dist/
npm run build

# 4. start the local AI proxy (real claude CLI; requires you be logged into Claude Code)
npm run proxy                     # → http://127.0.0.1:8790
#    fake mode (no CLI / no login, deterministic canned replies — for testing/QA):
MOMO_FAKE_CLAUDE=1 npm run proxy

# 5. load unpacked in Chrome/Edge/Brave
#    chrome://extensions → Developer mode ON → "Load unpacked" → select dist/

# dev with HMR
npm run dev
```

## Tests

```bash
npm run test:unit      # Vitest — engine math, sprite loader, extraction, guard, quota, proxy
npm run test:e2e       # Playwright — loads the extension on the demo page (auto-starts the
                       # fake proxy via global-setup); no live site / no claude login needed
npm test               # both
npm run typecheck      # tsc --noEmit (app + node projects)
npm run lint           # eslint
```

## Configuration

Copy `.env.example` → `.env`. Keys: `MOMO_PROXY_PORT` (default 8790), `MOMO_MODEL`
(empty = CLI default), `MOMO_ALLOWED_ORIGIN` (CORS lock), `MOMO_FAKE_CLAUDE`.
**Never** put an API key in `.env` — Momo's only AI backend is the local `claude` CLI, and the
proxy strips `ANTHROPIC_API_KEY` from the CLI's environment.

## Copyright, art licensing & takedown (FR-B6)

The default **"Momo"** character art is **original**, generated parametrically by
`characters/momo/generate.mjs` and committed under `characters/momo/frames/` (see its
`character.json` `license` field). Momo ships **no third-party or copyrighted character art**.
Sprite packs are **data only** (PNG + JSON) — never executable code — and adding one is a
drop-in (`characters/<id>/` + one line in `characters/index.json`).

If you believe a bundled or user-added character pack infringes your rights, contact the
maintainers to request removal; infringing packs will be taken down promptly. Users who add
their own packs are responsible for holding the rights to that art.

## Status

MVP. Out of scope this run: accounts/sign-in, Pro/billing, a character CDN, the creator
pipeline, real vision analysis (stubbed), and non-Chrome/mobile ports.
