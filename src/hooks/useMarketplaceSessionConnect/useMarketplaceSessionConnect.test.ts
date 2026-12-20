import { useEffect } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH_EPOCH_KEY, bumpAuthEpoch, readAuthEpoch } from '@/controllers/auth/auth-epoch';
import { CommerceController } from '@/controllers/commerce/commerce';
import type { MarketplaceSignerChoice } from '@/hooks/useMarketplaceApprovalSigner/useMarketplaceApprovalSigner';
import { marketplaceApprovalSigner } from '@/hooks/useMarketplaceApprovalSigner/useMarketplaceApprovalSigner';
import { HOST_IDENTITY_STORAGE_KEY } from '@/libs/auth/host-identity';
import { ValidationErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import { ErrorService } from '@/libs/error/error.types';
import { Logger } from '@/libs/logger/logger';
import { PASSPORT_CLOSED_GRACE_MS } from '@/libs/passport/passport-popup';
import { HOST_CLEANUP_EPOCH_STORAGE_KEY } from '@/libs/shop-session/cleanup';
import { beginMarketplaceBootstrapFlow } from '@/services/marketplace/marketplace-bootstrap-client';
import { beginMarketplaceGrantFlow, type MarketplaceGrantFlow } from '@/services/marketplace/marketplace-grant-client';
import { MarketplaceSessionService } from '@/services/marketplace/marketplace-session';
import { useAuthStore } from '@/stores/auth/auth.store';
import type { GrantSigner } from '@/stores/auth/auth.types';
import { AUTH_PERSIST_KEY } from '@/stores/persistedKeys';
import { asOpaque } from '@/test-utils/type-assertions';
import { navigatesWithinGesture } from '@/test-utils/user-gesture';
import { installRefusingWebLocks, installWebLocks, removeWebLocks } from '@/test-utils/web-locks';
import { MARKETPLACE_APPROVAL_FENCE_KEY, useMarketplaceSessionConnect } from './useMarketplaceSessionConnect';

const runtime = vi.hoisted(() => ({ grants: true, passport: true, grantSessions: false }));
const navigation = vi.hoisted(() => ({ navigateTop: vi.fn() }));
vi.mock('@/libs/navigation/navigate-top', () => ({ navigateTop: navigation.navigateTop }));
vi.mock('@/libs/runtime-config/runtime-config', async (original) => ({
  ...(await original<typeof import('@/libs/runtime-config/runtime-config')>()),
  getMarketplaceGrantFlowEnabled: () => runtime.grants,
  getMarketplaceGrantSessionEnabled: () => runtime.grantSessions,
  getPassportSignInEnabled: () => runtime.passport,
}));
vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: { writeMarketplaceSessionStore: vi.fn(), ensureMarketplaceSessionFromGrant: vi.fn() },
}));
vi.mock('@/services/marketplace/marketplace-bootstrap-client', () => ({ beginMarketplaceBootstrapFlow: vi.fn() }));
vi.mock('@/services/marketplace/marketplace-grant-client', () => ({ beginMarketplaceGrantFlow: vi.fn() }));
vi.mock('@/libs/logger/logger', () => ({ Logger: { error: vi.fn(), warn: vi.fn() } }));

const PUBKY = 'y'.repeat(52);
const OTHER_PUBKY = 'z'.repeat(52);
const CAPS = '/pub/pubky.app/marketplace-service/v1/:rw,/priv/pubky.app/:rw';
const URL = `pubkyauth://signin_grant?caps=${encodeURIComponent(CAPS)}`;
const SESSION = {
  pubky: PUBKY,
  capabilities: CAPS,
  expiresAt: '2099-01-01T00:00:00.000Z',
  issuedAt: '2026-10-13T00:00:00.000Z',
};

type Result = Awaited<ReturnType<MarketplaceGrantFlow['awaitResult']>>;
function pendingFlow() {
  let resolve!: (result: Result) => void;
  let reject!: (error: unknown) => void;
  const result = new Promise<Result>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  const flow: MarketplaceGrantFlow = {
    authorizationUrl: URL,
    awaitResult: vi.fn(() => result),
    stop: vi.fn(),
    cancel: vi.fn(async () => undefined),
  };
  return { flow, resolve, reject };
}
function signIn(signer: GrantSigner | null = 'ring', pubky = PUBKY, grantSessionRecordId: string | null = null) {
  useAuthStore.setState({
    currentUserPubky: pubky,
    grantSigner: signer,
    grantSessionRecordId,
    isLoggingOut: false,
    sessionOwner: signer === 'host' ? 'host' : 'shop',
    session: asOpaque({ grant: {}, info: { publicKey: { z32: () => pubky } } }),
  });
}
function popup() {
  const value = {
    closed: false,
    location: { replace: vi.fn() },
    focus: vi.fn(),
    postMessage: vi.fn(),
    close: vi.fn(() => {
      value.closed = true;
    }),
  };
  const open = vi.spyOn(window, 'open').mockReturnValue(asOpaque<Window>(value));
  return { value, open };
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  runtime.grants = true;
  runtime.passport = true;
  runtime.grantSessions = false;
  signIn();
  vi.spyOn(MarketplaceSessionService, 'getActiveSession').mockReturnValue(null);
  vi.spyOn(MarketplaceSessionService, 'establishClaimedGrantSession').mockReturnValue(asOpaque(SESSION));
  vi.spyOn(MarketplaceSessionService, 'revokeUninstalledSession').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  useAuthStore.setState({
    session: null,
    currentUserPubky: null,
    grantSigner: null,
    grantSessionRecordId: null,
    isLoggingOut: false,
    sessionOwner: null,
  });
});

describe('marketplace session from the sign-in grant', () => {
  beforeEach(() => {
    runtime.grantSessions = true;
  });

  it('connects without any approval when the sign-in grant mints the session', async () => {
    vi.mocked(CommerceController.ensureMarketplaceSessionFromGrant).mockResolvedValue(asOpaque(SESSION));
    const connected = vi.fn();
    const { result } = renderHook(() => useMarketplaceSessionConnect({ onConnected: connected }));
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('connected'));
    expect(CommerceController.ensureMarketplaceSessionFromGrant).toHaveBeenCalledWith({ retryAfterFailure: true });
    expect(connected).toHaveBeenCalledWith(SESSION);
    expect(result.current.authorizationUrl).toBe('');
    expect(beginMarketplaceBootstrapFlow).not.toHaveBeenCalled();
  });

  it('mints even where a signer choice or the approval flow is unavailable', async () => {
    runtime.grants = false;
    signIn('host');
    vi.mocked(CommerceController.ensureMarketplaceSessionFromGrant).mockResolvedValue(asOpaque(SESSION));
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('connected'));
  });

  it('falls back to the approval when the service refuses', async () => {
    vi.mocked(CommerceController.ensureMarketplaceSessionFromGrant).mockResolvedValue(null);
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValue(pendingFlow().flow);
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
    expect(beginMarketplaceBootstrapFlow).toHaveBeenCalledWith({ pubky: PUBKY });
    expect(result.current.authorizationUrl).toBe(URL);
  });

  it('falls back to the approval instead of hanging when the mint rejects', async () => {
    vi.mocked(CommerceController.ensureMarketplaceSessionFromGrant).mockRejectedValue(new Error('unexpected'));
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValue(pendingFlow().flow);
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
    expect(beginMarketplaceBootstrapFlow).toHaveBeenCalledWith({ pubky: PUBKY });
  });

  it('ignores a mint that settles after the account switched', async () => {
    let settle!: (value: unknown) => void;
    vi.mocked(CommerceController.ensureMarketplaceSessionFromGrant).mockReturnValue(
      asOpaque(new Promise((resolve) => (settle = resolve))),
    );
    const connected = vi.fn();
    const { result } = renderHook(() => useMarketplaceSessionConnect({ onConnected: connected }));
    act(() => result.current.start());
    expect(result.current.status).toBe('creating');
    act(() => signIn('ring', OTHER_PUBKY));
    await act(async () => settle(null));
    expect(connected).not.toHaveBeenCalled();
    expect(beginMarketplaceBootstrapFlow).not.toHaveBeenCalled();
  });

  it('keeps the approval flow when a marketplace session already exists', async () => {
    vi.mocked(MarketplaceSessionService.getActiveSession).mockReturnValue(asOpaque(SESSION));
    vi.mocked(beginMarketplaceGrantFlow).mockResolvedValue(pendingFlow().flow);
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
    expect(CommerceController.ensureMarketplaceSessionFromGrant).not.toHaveBeenCalled();
  });
});

