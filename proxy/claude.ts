// proxy/claude.ts
// Hardened invocation of the `claude` CLI (SPEC section 6.6). argv array + shell:false so no page
// text is ever shell-interpreted; the prompt goes on STDIN; MINIMAL_ENV strips ANTHROPIC_API_KEY;
// `--permission-mode plan` + all tools disallowed is a second sandbox; the child is spawned
// detached and SIGKILLed as a group on timeout. Streaming parses the NDJSON `stream-json` output
// best-effort and falls back to `--output-format json`.

import { spawn, type ChildProcess } from 'node:child_process';
import type { ProxyConfig } from './config';
import { minimalEnv } from './config';
import type { ProxyErrorCode } from '@shared/proxy-contracts';
import { extractCliJson, parseStreamLine, type StreamPiece } from './parse';

export class ClaudeError extends Error {
  constructor(
    public readonly code: ProxyErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ClaudeError';
  }
}

const DISALLOWED_TOOLS =
  'Bash,Edit,Write,Read,Glob,Grep,WebFetch,WebSearch,Task,NotebookEdit,TodoWrite';

function commonArgs(model: string | null): string[] {
  const args = ['--permission-mode', 'plan', '--disallowedTools', DISALLOWED_TOOLS];
  if (model) args.push('--model', model);
  return args;
}

function jsonArgs(model: string | null): string[] {
  return ['-p', '--output-format', 'json', ...commonArgs(model)];
}

function streamArgs(model: string | null): string[] {
  return [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    ...commonArgs(model),
  ];
}

/** SIGKILL the whole detached process group so no orphaned subprocess survives a timeout. */
function killGroup(child: ChildProcess): void {
  try {
    if (typeof child.pid === 'number') process.kill(-child.pid, 'SIGKILL');
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      /* already gone */
    }
  }
}

function spawnClaude(args: string[]): ChildProcess {
  return spawn('claude', args, {
    env: minimalEnv(),
    shell: false,
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

/** Non-stream call: spawn with `--output-format json`, return the model's `result` text. */
export function runClaudeJson(
  prompt: string,
  model: string | null,
  timeoutMs: number,
  config: ProxyConfig,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawnClaude(jsonArgs(model));
    } catch {
      reject(new ClaudeError('CLAUDE_UNAVAILABLE', 'The claude CLI could not be started.'));
      return;
    }

    const chunks: Buffer[] = [];
    let size = 0;
    let timedOut = false;
    let overflow = false;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child);
    }, timeoutMs);

    child.on('error', (err: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(
        err.code === 'ENOENT'
          ? new ClaudeError('CLAUDE_UNAVAILABLE', 'The claude CLI was not found on PATH.')
          : new ClaudeError('INTERNAL', `Failed to spawn claude: ${err.message}`),
      );
    });

    child.stdout?.on('data', (d: Buffer) => {
      size += d.length;
      if (size > config.maxBufferBytes) {
        overflow = true;
        killGroup(child);
        return;
      }
      chunks.push(d);
    });

    child.on('close', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (timedOut) {
        reject(new ClaudeError('CLAUDE_TIMEOUT', 'The model call timed out.'));
        return;
      }
      if (overflow) {
        reject(new ClaudeError('CLAUDE_ERROR', 'The model output exceeded the buffer limit.'));
        return;
      }
      try {
        resolve(extractCliJson(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new ClaudeError('CLAUDE_ERROR', 'Could not parse the claude output envelope.'));
      }
    });

    child.stdin?.on('error', () => {
      /* EPIPE if the child died before reading stdin */
    });
    child.stdin?.write(prompt);
    child.stdin?.end();
  });
}

/**
 * Streaming call: spawn with `--output-format stream-json`, forward assistant text deltas via
 * onDelta, and resolve with the full accumulated text. Best-effort: if no partials/messages are
 * produced it falls back to the non-stream JSON call and emits one delta (SPEC section 6.6).
 */
export function runClaudeStream(
  prompt: string,
  model: string | null,
  timeoutMs: number,
  config: ProxyConfig,
  onDelta: (text: string) => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawnClaude(streamArgs(model));
    } catch {
      reject(new ClaudeError('CLAUDE_UNAVAILABLE', 'The claude CLI could not be started.'));
      return;
    }

    let buf = '';
    let size = 0;
    let timedOut = false;
    let overflow = false;
    let settled = false;
    let deltaText = '';
    let messageText = '';
    let resultText = '';

    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child);
    }, timeoutMs);

    const applyPiece = (p: StreamPiece): void => {
      if (!p) return;
      if (p.kind === 'delta') {
        deltaText += p.text;
        try {
          onDelta(p.text);
        } catch {
          /* consumer (SSE write) failed; keep draining the child */
        }
      } else if (p.kind === 'message') {
        messageText = p.text;
      } else {
        resultText = p.text;
      }
    };

    child.on('error', (err: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(
        err.code === 'ENOENT'
          ? new ClaudeError('CLAUDE_UNAVAILABLE', 'The claude CLI was not found on PATH.')
          : new ClaudeError('INTERNAL', `Failed to spawn claude: ${err.message}`),
      );
    });

    child.stdout?.on('data', (d: Buffer) => {
      size += d.length;
      if (size > config.maxBufferBytes) {
        overflow = true;
        killGroup(child);
        return;
      }
      buf += d.toString('utf8');
      let idx: number;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        applyPiece(parseStreamLine(line));
      }
    });

    child.on('close', () => {
      if (settled) return;
      clearTimeout(timer);
      if (timedOut) {
        settled = true;
        reject(new ClaudeError('CLAUDE_TIMEOUT', 'The model call timed out.'));
        return;
      }
      if (overflow) {
        settled = true;
        reject(new ClaudeError('CLAUDE_ERROR', 'The model output exceeded the buffer limit.'));
        return;
      }
      const tail = buf.trim();
      if (tail) applyPiece(parseStreamLine(tail));
      if (deltaText) {
        settled = true;
        resolve(resultText || deltaText);
        return;
      }
      const whole = resultText || messageText;
      if (whole) {
        settled = true;
        try {
          onDelta(whole);
        } catch {
          /* ignore */
        }
        resolve(whole);
        return;
      }
      // Stream produced nothing usable -> fall back to non-stream JSON (SPEC section 6.6).
      settled = true;
      runClaudeJson(prompt, model, timeoutMs, config)
        .then((text) => {
          try {
            onDelta(text);
          } catch {
            /* ignore */
          }
          resolve(text);
        })
        .catch(reject);
    });

    child.stdin?.on('error', () => {
      /* EPIPE if the child died before reading stdin */
    });
    child.stdin?.write(prompt);
    child.stdin?.end();
  });
}

/** `claude --version` probe for GET /health. Never throws; resolves availability. */
export function probeClaude(): Promise<{ available: boolean; version?: string }> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn('claude', ['--version'], {
        env: minimalEnv(),
        shell: false,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      resolve({ available: false });
      return;
    }

    const chunks: Buffer[] = [];
    let settled = false;
    const finish = (r: { available: boolean; version?: string }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
      finish({ available: false });
    }, 5000);

    child.on('error', () => finish({ available: false }));
    child.stdout?.on('data', (d: Buffer) => chunks.push(d));
    child.on('close', (code) => {
      const out = Buffer.concat(chunks).toString('utf8').trim();
      finish(code === 0 ? { available: true, version: out || undefined } : { available: false });
    });
  });
}
