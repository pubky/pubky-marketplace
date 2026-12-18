import type { Session } from '@synonymdev/pubky';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommerceApplication } from '@/application/commerce/commerce';
import { bumpAuthEpoch } from '@/controllers/auth/auth-epoch';
import { MarketplaceGrantSessionCoordinator } from '@/coordinators/marketplace-grant-session/marketplace-grant-session';
import { ServerErrorCode, TimeoutErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import { ErrorService } from '@/libs/error/error.types';
import { HomeserverService } from '@/services/homeserver/homeserver';
import type { MintedGrantSession } from '@/services/marketplace/marketplace-grant-session';
import type { MarketplaceSessionEndedEvent } from '@/services/marketplace/marketplace-session';
import { clearPersistedAuthIdentity } from '@/stores/auth/auth.persisted';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useCommerceStore } from '@/stores/commerce/commerce.store';
import { AUTH_PERSIST_KEY } from '@/stores/persistedKeys';
import { asOpaque } from '@/test-utils/type-assertions';
import { CommerceController } from './commerce';

const runtime = vi.hoisted(() => ({ grantSessions: true }));
vi.mock('@/libs/runtime-config/runtime-config', async (original) => ({
  ...(await original<typeof import('@/libs/runtime-config/runtime-config')>()),
  getMarketplaceGrantSessionEnabled: () => runtime.grantSessions,
}));
vi.mock('@/config/commerce', async (original) => ({
  ...(await original<typeof import('@/config/commerce')>()),
  getMarketplaceUrl: () => 'https://svc.example/api',
}));
vi.mock('@/libs/logger/logger', () => ({
  Logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const PUBKY = 'y'.repeat(52);
const OTHER_PUBKY = 'z'.repeat(52);
const CAPS = '/pub/pubky.app/marketplace-service/v1/:rw,/priv/pubky.app/:rw';
const MINTED: MintedGrantSession = {
  token: 't'.repeat(43),
  sessionId: '22222222-2222-4222-8222-222222222222',
  pubky: PUBKY,
  capabilities: CAPS,
  expiresAt: '2099-01-01T00:00:00.000Z',
};
const INFO = { pubky: PUBKY, capabilities: CAPS, expiresAt: MINTED.expiresAt, issuedAt: '2026-10-15T00:00:00.000Z' };

function signIn(pubky = PUBKY, grant: object | null = {}) {
  if (useAuthStore.getState().currentUserPubky !== pubky) {
    clearPersistedAuthIdentity();
  }
  const session = asOpaque<Session>({ grant: grant ?? undefined, info: { publicKey: { z32: () => pubky } } });
  useAuthStore.setState({ session, currentUserPubky: pubky, isLoggingOut: false });
  return session;
}

/** Lets every already-settled promise chain run; the mocks here never wait on timers. */
async function flushMicrotasks() {
  for (let round = 0; round < 20; round += 1) await Promise.resolve();
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

let mint: ReturnType<typeof vi.spyOn>;
let install: ReturnType<typeof vi.spyOn>;
let revoke: ReturnType<typeof vi.spyOn>;
let restore: ReturnType<typeof vi.spyOn>;
let active: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  window.localStorage.clear();
  runtime.grantSessions = true;
  useCommerceStore.getState().setMarketplaceSession(null);
  mint = vi.spyOn(CommerceApplication, 'mintMarketplaceSessionFromGrant').mockResolvedValue(MINTED);
  install = vi.spyOn(CommerceApplication, 'installGrantMarketplaceSession').mockReturnValue(INFO);
  revoke = vi.spyOn(CommerceApplication, 'revokeGrantMarketplaceSession').mockResolvedValue(undefined);
  restore = vi.spyOn(CommerceApplication, 'restoreMarketplaceSession').mockReturnValue(null);
  active = vi.spyOn(CommerceApplication, 'hasActiveMarketplaceSession').mockReturnValue(false);
});
afterEach(() => {
  CommerceController.unbindMarketplaceSessionStore();
  MarketplaceGrantSessionCoordinator.resetInstance();
  vi.restoreAllMocks();
  useAuthStore.setState({ session: null, currentUserPubky: null, isLoggingOut: false });
  useCommerceStore.getState().setMarketplaceSession(null);
  window.localStorage.clear();
});

describe('CommerceController.ensureMarketplaceSessionFromGrant', () => {
  it('mints from the sign-in grant and mirrors the session into the store', async () => {
    const session = signIn();
    await expect(CommerceController.ensureMarketplaceSessionFromGrant()).resolves.toEqual(INFO);
    expect(mint).toHaveBeenCalledWith({ grant: asOpaque<{ grant: unknown }>(session).grant, pubky: PUBKY });
    expect(install).toHaveBeenCalledWith(MINTED, PUBKY);
    expect(useCommerceStore.getState().marketplaceSession).toEqual(INFO);
  });

  it('does nothing with the flag off, without a grant, or while signing out', async () => {
    runtime.grantSessions = false;
    signIn();
    expect(await CommerceController.ensureMarketplaceSessionFromGrant()).toBeNull();
    runtime.grantSessions = true;
    signIn(PUBKY, null);
    expect(await CommerceController.ensureMarketplaceSessionFromGrant()).toBeNull();
    signIn();
    useAuthStore.setState({ isLoggingOut: true });
    expect(await CommerceController.ensureMarketplaceSessionFromGrant()).toBeNull();
    expect(mint).not.toHaveBeenCalled();
  });

  it('adopts a persisted session instead of minting', async () => {
    signIn();
    restore.mockReturnValue(INFO);
    await expect(CommerceController.ensureMarketplaceSessionFromGrant()).resolves.toEqual(INFO);
    expect(mint).not.toHaveBeenCalled();
  });

  it('returns the active session without minting', async () => {
    signIn();
    active.mockReturnValue(true);
    useCommerceStore.getState().setMarketplaceSession(INFO);
    await expect(CommerceController.ensureMarketplaceSessionFromGrant()).resolves.toEqual(INFO);
    expect(mint).not.toHaveBeenCalled();
  });

  it('shares one attempt between concurrent callers', async () => {
    signIn();
    const pending = deferred<MintedGrantSession>();
    mint.mockReturnValue(pending.promise);
    const first = CommerceController.ensureMarketplaceSessionFromGrant();
    expect(useCommerceStore.getState().isRestoringMarketplaceSession).toBe(true);
    const second = CommerceController.ensureMarketplaceSessionFromGrant();
    pending.resolve(MINTED);
    await expect(Promise.all([first, second])).resolves.toEqual([INFO, INFO]);
    expect(useCommerceStore.getState().isRestoringMarketplaceSession).toBe(false);
    expect(mint).toHaveBeenCalledTimes(1);
  });

  it('clears isRestoringMarketplaceSession when minting fails', async () => {
    signIn();
    const pending = deferred<MintedGrantSession>();
    mint.mockReturnValue(pending.promise);
    const attempt = CommerceController.ensureMarketplaceSessionFromGrant();
    expect(useCommerceStore.getState().isRestoringMarketplaceSession).toBe(true);
    pending.reject(new Error('homeserver_proof_invalid'));
    await expect(attempt).resolves.toBeNull();
    expect(useCommerceStore.getState().isRestoringMarketplaceSession).toBe(false);
  });

  it('surfaces a shared 429 or network failure to a throwing caller joining a non-throwing mint', async () => {
    signIn();
    const pending = deferred<MintedGrantSession>();
    mint.mockReturnValue(pending.promise);
    const rateLimited = new Error('rate_limited_429');

    const coordinatorCall = CommerceController.ensureMarketplaceSessionFromGrant();
    const setupCall = CommerceController.ensureMarketplaceSessionFromGrant({
      retryAfterFailure: true,
      throwOnFailure: true,
    });
    pending.reject(rateLimited);

    await expect(coordinatorCall).resolves.toBeNull();
    await expect(setupCall).rejects.toBe(rateLimited);
    expect(mint).toHaveBeenCalledTimes(1);
  });

  it('keeps a non-throwing caller returning null when joining a failing throwing mint', async () => {
    signIn();
    const pending = deferred<MintedGrantSession>();
    mint.mockReturnValue(pending.promise);
    const networkFailure = new TypeError('Failed to fetch');

    const setupCall = CommerceController.ensureMarketplaceSessionFromGrant({
      retryAfterFailure: true,
      throwOnFailure: true,
    });
    const coordinatorCall = CommerceController.ensureMarketplaceSessionFromGrant();
    pending.reject(networkFailure);

    await expect(setupCall).rejects.toBe(networkFailure);
    await expect(coordinatorCall).resolves.toBeNull();
    expect(mint).toHaveBeenCalledTimes(1);
  });

  it('does not let a forced fresh caller join a non-fresh restore', async () => {
    signIn();
    const restored = { ...INFO, issuedAt: '2026-10-15T00:00:01.000Z' };
    restore.mockReturnValue(restored);

    const restoring = CommerceController.ensureMarketplaceSessionFromGrant();
    const forced = CommerceController.ensureMarketplaceSessionFromGrant({ forceFresh: true });

    await expect(restoring).resolves.toEqual(restored);
    await expect(forced).resolves.toEqual(INFO);
    expect(mint).toHaveBeenCalledTimes(1);
    expect(restore).toHaveBeenCalledTimes(1);
  });

  it('reuses a fresh mint from a concurrent non-fresh flight instead of starting a second mint', async () => {
    signIn();
    const inFlight = deferred<MintedGrantSession>();
    mint.mockReturnValueOnce(inFlight.promise).mockRejectedValueOnce(new Error('unexpected_second_mint'));

    const nonFresh = CommerceController.ensureMarketplaceSessionFromGrant();
    const forced = CommerceController.ensureMarketplaceSessionFromGrant({
      retryAfterFailure: true,
      throwOnFailure: true,
      forceFresh: true,
    });
    inFlight.resolve(MINTED);

    await expect(nonFresh).resolves.toEqual(INFO);
    await expect(forced).resolves.toEqual(INFO);
    expect(mint).toHaveBeenCalledTimes(1);
    expect(install).toHaveBeenCalledTimes(1);
  });

  it('reuses the coordinator fresh mint triggered when clearing a rejected bearer during claim recovery', async () => {
    signIn();
    useCommerceStore.getState().setMarketplaceSession({ ...INFO, issuedAt: '2026-10-15T00:00:01.000Z' });
    const coordinatorFlight = deferred<MintedGrantSession>();
    mint.mockReturnValueOnce(coordinatorFlight.promise).mockRejectedValueOnce(new Error('second_mint_must_not_run'));
    MarketplaceGrantSessionCoordinator.getInstance().start();

    // Clearing the rejected bearer synchronously wakes the coordinator's normal flight.
    useCommerceStore.getState().setMarketplaceSession(null);
    const recovered = CommerceController.ensureMarketplaceSessionFromGrant({
      retryAfterFailure: true,
      throwOnFailure: true,
      forceFresh: true,
    });
    coordinatorFlight.resolve(MINTED);

    await expect(recovered).resolves.toEqual(INFO);
    expect(mint).toHaveBeenCalledTimes(1);
    expect(install).toHaveBeenCalledTimes(1);
  });

  it('keeps a failed coordinator mint single-flight for forced callers, including an ambiguous POST', async () => {
    signIn();
    useCommerceStore.getState().setMarketplaceSession(INFO);
    const pending = deferred<MintedGrantSession>();
    mint.mockReturnValueOnce(pending.promise);
    MarketplaceGrantSessionCoordinator.getInstance().start();
    useCommerceStore.getState().setMarketplaceSession(null);
    const silent = CommerceController.ensureMarketplaceSessionFromGrant({ forceFresh: true });
    const throwing = CommerceController.ensureMarketplaceSessionFromGrant({
      forceFresh: true,
      throwOnFailure: true,
      retryAfterFailure: true,
    });
    const failure = Err.timeout(TimeoutErrorCode.REQUEST_TIMEOUT, 'timeout', {
      service: ErrorService.Marketplace,
      operation: 'marketplaceGrantSession',
      context: { ambiguousCommit: true },
    });
    pending.reject(failure);

    await expect(silent).resolves.toBeNull();
    await expect(throwing).rejects.toBe(failure);
    expect(mint).toHaveBeenCalledTimes(1);
    expect(CommerceController.getGrantSessionRetryDelayMs()).toBeNull();

    // A later explicit retry is still allowed.
    await expect(CommerceController.ensureMarketplaceSessionFromGrant({ forceFresh: true })).resolves.toEqual(INFO);
    expect(mint).toHaveBeenCalledTimes(2);
  });

  it('surfaces the shared 429 and honours Retry-After before the coordinator tries again', async () => {
    vi.useFakeTimers();
    try {
      signIn();
      const failure = Err.server(ServerErrorCode.SERVICE_UNAVAILABLE, 'rate_limited', {
        service: ErrorService.Marketplace,
        operation: 'marketplaceGrantSession',
        context: { statusCode: 429, retryAfter: 90 },
      });
      mint.mockRejectedValueOnce(failure);
      MarketplaceGrantSessionCoordinator.getInstance().start();
      await expect(
        CommerceController.ensureMarketplaceSessionFromGrant({
          forceFresh: true,
          throwOnFailure: true,
          retryAfterFailure: true,
        }),
      ).rejects.toBe(failure);

      await vi.advanceTimersByTimeAsync(89_999);
      expect(mint).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(mint).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not schedule a retry when the server cooldown would overflow a browser timer', async () => {
    signIn();
    mint.mockRejectedValueOnce(
      Err.server(ServerErrorCode.SERVICE_UNAVAILABLE, 'rate_limited', {
        service: ErrorService.Marketplace,
        operation: 'marketplaceGrantSession',
        context: { statusCode: 429, retryAfter: 3_000_000 },
      }),
    );

    await expect(CommerceController.ensureMarketplaceSessionFromGrant()).resolves.toBeNull();
    expect(CommerceController.getGrantSessionRetryDelayMs()).toBeNull();
  });

  it('does not let a waiting claim mint over a renewed sign-in for the same pubky', async () => {
    signIn();
    const pending = deferred<MintedGrantSession>();
    mint.mockReturnValueOnce(pending.promise);
    MarketplaceGrantSessionCoordinator.getInstance().start();
    const forced = CommerceController.ensureMarketplaceSessionFromGrant({ forceFresh: true });
    await flushMicrotasks();
    signIn(PUBKY);
    await flushMicrotasks();
    expect(useCommerceStore.getState().marketplaceSession).toEqual(INFO);
    pending.resolve(MINTED);
    await expect(forced).resolves.toBeNull();
    expect(mint).toHaveBeenCalledTimes(2);
    expect(install).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith(MINTED);
  });

  it('does not mint if another tab signs out while the shared restore is finishing', async () => {
    signIn();
    restore.mockImplementationOnce(() => {
      bumpAuthEpoch();
      return INFO;
    });
    const restoring = CommerceController.ensureMarketplaceSessionFromGrant();
    const forced = CommerceController.ensureMarketplaceSessionFromGrant({ forceFresh: true });

    await restoring;
    await expect(forced).resolves.toBeNull();
    expect(mint).not.toHaveBeenCalled();
  });

  it('revokes and drops a session minted after the account changed', async () => {
    signIn();
    const pending = deferred<MintedGrantSession>();
    mint.mockReturnValue(pending.promise);
    const attempt = CommerceController.ensureMarketplaceSessionFromGrant();
    await vi.waitFor(() => expect(mint).toHaveBeenCalledTimes(1));
    signIn(OTHER_PUBKY);
    pending.resolve(MINTED);
    await expect(attempt).resolves.toBeNull();
    expect(revoke).toHaveBeenCalledWith(MINTED);
    expect(install).not.toHaveBeenCalled();
    expect(useCommerceStore.getState().marketplaceSession).toBeNull();
  });

  it('tracks isRestoringMarketplaceSession for the newer account when B finishes before stale A', async () => {
    signIn(PUBKY);
    const pendingA = deferred<MintedGrantSession>();
    const pendingB = deferred<MintedGrantSession>();
    const mintedB: MintedGrantSession = {
      token: 'b'.repeat(43),
      sessionId: '33333333-3333-4333-8333-333333333333',
      pubky: OTHER_PUBKY,
      capabilities: CAPS,
      expiresAt: '2099-01-01T00:00:00.000Z',
    };
    const infoB = {
      pubky: OTHER_PUBKY,
      capabilities: CAPS,
      expiresAt: mintedB.expiresAt,
      issuedAt: '2026-10-15T00:05:00.000Z',
    };
    mint.mockReturnValueOnce(pendingA.promise).mockReturnValueOnce(pendingB.promise);
    install.mockImplementation((minted: MintedGrantSession) => (minted.pubky === OTHER_PUBKY ? infoB : INFO));

    const attemptA = CommerceController.ensureMarketplaceSessionFromGrant();
    await flushMicrotasks();
    expect(mint).toHaveBeenCalledTimes(1);
    expect(useCommerceStore.getState().isRestoringMarketplaceSession).toBe(true);

    signIn(OTHER_PUBKY);
    const attemptB = CommerceController.ensureMarketplaceSessionFromGrant();
    expect(useCommerceStore.getState().isRestoringMarketplaceSession).toBe(true);

    pendingB.resolve(mintedB);
    await expect(attemptB).resolves.toEqual(infoB);
    expect(useCommerceStore.getState().isRestoringMarketplaceSession).toBe(false);
    expect(useCommerceStore.getState().marketplaceSession).toEqual(infoB);

    // Late resolution of stale A revokes A without clobbering B's session or restoring state.
    pendingA.resolve(MINTED);
    await expect(attemptA).resolves.toBeNull();
    expect(revoke).toHaveBeenCalledWith(MINTED);
    expect(useCommerceStore.getState().isRestoringMarketplaceSession).toBe(false);
    expect(useCommerceStore.getState().marketplaceSession).toEqual(infoB);
  });

  it('revokes and drops a session minted after another tab persisted a different account in AUTH_PERSIST_KEY', async () => {
    signIn(PUBKY);
    const pending = deferred<MintedGrantSession>();
    mint.mockReturnValue(pending.promise);
    const attempt = CommerceController.ensureMarketplaceSessionFromGrant();
    await vi.waitFor(() => expect(mint).toHaveBeenCalledTimes(1));
    window.localStorage.setItem(
      AUTH_PERSIST_KEY,
      JSON.stringify({ state: { currentUserPubky: OTHER_PUBKY, grantSessionRecordId: 'other-record' }, version: 0 }),
    );
    pending.resolve(MINTED);
    await expect(attempt).resolves.toBeNull();
    expect(revoke).toHaveBeenCalledWith(MINTED);
    expect(install).not.toHaveBeenCalled();
    expect(useCommerceStore.getState().marketplaceSession).toBeNull();
  });

  it('settles cleanly when revoking a superseded mint stalls past the revoke IO deadline', async () => {
    vi.useFakeTimers();
    try {
      revoke.mockRestore();
      let capturedSignal: AbortSignal | undefined;
      vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => {
        capturedSignal = init?.signal ?? undefined;
        return new Promise<Response>(() => {});
      });
      signIn(PUBKY);
      const pending = deferred<MintedGrantSession>();
      mint.mockReturnValue(pending.promise);
      const attempt = CommerceController.ensureMarketplaceSessionFromGrant();
      await flushMicrotasks();
      expect(mint).toHaveBeenCalledTimes(1);
      signIn(OTHER_PUBKY);
      pending.resolve(MINTED);
      await flushMicrotasks();

      await vi.advanceTimersByTimeAsync(5_000);
      await expect(attempt).resolves.toBeNull();
      expect(capturedSignal?.aborted).toBe(true);
      expect(install).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('revokes a minted session the replacement guard refuses', async () => {
    signIn();
    install.mockImplementation(() => {
      throw new Error('narrower_than_current');
    });
    await expect(CommerceController.ensureMarketplaceSessionFromGrant()).resolves.toBeNull();
    expect(revoke).toHaveBeenCalledWith(MINTED);
    expect(useCommerceStore.getState().marketplaceSession).toBeNull();
  });

  it('does not retry a refused mint for the same sign-in unless asked', async () => {
    signIn();
    mint.mockRejectedValueOnce(new Error('homeserver_proof_invalid'));
    expect(await CommerceController.ensureMarketplaceSessionFromGrant()).toBeNull();
    expect(await CommerceController.ensureMarketplaceSessionFromGrant()).toBeNull();
    expect(mint).toHaveBeenCalledTimes(1);
    await expect(CommerceController.ensureMarketplaceSessionFromGrant({ retryAfterFailure: true })).resolves.toEqual(
      INFO,
    );
    expect(mint).toHaveBeenCalledTimes(2);
    // A new sign-in starts clean.
    mint.mockRejectedValueOnce(new Error('homeserver_unavailable'));
    signIn();
    expect(await CommerceController.ensureMarketplaceSessionFromGrant()).toBeNull();
    signIn();
    await expect(CommerceController.ensureMarketplaceSessionFromGrant()).resolves.toEqual(INFO);
  });

  it('cools down briefly on transient 5xx or network failures and retries automatically after TTL', async () => {
    vi.useFakeTimers();
    try {
      signIn();
      mint.mockRejectedValueOnce(
        Err.server(ServerErrorCode.SERVICE_UNAVAILABLE, 'grant_session_unavailable', {
          service: ErrorService.Marketplace,
          operation: 'marketplaceGrantSession',
          context: { statusCode: 503 },
        }),
      );
      expect(await CommerceController.ensureMarketplaceSessionFromGrant()).toBeNull();
      expect(mint).toHaveBeenCalledTimes(1);

      // Suppressed during the brief cooldown window.
      expect(await CommerceController.ensureMarketplaceSessionFromGrant()).toBeNull();
      expect(mint).toHaveBeenCalledTimes(1);

      // Automatically recovers after cooldown without page reload or manual retry flag.
      vi.advanceTimersByTime(15_001);
      await expect(CommerceController.ensureMarketplaceSessionFromGrant()).resolves.toEqual(INFO);
      expect(mint).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps deterministic 4xx rejections permanent for the sign-in even after cooldown', async () => {
    vi.useFakeTimers();
    try {
      signIn();
      mint.mockRejectedValueOnce(
        Err.server(ServerErrorCode.SERVICE_UNAVAILABLE, 'grant_denied', {
          service: ErrorService.Marketplace,
          operation: 'marketplaceGrantSession',
          context: { statusCode: 403 },
        }),
      );
      expect(await CommerceController.ensureMarketplaceSessionFromGrant()).toBeNull();
      vi.advanceTimersByTime(60_000);
      expect(await CommerceController.ensureMarketplaceSessionFromGrant()).toBeNull();
      expect(mint).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not auto-retry an ambiguous final-POST network loss after cooldown without explicit retry', async () => {
    vi.useFakeTimers();
    try {
      signIn();
      mint.mockRejectedValueOnce(
        Err.server(ServerErrorCode.SERVICE_UNAVAILABLE, 'network_lost', {
          service: ErrorService.Marketplace,
          operation: 'marketplaceGrantSession',
          context: { ambiguousCommit: true },
        }),
      );
      expect(await CommerceController.ensureMarketplaceSessionFromGrant()).toBeNull();
      vi.advanceTimersByTime(60_000);
      expect(await CommerceController.ensureMarketplaceSessionFromGrant()).toBeNull();
      expect(mint).toHaveBeenCalledTimes(1);

      await expect(CommerceController.ensureMarketplaceSessionFromGrant({ retryAfterFailure: true })).resolves.toEqual(
        INFO,
      );
      expect(mint).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a grant-minted session the service rejects (Kimi #248 P1)', () => {
  /** Binds the controller's session-ended handler and returns a way to fire it. */
  function bindSessionEnded() {
    let fire: ((event: MarketplaceSessionEndedEvent) => void) | null = null;
    vi.spyOn(CommerceApplication, 'onMarketplaceSessionEnded').mockImplementation((listener) => {
      fire = listener;
      return () => undefined;
    });
    vi.spyOn(CommerceApplication, 'onInventorySessionEnded').mockReturnValue(() => undefined);
    CommerceController.bindMarketplaceSessionStore();
    return (event: MarketplaceSessionEndedEvent) => fire?.(event);
  }

  it('is not re-minted by the coordinator for the same sign-in', async () => {
    const end = bindSessionEnded();
    signIn();
    MarketplaceGrantSessionCoordinator.getInstance().start();
    await vi.waitFor(() => expect(useCommerceStore.getState().marketplaceSession).toEqual(INFO));
    expect(mint).toHaveBeenCalledTimes(1);

    // The service answers 401 for the minted bearer; the store clears.
    end({ reason: 'rejected', issuedAt: INFO.issuedAt });
    await Promise.resolve();

    expect(useCommerceStore.getState().marketplaceSession).toBeNull();
    expect(mint).toHaveBeenCalledTimes(1);
    expect(await CommerceController.ensureMarketplaceSessionFromGrant()).toBeNull();
    expect(mint).toHaveBeenCalledTimes(1);
  });

  it('is minted again after a natural expiry', async () => {
    const end = bindSessionEnded();
    signIn();
    MarketplaceGrantSessionCoordinator.getInstance().start();
    await vi.waitFor(() => expect(mint).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(useCommerceStore.getState().marketplaceSession).toEqual(INFO));

    end({ reason: 'expired', issuedAt: INFO.issuedAt });

    await vi.waitFor(() => expect(mint).toHaveBeenCalledTimes(2));
  });

  it('can still be retried explicitly from the dialog', async () => {
    const end = bindSessionEnded();
    signIn();
    await CommerceController.ensureMarketplaceSessionFromGrant();
    end({ reason: 'rejected', issuedAt: INFO.issuedAt });

    await expect(CommerceController.ensureMarketplaceSessionFromGrant({ retryAfterFailure: true })).resolves.toEqual(
      INFO,
    );
    expect(mint).toHaveBeenCalledTimes(2);
  });

  it('does not mark the sign-in for a rejection of some other session', async () => {
    const end = bindSessionEnded();
    signIn();
    await CommerceController.ensureMarketplaceSessionFromGrant();
    end({ reason: 'rejected', issuedAt: '2000-01-01T00:00:00.000Z' });

    useCommerceStore.getState().setMarketplaceSession(null);
    await expect(CommerceController.ensureMarketplaceSessionFromGrant()).resolves.toEqual(INFO);
  });
});

describe('a restored session the service rejects (Kimi #248 delta P3-1)', () => {
  it('is re-minted once, and a rejection of that mint stops further mints', async () => {
    let fire: ((event: MarketplaceSessionEndedEvent) => void) | null = null;
    vi.spyOn(CommerceApplication, 'onMarketplaceSessionEnded').mockImplementation((listener) => {
      fire = listener;
      return () => undefined;
    });
    vi.spyOn(CommerceApplication, 'onInventorySessionEnded').mockReturnValue(() => undefined);
    CommerceController.bindMarketplaceSessionStore();
    const restoredInfo = { ...INFO, issuedAt: '2026-10-15T00:00:01.000Z' };
    restore.mockReturnValueOnce(restoredInfo);
    signIn();
    MarketplaceGrantSessionCoordinator.getInstance().start();
    await vi.waitFor(() => expect(useCommerceStore.getState().marketplaceSession).toEqual(restoredInfo));
    expect(mint).not.toHaveBeenCalled();

    // A stale persisted bearer is rejected: one fresh mint replaces it.
    fire!({ reason: 'rejected', issuedAt: restoredInfo.issuedAt });
    await vi.waitFor(() => expect(mint).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(useCommerceStore.getState().marketplaceSession).toEqual(INFO));

    // That minted session is rejected too: the sign-in is marked, no loop.
    fire!({ reason: 'rejected', issuedAt: INFO.issuedAt });
    await flushMicrotasks();
    expect(mint).toHaveBeenCalledTimes(1);
  });
});

describe('a restore that throws (Kimi #248 P2)', () => {
  it('resolves null instead of rejecting the shared attempt', async () => {
    signIn();
    restore.mockImplementation(() => {
      throw new Error('a replaced-session listener threw');
    });
    await expect(CommerceController.ensureMarketplaceSessionFromGrant()).resolves.toBeNull();
    expect(mint).not.toHaveBeenCalled();
  });
});

describe('MarketplaceGrantSessionCoordinator', () => {
  it('survives a rejecting controller without an unhandled rejection', async () => {
    // Vitest fails the run on any unhandled rejection, so this pins the
    // behaviour, not how the coordinator handles it. A plain function, not a
    // vi spy: spies observe returned promises, which marks them handled.
    const original = CommerceController.ensureMarketplaceSessionFromGrant;
    let calls = 0;
    CommerceController.ensureMarketplaceSessionFromGrant = () => {
      calls += 1;
      return Promise.reject(new Error('unexpected'));
    };
    try {
      MarketplaceGrantSessionCoordinator.getInstance().start();
      signIn();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(calls).toBe(1);
    } finally {
      CommerceController.ensureMarketplaceSessionFromGrant = original;
    }
  });

  it('mints after sign-in and again when the session ends', async () => {
    const ensure = vi.spyOn(CommerceController, 'ensureMarketplaceSessionFromGrant').mockResolvedValue(null);
    MarketplaceGrantSessionCoordinator.getInstance().start();
    expect(ensure).not.toHaveBeenCalled();

    signIn();
    expect(ensure).toHaveBeenCalledTimes(1);

    useCommerceStore.getState().setMarketplaceSession(INFO);
    useCommerceStore.getState().setMarketplaceSession(null);
    expect(ensure).toHaveBeenCalledTimes(2);
  });

  it('stays idle with the flag off, while signing out and after stop', () => {
    const ensure = vi.spyOn(CommerceController, 'ensureMarketplaceSessionFromGrant').mockResolvedValue(null);
    const coordinator = MarketplaceGrantSessionCoordinator.getInstance();
    coordinator.start();
    runtime.grantSessions = false;
    signIn();
    runtime.grantSessions = true;
    useAuthStore.setState({ isLoggingOut: true });
    expect(ensure).not.toHaveBeenCalled();
    coordinator.stop();
    signIn(OTHER_PUBKY);
    expect(ensure).not.toHaveBeenCalled();
  });

  it('automatically recovers after the transient cooldown expires without user intervention', async () => {
    vi.useFakeTimers();
    try {
      mint
        .mockRejectedValueOnce(
          Err.server(ServerErrorCode.SERVICE_UNAVAILABLE, 'grant_session_unavailable', {
            service: ErrorService.Marketplace,
            operation: 'marketplaceGrantSession',
            context: { statusCode: 503 },
          }),
        )
        .mockResolvedValueOnce(MINTED);

      MarketplaceGrantSessionCoordinator.getInstance().start();
      signIn();
      await flushMicrotasks();

      expect(mint).toHaveBeenCalledTimes(1);
      expect(useCommerceStore.getState().marketplaceSession).toBeNull();

      // Still inside cooldown: no retry yet.
      await vi.advanceTimersByTimeAsync(14_999);
      expect(mint).toHaveBeenCalledTimes(1);

      // Cooldown expires: coordinator automatically retries and installs the session.
      await vi.advanceTimersByTimeAsync(1);
      await flushMicrotasks();
      expect(mint).toHaveBeenCalledTimes(2);
      expect(useCommerceStore.getState().marketplaceSession).toEqual(INFO);
    } finally {
      vi.useRealTimers();
    }
  });

  it('bounds automatic transient retries and cancels scheduled recovery on stop, sign-out, or manual connect', async () => {
    vi.useFakeTimers();
    try {
      const transientError = () =>
        Err.server(ServerErrorCode.SERVICE_UNAVAILABLE, 'grant_session_unavailable', {
          service: ErrorService.Marketplace,
          operation: 'marketplaceGrantSession',
          context: { statusCode: 503 },
        });
      mint.mockRejectedValue(transientError());

      const coordinator = MarketplaceGrantSessionCoordinator.getInstance();
      coordinator.start();
      signIn();
      await flushMicrotasks();
      expect(mint).toHaveBeenCalledTimes(1);

      // Initial + 3 backed-off automatic retries (15s, 30s, 60s), then stops.
      await vi.advanceTimersByTimeAsync(15_000);
      await flushMicrotasks();
      expect(mint).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(30_000);
      await flushMicrotasks();
      expect(mint).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(60_000);
      await flushMicrotasks();
      expect(mint).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(300_000);
      await flushMicrotasks();
      expect(mint).toHaveBeenCalledTimes(4);

      // Manual connect before cooldown cancels pending retry timer.
      mint.mockClear();
      signIn(OTHER_PUBKY);
      await flushMicrotasks();
      expect(mint).toHaveBeenCalledTimes(1);
      useCommerceStore.getState().setMarketplaceSession(INFO);
      await vi.advanceTimersByTimeAsync(60_000);
      await flushMicrotasks();
      expect(mint).toHaveBeenCalledTimes(1);

      // Stop cancels any pending retry timer cleanly.
      useAuthStore.setState({ session: null, currentUserPubky: null, isLoggingOut: false });
      useCommerceStore.getState().setMarketplaceSession(null);
      mint.mockClear();
      signIn(PUBKY);
      await flushMicrotasks();
      expect(mint).toHaveBeenCalledTimes(1);
      coordinator.stop();
      await vi.advanceTimersByTimeAsync(60_000);
      await flushMicrotasks();
      expect(mint).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('suppresses coordinator auto-retry on 504 gateway timeout of the final mint POST while still retrying 504 on initial challenge', async () => {
    vi.useFakeTimers();
    mint.mockRestore();
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(HomeserverService, 'request').mockResolvedValue(asOpaque(undefined));
    vi.spyOn(HomeserverService, 'delete').mockResolvedValue(asOpaque(undefined));
    const challengeUrl = 'https://svc.example/api/v1/auth/grant-session-challenges';
    const mintUrl = 'https://svc.example/api/v1/auth/grant-sessions';
    const challengeId = '018f4f36-7a61-4d4e-8f22-3e31ed45d2af';
    const issuedResponse = () =>
      new Response(JSON.stringify({ challenge_id: challengeId, expires_at: '2099-01-01T00:00:00.000Z' }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    const mintedResponse = () =>
      new Response(
        JSON.stringify({
          token: MINTED.token,
          session_id: MINTED.sessionId,
          pubky: PUBKY,
          capabilities: CAPS,
          expires_at: MINTED.expiresAt,
        }),
        { status: 201, headers: { 'content-type': 'application/json' } },
      );
    const makeGrant = () => ({
      createCustomPop: vi.fn(async () => ({ grant: 'grant.jws.sig', pop: 'pop.jws.sig' })),
    });

    try {
      // 1) 504 on final mint POST: must NOT schedule an automatic retry or request a fresh challenge.
      fetchMock.mockImplementation(async (input) => {
        if (String(input) === challengeUrl) return issuedResponse();
        if (String(input) === mintUrl) return new Response('Gateway Timeout', { status: 504 });
        throw new Error(`unexpected ${String(input)}`);
      });

      const coordinator = MarketplaceGrantSessionCoordinator.getInstance();
      coordinator.start();
      signIn(PUBKY, makeGrant());
      await flushMicrotasks();

      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([challengeUrl, mintUrl]);
      expect(CommerceController.getGrantSessionRetryDelayMs()).toBeNull();

      await vi.advanceTimersByTimeAsync(120_000);
      await flushMicrotasks();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(useCommerceStore.getState().marketplaceSession).toBeNull();

      // 2) 504 on initial challenge POST: pre-commit failure must still auto-retry after cooldown.
      fetchMock.mockReset();
      let challengeAttempts = 0;
      fetchMock.mockImplementation(async (input) => {
        if (String(input) === challengeUrl) {
          challengeAttempts += 1;
          return challengeAttempts === 1 ? new Response('Gateway Timeout', { status: 504 }) : issuedResponse();
        }
        if (String(input) === mintUrl) return mintedResponse();
        throw new Error(`unexpected ${String(input)}`);
      });

      signIn(PUBKY, makeGrant());
      await flushMicrotasks();
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([challengeUrl]);
      expect(CommerceController.getGrantSessionRetryDelayMs()).toBe(15_000);

      await vi.advanceTimersByTimeAsync(15_000);
      await flushMicrotasks();
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([challengeUrl, challengeUrl, mintUrl]);
      expect(useCommerceStore.getState().marketplaceSession).toEqual(INFO);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('retries non-ambiguous Timeout errors after cooldown while treating ambiguousCommit Timeout as permanent', async () => {
    vi.useFakeTimers();
    try {
      const preCommitTimeout = Err.timeout(
        TimeoutErrorCode.REQUEST_TIMEOUT,
        'The request took too long. Please retry.',
        {
          service: ErrorService.Marketplace,
          operation: 'marketplaceGrantSession',
          context: { timeoutMs: 15_000, ioDeadline: true },
        },
      );
      mint.mockRejectedValueOnce(preCommitTimeout).mockResolvedValueOnce(MINTED);

      const coordinator = MarketplaceGrantSessionCoordinator.getInstance();
      coordinator.start();
      signIn();
      await flushMicrotasks();

      expect(mint).toHaveBeenCalledTimes(1);
      expect(CommerceController.getGrantSessionRetryDelayMs()).toBe(15_000);
      expect(useCommerceStore.getState().marketplaceSession).toBeNull();

      await vi.advanceTimersByTimeAsync(15_000);
      await flushMicrotasks();
      expect(mint).toHaveBeenCalledTimes(2);
      expect(useCommerceStore.getState().marketplaceSession).toEqual(INFO);

      // Final mint POST timeout with ambiguousCommit: true must remain permanent and never auto-retry.
      mint.mockClear();
      useCommerceStore.getState().setMarketplaceSession(null);
      const ambiguousTimeout = Err.timeout(
        TimeoutErrorCode.REQUEST_TIMEOUT,
        'The request took too long. Please retry.',
        {
          service: ErrorService.Marketplace,
          operation: 'marketplaceGrantSession',
          context: { timeoutMs: 15_000, ioDeadline: true, ambiguousCommit: true },
        },
      );
      mint.mockRejectedValueOnce(ambiguousTimeout);

      signIn(OTHER_PUBKY);
      await flushMicrotasks();

      expect(mint).toHaveBeenCalledTimes(1);
      expect(CommerceController.getGrantSessionRetryDelayMs()).toBeNull();

      await vi.advanceTimersByTimeAsync(120_000);
      await flushMicrotasks();
      expect(mint).toHaveBeenCalledTimes(1);
      expect(useCommerceStore.getState().marketplaceSession).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('mints after synchronous useAuthStore.init() on fresh sign-in and renewal before persist writes storage', async () => {
    const coordinator = MarketplaceGrantSessionCoordinator.getInstance();
    coordinator.start();

    const session1 = asOpaque<Session>({ grant: {}, info: { publicKey: { z32: () => PUBKY } } });
    useAuthStore.getState().init({
      session: session1,
      currentUserPubky: PUBKY,
      hasProfile: true,
      grantSessionRecordId: 'record-1',
      grantSigner: 'ring',
    });

    await vi.waitFor(() => expect(useCommerceStore.getState().marketplaceSession).toEqual(INFO));
    expect(mint).toHaveBeenCalledTimes(1);

    // Renewal writes record-2 after synchronous subscriber notification; coordinator still mints cleanly.
    const renewedInfo = { ...INFO, issuedAt: '2026-10-15T00:00:05.000Z' };
    install.mockReturnValueOnce(renewedInfo);
    useCommerceStore.getState().setMarketplaceSession(null);
    const session2 = asOpaque<Session>({ grant: {}, info: { publicKey: { z32: () => PUBKY } } });
    useAuthStore.getState().init({
      session: session2,
      currentUserPubky: PUBKY,
      hasProfile: true,
      grantSessionRecordId: 'record-2',
      grantSigner: 'ring',
    });

    await vi.waitFor(() => expect(useCommerceStore.getState().marketplaceSession).toEqual(renewedInfo));
    expect(mint).toHaveBeenCalledTimes(2);
  });
});

describe('CommerceController session-ref scoped helpers', () => {
  it('clears only when the active session matches opaque sessionRef without touching inventorySession', async () => {
    const { MarketplaceSessionService } = await import('@/services/marketplace/marketplace-session');
    const clearIfRef = vi
      .spyOn(MarketplaceSessionService, 'clearSessionIfRef')
      .mockImplementation((ref) => ref === 'session-b');
    const inventoryInfo = { ...INFO, issuedAt: '2026-10-15T00:00:02.000Z' };

    useCommerceStore.getState().setMarketplaceSession(INFO);
    useCommerceStore.getState().setInventorySession(inventoryInfo);

    // Mismatched ref does not clear the newer session or its store mirror.
    expect(CommerceController.clearMarketplaceSessionIfRef('session-a')).toBe(false);
    expect(clearIfRef).toHaveBeenCalledExactlyOnceWith('session-a', 'cleared');
    expect(useCommerceStore.getState().marketplaceSession).toEqual(INFO);
    expect(useCommerceStore.getState().inventorySession).toEqual(inventoryInfo);

    // Matching ref clears the purchase session and mirror while preserving independent inventorySession.
    clearIfRef.mockClear();
    expect(CommerceController.clearMarketplaceSessionIfRef('session-b')).toBe(true);
    expect(clearIfRef).toHaveBeenCalledExactlyOnceWith('session-b', 'cleared');
    expect(useCommerceStore.getState().marketplaceSession).toBeNull();
    expect(useCommerceStore.getState().inventorySession).toEqual(inventoryInfo);
    useCommerceStore.getState().setInventorySession(null);
  });

  it('adopts a newer persisted cross-tab session by opaque sessionRef into memory and useCommerceStore without revoking it', async () => {
    const commerceConfig = await import('@/config/commerce');
    const { MARKETPLACE_SESSION_STORAGE_KEY, MarketplaceSessionService } =
      await import('@/services/marketplace/marketplace-session');
    vi.spyOn(commerceConfig, 'getCommerceAdapterMode').mockReturnValue('transaction-service');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    const tokenA = 'a'.repeat(43);
    const tokenB = 'b'.repeat(43);
    const sessionAInfo = MarketplaceSessionService.establishClaimedGrantSession(
      {
        token: tokenA,
        sessionId: '11111111-1111-4111-8111-111111111111',
        pubky: PUBKY,
        capabilities: CAPS,
        expiresAt: MINTED.expiresAt,
      },
      PUBKY,
    );
    const refA = MarketplaceSessionService.getActiveSessionWithRef()!.sessionRef;
    CommerceController.writeMarketplaceSessionStore(sessionAInfo);

    // Tab 2 persists a newer unexpired bearer T2 into localStorage while Tab 1 still holds T1 in memory.
    const persistedBlob = JSON.stringify({
      token: tokenB,
      sessionId: '22222222-2222-4222-8222-222222222222',
      pubky: PUBKY,
      capabilities: CAPS,
      expiresAt: MINTED.expiresAt,
    });
    window.localStorage.setItem(MARKETPLACE_SESSION_STORAGE_KEY, persistedBlob);
    fetchSpy.mockClear();

    expect(CommerceController.adoptNewerMarketplaceSession(PUBKY, refA)).toBe(true);

    await flushMicrotasks();

    expect(MarketplaceSessionService.getActiveSession()).toMatchObject({ token: tokenB, pubky: PUBKY });
    expect(useCommerceStore.getState().marketplaceSession).toMatchObject({ pubky: PUBKY, expiresAt: MINTED.expiresAt });
    expect(Date.parse(useCommerceStore.getState().marketplaceSession!.issuedAt)).toBeGreaterThan(
      Date.parse(sessionAInfo.issuedAt),
    );
    expect(window.localStorage.getItem(MARKETPLACE_SESSION_STORAGE_KEY)).toBe(persistedBlob);
    expect(
      fetchSpy.mock.calls.filter(
        ([url, init]) => init?.method === 'DELETE' && String(url).includes('/v1/auth/sessions/'),
      ),
    ).toEqual([]);

    MarketplaceSessionService.clearSession('cleared');
    window.localStorage.removeItem(MARKETPLACE_SESSION_STORAGE_KEY);
  });
});
