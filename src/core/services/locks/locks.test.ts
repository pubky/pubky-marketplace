import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppError } from '@/libs/error/error';
import { Logger } from '@/libs/logger/logger';
import { isValidLocksClientReference, LocksGatewayService } from './locks';

const CREATOR = 'y'.repeat(52);
const READER = 'b'.repeat(52);
const BUNDLE_ID = '000G40R40M30E209185GR38E1W';
const CLIENT_REFERENCE = 'x9Kq_3-jW0sN8uYv1tB6rZpLmE4cA2dHfG7iOoQwXyU';

const sdkMocks = vi.hoisted(() => ({
  init: vi.fn(),
  generateBundleId: vi.fn(),
}));

vi.mock('@synonymdev/locks-sdk', () => ({
  default: sdkMocks.init,
  BundleId: { generate: sdkMocks.generateBundleId },
}));

const paykitSetupConfig = vi.hoisted(() => ({
  creatorParam: true,
  setupUrl: 'https://paykit.example.com/setup',
  locksUrl: 'https://locks.example.com' as string | null,
}));

vi.mock('@/config/commerce', async () => {
  const actual = await vi.importActual<typeof import('@/config/commerce')>('@/config/commerce');
  return {
    ...actual,
    getLocksUrl: () => paykitSetupConfig.locksUrl,
    getPaykitSetupUrl: () => paykitSetupConfig.setupUrl,
    getPaykitSetupCreatorParam: () => paykitSetupConfig.creatorParam,
  };
});

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

function bound(resource: string, criterionId = 'criterion-1') {
  return {
    client_binding: {
      client_reference: CLIENT_REFERENCE,
      pubky_lock_resource: resource,
      criterion_ids: [criterionId],
    },
  };
}

function lifecycle(status: 'pending' | 'completed' = 'pending') {
  return {
    creator: `pubky${CREATOR}`,
    bundle_id: BUNDLE_ID,
    status,
    submitted_at: '2026-08-19T23:00:00.000Z',
    started_at: null,
    completed_at: status === 'completed' ? '2026-08-19T23:01:00.000Z' : null,
    failure_message: null,
  };
}

