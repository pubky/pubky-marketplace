import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bumpAuthEpoch } from '@/controllers/auth/auth-epoch';
import { AppError } from '@/libs/error/error';
import { NetworkErrorCode, ServerErrorCode, TimeoutErrorCode } from '@/libs/error/error.codes';
import { ErrorCategory, ErrorService } from '@/libs/error/error.types';
import { groupPubky } from '@/libs/store-claim/format-pubky';
import { saveStoreClaimCode, STORE_CLAIM_CODE_SESSION_KEY } from '@/libs/store-claim/store-claim-code';
import { clearPersistedAuthIdentity } from '@/stores/auth/auth.persisted';
import { useAuthStore } from '@/stores/auth/auth.store';
import { AUTH_PERSIST_KEY } from '@/stores/persistedKeys';
import { mockGrantSession, mockPubky } from '@/test-utils/pubky';
import { useStoreClaim } from './useStoreClaim';
import { STORE_CLAIM_CODE_ERROR_MESSAGES, STORE_CLAIM_FORM_FIELDS, storeClaimFormSchema } from './useStoreClaim.types';

const PUBKY_A = 'o'.repeat(52);
const PUBKY_B = 'y'.repeat(52);
const CODE_A = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_B = '0123456789ABCDEF'.repeat(4);
const SESSION_REF_A = 'session-1';
const SESSION_REF_B = 'session-2';

const mocks = vi.hoisted(() => ({
  ensure: vi.fn(),
  clear: vi.fn(),
  clearIfBearer: vi.fn(),
  adoptNewerBearer: vi.fn(),
  claim: vi.fn(),
  state: vi.fn(),
  logout: vi.fn(),
  navigate: vi.fn(),
  mark: vi.fn(),
}));

const runtime = vi.hoisted(() => ({ insecure: false }));

