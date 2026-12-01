import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MarketplaceSessionService } from './marketplace-session';
import { MarketplaceStoreClaimService } from './marketplace-store-claim';

vi.mock('@/config/commerce', async (original) => ({
  ...(await original<typeof import('@/config/commerce')>()),
  getMarketplaceUrl: () => 'https://svc.example',
}));

const PUBKY = 'o'.repeat(52);
const CODE = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const fetchMock = vi.fn<typeof fetch>();

function respond(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

describe('MarketplaceStoreClaimService', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(MarketplaceSessionService, 'getActiveSession').mockReturnValue({
      token: 'bearer-token',
      pubky: PUBKY,
      capabilities: '',
      expiresAtMs: Date.now() + 60_000,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      issuedAt: new Date().toISOString(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('posts only the normalized code with the marketplace bearer', async () => {
    fetchMock.mockResolvedValue(respond(200, { ok: true }));

    await expect(MarketplaceStoreClaimService.claim(CODE.toLowerCase(), PUBKY)).resolves.toEqual({ kind: 'success' });

    expect(fetchMock).toHaveBeenCalledExactlyOnceWith('https://svc.example/v1/store/claim', {
      method: 'POST',
      headers: { authorization: 'Bearer bearer-token', 'content-type': 'application/json' },
      body: JSON.stringify({ claim_code: CODE }),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      redirect: 'error',
      signal: expect.any(AbortSignal),
    });
  });

  it.each([
    ['claim_code_invalid', { kind: 'invalid-code' }],
    ['claim_session_stale', { kind: 'stale-session', usedToken: 'bearer-token' }],
    ['claim_session_source', { kind: 'session-source', usedToken: 'bearer-token' }],
    ['claim_session_capability', { kind: 'session-capability' }],
  ] as const)('maps %s', async (reason, expected) => {
    fetchMock.mockResolvedValue(
      respond(403, { ok: false, error: { code: 'UNAUTHORIZED', message: 'Not authorized.', reason } }),
    );
    await expect(MarketplaceStoreClaimService.claim(CODE, PUBKY)).resolves.toEqual(expected);
  });

  it('maps a rejected bearer separately from a service failure and includes usedToken', async () => {
    fetchMock.mockResolvedValue(respond(401, { ok: false, error: { code: 'UNAUTHORIZED' } }));

    await expect(MarketplaceStoreClaimService.claim(CODE, PUBKY)).resolves.toEqual({
      kind: 'session-rejected',
      usedToken: 'bearer-token',
    });
  });

  it('returns null usedToken when no active marketplace bearer matches the claiming pubky', async () => {
    vi.spyOn(MarketplaceSessionService, 'getActiveSession').mockReturnValue(null);

    await expect(MarketplaceStoreClaimService.claim(CODE, PUBKY)).resolves.toEqual({
      kind: 'stale-session',
      usedToken: null,
    });
  });

  it('does not read a refusal reason outside the error object', async () => {
    fetchMock.mockResolvedValue(
      respond(403, { ok: false, reason: 'claim_code_invalid', error: { code: 'UNAUTHORIZED' } }),
    );
    await expect(MarketplaceStoreClaimService.claim(CODE, PUBKY)).rejects.toBeDefined();
  });

  it('reads the claimed seller from an already-claimed answer', async () => {
    fetchMock.mockResolvedValue(
      respond(409, {
        ok: false,
        error: { code: 'STORE_ALREADY_CLAIMED', message: 'The store is already claimed.' },
        seller: PUBKY,
        store: { mode: 'single_seller', state: 'claimed', seller: PUBKY },
      }),
    );
    await expect(MarketplaceStoreClaimService.claim(CODE, PUBKY)).resolves.toEqual({
      kind: 'already-claimed',
      seller: PUBKY,
    });
  });

  it('returns null seller for a 409 populated-database refusal without a seller', async () => {
    fetchMock.mockResolvedValue(
      respond(409, {
        ok: false,
        error: {
          code: 'STORE_ALREADY_CLAIMED',
          message: 'The database is not empty; the store cannot be claimed.',
        },
      }),
    );
    await expect(MarketplaceStoreClaimService.claim(CODE, PUBKY)).resolves.toEqual({
      kind: 'already-claimed',
      seller: null,
    });
  });

  it('falls back to nested store.seller when direct seller is an empty string', async () => {
    fetchMock.mockResolvedValue(
      respond(409, {
        ok: false,
        error: { code: 'STORE_ALREADY_CLAIMED', message: 'The store is already claimed.' },
        seller: '',
        store: { mode: 'single_seller', state: 'claimed', seller: PUBKY },
      }),
    );
    await expect(MarketplaceStoreClaimService.claim(CODE, PUBKY)).resolves.toEqual({
      kind: 'already-claimed',
      seller: PUBKY,
    });
  });

  it('normalizes empty direct and nested seller strings on 409 to null', async () => {
    fetchMock.mockResolvedValue(
      respond(409, {
        ok: false,
        error: { code: 'STORE_ALREADY_CLAIMED', message: 'The database is not empty; the store cannot be claimed.' },
        seller: '',
        store: { mode: 'single_seller', state: 'unclaimed', seller: '' },
      }),
    );
    await expect(MarketplaceStoreClaimService.claim(CODE, PUBKY)).resolves.toEqual({
      kind: 'already-claimed',
      seller: null,
    });
  });

  it.each([429, 503])('maps Retry-After for status %s without exposing a code or token', async (status) => {
    fetchMock.mockResolvedValue(respond(status, { error: 'rate_limited' }, { 'retry-after': '3' }));
    await expect(MarketplaceStoreClaimService.claim(CODE, PUBKY)).resolves.toEqual({
      kind: 'retry-later',
      retryAfterSeconds: 3,
    });
  });

  it('aborts a stalled claim request at the IO deadline', async () => {
    vi.useFakeTimers();
    let capturedSignal: AbortSignal | undefined;
    fetchMock.mockImplementation((_input, init) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise<Response>(() => {});
    });

    try {
      const pending = MarketplaceStoreClaimService.claim(CODE, PUBKY);
      const rejection = expect(pending).rejects.toMatchObject({
        category: 'timeout',
        operation: 'storeClaim',
      });
      await vi.advanceTimersByTimeAsync(15_000);
      await rejection;
      expect(capturedSignal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('aborts a stalled fetchStoreState request at its 5 s IO deadline', async () => {
    vi.useFakeTimers();
    let capturedSignal: AbortSignal | undefined;
    fetchMock.mockImplementation((_input, init) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise<Response>(() => {});
    });

    try {
      const pending = MarketplaceStoreClaimService.fetchStoreState(true);
      const rejection = expect(pending).rejects.toMatchObject({
        category: 'timeout',
        operation: 'fetchStoreState',
      });
      await vi.advanceTimersByTimeAsync(5_000);
      await rejection;
      expect(capturedSignal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
