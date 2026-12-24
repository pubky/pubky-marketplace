/** @vitest-environment node */
import { randomUUID } from 'node:crypto';
import { Keypair } from '@synonymdev/pubky';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPkarrRelays, resetRuntimeConfigForTests } from '@/libs/runtime-config/runtime-config';
import { PUBKY_RUNTIME_ENV_NAMES } from '@/libs/runtime-config/runtime-config.schema';
import { setStoreMode, setStoreSeller } from '@/test-utils/store-mode';
import type { CliGrantConfig } from './config';
import { encodeBase64Url, sha256Bytes } from './crypto';
import {
  acceptsUserHomeserver,
  assertProofMatches,
  expectedProofDocument,
  fetchHomeserverProofDocument,
  fetchPinned,
  type HomeserverProofDeps,
  parseProofDocument,
  proofUri,
  resetHomeserverProofClientForTests,
  resolveHomeserverZ32Default,
} from './homeserver-proof';
import { assertSafeHomeserverTarget, HomeserverFetchDenied } from './ssrf';

const sdk = vi.hoisted(() => ({
  clientConfigs: [] as unknown[],
  homeserverOf: undefined as string | undefined,
  withClientCalls: 0,
}));

vi.mock('@synonymdev/pubky', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@synonymdev/pubky')>();
  class Client {
    constructor(clientConfig: unknown) {
      sdk.clientConfigs.push(clientConfig);
    }
  }
  const getHomeserverOf = async () => (sdk.homeserverOf ? { z32: () => sdk.homeserverOf } : undefined);
  return {
    ...actual,
    Client,
    Pubky: {
      withClient: () => {
        sdk.withClientCalls += 1;
        return { getHomeserverOf };
      },
    },
  };
});

const dnsAnswers = vi.hoisted(() => ({ resolve4: vi.fn<(hostname: string) => Promise<string[]>>() }));

