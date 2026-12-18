import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TimeoutErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import captured from '@/test/fixtures/auth/marketplace-grant-priv-parity.staging.json';
import { setBasePath } from '@/test-utils/base-path';
import { APPROVAL_POLL_REQUEST_TIMEOUT_MS } from './marketplace-approval-failure';
import {
  beginMarketplaceGrantFlow,
  clearMarketplaceBffSession,
  clearMarketplaceBffSessionConfirmed,
  pairMarketplaceBffSession,
} from './marketplace-grant-client';

const STATE_ID = '11111111-1111-4111-8111-111111111111';

type CapturedRequest = { scheme: string; host: string; params: string[]; caps: string; cid: string };

function urlFor(request: CapturedRequest, caps = request.caps): string {
  const values: Record<string, string> = {
    caps,
    relay: 'https://relay.example/inbox',
    secret: 's',
    cid: request.cid,
    cpk: 'k',
  };
  return `${request.scheme}//${request.host}?${request.params
    .map((name) => `${name}=${encodeURIComponent(values[name])}`)
    .join('&')}`;
}

function created(authorizationUrl: string): Response {
  return new Response(
    JSON.stringify({
      authorization_url: authorizationUrl,
      expires_at: new Date(Date.now() + 120_000).toISOString(),
      state_id: STATE_ID,
      status: 'awaiting',
    }),
    { status: 201, headers: { 'content-type': 'application/json' } },
  );
}