vi.mock('@/controllers/auth/auth', () => ({ AuthController: { logout: mocks.logout } }));
vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: {
    ensureMarketplaceSessionFromGrant: mocks.ensure,
    clearMarketplaceSession: mocks.clear,
    clearMarketplaceSessionIfRef: mocks.clearIfBearer,
    adoptNewerMarketplaceSession: mocks.adoptNewerBearer,
  },
}));
vi.mock('@/controllers/store-claim/store-claim', () => ({
  StoreClaimController: { claim: mocks.claim, fetchStoreState: mocks.state },
}));
vi.mock('@/config/store-mode', () => ({ isStoreModeInsecureContext: () => runtime.insecure }));
vi.mock('@/hooks/useUserDetails/useUserDetails', () => ({
  useUserDetails: () => ({ userDetails: { name: 'Example Merchant', image: null }, isLoading: false }),
}));
vi.mock('@/libs/store-claim/store-claim-navigation', () => ({
  markStoreClaimNavigation: mocks.mark,
  navigateToClaimedStudio: mocks.navigate,
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function mintError(status: number, retryAfter?: number): AppError {
  return new AppError({
    category: ErrorCategory.Server,
    code: ServerErrorCode.SERVICE_UNAVAILABLE,
    message: status === 403 ? 'grant_sessions_disabled' : 'grant_session_unavailable',
    service: ErrorService.Marketplace,
    operation: 'marketplaceGrantSession',
    context: { statusCode: status, retryAfter },
  });
}

function homeserverNetworkError(): AppError {
  return new AppError({
    category: ErrorCategory.Network,
    code: NetworkErrorCode.CONNECTION_FAILED,
    message: 'Homeserver unreachable',
    service: ErrorService.Homeserver,
    operation: 'request',
  });
}

function homeserverServerError(status: number, retryAfter?: number): AppError {
  return new AppError({
    category: ErrorCategory.Server,
    code: ServerErrorCode.SERVICE_UNAVAILABLE,
    message: 'Homeserver unavailable',
    service: ErrorService.Homeserver,
    operation: 'request',
    context: { statusCode: status, retryAfter },
  });
}

async function flushPromises() {
  for (let turn = 0; turn < 6; turn += 1) {
    await act(async () => Promise.resolve());
  }
}

function installAuthSession(
  pubky: string,
  grantSessionRecordId: string | null = null,
  overrides: { hasProfile?: boolean | null; isRestoringSession?: boolean; isLoggingOut?: boolean } = {},
) {
  if (useAuthStore.getState().currentUserPubky !== pubky) {
    clearPersistedAuthIdentity();
  }
  const session = mockGrantSession(pubky);
  useAuthStore.setState({
    currentUserPubky: mockPubky(pubky),
    session,
    grantSessionRecordId,
    hasProfile: overrides.hasProfile === undefined ? true : overrides.hasProfile,
    isRestoringSession: overrides.isRestoringSession ?? false,
    isLoggingOut: overrides.isLoggingOut ?? false,
  });
  return session;
}

function writePersistedAuthRecord(pubky: string | null, grantSessionRecordId: string | null) {
  if (pubky === null && grantSessionRecordId === null) {
    window.localStorage.removeItem(AUTH_PERSIST_KEY);
    return;
  }
  window.localStorage.setItem(
    AUTH_PERSIST_KEY,
    JSON.stringify({
      state: {
        currentUserPubky: pubky,
        grantSessionRecordId,
      },
      version: 0,
    }),
  );
}

describe('useStoreClaim', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.sessionStorage.setItem(STORE_CLAIM_CODE_SESSION_KEY, CODE_A);
    runtime.insecure = false;
    useAuthStore.getState().reset();
    installAuthSession(PUBKY_A);
    mocks.ensure.mockResolvedValue({ token: SESSION_REF_A });
    mocks.clearIfBearer.mockReturnValue(true);
    mocks.adoptNewerBearer.mockReturnValue(false);
    mocks.claim.mockResolvedValue({ kind: 'success' });
    mocks.state.mockResolvedValue({ kind: 'claimed', seller: PUBKY_A, source: 'claim' });
    mocks.logout.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    useAuthStore.getState().reset();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it('ignores a delayed stale-session response after a new session is installed', async () => {
    const firstClaim = deferred<{ kind: 'stale-session'; sessionRef: string }>();
    mocks.claim.mockReturnValueOnce(firstClaim.promise);

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await waitFor(() => expect(mocks.claim).toHaveBeenCalledTimes(1));
    expect(result.current.submitting).toBe(true);

    // Operator signs in again with a fresh session and setup code while the first claim is in flight.
    act(() => {
      installAuthSession(PUBKY_A);
      saveStoreClaimCode(CODE_B);
    });
    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(result.current.form.getValues(STORE_CLAIM_FORM_FIELDS.CODE)).toBe(CODE_B);

    await act(async () => {
      firstClaim.resolve({ kind: 'stale-session', sessionRef: SESSION_REF_A });
      await submitPromise;
    });

    expect(mocks.logout).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBe(CODE_B);
    expect(result.current.form.getValues(STORE_CLAIM_FORM_FIELDS.CODE)).toBe(CODE_B);
    expect(result.current.notice).toBeNull();
  });

  it('does not let a delayed first claim clobber submitting state for a newer session claim', async () => {
    const firstClaim = deferred<{ kind: 'stale-session'; sessionRef: string }>();
    const secondClaim = deferred<{ kind: 'invalid-code' }>();
    mocks.claim.mockReturnValueOnce(firstClaim.promise).mockReturnValueOnce(secondClaim.promise);

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));

    let firstSubmit!: Promise<boolean>;
    act(() => {
      firstSubmit = result.current.submit();
    });
    await waitFor(() => expect(mocks.claim).toHaveBeenCalledTimes(1));

    act(() => {
      installAuthSession(PUBKY_B);
      saveStoreClaimCode(CODE_B);
    });
    await waitFor(() => expect(result.current.busy).toBe(false));

    let secondSubmit!: Promise<boolean>;
    act(() => {
      secondSubmit = result.current.submit();
    });
    await waitFor(() => expect(mocks.claim).toHaveBeenCalledTimes(2));
    expect(result.current.submitting).toBe(true);

    // Resolving the first claim must not log out, clear CODE_B, or clear submitting for the second claim.
    await act(async () => {
      firstClaim.resolve({ kind: 'stale-session', sessionRef: SESSION_REF_A });
      await firstSubmit;
    });

    expect(result.current.submitting).toBe(true);
    expect(mocks.logout).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBe(CODE_B);

    await act(async () => {
      secondClaim.resolve({ kind: 'invalid-code' });
      await secondSubmit;
    });

    expect(result.current.submitting).toBe(false);
    expect(result.current.notice?.message).toContain('not right');
  });

  it('does not cancel an in-flight claim when an unrelated auth-store field changes', async () => {
    const claim = deferred<{ kind: 'success' }>();
    mocks.claim.mockReturnValueOnce(claim.promise);

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await waitFor(() => expect(mocks.claim).toHaveBeenCalledTimes(1));

    act(() => {
      useAuthStore.setState({ showSignInDialog: true });
    });

    vi.useFakeTimers();
    await act(async () => {
      claim.resolve({ kind: 'success' });
    });
    await flushPromises();
    expect(result.current.claimed).toBe(true);

    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    await act(async () => {
      await submitPromise;
    });

    expect(mocks.mark).toHaveBeenCalledTimes(1);
    expect(mocks.navigate).toHaveBeenCalledTimes(1);
  });

  it('ignores a delayed 401 session-rejected response before clearing bearer or minting again', async () => {
    const firstClaim = deferred<{ kind: 'session-rejected'; sessionRef: string }>();
    mocks.claim.mockReturnValueOnce(firstClaim.promise);

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));
    mocks.ensure.mockClear();

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await waitFor(() => expect(mocks.claim).toHaveBeenCalledTimes(1));

    act(() => {
      installAuthSession(PUBKY_A);
      saveStoreClaimCode(CODE_B);
    });
    await waitFor(() => expect(result.current.busy).toBe(false));

    await act(async () => {
      firstClaim.resolve({ kind: 'session-rejected', sessionRef: SESSION_REF_A });
      await submitPromise;
    });

    expect(mocks.clear).not.toHaveBeenCalled();
    expect(mocks.clearIfBearer).not.toHaveBeenCalled();
    expect(mocks.logout).not.toHaveBeenCalled();
    expect(mocks.claim).toHaveBeenCalledTimes(1);
    expect(mocks.ensure).not.toHaveBeenCalledWith(expect.objectContaining({ forceFresh: true }));
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBe(CODE_B);
  });

  it('treats a delayed 401 for bearer A as superseded and retries without wiping bearer B for the same auth session', async () => {
    const firstClaim = deferred<{ kind: 'session-rejected'; sessionRef: string }>();
    let activeBearer = SESSION_REF_A;
    mocks.adoptNewerBearer.mockImplementation(
      (pubky: string, sessionRef: string | null) => pubky === PUBKY_A && activeBearer !== sessionRef,
    );
    mocks.claim.mockReturnValueOnce(firstClaim.promise).mockResolvedValueOnce({ kind: 'invalid-code' });

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));
    mocks.ensure.mockClear();

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await waitFor(() => expect(mocks.claim).toHaveBeenCalledTimes(1));

    // A newer bearer B replaces bearer A for the same auth session while claim 1 is in flight.
    activeBearer = SESSION_REF_B;

    await act(async () => {
      firstClaim.resolve({ kind: 'session-rejected', sessionRef: SESSION_REF_A });
      await submitPromise;
    });

    expect(mocks.clear).not.toHaveBeenCalled();
    expect(mocks.clearIfBearer).not.toHaveBeenCalled();
    expect(mocks.ensure).not.toHaveBeenCalled();
    expect(mocks.logout).not.toHaveBeenCalled();
    expect(mocks.claim).toHaveBeenCalledTimes(2);
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBe(CODE_A);
    expect(result.current.notice?.message).toContain('not right');
  });

  it('sets a retryable claim notice instead of exiting silently when superseded-bearer retries are exhausted', async () => {
    mocks.adoptNewerBearer.mockReturnValue(true);
    mocks.claim
      .mockResolvedValueOnce({ kind: 'session-rejected', sessionRef: SESSION_REF_A })
      .mockResolvedValueOnce({ kind: 'session-rejected', sessionRef: SESSION_REF_B });

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));

    await act(async () => {
      await result.current.submit();
    });

    expect(mocks.claim).toHaveBeenCalledTimes(2);
    expect(mocks.logout).not.toHaveBeenCalled();
    expect(mocks.clearIfBearer).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBe(CODE_A);
    expect(result.current.notice?.retry).toBe('claim');
    expect(result.current.notice?.message).toContain('Your session was updated');
  });

  it('skips logout on stale-session when another tab renewed grantSessionRecordId before storage sync', async () => {
    installAuthSession(PUBKY_A, 'record-1');
    const firstClaim = deferred<{ kind: 'stale-session'; sessionRef: string }>();
    mocks.claim.mockReturnValueOnce(firstClaim.promise);

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await waitFor(() => expect(mocks.claim).toHaveBeenCalledTimes(1));

    // Tab 2 renews the grant record in localStorage before Tab 1 processes storage/BroadcastChannel events.
    writePersistedAuthRecord(PUBKY_A, 'record-2');

    await act(async () => {
      firstClaim.resolve({ kind: 'stale-session', sessionRef: SESSION_REF_A });
      await submitPromise;
    });

    expect(mocks.logout).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBe(CODE_A);
    expect(result.current.notice).toBeNull();
    expect(result.current.submitting).toBe(false);
    expect(result.current.busy).toBe(false);
  });

  it('skips logout on repeated 401 and replacement mint failure when another tab bumped AUTH_EPOCH_KEY or renewed grantSessionRecordId', async () => {
    installAuthSession(PUBKY_A, 'record-1');
    const replacementMint = deferred<object | null>();
    mocks.claim.mockResolvedValueOnce({ kind: 'session-rejected', sessionRef: SESSION_REF_A });
    mocks.ensure.mockResolvedValueOnce({ token: SESSION_REF_A }).mockReturnValueOnce(replacementMint.promise);

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await waitFor(() => expect(mocks.clearIfBearer).toHaveBeenCalledExactlyOnceWith(SESSION_REF_A));

    // Tab 2 signs out / renews and bumps AUTH_EPOCH_KEY before the replacement mint rejects.
    bumpAuthEpoch();

    await act(async () => {
      replacementMint.reject(mintError(503));
      await submitPromise;
    });

    expect(mocks.logout).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBe(CODE_A);
    expect(result.current.notice).toBeNull();
    expect(result.current.submitting).toBe(false);
    expect(result.current.busy).toBe(false);
  });

  it('skips logout on repeated 401 when another tab renewed grantSessionRecordId before the second response', async () => {
    installAuthSession(PUBKY_A, 'record-1');
    const secondClaim = deferred<{ kind: 'session-rejected'; sessionRef: string }>();
    mocks.claim
      .mockResolvedValueOnce({ kind: 'session-rejected', sessionRef: SESSION_REF_A })
      .mockReturnValueOnce(secondClaim.promise);

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await waitFor(() => expect(mocks.claim).toHaveBeenCalledTimes(2));

    writePersistedAuthRecord(PUBKY_A, 'record-2');

    await act(async () => {
      secondClaim.resolve({ kind: 'session-rejected', sessionRef: SESSION_REF_B });
      await submitPromise;
    });

    expect(mocks.logout).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBe(CODE_A);
    expect(result.current.notice).toBeNull();
    expect(result.current.submitting).toBe(false);
    expect(result.current.busy).toBe(false);
  });

  it('unlatches busy when another tab writes PUBKY_B into AUTH_PERSIST_KEY while initial mount mint is in flight', async () => {
    const initialMint = deferred<object | null>();
    mocks.ensure.mockReturnValueOnce(initialMint.promise);

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(true));

    // Tab 2 replaces PUBKY_A with PUBKY_B in AUTH_PERSIST_KEY without mutating Tab 1's useAuthStore.
    writePersistedAuthRecord(PUBKY_B, 'other-record');

    await act(async () => {
      initialMint.resolve({ token: SESSION_REF_A });
    });

    expect(result.current.busy).toBe(false);
    expect(result.current.notice?.message).toContain('Your sign-in changed in another tab');
  });

  it('unlatches submitting and busy and surfaces a cross-tab notice when another tab writes PUBKY_B into AUTH_PERSIST_KEY while submit is in flight', async () => {
    const firstClaim = deferred<{ kind: 'stale-session'; sessionRef: string }>();
    mocks.claim.mockReturnValueOnce(firstClaim.promise);

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await waitFor(() => expect(mocks.claim).toHaveBeenCalledTimes(1));
    expect(result.current.submitting).toBe(true);
    expect(result.current.busy).toBe(true);

    writePersistedAuthRecord(PUBKY_B, 'other-record');

    await act(async () => {
      firstClaim.resolve({ kind: 'stale-session', sessionRef: SESSION_REF_A });
      await submitPromise;
    });

    expect(mocks.logout).not.toHaveBeenCalled();
    expect(result.current.submitting).toBe(false);
    expect(result.current.busy).toBe(false);
    expect(result.current.notice?.message).toContain('Your sign-in changed in another tab');
  });

  it('adopts a cross-tab persisted newer bearer on stale-session and retries claim to success without logout', async () => {
    vi.useFakeTimers();
    mocks.adoptNewerBearer.mockReturnValueOnce(true);
    mocks.claim
      .mockResolvedValueOnce({ kind: 'stale-session', sessionRef: SESSION_REF_A })
      .mockResolvedValueOnce({ kind: 'success' });

    const { result } = renderHook(() => useStoreClaim());
    await flushPromises();
    mocks.ensure.mockClear();

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await flushPromises();

    expect(mocks.adoptNewerBearer).toHaveBeenCalledExactlyOnceWith(PUBKY_A, SESSION_REF_A);
    expect(mocks.claim).toHaveBeenCalledTimes(2);
    expect(mocks.logout).not.toHaveBeenCalled();
    expect(mocks.clearIfBearer).not.toHaveBeenCalled();
    expect(mocks.ensure).not.toHaveBeenCalled();
    expect(result.current.claimed).toBe(true);

    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    await act(async () => {
      await submitPromise;
    });
    expect(mocks.mark).toHaveBeenCalledTimes(1);
    expect(mocks.navigate).toHaveBeenCalledTimes(1);
  });

  it('adopts a cross-tab persisted newer bearer inside expireSession instead of logging out on a failed 401 replacement mint', async () => {
    const replacementMint = deferred<object | null>();
    mocks.claim.mockResolvedValueOnce({ kind: 'session-rejected', sessionRef: SESSION_REF_A });
    mocks.ensure.mockResolvedValueOnce({ token: SESSION_REF_A }).mockReturnValueOnce(replacementMint.promise);

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await waitFor(() => expect(mocks.clearIfBearer).toHaveBeenCalledExactlyOnceWith(SESSION_REF_A));

    // Tab 2 persists a valid newer bearer T2 while Tab 1's replacement mint is in flight and fails definitively.
    mocks.adoptNewerBearer.mockReturnValue(true);

    await act(async () => {
      replacementMint.reject(mintError(403));
      await submitPromise;
    });

    expect(mocks.adoptNewerBearer).toHaveBeenCalledWith(PUBKY_A, SESSION_REF_A);
    expect(mocks.logout).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBe(CODE_A);
    expect(result.current.notice?.retry).toBe('claim');
    expect(result.current.notice?.message).toContain('Your session was updated');
  });

  it.each([
    ['429 rate-limit', mintError(429, 3), 'The order service is busy'],
    ['500 server error', mintError(500), 'The order service is temporarily unavailable'],
    ['502 bad gateway', mintError(502, 2), 'The order service is temporarily unavailable'],
    ['503 order-service unavailable', mintError(503, 2), 'The order service is temporarily unavailable'],
    ['504 gateway timeout', mintError(504), 'The order service is temporarily unavailable'],
    ['homeserver 503', homeserverServerError(503, 2), 'Your homeserver could not be reached'],
    ['homeserver network', homeserverNetworkError(), 'Your homeserver could not be reached'],
  ])(
    'routes transient %s failures during a 401 replacement mint to retry: mint without logging out',
    async (_label, error, expectedCopy) => {
      mocks.claim.mockResolvedValueOnce({ kind: 'session-rejected', sessionRef: SESSION_REF_A });
      mocks.ensure.mockResolvedValueOnce({ token: SESSION_REF_A }).mockRejectedValueOnce(error);

      const { result } = renderHook(() => useStoreClaim());
      await waitFor(() => expect(result.current.busy).toBe(false));

      await act(async () => {
        await result.current.submit();
      });

      expect(mocks.logout).not.toHaveBeenCalled();
      expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBe(CODE_A);
      expect(result.current.notice?.retry).toBe('mint');
      expect(result.current.notice?.message).toContain(expectedCopy);
    },
  );

  it('shows a cross-tab recovery notice without calling mint or claim when AUTH_PERSIST_KEY already holds another account', async () => {
    writePersistedAuthRecord(PUBKY_B, 'other-record');
    mocks.ensure.mockClear();

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));

    expect(mocks.ensure).not.toHaveBeenCalled();
    expect(result.current.notice?.message).toContain('Your sign-in changed in another tab');

    await act(async () => {
      await result.current.submit();
    });

    expect(mocks.claim).not.toHaveBeenCalled();
    expect(result.current.busy).toBe(false);
    expect(result.current.notice?.message).toContain('Your sign-in changed in another tab');
  });

  it('shows a cross-tab recovery notice when clicking submit after another tab switches AUTH_PERSIST_KEY', async () => {
    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(result.current.notice).toBeNull();

    writePersistedAuthRecord(PUBKY_B, 'other-record');

    await act(async () => {
      await result.current.submit();
    });

    expect(mocks.claim).not.toHaveBeenCalled();
    expect(result.current.busy).toBe(false);
    expect(result.current.notice?.message).toContain('Your sign-in changed in another tab');
  });

  it('preserves a newer setup code replaced via hashchange while an older claim is in flight and resolves 409', async () => {
    const firstClaim = deferred<{ kind: 'already-claimed'; seller: string }>();
    mocks.claim.mockReturnValueOnce(firstClaim.promise);
    mocks.state.mockResolvedValueOnce({ kind: 'claimed', seller: PUBKY_B, source: 'claim' });

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await waitFor(() => expect(mocks.claim).toHaveBeenCalledTimes(1));

    // A replacement setup code arrives via hashchange under the same auth session while CODE_A is in flight.
    act(() => {
      saveStoreClaimCode(CODE_B);
    });

    await act(async () => {
      firstClaim.resolve({ kind: 'already-claimed', seller: PUBKY_B });
      await submitPromise;
    });

    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBe(CODE_B);
  });

  it('handles IO timeout errors on mint, claim, and finish() store-state polls cleanly', async () => {
    vi.useFakeTimers();
    const timeoutError = (operation: string) =>
      new AppError({
        category: ErrorCategory.Timeout,
        code: TimeoutErrorCode.REQUEST_TIMEOUT,
        message: 'The request took too long. Please retry.',
        service: ErrorService.Marketplace,
        operation,
      });

    // Stalled initial mint timeout surfaces retry: 'mint' and clears busy.
    mocks.ensure
      .mockRejectedValueOnce(timeoutError('marketplaceGrantSession'))
      .mockResolvedValue({ token: SESSION_REF_A });
    const { result } = renderHook(() => useStoreClaim());
    await flushPromises();
    expect(result.current.busy).toBe(false);
    expect(result.current.notice?.retry).toBe('mint');

    // Retrying mint succeeds; stalled claim timeout surfaces retry: 'claim' and clears busy.
    act(() => {
      result.current.retryMint();
    });
    await flushPromises();
    expect(result.current.busy).toBe(false);

    mocks.claim.mockRejectedValueOnce(timeoutError('storeClaim')).mockResolvedValueOnce({ kind: 'success' });
    await act(async () => {
      await result.current.submit();
    });
    expect(result.current.busy).toBe(false);
    expect(result.current.submitting).toBe(false);
    expect(result.current.notice?.retry).toBe('claim');

    // Claim succeeds; timed-out fetchStoreState polls still advance finish() to pollFinished=true.
    mocks.state.mockRejectedValue(timeoutError('fetchStoreState'));
    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await flushPromises();
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await act(async () => vi.advanceTimersByTimeAsync(1_000));
    }
    await act(async () => {
      await submitPromise;
    });
    expect(result.current.claimed).toBe(true);
    expect(result.current.pollFinished).toBe(true);
  });

  it('clears the setup code immediately on non-self 409 already-claimed even if unmounted while fetchStoreState is pending', async () => {
    const freshState = deferred<{ kind: 'claimed'; seller: string; source: 'claim' }>();
    mocks.claim.mockResolvedValueOnce({ kind: 'already-claimed', seller: null });
    mocks.state.mockReturnValueOnce(freshState.promise);

    const { result, unmount } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await waitFor(() => expect(mocks.state).toHaveBeenCalledWith(true));

    // Setup code is already cleared before fetchStoreState resolves, even if the user navigates away.
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBeNull();
    unmount();

    await act(async () => {
      freshState.resolve({ kind: 'claimed', seller: PUBKY_B, source: 'claim' });
      await submitPromise;
    });

    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBeNull();
  });

  it('clears only the matching session via clearMarketplaceSessionIfRef on a live 401', async () => {
    mocks.claim
      .mockResolvedValueOnce({ kind: 'session-rejected', sessionRef: SESSION_REF_A })
      .mockResolvedValueOnce({ kind: 'invalid-code' });

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));

    await act(async () => {
      await result.current.submit();
    });

    expect(mocks.clearIfBearer).toHaveBeenCalledExactlyOnceWith(SESSION_REF_A);
    expect(mocks.clear).not.toHaveBeenCalled();
    expect(mocks.logout).not.toHaveBeenCalled();
    expect(mocks.claim).toHaveBeenCalledTimes(2);
  });

  it('mints a fresh marketplace grant and retries instead of logging out when the local session is missing', async () => {
    mocks.claim.mockResolvedValueOnce({ kind: 'missing-session' }).mockResolvedValueOnce({ kind: 'invalid-code' });

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));
    mocks.ensure.mockClear();

    await act(async () => {
      await result.current.submit();
    });

    expect(mocks.adoptNewerBearer).toHaveBeenCalledExactlyOnceWith(PUBKY_A, null);
    expect(mocks.clear).toHaveBeenCalledTimes(1);
    expect(mocks.clearIfBearer).not.toHaveBeenCalled();
    expect(mocks.ensure).toHaveBeenCalledExactlyOnceWith({
      retryAfterFailure: true,
      throwOnFailure: true,
      forceFresh: true,
    });
    expect(mocks.claim).toHaveBeenCalledTimes(2);
    expect(mocks.logout).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBe(CODE_A);
  });

  it('adopts a newer persisted session without minting when missing-session sees a valid cross-tab session', async () => {
    mocks.adoptNewerBearer.mockReturnValueOnce(true);
    mocks.claim.mockResolvedValueOnce({ kind: 'missing-session' }).mockResolvedValueOnce({ kind: 'invalid-code' });

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));
    mocks.ensure.mockClear();

    await act(async () => {
      await result.current.submit();
    });

    expect(mocks.adoptNewerBearer).toHaveBeenCalledExactlyOnceWith(PUBKY_A, null);
    expect(mocks.clear).not.toHaveBeenCalled();
    expect(mocks.ensure).not.toHaveBeenCalled();
    expect(mocks.claim).toHaveBeenCalledTimes(2);
    expect(mocks.logout).not.toHaveBeenCalled();
  });

  it('keeps the user signed in with a mint retry notice when a missing-session fresh mint hits a transient error', async () => {
    mocks.claim.mockResolvedValueOnce({ kind: 'missing-session' });
    mocks.ensure.mockResolvedValueOnce({ token: 'initial' }).mockRejectedValueOnce(homeserverNetworkError());

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));

    await act(async () => {
      await result.current.submit();
    });

    expect(mocks.logout).not.toHaveBeenCalled();
    expect(result.current.notice?.retry).toBe('mint');
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBe(CODE_A);
  });

  it('routes homeserver network errors during a session-source replacement mint to retry: mint', async () => {
    mocks.claim.mockResolvedValueOnce({ kind: 'session-source', sessionRef: SESSION_REF_A });
    mocks.ensure.mockResolvedValueOnce({ token: SESSION_REF_A }).mockRejectedValueOnce(homeserverNetworkError());

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));

    await act(async () => {
      await result.current.submit();
    });

    expect(mocks.clearIfBearer).toHaveBeenCalledExactlyOnceWith(SESSION_REF_A);
    expect(mocks.claim).toHaveBeenCalledTimes(1);
    expect(mocks.logout).not.toHaveBeenCalled();
    expect(result.current.notice?.retry).toBe('mint');
    expect(result.current.notice?.message).toContain('Your homeserver could not be reached');
  });

  it('ignores a 401 retry replacement mint resolving to null after a new session is installed', async () => {
    const replacementMint = deferred<object | null>();
    mocks.claim.mockResolvedValueOnce({ kind: 'session-rejected', sessionRef: SESSION_REF_A });
    mocks.ensure
      .mockResolvedValueOnce({ token: 'initial-session-a' })
      .mockReturnValueOnce(replacementMint.promise)
      .mockResolvedValueOnce({ token: 'initial-session-b' });

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await waitFor(() => expect(mocks.clearIfBearer).toHaveBeenCalledExactlyOnceWith(SESSION_REF_A));
    expect(mocks.ensure).toHaveBeenCalledWith({
      retryAfterFailure: true,
      throwOnFailure: true,
      forceFresh: true,
    });

    act(() => {
      installAuthSession(PUBKY_A);
      saveStoreClaimCode(CODE_B);
    });
    await waitFor(() => expect(result.current.busy).toBe(false));

    await act(async () => {
      replacementMint.resolve(null);
      await submitPromise;
    });

    expect(mocks.logout).not.toHaveBeenCalled();
    expect(mocks.claim).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBe(CODE_B);
    expect(result.current.notice).toBeNull();
  });

  it('does not send a retry claim when a 401 replacement mint resolves after a new session is installed', async () => {
    const replacementMint = deferred<object | null>();
    mocks.claim.mockResolvedValueOnce({ kind: 'session-rejected', sessionRef: SESSION_REF_A });
    mocks.ensure
      .mockResolvedValueOnce({ token: 'initial-session-a' })
      .mockReturnValueOnce(replacementMint.promise)
      .mockResolvedValueOnce({ token: 'initial-session-b' });

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await waitFor(() => expect(mocks.clearIfBearer).toHaveBeenCalledExactlyOnceWith(SESSION_REF_A));

    act(() => {
      installAuthSession(PUBKY_B);
      saveStoreClaimCode(CODE_B);
    });
    await waitFor(() => expect(result.current.busy).toBe(false));

    await act(async () => {
      replacementMint.resolve({ token: 'fresh-session-a' });
      await submitPromise;
    });

    expect(mocks.claim).toHaveBeenCalledTimes(1);
    expect(mocks.logout).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBe(CODE_B);
    expect(result.current.notice).toBeNull();
  });

  it('ignores a 401 retry replacement mint rejection after a new session is installed', async () => {
    const replacementMint = deferred<object | null>();
    mocks.claim.mockResolvedValueOnce({ kind: 'session-rejected', sessionRef: SESSION_REF_A });
    mocks.ensure
      .mockResolvedValueOnce({ token: 'initial-session-a' })
      .mockReturnValueOnce(replacementMint.promise)
      .mockResolvedValueOnce({ token: 'initial-session-b' });

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await waitFor(() => expect(mocks.clearIfBearer).toHaveBeenCalledExactlyOnceWith(SESSION_REF_A));

    act(() => {
      installAuthSession(PUBKY_A);
      saveStoreClaimCode(CODE_B);
    });
    await waitFor(() => expect(result.current.busy).toBe(false));

    await act(async () => {
      replacementMint.reject(mintError(503));
      await submitPromise;
    });

    expect(mocks.logout).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBe(CODE_B);
    expect(result.current.notice).toBeNull();
  });

  it('ignores a repeated 401 session-rejected response after a new session is installed', async () => {
    const secondAttemptClaim = deferred<{ kind: 'session-rejected'; sessionRef: string }>();
    mocks.claim
      .mockResolvedValueOnce({ kind: 'session-rejected', sessionRef: SESSION_REF_A })
      .mockReturnValueOnce(secondAttemptClaim.promise);

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await waitFor(() => expect(mocks.claim).toHaveBeenCalledTimes(2));

    act(() => {
      installAuthSession(PUBKY_A);
      saveStoreClaimCode(CODE_B);
    });
    await waitFor(() => expect(result.current.busy).toBe(false));

    await act(async () => {
      secondAttemptClaim.resolve({ kind: 'session-rejected', sessionRef: SESSION_REF_B });
      await submitPromise;
    });

    expect(mocks.logout).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBe(CODE_B);
    expect(result.current.notice).toBeNull();
  });

  it('ignores a delayed already-claimed store state read after a new session is installed', async () => {
    const freshState = deferred<{ kind: 'claimed'; seller: string; source: 'claim' }>();
    mocks.claim.mockResolvedValueOnce({ kind: 'already-claimed', seller: null });
    mocks.state.mockReturnValueOnce(freshState.promise);

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await waitFor(() => expect(mocks.state).toHaveBeenCalledWith(true));

    act(() => {
      installAuthSession(PUBKY_B);
      saveStoreClaimCode(CODE_B);
    });
    await waitFor(() => expect(result.current.busy).toBe(false));

    await act(async () => {
      freshState.resolve({ kind: 'claimed', seller: PUBKY_B, source: 'claim' });
      await submitPromise;
    });

    expect(mocks.logout).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBe(CODE_B);
    expect(result.current.form.getValues(STORE_CLAIM_FORM_FIELDS.CODE)).toBe(CODE_B);
    expect(result.current.claimed).toBe(false);
    expect(result.current.notice).toBeNull();
  });

  it('resets claimed and pollFinished and stops polling when switching to another account mid-poll', async () => {
    vi.useFakeTimers();
    const pollState = deferred<{ kind: 'claimed'; seller: string; source: 'claim' }>();
    mocks.claim.mockResolvedValueOnce({ kind: 'success' });
    mocks.state
      .mockResolvedValueOnce({ kind: 'claimed', seller: PUBKY_A, source: 'claim' })
      .mockReturnValueOnce(pollState.promise);

    const { result } = renderHook(() => useStoreClaim());
    await flushPromises();

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await flushPromises();
    expect(result.current.claimed).toBe(true);
    expect(mocks.state).toHaveBeenCalledTimes(1);

    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(mocks.state).toHaveBeenCalledTimes(2);

    act(() => {
      installAuthSession(PUBKY_B);
      saveStoreClaimCode(CODE_B);
    });
    await flushPromises();

    expect(result.current.claimed).toBe(false);
    expect(result.current.pollFinished).toBe(false);

    await act(async () => {
      pollState.resolve({ kind: 'claimed', seller: PUBKY_A, source: 'claim' });
      await submitPromise;
    });
    await act(async () => vi.advanceTimersByTimeAsync(10_000));

    expect(mocks.state).toHaveBeenCalledTimes(2);
    expect(mocks.mark).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(result.current.claimed).toBe(false);
    expect(result.current.pollFinished).toBe(false);
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBe(CODE_B);

    act(() => {
      result.current.continueToStudio();
    });
    expect(mocks.mark).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it('resets claimed and pollFinished and blocks continueToStudio when signing out mid-poll', async () => {
    vi.useFakeTimers();
    const pollState = deferred<{ kind: 'claimed'; seller: string; source: 'claim' }>();
    mocks.claim.mockResolvedValueOnce({ kind: 'success' });
    mocks.state
      .mockResolvedValueOnce({ kind: 'claimed', seller: PUBKY_A, source: 'claim' })
      .mockReturnValueOnce(pollState.promise);

    const { result } = renderHook(() => useStoreClaim());
    await flushPromises();

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await flushPromises();
    expect(result.current.claimed).toBe(true);

    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(mocks.state).toHaveBeenCalledTimes(2);

    act(() => {
      useAuthStore.getState().reset();
    });
    await flushPromises();

    expect(result.current.claimed).toBe(false);
    expect(result.current.pollFinished).toBe(false);

    await act(async () => {
      pollState.resolve({ kind: 'claimed', seller: PUBKY_A, source: 'claim' });
      await submitPromise;
    });
    await act(async () => vi.advanceTimersByTimeAsync(10_000));

    expect(mocks.state).toHaveBeenCalledTimes(2);
    expect(result.current.claimed).toBe(false);
    expect(result.current.pollFinished).toBe(false);

    act(() => {
      result.current.continueToStudio();
    });
    expect(mocks.mark).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it('completes finish() reconciliation after an atomic same-pubky session object replacement mid-poll', async () => {
    vi.useFakeTimers();
    installAuthSession(PUBKY_A, 'record-1');
    const firstPoll = deferred<{ kind: 'claimed'; seller: string; source: 'claim' }>();
    mocks.claim.mockResolvedValueOnce({ kind: 'success' });
    mocks.state
      .mockResolvedValueOnce({ kind: 'claimed', seller: PUBKY_A, source: 'claim' })
      .mockReturnValueOnce(firstPoll.promise)
      .mockResolvedValueOnce({ kind: 'claimed', seller: PUBKY_A, source: 'claim' });

    const { result } = renderHook(() => useStoreClaim());
    await flushPromises();

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await flushPromises();
    expect(result.current.claimed).toBe(true);

    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(mocks.state).toHaveBeenCalledTimes(2);

    // Atomic same-tab same-pubky grant renewal updates both useAuthStore and AUTH_PERSIST_KEY.
    act(() => {
      installAuthSession(PUBKY_A, 'record-2');
    });
    await flushPromises();
    expect(result.current.claimed).toBe(true);

    await act(async () => {
      firstPoll.resolve({ kind: 'claimed', seller: PUBKY_A, source: 'claim' });
    });
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    await act(async () => {
      await submitPromise;
    });

    expect(mocks.state).toHaveBeenCalledTimes(3);
    expect(mocks.mark).toHaveBeenCalledTimes(1);
    expect(mocks.navigate).toHaveBeenCalledTimes(1);
  });

  it('reaches pollFinished with working Continue after an atomic same-pubky session replacement when polls stay unclaimed', async () => {
    vi.useFakeTimers();
    mocks.claim.mockResolvedValueOnce({ kind: 'success' });
    mocks.state.mockResolvedValue({ kind: 'unclaimed', seller: null, source: null });

    const { result } = renderHook(() => useStoreClaim());
    await flushPromises();

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await flushPromises();
    expect(result.current.claimed).toBe(true);
    expect(result.current.pollFinished).toBe(false);

    await act(async () => vi.advanceTimersByTimeAsync(1_000));

    // Atomic same-pubky session replacement mid-poll must never strand claimed=true, pollFinished=false.
    act(() => {
      installAuthSession(PUBKY_A);
    });
    await flushPromises();

    for (let attempt = 0; attempt < 7; attempt += 1) {
      await act(async () => vi.advanceTimersByTimeAsync(1_000));
    }
    await act(async () => {
      await submitPromise;
    });

    expect(result.current.claimed).toBe(true);
    expect(result.current.pollFinished).toBe(true);

    act(() => {
      result.current.continueToStudio();
    });
    expect(mocks.mark).toHaveBeenCalledTimes(1);
    expect(mocks.navigate).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['cross-tab durable sign-out (AUTH_EPOCH_KEY bump)', () => bumpAuthEpoch()],
    ['cross-tab persisted account switch to PUBKY_B', () => writePersistedAuthRecord(PUBKY_B, 'other-record')],
  ])(
    'aborts finish() polling, resets claimed/pollFinished, and blocks continueToStudio on %s',
    async (_label, mutateDurable) => {
      vi.useFakeTimers();
      installAuthSession(PUBKY_A, 'record-1');
      const pollState = deferred<{ kind: 'claimed'; seller: string; source: 'claim' }>();
      mocks.claim.mockResolvedValueOnce({ kind: 'success' });
      mocks.state
        .mockResolvedValueOnce({ kind: 'claimed', seller: PUBKY_A, source: 'claim' })
        .mockReturnValueOnce(pollState.promise);

      const { result } = renderHook(() => useStoreClaim());
      await flushPromises();

      let submitPromise!: Promise<boolean>;
      act(() => {
        submitPromise = result.current.submit();
      });
      await flushPromises();
      expect(result.current.claimed).toBe(true);

      await act(async () => vi.advanceTimersByTimeAsync(1_000));
      expect(mocks.state).toHaveBeenCalledTimes(2);

      mutateDurable();

      await act(async () => {
        pollState.resolve({ kind: 'claimed', seller: PUBKY_A, source: 'claim' });
        await submitPromise;
      });
      await act(async () => vi.advanceTimersByTimeAsync(10_000));

      expect(mocks.state).toHaveBeenCalledTimes(2);
      expect(mocks.mark).not.toHaveBeenCalled();
      expect(mocks.navigate).not.toHaveBeenCalled();
      expect(result.current.claimed).toBe(false);
      expect(result.current.pollFinished).toBe(false);

      act(() => {
        result.current.continueToStudio();
      });
      expect(mocks.mark).not.toHaveBeenCalled();
      expect(mocks.navigate).not.toHaveBeenCalled();
    },
  );

  it('does not navigate and resets claimed/pollFinished when a cross-tab grant renewal remains unadopted through polling', async () => {
    vi.useFakeTimers();
    installAuthSession(PUBKY_A, 'record-1');
    mocks.claim.mockResolvedValueOnce({ kind: 'success' });
    mocks.state.mockResolvedValue({ kind: 'claimed', seller: PUBKY_A, source: 'claim' });

    const { result } = renderHook(() => useStoreClaim());
    await flushPromises();

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await flushPromises();
    expect(result.current.claimed).toBe(true);

    // Tab 2 persists record-2 without Tab 1 ever adopting it.
    writePersistedAuthRecord(PUBKY_A, 'record-2');

    for (let attempt = 0; attempt < 8; attempt += 1) {
      await act(async () => vi.advanceTimersByTimeAsync(1_000));
    }
    await act(async () => {
      await submitPromise;
    });

    expect(mocks.mark).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(result.current.claimed).toBe(false);
    expect(result.current.pollFinished).toBe(false);

    act(() => {
      result.current.continueToStudio();
    });
    expect(mocks.mark).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it('preserves claimed reconciliation across null-first refreshCrossTabSession renewal mid-poll', async () => {
    vi.useFakeTimers();
    installAuthSession(PUBKY_A, 'record-1');
    const firstPoll = deferred<{ kind: 'claimed'; seller: string; source: 'claim' }>();
    mocks.claim.mockResolvedValueOnce({ kind: 'success' });
    mocks.state
      .mockResolvedValueOnce({ kind: 'claimed', seller: PUBKY_A, source: 'claim' })
      .mockReturnValueOnce(firstPoll.promise)
      .mockResolvedValueOnce({ kind: 'claimed', seller: PUBKY_A, source: 'claim' })
      .mockResolvedValueOnce({ kind: 'claimed', seller: PUBKY_A, source: 'claim' });

    const { result } = renderHook(() => useStoreClaim());
    await flushPromises();

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await flushPromises();
    expect(result.current.claimed).toBe(true);

    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(mocks.state).toHaveBeenCalledTimes(2);

    // Reproduce AuthController.refreshCrossTabSession(): isRestoringSession=true -> session=null -> persisted record-2 -> restored session.
    act(() => {
      useAuthStore.getState().setIsRestoringSession(true);
      useAuthStore.getState().setSession(null);
      writePersistedAuthRecord(PUBKY_A, 'record-2');
    });
    await flushPromises();
    expect(result.current.claimed).toBe(true);

    // While renewing, reaching 2 claimed answers must wait until the renewed session is active.
    await act(async () => {
      firstPoll.resolve({ kind: 'claimed', seller: PUBKY_A, source: 'claim' });
    });
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(mocks.navigate).not.toHaveBeenCalled();

    // Restore completes with record-2 and isRestoringSession=false; next poll navigates cleanly.
    act(() => {
      installAuthSession(PUBKY_A, 'record-2');
      useAuthStore.getState().setIsRestoringSession(false);
    });
    await flushPromises();
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    await act(async () => {
      await submitPromise;
    });

    expect(mocks.mark).toHaveBeenCalledTimes(1);
    expect(mocks.navigate).toHaveBeenCalledTimes(1);
  });

  it('aborts and resets claimed/pollFinished when a null-first cross-tab restore fails with session=null', async () => {
    vi.useFakeTimers();
    installAuthSession(PUBKY_A, 'record-1');
    const pollState = deferred<{ kind: 'claimed'; seller: string; source: 'claim' }>();
    mocks.claim.mockResolvedValueOnce({ kind: 'success' });
    mocks.state
      .mockResolvedValueOnce({ kind: 'claimed', seller: PUBKY_A, source: 'claim' })
      .mockReturnValueOnce(pollState.promise);

    const { result } = renderHook(() => useStoreClaim());
    await flushPromises();

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await flushPromises();
    expect(result.current.claimed).toBe(true);

    await act(async () => vi.advanceTimersByTimeAsync(1_000));

    act(() => {
      useAuthStore.getState().setIsRestoringSession(true);
      useAuthStore.getState().setSession(null);
    });
    await flushPromises();
    expect(result.current.claimed).toBe(true);

    // Restore fails: isRestoringSession drops back to false while session remains null.
    act(() => {
      useAuthStore.getState().setIsRestoringSession(false);
    });
    await flushPromises();

    expect(result.current.claimed).toBe(false);
    expect(result.current.pollFinished).toBe(false);

    await act(async () => {
      pollState.resolve({ kind: 'claimed', seller: PUBKY_A, source: 'claim' });
      await submitPromise;
    });
    await act(async () => vi.advanceTimersByTimeAsync(10_000));

    expect(mocks.mark).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(result.current.claimed).toBe(false);
    expect(result.current.pollFinished).toBe(false);
  });

  it('resumes post-restore reconciliation when null-first refreshCrossTabSession completes after the 8th poll', async () => {
    vi.useFakeTimers();
    installAuthSession(PUBKY_A, 'record-1');
    mocks.claim.mockResolvedValueOnce({ kind: 'success' });
    mocks.state.mockResolvedValue({ kind: 'claimed', seller: PUBKY_A, source: 'claim' });

    const { result } = renderHook(() => useStoreClaim());
    await flushPromises();

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await flushPromises();
    expect(result.current.claimed).toBe(true);

    // Enter null-first restore window that outlasts the 8-poll loop.
    act(() => {
      useAuthStore.getState().setIsRestoringSession(true);
      useAuthStore.getState().setSession(null);
      writePersistedAuthRecord(PUBKY_A, 'record-2');
    });
    await flushPromises();

    for (let attempt = 0; attempt < 8; attempt += 1) {
      await act(async () => vi.advanceTimersByTimeAsync(1_000));
    }
    await act(async () => {
      await submitPromise;
    });

    // Claimed UI stays alive while restoring (not abandoned) and has not navigated yet.
    expect(result.current.claimed).toBe(true);
    expect(mocks.navigate).not.toHaveBeenCalled();

    // Once restore completes, the post-restore reconciliation effect checks state and navigates cleanly.
    act(() => {
      installAuthSession(PUBKY_A, 'record-2');
      useAuthStore.getState().setIsRestoringSession(false);
    });
    await flushPromises();

    expect(mocks.mark).toHaveBeenCalledTimes(1);
    expect(mocks.navigate).toHaveBeenCalledTimes(1);
  });

  it('sets pollFinished with working Continue after a post-8th-poll restore when store state is still unclaimed', async () => {
    vi.useFakeTimers();
    installAuthSession(PUBKY_A, 'record-1');
    mocks.claim.mockResolvedValueOnce({ kind: 'success' });
    mocks.state.mockResolvedValue({ kind: 'unclaimed', seller: null, source: null });

    const { result } = renderHook(() => useStoreClaim());
    await flushPromises();

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await flushPromises();

    act(() => {
      useAuthStore.getState().setIsRestoringSession(true);
      useAuthStore.getState().setSession(null);
      writePersistedAuthRecord(PUBKY_A, 'record-2');
    });
    await flushPromises();

    for (let attempt = 0; attempt < 8; attempt += 1) {
      await act(async () => vi.advanceTimersByTimeAsync(1_000));
    }
    await act(async () => {
      await submitPromise;
    });
    expect(result.current.claimed).toBe(true);
    expect(result.current.pollFinished).toBe(false);

    act(() => {
      installAuthSession(PUBKY_A, 'record-2');
      useAuthStore.getState().setIsRestoringSession(false);
    });
    await flushPromises();

    expect(result.current.claimed).toBe(true);
    expect(result.current.pollFinished).toBe(true);
    act(() => {
      result.current.continueToStudio();
    });
    expect(mocks.mark).toHaveBeenCalledTimes(1);
    expect(mocks.navigate).toHaveBeenCalledTimes(1);
  });

  it('resets claimed UI and surfaces cross-tab notice when continueToStudio runs on an unadopted renewal', async () => {
    vi.useFakeTimers();
    installAuthSession(PUBKY_A, 'record-1');
    mocks.claim.mockResolvedValueOnce({ kind: 'success' });
    mocks.state.mockResolvedValue({ kind: 'unclaimed', seller: null, source: null });

    const { result } = renderHook(() => useStoreClaim());
    await flushPromises();

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await flushPromises();
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await act(async () => vi.advanceTimersByTimeAsync(1_000));
    }
    await act(async () => {
      await submitPromise;
    });

    expect(result.current.claimed).toBe(true);
    expect(result.current.pollFinished).toBe(true);

    // Another tab renews the grant record without this tab adopting it.
    writePersistedAuthRecord(PUBKY_A, 'record-2');

    act(() => {
      result.current.continueToStudio();
    });
    expect(mocks.mark).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(result.current.claimed).toBe(false);
    expect(result.current.pollFinished).toBe(false);
    expect(result.current.notice?.message).toContain('Your sign-in changed in another tab');
  });

  it('preserves a replacement setup code on unmount after a prior claim succeeded with CODE_A', async () => {
    vi.useFakeTimers();
    mocks.claim.mockResolvedValueOnce({ kind: 'success' });
    mocks.state.mockResolvedValue({ kind: 'unclaimed', seller: null, source: null });

    const { result, unmount } = renderHook(() => useStoreClaim());
    await flushPromises();

    act(() => {
      void result.current.submit();
    });
    await flushPromises();
    expect(result.current.claimed).toBe(true);
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBeNull();

    // A different setup code arrives before unmount; unmount must not erase it.
    act(() => {
      saveStoreClaimCode(CODE_B);
    });
    unmount();

    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBe(CODE_B);
  });

  it('blocks continueToStudio after pollFinished when another tab signs out or switches accounts', async () => {
    vi.useFakeTimers();
    installAuthSession(PUBKY_A, 'record-1');
    mocks.claim.mockResolvedValueOnce({ kind: 'success' });
    mocks.state.mockResolvedValue({ kind: 'unclaimed', seller: null, source: null });

    const { result } = renderHook(() => useStoreClaim());
    await flushPromises();

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await flushPromises();
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await act(async () => vi.advanceTimersByTimeAsync(1_000));
    }
    await act(async () => {
      await submitPromise;
    });

    expect(result.current.claimed).toBe(true);
    expect(result.current.pollFinished).toBe(true);

    writePersistedAuthRecord(PUBKY_B, 'other-record');

    act(() => {
      result.current.continueToStudio();
    });
    expect(mocks.mark).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(result.current.claimed).toBe(false);
    expect(result.current.pollFinished).toBe(false);
  });

  it('ignores a delayed stale-session response after unmount', async () => {
    const firstClaim = deferred<{ kind: 'stale-session'; sessionRef: string }>();
    mocks.claim.mockReturnValueOnce(firstClaim.promise);

    const { result, unmount } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await waitFor(() => expect(mocks.claim).toHaveBeenCalledTimes(1));

    unmount();

    await act(async () => {
      firstClaim.resolve({ kind: 'stale-session', sessionRef: SESSION_REF_A });
      await submitPromise;
    });

    expect(mocks.logout).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBe(CODE_A);
  });

  it.each([
    ['success', { kind: 'success' as const }],
    ['already-claimed', { kind: 'already-claimed' as const, seller: PUBKY_B }],
  ])('scrubs the submitted setup code when a terminal %s response arrives after unmount', async (_label, outcome) => {
    const firstClaim = deferred<typeof outcome>();
    mocks.claim.mockReturnValueOnce(firstClaim.promise);

    const { result, unmount } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await waitFor(() => expect(mocks.claim).toHaveBeenCalledTimes(1));

    unmount();

    await act(async () => {
      firstClaim.resolve(outcome);
      await submitPromise;
    });

    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBeNull();
    expect(mocks.mark).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it('preserves a newer replacement setup code when an older terminal claim resolves after scope switch', async () => {
    const firstClaim = deferred<{ kind: 'success' }>();
    mocks.claim.mockReturnValueOnce(firstClaim.promise);

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await waitFor(() => expect(mocks.claim).toHaveBeenCalledTimes(1));

    act(() => {
      installAuthSession(PUBKY_B);
      saveStoreClaimCode(CODE_B);
    });
    await waitFor(() => expect(result.current.busy).toBe(false));

    await act(async () => {
      firstClaim.resolve({ kind: 'success' });
      await submitPromise;
    });

    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBe(CODE_B);
    expect(result.current.claimed).toBe(false);
  });

  it('gives claim-release instructions when 409 confirms another owner in the claim response', async () => {
    mocks.claim.mockResolvedValueOnce({ kind: 'already-claimed', seller: PUBKY_B });
    mocks.state.mockResolvedValueOnce({ kind: 'unclaimed', seller: null, source: null });

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));

    await act(async () => {
      await result.current.submit();
    });

    expect(result.current.notice?.message).toContain(groupPubky(PUBKY_B));
    expect(result.current.notice?.message).toContain('./solo claim-release');
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBeNull();
  });

  it('gives claim-release instructions when 409 omits seller but fresh store read confirms another owner', async () => {
    mocks.claim.mockResolvedValueOnce({ kind: 'already-claimed', seller: null });
    mocks.state.mockResolvedValueOnce({ kind: 'claimed', seller: PUBKY_B, source: 'claim' });

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));

    await act(async () => {
      await result.current.submit();
    });

    expect(result.current.notice?.message).toContain(groupPubky(PUBKY_B));
    expect(result.current.notice?.message).toContain('./solo claim-release');
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBeNull();
  });

  it('directs the operator to inspect existing data when 409 has no seller and store is unclaimed', async () => {
    mocks.claim.mockResolvedValueOnce({ kind: 'already-claimed', seller: null });
    mocks.state.mockResolvedValueOnce({ kind: 'unclaimed', seller: null, source: null });

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));

    await act(async () => {
      await result.current.submit();
    });

    const message = result.current.notice?.message ?? '';
    expect(message).toContain('existing seller data');
    expect(message).toContain('Inspect the existing database data');
    expect(message).toContain('pin the existing seller');
    expect(message).not.toContain('./solo claim-release');
    expect(message).not.toContain('another identity');
    expect(message).not.toContain('already been claimed');
    expect(message).not.toContain('fresh database');
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBeNull();
  });

  it('does not claim another owner or suggest claim-release when 409 has no seller and fresh read is unavailable', async () => {
    mocks.claim.mockResolvedValueOnce({ kind: 'already-claimed', seller: null });
    mocks.state.mockResolvedValueOnce({ kind: 'unavailable', seller: null, source: null });

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));

    await act(async () => {
      await result.current.submit();
    });

    const message = result.current.notice?.message ?? '';
    expect(message).toContain('Inspect the existing database data');
    expect(message).not.toContain('./solo claim-release');
    expect(message).not.toContain('another identity');
    expect(message).not.toContain('already been claimed');
    expect(message).not.toContain('fresh database');
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBeNull();
  });

  it('withholds pubky, bearer mint, and claim submission while profile discovery is unresolved or missing', async () => {
    installAuthSession(PUBKY_A, 'record-1', { hasProfile: null });

    const { result } = renderHook(() => useStoreClaim());
    await flushPromises();

    expect(result.current.pubky).toBeNull();
    expect(result.current.restoring).toBe(true);
    expect(mocks.ensure).not.toHaveBeenCalled();

    let submitted = true;
    await act(async () => {
      submitted = await result.current.submit();
    });
    expect(submitted).toBe(false);
    expect(mocks.claim).not.toHaveBeenCalled();

    // Missing profile (awaiting /complete-profile redirect) must still block claiming.
    act(() => {
      useAuthStore.setState({ hasProfile: false });
    });
    await flushPromises();
    expect(result.current.pubky).toBeNull();
    expect(result.current.restoring).toBe(true);
    expect(mocks.ensure).not.toHaveBeenCalled();

    await act(async () => {
      submitted = await result.current.submit();
    });
    expect(submitted).toBe(false);
    expect(mocks.claim).not.toHaveBeenCalled();

    // Confirming the profile completes authentication, mints the bearer, and allows claiming.
    act(() => {
      useAuthStore.setState({ hasProfile: true });
    });
    await waitFor(() => expect(mocks.ensure).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(result.current.pubky).toBe(PUBKY_A);
    expect(result.current.restoring).toBe(false);

    mocks.claim.mockResolvedValueOnce({ kind: 'invalid-code' });
    await act(async () => {
      await result.current.submit();
    });
    expect(mocks.claim).toHaveBeenCalledExactlyOnceWith(CODE_A, PUBKY_A);
  });

  it('rechecks live completed authentication inside submit before calling the claim controller', async () => {
    installAuthSession(PUBKY_A, 'record-1', { hasProfile: true });

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));

    // Mutate the store right before invoking the already-rendered submit callback.
    useAuthStore.setState({ hasProfile: null });

    let submitted = true;
    await act(async () => {
      submitted = await result.current.submit();
    });
    expect(submitted).toBe(false);
    expect(mocks.claim).not.toHaveBeenCalled();
  });

  it('tracks signingOut across delayed logout on identity switch and stale-session even when global isLoggingOut stays true', async () => {
    const firstLogout = deferred<void>();
    mocks.logout.mockImplementationOnce(async () => {
      useAuthStore.setState({ session: null, isLoggingOut: true });
      await firstLogout.promise;
      useAuthStore.getState().reset();
      // Mirrors AuthController.logout(): useAuthStore.getState().reset() preserves isLoggingOut=true.
      expect(useAuthStore.getState().isLoggingOut).toBe(true);
    });

    const { result } = renderHook(() => useStoreClaim());
    await waitFor(() => expect(result.current.busy).toBe(false));

    let switchPromise!: Promise<void>;
    act(() => {
      switchPromise = result.current.useDifferentIdentity();
    });
    expect(result.current.signingOut).toBe(true);
    expect(result.current.pubky).toBeNull();

    // Even if restore clears isRestoringSession while logout is pending, signingOut stays true.
    act(() => {
      useAuthStore.setState({ isRestoringSession: true });
      useAuthStore.setState({ isRestoringSession: false });
    });
    expect(result.current.signingOut).toBe(true);
    expect(result.current.restoring).toBe(false);

    await act(async () => {
      firstLogout.resolve(undefined);
      await switchPromise;
    });
    expect(result.current.signingOut).toBe(false);
    expect(result.current.restoring).toBe(false);
    expect(useAuthStore.getState().isLoggingOut).toBe(true);

    // Repeat for stale-session logout during submit.
    installAuthSession(PUBKY_A, 'record-2', { hasProfile: true, isLoggingOut: false });
    saveStoreClaimCode(CODE_A);
    await waitFor(() => expect(result.current.pubky).toBe(PUBKY_A));
    await waitFor(() => expect(result.current.busy).toBe(false));

    const staleLogout = deferred<void>();
    mocks.claim.mockResolvedValueOnce({ kind: 'stale-session', sessionRef: SESSION_REF_A });
    mocks.logout.mockImplementationOnce(async () => {
      useAuthStore.setState({ session: null, isLoggingOut: true });
      await staleLogout.promise;
      useAuthStore.getState().reset();
    });

    let submitPromise!: Promise<boolean>;
    act(() => {
      submitPromise = result.current.submit();
    });
    await waitFor(() => expect(mocks.logout).toHaveBeenCalledTimes(2));
    expect(result.current.signingOut).toBe(true);
    expect(result.current.pubky).toBeNull();

    await act(async () => {
      staleLogout.resolve(undefined);
      await submitPromise;
    });
    expect(result.current.signingOut).toBe(false);
    expect(result.current.restoring).toBe(false);
    expect(useAuthStore.getState().isLoggingOut).toBe(true);
  });
});

