import { isIP } from 'node:net';
import { ed25519 } from '@noble/curves/ed25519.js';
import { PublicKey } from '@synonymdev/pubky';
import { readBodyWithin } from '@/libs/media/image-bytes';

const SIGNATURE_BYTES = 64;
const TIMESTAMP_BYTES = 8;
/** Pkarr caps a record's DNS packet at 1000 bytes; a relay answers signature, timestamp and packet. */
const MAX_PACKET_BYTES = 1000;
const MAX_RELAY_BODY_BYTES = SIGNATURE_BYTES + TIMESTAMP_BYTES + MAX_PACKET_BYTES;
const DNS_HEADER_BYTES = 12;
const DNS_CLASS_IN = 1;
const DNS_TYPE_SVCB = 64;
const DNS_TYPE_HTTPS = 65;
const SVC_PARAM_MANDATORY = 0;
const SVC_PARAM_ALPN = 1;
const SVC_PARAM_NO_DEFAULT_ALPN = 2;
const SVC_PARAM_PORT = 3;
const SVC_PARAM_IPV4HINT = 4;
const SVC_PARAM_IPV6HINT = 6;
const SVC_PARAM_INVALID = 65535;
const SUPPORTED_SVC_PARAMS = new Set([
  SVC_PARAM_ALPN,
  SVC_PARAM_NO_DEFAULT_ALPN,
  SVC_PARAM_PORT,
  SVC_PARAM_IPV4HINT,
  SVC_PARAM_IPV6HINT,
]);
const MAX_NAME_POINTER_HOPS = 16;
const MAX_DNS_NAME_LENGTH = 253;
const HOSTNAME_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

// exported for unit tests
export type HomeserverEndpointDeps = {
  relays: readonly string[];
  fetchRelay: (url: URL, init: RequestInit) => Promise<Response>;
  timeoutMs: number;
};

/**
 * The HTTPS origin a homeserver publishes in its own Pkarr record, or `null` when no relay
 * returns a record signed by that key with a usable endpoint.
 *
 * Every relay is asked; only packets whose signature verifies against `homeserverZ32` count,
 * and the most recent one wins. The endpoint is the lowest-priority HTTPS (or SVCB) service
 * record for the key whose target is a DNS hostname on port 443: records naming the root (an
 * IP-only endpoint), an IP literal, another Pkarr key, a single-label host or another port are
 * skipped. The hostname still has to pass the caller's canonical origin and SSRF checks before
 * anything connects to it.
 */
export async function resolveHomeserverHttpsOrigin(
  homeserverZ32: string,
  deps: HomeserverEndpointDeps,
): Promise<string | null> {
  let parsedKey: PublicKey;
  try {
    parsedKey = PublicKey.from(homeserverZ32);
  } catch {
    return null;
  }
  const canonicalZ32 = parsedKey.z32();
  if (canonicalZ32 !== homeserverZ32) return null;
  const publicKey = parsedKey.toUint8Array();

  const answers = await Promise.allSettled(deps.relays.map((relay) => readRelay(relay, canonicalZ32, deps)));
  let latest: { timestamp: bigint; packet: Uint8Array } | null = null;
  for (const answer of answers) {
    if (answer.status !== 'fulfilled' || answer.value === null) continue;
    const verified = verifySignedPacket(answer.value, publicKey);
    if (verified && (latest === null || verified.timestamp > latest.timestamp)) latest = verified;
  }
  return latest ? httpsOriginFromPacket(latest.packet, canonicalZ32) : null;
}

async function readRelay(relay: string, z32: string, deps: HomeserverEndpointDeps): Promise<Uint8Array | null> {
  const url = new URL(`${relay.replace(/\/+$/, '')}/${z32}`);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const signal = AbortSignal.timeout(deps.timeoutMs);
  const response = await deps.fetchRelay(url, {
    method: 'GET',
    redirect: 'error',
    cache: 'no-store',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    signal,
  });
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  return await readBodyWithin(response, MAX_RELAY_BODY_BYTES, signal);
}

