/** @vitest-environment node */
import { ed25519 } from '@noble/curves/ed25519.js';
import { Keypair, PublicKey } from '@synonymdev/pubky';
import { describe, expect, it, vi } from 'vitest';
import {
  type HomeserverEndpointDeps,
  httpsOriginFromPacket,
  resolveHomeserverHttpsOrigin,
  verifySignedPacket,
} from './homeserver-endpoint';

/** The staging homeserver's record as a Pkarr relay served it (signature, timestamp, DNS packet). */
const STAGING_HOMESERVER = 'ufibwbmed6jeq9k4p583go95wofakh9fwpp4k734trq79pd9u1uy';
const STAGING_RELAY_ANSWER = Buffer.from(
  'k/Z4zRpBjfcyugGCortScui3rgoR/6HLw+oRXqxLdCMpr0QELmYYthFrIzkXrQFSrJVxDvP5EuHsVNRk8N4SCAAGYDalEit9AACAAAAAAAMAAAAANHVmaWJ3Ym1lZDZqZXE5azRwNTgzZ285NXdvZmFraDlmd3BwNGs3MzR0cnE3OXBkOXUxdXkAAEEAAQAADhAAEQABAAADAAIYjwAEAAQiQedRwAwAQQABAAAOEAAgAAoKaG9tZXNlcnZlcgdzdGFnaW5nBXB1Ymt5A2FwcADADAABAAEAAA4QAAQiQedR',
  'base64',
);

type ServiceRecord = {
  owner?: string;
  type?: number;
  rrClass?: number;
  priority: number;
  target: string;
  params?: [number, number[]][];
};

function encodeName(name: string): number[] {
  if (name === '') return [0];
  return [...name.split('.').flatMap((label) => [label.length, ...Buffer.from(label, 'ascii')]), 0];
}

function u16(value: number): number[] {
  return [value >> 8, value & 0xff];
}

function dnsPacket(z32: string, records: ServiceRecord[]): Uint8Array {
  const bytes = [...u16(0), ...u16(0x8000), ...u16(0), ...u16(records.length), ...u16(0), ...u16(0)];
  for (const record of records) {
    const params = (record.params ?? []).flatMap(([key, value]) => [...u16(key), ...u16(value.length), ...value]);
    const data = [...u16(record.priority), ...encodeName(record.target), ...params];
    bytes.push(
      ...encodeName(record.owner ?? z32),
      ...u16(record.type ?? 65),
      ...u16(record.rrClass ?? 1),
      0,
      0,
      0x0e,
      0x10,
    );
    bytes.push(...u16(data.length), ...data);
  }
  return new Uint8Array(bytes);
}

function signedAnswer(
  keypair: Keypair,
  packet: Uint8Array,
  timestamp = BigInt(1_760_000_000_000_000),
): Uint8Array<ArrayBuffer> {
  const prefix = new TextEncoder().encode(`3:seqi${timestamp}e1:v${packet.length}:`);
  const signature = ed25519.sign(new Uint8Array([...prefix, ...packet]), keypair.secret());
  const time = new Uint8Array(8);
  new DataView(time.buffer).setBigUint64(0, timestamp);
  return new Uint8Array([...signature, ...time, ...packet]);
}

function relayDeps(answers: Record<string, Uint8Array<ArrayBuffer> | number | Error>): HomeserverEndpointDeps {
  return {
    relays: Object.keys(answers),
    timeoutMs: 1000,
    fetchRelay: vi.fn(async (url: URL) => {
      const answer = answers[url.origin];
      if (answer instanceof Error) throw answer;
      if (typeof answer === 'number') return new Response(null, { status: answer });
      return new Response(answer, { status: 200 });
    }),
  };
}

