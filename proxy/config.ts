// proxy/config.ts
// Runtime configuration for the local claude-CLI proxy (SPEC §6). Reads a small, fixed set of
// env vars — never an API key. `minimalEnv()` builds the hardened child environment: only
// PATH/HOME/LANG survive, so ANTHROPIC_API_KEY (and everything else) is stripped from the
// `claude` process (SPEC §6.6).

import {
  PROXY_HOST,
  PROXY_PORT,
  MAX_BODY_BYTES,
  CLAUDE_TIMEOUT_MS,
  CLAUDE_SUMMARIZE_TIMEOUT_MS,
} from '@shared/constants';

export interface ProxyConfig {
  host: string;
  port: number;
  /** Passed to `claude --model`; null => omit the flag (CLI default). */
  model: string | null;
  /** Exact allowed extension origin, or null => allow any `chrome-extension://` (dev). */
  allowedOrigin: string | null;
  /** MOMO_FAKE_CLAUDE — canned deterministic responses, no spawn (e2e / no login). */
  fake: boolean;
  maxBodyBytes: number;
  chatTimeoutMs: number;
  summarizeTimeoutMs: number;
  /** Hard cap on streamed/collected child stdout (SPEC §6.6). */
  maxBufferBytes: number;
}

/** Only these env keys are forwarded to the spawned `claude` process. */
export const MINIMAL_ENV_KEYS = ['PATH', 'HOME', 'LANG'] as const;

const MAX_BUFFER_BYTES = 16 * 1024 * 1024;

function readPort(): number {
  const raw = process.env.MOMO_PROXY_PORT;
  if (!raw) return PROXY_PORT;
  const n = Number.parseInt(raw, 10);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : PROXY_PORT;
}

export function loadConfig(): ProxyConfig {
  const model = process.env.MOMO_MODEL?.trim();
  const allowed = process.env.MOMO_ALLOWED_ORIGIN?.trim();
  const fakeFlag = process.env.MOMO_FAKE_CLAUDE?.trim();
  return {
    host: PROXY_HOST,
    port: readPort(),
    model: model ? model : null,
    allowedOrigin: allowed ? allowed : null,
    fake: fakeFlag === '1' || fakeFlag === 'true',
    maxBodyBytes: MAX_BODY_BYTES,
    chatTimeoutMs: CLAUDE_TIMEOUT_MS,
    summarizeTimeoutMs: CLAUDE_SUMMARIZE_TIMEOUT_MS,
    maxBufferBytes: MAX_BUFFER_BYTES,
  };
}

/**
 * Build the hardened child environment for `claude` (SPEC §6.6): only PATH/HOME/LANG are copied,
 * so ANTHROPIC_API_KEY and any other secret in the proxy's own env never reach the CLI. HOME is
 * preserved so the CLI finds its existing login; no env value is derived from page content.
 */
export function minimalEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of MINIMAL_ENV_KEYS) {
    const val = process.env[key];
    if (val !== undefined) env[key] = val;
  }
  return env;
}