// exported for unit tests
/**
 * A relay's answer (`signature ‖ timestamp ‖ packet`), checked against the key: the signature
 * covers the BEP 44 encoding `3:seqi<timestamp>e1:v<length>:<packet>`, as Pkarr signs it.
 */
export function verifySignedPacket(
  body: Uint8Array,
  publicKey: Uint8Array,
): { timestamp: bigint; packet: Uint8Array } | null {
  if (body.length < SIGNATURE_BYTES + TIMESTAMP_BYTES || body.length > MAX_RELAY_BODY_BYTES) return null;
  const signature = body.subarray(0, SIGNATURE_BYTES);
  const timestamp = new DataView(body.buffer, body.byteOffset + SIGNATURE_BYTES, TIMESTAMP_BYTES).getBigUint64(0);
  const packet = body.subarray(SIGNATURE_BYTES + TIMESTAMP_BYTES);
  const prefix = new TextEncoder().encode(`3:seqi${timestamp}e1:v${packet.length}:`);
  const signable = new Uint8Array(prefix.length + packet.length);
  signable.set(prefix);
  signable.set(packet, prefix.length);
  try {
    return ed25519.verify(signature, signable, publicKey) ? { timestamp, packet } : null;
  } catch {
    return null;
  }
}

// exported for unit tests
/** The HTTPS origin of a homeserver's DNS packet (see {@link resolveHomeserverHttpsOrigin}), or `null`. */
export function httpsOriginFromPacket(packet: Uint8Array, homeserverZ32: string): string | null {
  if (packet.length < DNS_HEADER_BYTES) return null;
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  const questionCount = view.getUint16(4);
  const answerCount = view.getUint16(6);
  let offset = DNS_HEADER_BYTES;
  for (let index = 0; index < questionCount; index += 1) {
    const question = readName(packet, offset);
    if (!question || question.next + 4 > packet.length) return null;
    offset = question.next + 4;
  }

  const services: { priority: number; hostname: string }[] = [];
  for (let index = 0; index < answerCount; index += 1) {
    const owner = readName(packet, offset);
    if (!owner || owner.next + 10 > packet.length) return null;
    const type = view.getUint16(owner.next);
    const rrClass = view.getUint16(owner.next + 2);
    const dataStart = owner.next + 10;
    const dataEnd = dataStart + view.getUint16(owner.next + 8);
    if (dataEnd > packet.length) return null;
    offset = dataEnd;
    if (
      (type !== DNS_TYPE_HTTPS && type !== DNS_TYPE_SVCB) ||
      rrClass !== DNS_CLASS_IN ||
      owner.labels.length !== 1 ||
      owner.labels[0] !== homeserverZ32
    ) {
      continue;
    }
    const service = readServiceRecord(packet, view, dataStart, dataEnd);
    if (service) services.push(service);
  }

  services.sort((left, right) => left.priority - right.priority);
  return services.length > 0 ? `https://${services[0].hostname}` : null;
}

function readAlpnIds(packet: Uint8Array, start: number, end: number): string[] | null {
  if (start >= end) return null;
  const ids: string[] = [];
  let offset = start;
  while (offset < end) {
    const length = packet[offset];
    if (length === 0 || offset + 1 + length > end) return null;
    ids.push(String.fromCharCode(...packet.subarray(offset + 1, offset + 1 + length)));
    offset += 1 + length;
  }
  return ids;
}

function readMandatoryKeys(view: DataView, start: number, end: number): number[] | null {
  const length = end - start;
  if (length === 0 || length % 2 !== 0) return null;
  const keys: number[] = [];
  let previousKey = -1;
  for (let offset = start; offset < end; offset += 2) {
    const key = view.getUint16(offset);
    if (key <= previousKey || !SUPPORTED_SVC_PARAMS.has(key)) return null;
    previousKey = key;
    keys.push(key);
  }
  return keys;
}