describe('LocksGatewayService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sdkMocks.init.mockResolvedValue(undefined);
    sdkMocks.generateBundleId.mockReturnValue({ toString: () => BUNDLE_ID });
  });

  it('generates bundle ids through the SDK and initializes the WASM module once', async () => {
    await expect(LocksGatewayService.generateBundleId()).resolves.toBe(BUNDLE_ID);
    await expect(LocksGatewayService.generateBundleId()).resolves.toBe(BUNDLE_ID);

    expect(sdkMocks.init).toHaveBeenCalledTimes(1);
    expect(sdkMocks.generateBundleId).toHaveBeenCalledTimes(2);
    // Identifier generation is local WASM — no Lock Server round trip.
    expect(fetch).not.toHaveBeenCalled();
  });

  it('submits the canonical empty Paykit proof with the payment reference and no invoice material', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ ...lifecycle(), ...bound(`pubky${CREATOR}/pub/locks.app/lock.json`) }),
    );

    await LocksGatewayService.submitPaykitProof({
      creatorPubky: CREATOR,
      readerPubky: READER,
      bundleId: BUNDLE_ID,
      lockResource: `pubky://${CREATOR}/pub/locks.app/lock.json`,
      criterionId: 'criterion-1',
      clientReference: CLIENT_REFERENCE,
    });

    expect(fetch).toHaveBeenCalledWith(
      'https://locks.example.com/proof-bundles',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          submitted_proof_bundle: {
            version: 1,
            bundle_id: BUNDLE_ID,
            pubky_lock_resource: `pubky${CREATOR}/pub/locks.app/lock.json`,
            reader_public_key: `pubky${READER}`,
            client_reference: CLIENT_REFERENCE,
            proofs: [{ criterion_id: 'criterion-1', verifier_type: 'paykit-payment', payload: {} }],
          },
        }),
      }),
    );
  });

  describe('payment reference binding (pubky/locks#52)', () => {
    const submit = (clientReference = CLIENT_REFERENCE) =>
      LocksGatewayService.submitPaykitProof({
        creatorPubky: CREATOR,
        readerPubky: READER,
        bundleId: BUNDLE_ID,
        lockResource: `pubky://${CREATOR}/pub/locks.app/lock.json`,
        criterionId: 'criterion-1',
        clientReference,
      });

    it('returns the lifecycle when the Lock Server echoes the reference it was sent', async () => {
      vi.mocked(fetch).mockResolvedValueOnce(
        jsonResponse({ ...lifecycle(), ...bound(`pubky${CREATOR}/pub/locks.app/lock.json`) }),
      );

      await expect(submit()).resolves.toMatchObject({
        status: 'pending',
        client_binding: { client_reference: CLIENT_REFERENCE, criterion_ids: ['criterion-1'] },
      });
    });

    it.each([
      ['no binding (a Lock Server before v0.1.1-rc2)', {}],
      ['a null binding', { client_binding: null }],
      [
        'another payment reference',
        {
          client_binding: {
            client_reference: 'someone-elses-reference',
            pubky_lock_resource: 'x',
            criterion_ids: ['criterion-1'],
          },
        },
      ],
    ])('refuses a submit answered with %s, after the bundle is stored', async (_label, extra) => {
      vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ ...lifecycle(), ...extra }));

      await expect(submit()).rejects.toMatchObject({ name: 'AppError', code: 'INVALID_RESPONSE' });
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    it.each(['', 'a\nb', 'a\u0000b', 'a\u007fb', 'a\u0085b', 'é'.repeat(33)])(
      'sends nothing for a reference the Lock Server would refuse (%j)',
      async (reference) => {
        await expect(submit(reference)).rejects.toMatchObject({ name: 'AppError', code: 'INVALID_INPUT' });
        expect(fetch).not.toHaveBeenCalled();
      },
    );

    it('accepts the references the service mints and the Lock Server limits', () => {
      expect(isValidLocksClientReference(CLIENT_REFERENCE)).toBe(true);
      expect(isValidLocksClientReference('a')).toBe(true);
      expect(isValidLocksClientReference('a'.repeat(64))).toBe(true);
      expect(isValidLocksClientReference('a'.repeat(65))).toBe(false);
      expect(isValidLocksClientReference('é'.repeat(32))).toBe(true);
    });

    it('reads the echoed binding on a lookup and treats its absence as an older Lock Server', async () => {
      vi.mocked(fetch)
        .mockResolvedValueOnce(jsonResponse({ ...lifecycle('completed'), ...bound('r') }))
        .mockResolvedValueOnce(jsonResponse(lifecycle('completed')));

      const withBinding = await LocksGatewayService.lookupVerification(CREATOR, BUNDLE_ID);
      expect(withBinding.client_binding?.client_reference).toBe(CLIENT_REFERENCE);
      const without = await LocksGatewayService.lookupVerification(CREATOR, BUNDLE_ID);
      expect(without.client_binding).toBeUndefined();
    });

    it('rejects a binding that is not the documented shape', async () => {
      vi.mocked(fetch).mockResolvedValueOnce(
        jsonResponse({ ...lifecycle(), client_binding: { client_reference: CLIENT_REFERENCE } }),
      );

      await expect(LocksGatewayService.lookupVerification(CREATOR, BUNDLE_ID)).rejects.toMatchObject({
        name: 'AppError',
        code: 'INVALID_RESPONSE',
      });
    });
  });

  it('rejects a lock resource that is not owned by the creator without any network call', async () => {
    await expect(
      LocksGatewayService.submitPaykitProof({
        creatorPubky: CREATOR,
        readerPubky: READER,
        bundleId: BUNDLE_ID,
        lockResource: `pubky://${READER}/pub/locks.app/lock.json`,
        criterionId: 'criterion-1',
        clientReference: CLIENT_REFERENCE,
      }),
    ).rejects.toMatchObject({ name: 'AppError', code: 'INVALID_INPUT' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('looks up lifecycle and requests a credential without putting bearer ids in URLs', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonResponse(lifecycle('completed')))
      .mockResolvedValueOnce(jsonResponse({ credential: 'opaque-secret', expires_at: '2026-08-20T00:00:00.000Z' }));

    await expect(LocksGatewayService.lookupVerification(CREATOR, BUNDLE_ID)).resolves.toMatchObject({
      status: 'completed',
    });
    await expect(LocksGatewayService.issueAccessCredential(CREATOR, BUNDLE_ID)).resolves.toMatchObject({
      credential: 'opaque-secret',
    });

    expect(vi.mocked(fetch).mock.calls[0][0]).toBe('https://locks.example.com/verification-task-lookups');
    expect(vi.mocked(fetch).mock.calls[1][0]).toBe('https://locks.example.com/access-credentials');
    expect(vi.mocked(fetch).mock.calls.flatMap((call) => String(call[0]))).not.toContain(BUNDLE_ID);
  });

  // `p`, `u`, `b`, `k` and `y` are z-base-32 characters, so a bare id can start with `pubky`.
  it('sends the Lock Server the prefixed creator whether it gets the bare or the prefixed id', async () => {
    const bare = 'pubky3f4khszd4gzg38bsazw88dmcfws36js9ct19s9dikb3a9ht';
    for (const input of [bare, `pubky${bare}`]) {
      vi.mocked(fetch).mockResolvedValueOnce(
        jsonResponse({ credential: 'opaque-secret', expires_at: '2026-08-20T00:00:00.000Z' }),
      );
      await LocksGatewayService.issueAccessCredential(input, BUNDLE_ID);
      const init = vi.mocked(fetch).mock.calls.at(-1)?.[1] as RequestInit;
      expect(JSON.parse(String(init.body)).creator).toBe(`pubky${bare}`);
    }
  });

  it('reads the durable-admission lifecycle fields (pubky/locks#72) and stays compatible without them', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        jsonResponse({ ...lifecycle(), status_message: 'Reader wallet setup needed', terminal_reason: null }),
      )
      .mockResolvedValueOnce(jsonResponse(lifecycle()));

    await expect(LocksGatewayService.lookupVerification(CREATOR, BUNDLE_ID)).resolves.toMatchObject({
      status: 'pending',
      status_message: 'Reader wallet setup needed',
      terminal_reason: null,
    });
    const legacy = await LocksGatewayService.lookupVerification(CREATOR, BUNDLE_ID);
    expect(legacy.status).toBe('pending');
    expect(legacy.status_message).toBeUndefined();
  });

  it('reads admission_deadline_at and a terminal reason, and stays compatible without them (rc8)', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonResponse({ ...lifecycle(), admission_deadline_at: '2026-08-19T23:10:00.000Z' }))
      .mockResolvedValueOnce(jsonResponse({ ...lifecycle(), status: 'expired', terminal_reason: 'proposal_expired' }))
      .mockResolvedValueOnce(jsonResponse(lifecycle()));

    await expect(LocksGatewayService.lookupVerification(CREATOR, BUNDLE_ID)).resolves.toMatchObject({
      admission_deadline_at: '2026-08-19T23:10:00.000Z',
    });
    await expect(LocksGatewayService.lookupVerification(CREATOR, BUNDLE_ID)).resolves.toMatchObject({
      status: 'expired',
      terminal_reason: 'proposal_expired',
    });
    const legacy = await LocksGatewayService.lookupVerification(CREATOR, BUNDLE_ID);
    expect(legacy.admission_deadline_at).toBeUndefined();
  });

  describe('refused submits', () => {
    const submit = () =>
      LocksGatewayService.submitPaykitProof({
        creatorPubky: CREATOR,
        readerPubky: READER,
        bundleId: BUNDLE_ID,
        lockResource: `pubky://${CREATOR}/pub/locks.app/lock.json`,
        criterionId: 'criterion-1',
        clientReference: CLIENT_REFERENCE,
      });
    const refused = (status: number, code: string) =>
      new Response(JSON.stringify({ error: { code, message: 'SENTINEL_SERVER_TEXT' } }), {
        status,
        headers: { 'content-type': 'application/json' },
      });

    it.each([
      [422, 'reader_pubky_unresolvable'],
      [502, 'paykit_invoice_creation_failed'],
      [404, 'content_lock_not_found'],
      [409, 'task_state_conflict'],
      [422, 'paykit_not_configured'],
      [422, 'unsupported_verifier_type'],
      [400, 'invalid_request'],
    ])('keeps the closed Lock Server code of a %i %s refusal for the buyer copy', async (status, code) => {
      vi.mocked(fetch).mockResolvedValueOnce(refused(status, code));

      const error = (await submit().catch((caught: unknown) => caught)) as AppError;

      expect(error.name).toBe('AppError');
      expect(error.context).toMatchObject({ statusCode: status, locksCode: code });
      expect(JSON.stringify(error.context)).not.toContain('SENTINEL_SERVER_TEXT');
    });

    it('drops any code it has no buyer copy for, and any body that is not a Lock Server error', async () => {
      vi.mocked(fetch)
        .mockResolvedValueOnce(refused(409, 'some_future_code'))
        .mockResolvedValueOnce(new Response('<html>bad gateway</html>', { status: 502 }))
        .mockResolvedValueOnce(new Response('null', { status: 500, headers: { 'content-type': 'application/json' } }));

      for (const status of [409, 502, 500]) {
        const error = (await submit().catch((caught: unknown) => caught)) as AppError;
        expect(error.context).toMatchObject({ statusCode: status });
        expect(error.context).not.toHaveProperty('locksCode');
      }
    });
  });

  it('finds a task by handle and reads 404 verification_task_not_found as no task', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonResponse(lifecycle()))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { code: 'verification_task_not_found' } }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(new Response('{}', { status: 500, headers: { 'content-type': 'application/json' } }));

    await expect(LocksGatewayService.findVerification(CREATOR, BUNDLE_ID)).resolves.toMatchObject({
      status: 'pending',
    });
    await expect(LocksGatewayService.findVerification(CREATOR, BUNDLE_ID)).resolves.toBeNull();
    await expect(LocksGatewayService.findVerification(CREATOR, BUNDLE_ID)).rejects.toMatchObject({ name: 'AppError' });
    expect(
      vi.mocked(fetch).mock.calls.every((call) => call[0] === 'https://locks.example.com/verification-task-lookups'),
    ).toBe(true);
  });

  it('rejects malformed lifecycle and credential responses as INVALID_RESPONSE', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonResponse({ ...lifecycle(), status: 'not-a-status' }))
      .mockResolvedValueOnce(jsonResponse({ credential: '' }));

    await expect(LocksGatewayService.lookupVerification(CREATOR, BUNDLE_ID)).rejects.toMatchObject({
      name: 'AppError',
      code: 'INVALID_RESPONSE',
    });
    await expect(LocksGatewayService.issueAccessCredential(CREATOR, BUNDLE_ID)).rejects.toMatchObject({
      name: 'AppError',
      code: 'INVALID_RESPONSE',
    });
  });

  it('uses bearer authorization only for guarded content retrieval', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/jpeg' } }),
    );

    await LocksGatewayService.fetchGuardedContent('orders/proof image.jpg', 'opaque-secret');

    expect(fetch).toHaveBeenCalledWith(
      'https://locks.example.com/priv-resources/content/orders/proof%20image.jpg',
      expect.objectContaining({ headers: { authorization: 'Bearer opaque-secret' } }),
    );
  });

  it('exchanges a legacy-connect completion for a frontend session', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ session_token: 'opaque-frontend-token', creator: `pubky${CREATOR}` }),
    );

    await expect(LocksGatewayService.createFrontendSession('one-time-code', 'opaque-state')).resolves.toEqual({
      session_token: 'opaque-frontend-token',
      creator: `pubky${CREATOR}`,
    });

    expect(fetch).toHaveBeenCalledWith(
      'https://locks.example.com/frontend-sessions',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ code: 'one-time-code', state: 'opaque-state' }),
      }),
    );
  });

  it('rejects a malformed frontend session response', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ token: 'wrong-shape' }));

    await expect(LocksGatewayService.createFrontendSession('one-time-code', 'opaque-state')).rejects.toMatchObject({
      name: 'AppError',
    });
  });

  it('does not put a truncated access-credential body into error context', async () => {
    const sentinel = 'locks-access-credential-sentinel';
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(`{"credential":"${sentinel}","expires_at":"`, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const loggerError = vi.spyOn(Logger, 'error');

    const error = (await LocksGatewayService.issueAccessCredential(CREATOR, BUNDLE_ID).catch(
      (caught: unknown) => caught,
    )) as AppError;

    expect(error).toMatchObject({ code: 'INVALID_RESPONSE' });
    expect(JSON.stringify(error.context)).not.toContain(sentinel);
    expect(error.context).not.toHaveProperty('responseText');
    expect(error.cause).toBeUndefined();
    expect(JSON.stringify(loggerError.mock.calls)).not.toContain(sentinel);
    loggerError.mockRestore();
  });

  it('does not put a truncated frontend-session body into error context', async () => {
    const sentinel = 'locks-frontend-session-sentinel';
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(`{"session_token":"${sentinel}","creator":"pubky`, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const loggerError = vi.spyOn(Logger, 'error');

    const error = (await LocksGatewayService.createFrontendSession('one-time-code', 'opaque-state').catch(
      (caught: unknown) => caught,
    )) as AppError;

    expect(error).toMatchObject({ code: 'INVALID_RESPONSE' });
    expect(JSON.stringify(error.context)).not.toContain(sentinel);
    expect(error.context).not.toHaveProperty('responseText');
    expect(error.cause).toBeUndefined();
    expect(JSON.stringify(loggerError.mock.calls)).not.toContain(sentinel);
    loggerError.mockRestore();
  });

  it('builds exact-origin Paykit setup callbacks with the creator the paykit-server fork requires', () => {
    paykitSetupConfig.creatorParam = true;
    expect(
      LocksGatewayService.buildPaykitSetupUrl(
        'https://app.example.com/marketplace/settings',
        'opaque-state',
        'gy1wnkhfwezwdnawnur1bc3kw1x3jf5ggjj3cm37e31i5ntq3pco',
      ),
    ).toBe(
      'https://paykit.example.com/setup?return_to=https%3A%2F%2Fapp.example.com%2Fmarketplace%2Fsettings&state=opaque-state&creator=gy1wnkhfwezwdnawnur1bc3kw1x3jf5ggjj3cm37e31i5ntq3pco',
    );
  });

  // Upstream pubky/paykit-server `http/setup.rs::parse_setup_query` (master
  // 722ef26, feat/lock-payment-draining 7f1fec9) accepts exactly one
  // `return_to` and one `state` and answers 400 invalid_request otherwise.
  it('builds the upstream Paykit setup URL with only return_to and state', () => {
    paykitSetupConfig.creatorParam = false;
    try {
      const built = LocksGatewayService.buildPaykitSetupUrl(
        'https://app.example.com/marketplace/settings',
        'opaque-state',
        'gy1wnkhfwezwdnawnur1bc3kw1x3jf5ggjj3cm37e31i5ntq3pco',
      );
      expect(built).toBe(
        'https://paykit.example.com/setup?return_to=https%3A%2F%2Fapp.example.com%2Fmarketplace%2Fsettings&state=opaque-state',
      );
      expect([...new URL(built).searchParams.keys()]).toEqual(['return_to', 'state']);
    } finally {
      paykitSetupConfig.creatorParam = true;
    }
  });

  describe('buildPaykitReconnectUrl', () => {
    const returnTo = 'https://app.example.com/marketplace/settings';
    const creator = 'gy1wnkhfwezwdnawnur1bc3kw1x3jf5ggjj3cm37e31i5ntq3pco';

    // Upstream pubky/paykit-server answers `GET /setup/reconnect` with a
    // required `creator` plus `return_to` and `state`; `/setup` rejects `creator`.
    it('builds the reconnect URL beside the setup URL with creator, return_to and state', () => {
      const built = LocksGatewayService.buildPaykitReconnectUrl(returnTo, 'opaque-state', creator);
      expect(built).toBe(
        `https://paykit.example.com/setup/reconnect?creator=pubky${creator}&return_to=https%3A%2F%2Fapp.example.com%2Fmarketplace%2Fsettings&state=opaque-state`,
      );
      expect([...new URL(built).searchParams.keys()]).toEqual(['creator', 'return_to', 'state']);
    });

    // `asset=USDT` asks Bitkit for the USDT address alone and keeps the Bitcoin
    // account (paykit-server#111).
    it('adds asset=USDT for a USDT-only reconnect', () => {
      const built = new URL(LocksGatewayService.buildPaykitReconnectUrl(returnTo, 'opaque-state', creator, 'USDT'));
      expect([...built.searchParams.keys()]).toEqual(['creator', 'return_to', 'state', 'asset']);
      expect(built.searchParams.get('asset')).toBe('USDT');
    });

    it('always sends creator, even where the setup URL deliberately omits it', () => {
      paykitSetupConfig.creatorParam = false;
      try {
        expect(LocksGatewayService.buildPaykitSetupUrl(returnTo, 'opaque-state', creator)).not.toContain('creator=');
        expect(
          new URL(LocksGatewayService.buildPaykitReconnectUrl(returnTo, 'opaque-state', creator)).searchParams.get(
            'creator',
          ),
        ).toBe(`pubky${creator}`);
      } finally {
        paykitSetupConfig.creatorParam = true;
      }
    });

    // Upstream `parse_setup_query` -> `parse_creator` accepts only the
    // canonical `pubky<z32>` form; the bare z32 id answers 400 invalid_request.
    it('sends the bare seller id in the pubky-prefixed form Paykit parses', () => {
      const z32 = '3f4khszd4gzg38bsazw88dmcfws36js9ct19s9dikb3a9ht3r84y';
      const built = new URL(LocksGatewayService.buildPaykitReconnectUrl(returnTo, 'opaque-state', z32));
      expect(built.searchParams.get('creator')).toBe(`pubky${z32}`);
    });

    it('prefixes a bare id that itself starts with pubky', () => {
      const z32 = 'pubky3f4khszd4gzg38bsazw88dmcfws36js9ct19s9dikb3a9ht';
      const built = new URL(LocksGatewayService.buildPaykitReconnectUrl(returnTo, 'opaque-state', z32));
      expect(built.searchParams.get('creator')).toBe(`pubky${z32}`);
    });

    it('builds /setup/reconnect from the configured origin, whatever path or query the setup URL carries', () => {
      for (const configured of [
        'https://paykit.example.com/setup/?stale=1#embed',
        'https://paykit.example.com/setup',
        'https://paykit.example.com',
        'https://paykit.example.com/custom/setup',
      ]) {
        paykitSetupConfig.setupUrl = configured;
        try {
          const built = new URL(LocksGatewayService.buildPaykitReconnectUrl(returnTo, 'opaque-state', creator));
          expect(built.origin).toBe('https://paykit.example.com');
          expect(built.pathname).toBe('/setup/reconnect');
          expect([...built.searchParams.keys()]).toEqual(['creator', 'return_to', 'state']);
          expect(built.hash).toBe('');
        } finally {
          paykitSetupConfig.setupUrl = 'https://paykit.example.com/setup';
        }
      }
    });
  });

  describe('fail-closed when PUBKY_RUNTIME_LOCKS_URL is omitted', () => {
    it('refuses Locks requests without contacting loopback when getLocksUrl() is null', async () => {
      const fetchSpy = vi.fn<typeof fetch>();
      vi.stubGlobal('fetch', fetchSpy);
      paykitSetupConfig.locksUrl = null;
      try {
        await expect(
          LocksGatewayService.submitPaykitProof({
            bundleId: BUNDLE_ID,
            creatorPubky: CREATOR,
            lockResource: `pubky://${CREATOR}/pub/app.locks/01J00000000000000000000000.json`,
            criterionId: 'criterion-1',
            readerPubky: READER,
            clientReference: CLIENT_REFERENCE,
          }),
        ).rejects.toThrow('Locks payment server is not configured in this deployment.');
        await expect(LocksGatewayService.lookupVerification(CREATOR, BUNDLE_ID)).rejects.toThrow(
          'Locks payment server is not configured in this deployment.',
        );
        await expect(LocksGatewayService.issueAccessCredential(CREATOR, BUNDLE_ID)).rejects.toThrow(
          'Locks payment server is not configured in this deployment.',
        );
        await expect(LocksGatewayService.fetchGuardedContent('ebook.pdf', 'token')).rejects.toThrow(
          'Locks payment server is not configured in this deployment.',
        );
        expect(fetchSpy).not.toHaveBeenCalled();
      } finally {
        paykitSetupConfig.locksUrl = 'https://locks.example.com';
        vi.unstubAllGlobals();
      }
    });
  });
});

