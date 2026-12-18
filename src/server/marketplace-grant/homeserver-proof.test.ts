/** @vitest-environment node */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CliGrantConfig } from './config';
import { encodeBase64Url, sha256Bytes } from './crypto';
import {
  assertProofMatches,
  expectedProofDocument,
  fetchHomeserverProofDocument,
  type HomeserverProofDeps,
  parseProofDocument,
  proofUri,
  resetHomeserverProofClientForTests,
  resolveHomeserverZ32Default,
} from './homeserver-proof';
import { HomeserverFetchDenied } from './ssrf';

const runtimeMocks = vi.hoisted(() => ({
  testnet: false,
  pkarrRelays: ['https://pkarr.example.one', 'https://pkarr.example.two'],
}));

const pubkyMocks = vi.hoisted(() => ({
  getHomeserverOf: vi.fn(),
  testnetFactory: vi.fn(),
  withClientFactory: vi.fn(),
  clientCtorArgs: [] as unknown[],
}));

vi.mock('@/libs/runtime-config/runtime-config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/libs/runtime-config/runtime-config')>();
  return {
    ...actual,
    getTestnet: () => runtimeMocks.testnet,
    getPkarrRelays: () => runtimeMocks.pkarrRelays,
  };
});

vi.mock('@synonymdev/pubky', () => {
  class MockClient {
    config: unknown;
    constructor(config: unknown) {
      this.config = config;
      pubkyMocks.clientCtorArgs.push(config);
    }
  }
  const instance = { getHomeserverOf: pubkyMocks.getHomeserverOf };
  pubkyMocks.testnetFactory.mockReturnValue(instance);
  pubkyMocks.withClientFactory.mockReturnValue(instance);
  return {
    Client: MockClient,
    PublicKey: { from: (value: string) => ({ z32: () => value }) },
    Pubky: {
      testnet: pubkyMocks.testnetFactory,
      withClient: pubkyMocks.withClientFactory,
    },
  };
});

const config = {
  homeserverFetchTimeoutMs: 5000,
} as CliGrantConfig;

const pubky = 'yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy';
const challengeId = '018f4f36-7a61-7d4e-8f22-3e31ed45d2af';
const nonce = new Uint8Array(32).fill(9);
const expected = expectedProofDocument({
  aud: 'https://shop.example',
  challengeId,
  exp: 1_760_000_060,
  iat: 1_760_000_000,
  nonce,
  pubky,
  resultCpk: pubky,
  resultDeliveryId: encodeBase64Url(new Uint8Array(32).fill(4)),
});

function deps(overrides: Partial<HomeserverProofDeps> = {}): HomeserverProofDeps {
  return {
    resolveHomeserverZ32: async () => 'ufibwbmed6jeq9k4p583go95wofakh9fwpp4k734trq79pd9u1uy',
    homeserverHttpsOrigin: () => 'https://homeserver.example',
    configuredHomeserverZ32: () => 'ufibwbmed6jeq9k4p583go95wofakh9fwpp4k734trq79pd9u1uy',
    fetchProof: async () => new Response(JSON.stringify(expected), { status: 200 }),
    checkTarget: async () => undefined,
    ...overrides,
  };
}

