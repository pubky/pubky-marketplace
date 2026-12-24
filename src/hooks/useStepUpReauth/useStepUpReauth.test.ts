import type { Session } from '@synonymdev/pubky';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthController } from '@/controllers/auth/auth';
import { resetRuntimeConfigForTests } from '@/libs/runtime-config/runtime-config';
import { PUBKY_RUNTIME_ENV_NAMES } from '@/libs/runtime-config/runtime-config.schema';
import { requestShopHostAction } from '@/libs/shop-session/bridge';
import { copyToClipboard } from '@/libs/utils/utils';
import { AUTH_FLOW_CANCELED_ERROR_NAME } from '@/services/homeserver/error.utils';
import type { TGenerateAuthUrlResult } from '@/services/homeserver/homeserver.types';
import { useAuthStore } from '@/stores/auth/auth.store';
import { setStoreMode, setStoreSeller } from '@/test-utils/store-mode';
import { asOpaque } from '@/test-utils/type-assertions';
import { navigatesWithinGesture } from '@/test-utils/user-gesture';
import { useStepUpReauth } from './useStepUpReauth';

vi.mock('@/controllers/auth/auth', () => ({
  AuthController: {
    getStepUpAuthUrl: vi.fn(),
    completeStepUpReauth: vi.fn(),
    // The hook routes cancellation through the controller; the mock applies
    // the same net effect (the flow is freed) so cancel assertions hold.
    releaseAuthFlow: vi.fn((cancelAuthFlow: () => void) => cancelAuthFlow()),
  },
}));

vi.mock('@/libs/shop-session/bridge', () => ({ requestShopHostAction: vi.fn(() => false) }));

const navigation = vi.hoisted(() => ({ navigateTop: vi.fn() }));

vi.mock('@/libs/navigation/navigate-top', () => ({ navigateTop: navigation.navigateTop }));

vi.mock('@/libs/utils/utils', async () => {
  const actual = await vi.importActual<typeof import('@/libs/utils/utils')>('@/libs/utils/utils');
  return { ...actual, copyToClipboard: vi.fn().mockResolvedValue(undefined) };
});

const SESSION = asOpaque<Session>({ info: { publicKey: 'test-pubky' } });

/**
 * A controllable stand-in for one single-use auth flow: the test decides
 * when the signer "approves" (resolve) or the flow fails (reject).
 */
function createDeferredFlow(url: string) {
  let resolveApproval!: (session: Session) => void;
  let rejectApproval!: (error: unknown) => void;
  const pending = new Promise<Session>((resolve, reject) => {
    resolveApproval = resolve;
    rejectApproval = reject;
  });
  const flow: TGenerateAuthUrlResult = {
    authorizationUrl: url,
    awaitApproval: pending,
    cancelAuthFlow: vi.fn(),
  };
  return { flow, resolveApproval, rejectApproval };
}