describe('LocksGatewayService.isPaykitCreatorHeld', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('asks the same-origin creator route with the pubky-prefixed creator and returns its answer', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ held: true }));

    await expect(LocksGatewayService.isPaykitCreatorHeld(CREATOR)).resolves.toBe(true);

    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(String(url)).toMatch(/\/api\/paykit-creator\?creator=pubky/);
    expect(new URL(String(url), 'https://shop.example').searchParams.get('creator')).toBe(`pubky${CREATOR}`);
    expect(init).toMatchObject({ method: 'GET', credentials: 'omit', cache: 'no-store' });
  });

  it('keeps the creator out of the error context and the log when the lookup is refused', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 'rate_limited' }), {
        status: 429,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const loggerError = vi.spyOn(Logger, 'error');

    const error = (await LocksGatewayService.isPaykitCreatorHeld(CREATOR).catch(
      (caught: unknown) => caught,
    )) as AppError;

    expect(error.name).toBe('AppError');
    expect(error.context).toMatchObject({ statusCode: 429 });
    expect(String(error.context?.endpoint)).toMatch(/\/api\/paykit-creator$/);
    expect(JSON.stringify(error.context)).not.toContain(CREATOR);
    expect(JSON.stringify(loggerError.mock.calls)).not.toContain(CREATOR);
    loggerError.mockRestore();
  });

  it('keeps the creator out of the error context when the lookup cannot reach the route', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const loggerError = vi.spyOn(Logger, 'error');

    const error = (await LocksGatewayService.isPaykitCreatorHeld(CREATOR).catch(
      (caught: unknown) => caught,
    )) as AppError;

    expect(error.name).toBe('AppError');
    expect(JSON.stringify(error.context)).not.toContain(CREATOR);
    expect(JSON.stringify(loggerError.mock.calls)).not.toContain(CREATOR);
    loggerError.mockRestore();
  });

  it.each([
    ['a body without held', { answer: true }],
    ['a held that is not a boolean', { held: 'yes' }],
  ])('rejects %s as an invalid server response, without the creator', async (_name, body) => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(body));
    const loggerError = vi.spyOn(Logger, 'error');

    const error = (await LocksGatewayService.isPaykitCreatorHeld(CREATOR).catch(
      (caught: unknown) => caught,
    )) as AppError;

    expect(error).toMatchObject({ name: 'AppError', code: 'INVALID_RESPONSE' });
    expect(JSON.stringify(error.context)).not.toContain(CREATOR);
    expect(JSON.stringify(loggerError.mock.calls)).not.toContain(CREATOR);
    loggerError.mockRestore();
  });

  it('keeps the creator out of the error context when the body is not JSON', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response('not json', { status: 200, headers: { 'content-type': 'application/json' } }),
    );

    const error = (await LocksGatewayService.isPaykitCreatorHeld(CREATOR).catch(
      (caught: unknown) => caught,
    )) as AppError;

    expect(error.name).toBe('AppError');
    expect(JSON.stringify(error.context)).not.toContain(CREATOR);
  });
});