describe('CLI homeserver-session proof fetch', () => {
  it('does not GET when pkarr z32 does not match this deploy', async () => {
    const fetchProof = vi.fn();
    await expect(
      fetchHomeserverProofDocument(
        config,
        pubky,
        challengeId,
        deps({
          resolveHomeserverZ32: async () => 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          fetchProof,
        }),
      ),
    ).rejects.toBeInstanceOf(HomeserverFetchDenied);
    expect(fetchProof).not.toHaveBeenCalled();
  });

  it('does not GET when the SSRF check fails', async () => {
    const fetchProof = vi.fn();
    await expect(
      fetchHomeserverProofDocument(
        config,
        pubky,
        challengeId,
        deps({
          checkTarget: async () => {
            throw new HomeserverFetchDenied();
          },
          fetchProof,
        }),
      ),
    ).rejects.toBeInstanceOf(HomeserverFetchDenied);
    expect(fetchProof).not.toHaveBeenCalled();
  });

  it('GETs with pubky-host and no cookies, then requires JCS equality', async () => {
    const fetchProof = vi.fn(async (url: URL, init: RequestInit) => {
      expect(url.href).toBe(`https://homeserver.example/pub/pubky.app/marketplace/v1/cli-grant-proofs/${challengeId}`);
      expect(url.search).toBe('');
      expect(init.headers).toEqual({ 'pubky-host': pubky, accept: 'application/json' });
      expect(init.redirect).toBe('error');
      return new Response(JSON.stringify(expected), { status: 200 });
    });
    const parsed = await fetchHomeserverProofDocument(config, pubky, challengeId, deps({ fetchProof }));
    expect(parseProofDocument(parsed)).toEqual(expected);
    expect(() => assertProofMatches(parsed, expected)).not.toThrow();
  });

  it('rejects unknown fields', () => {
    expect(() => parseProofDocument({ ...expected, extra: true })).toThrow(HomeserverFetchDenied);
  });

  it('rejects a document that does not JCS-equal the expected object', () => {
    const other = { ...expected, aud: 'https://other.example' };
    expect(() => assertProofMatches(other, expected)).toThrow(HomeserverFetchDenied);
  });

  it('uses a distinct challenge id per call', () => {
    expect(expected.challenge_id).not.toBe(randomUUID());
    expect(expected.nonce_hash).toBe(encodeBase64Url(sha256Bytes(nonce)));
  });

  it('rejects non-canonical pubky or challenge ids in proofUri and before any lookup/fetch', async () => {
    expect(proofUri(pubky, challengeId)).toBe(
      `pubky://${pubky}/pub/pubky.app/marketplace/v1/cli-grant-proofs/${challengeId}`,
    );
    expect(() => proofUri('not-a-pubky', challengeId)).toThrow(HomeserverFetchDenied);
    expect(() => proofUri(pubky, '../shop.json')).toThrow(HomeserverFetchDenied);
    expect(() => proofUri(pubky, challengeId.toUpperCase())).toThrow(HomeserverFetchDenied);

    const resolveHomeserverZ32 = vi.fn(async () => 'ufibwbmed6jeq9k4p583go95wofakh9fwpp4k734trq79pd9u1uy');
    const fetchProof = vi.fn();

    await expect(
      fetchHomeserverProofDocument(config, `${pubky}/evil`, challengeId, deps({ resolveHomeserverZ32, fetchProof })),
    ).rejects.toBeInstanceOf(HomeserverFetchDenied);
    await expect(
      fetchHomeserverProofDocument(
        config,
        pubky,
        challengeId.toUpperCase(),
        deps({ resolveHomeserverZ32, fetchProof }),
      ),
    ).rejects.toBeInstanceOf(HomeserverFetchDenied);
    expect(resolveHomeserverZ32).not.toHaveBeenCalled();
    expect(fetchProof).not.toHaveBeenCalled();
  });

  it.each([
    ['path prefix', 'https://homeserver.example/prefix'],
    ['query smuggling', 'https://homeserver.example?foo=1'],
    ['fragment smuggling', 'https://homeserver.example#frag'],
    ['userinfo smuggling', 'https://user@homeserver.example'],
    ['http downgrade', 'http://homeserver.example'],
  ])('rejects a non-canonical homeserver origin (%s) before checkTarget or fetchProof', async (_label, origin) => {
    const checkTarget = vi.fn();
    const fetchProof = vi.fn();
    await expect(
      fetchHomeserverProofDocument(
        config,
        pubky,
        challengeId,
        deps({ homeserverHttpsOrigin: () => origin, checkTarget, fetchProof }),
      ),
    ).rejects.toBeInstanceOf(HomeserverFetchDenied);
    expect(checkTarget).not.toHaveBeenCalled();
    expect(fetchProof).not.toHaveBeenCalled();
  });
});

describe('configured Pubky client for homeserver proof resolution', () => {
  const resolvedKey = 'ufibwbmed6jeq9k4p583go95wofakh9fwpp4k734trq79pd9u1uy';

  beforeEach(() => {
    resetHomeserverProofClientForTests();
    runtimeMocks.testnet = false;
    runtimeMocks.pkarrRelays = ['https://pkarr.example.one', 'https://pkarr.example.two'];
    pubkyMocks.getHomeserverOf.mockReset().mockResolvedValue({ z32: () => resolvedKey });
    pubkyMocks.testnetFactory.mockClear();
    pubkyMocks.withClientFactory.mockClear();
    pubkyMocks.clientCtorArgs.length = 0;
  });

  afterEach(() => {
    resetHomeserverProofClientForTests();
  });

  it('uses configured PKARR relays on mainnet and reuses the shared Pubky client', async () => {
    await expect(resolveHomeserverZ32Default(pubky)).resolves.toBe(resolvedKey);
    await expect(resolveHomeserverZ32Default(pubky)).resolves.toBe(resolvedKey);

    expect(pubkyMocks.testnetFactory).not.toHaveBeenCalled();
    expect(pubkyMocks.withClientFactory).toHaveBeenCalledTimes(1);
    expect(pubkyMocks.clientCtorArgs).toEqual([{ pkarr: { relays: runtimeMocks.pkarrRelays } }]);
  });

  it('uses Pubky.testnet() when PUBKY_RUNTIME_TESTNET is true', async () => {
    runtimeMocks.testnet = true;

    await expect(resolveHomeserverZ32Default(pubky)).resolves.toBe(resolvedKey);
    await expect(resolveHomeserverZ32Default(pubky)).resolves.toBe(resolvedKey);

    expect(pubkyMocks.testnetFactory).toHaveBeenCalledTimes(1);
    expect(pubkyMocks.withClientFactory).not.toHaveBeenCalled();
  });
});