describe('grant-only marketplace approval', () => {
  it.each([
    ['ring', 'Pubky Ring'],
    ['bitkit', 'Bitkit'],
  ] as const)('bootstraps %s with the recorded signer', async (signer, label) => {
    signIn(signer);
    const { flow } = pendingFlow();
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValue(flow);
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
    expect(result.current.approvalSigner).toBe(label);
    expect(result.current.authorizationUrl).toBe(URL);
    expect(beginMarketplaceBootstrapFlow).toHaveBeenCalledWith({ pubky: PUBKY });
    expect(result.current.requestsFullGrant).toBe(false);
  });

  it.each(['local-key', 'host', null] as const)('requires an explicit signer for %s sessions', (signer) => {
    signIn(signer);
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => result.current.start());
    expect(result.current.requiresSignerChoice).toBe(true);
    expect(result.current.approvalSigner).toBe('your signer');
    expect(beginMarketplaceBootstrapFlow).not.toHaveBeenCalled();
  });

  it('starts a sign-in QR scanned by an unidentified app on Pubky Ring without asking which signer', async () => {
    signIn('unknown');
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValue(pendingFlow().flow);
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
    expect(result.current.requiresSignerChoice).toBe(false);
    expect(result.current.approvalSigner).toBe('Pubky Ring');
    expect(beginMarketplaceBootstrapFlow).toHaveBeenCalledWith({ pubky: PUBKY });
  });

  it('uses the explicit signer on a hosted grant', async () => {
    signIn('host');
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValue(pendingFlow().flow);
    const { result } = renderHook(() => useMarketplaceSessionConnect({ signer: 'ring' }));
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
    expect(result.current.approvalSigner).toBe('Pubky Ring');
  });

  it('fails closed when grant bootstrap is disabled', () => {
    runtime.grants = false;
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => result.current.start());
    expect(result.current.status).toBe('error');
    expect(result.current.errorMessage).toContain('unavailable on this deployment');
    expect(beginMarketplaceBootstrapFlow).not.toHaveBeenCalled();
    expect(beginMarketplaceGrantFlow).not.toHaveBeenCalled();
  });

  it('refuses legacy cookie-only sessions', () => {
    useAuthStore.setState({ session: asOpaque({ info: { publicKey: { z32: () => PUBKY } } }) });
    const { result } = renderHook(() => useMarketplaceSessionConnect({ signer: 'ring' }));
    act(() => result.current.start());
    expect(result.current.errorMessage).toContain('Sign in again');
    expect(beginMarketplaceBootstrapFlow).not.toHaveBeenCalled();
  });

  it('connects a verified result only for the initiating identity', async () => {
    const { flow, resolve } = pendingFlow();
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValue(flow);
    const connected = vi.fn();
    const { result } = renderHook(() => useMarketplaceSessionConnect({ onConnected: connected }));
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
    resolve({
      status: 'connected',
      token: 'service-bearer',
      pubky: PUBKY,
      capabilities: CAPS,
      expires_at: SESSION.expiresAt,
    });
    await waitFor(() => expect(result.current.status).toBe('connected'));
    expect(CommerceController.writeMarketplaceSessionStore).toHaveBeenCalledWith(SESSION);
    expect(connected).toHaveBeenCalledWith(SESSION);
  });

  it('rejects another signer identity', async () => {
    const { flow, resolve } = pendingFlow();
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValue(flow);
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
    resolve({
      status: 'connected',
      token: 'service-bearer',
      pubky: OTHER_PUBKY,
      capabilities: CAPS,
      expires_at: SESSION.expiresAt,
    });
    await waitFor(() => expect(result.current.status).toBe('mismatch'));
    expect(MarketplaceSessionService.establishClaimedGrantSession).not.toHaveBeenCalled();
  });

  it('drops a late approval when the account switches', async () => {
    const { flow, resolve } = pendingFlow();
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValue(flow);
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
    act(() => signIn('ring', OTHER_PUBKY));
    resolve({
      status: 'connected',
      token: 'service-bearer',
      pubky: PUBKY,
      capabilities: CAPS,
      expires_at: SESSION.expiresAt,
    });
    await act(async () => undefined);
    expect(flow.cancel).toHaveBeenCalled();
    expect(CommerceController.writeMarketplaceSessionStore).not.toHaveBeenCalled();
  });

  it('cancels a flow that finishes creating after the dialog closes', async () => {
    const { flow } = pendingFlow();
    let created!: (flow: MarketplaceGrantFlow) => void;
    vi.mocked(beginMarketplaceBootstrapFlow).mockReturnValue(
      new Promise((resolve) => {
        created = resolve;
      }),
    );
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => result.current.start());
    await waitFor(() => expect(beginMarketplaceBootstrapFlow).toHaveBeenCalledOnce());
    act(() => result.current.cancel());
    await act(async () => created(flow));
    expect(flow.cancel).toHaveBeenCalled();
    expect(result.current.authorizationUrl).toBe('');
  });

  it('creates no flow when the dialog closes before creation starts', async () => {
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValue(pendingFlow().flow);
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => {
      result.current.start();
      result.current.cancel();
    });
    await act(async () => undefined);
    expect(beginMarketplaceBootstrapFlow).not.toHaveBeenCalled();
  });

  it('creates a restarted flow only after the previous flow is cancelled, so its cookie survives', async () => {
    const first = pendingFlow().flow;
    let cancelled!: () => void;
    vi.mocked(first.cancel).mockReturnValue(
      new Promise((resolve) => {
        cancelled = resolve;
      }),
    );
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValueOnce(first).mockResolvedValueOnce(pendingFlow().flow);
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));

    act(() => result.current.start());
    await act(async () => undefined);
    expect(first.cancel).toHaveBeenCalledOnce();
    expect(beginMarketplaceBootstrapFlow).toHaveBeenCalledOnce();

    await act(async () => cancelled());
    await waitFor(() => expect(beginMarketplaceBootstrapFlow).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
  });

  it('creates a restarted flow only after a still-creating flow is created and cancelled', async () => {
    const first = pendingFlow().flow;
    let created!: (flow: MarketplaceGrantFlow) => void;
    vi.mocked(beginMarketplaceBootstrapFlow)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          created = resolve;
        }),
      )
      .mockResolvedValueOnce(pendingFlow().flow);
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => result.current.start());
    await waitFor(() => expect(beginMarketplaceBootstrapFlow).toHaveBeenCalledOnce());

    act(() => result.current.start());
    await act(async () => undefined);
    expect(beginMarketplaceBootstrapFlow).toHaveBeenCalledOnce();

    await act(async () => created(first));
    expect(first.cancel).toHaveBeenCalledOnce();
    await waitFor(() => expect(beginMarketplaceBootstrapFlow).toHaveBeenCalledTimes(2));
    expect(vi.mocked(first.cancel).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(beginMarketplaceBootstrapFlow).mock.invocationCallOrder[1],
    );
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
  });

  it('opens the prepared grant in the top window within the phone tap gesture', async () => {
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValue(pendingFlow().flow);
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));

    expect(navigatesWithinGesture(navigation.navigateTop, URL, () => result.current.openInRing())).toBe(true);
  });

  describe('Bitkit on iOS', () => {
    const BITKIT_IOS_URL = `bitkit://pubky-auth/signin?caps=${encodeURIComponent(CAPS)}`;
    const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15';
    const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15';
    const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/140.0 Mobile';

    async function awaitingWith(
      userAgent: string,
      maxTouchPoints: number,
      options: { signer?: MarketplaceSignerChoice } = {},
    ) {
      vi.stubGlobal('navigator', { userAgent, maxTouchPoints });
      vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValue(pendingFlow().flow);
      const { result } = renderHook(() => useMarketplaceSessionConnect(options));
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
      signIn('bitkit');
      const result = await awaitingWith(userAgent, touch);

      expect(navigatesWithinGesture(navigation.navigateTop, BITKIT_IOS_URL, () => result.current.openInRing())).toBe(
        true,
      );
      expect(result.current.authorizationUrl).toBe(URL);
    });

    it('follows the Bitkit choice from the signer toggle', async () => {
      signIn('ring');
      const result = await awaitingWith(IPHONE, 5, { signer: 'bitkit' });

      act(() => result.current.openInRing());
      expect(navigation.navigateTop).toHaveBeenCalledWith(BITKIT_IOS_URL);
    });

    it.each([
      ['Android', ANDROID, 5],
      ['desktop Mac', MAC, 0],
    ])('keeps the pubkyauth:// link on %s', async (_, userAgent, touch) => {
      signIn('bitkit');
      const result = await awaitingWith(userAgent, touch);

      act(() => result.current.openInRing());
      expect(navigation.navigateTop).toHaveBeenCalledWith(URL);
    });

    it('keeps the Pubky Ring link on iPhone', async () => {
      signIn('ring');
      const result = await awaitingWith(IPHONE, 5);

      act(() => result.current.openInRing());
      expect(navigation.navigateTop).toHaveBeenCalledWith(URL);
    });
  });

  it('does not commit an approval that arrives after the dialog unmounts', async () => {
    const { flow, resolve } = pendingFlow();
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValue(flow);
    const connected = vi.fn();
    const { result, unmount } = renderHook(() => useMarketplaceSessionConnect({ onConnected: connected }));
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
    unmount();
    await act(async () => {
      resolve({
        status: 'connected',
        token: 'late-token',
        pubky: PUBKY,
        capabilities: CAPS,
        expires_at: SESSION.expiresAt,
      });
    });

    expect(flow.cancel).toHaveBeenCalledOnce();
    expect(MarketplaceSessionService.establishClaimedGrantSession).not.toHaveBeenCalled();
    expect(CommerceController.writeMarketplaceSessionStore).not.toHaveBeenCalled();
    expect(connected).not.toHaveBeenCalled();
  });

  it('retries an expired approval with a fresh flow and cannot accept the old result', async () => {
    const first = pendingFlow();
    const second = pendingFlow();
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValueOnce(first.flow).mockResolvedValueOnce(second.flow);
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
    first.resolve({ status: 'expired' });
    await waitFor(() => expect(result.current.status).toBe('expired'));
    expect(result.current.authorizationUrl).toBe('');

    act(() => result.current.start());
    await waitFor(() => expect(second.flow.awaitResult).toHaveBeenCalledOnce());
    expect(beginMarketplaceBootstrapFlow).toHaveBeenCalledTimes(2);
    expect(MarketplaceSessionService.establishClaimedGrantSession).not.toHaveBeenCalled();
  });

  it('reconnects through a grant and bootstraps if the BFF pairing expired', async () => {
    vi.mocked(MarketplaceSessionService.getActiveSession).mockReturnValue(asOpaque(SESSION));
    vi.mocked(beginMarketplaceGrantFlow).mockRejectedValue(new Error('shop_session_missing'));
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValue(pendingFlow().flow);
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
    expect(beginMarketplaceGrantFlow).toHaveBeenCalledOnce();
    expect(beginMarketplaceBootstrapFlow).toHaveBeenCalledWith({ pubky: PUBKY });
  });

  it('reports an expired homeserver session instead of starting an AuthToken flow', async () => {
    vi.mocked(beginMarketplaceBootstrapFlow).mockRejectedValue(new Error('shop_session_expired'));
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.errorMessage).toBe('Your Shop session ended. Sign in again.');
  });

  it.each(['passport', 'host'] as const)(
    'opens Passport synchronously for a %s session only after a click',
    async (signer) => {
      signIn(signer);
      const { flow, resolve } = pendingFlow();
      vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValue(flow);
      const { open, value } = popup();
      const choice: MarketplaceSignerChoice = 'passport';
      const { result } = renderHook(() => useMarketplaceSessionConnect({ signer: choice }));
      act(() => result.current.start());
      expect(open).not.toHaveBeenCalled();
      expect(beginMarketplaceBootstrapFlow).not.toHaveBeenCalled();
      act(() => result.current.startPassport());
      expect(open).toHaveBeenCalledOnce();
      await waitFor(() => expect(value.location.replace).toHaveBeenCalled());
      resolve({ status: 'cancelled' });
      await waitFor(() => expect(result.current.status).toBe('cancelled'));
    },
  );

  it('a blocked popup never creates a service flow', async () => {
    signIn('passport');
    vi.spyOn(window, 'open').mockReturnValue(null);
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => result.current.start());
    act(() => result.current.startPassport());
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.errorMessage).toContain('blocked');
    expect(beginMarketplaceBootstrapFlow).not.toHaveBeenCalled();
  });

  it('keeps recorded signer names when Passport is disabled', () => {
    runtime.passport = false;
    expect(marketplaceApprovalSigner('passport')).toBe('Pubky Passport');
    expect(marketplaceApprovalSigner('ring')).toBe('Pubky Ring');
    expect(marketplaceApprovalSigner('unknown')).toBe('Pubky Ring');
  });
});

