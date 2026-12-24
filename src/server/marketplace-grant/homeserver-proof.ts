import { Client, Pubky, PublicKey } from '@synonymdev/pubky';
import { Agent, fetch as undiciFetch } from 'undici';
import { z } from 'zod';
import { buildCanonicalCliGrantProofUri } from '@/core/services/marketplace/marketplace-cli-grant-proof-uri';
import { importImageSafeLookup } from '@/core/services/nextjs/import-image/import-image';
import { readBodyWithin } from '@/libs/media/image-bytes';
import {
  getHomeserver,
  getHomeserverUrl,
  getPkarrRelays,
  getStoreMode,
  getStoreSeller,
} from '@/libs/runtime-config/runtime-config';
import type { CliGrantConfig } from './config';
import { canonicalJson, encodeBase64Url, sha256Bytes } from './crypto';
import { resolveHomeserverHttpsOrigin } from './homeserver-endpoint';
import { assertSafeHomeserverTarget, buildCanonicalHomeserverProofUrl, HomeserverFetchDenied } from './ssrf';

const PROOF_BODY_LIMIT = 16 * 1024;
const DEFAULT_PKARR_TIMEOUT_MS = 5000;
export const PROOF_DOMAIN = 'shop-bff/cli-grant-homeserver-pop/v1';

export type ExpectedProof = {
  aud: string;
  challenge_id: string;
  domain: typeof PROOF_DOMAIN;
  exp: number;
  iat: number;
  nonce_hash: string;
  pubky: string;
  result_cpk: string;
  result_delivery_id: string;
};

const proofSchema = z
  .object({
    aud: z.string(),
    challenge_id: z.string(),
    domain: z.literal(PROOF_DOMAIN),
    exp: z.number().int(),
    iat: z.number().int(),
    nonce_hash: z.string(),
    pubky: z.string(),
    result_cpk: z.string(),
    result_delivery_id: z.string(),
  })
  .strict();

export function proofUri(pubky: string, challengeId: string): string {
  const canonical = buildCanonicalCliGrantProofUri(pubky, challengeId);
  if (!canonical) throw new HomeserverFetchDenied();
  return canonical;
}

export function expectedProofDocument(input: {
  aud: string;
  challengeId: string;
  exp: number;
  iat: number;
  nonce: Uint8Array;
  pubky: string;
  resultCpk: string;
  resultDeliveryId: string;
}): ExpectedProof {
  return {
    aud: input.aud,
    challenge_id: input.challengeId,
    domain: PROOF_DOMAIN,
    exp: input.exp,
    iat: input.iat,
    nonce_hash: encodeBase64Url(sha256Bytes(input.nonce)),
    pubky: input.pubky,
    result_cpk: input.resultCpk,
    result_delivery_id: input.resultDeliveryId,
  };
}

export function parseProofDocument(value: unknown): ExpectedProof {
  try {
    return proofSchema.parse(value);
  } catch {
    throw new HomeserverFetchDenied();
  }
}

export function assertProofMatches(parsed: unknown, expected: ExpectedProof): void {
  if (canonicalJson(parsed) !== canonicalJson(expected)) throw new HomeserverFetchDenied();
}

export type HomeserverProofDeps = {
  /** The homeserver the user's own signed Pkarr record names, read through the configured relays. */
  resolveHomeserverZ32: (pubky: string, timeoutMs: number) => Promise<string | null>;
  homeserverHttpsOrigin: () => string;
  configuredHomeserverZ32: () => string;
  /** Whether a user on another homeserver than the configured one may prove a session (store mode). */
  acceptsUserHomeserver: () => boolean;
  /** The HTTPS origin a homeserver key publishes in its own signed Pkarr record. */
  resolveHomeserverHttpsOrigin: (homeserverZ32: string, timeoutMs: number) => Promise<string | null>;
  fetchProof: (url: URL, init: RequestInit) => Promise<Response>;
  checkTarget: (url: URL) => Promise<void>;
};

/**
 * Connects only to addresses that pass the SSRF check at connect time, so a hostname that answered
 * the preflight check with a public address cannot rebind to an internal one for the request.
 */
const PINNED_DISPATCHER = new Agent({ connect: { lookup: importImageSafeLookup } });

// exported for unit tests
/** `fetch` through {@link PINNED_DISPATCHER}. */
export async function fetchPinned(url: URL, init: RequestInit): Promise<Response> {
  return (await undiciFetch(url, {
    method: init.method,
    headers: init.headers as Record<string, string>,
    redirect: 'error',
    cache: init.cache,
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    signal: init.signal,
    dispatcher: PINNED_DISPATCHER,
  })) as unknown as Response;
}

/** Whether this deployment accepts proofs from any homeserver named by the user's Pkarr record. */
export function acceptsUserHomeserver(): boolean {
  return getStoreSeller() !== undefined || getStoreMode() === 'single_seller';
}

let cachedPubkyClient: { key: string; client: Pubky } | null = null;