describe('marketplace reconnect grant client', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    setBasePath('');
    fetchMock.mockReset();
    vi.unstubAllGlobals();
  });

  it('confirms one BFF deletion under the mounted path', async () => {
    setBasePath('/shop-embed');
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    await clearMarketplaceBffSessionConfirmed();

    expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/shop-embed/api/marketplace/session', {
      method: 'DELETE',
      credentials: 'same-origin',
      signal: expect.any(AbortSignal),
    });
  });

  it.each([404, 503])('does not confirm cleanup after an HTTP %s', async (status) => {
    fetchMock.mockResolvedValue(new Response(null, { status }));
    await expect(clearMarketplaceBffSessionConfirmed()).rejects.toThrow('marketplace_session_clear_failed');
  });

  it('does not confirm cleanup after a network failure', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(clearMarketplaceBffSessionConfirmed()).rejects.toThrow('marketplace_session_clear_failed');
  });

  it('aborts a stalled cleanup and leaves confirmation unsuccessful', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(
      (_input, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        }),
    );
    const failure = expect(clearMarketplaceBffSessionConfirmed()).rejects.toThrow('marketplace_session_clear_failed');

    await vi.advanceTimersByTimeAsync(4_000);

    await failure;
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('uses the mount prefix for pairing, reconnect, polling, cancellation and unpairing', async () => {
    setBasePath('/shop-embed');
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(created(urlFor(captured.parity_request)))
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'cancelled' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    await pairMarketplaceBffSession({ token: 'token', pubky: 'pubky', sessionId: STATE_ID });
    const flow = await beginMarketplaceGrantFlow();
    await flow.awaitResult();
    await flow.cancel();
    await clearMarketplaceBffSession(STATE_ID);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/shop-embed/api/marketplace/session',
      '/shop-embed/api/marketplace/grant-flows',
      `/shop-embed/api/marketplace/grant-flows/${STATE_ID}/status`,
      `/shop-embed/api/marketplace/grant-flows/${STATE_ID}/cancel`,
      `/shop-embed/api/marketplace/session?session_id=${STATE_ID}`,
    ]);
    expect(fetchMock.mock.calls.every(([, options]) => options?.credentials === 'same-origin')).toBe(true);
  });

  it.each([
    ['the /priv parity grant', captured.parity_request],
    ['the previous service grant', captured.previous_request],
  ])('shows %s to the signer', async (_label, request) => {
    const url = urlFor(request);
    fetchMock.mockResolvedValueOnce(created(url));

    const flow = await beginMarketplaceGrantFlow();

    expect(flow.authorizationUrl).toBe(url);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the Shop sign-in grant', captured.shop_signin_request.caps],
    ['homeserver root', '/:rw'],
    ['an extra tree', `${captured.parity_request.caps},/pub/paykit/:rw`],
  ])('cancels instead of showing a QR that asks for %s', async (_label, caps) => {
    fetchMock
      .mockResolvedValueOnce(created(urlFor(captured.parity_request, caps)))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    await expect(beginMarketplaceGrantFlow()).rejects.toThrow('result_denied');
    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      '/api/marketplace/grant-flows',
      `/api/marketplace/grant-flows/${STATE_ID}/cancel`,
    ]);
  });

  it('bounds the response body of a reconnect request and aborts the native request', async () => {
    vi.useFakeTimers();
    const response = created(urlFor(captured.parity_request));
    vi.spyOn(response, 'json').mockReturnValue(Promise.withResolvers<unknown>().promise);
    fetchMock.mockResolvedValueOnce(response);

    const failure = expect(beginMarketplaceGrantFlow()).rejects.toMatchObject({
      code: TimeoutErrorCode.REQUEST_TIMEOUT,
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    await failure;
  });

  it('finishes best-effort cancellation even when the reconnect cancel request hangs', async () => {
    vi.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(created(urlFor(captured.parity_request)))
      .mockReturnValueOnce(Promise.withResolvers<Response>().promise);
    const flow = await beginMarketplaceGrantFlow();
    const cancelled = flow.cancel();

    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock.mock.calls[1][1]?.signal?.aborted).toBe(true);
    await expect(cancelled).resolves.toBeUndefined();
  });

  it('retries transient 5xx, 429, and network status poll failures with backoff instead of aborting the QR flow', async () => {
    vi.useFakeTimers();
    const url = urlFor(captured.parity_request);
    fetchMock
      .mockResolvedValueOnce(created(url))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'rate_limited' }), { status: 429, headers: { 'retry-after': '2' } }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'service_unavailable' }), { status: 503 }))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'connected', token: 'tok' }), { status: 200 }));

    const flow = await beginMarketplaceGrantFlow();
    const pending = flow.awaitResult();
    await vi.advanceTimersByTimeAsync(20_000);
    await expect(pending).resolves.toMatchObject({ status: 'connected', token: 'tok' });
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it('still aborts immediately on deterministic 4xx poll refusals', async () => {
    const url = urlFor(captured.parity_request);
    fetchMock
      .mockResolvedValueOnce(created(url))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'flow_binding_denied' }), { status: 403 }));

    const flow = await beginMarketplaceGrantFlow();
    await expect(flow.awaitResult()).rejects.toThrow('flow_binding_denied');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('wakes immediately on cancel during a long backoff sleep and aborts an in-flight status fetch', async () => {
    vi.useFakeTimers();
    const url = urlFor(captured.parity_request);
    fetchMock
      .mockResolvedValueOnce(created(url))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'rate_limited' }), { status: 429, headers: { 'retry-after': '15' } }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    const flow = await beginMarketplaceGrantFlow();
    const pending = flow.awaitResult();
    await Promise.resolve();
    await Promise.resolve();
    await flow.cancel();

    // Rejects immediately without advancing the 15-second backoff timer.
    await expect(pending).rejects.toThrow('flow_cancelled');
  });

  it('expires a hung status fetch at expires_at via AbortSignal', async () => {
    vi.useFakeTimers();
    const url = urlFor(captured.parity_request);
    let capturedSignal: AbortSignal | undefined;
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            authorization_url: url,
            expires_at: new Date(Date.now() + 5_000).toISOString(),
            state_id: STATE_ID,
            status: 'awaiting',
          }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockImplementationOnce((_input, init) => {
        capturedSignal = init?.signal ?? undefined;
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        });
      });

    const flow = await beginMarketplaceGrantFlow();
    const pending = flow.awaitResult();
    const expectation = expect(pending).rejects.toThrow('flow_expired');
    await vi.advanceTimersByTimeAsync(5_000);
    await expectation;
    expect(capturedSignal?.aborted).toBe(true);
  });

  it('does not prematurely abort a slow /status claim that exceeds 15 seconds', async () => {
    vi.useFakeTimers();
    const url = urlFor(captured.parity_request);
    let resolveSlowClaim!: (response: Response) => void;
    let capturedSignal: AbortSignal | undefined;
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            authorization_url: url,
            expires_at: new Date(Date.now() + 180_000).toISOString(),
            state_id: STATE_ID,
            status: 'awaiting',
          }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockImplementationOnce((_input, init) => {
        capturedSignal = init?.signal ?? undefined;
        return new Promise((resolve, reject) => {
          resolveSlowClaim = resolve;
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        });
      });

    const flow = await beginMarketplaceGrantFlow();
    const pending = flow.awaitResult();

    // Server-side claimGrantResult (4x5s service calls + verify + DB) can run 25s+:
    // the browser must still be waiting, never abandoning a server-claimed session.
    await vi.advanceTimersByTimeAsync(25_000);
    expect(capturedSignal?.aborted).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    resolveSlowClaim(new Response(JSON.stringify({ status: 'connected', token: 'claimed-tok' }), { status: 200 }));
    await expect(pending).resolves.toMatchObject({ status: 'connected', token: 'claimed-tok' });
  });

  it('still bounds a genuinely hung /status socket at APPROVAL_POLL_REQUEST_TIMEOUT_MS and retries', async () => {
    vi.useFakeTimers();
    const url = urlFor(captured.parity_request);
    let firstSignal: AbortSignal | undefined;
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            authorization_url: url,
            expires_at: new Date(Date.now() + 300_000).toISOString(),
            state_id: STATE_ID,
            status: 'awaiting',
          }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockImplementationOnce((_input, init) => {
        firstSignal = init?.signal ?? undefined;
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        });
      })
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: 'connected', token: 'recovered' }), { status: 200 }),
      );

    const flow = await beginMarketplaceGrantFlow();
    const pending = flow.awaitResult();
    await vi.advanceTimersByTimeAsync(APPROVAL_POLL_REQUEST_TIMEOUT_MS - 1);
    expect(firstSignal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1 + 5_000);
    expect(firstSignal?.aborted).toBe(true);
    await expect(pending).resolves.toMatchObject({ status: 'connected', token: 'recovered' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('honors the full server-supplied Retry-After interval (60s) on 429 instead of capping at 15s', async () => {
    vi.useFakeTimers();
    const url = urlFor(captured.parity_request);
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            authorization_url: url,
            expires_at: new Date(Date.now() + 180_000).toISOString(),
            state_id: STATE_ID,
            status: 'awaiting',
          }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'rate_limited' }), { status: 429, headers: { 'retry-after': '60' } }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: 'connected', token: 'after-60s' }), { status: 200 }),
      );

    const flow = await beginMarketplaceGrantFlow();
    const pending = flow.awaitResult();

    // Must not poll again at 15s or 20s; wait the full 60s server Retry-After interval.
    await vi.advanceTimersByTimeAsync(59_999);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toMatchObject({ status: 'connected', token: 'after-60s' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('lets the approval expire without polling early when server Retry-After outlasts expires_at', async () => {
    vi.useFakeTimers();
    const url = urlFor(captured.parity_request);
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            authorization_url: url,
            expires_at: new Date(Date.now() + 30_000).toISOString(),
            state_id: STATE_ID,
            status: 'awaiting',
          }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'rate_limited' }), { status: 429, headers: { 'retry-after': '60' } }),
      );

    const flow = await beginMarketplaceGrantFlow();
    const pending = flow.awaitResult();
    const expectation = expect(pending).rejects.toThrow('flow_expired');

    await vi.advanceTimersByTimeAsync(29_999);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(1);
    await expectation;
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps locally generated exponential backoff capped at 15s when Retry-After is absent', async () => {
    vi.useFakeTimers();
    const url = urlFor(captured.parity_request);
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            authorization_url: url,
            expires_at: new Date(Date.now() + 180_000).toISOString(),
            state_id: STATE_ID,
            status: 'awaiting',
          }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'service_unavailable' }), { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'service_unavailable' }), { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'service_unavailable' }), { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'service_unavailable' }), { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'service_unavailable' }), { status: 503 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: 'connected', token: 'after-capped-local' }), { status: 200 }),
      );

    const flow = await beginMarketplaceGrantFlow();
    const pending = flow.awaitResult();

    // Base 1s local backoff: 2s + 4s + 8s + 15s (capped) + 15s (capped) = 44s.
    await vi.advanceTimersByTimeAsync(43_999);
    expect(fetchMock).toHaveBeenCalledTimes(6);

    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toMatchObject({ status: 'connected', token: 'after-capped-local' });
    expect(fetchMock).toHaveBeenCalledTimes(7);
  });

  it('threads validated session_id from reconnect poll results and rejects malformed session_id', async () => {
    const sessionId = 'c91ac604-4109-a63d-ab8b-327fc9decd05';
    const url = urlFor(captured.parity_request);
    fetchMock.mockResolvedValueOnce(created(url)).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: 'connected',
          state_id: STATE_ID,
          token: 'bearer',
          session_id: sessionId,
          pubky: 'y'.repeat(52),
          capabilities: captured.parity_request.homeserver_verified,
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    const flow = await beginMarketplaceGrantFlow();
    await expect(flow.awaitResult()).resolves.toMatchObject({
      status: 'connected',
      session_id: sessionId,
      token: 'bearer',
    });

    fetchMock.mockResolvedValueOnce(created(url)).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: 'connected',
          state_id: STATE_ID,
          token: 'bearer',
          session_id: 'NOT-A-UUID',
          pubky: 'y'.repeat(52),
          capabilities: captured.parity_request.homeserver_verified,
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    const badFlow = await beginMarketplaceGrantFlow();
    await expect(badFlow.awaitResult()).rejects.toThrow();
  });

  it('stop terminates local polling without sending a remote cancel that clears the shared flow cookie', async () => {
    const url = urlFor(captured.parity_request);
    fetchMock.mockResolvedValueOnce(created(url));

    const flow = await beginMarketplaceGrantFlow();
    flow.stop?.();
    await expect(flow.awaitResult()).rejects.toThrow('flow_cancelled');

    expect(fetchMock.mock.calls.map(([reqUrl]) => reqUrl)).toEqual(['/api/marketplace/grant-flows']);
  });

  it('lets a superseded claim reach the stale-session cleanup without cancelling the shared cookie', async () => {
    const response = Promise.withResolvers<Response>();
    fetchMock.mockResolvedValueOnce(created(urlFor(captured.parity_request))).mockReturnValueOnce(response.promise);
    const flow = await beginMarketplaceGrantFlow();
    const pending = flow.awaitResult();

    flow.stop?.();
    const claimed = { status: 'connected', session_id: STATE_ID, token: 'uninstalled' };
    response.resolve(new Response(JSON.stringify(claimed)));

    await expect(pending).resolves.toMatchObject(claimed);
    expect(fetchMock.mock.calls[1][1]?.signal?.aborted).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('still aborts an in-flight claim on explicit cancellation', async () => {
    const response = Promise.withResolvers<Response>();
    fetchMock
      .mockResolvedValueOnce(created(urlFor(captured.parity_request)))
      .mockReturnValueOnce(response.promise)
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const flow = await beginMarketplaceGrantFlow();
    const pending = flow.awaitResult();

    await flow.cancel();
    expect(fetchMock.mock.calls[1][1]?.signal?.aborted).toBe(true);
    response.resolve(new Response(JSON.stringify({ status: 'connected', token: 'cancelled' })));

    await expect(pending).rejects.toThrow('flow_cancelled');
    expect(fetchMock.mock.calls[2][0]).toBe(`/api/marketplace/grant-flows/${STATE_ID}/cancel`);
  });

  it('stop wakes backoff sleep immediately without posting a remote cancel', async () => {
    vi.useFakeTimers();
    const url = urlFor(captured.parity_request);
    fetchMock
      .mockResolvedValueOnce(created(url))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'rate_limited' }), { status: 429, headers: { 'retry-after': '15' } }),
      );

    const flow = await beginMarketplaceGrantFlow();
    const pending = flow.awaitResult();
    await vi.advanceTimersByTimeAsync(0);
    flow.stop?.();

    await expect(pending).rejects.toThrow('flow_cancelled');
    expect(fetchMock.mock.calls.map(([reqUrl]) => reqUrl)).toEqual([
      '/api/marketplace/grant-flows',
      `/api/marketplace/grant-flows/${STATE_ID}/status`,
    ]);
  });
});

it('treats a missing BFF cookie as expected bootstrap control flow without Sentry', async () => {
  const report = vi.spyOn(Err, 'server');
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'shop_session_missing' }), { status: 401 })),
  );
  await expect(beginMarketplaceGrantFlow()).rejects.toThrow('shop_session_missing');
  expect(report).not.toHaveBeenCalled();
  report.mockRestore();
  vi.unstubAllGlobals();
});
