import { isIP } from 'node:net';
import {
  canonicalCliGrantProofPath,
  CLI_GRANT_PROOF_PATH_PREFIX,
} from '@/core/services/marketplace/marketplace-cli-grant-proof-uri';
import { checkDnsSafety } from '@/core/services/nextjs/nextjs.utils';
import { isIpSafe } from '@/libs/network/network';

export class HomeserverFetchDenied extends Error {
  constructor() {
    super('homeserver_proof_invalid');
    this.name = 'HomeserverFetchDenied';
  }
}

export function assertSafeHomeserverUrl(url: URL): void {
  if (url.protocol !== 'https:') throw new HomeserverFetchDenied();
  if (url.username !== '' || url.password !== '') throw new HomeserverFetchDenied();
  if (url.search !== '' || url.hash !== '') throw new HomeserverFetchDenied();
  if (url.port !== '' && url.port !== '443') throw new HomeserverFetchDenied();
  const hostname = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;
  if (isIP(hostname)) throw new HomeserverFetchDenied();
}

export async function assertSafeHomeserverTarget(url: URL): Promise<void> {
  assertSafeHomeserverUrl(url);
  const dns = await checkDnsSafety(url.hostname);
  if (!dns.ok) throw new HomeserverFetchDenied();
  if (dns.addresses.some(({ address }) => !isIpSafe(address))) throw new HomeserverFetchDenied();
}

export const CLI_PROOF_PATH_PREFIX = CLI_GRANT_PROOF_PATH_PREFIX;

export function proofPath(challengeId: string): string {
  const path = canonicalCliGrantProofPath(challengeId);
  if (!path) {
    throw new HomeserverFetchDenied();
  }
  return path;
}

/**
 * Validates that the configured homeserver origin is a bare HTTPS origin
 * (no path prefix, query, fragment, userinfo, non-443 port, or IP literal)
 * and builds the pinned canonical `cli-grant-proofs` URL.
 */
export function buildCanonicalHomeserverProofUrl(rawOrigin: string, challengeId: string): URL {
  if (/\s|[?#\\@]/.test(rawOrigin)) {
    throw new HomeserverFetchDenied();
  }
  let origin: URL;
  try {
    origin = new URL(rawOrigin);
  } catch {
    throw new HomeserverFetchDenied();
  }
  assertSafeHomeserverUrl(origin);
  if (origin.pathname !== '' && origin.pathname !== '/') {
    throw new HomeserverFetchDenied();
  }
  const normalizedRaw = rawOrigin.replace(/\/$/, '').toLowerCase();
  if (normalizedRaw !== origin.origin && normalizedRaw !== `${origin.origin}:443`) {
    throw new HomeserverFetchDenied();
  }
  const expectedPath = proofPath(challengeId);
  const url = new URL(expectedPath, origin.origin);
  assertSafeHomeserverUrl(url);
  if (url.origin !== origin.origin || url.pathname !== expectedPath || url.href !== `${origin.origin}${expectedPath}`) {
    throw new HomeserverFetchDenied();
  }
  return url;
}
