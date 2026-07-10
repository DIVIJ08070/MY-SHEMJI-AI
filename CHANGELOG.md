# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] — 2026-07-10

First MVP release: a loadable unpacked Chrome MV3 extension plus a runnable local
`claude`-CLI proxy. AI runs entirely through the local proxy — no API keys, no cloud.

### Added

- **Repo scaffold & shared contracts** — Vite + `@crxjs/vite-plugin` MV3 build, strict
  TypeScript/ESM, Vitest + Playwright + ESLint/Prettier, least-privilege manifest
  (loopback-only host permission, no remote code, default MV3 CSP), and a `shared/` package
  of zod-validated contracts (messages, proxy, storage, sprite, constants) imported by both
  the extension and the proxy. Committed `test/fixtures/demo-page.html`. (T2)
- **Local `claude`-CLI proxy** — Node `http` server bound to `127.0.0.1:8790` with
  `POST /chat`, `/analyze`, `/summarize`, and `GET /health`; CORS locked to the extension
  origin; hardened `claude` spawn (argv array, `shell:false`, `MINIMAL_ENV` strips
  `ANTHROPIC_API_KEY`, `--permission-mode plan` + all tools disallowed, prompt on STDIN,
  timeout + group SIGKILL); nonce-fenced prompt-injection defense; best-effort SSE streaming
  with a JSON fallback; and `MOMO_FAKE_CLAUDE=1` canned mode for offline/e2e. (T3)
- **Sprite system** — a zod-validated `CharacterManifest` loader (fetch → `ImageBitmap`,
  renders under strict page CSP) with **AI-pose fallback** to the nearest classic pose, and
  a data-only pack registry (`characters/index.json`) so a new pack is a drop-in
  (folder + one line). (T4)
- **Default Momo character** — an original **peach-cat** shimeji: 46 committed 128×128 PNG
  frames drawn parametrically and deterministically (distinct head/body, cat ears, glossy
  eyes, blush, heart nose, cat-ω mouth, paw limbs, curled tail, magnifier/analyzing pose,
  sleep "Zzz", celebrate sparkles), with a dual keyline for legibility on light and dark
  pages. Replaces the placeholder blob; the `character.json` contract is unchanged. (T4, T12,
  T13)
- **Service worker** — message router for all content↔SW contracts; owns `chrome.storage`
  (settings, per-site allow/block, quota, removal rules, character selection) and per-tab
  chat memory in `chrome.storage.session`; device-scoped daily quota (check / decrement-once
  / reset at local midnight); context menu ("Ask Momo about this"); and the sole proxy client
  relaying AI streams to content over ports. (T5)
- **Mascot engine + closed Shadow-DOM overlay** — single `requestAnimationFrame` loop
  (read → physics → write, CSS-transform only), state machine (roam/walk/idle/sit/sleep/
  climb/drag/fall/throw/jumpTo/grab), physics (gravity/inertia/bounce, parabolic `jumpTo`),
  seated-element tracking through scroll/resize, drag/throw via pointer capture with
  single-click-vs-drag discrimination, pointer-events isolation (never blocks the page), and
  hidden-tab pause. (T6)
- **Element picker, analyze target & throw** — hover-highlight + click-select picker (Esc
  cancels); extraction (text, table→CSV, alt/ARIA, heading context, vision stub for
  unreadable charts); a never-throw guard list (html/body, own UI, critical fixed nav,
  too-big containers); jump-and-sit onto the picked element; throw that **hides** via
  `visibility:hidden` (never deletes) with an on-page restore tray, restore-all, and
  persistent per-site removal rules. (T7)
- **AI features UI** — chat window (streaming render, per-tab memory, low/zero-quota banner),
  analyze insight bubble with **Keep / Throw it away / Tell me more** verdicts, "Tell me
  more" that opens chat pre-seeded, and page summarize — all wired to the SW ports (the UI
  never fetches the proxy directly). (T8)
- **Extension popup** — global + per-site toggles, character gallery/switcher with animated
  preview, settings, editable quota meter, restore-all, a prominent privacy-mode switch, and
  a proxy-status indicator driven by `GET /health`. (T9)
- **Onboarding, resilience & accessibility** — first-run coach-mark tour of the three
  superpowers; degraded/apology bubbles (proxy unreachable, `claude` unavailable, quota
  exhausted, privacy mode, host-page conflict auto-disable, strict-CSP limited analysis); and
  an accessibility pass (keyboard-reachable, visible focus, ARIA-live for streamed/analyzing
  text, no focus trap, honors `prefers-reduced-motion`). (T10)
- **Test suites** — Vitest unit suites (physics, sprite loader, extraction, guard, quota,
  proxy prompt/parse/server, contracts, context-builder) and a Playwright e2e suite (mascot
  drag/roam, picker→analyze, throw→restore, privacy-blocks-network) that runs against the
  fake proxy with no live site and no `claude` login. (T11)

### Fixed

- Throw verdict pill, dark primary-hover fill, and chat timestamp colors now meet WCAG 2.1
  AA contrast (design tokens corrected). (BUG-001, BUG-002, BUG-003)
- Oversized request bodies (> 256 KB) now return `413 PAYLOAD_TOO_LARGE` with the standard
  error envelope instead of an empty reply / connection reset; the proxy stays healthy
  afterward. (BUG-004)

### Security

- AI reaches only the local `claude` CLI via a loopback-bound proxy; no `ANTHROPIC_API_KEY`
  in code, env, `.env.example`, or bundle.
- No remote code — all JS is bundled; sprite packs are PNG + JSON data loaded via
  `web_accessible_resources` and decoded to `ImageBitmap`, never executed; default MV3 CSP.
- Page content leaves the browser only on explicit chat/analyze/summarize actions; Privacy
  Mode blocks all network; extracted text is sanitized and nonce-fenced before reaching the
  model.

[0.1.0]: https://keepachangelog.com/en/1.1.0/
