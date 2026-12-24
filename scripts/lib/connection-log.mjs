// Preload (`node --import`) that appends every outbound TCP connection this process opens to the file named by
// CONNECTION_LOG, one JSON line `{ host, port }` each. Hooks `net.Socket.prototype.connect`, which Node's TCP clients
// (fetch, node:http, node:https, node:tls, node:net) go through. Does not observe UDP (`node:dgram`) or DNS-only
// lookups (`dns.lookup` / `dns.resolve*`) that fail before opening a TCP socket. Unix/IPC sockets are not logged.
import { appendFileSync } from 'node:fs';
import net from 'node:net';

const LOG = process.env.CONNECTION_LOG;

if (LOG) {
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (...args) {
    // `net.connect` hands the socket its normalized `[options, callback]` array; a direct call passes options or a port.
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const options =
      typeof first === 'object' && first !== null
        ? first
        : { port: first, host: typeof args[1] === 'string' ? args[1] : undefined };
    const port = Number(options.port);
    // `node:http` and `node:https` agents pass `path: null` for TCP sockets; only a non-empty string path is IPC.
    const isIpcSocket = typeof options.path === 'string' && options.path.length > 0;
    if (!isIpcSocket && Number.isInteger(port) && port > 0) {
      const host = typeof options.host === 'string' && options.host.length > 0 ? options.host : 'localhost';
      appendFileSync(LOG, `${JSON.stringify({ host, port })}\n`);
    }
    return connect.apply(this, args);
  };
}