function readServiceRecord(
  packet: Uint8Array,
  view: DataView,
  start: number,
  end: number,
): { priority: number; hostname: string } | null {
  if (start + 2 > end) return null;
  const priority = view.getUint16(start);
  // Priority 0 is AliasMode: it names another service, not an endpoint.
  if (priority === 0) return null;
  // RFC 9460 §2.2 / RFC 3597 §4: TargetName MUST be uncompressed wire format inside RDATA.
  const target = readName(packet, start + 2, { allowCompression: false, limit: end });
  if (!target || target.next > end) return null;
  let offset = target.next;
  let previousKey = -1;
  let mandatoryKeys: number[] | null = null;
  let alpnIds: string[] | null = null;
  let noDefaultAlpn = false;
  const seenKeys = new Set<number>();
  while (offset < end) {
    if (offset + 4 > end) return null;
    const key = view.getUint16(offset);
    if (key === SVC_PARAM_INVALID || key <= previousKey) return null;
    previousKey = key;
    seenKeys.add(key);
    const length = view.getUint16(offset + 2);
    const valueStart = offset + 4;
    const valueEnd = valueStart + length;
    if (valueEnd > end) return null;
    if (key === SVC_PARAM_MANDATORY) {
      mandatoryKeys = readMandatoryKeys(view, valueStart, valueEnd);
      if (!mandatoryKeys) return null;
    } else if (key === SVC_PARAM_ALPN) {
      alpnIds = readAlpnIds(packet, valueStart, valueEnd);
      if (!alpnIds) return null;
    } else if (key === SVC_PARAM_NO_DEFAULT_ALPN) {
      if (length !== 0) return null;
      noDefaultAlpn = true;
    } else if (key === SVC_PARAM_PORT) {
      if (length !== 2 || view.getUint16(valueStart) !== 443) return null;
    } else if (key === SVC_PARAM_IPV4HINT) {
      if (length === 0 || length % 4 !== 0) return null;
    } else if (key === SVC_PARAM_IPV6HINT) {
      if (length === 0 || length % 16 !== 0) return null;
    }
    offset = valueEnd;
  }
  if (mandatoryKeys && mandatoryKeys.some((key) => !seenKeys.has(key))) return null;
  if (noDefaultAlpn && (!alpnIds || !alpnIds.includes('http/1.1'))) return null;
  return isDnsHostname(target.labels) ? { priority, hostname: target.name } : null;
}

function isDnsHostname(labels: readonly string[]): boolean {
  if (labels.length < 2 || !labels.every((label) => HOSTNAME_LABEL.test(label))) return false;
  if (/^\d+$/.test(labels[labels.length - 1])) return false;
  const name = labels.join('.');
  if (name.length > MAX_DNS_NAME_LENGTH || isIP(name) !== 0) return false;
  // Reject shorthand, hex, or octal IPv4 forms that WHATWG URL normalizes to an IP literal.
  try {
    const parsed = new URL(`https://${name}`);
    return parsed.hostname === name && isIP(parsed.hostname) === 0;
  } catch {
    return false;
  }
}

/** A DNS name at `offset`, lower case and without the root dot, and where the record continues after it. */
function readName(
  packet: Uint8Array,
  offset: number,
  options?: { allowCompression?: boolean; limit?: number },
): { labels: string[]; name: string; next: number } | null {
  const allowCompression = options?.allowCompression ?? true;
  const limit = options?.limit ?? packet.length;
  const labels: string[] = [];
  let totalLength = 0;
  let position = offset;
  let next: number | null = null;
  let hops = 0;
  for (;;) {
    if (position >= limit) return null;
    const length = packet[position];
    if (length === 0) {
      position += 1;
      break;
    }
    if ((length & 0xc0) === 0xc0) {
      if (!allowCompression || position + 1 >= limit || ++hops > MAX_NAME_POINTER_HOPS) return null;
      next ??= position + 2;
      position = ((length & 0x3f) << 8) | packet[position + 1];
      continue;
    }
    if ((length & 0xc0) !== 0) return null;
    const labelEnd = position + 1 + length;
    if (labelEnd > limit) return null;
    totalLength += length + (labels.length > 0 ? 1 : 0);
    if (totalLength > MAX_DNS_NAME_LENGTH) return null;
    labels.push(String.fromCharCode(...packet.subarray(position + 1, labelEnd)).toLowerCase());
    position = labelEnd;
  }
  return { labels, name: labels.join('.'), next: next ?? position };
}