describe('useStepUpReauth', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requestShopHostAction).mockReturnValue(false);
  });

  it('asks the host for scope upgrades without creating a Shop authorization', () => {
    vi.mocked(requestShopHostAction).mockReturnValue(true);
    const { result } = renderHook(() => useStepUpReauth());
    act(() => result.current.start());
    expect(requestShopHostAction).toHaveBeenCalledWith('request-capabilities');
    expect(AuthController.getStepUpAuthUrl).not.toHaveBeenCalled();
    expect(result.current.status).toBe('awaiting-host');
    expect(result.current.authorizationUrl).toBe('');
  });

  afterEach(() => vi.restoreAllMocks());

  it('opens the Passport step-up popup synchronously from its explicit click', async () => {
    const { flow, resolveApproval } = createDeferredFlow('pubkyauth://signin_grant?caps=full');
    vi.mocked(AuthController.getStepUpAuthUrl).mockResolvedValue(flow);
    vi.mocked(AuthController.completeStepUpReauth).mockResolvedValue(undefined);
    const popup = {
      closed: false,
      location: { replace: vi.fn() },
      focus: vi.fn(),
      close: vi.fn(() => {
        popup.closed = true;
      }),
    };
    const open = vi.spyOn(window, 'open').mockReturnValue(asOpaque<Window>(popup));
    const { result } = renderHook(() => useStepUpReauth({ signer: 'passport' }));
    act(() => result.current.start());
    expect(open).not.toHaveBeenCalled();
    expect(AuthController.getStepUpAuthUrl).not.toHaveBeenCalled();
    act(() => result.current.startPassport());
    expect(open).toHaveBeenCalledOnce();
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
    expect(AuthController.getStepUpAuthUrl).toHaveBeenCalledWith(expect.objectContaining({ signer: 'passport' }));
    resolveApproval(SESSION);
    await waitFor(() => expect(result.current.status).toBe('reauthenticated'));
    expect(AuthController.completeStepUpReauth).toHaveBeenCalledWith({ session: SESSION });
  });

  it('hands the signer deeplink to the top window inside the tap, with no async boundary before it', async () => {
    const { flow } = createDeferredFlow('pubkyauth:///?caps=full');
    vi.mocked(AuthController.getStepUpAuthUrl).mockResolvedValue(flow);
    const { result } = renderHook(() => useStepUpReauth());
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));

    expect(
      navigatesWithinGesture(navigation.navigateTop, 'pubkyauth:///?caps=full', () => result.current.openInRing()),
    ).toBe(true);
    expect(result.current.isOpeningRing).toBe(true);
  });

  describe('Bitkit on iOS', () => {
    const GRANT_URL = 'pubkyauth://signin_grant?caps=x&relay=r&secret=s&cid=shop.pubky.app&cpk=k';
    const BITKIT_IOS_URL = 'bitkit://pubky-auth/signin?caps=x&relay=r&secret=s&cid=shop.pubky.app&cpk=k';
    const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15';
    const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15';
    const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/140.0 Mobile';

    async function awaitingWith(userAgent: string, maxTouchPoints: number, signer: 'ring' | 'bitkit') {
      vi.stubGlobal('navigator', { userAgent, maxTouchPoints });
      vi.mocked(AuthController.getStepUpAuthUrl).mockResolvedValue(createDeferredFlow(GRANT_URL).flow);
      const { result } = renderHook(() => useStepUpReauth({ signer }));
      act(() => result.current.start());
      await waitFor(() => expect(result.current.status).toBe('awaiting'));
      return result;
    }

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it.each([
      ['iPhone', IPHONE, 5],
      ['iPadOS reporting Macintosh with touch', MAC, 5],
    ])('opens the bitkit:// link on %s and keeps the QR and copy on pubkyauth://', async (_, userAgent, touch) => {
      const result = await awaitingWith(userAgent, touch, 'bitkit');

      expect(navigatesWithinGesture(navigation.navigateTop, BITKIT_IOS_URL, () => result.current.openInRing())).toBe(
        true,
      );
      expect(result.current.authorizationUrl).toBe(GRANT_URL);
    });

    it.each([
      ['Android', ANDROID, 5, 'bitkit'],
      ['desktop Mac', MAC, 0, 'bitkit'],
      ['iPhone with Pubky Ring', IPHONE, 5, 'ring'],
    ] as const)('keeps the pubkyauth:// link on %s', async (_, userAgent, touch, signer) => {
      const result = await awaitingWith(userAgent, touch, signer);

      act(() => result.current.openInRing());
      expect(navigation.navigateTop).toHaveBeenCalledWith(GRANT_URL);
    });
  });

  it('never auto-starts: mounting the hook requests no auth URL (only the explicit CTA may)', () => {
    const { result } = renderHook(() => useStepUpReauth());

    expect(result.current.status).toBe('idle');
    expect(result.current.authorizationUrl).toBe('');
    expect(result.current.errorMessage).toBeNull();
    expect(AuthController.getStepUpAuthUrl).not.toHaveBeenCalled();
  });

  it('exposes the authorization URL while awaiting and applies the widened session once the signer approves', async () => {
    const { flow, resolveApproval } = createDeferredFlow('pubkyauth:///?caps=full');
    vi.mocked(AuthController.getStepUpAuthUrl).mockResolvedValue(flow);
    vi.mocked(AuthController.completeStepUpReauth).mockResolvedValue(undefined);
    const onReauthenticated = vi.fn();
    const { result } = renderHook(() => useStepUpReauth({ onReauthenticated }));

    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
    expect(result.current.authorizationUrl).toBe('pubkyauth:///?caps=full');
    // The store is untouched before approval: the URL alone proves nothing.
    expect(AuthController.completeStepUpReauth).not.toHaveBeenCalled();

    resolveApproval(SESSION);
    await waitFor(() => expect(result.current.status).toBe('reauthenticated'));
    expect(AuthController.completeStepUpReauth).toHaveBeenCalledWith({ session: SESSION });
    expect(onReauthenticated).toHaveBeenCalledTimes(1);
    // The single-use URL is dead after resolution and must never be re-shown.
    expect(result.current.authorizationUrl).toBe('');
  });

  it('surfaces the real failure message and retries with a FRESH flow', async () => {
    const first = createDeferredFlow('pubkyauth:///?caps=first');
    const second = createDeferredFlow('pubkyauth:///?caps=second');
    vi.mocked(AuthController.getStepUpAuthUrl).mockResolvedValueOnce(first.flow).mockResolvedValueOnce(second.flow);
    const { result } = renderHook(() => useStepUpReauth());

    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
    first.rejectApproval(new Error('Relay timed out'));
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.errorMessage).toBe('Relay timed out');
    expect(result.current.authorizationUrl).toBe('');

    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
    expect(AuthController.getStepUpAuthUrl).toHaveBeenCalledTimes(2);
    expect(result.current.errorMessage).toBeNull();
    expect(result.current.authorizationUrl).toBe('pubkyauth:///?caps=second');
  });

  it('reports an error when the flow cannot even start', async () => {
    vi.mocked(AuthController.getStepUpAuthUrl).mockRejectedValue(new Error('Failed to generate auth URL'));
    const { result } = renderHook(() => useStepUpReauth());

    act(() => result.current.start());

    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.errorMessage).toBe('Failed to generate auth URL');
  });

  it('surfaces a refused completion (e.g. a different identity approved) without applying it', async () => {
    const { flow, resolveApproval } = createDeferredFlow('pubkyauth:///?caps=full');
    vi.mocked(AuthController.getStepUpAuthUrl).mockResolvedValue(flow);
    vi.mocked(AuthController.completeStepUpReauth).mockRejectedValue(
      new Error('The approval was for a different identity.'),
    );
    const onReauthenticated = vi.fn();
    const { result } = renderHook(() => useStepUpReauth({ onReauthenticated }));

    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
    resolveApproval(SESSION);

    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.errorMessage).toBe('The approval was for a different identity.');
    expect(onReauthenticated).not.toHaveBeenCalled();
  });

  it('cancel frees the flow THROUGH the controller so a retry never joins the cancelled ceremony', async () => {
    const { flow } = createDeferredFlow('pubkyauth:///?caps=first');
    vi.mocked(AuthController.getStepUpAuthUrl).mockResolvedValue(flow);
    const { result } = renderHook(() => useStepUpReauth());

    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
    act(() => result.current.cancel());

    // releaseAuthFlow — not a raw cancelAuthFlow — is what tears down the
    // controller's ceremony guard so the retry mints a fresh URL.
    expect(AuthController.releaseAuthFlow).toHaveBeenCalledWith(flow.cancelAuthFlow);
  });

  it('cancel frees the flow, returns to idle, and drops the detached rejection silently', async () => {
    const { flow, rejectApproval } = createDeferredFlow('pubkyauth:///?caps=first');
    vi.mocked(AuthController.getStepUpAuthUrl).mockResolvedValue(flow);
    const { result } = renderHook(() => useStepUpReauth());

    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
    act(() => result.current.cancel());
    expect(flow.cancelAuthFlow).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('idle');
    expect(result.current.authorizationUrl).toBe('');

    // The freed flow rejecting afterwards is control flow, not a failure.
    rejectApproval(new Error('flow freed'));
    await act(async () => {});
    expect(result.current.status).toBe('idle');
    expect(result.current.errorMessage).toBeNull();
  });

  it('a cancel landing while the URL generates frees the fresh flow instead of showing its QR', async () => {
    const { flow } = createDeferredFlow('pubkyauth:///?caps=late');
    let resolveStart!: (flow: TGenerateAuthUrlResult) => void;
    vi.mocked(AuthController.getStepUpAuthUrl).mockImplementation(
      () =>
        new Promise<TGenerateAuthUrlResult>((resolve) => {
          resolveStart = resolve;
        }),
    );
    const { result } = renderHook(() => useStepUpReauth());

    act(() => result.current.start());
    expect(result.current.status).toBe('starting');
    act(() => result.current.cancel());
    await act(async () => resolveStart(flow));

    expect(flow.cancelAuthFlow).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('idle');
    expect(result.current.authorizationUrl).toBe('');
  });

  it('a superseding start cancels the previous flow and ignores its late rejection', async () => {
    const first = createDeferredFlow('pubkyauth:///?caps=first');
    const second = createDeferredFlow('pubkyauth:///?caps=second');
    vi.mocked(AuthController.getStepUpAuthUrl).mockResolvedValueOnce(first.flow).mockResolvedValueOnce(second.flow);
    const { result } = renderHook(() => useStepUpReauth());

    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
    act(() => result.current.start());
    await waitFor(() => expect(result.current.authorizationUrl).toBe('pubkyauth:///?caps=second'));
    expect(first.flow.cancelAuthFlow).toHaveBeenCalledTimes(1);

    first.rejectApproval(new Error('flow freed'));
    await act(async () => {});
    expect(result.current.status).toBe('awaiting');

    vi.mocked(AuthController.completeStepUpReauth).mockResolvedValue(undefined);
    second.resolveApproval(SESSION);
    await waitFor(() => expect(result.current.status).toBe('reauthenticated'));
  });

  it('treats a controller-cancelled (superseded) flow as control flow: idle, not error', async () => {
    const { flow, rejectApproval } = createDeferredFlow('pubkyauth:///?caps=first');
    vi.mocked(AuthController.getStepUpAuthUrl).mockResolvedValue(flow);
    const { result } = renderHook(() => useStepUpReauth());

    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));

    // A second start() elsewhere frees THIS flow through the controller
    // (AuthController.cancelActiveAuthFlow in wrapAuthFlow), so the hook's
    // own active-flow reference still points at it when the SDK canceled
    // error arrives — that must not surface as a failure.
    const canceledError = new Error('Auth flow canceled');
    canceledError.name = AUTH_FLOW_CANCELED_ERROR_NAME;
    rejectApproval(canceledError);

    await waitFor(() => expect(result.current.status).toBe('idle'));
    expect(result.current.errorMessage).toBeNull();
    expect(result.current.authorizationUrl).toBe('');
  });

  it('ignores an approval arriving after cancellation instead of widening invisibly', async () => {
    const { flow, resolveApproval } = createDeferredFlow('pubkyauth:///?caps=first');
    vi.mocked(AuthController.getStepUpAuthUrl).mockResolvedValue(flow);
    const onReauthenticated = vi.fn();
    const { result } = renderHook(() => useStepUpReauth({ onReauthenticated }));

    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
    act(() => result.current.cancel());

    resolveApproval(SESSION);
    await act(async () => {});
    expect(result.current.status).toBe('idle');
    expect(AuthController.completeStepUpReauth).not.toHaveBeenCalled();
    expect(onReauthenticated).not.toHaveBeenCalled();
  });

  it('cancels the in-flight flow on unmount', async () => {
    const { flow } = createDeferredFlow('pubkyauth:///?caps=first');
    vi.mocked(AuthController.getStepUpAuthUrl).mockResolvedValue(flow);
    const { result, unmount } = renderHook(() => useStepUpReauth());

    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
    unmount();

    expect(flow.cancelAuthFlow).toHaveBeenCalledTimes(1);
  });

  it('copies the authorization URL only while one exists', async () => {
    const { flow } = createDeferredFlow('pubkyauth:///?caps=first');
    vi.mocked(AuthController.getStepUpAuthUrl).mockResolvedValue(flow);
    const { result } = renderHook(() => useStepUpReauth());

    await act(() => result.current.copyAuthUrl());
    expect(copyToClipboard).not.toHaveBeenCalled();

    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
    await act(() => result.current.copyAuthUrl());
    expect(copyToClipboard).toHaveBeenCalledWith({ text: 'pubkyauth:///?caps=first' });
  });

  it('refuses Passport step-up in a store without an explicit Passport URL even for a restored Passport grant', () => {
    const previousPassportUrl = process.env[PUBKY_RUNTIME_ENV_NAMES.passportUrl];
    const previousGrantEnabled = process.env[PUBKY_RUNTIME_ENV_NAMES.marketplaceGrantSessionEnabled];
    const previousMarketplaceUrl = process.env[PUBKY_RUNTIME_ENV_NAMES.marketplaceUrl];
    delete process.env[PUBKY_RUNTIME_ENV_NAMES.passportUrl];
    process.env[PUBKY_RUNTIME_ENV_NAMES.marketplaceGrantSessionEnabled] = 'true';
    process.env[PUBKY_RUNTIME_ENV_NAMES.marketplaceUrl] = 'https://market.example';
    setStoreMode('single_seller');
    useAuthStore.setState({ session: asOpaque<Session>({ grant: {} }), grantSigner: 'passport' });
    const open = vi.spyOn(window, 'open');

    try {
      const { result: fromRestoredGrant } = renderHook(() => useStepUpReauth());
      expect(fromRestoredGrant.current.requestsPassport).toBe(false);
      expect(fromRestoredGrant.current.requiresSignerChoice).toBe(true);
      act(() => fromRestoredGrant.current.start());
      act(() => fromRestoredGrant.current.startPassport());

      const { result: fromExplicitOption } = renderHook(() => useStepUpReauth({ signer: 'passport' }));
      expect(fromExplicitOption.current.requestsPassport).toBe(false);
      expect(fromExplicitOption.current.requiresSignerChoice).toBe(true);
      act(() => fromExplicitOption.current.start());
      act(() => fromExplicitOption.current.startPassport());

      expect(AuthController.getStepUpAuthUrl).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
    } finally {
      useAuthStore.setState({ session: null, grantSigner: null });
      setStoreMode(undefined);
      setStoreSeller(undefined);
      if (previousPassportUrl === undefined) delete process.env[PUBKY_RUNTIME_ENV_NAMES.passportUrl];
      else process.env[PUBKY_RUNTIME_ENV_NAMES.passportUrl] = previousPassportUrl;
      if (previousGrantEnabled === undefined)
        delete process.env[PUBKY_RUNTIME_ENV_NAMES.marketplaceGrantSessionEnabled];
      else process.env[PUBKY_RUNTIME_ENV_NAMES.marketplaceGrantSessionEnabled] = previousGrantEnabled;
      if (previousMarketplaceUrl === undefined) delete process.env[PUBKY_RUNTIME_ENV_NAMES.marketplaceUrl];
      else process.env[PUBKY_RUNTIME_ENV_NAMES.marketplaceUrl] = previousMarketplaceUrl;
      resetRuntimeConfigForTests();
    }
  });
});
