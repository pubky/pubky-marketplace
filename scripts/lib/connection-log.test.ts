/** @vitest-environment node */
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '../..');
const PRELOAD = pathToFileURL(join(ROOT, 'scripts/lib/connection-log.mjs')).href;

describe('scripts/lib/connection-log.mjs', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('logs outbound TCP connections from fetch and net.connect and ignores Unix sockets', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'connection-log-test-'));
    tempDirs.push(dir);
    const logPath = join(dir, 'connections.jsonl');
    const unixSocketPath = join(dir, 'local.sock');
    writeFileSync(logPath, '');

    const httpServer = createServer((_request, response) => {
      response.writeHead(200).end('ok');
    });
    const unixServer = net.createServer((socket) => socket.end('ok'));

    try {
      await new Promise<void>((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(0, '127.0.0.1', () => resolve());
      });
      await new Promise<void>((resolve, reject) => {
        unixServer.once('error', reject);
        unixServer.listen(unixSocketPath, () => resolve());
      });
      const address = httpServer.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP port');

      const childScript = `
        import net from 'node:net';
        const res = await fetch('http://127.0.0.1:${address.port}/');
        await res.text();
        await new Promise((resolve, reject) => {
          const s = net.connect(${address.port}, '127.0.0.1', () => { s.end(); resolve(); });
          s.on('error', reject);
        });
        await new Promise((resolve, reject) => {
          const u = net.connect(${JSON.stringify(unixSocketPath)}, () => { u.end(); resolve(); });
          u.on('error', reject);
        });
      `;
      await execFileAsync(process.execPath, [`--import=${PRELOAD}`, '--input-type=module', '-e', childScript], {
        env: { ...process.env, CONNECTION_LOG: logPath },
        timeout: 15_000,
      });

      const entries = readFileSync(logPath, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { host: string; port: number });
      expect(entries.length).toBeGreaterThanOrEqual(2);
      expect(entries.every((entry) => entry.host === '127.0.0.1' && entry.port === address.port)).toBe(true);
    } finally {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      await new Promise<void>((resolve) => unixServer.close(() => resolve()));
    }
  });
});