function getConfiguredPubky(timeoutMs: number): Pubky {
  const relays = getPkarrRelays();
  const key = JSON.stringify({ relays, requestTimeout: timeoutMs });
  if (cachedPubkyClient?.key === key) return cachedPubkyClient.client;
  const client = Pubky.withClient(new Client({ pkarr: { relays, requestTimeout: timeoutMs } }));
  cachedPubkyClient = { key, client };
  return client;
}

// exported for unit tests
export function resetHomeserverProofClientForTests(): void {
  cachedPubkyClient = null;
}

// exported for unit tests
export async function resolveHomeserverZ32Default(
  pubky: string,
  timeoutMs = DEFAULT_PKARR_TIMEOUT_MS,
): Promise<string | null> {
  const user = PublicKey.from(pubky);
  const resolved = await getConfiguredPubky(timeoutMs).getHomeserverOf(user);
  return resolved?.z32() ?? null;
}

const defaultDeps: HomeserverProofDeps = {
  resolveHomeserverZ32: resolveHomeserverZ32Default,
  homeserverHttpsOrigin: () => getHomeserverUrl(),
  configuredHomeserverZ32: () => getHomeserver(),
  acceptsUserHomeserver,
  resolveHomeserverHttpsOrigin: (homeserverZ32, timeoutMs) =>
    resolveHomeserverHttpsOrigin(homeserverZ32, {
      relays: getPkarrRelays(),
      fetchRelay: (url, init) => fetch(url, init),
      timeoutMs,
    }),
  fetchProof: fetchPinned,
  checkTarget: assertSafeHomeserverTarget,
};

function remainingTimeoutMs(deadline: number): number {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new HomeserverFetchDenied();
  return remaining;
}

async function withDeadline<T>(promise: Promise<T>, deadline: number): Promise<T> {
  const remaining = remainingTimeoutMs(deadline);
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Prevent an unhandled rejection if the underlying operation settles after the deadline fires.
  promise.catch(() => undefined);
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new HomeserverFetchDenied()), remaining);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Reads the proof document from the homeserver the user's own signed Pkarr record names.
 *
 * Full Pubky Market deployments accept only the configured homeserver, at its configured URL.
 * A store also accepts any other homeserver the user's record names, at the origin that
 * homeserver's own signed record publishes (`resolveHomeserverHttpsOrigin`). Either way the origin
 * and canonical proof path are validated (`buildCanonicalHomeserverProofUrl`), the request goes
 * over HTTPS on port 443 to a public address (`checkTarget`, and again for the address it connects
 * to), names the user in `pubky-host`, follows no redirect, and shares one end-to-end deadline
 * across Pkarr lookups, target DNS validation, headers, and a streamed {@link PROOF_BODY_LIMIT}-byte
 * read; every failure is a denial.
 */
export async function fetchHomeserverProofDocument(
  config: CliGrantConfig,
  pubky: string,
  challengeId: string,
  deps: HomeserverProofDeps = defaultDeps,
): Promise<unknown> {
  try {
    if (!buildCanonicalCliGrantProofUri(pubky, challengeId)) {
      throw new HomeserverFetchDenied();
    }
    if (!Number.isFinite(config.homeserverFetchTimeoutMs) || config.homeserverFetchTimeoutMs <= 0) {
      throw new HomeserverFetchDenied();
    }
    const deadline = Date.now() + config.homeserverFetchTimeoutMs;
    const resolved = await withDeadline(deps.resolveHomeserverZ32(pubky, config.homeserverFetchTimeoutMs), deadline);
    if (!resolved) throw new HomeserverFetchDenied();
    let originHref: string | null;
    if (resolved === deps.configuredHomeserverZ32()) {
      originHref = deps.homeserverHttpsOrigin();
    } else if (deps.acceptsUserHomeserver()) {
      originHref = await withDeadline(
        deps.resolveHomeserverHttpsOrigin(resolved, remainingTimeoutMs(deadline)),
        deadline,
      );
    } else {
      throw new HomeserverFetchDenied();
    }
    if (!originHref) throw new HomeserverFetchDenied();
    const url = buildCanonicalHomeserverProofUrl(originHref, challengeId);
    await withDeadline(deps.checkTarget(url), deadline);
    const signal = AbortSignal.timeout(remainingTimeoutMs(deadline));
    const response = await deps.fetchProof(url, {
      method: 'GET',
      headers: { 'pubky-host': pubky, accept: 'application/json' },
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal,
    });
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      throw new HomeserverFetchDenied();
    }
    const body = await readBodyWithin(response, PROOF_BODY_LIMIT, signal);
    if (!body) throw new HomeserverFetchDenied();
    try {
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)) as unknown;
    } catch {
      throw new HomeserverFetchDenied();
    }
  } catch (error) {
    if (error instanceof HomeserverFetchDenied) throw error;
    throw new HomeserverFetchDenied();
  }
}
