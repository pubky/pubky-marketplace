import { Client, Pubky, PublicKey } from '@synonymdev/pubky';
import { z } from 'zod';
import { buildCanonicalCliGrantProofUri } from '@/core/services/marketplace/marketplace-cli-grant-proof-uri';
import { getHomeserver, getHomeserverUrl, getPkarrRelays, getTestnet } from '@/libs/runtime-config/runtime-config';
import type { CliGrantConfig } from './config';
import { canonicalJson, encodeBase64Url, sha256Bytes } from './crypto';
import { assertSafeHomeserverTarget, buildCanonicalHomeserverProofUrl, HomeserverFetchDenied } from './ssrf';

const PROOF_BODY_LIMIT = 16 * 1024;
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
  resolveHomeserverZ32: (pubky: string) => Promise<string | null>;
  homeserverHttpsOrigin: () => string;
  configuredHomeserverZ32: () => string;
  fetchProof: (url: URL, init: RequestInit) => Promise<Response>;
  checkTarget: (url: URL) => Promise<void>;
};

let cachedPubkyClient: { key: string; client: Pubky } | null = null;

function getConfiguredPubky(): Pubky {
  const testnet = getTestnet();
  const relays = getPkarrRelays();
  const key = JSON.stringify({ testnet, relays });
  if (cachedPubkyClient?.key === key) return cachedPubkyClient.client;
  const client = testnet ? Pubky.testnet() : Pubky.withClient(new Client({ pkarr: { relays } }));
  cachedPubkyClient = { key, client };
  return client;
}

// exported for unit tests
export function resetHomeserverProofClientForTests(): void {
  cachedPubkyClient = null;
}

// exported for unit tests
export async function resolveHomeserverZ32Default(pubky: string): Promise<string | null> {
  const user = PublicKey.from(pubky);
  const resolved = await getConfiguredPubky().getHomeserverOf(user);
  return resolved?.z32() ?? null;
}

const defaultDeps: HomeserverProofDeps = {
  resolveHomeserverZ32: resolveHomeserverZ32Default,
  homeserverHttpsOrigin: () => getHomeserverUrl(),
  configuredHomeserverZ32: () => getHomeserver(),
  fetchProof: (url, init) => fetch(url, init),
  checkTarget: assertSafeHomeserverTarget,
};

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
    const resolved = await deps.resolveHomeserverZ32(pubky);
    if (!resolved || resolved !== deps.configuredHomeserverZ32()) {
      throw new HomeserverFetchDenied();
    }
    const url = buildCanonicalHomeserverProofUrl(deps.homeserverHttpsOrigin(), challengeId);
    await deps.checkTarget(url);
    const response = await deps.fetchProof(url, {
      method: 'GET',
      headers: { 'pubky-host': pubky, accept: 'application/json' },
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(config.homeserverFetchTimeoutMs),
    });
    if (response.status !== 200) throw new HomeserverFetchDenied();
    const text = await response.text();
    if (Buffer.byteLength(text) > PROOF_BODY_LIMIT) throw new HomeserverFetchDenied();
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new HomeserverFetchDenied();
    }
  } catch (error) {
    if (error instanceof HomeserverFetchDenied) throw error;
    throw new HomeserverFetchDenied();
  }
}
