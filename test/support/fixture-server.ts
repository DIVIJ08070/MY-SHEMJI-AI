// Tiny static HTTP server for the committed e2e fixtures (SPEC §13). Content scripts only match
// http/https (never file://), so the demo page MUST be served over http for the extension to inject
// into it. Self-contained (Node built-ins only) so it loads cleanly through Playwright's globalSetup.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extname, join, normalize } from 'node:path';

export const FIXTURE_PORT = 8123;
export const DEMO_URL = `http://127.0.0.1:${FIXTURE_PORT}/demo-page.html`;

const FIXTURES_DIR = fileURLToPath(new URL('../fixtures/', import.meta.url));

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

export interface FixtureServerHandle {
  url: string;
  close: () => Promise<void>;
}

export function startFixtureServer(port: number = FIXTURE_PORT): Promise<FixtureServerHandle> {
  const server = http.createServer((req, res) => {
    void (async () => {
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      const rel = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, '').replace(/^[/\\]+/, '');
      const filePath = join(FIXTURES_DIR, rel || 'demo-page.html');
      // Contain reads to the fixtures dir (no path traversal).
      if (!filePath.startsWith(FIXTURES_DIR)) {
        res.writeHead(403).end('Forbidden');
        return;
      }
      try {
        const body = await readFile(filePath);
        res.writeHead(200, { 'Content-Type': MIME[extname(filePath)] ?? 'application/octet-stream' });
        res.end(body);
      } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
      }
    })();
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => {
      resolve({
        url: `http://127.0.0.1:${port}/demo-page.html`,
        close: () =>
          new Promise<void>((res) => {
            server.close(() => res());
          }),
      });
    });
  });
}