it('offers another signer when Passport is disabled for a Passport-created session', () => {
  signIn('passport');
  runtime.passport = false;
  const { result } = renderHook(() => useMarketplaceSessionConnect());
  act(() => result.current.start());
  expect(result.current.requiresSignerChoice).toBe(true);
  expect(result.current.requestsPassport).toBe(false);
  expect(beginMarketplaceBootstrapFlow).not.toHaveBeenCalled();
});

it('changes the start callback when restored authority arrives so an open dialog restarts', async () => {
  useAuthStore.setState({ session: null });
  vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValue(pendingFlow().flow);
  const { result } = renderHook(() => useMarketplaceSessionConnect());
  const beforeRestore = result.current.start;
  act(() => result.current.start());
  expect(result.current.requiresSignIn).toBe(true);
  act(() => signIn());
  expect(result.current.start).not.toBe(beforeRestore);
  expect(result.current.requiresSignIn).toBe(false);
  act(() => result.current.start());
  await waitFor(() => expect(result.current.status).toBe('awaiting'));
});

it('restarts an already open approval when restore supplies the session', async () => {
  useAuthStore.setState({ session: null });
  vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValue(pendingFlow().flow);
  const { result } = renderHook(() => {
    const session = useMarketplaceSessionConnect();
    const { start, requiresSignIn } = session;
    useEffect(() => {
      if (!requiresSignIn) start();
    }, [start, requiresSignIn]);
    return session;
  });
  expect(beginMarketplaceBootstrapFlow).not.toHaveBeenCalled();
  act(() => signIn());
  await waitFor(() => expect(result.current.status).toBe('awaiting'));
  expect(result.current.authorizationUrl).toBe(URL);
});