describe('storeClaimFormSchema', () => {
  it('accepts generated 32-char codes, 32-char operator codes containing U, and 64-char hex codes', () => {
    const operatorWithU = `${CODE_A.slice(0, 31)}U`;
    const groupedOperatorWithU = operatorWithU.toLowerCase().match(/.{4}/g)?.join('-') ?? '';

    expect(storeClaimFormSchema.safeParse({ [STORE_CLAIM_FORM_FIELDS.CODE]: CODE_A }).success).toBe(true);
    expect(storeClaimFormSchema.safeParse({ [STORE_CLAIM_FORM_FIELDS.CODE]: groupedOperatorWithU }).success).toBe(true);
    expect(storeClaimFormSchema.safeParse({ [STORE_CLAIM_FORM_FIELDS.CODE]: CODE_B }).success).toBe(true);
  });

  it.each<[string, string, string]>([
    ['wrong length', 'too-short', STORE_CLAIM_CODE_ERROR_MESSAGES.length],
    ['32-char invalid character', `${CODE_A.slice(0, 31)}!`, STORE_CLAIM_CODE_ERROR_MESSAGES['alphabet-32']],
    ['64-char non-hex character', `${CODE_B.slice(0, 63)}U`, STORE_CLAIM_CODE_ERROR_MESSAGES['alphabet-64']],
    ['32-char low distinct count', 'A'.repeat(32), STORE_CLAIM_CODE_ERROR_MESSAGES.distinct],
    ['64-char low distinct count', '012345678'.repeat(7) + '0', STORE_CLAIM_CODE_ERROR_MESSAGES.distinct],
    [
      '32-char code dropping below 10 distinct chars after O/I/L normalization',
      `${'012345678O'.repeat(3)}01`,
      STORE_CLAIM_CODE_ERROR_MESSAGES.distinct,
    ],
  ])('reports the specific requirement failed for %s', (_label, code, expectedMessage) => {
    const result = storeClaimFormSchema.safeParse({ [STORE_CLAIM_FORM_FIELDS.CODE]: code });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toBe(expectedMessage);
    }
  });
});