describe('homeserver endpoint from Pkarr', () => {
  it('verifies a real relay answer and reads its HTTPS hostname', () => {
    const verified = verifySignedPacket(
      new Uint8Array(STAGING_RELAY_ANSWER),
      PublicKey.from(STAGING_HOMESERVER).toUint8Array(),
    );
    expect(verified).not.toBeNull();
    expect(httpsOriginFromPacket(verified!.packet, STAGING_HOMESERVER)).toBe('https://homeserver.staging.pubky.app');
  });

  it('refuses a tampered packet and a packet signed by another key', () => {
    const tampered = new Uint8Array(STAGING_RELAY_ANSWER);
    tampered[tampered.length - 20] ^= 1;
    expect(verifySignedPacket(tampered, PublicKey.from(STAGING_HOMESERVER).toUint8Array())).toBeNull();
    expect(
      verifySignedPacket(new Uint8Array(STAGING_RELAY_ANSWER), Keypair.random().publicKey.toUint8Array()),
    ).toBeNull();
    expect(verifySignedPacket(new Uint8Array(40), PublicKey.from(STAGING_HOMESERVER).toUint8Array())).toBeNull();
  });

  it('resolves the origin from the relays, newest verified record first', async () => {
    const homeserver = Keypair.random();
    const z32 = homeserver.publicKey.z32();
    const older = signedAnswer(homeserver, dnsPacket(z32, [{ priority: 1, target: 'old.example.com' }]), BigInt(1));
    const newer = signedAnswer(homeserver, dnsPacket(z32, [{ priority: 1, target: 'new.example.com' }]), BigInt(2));
    const deps = relayDeps({ 'https://relay-a.example': older, 'https://relay-b.example': newer });
    await expect(resolveHomeserverHttpsOrigin(z32, deps)).resolves.toBe('https://new.example.com');
    expect(deps.fetchRelay).toHaveBeenCalledWith(
      new URL(`https://relay-a.example/${z32}`),
      expect.objectContaining({
        redirect: 'error',
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      }),
    );
  });

  it("ignores a newer record signed by another key, so a relay cannot swap the homeserver's host", async () => {
    const homeserver = Keypair.random();
    const forger = Keypair.random();
    const z32 = homeserver.publicKey.z32();
    const genuine = signedAnswer(homeserver, dnsPacket(z32, [{ priority: 1, target: 'hs.example.com' }]), BigInt(1));
    const forged = signedAnswer(forger, dnsPacket(z32, [{ priority: 1, target: 'attacker.example' }]), BigInt(9));
    const deps = relayDeps({ 'https://relay-a.example': genuine, 'https://relay-b.example': forged });
    await expect(resolveHomeserverHttpsOrigin(z32, deps)).resolves.toBe('https://hs.example.com');
  });

  it('returns null when no relay answers with a verified record or the key is non-canonical', async () => {
    const z32 = Keypair.random().publicKey.z32();
    const forged = signedAnswer(Keypair.random(), dnsPacket(z32, [{ priority: 1, target: 'hs.example.com' }]));
    const deps = relayDeps({
      'https://relay-a.example': 404,
      'https://relay-b.example': new Error('offline'),
      'https://relay-c.example': forged,
      'https://relay-d.example': new Uint8Array(2000),
    });
    await expect(resolveHomeserverHttpsOrigin(z32, deps)).resolves.toBeNull();
    const untouchedDeps = relayDeps({ 'https://relay-a.example': 404 });
    await expect(resolveHomeserverHttpsOrigin('not-a-key', untouchedDeps)).resolves.toBeNull();
    await expect(resolveHomeserverHttpsOrigin(`pk:${z32}`, untouchedDeps)).resolves.toBeNull();
    expect(untouchedDeps.fetchRelay).not.toHaveBeenCalled();
  });

  it('cancels unread relay response bodies on non-200 answers', async () => {
    let cancelled = false;
    const deps: HomeserverEndpointDeps = {
      relays: ['https://relay-a.example'],
      timeoutMs: 1000,
      fetchRelay: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            cancel() {
              cancelled = true;
            },
          }),
          { status: 503 },
        ),
    };

    await expect(resolveHomeserverHttpsOrigin(Keypair.random().publicKey.z32(), deps)).resolves.toBeNull();
    expect(cancelled).toBe(true);
  });

  it('aborts and cancels a stalled relay body stream when timeoutMs elapses', async () => {
    let cancelled = false;
    const deps: HomeserverEndpointDeps = {
      relays: ['https://relay-a.example'],
      timeoutMs: 40,
      fetchRelay: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            cancel() {
              cancelled = true;
            },
          }),
          { status: 200 },
        ),
    };

    await expect(resolveHomeserverHttpsOrigin(Keypair.random().publicKey.z32(), deps)).resolves.toBeNull();
    expect(cancelled).toBe(true);
  });

  it("stops reading a relay's endless answer at the record size and cancels it", async () => {
    let pulledBytes = 0;
    let cancelled = false;
    const deps: HomeserverEndpointDeps = {
      relays: ['https://relay-a.example'],
      timeoutMs: 1000,
      fetchRelay: async () =>
        new Response(
          new ReadableStream<Uint8Array>(
            {
              pull(controller) {
                pulledBytes += 256;
                controller.enqueue(new Uint8Array(256));
              },
              cancel() {
                cancelled = true;
              },
            },
            { highWaterMark: 0 },
          ),
          { status: 200, headers: { 'content-length': '100' } },
        ),
    };

    await expect(resolveHomeserverHttpsOrigin(Keypair.random().publicKey.z32(), deps)).resolves.toBeNull();

    expect(pulledBytes).toBeLessThanOrEqual(1072 + 256);
    expect(cancelled).toBe(true);
  });

  it('picks the lowest-priority usable service record and skips IP literals', () => {
    const z32 = Keypair.random().publicKey.z32();
    const packet = dnsPacket(z32, [
      { priority: 20, target: 'backup.example.com' },
      { priority: 5, target: 'primary.example.com', params: [[3, [0x01, 0xbb]]] },
      { priority: 2, target: '10.0.0.8' },
      { priority: 1, target: '', params: [[3, [0x18, 0x8f]]] },
    ]);
    expect(httpsOriginFromPacket(packet, z32)).toBe('https://primary.example.com');
  });

  it.each<[string, ServiceRecord]>([
    ['an IP-only endpoint', { priority: 1, target: '' }],
    ['an IPv4 literal target', { priority: 1, target: '127.0.0.1' }],
    ['a shorthand IPv4 target', { priority: 1, target: '127.1' }],
    ['a hex IPv4 target', { priority: 1, target: '0x7f.0.0.1' }],
    ['a numeric TLD host', { priority: 1, target: 'hs.123' }],
    ['another Pkarr key', { priority: 1, target: 'ybndrfg8ejkmcpqxot1uwisza345h769ybndrfg8ejkmcpqxot1u' }],
    ['a single-label host', { priority: 1, target: 'localhost' }],
    ['a port other than 443', { priority: 1, target: 'hs.example.com', params: [[3, [0x18, 0x8e]]] }],
    [
      'duplicate port params',
      {
        priority: 1,
        target: 'hs.example.com',
        params: [
          [3, [0x01, 0xbb]],
          [3, [0x18, 0x8e]],
        ],
      },
    ],
    [
      'unsorted service params',
      {
        priority: 1,
        target: 'hs.example.com',
        params: [
          [3, [0x01, 0xbb]],
          [1, [0x02, 0x68, 0x32]],
        ],
      },
    ],
    ['an alias record', { priority: 0, target: 'hs.example.com' }],
    ['a record of another name', { owner: 'other.example', priority: 1, target: 'hs.example.com' }],
    ['a record of another type', { type: 1, priority: 1, target: 'hs.example.com' }],
    ['a record of a non-IN class', { rrClass: 3, priority: 1, target: 'hs.example.com' }],
    ['a host with an invalid label', { priority: 1, target: 'hs_1.example.com' }],
  ])('offers no endpoint for %s', (_label, record) => {
    const z32 = Keypair.random().publicKey.z32();
    expect(httpsOriginFromPacket(dnsPacket(z32, [record]), z32)).toBeNull();
  });

  it('refuses a truncated, looping, compressed TargetName, embedded-dot wire label, or over-length DNS packet', () => {
    const z32 = Keypair.random().publicKey.z32();
    const packet = dnsPacket(z32, [{ priority: 1, target: 'hs.example.com' }]);
    expect(httpsOriginFromPacket(packet.subarray(0, packet.length - 3), z32)).toBeNull();
    const loop = new Uint8Array([0, 0, 0x80, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0xc0, 12]);
    expect(httpsOriginFromPacket(loop, z32)).toBeNull();
    const overlongTarget = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(63)}.com`;
    expect(overlongTarget.length).toBeGreaterThan(253);
    expect(httpsOriginFromPacket(dnsPacket(z32, [{ priority: 1, target: overlongTarget }]), z32)).toBeNull();

    // RFC 9460 §2.2 / RFC 3597 §4: TargetName MUST NOT use DNS name compression pointers.
    const compressedTargetData = [...u16(1), 0xc0, 12];
    const compressedTargetPacket = Uint8Array.from([
      ...u16(0),
      ...u16(0x8000),
      ...u16(0),
      ...u16(1),
      ...u16(0),
      ...u16(0),
      ...encodeName(z32),
      ...u16(65),
      ...u16(1),
      0,
      0,
      0x0e,
      0x10,
      ...u16(compressedTargetData.length),
      ...compressedTargetData,
    ]);
    expect(httpsOriginFromPacket(compressedTargetPacket, z32)).toBeNull();

    // A single DNS wire label containing an embedded '.' must not masquerade as a two-label hostname.
    const embeddedDotLabel = Buffer.from('example.com', 'ascii');
    const embeddedDotData = [...u16(1), embeddedDotLabel.length, ...embeddedDotLabel, 0];
    const embeddedDotPacket = Uint8Array.from([
      ...u16(0),
      ...u16(0x8000),
      ...u16(0),
      ...u16(1),
      ...u16(0),
      ...u16(0),
      ...encodeName(z32),
      ...u16(65),
      ...u16(1),
      0,
      0,
      0x0e,
      0x10,
      ...u16(embeddedDotData.length),
      ...embeddedDotData,
    ]);
    expect(httpsOriginFromPacket(embeddedDotPacket, z32)).toBeNull();
  });

  it('enforces RFC 9460 mandatory, no-default-alpn, alpn, and reserved key 65535 rules', () => {
    const z32 = Keypair.random().publicKey.z32();
    const alpn = (ids: string[]) => ids.flatMap((id) => [id.length, ...Buffer.from(id, 'ascii')]);

    // Supported mandatory param (port 443) present -> accepted.
    expect(
      httpsOriginFromPacket(
        dnsPacket(z32, [
          {
            priority: 1,
            target: 'ok.example.com',
            params: [
              [0, u16(3)],
              [3, u16(443)],
            ],
          },
        ]),
        z32,
      ),
    ).toBe('https://ok.example.com');

    // no-default-alpn with http/1.1 in alpn -> accepted.
    expect(
      httpsOriginFromPacket(
        dnsPacket(z32, [
          {
            priority: 1,
            target: 'http11.example.com',
            params: [
              [1, alpn(['h2', 'http/1.1'])],
              [2, []],
            ],
          },
        ]),
        z32,
      ),
    ).toBe('https://http11.example.com');

    // Lower-priority HTTP/3-only RR (no-default-alpn without http/1.1) skipped in favor of higher-priority fallback.
    expect(
      httpsOriginFromPacket(
        dnsPacket(z32, [
          {
            priority: 1,
            target: 'h3-only.example.com',
            params: [
              [1, alpn(['h3'])],
              [2, []],
            ],
          },
          { priority: 10, target: 'fallback.example.com' },
        ]),
        z32,
      ),
    ).toBe('https://fallback.example.com');

    // Rejected invalid / incompatible SvcParam combinations.
    const rejected: ServiceRecord[] = [
      // Unsupported mandatory key (5 = ech)
      {
        priority: 1,
        target: 'ech.example.com',
        params: [
          [0, u16(5)],
          [5, [0x01]],
        ],
      },
      // Mandatory key missing from RR
      { priority: 1, target: 'missing.example.com', params: [[0, u16(3)]] },
      // Empty / odd-length / unsorted / self-referencing mandatory param
      { priority: 1, target: 'empty-mand.example.com', params: [[0, []]] },
      { priority: 1, target: 'odd-mand.example.com', params: [[0, [0x00]]] },
      {
        priority: 1,
        target: 'unsorted-mand.example.com',
        params: [
          [0, [...u16(3), ...u16(1)]],
          [1, alpn(['http/1.1'])],
          [3, u16(443)],
        ],
      },
      { priority: 1, target: 'self-mand.example.com', params: [[0, u16(0)]] },
      // no-default-alpn without alpn, with non-empty value, or without http/1.1
      { priority: 1, target: 'no-alpn.example.com', params: [[2, []]] },
      {
        priority: 1,
        target: 'nonempty-no-default.example.com',
        params: [
          [1, alpn(['http/1.1'])],
          [2, [0x00]],
        ],
      },
      {
        priority: 1,
        target: 'h2-only.example.com',
        params: [
          [1, alpn(['h2'])],
          [2, []],
        ],
      },
      // Reserved invalid SvcParam key 65535
      { priority: 1, target: 'invalid-key.example.com', params: [[65535, []]] },
      // Malformed ipv4hint length
      { priority: 1, target: 'bad-v4.example.com', params: [[4, [1, 2, 3]]] },
    ];
    for (const record of rejected) {
      expect(httpsOriginFromPacket(dnsPacket(z32, [record]), z32)).toBeNull();
    }
  });
});
