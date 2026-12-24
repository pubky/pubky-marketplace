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

  it('logs outbound TCP connections from fetch, http, https, and net.Socket (including 2-arg connect) while ignoring Unix sockets', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'connection-log-test-'));
    tempDirs.push(dir);
    const logPath = join(dir, 'connections.jsonl');
    const unixSocketPath = join(dir, 'local.sock');
    writeFileSync(logPath, '');

    const httpServer = createServer((_request, response) => {
      response.writeHead(200, { connection: 'close' }).end('ok');
    });
    const rawTcpServer = net.createServer((socket) => {
      socket.on('error', () => undefined);
      socket.destroy();
    });
    const unixServer = net.createServer((socket) => {
      socket.on('error', () => undefined);
      socket.end('ok');
    });

    try {
      await new Promise<void>((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(0, '127.0.0.1', () => resolve());
      });
      await new Promise<void>((resolve, reject) => {
        rawTcpServer.once('error', reject);
        rawTcpServer.listen(0, '127.0.0.1', () => resolve());
      });
      await new Promise<void>((resolve, reject) => {
        unixServer.once('error', reject);
        unixServer.listen(unixSocketPath, () => resolve());
      });
      const httpAddress = httpServer.address();
      const rawTcpAddress = rawTcpServer.address();
      if (!httpAddress || typeof httpAddress === 'string' || !rawTcpAddress || typeof rawTcpAddress === 'string') {
        throw new Error('Expected TCP ports');
      }

      const childScript = `
        import http from 'node:http';
        import https from 'node:https';
        import net from 'node:net';

        // 1. undici fetch (path: undefined)
        const res = await fetch('http://127.0.0.1:${httpAddress.port}/');
        await res.text();

        // 2. node:http default agent (passes path: null)
        await new Promise((resolve, reject) => {
          http.get('http://127.0.0.1:${httpAddress.port}/', (r) => {
            r.resume();
            r.on('end', resolve);
          }).on('error', reject);
        });

        // 3. node:http custom Agent (passes path: null)
        const agent = new http.Agent({ keepAlive: false });
        await new Promise((resolve, reject) => {
          const req = http.request({ host: '127.0.0.1', port: ${httpAddress.port}, agent }, (r) => {
            r.resume();
            r.on('end', resolve);
          });
          req.on('error', reject);
          req.end();
        });
        agent.destroy();

        // 4. node:https (passes path: null before TLS handshake fails against raw TCP socket)
        await new Promise((resolve) => {
          const req = https.request({ host: '127.0.0.1', port: ${rawTcpAddress.port} }, (r) => {
            r.resume();
            r.on('end', resolve);
          });
          req.on('error', () => resolve());
          req.end();
        });

        // 5. 3-arg net.connect(port, host, cb)
        await new Promise((resolve, reject) => {
          const s = net.connect(${httpAddress.port}, '127.0.0.1', () => { s.destroy(); resolve(); });
          s.on('error', reject);
        });

        // 6. 2-arg socket.connect(port, cb) — callback must not be logged as host
        await new Promise((resolve, reject) => {
          const s = new net.Socket();
          s.connect(${httpAddress.port}, () => { s.destroy(); resolve(); });
          s.on('error', reject);
        });

        // 7. Unix domain socket — must not be logged
        await new Promise((resolve, reject) => {
          const u = net.connect(${JSON.stringify(unixSocketPath)}, () => {
            u.resume();
            u.on('end', resolve);
            u.end();
          });
          u.on('error', reject);
        });

        http.globalAgent.destroy();
        https.globalAgent.destroy();
      `;
      await execFileAsync(process.execPath, [`--import=${PRELOAD}`, '--input-type=module', '-e', childScript], {
        env: { ...process.env, CONNECTION_LOG: logPath },
        timeout: 15_000,
      });

      const entries = readFileSync(logPath, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { host: unknown; port: number });

      // All 6 TCP connections must be logged; the Unix socket must be excluded.
      expect(entries).toHaveLength(6);
      expect(entries.every((entry) => typeof entry.host === 'string' && entry.host.length > 0)).toBe(true);
      expect(entries.filter((entry) => entry.host === '127.0.0.1' && entry.port === httpAddress.port)).toHaveLength(4);
      expect(entries.filter((entry) => entry.host === '127.0.0.1' && entry.port === rawTcpAddress.port)).toHaveLength(
        1,
      );
      expect(entries.filter((entry) => entry.host === 'localhost' && entry.port === httpAddress.port)).toHaveLength(1);
    } finally {
      httpServer.closeAllConnections();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      await new Promise<void>((resolve) => rawTcpServer.close(() => resolve()));
      await new Promise<void>((resolve) => unixServer.close(() => resolve()));
    }
  });
});
