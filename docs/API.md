# Momo — API & contracts

This document describes the three programmatic boundaries of Momo, verified against the
implemented code:

1. [Local proxy HTTP API](#1-local-proxy-http-api) — `proxy/` (`POST /chat` `/analyze`
   `/summarize`, `GET /health`).
2. [Content ↔ service-worker messaging](#2-content--service-worker-messaging) — `shared/messages.ts`.
3. [Character manifest schema](#3-character-manifest-schema) — `shared/sprite.ts`.

All request/response shapes are defined once as zod schemas in `shared/` and imported by both
the extension and the proxy, so the surfaces cannot drift. Source of truth for the design:
`features/momo-shimeji/SPEC.md` (§5–§7).

---

## 1. Local proxy HTTP API

A Node `http` server (`proxy/server.ts`) **bound to `127.0.0.1:8790` only**
(`server.listen(port, "127.0.0.1")`). Default port `8790`, override with `MOMO_PROXY_PORT`.
All request/response bodies are JSON (AI routes) or Server-Sent Events (streaming). Started
with `npm run proxy` (add `MOMO_FAKE_CLAUDE=1` for canned responses without spawning `claude`).

### CORS & preflight

The extension pins (in a production build) a public `key` → a stable extension id; the proxy
allowlists exactly that `chrome-extension://<id>` via `MOMO_ALLOWED_ORIGIN`. If unset (dev),
it allows any `chrome-extension://…` origin but **never** a web origin. A request whose
`Origin` is not allowed → `403 FORBIDDEN_ORIGIN`. A caller with no `Origin` header (e.g.
`curl`, same-process) is allowed — safe given the loopback-only bind.

Preflight `OPTIONS` returns **`204 No Content`** with:

```
Access-Control-Allow-Origin: <echoed allowed origin>
Access-Control-Allow-Methods: POST, OPTIONS
Access-Control-Allow-Headers: Content-Type
Access-Control-Max-Age: 600
```

### Common request fields

`persona` (all AI routes) is the character's system prompt, capped at 1500 chars.
`stream` defaults to `true`. `model` is optional; omitted ⇒ `MOMO_MODEL` / the CLI default.
`pageContext` is built and sanitized by the content script:

```jsonc
{
  "title": "…",
  "url": "https://…",
  "metaDescription": "…",
  "contentText": "capped: 6000 chars for chat/analyze, 16000 for summarize",
  "selectedText": "capped 2000 chars (optional)"
}
```

Request bodies over **256 KB** are rejected with `413 PAYLOAD_TOO_LARGE`.

### 1.1 `POST /chat`

Request:

```jsonc
{
  "messages": [ { "role": "user", "content": "what's this page about?" } ],  // full per-tab history, ≥1 turn
  "pageContext": { /* see above */ },
  "persona": "You are Momo, a playful peach cat-blob …",
  "stream": true,       // default true
  "model": "claude-3-5-haiku-latest"   // optional
}
```

Response — **non-stream** (`stream:false`), `200 application/json`:

```jsonc
{ "ok": true, "reply": "This page compares…", "verdict": null, "model": "…|null" }
```

Response — **stream** (`stream:true`), `200 text/event-stream`:

```
event: delta
data: {"text":"This "}

event: delta
data: {"text":"page compares…"}

event: done
data: {"reply":"This page compares…","verdict":null}
```

`verdict` is always `null` for chat.

### 1.2 `POST /analyze`

Request:

```jsonc
{
  "element": {
    "kind": "text" | "table" | "image" | "chart" | "mixed",
    "text": "visible text (≤4000)",       // text/mixed
    "csv": "col,col\n…",                   // table
    "altText": "…",                        // optional
    "ariaLabels": ["…"],                   // optional
    "headingContext": "H2: Quarterly revenue",  // optional
    "visionStub": true                     // optional; canvas/img with no readable data
  },
  "pageContext": { /* … */ },
  "persona": "…", "stream": true, "model": "…?"
}
```

Response (non-stream body / stream `done` payload):

```jsonc
{ "ok": true,
  "insight": "Revenue grew ~18% QoQ, driven by …",   // 2–4 sentences
  "verdict": "keep" | "throw" | "unsure",             // SUGGESTION only; the user confirms
  "model": "…|null" }
```

When `element.visionStub === true`, the proxy does **not** fabricate: it returns a graceful
fallback insight ("I can't read the data inside this chart image, but based on its
caption/heading it looks like …") with `verdict: "unsure"`. In the streamed form the terminal
event is `event: done` with `{"insight": "…", "verdict": "…"}`.

### 1.3 `POST /summarize`

Request `{ "pageContext": { … }, "persona": "…", "stream": true, "model": "…?" }` — here
`contentText` is the whole-page extract capped at 16000 chars.

Response `{ "ok": true, "summary": "In short, this page …", "model": "…|null" }`, or streamed
with a terminal `event: done` carrying `{"summary": "…"}`.

### 1.4 `GET /health`

The popup polls this for the proxy-status indicator.

```jsonc
{ "ok": true, "claude": { "available": true, "version": "…" }, "model": "…|null", "fake": false }
```

`claude.version` is present when the `claude --version` probe succeeds (omitted otherwise). In
`MOMO_FAKE_CLAUDE` mode: `{ "claude": { "available": true, "version": "fake" }, "fake": true }`.
A non-GET request to `/health` → `405 METHOD_NOT_ALLOWED` (`Allow: GET, OPTIONS`).

### 1.5 Error envelope + status codes

Every error uses this envelope:

```jsonc
{ "ok": false, "error": { "code": "CLAUDE_TIMEOUT", "message": "Model call timed out." } }
```

| `code` | HTTP | When |
|---|---|---|
| `BAD_REQUEST` | 400 | zod validation fails / malformed JSON body |
| `FORBIDDEN_ORIGIN` | 403 | `Origin` not in the allowlist |
| `PAYLOAD_TOO_LARGE` | 413 | body over `MAX_BODY_BYTES` (256 KB) |
| `METHOD_NOT_ALLOWED` | 405 | wrong method on a route (non-POST AI route / non-GET `/health`) |
| `CLAUDE_UNAVAILABLE` | 503 | `claude` binary absent (ENOENT) or `--version` probe failed |
| `CLAUDE_TIMEOUT` | 504 | per-call deadline hit; child SIGKILLed |
| `CLAUDE_ERROR` | 502 | non-zero exit / unparseable envelope |
| `INTERNAL` | 500 | anything else |

**Streaming errors:** when `stream:true`, a failure after the stream has opened is delivered
as `event: error` with `data: {"code":"…","message":"…"}` (the HTTP status is already `200`).

**Note (implementation, not in SPEC §6.5):** an unknown path returns **HTTP 404** with the
error envelope and code `BAD_REQUEST` (SPEC §6.5 does not define a code for unknown routes).

### 1.6 How each route reaches `claude`

`proxy/claude.ts` spawns `claude -p` via `node:child_process.spawn` with `shell:false` and an
argv array (page text is never shell-interpreted): `--output-format stream-json --verbose
--include-partial-messages` (stream) or `--output-format json` (non-stream), optional
`--model`, `--permission-mode plan`, and `--disallowedTools` covering all tools. The prompt is
written on **STDIN**. The child environment is `MINIMAL_ENV` — only `PATH`, `HOME`, `LANG`;
`ANTHROPIC_API_KEY` and every other secret are stripped (`HOME` is kept so the CLI finds its
login). Deadlines: chat/analyze 60 s, summarize 90 s; on timeout the process group is
SIGKILLed. Streaming is best-effort with a whole-message / `--output-format json` fallback.

---

## 2. Content ↔ service-worker messaging

Defined in `shared/messages.ts` (discriminated unions on `type`, zod-validated at the SW
boundary). Two transports:

- **One-shot** — `chrome.runtime.sendMessage(CsRequest) → Promise<SwResponse>`.
- **Streaming AI** — a long-lived Port `chrome.runtime.connect({ name: "ai:<requestId>" })`;
  the content script sends the `AiStreamRequest` as the first port message, and the SW streams
  `AiStreamEvent`s back over the same port.

### 2.1 One-shot requests (`CsRequest`) → responses (`SwResponse`)

| Request `type` | Fields | Success response |
|---|---|---|
| `SETTINGS_GET` | — | `{ ok, type:"SETTINGS", settings }` |
| `SETTINGS_SET` | `patch: Partial<Settings>` | `{ ok, type:"SETTINGS", settings }` |
| `SITE_STATE_GET` | `origin` | `{ ok, type:"SITE_STATE", origin, enabled }` |
| `SITE_STATE_SET` | `origin`, `enabled` | `{ ok, type:"SITE_STATE", origin, enabled }` |
| `QUOTA_GET` | — | `{ ok, type:"QUOTA", used, limit, remaining, resetsAt }` |
| `QUOTA_CHECK` | — (peek, does **not** decrement) | `{ ok, type:"QUOTA", … }` |
| `CHARACTER_GET` | — | `{ ok, type:"CHARACTER", manifest, frameUrls }` |
| `CHARACTER_LIST` | — | `{ ok, type:"CHARACTER_LIST", characters: {id,name,previewFrameUrl}[] }` |
| `CHARACTER_SET` | `id` | `{ ok, type:"OK" }` |
| `CHAT_HISTORY_GET` | `tabId` | `{ ok, type:"CHAT_HISTORY", messages: ChatTurn[] }` |
| `CHAT_HISTORY_CLEAR` | `tabId` | `{ ok, type:"OK" }` |
| `REMOVALS_GET` | `origin` | `{ ok, type:"REMOVALS", rules: RemovalRule[] }` |
| `REMOVAL_ADD` | `origin`, `selector` | `{ ok, type:"OK" }` |
| `REMOVAL_REMOVE` | `origin`, `selector` | `{ ok, type:"OK" }` |
| `REMOVALS_CLEAR` | `origin` | `{ ok, type:"OK" }` |

Any failure returns the error variant `{ ok: false, error: { code, message } }` (no `type`).
An unknown or malformed request → `BAD_REQUEST`.

### 2.2 Pushed events (`SwPush`, SW → CS, no request)

- `{ type: "PICKER_ACTIVATE", source: "contextMenu" | "command" | "popup" }`
- `{ type: "SETTINGS_CHANGED", settings }` — live sync when the popup edits settings.
- `{ type: "SITE_TOGGLED", enabled }`.

### 2.3 Streaming AI over a Port

Request (first port message) — `AiStreamRequest`:

- `{ type: "AI_CHAT", tabId, prompt, pageContext, persona }`
- `{ type: "AI_ANALYZE", tabId, element, pageContext, persona }`
- `{ type: "AI_SUMMARIZE", tabId, pageContext, persona }`

Events streamed back — `AiStreamEvent`:

- `{ type: "AI_DELTA", text }` — incremental reply text.
- `{ type: "AI_QUOTA", used, remaining }` — emitted **once**, after the single decrement.
- `{ type: "AI_DONE", reply, verdict }` — terminal; `verdict` is a `Verdict | null`
  (non-null only for `AI_ANALYZE`).
- `{ type: "AI_ERROR", code, message }` — terminal error.

**Load-bearing SW sequence for AI streams:** validate → if `privacyMode` emit `AI_ERROR
{PRIVACY_MODE}` and close → `QUOTA_CHECK`; if `remaining <= 0` emit `AI_ERROR
{QUOTA_EXCEEDED}` and close → fetch the proxy with `stream:true`, pipe SSE `delta` → `AI_DELTA`;
on the terminal `done` **decrement quota once**, emit `AI_QUOTA`, then `AI_DONE`. Privacy mode
and out-of-quota short-circuit **before any fetch** (zero requests reach the proxy). A
failed/aborted call does **not** decrement. `AI_ANALYZE`/`AI_SUMMARIZE` results are also
appended to the per-tab chat memory so "Tell me more" opens chat pre-seeded.

### 2.4 Messaging error codes (`MsgErrorCode`)

`QUOTA_EXCEEDED` · `PRIVACY_MODE` · `PROXY_UNREACHABLE` · `CLAUDE_UNAVAILABLE` ·
`CLAUDE_TIMEOUT` · `BAD_REQUEST` · `INTERNAL`. Proxy/`claude` HTTP failures are mapped by the
SW's proxy-client into `PROXY_UNREACHABLE` / `CLAUDE_UNAVAILABLE` / `CLAUDE_TIMEOUT`.

### 2.5 Supporting types

```ts
type Verdict = "keep" | "throw" | "unsure";
interface ChatTurn   { role: "user" | "assistant"; content: string; ts: number }
interface RemovalRule { selector: string; label: string; createdAt: number }
interface PageContext { title: string; url: string; metaDescription: string;
                        contentText: string; selectedText?: string }
```

`Settings` (stored at `momo:settings`, all fields have defaults): `globalEnabled` (true),
`characterId` ("momo"), `size` ("M"), `count` (1), `roamIntensity` ("normal"), `sounds`
(false), `personaTone` ("playful"), `dataControls` ({allowPageText,allowSelection} both true),
`privacyMode` (false), `reducedMotion` ("auto"), `proxyPort` (8790), `onboardingDone` (false).

---

## 3. Character manifest schema

`shared/sprite.ts` (zod-validated on load). One `character.json` per pack; frames are
zero-padded numbered PNGs in a `frames/` folder — the classic shimeji format, drop-in with no
code change. Register a pack by adding its id to `characters/index.json`
(`CharacterIndex = string[]`).

```jsonc
// characters/<id>/character.json
{
  "id": "momo",
  "name": "Momo",
  "version": "1.0.0",
  "author": "Momo team — original art",
  "license": "Original / CC-BY-4.0",           // FR-B6: original/licensed only
  "frameSize": { "width": 128, "height": 128 },
  "anchor": { "x": 64, "y": 120 },             // feet anchor (floor/element seating)
  "frameDir": "frames",                        // files: frames/0001.png … 0046.png
  "frameCount": 46,
  "defaultFps": 12,
  "persona": "You are Momo, a playful peach cat-blob. Keep replies short, warm, a little cheeky. ≤3 sentences.",
  "actions": {
    "stand":  { "frames": [1, 2],             "fps": 2,  "loop": true },
    "walk":   { "frames": [3,4,5,6,7,8,9,10], "fps": 12, "loop": true },
    "climb":  { "frames": [11,12,13,14],      "fps": 10, "loop": true },
    "sit":    { "frames": [15,16],            "fps": 2,  "loop": true },
    "fall":   { "frames": [17,18],            "fps": 8,  "loop": true },
    "drag":   { "frames": [19,20],            "fps": 6,  "loop": true },
    "grab":   { "frames": [21,22,23],         "fps": 12, "loop": false },
    "throw":  { "frames": [24,25,26],         "fps": 12, "loop": false },
    "sleep":  { "frames": [27,28,29,30],      "fps": 3,  "loop": true },
    "thinking":    { "frames": [31,32,33,34], "fps": 8,  "loop": true,  "aiPose": true, "fallback": "sit" },
    "analyzing":   { "frames": [35,36,37,38], "fps": 8,  "loop": true,  "aiPose": true, "fallback": "sit" },
    "talking":     { "frames": [39,40,41,42], "fps": 10, "loop": true,  "aiPose": true, "fallback": "stand" },
    "celebrating": { "frames": [43,44,45,46], "fps": 12, "loop": false, "aiPose": true, "fallback": "stand" }
  }
}
```

### Field reference

| Field | Type | Notes |
|---|---|---|
| `id` | string | Must match the pack folder name and its `index.json` entry. |
| `name` | string | Display name in the gallery. |
| `version`, `author`, `license` | string | `license` documents art rights (FR-B6). |
| `frameSize` | `{ width, height }` | Positive ints (Momo: 128×128). |
| `anchor` | `{ x, y }` | Feet anchor within a frame, for floor/element seating. |
| `frameDir` | string | Folder holding the numbered PNGs, relative to the pack dir. |
| `frameCount` | int > 0 | Total frames (Momo: 46). |
| `defaultFps` | number > 0 | Fallback playback rate. |
| `persona` | string | Default system prompt for this character. |
| `actions` | `Record<string, ActionSpec>` | Named animations. |

`ActionSpec`: `frames` (1-based indices → `frames/NNNN.png`, ≥1), `fps` (> 0), `loop`
(boolean), and for AI poses `aiPose` (boolean) + `fallback` (a classic action name).

### Loader behaviour

- Fetch `character.json` via `chrome.runtime.getURL("characters/<id>/character.json")` and
  zod-validate; a malformed manifest fails gracefully.
- Resolve each referenced frame to `characters/<id>/frames/NNNN.png`, fetch the bytes inside
  the content script, and `createImageBitmap` — drawn pixels are not subject to page
  `img-src`, so the mascot renders even on strict-CSP pages.
- **AI-pose fallback (FR-B4):** if an `aiPose` action is missing, substitute its declared
  `fallback`, else the nearest classic pose (`thinking`/`analyzing` → `sit`,
  `talking`/`celebrating` → `stand`). Classic-only packs load unchanged.

Every pack must supply the classic actions `stand`, `walk`, `climb`, `sit`, `fall`, `drag`,
`grab`, `throw`, `sleep`.