vi.mock('dns/promises', () => {
  const resolve6 = async () => {
    throw Object.assign(new Error('no AAAA'), { code: 'ENODATA' });
  };
  return {
    default: { resolve4: dnsAnswers.resolve4, resolve6 },
    resolve4: dnsAnswers.resolve4,
    resolve6,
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
    acceptsUserHomeserver: () => false,
    resolveHomeserverHttpsOrigin: async () => null,
    fetchProof: async () => new Response(JSON.stringify(expected), { status: 200 }),
    checkTarget: async () => undefined,
    ...overrides,
  };
}

const OWN_HOMESERVER = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

/** A store, for a user whose signed record names their own homeserver, not the configured one. */
function storeDeps(overrides: Partial<HomeserverProofDeps> = {}): HomeserverProofDeps {
  return deps({
    resolveHomeserverZ32: async () => OWN_HOMESERVER,
    acceptsUserHomeserver: () => true,
    resolveHomeserverHttpsOrigin: async (homeserver) =>
      homeserver === OWN_HOMESERVER ? 'https://own-homeserver.example' : null,
    ...overrides,
  });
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
      expect(init.credentials).toBe('omit');
      expect(init.referrerPolicy).toBe('no-referrer');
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

describe('store-mode homeserver-session proof fetch', () => {
  beforeEach(() => {
    resetHomeserverProofClientForTests();
    sdk.clientConfigs.length = 0;
    sdk.withClientCalls = 0;
    sdk.homeserverOf = undefined;
  });

  afterEach(() => {
    resetHomeserverProofClientForTests();
    sdk.homeserverOf = undefined;
  });

  it("GETs from the user's own homeserver, at the origin its signed record publishes", async () => {
    const resolveHomeserverHttpsOrigin = vi.fn(
      async (_z32: string, _timeoutMs: number) => 'https://own-homeserver.example',
    );
    const checkTarget = vi.fn(async () => undefined);
    const fetchProof = vi.fn(async (url: URL, init: RequestInit) => {
      expect(url.href).toBe(
        `https://own-homeserver.example/pub/pubky.app/marketplace/v1/cli-grant-proofs/${challengeId}`,
      );
      expect(init.headers).toEqual({ 'pubky-host': pubky, accept: 'application/json' });
      expect(init.redirect).toBe('error');
      return new Response(JSON.stringify(expected), { status: 200 });
    });
    const parsed = await fetchHomeserverProofDocument(
      config,
      pubky,
      challengeId,
      storeDeps({ resolveHomeserverHttpsOrigin, checkTarget, fetchProof }),
    );
    expect(() => assertProofMatches(parsed, expected)).not.toThrow();
    expect(resolveHomeserverHttpsOrigin).toHaveBeenCalledWith(OWN_HOMESERVER, expect.any(Number));
    const endpointTimeout = resolveHomeserverHttpsOrigin.mock.calls[0]?.[1];
    expect(endpointTimeout).toBeGreaterThan(0);
    expect(endpointTimeout).toBeLessThanOrEqual(config.homeserverFetchTimeoutMs);
    expect(checkTarget).toHaveBeenCalledWith(
      new URL(`https://own-homeserver.example/pub/pubky.app/marketplace/v1/cli-grant-proofs/${challengeId}`),
    );
  });

  it('keeps the configured URL for a user on the configured homeserver', async () => {
    const resolveHomeserverHttpsOrigin = vi.fn();
    const fetchProof = vi.fn(async (url: URL) => {
      expect(url.origin).toBe('https://homeserver.example');
      return new Response(JSON.stringify(expected), { status: 200 });
    });
    await fetchHomeserverProofDocument(
      config,
      pubky,
      challengeId,
      storeDeps({
        resolveHomeserverZ32: async () => 'ufibwbmed6jeq9k4p583go95wofakh9fwpp4k734trq79pd9u1uy',
        resolveHomeserverHttpsOrigin,
        fetchProof,
      }),
    );
    expect(resolveHomeserverHttpsOrigin).not.toHaveBeenCalled();
  });

  it("asks for the endpoint of the homeserver the user's record names, and no other", async () => {
    const resolveHomeserverHttpsOrigin = vi.fn(async () => 'https://own-homeserver.example');
    const fetchProof = vi.fn(async () => new Response(JSON.stringify(expected), { status: 200 }));
    await fetchHomeserverProofDocument(
      config,
      pubky,
      challengeId,
      storeDeps({ resolveHomeserverHttpsOrigin, fetchProof }),
    );
    expect(resolveHomeserverHttpsOrigin.mock.calls).toEqual([[OWN_HOMESERVER, config.homeserverFetchTimeoutMs]]);
  });

  it('does not GET when the user publishes no homeserver', async () => {
    const fetchProof = vi.fn();
    const resolveHomeserverHttpsOrigin = vi.fn(async () => 'https://own-homeserver.example');
    await expect(
      fetchHomeserverProofDocument(
        config,
        pubky,
        challengeId,
        storeDeps({ resolveHomeserverZ32: async () => null, resolveHomeserverHttpsOrigin, fetchProof }),
      ),
    ).rejects.toBeInstanceOf(HomeserverFetchDenied);
    expect(resolveHomeserverHttpsOrigin).not.toHaveBeenCalled();
    expect(fetchProof).not.toHaveBeenCalled();
  });

  it("does not GET when the user's homeserver publishes no verified endpoint", async () => {
    const fetchProof = vi.fn();
    await expect(
      fetchHomeserverProofDocument(
        config,
        pubky,
        challengeId,
        storeDeps({ resolveHomeserverHttpsOrigin: async () => null, fetchProof }),
      ),
    ).rejects.toBeInstanceOf(HomeserverFetchDenied);
    expect(fetchProof).not.toHaveBeenCalled();
  });

  it.each([
    ['the user record lookup', { resolveHomeserverZ32: async () => Promise.reject(new Error('pkarr down')) }],
    [
      'the homeserver endpoint lookup',
      { resolveHomeserverHttpsOrigin: async () => Promise.reject(new Error('relays down')) },
    ],
  ])('denies when %s fails', async (_label, overrides) => {
    const fetchProof = vi.fn();
    await expect(
      fetchHomeserverProofDocument(config, pubky, challengeId, storeDeps({ ...overrides, fetchProof })),
    ).rejects.toBeInstanceOf(HomeserverFetchDenied);
    expect(fetchProof).not.toHaveBeenCalled();
  });

  it.each([
    ['a private address', 'https://10.0.0.8'],
    ['plain HTTP', 'http://own-homeserver.example'],
    ['another port', 'https://own-homeserver.example:6287'],
    ['credentials in the URL', 'https://user:pass@own-homeserver.example'],
    ['a path prefix', 'https://own-homeserver.example/prefix'],
    ['a query string', 'https://own-homeserver.example?foo=1'],
    ['a fragment', 'https://own-homeserver.example#frag'],
  ])('does not GET from a forged or non-canonical user homeserver origin: %s', async (_label, origin) => {
    const checkTarget = vi.fn(assertSafeHomeserverTarget);
    const fetchProof = vi.fn();
    await expect(
      fetchHomeserverProofDocument(
        config,
        pubky,
        challengeId,
        storeDeps({
          resolveHomeserverHttpsOrigin: async () => origin,
          checkTarget,
          fetchProof,
        }),
      ),
    ).rejects.toBeInstanceOf(HomeserverFetchDenied);
    expect(checkTarget).not.toHaveBeenCalled();
    expect(fetchProof).not.toHaveBeenCalled();
  });

  it('denies a redirect, a non-200 answer (cancelling unread body), invalid UTF-8, and an oversized body', async () => {
    let cancelled = false;
    const non200Stream = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled = true;
      },
    });
    for (const response of [
      new Response(null, { status: 302, headers: { location: 'https://elsewhere.example' } }),
      new Response(non200Stream, { status: 404 }),
      new Response(new Uint8Array([0xff, 0xfe]), { status: 200 }),
      new Response('x'.repeat(17 * 1024), { status: 200 }),
    ]) {
      await expect(
        fetchHomeserverProofDocument(config, pubky, challengeId, storeDeps({ fetchProof: async () => response })),
      ).rejects.toBeInstanceOf(HomeserverFetchDenied);
    }
    expect(cancelled).toBe(true);
  });

  it('aborts and cancels a stalled proof body read when homeserverFetchTimeoutMs elapses', async () => {
    let cancelled = false;
    const stalled = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled = true;
      },
    });
    const shortTimeoutConfig = { homeserverFetchTimeoutMs: 40 } as CliGrantConfig;

    await expect(
      fetchHomeserverProofDocument(
        shortTimeoutConfig,
        pubky,
        challengeId,
        storeDeps({ fetchProof: async () => new Response(stalled, { status: 200 }) }),
      ),
    ).rejects.toBeInstanceOf(HomeserverFetchDenied);
    expect(cancelled).toBe(true);
  });

  it('bounds a stalled checkTarget DNS lookup and shares one end-to-end deadline across stages', async () => {
    const fetchProof = vi.fn();
    let rejectLateDns: ((error: Error) => void) | undefined;
    const shortTimeoutConfig = { homeserverFetchTimeoutMs: 50 } as CliGrantConfig;

    const startedAt = Date.now();
    await expect(
      fetchHomeserverProofDocument(
        shortTimeoutConfig,
        pubky,
        challengeId,
        storeDeps({
          checkTarget: () =>
            new Promise<void>((_resolve, reject) => {
              rejectLateDns = reject;
            }),
          fetchProof,
        }),
      ),
    ).rejects.toBeInstanceOf(HomeserverFetchDenied);
    expect(Date.now() - startedAt).toBeLessThan(500);
    expect(fetchProof).not.toHaveBeenCalled();
    // Late DNS rejection after deadline fires must not trigger an unhandled rejection.
    rejectLateDns?.(new Error('late dns failure'));

    // Cumulative stage delays share the single homeserverFetchTimeoutMs deadline.
    const resolveHomeserverHttpsOrigin = vi.fn(async (_z32: string, remainingMs: number) => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      return remainingMs > 0 ? 'https://own-homeserver.example' : null;
    });
    await expect(
      fetchHomeserverProofDocument(
        { homeserverFetchTimeoutMs: 150 } as CliGrantConfig,
        pubky,
        challengeId,
        storeDeps({
          resolveHomeserverZ32: async () => {
            await new Promise((resolve) => setTimeout(resolve, 35));
            return OWN_HOMESERVER;
          },
          resolveHomeserverHttpsOrigin,
          fetchProof,
        }),
      ),
    ).rejects.toBeInstanceOf(HomeserverFetchDenied);
    const remainingPassed = resolveHomeserverHttpsOrigin.mock.calls[0]?.[1];
    expect(remainingPassed).toBeGreaterThan(0);
    expect(remainingPassed).toBeLessThan(150);
    expect(fetchProof).not.toHaveBeenCalled();
  });

  it("stops reading a host's endless proof body at the limit, whatever length it declares", async () => {
    const declaredLengths: Record<string, string>[] = [
      {},
      { 'content-length': '512' },
      { 'content-length': String(64 * 1024 * 1024) },
    ];
    for (const headers of declaredLengths) {
      let pulledBytes = 0;
      let cancelled = false;
      const body = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            pulledBytes += 1024;
            controller.enqueue(new Uint8Array(1024).fill(120));
          },
          cancel() {
            cancelled = true;
          },
        },
        { highWaterMark: 0 },
      );

      await expect(
        fetchHomeserverProofDocument(
          config,
          pubky,
          challengeId,
          storeDeps({ fetchProof: async () => new Response(body, { status: 200, headers }) }),
        ),
      ).rejects.toBeInstanceOf(HomeserverFetchDenied);

      expect(pulledBytes).toBeLessThanOrEqual(17 * 1024);
      expect(cancelled).toBe(true);
    }
  });

  it('refuses to connect when the proof host rebinds to an internal address after the check', async () => {
    const url = new URL('https://rebind.example/pub/pubky.app/marketplace/v1/cli-grant-proofs/x');
    dnsAnswers.resolve4.mockResolvedValueOnce(['93.184.216.34']).mockResolvedValueOnce(['10.0.0.7']);

    await expect(assertSafeHomeserverTarget(url)).resolves.toBeUndefined();
    const failure = await fetchPinned(url, { method: 'GET' }).then(
      () => null,
      (error: unknown) => error,
    );

    expect((failure as { cause?: Error } | null)?.cause?.name).toBe('ImportImageTransportError');
    expect(dnsAnswers.resolve4).toHaveBeenCalledTimes(2);
  });

  it("reads the user's record through the configured relays within the fetch timeout and reuses the cached client", async () => {
    const resolvedKey = 'ufibwbmed6jeq9k4p583go95wofakh9fwpp4k734trq79pd9u1uy';
    sdk.homeserverOf = resolvedKey;
    await expect(resolveHomeserverZ32Default(pubky, 5000)).resolves.toBe(resolvedKey);
    await expect(resolveHomeserverZ32Default(pubky, 5000)).resolves.toBe(resolvedKey);
    expect(sdk.withClientCalls).toBe(1);
    expect(sdk.clientConfigs).toEqual([{ pkarr: { relays: getPkarrRelays(), requestTimeout: 5000 } }]);

    await expect(resolveHomeserverZ32Default(pubky, 3000)).resolves.toBe(resolvedKey);
    expect(sdk.withClientCalls).toBe(2);
    expect(sdk.clientConfigs).toEqual([
      { pkarr: { relays: getPkarrRelays(), requestTimeout: 5000 } },
      { pkarr: { relays: getPkarrRelays(), requestTimeout: 3000 } },
    ]);
  });

  it('uses configured PKARR relays even when PUBKY_RUNTIME_TESTNET is true', async () => {
    const previousTestnet = process.env[PUBKY_RUNTIME_ENV_NAMES.testnet];
    const previousRelays = process.env[PUBKY_RUNTIME_ENV_NAMES.pkarrRelays];
    try {
      process.env[PUBKY_RUNTIME_ENV_NAMES.testnet] = 'true';
      process.env[PUBKY_RUNTIME_ENV_NAMES.pkarrRelays] = JSON.stringify(['http://localhost:15499']);
      resetRuntimeConfigForTests();
      resetHomeserverProofClientForTests();
      sdk.homeserverOf = OWN_HOMESERVER;

      await expect(resolveHomeserverZ32Default(pubky, 4000)).resolves.toBe(OWN_HOMESERVER);
      expect(sdk.clientConfigs).toEqual([{ pkarr: { relays: ['http://localhost:15499'], requestTimeout: 4000 } }]);
    } finally {
      if (previousTestnet === undefined) delete process.env[PUBKY_RUNTIME_ENV_NAMES.testnet];
      else process.env[PUBKY_RUNTIME_ENV_NAMES.testnet] = previousTestnet;
      if (previousRelays === undefined) delete process.env[PUBKY_RUNTIME_ENV_NAMES.pkarrRelays];
      else process.env[PUBKY_RUNTIME_ENV_NAMES.pkarrRelays] = previousRelays;
      resetRuntimeConfigForTests();
    }
  });

  it('takes store mode from the real config when the user names another homeserver', async () => {
    const otherHomeserver = Keypair.random().publicKey.z32();
    sdk.homeserverOf = otherHomeserver;
    const relayFetch = vi.fn(async (_url: URL, _init: RequestInit) => new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', relayFetch);
    try {
      await expect(fetchHomeserverProofDocument(config, pubky, challengeId)).rejects.toBeInstanceOf(
        HomeserverFetchDenied,
      );
      // Full Pubky Market deployments refuse before asking any relay about that homeserver.
      expect(relayFetch).not.toHaveBeenCalled();

      setStoreSeller('s'.repeat(52));
      await expect(fetchHomeserverProofDocument(config, pubky, challengeId)).rejects.toBeInstanceOf(
        HomeserverFetchDenied,
      );
      expect(relayFetch).toHaveBeenCalledTimes(getPkarrRelays().length);
      expect(String(relayFetch.mock.calls[0]?.[0])).toContain(otherHomeserver);
    } finally {
      setStoreSeller(undefined);
      vi.unstubAllGlobals();
      sdk.homeserverOf = undefined;
    }
  });

  it('looks the user up with the fetch timeout', async () => {
    const resolveHomeserverZ32 = vi.fn(async () => 'ufibwbmed6jeq9k4p583go95wofakh9fwpp4k734trq79pd9u1uy');
    await fetchHomeserverProofDocument(config, pubky, challengeId, deps({ resolveHomeserverZ32 }));
    expect(resolveHomeserverZ32).toHaveBeenCalledWith(pubky, config.homeserverFetchTimeoutMs);
  });

  it('stays closed to other homeservers outside store mode', async () => {
    const fetchProof = vi.fn();
    const resolveHomeserverHttpsOrigin = vi.fn(async () => 'https://own-homeserver.example');
    await expect(
      fetchHomeserverProofDocument(
        config,
        pubky,
        challengeId,
        storeDeps({ acceptsUserHomeserver: () => false, resolveHomeserverHttpsOrigin, fetchProof }),
      ),
    ).rejects.toBeInstanceOf(HomeserverFetchDenied);
    expect(resolveHomeserverHttpsOrigin).not.toHaveBeenCalled();
    expect(fetchProof).not.toHaveBeenCalled();
  });

  it('enables user homeservers for both pinned stores and seller-less claim mode', () => {
    const previousGrantSession = process.env[PUBKY_RUNTIME_ENV_NAMES.marketplaceGrantSessionEnabled];
    const previousMarketplaceUrl = process.env[PUBKY_RUNTIME_ENV_NAMES.marketplaceUrl];
    const previousSocialHost = process.env.NEXT_PUBLIC_SOCIAL_HOST;
    try {
      delete process.env.NEXT_PUBLIC_SOCIAL_HOST;
      setStoreSeller(undefined);
      setStoreMode(undefined);
      expect(acceptsUserHomeserver()).toBe(false);

      setStoreSeller('ybndrfg8ejkmcpqxot1uwisza345h769ybndrfg8ejkmcpqxot1u');
      expect(acceptsUserHomeserver()).toBe(true);

      setStoreSeller(undefined);
      process.env[PUBKY_RUNTIME_ENV_NAMES.marketplaceGrantSessionEnabled] = 'true';
      process.env[PUBKY_RUNTIME_ENV_NAMES.marketplaceUrl] = 'https://marketplace.store.example';
      setStoreMode('single_seller');
      expect(acceptsUserHomeserver()).toBe(true);
    } finally {
      if (previousGrantSession === undefined)
        delete process.env[PUBKY_RUNTIME_ENV_NAMES.marketplaceGrantSessionEnabled];
      else process.env[PUBKY_RUNTIME_ENV_NAMES.marketplaceGrantSessionEnabled] = previousGrantSession;
      if (previousMarketplaceUrl === undefined) delete process.env[PUBKY_RUNTIME_ENV_NAMES.marketplaceUrl];
      else process.env[PUBKY_RUNTIME_ENV_NAMES.marketplaceUrl] = previousMarketplaceUrl;
      if (previousSocialHost === undefined) delete process.env.NEXT_PUBLIC_SOCIAL_HOST;
      else process.env.NEXT_PUBLIC_SOCIAL_HOST = previousSocialHost;
      setStoreSeller(undefined);
      setStoreMode(undefined);
      resetRuntimeConfigForTests();
    }
  });
});