describe('session_id threading and durable cross-tab approval fencing', () => {
  const SESSION_ID_1 = '11111111-1111-4111-8111-111111111111';
  const SESSION_ID_2 = '22222222-2222-4222-8222-222222222222';

  function writePersistedAuth(pubky: string | null, grantSessionRecordId: string | null = null): void {
    window.localStorage.setItem(
      AUTH_PERSIST_KEY,
      JSON.stringify({
        state: {
          currentUserPubky: pubky,
          sessionExport: null,
          grantSessionRecordId,
          grantSigner: 'ring',
          hasProfile: true,
          hasHydrated: false,
        },
        version: 0,
      }),
    );
  }

  it('threads session_id into establishClaimedGrantSession on approval completion', async () => {
    const { flow, resolve } = pendingFlow();
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValue(flow);
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));

    resolve({
      status: 'connected',
      token: 'service-bearer',
      session_id: SESSION_ID_1,
      pubky: PUBKY,
      capabilities: CAPS,
      expires_at: SESSION.expiresAt,
    });
    await waitFor(() => expect(result.current.status).toBe('connected'));

    expect(MarketplaceSessionService.establishClaimedGrantSession).toHaveBeenCalledWith(
      {
        token: 'service-bearer',
        sessionId: SESSION_ID_1,
        pubky: PUBKY,
        capabilities: CAPS,
        expiresAt: SESSION.expiresAt,
      },
      PUBKY,
    );
    expect(window.localStorage.getItem(MARKETPLACE_APPROVAL_FENCE_KEY)).toBeNull();
  });

  it('discards and revokes a late approval when another tab bumps AUTH_EPOCH_KEY (cross-tab sign-out)', async () => {
    const { flow, resolve } = pendingFlow();
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValue(flow);
    const connected = vi.fn();
    const { result } = renderHook(() => useMarketplaceSessionConnect({ onConnected: connected }));
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));

    // Another tab signs out without yet updating this tab's in-memory Zustand store.
    bumpAuthEpoch();

    resolve({
      status: 'connected',
      token: 'late-signed-out-bearer',
      session_id: SESSION_ID_1,
      pubky: PUBKY,
      capabilities: CAPS,
      expires_at: SESSION.expiresAt,
    });
    await waitFor(() => expect(result.current.status).toBe('idle'));

    expect(MarketplaceSessionService.establishClaimedGrantSession).not.toHaveBeenCalled();
    expect(CommerceController.writeMarketplaceSessionStore).not.toHaveBeenCalled();
    expect(connected).not.toHaveBeenCalled();
    expect(MarketplaceSessionService.revokeUninstalledSession).toHaveBeenCalledWith({
      token: 'late-signed-out-bearer',
      sessionId: SESSION_ID_1,
      expiresAt: SESSION.expiresAt,
    });
  });

  it('discards and revokes a late approval when another tab switches AUTH_PERSIST_KEY to another account', async () => {
    const { flow, resolve } = pendingFlow();
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValue(flow);
    const connected = vi.fn();
    const { result } = renderHook(() => useMarketplaceSessionConnect({ onConnected: connected }));
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));

    // Another tab persists Account B while this tab still holds Account A in memory.
    writePersistedAuth(OTHER_PUBKY, 'record-b');

    resolve({
      status: 'connected',
      token: 'account-a-stale-bearer',
      session_id: SESSION_ID_1,
      pubky: PUBKY,
      capabilities: CAPS,
      expires_at: SESSION.expiresAt,
    });
    await waitFor(() => expect(result.current.status).toBe('idle'));

    expect(MarketplaceSessionService.establishClaimedGrantSession).not.toHaveBeenCalled();
    expect(CommerceController.writeMarketplaceSessionStore).not.toHaveBeenCalled();
    expect(connected).not.toHaveBeenCalled();
    expect(MarketplaceSessionService.revokeUninstalledSession).toHaveBeenCalledWith({
      token: 'account-a-stale-bearer',
      sessionId: SESSION_ID_1,
      expiresAt: SESSION.expiresAt,
    });
  });

  it('refuses to start a new approval when AUTH_PERSIST_KEY already belongs to another account', () => {
    writePersistedAuth(OTHER_PUBKY, 'record-b');
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => result.current.start());

    expect(result.current.status).toBe('error');
    expect(result.current.errorMessage).toContain('Sign in again');
    expect(beginMarketplaceBootstrapFlow).not.toHaveBeenCalled();
  });

  it('discards and revokes a late approval when another tab rotates the same account grant record id', async () => {
    signIn('ring', PUBKY, 'record-1');
    const { flow, resolve } = pendingFlow();
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValue(flow);
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));

    writePersistedAuth(PUBKY, 'record-2');

    resolve({
      status: 'connected',
      token: 'stale-record-1-bearer',
      session_id: SESSION_ID_1,
      pubky: PUBKY,
      capabilities: CAPS,
      expires_at: SESSION.expiresAt,
    });
    await waitFor(() => expect(result.current.status).toBe('idle'));

    expect(MarketplaceSessionService.establishClaimedGrantSession).not.toHaveBeenCalled();
    expect(MarketplaceSessionService.revokeUninstalledSession).toHaveBeenCalledWith({
      token: 'stale-record-1-bearer',
      sessionId: SESSION_ID_1,
      expiresAt: SESSION.expiresAt,
    });
  });

  it('fences concurrent same-account tabs so an earlier tab cannot overwrite a newer tab’s approval session', async () => {
    const tab1Flow = pendingFlow();
    const tab2Flow = pendingFlow();
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValueOnce(tab1Flow.flow).mockResolvedValueOnce(tab2Flow.flow);

    const tab1Connected = vi.fn();
    const tab2Connected = vi.fn();
    const tab1 = renderHook(() => useMarketplaceSessionConnect({ onConnected: tab1Connected }));
    const tab2 = renderHook(() => useMarketplaceSessionConnect({ onConnected: tab2Connected }));

    act(() => tab1.result.current.start());
    await waitFor(() => expect(tab1.result.current.status).toBe('awaiting'));

    // Tab 2 starts a newer approval for the same account, claiming the durable cross-tab fence.
    act(() => tab2.result.current.start());
    await waitFor(() => expect(tab2.result.current.status).toBe('awaiting'));
    const tab2Fence = window.localStorage.getItem(MARKETPLACE_APPROVAL_FENCE_KEY);
    expect(tab2Fence).not.toBeNull();

    // Tab 1's superseded approval arrives first: must be discarded and revoked, leaving Tab 2's fence intact.
    tab1Flow.resolve({
      status: 'connected',
      token: 'tab-1-superseded-bearer',
      session_id: SESSION_ID_1,
      pubky: PUBKY,
      capabilities: CAPS,
      expires_at: SESSION.expiresAt,
    });
    await waitFor(() => expect(tab1.result.current.status).toBe('superseded'));
    expect(tab1Connected).not.toHaveBeenCalled();
    expect(MarketplaceSessionService.establishClaimedGrantSession).not.toHaveBeenCalled();
    expect(MarketplaceSessionService.revokeUninstalledSession).toHaveBeenCalledWith({
      token: 'tab-1-superseded-bearer',
      sessionId: SESSION_ID_1,
      expiresAt: SESSION.expiresAt,
    });
    expect(window.localStorage.getItem(MARKETPLACE_APPROVAL_FENCE_KEY)).toBe(tab2Fence);

    // Tab 2's winning approval completes cleanly.
    tab2Flow.resolve({
      status: 'connected',
      token: 'tab-2-winning-bearer',
      session_id: SESSION_ID_2,
      pubky: PUBKY,
      capabilities: CAPS,
      expires_at: SESSION.expiresAt,
    });
    await waitFor(() => expect(tab2.result.current.status).toBe('connected'));
    expect(MarketplaceSessionService.establishClaimedGrantSession).toHaveBeenCalledExactlyOnceWith(
      {
        token: 'tab-2-winning-bearer',
        sessionId: SESSION_ID_2,
        pubky: PUBKY,
        capabilities: CAPS,
        expiresAt: SESSION.expiresAt,
      },
      PUBKY,
    );
    expect(tab2Connected).toHaveBeenCalledWith(SESSION);
    expect(window.localStorage.getItem(MARKETPLACE_APPROVAL_FENCE_KEY)).toBeNull();
  });

  it('stops an awaiting tab locally on cross-tab fence takeover, reports superseded, and recovers on explicit retry (P1-2)', async () => {
    const first = pendingFlow();
    const retryFlow = pendingFlow();
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValueOnce(first.flow).mockResolvedValueOnce(retryFlow.flow);
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));

    const winnerFence = JSON.stringify({ token: 'other-tab-fence', pubky: PUBKY, authEpoch: 0 });
    window.localStorage.setItem(MARKETPLACE_APPROVAL_FENCE_KEY, winnerFence);
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: MARKETPLACE_APPROVAL_FENCE_KEY, newValue: winnerFence }));
    });

    await waitFor(() => expect(result.current.status).toBe('superseded'));
    expect(first.flow.stop).toHaveBeenCalledOnce();
    expect(first.flow.cancel).not.toHaveBeenCalled();
    expect(result.current.authorizationUrl).toBe('');
    expect(window.localStorage.getItem(MARKETPLACE_APPROVAL_FENCE_KEY)).toBe(winnerFence);

    // Explicit retry starts a fresh approval flow and reclaims the fence cleanly.
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
    expect(result.current.authorizationUrl).toBe(URL);
    expect(window.localStorage.getItem(MARKETPLACE_APPROVAL_FENCE_KEY)).not.toBe(winnerFence);
  });

  it('keeps retry available (status superseded, local-only stop) when another tab takes over and cancels before queued storage events arrive', async () => {
    signIn('bitkit');
    const first = pendingFlow();
    const retryFlow = pendingFlow();
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValueOnce(first.flow).mockResolvedValueOnce(retryFlow.flow);
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));

    const tabAFence = window.localStorage.getItem(MARKETPLACE_APPROVAL_FENCE_KEY);
    expect(tabAFence).not.toBeNull();

    // While Tab A is suspended, Tab B takes the fence and cancels, removing the fence before Tab A wakes.
    const tabBFence = JSON.stringify({ token: 'tab-b-cancelled-fence', pubky: PUBKY, authEpoch: 0 });
    window.localStorage.setItem(MARKETPLACE_APPROVAL_FENCE_KEY, tabBFence);
    window.localStorage.removeItem(MARKETPLACE_APPROVAL_FENCE_KEY);
    expect(window.localStorage.getItem(MARKETPLACE_APPROVAL_FENCE_KEY)).toBeNull();

    // Tab A wakes and receives the queued storage events in order after the fence is already gone.
    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: MARKETPLACE_APPROVAL_FENCE_KEY,
          oldValue: tabAFence,
          newValue: tabBFence,
        }),
      );
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: MARKETPLACE_APPROVAL_FENCE_KEY,
          oldValue: tabBFence,
          newValue: null,
        }),
      );
    });

    await waitFor(() => expect(result.current.status).toBe('superseded'));
    expect(first.flow.stop).toHaveBeenCalledOnce();
    expect(first.flow.cancel).not.toHaveBeenCalled();
    expect(result.current.authorizationUrl).toBe('');

    // Explicit retry starts a fresh flow for the same signer without closing the dialog.
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
    expect(result.current.authorizationUrl).toBe(URL);
    expect(window.localStorage.getItem(MARKETPLACE_APPROVAL_FENCE_KEY)).not.toBeNull();
  });

  it('transitions an awaiting Passport flow to superseded with local-only stop when another tab takes over and cancels before storage events arrive', async () => {
    signIn('passport');
    const first = pendingFlow();
    const retry = pendingFlow();
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValueOnce(first.flow).mockResolvedValueOnce(retry.flow);
    const firstPopup = {
      closed: false,
      location: { replace: vi.fn() },
      focus: vi.fn(),
      postMessage: vi.fn(),
      close: vi.fn(() => {
        firstPopup.closed = true;
      }),
    };
    const secondPopup = {
      closed: false,
      location: { replace: vi.fn() },
      focus: vi.fn(),
      postMessage: vi.fn(),
      close: vi.fn(() => {
        secondPopup.closed = true;
      }),
    };
    vi.spyOn(window, 'open')
      .mockReturnValueOnce(asOpaque<Window>(firstPopup))
      .mockReturnValueOnce(asOpaque<Window>(secondPopup));
    const { result } = renderHook(() => useMarketplaceSessionConnect({ signer: 'passport' }));

    act(() => result.current.start());
    act(() => result.current.startPassport());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));

    const tabBFence = JSON.stringify({ token: 'tab-b-passport-cancelled', pubky: PUBKY, authEpoch: 0 });
    window.localStorage.setItem(MARKETPLACE_APPROVAL_FENCE_KEY, tabBFence);
    window.localStorage.removeItem(MARKETPLACE_APPROVAL_FENCE_KEY);

    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', { key: MARKETPLACE_APPROVAL_FENCE_KEY, oldValue: tabBFence, newValue: null }),
      );
    });

    await waitFor(() => expect(result.current.status).toBe('superseded'));
    expect(firstPopup.close).toHaveBeenCalled();
    expect(first.flow.stop).toHaveBeenCalledOnce();
    expect(first.flow.cancel).not.toHaveBeenCalled();

    // Single-click retry re-arms and opens a fresh Passport popup without hitting busy.
    act(() => {
      result.current.start();
      result.current.startPassport();
    });
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
    expect(window.localStorage.getItem(MARKETPLACE_APPROVAL_FENCE_KEY)).not.toBeNull();
  });

  it('stops a still-creating flow locally without remote cancel when superseded after the other tab already cancelled', async () => {
    const { flow } = pendingFlow();
    let resolveBegin!: (value: MarketplaceGrantFlow) => void;
    vi.mocked(beginMarketplaceBootstrapFlow).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveBegin = resolve;
      }),
    );
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => result.current.start());
    await waitFor(() => expect(beginMarketplaceBootstrapFlow).toHaveBeenCalledOnce());

    const tabBFence = JSON.stringify({ token: 'tab-b-begin-cancelled', pubky: PUBKY, authEpoch: 0 });
    window.localStorage.setItem(MARKETPLACE_APPROVAL_FENCE_KEY, tabBFence);
    window.localStorage.removeItem(MARKETPLACE_APPROVAL_FENCE_KEY);

    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', { key: MARKETPLACE_APPROVAL_FENCE_KEY, oldValue: tabBFence, newValue: null }),
      );
    });
    await waitFor(() => expect(result.current.status).toBe('superseded'));

    await act(async () => resolveBegin(flow));
    expect(flow.stop).toHaveBeenCalledOnce();
    expect(flow.cancel).not.toHaveBeenCalled();
    expect(result.current.status).toBe('superseded');
  });

  it('keeps clean idle reset on sign-out or account switch even if the fence was removed, and preserves connected on adopted sessions', async () => {
    // Subcase 1: cross-tab sign-out removes the fence and bumps AUTH_EPOCH_KEY -> resets to idle (not superseded).
    const signOutFlow = pendingFlow();
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValueOnce(signOutFlow.flow);
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));

    bumpAuthEpoch();
    window.localStorage.removeItem(MARKETPLACE_APPROVAL_FENCE_KEY);
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: MARKETPLACE_APPROVAL_FENCE_KEY, newValue: null }));
    });
    await waitFor(() => expect(result.current.status).toBe('idle'));

    // Subcase 2: cross-tab account switch removes the fence and updates AUTH_PERSIST_KEY -> resets to idle.
    const switchFlow = pendingFlow();
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValueOnce(switchFlow.flow);
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));

    writePersistedAuth(OTHER_PUBKY, 'record-b');
    window.localStorage.removeItem(MARKETPLACE_APPROVAL_FENCE_KEY);
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: MARKETPLACE_APPROVAL_FENCE_KEY, newValue: null }));
    });
    await waitFor(() => expect(result.current.status).toBe('idle'));

    // Subcase 3: adopting a valid session from a sibling tab stays connected across fence storage events.
    window.localStorage.clear();
    runtime.grantSessions = true;
    let resolveAdopt!: (value: unknown) => void;
    vi.mocked(CommerceController.ensureMarketplaceSessionFromGrant).mockReturnValueOnce(
      asOpaque(
        new Promise((resolve) => {
          resolveAdopt = resolve;
        }),
      ),
    );
    act(() => result.current.start());
    expect(result.current.status).toBe('creating');
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: MARKETPLACE_APPROVAL_FENCE_KEY, newValue: null }));
    });
    await act(async () => resolveAdopt(SESSION));
    await waitFor(() => expect(result.current.status).toBe('connected'));
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: MARKETPLACE_APPROVAL_FENCE_KEY, newValue: null }));
    });
    expect(result.current.status).toBe('connected');
  });

  it('transitions an awaiting Passport flow to superseded on cross-tab takeover and recovers on explicit retry', async () => {
    signIn('passport');
    const first = pendingFlow();
    const retry = pendingFlow();
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValueOnce(first.flow).mockResolvedValueOnce(retry.flow);
    const firstPopup = {
      closed: false,
      location: { replace: vi.fn() },
      focus: vi.fn(),
      postMessage: vi.fn(),
      close: vi.fn(() => {
        firstPopup.closed = true;
      }),
    };
    const secondPopup = {
      closed: false,
      location: { replace: vi.fn() },
      focus: vi.fn(),
      postMessage: vi.fn(),
      close: vi.fn(() => {
        secondPopup.closed = true;
      }),
    };
    vi.spyOn(window, 'open')
      .mockReturnValueOnce(asOpaque<Window>(firstPopup))
      .mockReturnValueOnce(asOpaque<Window>(secondPopup));
    const { result } = renderHook(() => useMarketplaceSessionConnect({ signer: 'passport' }));

    act(() => result.current.start());
    act(() => result.current.startPassport());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));

    const winnerFence = JSON.stringify({ token: 'other-tab-passport-fence', pubky: PUBKY, authEpoch: 0 });
    window.localStorage.setItem(MARKETPLACE_APPROVAL_FENCE_KEY, winnerFence);
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: MARKETPLACE_APPROVAL_FENCE_KEY, newValue: winnerFence }));
    });

    await waitFor(() => expect(result.current.status).toBe('superseded'));
    expect(firstPopup.close).toHaveBeenCalled();
    expect(first.flow.stop).toHaveBeenCalledOnce();
    expect(first.flow.cancel).not.toHaveBeenCalled();

    // Re-arming and reopening Passport from a single retry click starts a fresh flow and reclaims the fence.
    act(() => {
      result.current.start();
      result.current.startPassport();
    });
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
    expect(window.localStorage.getItem(MARKETPLACE_APPROVAL_FENCE_KEY)).not.toBe(winnerFence);
  });

  it('stops a flow that finishes begin() after losing the cross-tab fence without calling remote cancel (P1-2)', async () => {
    const { flow } = pendingFlow();
    let resolveBegin!: (value: MarketplaceGrantFlow) => void;
    vi.mocked(beginMarketplaceBootstrapFlow).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveBegin = resolve;
      }),
    );
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => result.current.start());
    await waitFor(() => expect(beginMarketplaceBootstrapFlow).toHaveBeenCalledOnce());

    const winnerFence = JSON.stringify({ token: 'tab-2-fence', pubky: PUBKY, authEpoch: 0 });
    window.localStorage.setItem(MARKETPLACE_APPROVAL_FENCE_KEY, winnerFence);

    await act(async () => resolveBegin(flow));
    await waitFor(() => expect(result.current.status).toBe('superseded'));
    expect(flow.stop).toHaveBeenCalledOnce();
    expect(flow.cancel).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(MARKETPLACE_APPROVAL_FENCE_KEY)).toBe(winnerFence);
  });

  it('cancels an awaiting tab immediately when a cross-tab AUTH_EPOCH_KEY sign-out storage event arrives', async () => {
    const { flow } = pendingFlow();
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValue(flow);
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));

    const nextEpoch = bumpAuthEpoch();
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: AUTH_EPOCH_KEY, newValue: String(nextEpoch) }));
    });

    await waitFor(() => expect(result.current.status).toBe('idle'));
    expect(flow.cancel).toHaveBeenCalledOnce();
    expect(result.current.authorizationUrl).toBe('');
    expect(window.localStorage.getItem(MARKETPLACE_APPROVAL_FENCE_KEY)).toBeNull();
  });

  it('revokes discarded claimed sessions on identity mismatch and validation refusal', async () => {
    const mismatchFlow = pendingFlow();
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValueOnce(mismatchFlow.flow);
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));

    mismatchFlow.resolve({
      status: 'connected',
      token: 'wrong-pubky-bearer',
      session_id: SESSION_ID_1,
      pubky: OTHER_PUBKY,
      capabilities: CAPS,
      expires_at: SESSION.expiresAt,
    });
    await waitFor(() => expect(result.current.status).toBe('mismatch'));
    expect(MarketplaceSessionService.revokeUninstalledSession).toHaveBeenCalledWith({
      token: 'wrong-pubky-bearer',
      sessionId: SESSION_ID_1,
      expiresAt: SESSION.expiresAt,
    });

    vi.mocked(MarketplaceSessionService.revokeUninstalledSession).mockClear();
    const refusedFlow = pendingFlow();
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValueOnce(refusedFlow.flow);
    vi.mocked(MarketplaceSessionService.establishClaimedGrantSession).mockImplementationOnce(() => {
      throw Err.validation(ValidationErrorCode.INVALID_INPUT, 'Narrower grant rejected', {
        service: ErrorService.Marketplace,
        operation: 'establishClaimedGrantSession',
      });
    });
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));
    refusedFlow.resolve({
      status: 'connected',
      token: 'narrower-bearer',
      session_id: SESSION_ID_2,
      pubky: PUBKY,
      capabilities: CAPS,
      expires_at: SESSION.expiresAt,
    });
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(MarketplaceSessionService.revokeUninstalledSession).toHaveBeenCalledWith({
      token: 'narrower-bearer',
      sessionId: SESSION_ID_2,
      expiresAt: SESSION.expiresAt,
    });
  });

  it('refuses to open an armed Passport popup after another tab switches accounts', () => {
    signIn('passport', PUBKY, 'record-1');
    const { open } = popup();
    const { result } = renderHook(() => useMarketplaceSessionConnect({ signer: 'passport' }));
    act(() => result.current.start());
    writePersistedAuth(OTHER_PUBKY, 'record-b');

    act(() => result.current.startPassport());

    expect(open).not.toHaveBeenCalled();
    expect(beginMarketplaceBootstrapFlow).not.toHaveBeenCalled();
  });

  it('surfaces status error instead of swallowing incomplete payloads or non-validation install throws (P1-4)', async () => {
    // Case 1: incomplete connected payload (missing expires_at) with working localStorage.
    const incomplete = pendingFlow();
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValueOnce(incomplete.flow);
    const { result } = renderHook(() => useMarketplaceSessionConnect());
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));

    incomplete.resolve({
      status: 'connected',
      token: 'incomplete-bearer',
      session_id: SESSION_ID_1,
      pubky: PUBKY,
      capabilities: CAPS,
    });
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.errorMessage).not.toBeNull();
    expect(window.localStorage.getItem(MARKETPLACE_APPROVAL_FENCE_KEY)).toBeNull();
    expect(MarketplaceSessionService.revokeUninstalledSession).toHaveBeenCalledWith({
      token: 'incomplete-bearer',
      sessionId: SESSION_ID_1,
      expiresAt: undefined,
    });

    // Case 2: non-validation error from establishClaimedGrantSession (e.g. ZodError/unexpected Error).
    vi.mocked(Logger.error).mockClear();
    vi.mocked(MarketplaceSessionService.revokeUninstalledSession).mockClear();
    const badInstall = pendingFlow();
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValueOnce(badInstall.flow);
    vi.mocked(MarketplaceSessionService.establishClaimedGrantSession).mockImplementationOnce(() => {
      throw new Error('unexpected_wire_format');
    });
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));

    badInstall.resolve({
      status: 'connected',
      token: 'bad-format-bearer',
      session_id: SESSION_ID_2,
      pubky: PUBKY,
      capabilities: CAPS,
      expires_at: SESSION.expiresAt,
    });
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.errorMessage).not.toBeNull();
    expect(Logger.error).toHaveBeenCalled();
    expect(window.localStorage.getItem(MARKETPLACE_APPROVAL_FENCE_KEY)).toBeNull();
    expect(MarketplaceSessionService.revokeUninstalledSession).toHaveBeenCalledWith({
      token: 'bad-format-bearer',
      sessionId: SESSION_ID_2,
      expiresAt: SESSION.expiresAt,
    });
  });

  it('allows standalone Shop grant approvals when localStorage is unavailable or throws SecurityError (P1-5, P2-1)', async () => {
    signIn('ring', PUBKY, 'record-1');
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    try {
      expect(readAuthEpoch()).toBe(0);
      expect(() => bumpAuthEpoch()).not.toThrow();

      const { flow, resolve } = pendingFlow();
      vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValueOnce(flow);
      const { result } = renderHook(() => useMarketplaceSessionConnect());
      act(() => result.current.start());
      await waitFor(() => expect(result.current.status).toBe('awaiting'));

      resolve({
        status: 'connected',
        token: 'private-mode-bearer',
        session_id: SESSION_ID_1,
        pubky: PUBKY,
        capabilities: CAPS,
        expires_at: SESSION.expiresAt,
      });
      await waitFor(() => expect(result.current.status).toBe('connected'));
      expect(MarketplaceSessionService.establishClaimedGrantSession).toHaveBeenCalledOnce();
    } finally {
      getItemSpy.mockRestore();
      setItemSpy.mockRestore();
    }
  });

  it('fences embedded host-owned sessions across cross-frame host identity and cleanup-epoch changes (P2-2)', async () => {
    window.localStorage.setItem(HOST_IDENTITY_STORAGE_KEY, PUBKY);
    window.localStorage.setItem(HOST_CLEANUP_EPOCH_STORAGE_KEY, 'epoch-1');
    signIn('host', PUBKY);
    const { flow, resolve } = pendingFlow();
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValueOnce(flow);
    const { result } = renderHook(() => useMarketplaceSessionConnect({ signer: 'ring' }));
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));

    // Another embedded frame applies a host sign-out / cleanup-epoch bump before this frame receives postMessage.
    window.localStorage.removeItem(HOST_IDENTITY_STORAGE_KEY);
    window.localStorage.setItem(HOST_CLEANUP_EPOCH_STORAGE_KEY, 'epoch-2');

    resolve({
      status: 'connected',
      token: 'stale-host-bearer',
      session_id: SESSION_ID_1,
      pubky: PUBKY,
      capabilities: CAPS,
      expires_at: SESSION.expiresAt,
    });
    await waitFor(() => expect(result.current.status).toBe('idle'));
    expect(MarketplaceSessionService.establishClaimedGrantSession).not.toHaveBeenCalled();
    expect(MarketplaceSessionService.revokeUninstalledSession).toHaveBeenCalledWith({
      token: 'stale-host-bearer',
      sessionId: SESSION_ID_1,
      expiresAt: SESSION.expiresAt,
    });

    // Storage event on HOST_CLEANUP_EPOCH_STORAGE_KEY also cancels an awaiting host frame immediately.
    window.localStorage.setItem(HOST_IDENTITY_STORAGE_KEY, PUBKY);
    window.localStorage.setItem(HOST_CLEANUP_EPOCH_STORAGE_KEY, 'epoch-2');
    const second = pendingFlow();
    vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValueOnce(second.flow);
    act(() => result.current.start());
    await waitFor(() => expect(result.current.status).toBe('awaiting'));

    window.localStorage.setItem(HOST_CLEANUP_EPOCH_STORAGE_KEY, 'epoch-3');
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: HOST_CLEANUP_EPOCH_STORAGE_KEY, newValue: 'epoch-3' }));
    });
    await waitFor(() => expect(result.current.status).toBe('idle'));
    expect(second.flow.cancel).toHaveBeenCalledOnce();
  });

  it('revokes a late connected bearer when a Passport popup interrupts before the poll settles (P2-3)', async () => {
    vi.useFakeTimers();
    try {
      signIn('passport');
      const { flow, resolve } = pendingFlow();
      vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValueOnce(flow);
      const { value } = popup();
      const { result } = renderHook(() => useMarketplaceSessionConnect({ signer: 'passport' }));
      act(() => result.current.start());
      act(() => result.current.startPassport());

      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(result.current.status).toBe('awaiting');

      // User closes the Passport popup; grace window elapses and startPassportAttempt rejects with 'closed'.
      value.closed = true;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PASSPORT_CLOSED_GRACE_MS + 500);
      });
      expect(result.current.status).toBe('idle');

      // In-flight BFF claim finishes after Passport interruption: bearer must still be revoked.
      await act(async () => {
        resolve({
          status: 'connected',
          token: 'late-passport-bearer',
          session_id: SESSION_ID_1,
          pubky: PUBKY,
          capabilities: CAPS,
          expires_at: SESSION.expiresAt,
        });
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(MarketplaceSessionService.establishClaimedGrantSession).not.toHaveBeenCalled();
      expect(MarketplaceSessionService.revokeUninstalledSession).toHaveBeenCalledWith({
        token: 'late-passport-bearer',
        sessionId: SESSION_ID_1,
        expiresAt: SESSION.expiresAt,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('revokes a connected bearer that resolves during async Passport flow.cancel() before rejection (P2-3b)', async () => {
    vi.useFakeTimers();
    try {
      signIn('passport');
      const { flow, resolve } = pendingFlow();
      let resolveCancel!: () => void;
      vi.mocked(flow.cancel).mockImplementationOnce(
        () =>
          new Promise<void>((done) => {
            resolveCancel = done;
          }),
      );
      vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValueOnce(flow);
      const { value } = popup();
      const { result } = renderHook(() => useMarketplaceSessionConnect({ signer: 'passport' }));
      act(() => result.current.start());
      act(() => result.current.startPassport());

      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(result.current.status).toBe('awaiting');

      // Popup closes and grace period elapses: interrupt() enters async flow.cancel() and awaits it.
      value.closed = true;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PASSPORT_CLOSED_GRACE_MS + 500);
      });
      expect(flow.cancel).toHaveBeenCalledOnce();

      // While POST .../cancel is still in flight (startPassportAttempt has not rejected yet),
      // the in-flight poll resolves with a connected session.
      await act(async () => {
        resolve({
          status: 'connected',
          token: 'mid-cancel-passport-bearer',
          session_id: SESSION_ID_1,
          pubky: PUBKY,
          capabilities: CAPS,
          expires_at: SESSION.expiresAt,
        });
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(MarketplaceSessionService.establishClaimedGrantSession).not.toHaveBeenCalled();
      expect(MarketplaceSessionService.revokeUninstalledSession).toHaveBeenCalledExactlyOnceWith({
        token: 'mid-cancel-passport-bearer',
        sessionId: SESSION_ID_1,
        expiresAt: SESSION.expiresAt,
      });

      // Finish the in-flight cancel HTTP request and ensure no duplicate revoke or install occurs.
      await act(async () => {
        resolveCancel();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(result.current.status).toBe('idle');
      expect(MarketplaceSessionService.revokeUninstalledSession).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('releases the approval lock for the next tab after a stalled challenge request', async () => {
    const client = await vi.importActual<typeof import('@/services/marketplace/marketplace-bootstrap-client')>(
      '@/services/marketplace/marketplace-bootstrap-client',
    );
    const http = vi.fn<typeof fetch>().mockReturnValueOnce(Promise.withResolvers<Response>().promise);
    vi.stubGlobal('fetch', http);
    vi.mocked(beginMarketplaceBootstrapFlow)
      .mockImplementationOnce(client.beginMarketplaceBootstrapFlow)
      .mockResolvedValueOnce(pendingFlow().flow);
    installWebLocks();
    vi.useFakeTimers();
    try {
      const first = renderHook(() => useMarketplaceSessionConnect());
      const next = renderHook(() => useMarketplaceSessionConnect());
      await act(async () => first.result.current.start());
      expect(http).toHaveBeenCalledTimes(1);
      await act(async () => next.result.current.start());
      first.unmount();
      expect(next.result.current.status).toBe('creating');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(http.mock.calls[0][1]?.signal?.aborted).toBe(true);
      expect(next.result.current.status).toBe('awaiting');
      expect(next.result.current.authorizationUrl).toBe(URL);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      removeWebLocks();
    }
  });

  it('serializes cross-tab begin() via Web Locks so a losing tab cannot overwrite the winning tab’s flow cookie (Greptile P1)', async () => {
    installWebLocks();
    try {
      let sharedFlowCookie: string | null = null;
      const flowA = pendingFlow();
      const flowB = pendingFlow();
      let resolveBeginA!: (flow: MarketplaceGrantFlow) => void;
      const events: string[] = [];

      vi.mocked(beginMarketplaceBootstrapFlow)
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              events.push('beginA:start');
              resolveBeginA = (flow) => {
                sharedFlowCookie = 'cookie-A';
                events.push('beginA:set-cookie');
                resolve(flow);
              };
            }),
        )
        .mockImplementationOnce(async () => {
          events.push('beginB:start');
          sharedFlowCookie = 'cookie-B';
          events.push('beginB:set-cookie');
          return flowB.flow;
        });

      const tabA = renderHook(() => useMarketplaceSessionConnect());
      const tabB = renderHook(() => useMarketplaceSessionConnect());

      act(() => tabA.result.current.start());
      await waitFor(() => expect(events).toEqual(['beginA:start']));

      // Tab B takes the durable approval fence while Tab A holds the Web Lock for beginA.
      act(() => tabB.result.current.start());
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      // Tab B must wait on the cross-tab lock before issuing beginB.
      expect(events).toEqual(['beginA:start']);

      // Tab A's response arrives first and sets cookie-A, sees it lost the fence, stops locally, and releases the lock.
      await act(async () => {
        resolveBeginA(flowA.flow);
      });

      await waitFor(() => expect(tabB.result.current.status).toBe('awaiting'));
      await waitFor(() => expect(tabA.result.current.status).toBe('superseded'));

      expect(events).toEqual(['beginA:start', 'beginA:set-cookie', 'beginB:start', 'beginB:set-cookie']);
      expect(sharedFlowCookie).toBe('cookie-B');
      expect(flowA.flow.stop).toHaveBeenCalledOnce();
      expect(flowA.flow.cancel).not.toHaveBeenCalled();
    } finally {
      removeWebLocks();
    }
  });

  it('falls back cleanly when navigator.locks refuses requests with SecurityError', async () => {
    installRefusingWebLocks(new DOMException('denied', 'SecurityError'));
    try {
      const { flow } = pendingFlow();
      vi.mocked(beginMarketplaceBootstrapFlow).mockResolvedValueOnce(flow);
      const { result } = renderHook(() => useMarketplaceSessionConnect());
      act(() => result.current.start());
      await waitFor(() => expect(result.current.status).toBe('awaiting'));
      expect(result.current.authorizationUrl).toBe(URL);
    } finally {
      removeWebLocks();
    }
  });
});
