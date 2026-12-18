import type { Session } from '@synonymdev/pubky';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthApplication } from '@/application/auth/auth';
import { AuthController } from '@/controllers/auth/auth';
import { deferred, grantSession, resetGrantTest } from '@/controllers/auth/auth.grant-test-utils';
import { CommerceController } from '@/controllers/commerce/commerce';
import { clearDatabase } from '@/database/franky/franky.helpers';
import { groupPubky } from '@/libs/store-claim/format-pubky';
import { STORE_CLAIM_CODE_SESSION_KEY } from '@/libs/store-claim/store-claim-code';
import { AUTH_FLOW_CANCELED_ERROR_NAME } from '@/services/homeserver/error.utils';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useSignInStore } from '@/stores/signIn/signIn.store';
import { mockPubky } from '@/test-utils/pubky';
import { StoreClaimFlow } from './StoreClaimFlow';

const PUBKY_A = 'o'.repeat(52);
const PUBKY_B = 'y'.repeat(52);
const CODE = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

const mocks = vi.hoisted(() => ({
  ensure: vi.fn(),
  clear: vi.fn(),
  clearIfBearer: vi.fn(),
  adoptNewerBearer: vi.fn(),
  claim: vi.fn(),
  state: vi.fn(),
  navigate: vi.fn(),
  mark: vi.fn(),
}));

vi.mock('@/database/franky/franky.helpers', () => ({ clearDatabase: vi.fn(), clearPrivateData: vi.fn() }));
vi.mock('@/libs/query-client/query-client.factory', async (original) => ({
  ...(await original<object>()),
  clearAllQueryClients: vi.fn(),
}));
vi.mock('@/controllers/store-claim/store-claim', () => ({
  StoreClaimController: { claim: mocks.claim, fetchStoreState: mocks.state },
}));
vi.mock('@/config/store-mode', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/config/store-mode')>()),
  isStoreModeInsecureContext: () => false,
}));
vi.mock('@/hooks/useUserDetails/useUserDetails', () => ({
  useUserDetails: (pubky: string | null) => ({
    userDetails: pubky ? { name: pubky === PUBKY_B ? 'Bob Example' : 'Alice Example', image: null } : null,
    isLoading: false,
  }),
}));
vi.mock('@/hooks/useGrantSignInAvailable/useGrantSignInAvailable', () => ({
  useGrantSignInAvailable: () => false,
}));
vi.mock('@/organisms/AvatarWithFallback/AvatarWithFallback', () => ({
  AvatarWithFallback: () => <div data-testid="claim-avatar" />,
}));
vi.mock('next/image', () => ({
  __esModule: true,
  default: ({ alt }: { alt?: string }) => <img data-testid="next-image" alt={alt ?? ''} />,
}));
vi.mock('qrcode.react', () => ({
  QRCodeSVG: ({ value }: { value: string }) => <div data-testid="sign-in-qr-code" data-qr-value={value} />,
}));
vi.mock('@/libs/store-claim/store-claim-navigation', () => ({
  markStoreClaimNavigation: mocks.mark,
  navigateToClaimedStudio: mocks.navigate,
}));
vi.mock('@/molecules/Toaster/toast', () => ({ toast: vi.fn() }));

interface TrackedQrFlow {
  url: string;
  approve: (session: Session) => void;
  cancelAuthFlow: ReturnType<typeof vi.fn>;
  isCanceled: () => boolean;
}

function createAuthCanceledError(): Error {
  const error = new Error('Auth flow canceled');
  error.name = AUTH_FLOW_CANCELED_ERROR_NAME;
  return error;
}

function installTrackedQrFlows(): TrackedQrFlow[] {
  const flows: TrackedQrFlow[] = [];
  vi.spyOn(AuthApplication, 'generateGrantAuthUrl').mockImplementation(async () => {
    const index = flows.length + 1;
    const url = `pubkyauth://signin_grant/${index}`;
    const approval = deferred<Session>();
    let canceled = false;
    const cancelAuthFlow = vi.fn(() => {
      canceled = true;
      approval.reject(createAuthCanceledError());
    });
    // Prevent unhandled rejection noise if canceled before consumers attach/settle.
    approval.promise.catch(() => {});
    const tracked: TrackedQrFlow = {
      url,
      approve: (session) => approval.resolve(session),
      cancelAuthFlow,
      isCanceled: () => canceled,
    };
    flows.push(tracked);
    return {
      authorizationUrl: url,
      awaitApproval: approval.promise,
      cancelAuthFlow,
    };
  });
  return flows;
}

function seedCompletedSignIn(pubky: string, recordId = 'record-a') {
  const session = grantSession(pubky);
  useAuthStore.getState().init({
    session,
    currentUserPubky: mockPubky(pubky),
    hasProfile: true,
    grantSessionRecordId: recordId,
    grantSigner: 'ring',
  });
  return session;
}

describe('StoreClaimFlow auth timing regressions', () => {
  beforeEach(() => {
    resetGrantTest();
    useSignInStore.getState().reset();
    vi.mocked(clearDatabase).mockReset();
    window.sessionStorage.clear();
    window.sessionStorage.setItem(STORE_CLAIM_CODE_SESSION_KEY, CODE);
    mocks.ensure.mockReset().mockResolvedValue({});
    mocks.clear.mockReset();
    mocks.clearIfBearer.mockReset().mockReturnValue(true);
    mocks.adoptNewerBearer.mockReset().mockReturnValue(false);
    mocks.claim.mockReset().mockResolvedValue({ kind: 'invalid-code' });
    mocks.state.mockReset().mockResolvedValue({ kind: 'claimed', seller: PUBKY_A, source: 'claim' });
    mocks.navigate.mockReset();
    mocks.mark.mockReset();
    vi.spyOn(CommerceController, 'ensureMarketplaceSessionFromGrant').mockImplementation(mocks.ensure);
    vi.spyOn(CommerceController, 'clearMarketplaceSession').mockImplementation(mocks.clear);
    vi.spyOn(CommerceController, 'clearMarketplaceSessionIfRef').mockImplementation(mocks.clearIfBearer);
    vi.spyOn(CommerceController, 'adoptNewerMarketplaceSession').mockImplementation(mocks.adoptNewerBearer);
    vi.spyOn(CommerceController, 'clearMarketplaceSessionForSignOut').mockResolvedValue(undefined);
    vi.spyOn(CommerceController, 'syncWatchlist').mockResolvedValue(undefined);
  });

  afterEach(() => {
    AuthController.cancelAllAuthFlows();
    window.sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it('holds confirmation and sends no claim while profile discovery is open during first sign-in', async () => {
    const flows = installTrackedQrFlows();
    const discovery = deferred<boolean>();
    vi.spyOn(AuthApplication, 'userIsSignedUp').mockReturnValue(discovery.promise);

    render(<StoreClaimFlow />);

    await waitFor(() => expect(flows).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId('sign-in-qr-code')).toHaveAttribute('data-qr-value', flows[0].url));

    const sessionA = grantSession(PUBKY_A);
    act(() => {
      flows[0].approve(sessionA);
    });

    // Wait until the grant is already in the auth store while profile discovery is still unresolved.
    await waitFor(() => {
      const state = useAuthStore.getState();
      expect(state.session).toBe(sessionA);
      expect(state.currentUserPubky).toBe(PUBKY_A);
      expect(state.hasProfile).toBeNull();
    });

    expect(screen.getByText('Checking your sign-in...')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Claim this shop' })).not.toBeInTheDocument();
    expect(mocks.ensure).not.toHaveBeenCalled();
    expect(mocks.claim).not.toHaveBeenCalled();

    // Once profile discovery confirms an existing profile, confirmation enables and claim can submit.
    await act(async () => {
      discovery.resolve(true);
      await Promise.resolve();
    });

    await waitFor(() => expect(useAuthStore.getState().hasProfile).toBe(true));
    await waitFor(() => expect(mocks.ensure).toHaveBeenCalledTimes(1));
    const claimButton = await screen.findByRole('button', { name: 'Claim this shop' });
    await waitFor(() => expect(claimButton).toBeEnabled());

    fireEvent.click(claimButton);
    await waitFor(() => expect(mocks.claim).toHaveBeenCalledExactlyOnceWith(CODE, PUBKY_A));
  });

  it('never enables confirmation or submits a claim when discovery finds no profile or fails', async () => {
    const flows = installTrackedQrFlows();
    const missingProfileDiscovery = deferred<boolean>();
    vi.spyOn(AuthApplication, 'userIsSignedUp').mockReturnValueOnce(missingProfileDiscovery.promise);

    render(<StoreClaimFlow />);
    await waitFor(() => expect(flows).toHaveLength(1));

    const sessionA = grantSession(PUBKY_A);
    act(() => {
      flows[0].approve(sessionA);
    });

    await waitFor(() => {
      expect(useAuthStore.getState().session).toBe(sessionA);
      expect(useAuthStore.getState().hasProfile).toBeNull();
    });

    await act(async () => {
      missingProfileDiscovery.resolve(false);
      await Promise.resolve();
    });

    await waitFor(() => expect(useAuthStore.getState().hasProfile).toBe(false));
    expect(screen.queryByRole('button', { name: 'Claim this shop' })).not.toBeInTheDocument();
    expect(mocks.ensure).not.toHaveBeenCalled();
    expect(mocks.claim).not.toHaveBeenCalled();

    // Reset to signed-out and verify a failing discovery also never sends a claim and returns to QR sign-in.
    act(() => {
      useAuthStore.setState({ currentUserPubky: null, session: null, hasProfile: null, isLoggingOut: false });
    });
    const failingDiscovery = deferred<boolean>();
    vi.spyOn(AuthApplication, 'userIsSignedUp').mockReturnValueOnce(failingDiscovery.promise);

    await waitFor(() => expect(flows).toHaveLength(2));
    const sessionB = grantSession(PUBKY_B);
    act(() => {
      flows[1].approve(sessionB);
    });

    await waitFor(() => {
      expect(useAuthStore.getState().session).toBe(sessionB);
      expect(useAuthStore.getState().hasProfile).toBeNull();
    });
    expect(screen.queryByRole('button', { name: 'Claim this shop' })).not.toBeInTheDocument();

    await act(async () => {
      failingDiscovery.reject(new Error('homeserver offline'));
      await Promise.resolve();
    });

    await waitFor(() => expect(useAuthStore.getState().session).toBeNull());
    expect(screen.queryByRole('button', { name: 'Claim this shop' })).not.toBeInTheDocument();
    expect(mocks.ensure).not.toHaveBeenCalled();
    expect(mocks.claim).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('sign-in-qr-code')).toBeInTheDocument());
  });

  it('replaces the cancelled guest QR with a working reload action on cross-tab sign-out', async () => {
    const flows = installTrackedQrFlows();
    render(<StoreClaimFlow />);
    await screen.findByTestId('sign-in-qr-code');

    await act(async () => AuthController.handleCrossTabSignOut());
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBeNull();
    expect(flows).toHaveLength(1);
    expect(flows[0].isCanceled()).toBe(true);
    expect(screen.queryByTestId('sign-in-qr-code')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reload sign-in QR code' }));

    const qr = await screen.findByTestId('sign-in-qr-code');
    expect(qr).toHaveAttribute('data-qr-value', flows[1].url);
    expect(flows[1].isCanceled()).toBe(false);
    expect(mocks.claim).not.toHaveBeenCalled();
  });

  it('drops a QR cancelled by delayed cross-tab cleanup after a deferred restore', async () => {
    seedCompletedSignIn(PUBKY_A);
    const flows = installTrackedQrFlows();
    const revocation = deferred<void>();
    vi.spyOn(AuthApplication, 'logout').mockReturnValueOnce(revocation.promise);
    vi.spyOn(AuthApplication, 'restorePersistedSession').mockResolvedValueOnce({ status: 'deferred' });
    render(<StoreClaimFlow />);
    await waitFor(() => expect(mocks.ensure).toHaveBeenCalledTimes(1));

    let logout!: Promise<void>;
    act(() => {
      logout = AuthController.handleCrossTabSignOut();
    });
    await act(async () => AuthController.restorePersistedSession());
    await screen.findByTestId('sign-in-qr-code');
    await act(async () => {
      revocation.resolve(undefined);
      await logout;
    });

    expect(flows.at(-1)?.isCanceled()).toBe(true);
    expect(screen.queryByTestId('sign-in-qr-code')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload sign-in QR code' })).toBeEnabled();
  });

  it('waits for delayed revocation across a deferred restore when switching identity so the displayed QR stays active', async () => {
    seedCompletedSignIn(PUBKY_A);
    const flows = installTrackedQrFlows();
    const revocation = deferred<void>();
    vi.spyOn(AuthApplication, 'logout').mockReturnValueOnce(revocation.promise);
    vi.spyOn(AuthApplication, 'restorePersistedSession').mockResolvedValueOnce({ status: 'deferred' });
    vi.spyOn(AuthApplication, 'userIsSignedUp').mockResolvedValue(true);

    render(<StoreClaimFlow />);
    const switchButton = await screen.findByRole('button', { name: 'Use a different identity' });
    await waitFor(() => expect(mocks.ensure).toHaveBeenCalledTimes(1));

    fireEvent.click(switchButton);

    await waitFor(() => expect(AuthApplication.logout).toHaveBeenCalledTimes(1));
    expect(useAuthStore.getState().session).toBeNull();

    // Simulate automatic restore returning `deferred` while revocation is still held open.
    const restoreResult = await act(async () => AuthController.restorePersistedSession());
    expect(restoreResult).toEqual({ status: 'deferred' });
    expect(useAuthStore.getState().isRestoringSession).toBe(false);

    // Must not mount SignInContent or start a QR flow before logout cleanup completes.
    expect(screen.getByText('Checking your sign-in...')).toBeInTheDocument();
    expect(screen.queryByTestId('sign-in-qr-code')).not.toBeInTheDocument();
    expect(flows).toHaveLength(0);

    // Finish revocation and logout cleanup; global isLoggingOut remains true after successful logout.
    await act(async () => {
      revocation.resolve(undefined);
      await Promise.resolve();
    });

    await waitFor(() => expect(flows).toHaveLength(1));
    expect(useAuthStore.getState().isLoggingOut).toBe(true);
    await waitFor(() => expect(screen.getByTestId('sign-in-qr-code')).toHaveAttribute('data-qr-value', flows[0].url));
    expect(flows[0].cancelAuthFlow).not.toHaveBeenCalled();
    expect(flows[0].isCanceled()).toBe(false);

    // Verify the displayed QR is genuinely still active and completes sign-in for the next account.
    const sessionB = grantSession(PUBKY_B);
    act(() => {
      flows[0].approve(sessionB);
    });

    await waitFor(() => {
      const state = useAuthStore.getState();
      expect(state.currentUserPubky).toBe(PUBKY_B);
      expect(state.hasProfile).toBe(true);
      expect(state.isLoggingOut).toBe(false);
    });
    expect(await screen.findByTestId('grouped-identity')).toHaveTextContent(groupPubky(PUBKY_B));
  });

  it('waits for delayed revocation across a deferred restore when a stale session expires so the displayed QR stays active', async () => {
    seedCompletedSignIn(PUBKY_A);
    const flows = installTrackedQrFlows();
    const revocation = deferred<void>();
    mocks.claim.mockResolvedValueOnce({ kind: 'stale-session', sessionRef: 'session-1' });
    vi.spyOn(AuthApplication, 'logout').mockReturnValueOnce(revocation.promise);
    vi.spyOn(AuthApplication, 'restorePersistedSession').mockResolvedValueOnce({ status: 'deferred' });
    vi.spyOn(AuthApplication, 'userIsSignedUp').mockResolvedValue(true);

    render(<StoreClaimFlow />);
    await waitFor(() => expect(mocks.ensure).toHaveBeenCalledTimes(1));
    const claimButton = await screen.findByRole('button', { name: 'Claim this shop' });
    await waitFor(() => expect(claimButton).toBeEnabled());

    fireEvent.click(claimButton);

    expect(await screen.findByText('For safety, sign in again to confirm.')).toBeInTheDocument();
    await waitFor(() => expect(AuthApplication.logout).toHaveBeenCalledTimes(1));
    expect(useAuthStore.getState().session).toBeNull();

    // Deferred automatic restore clears isRestoringSession while revocation is still open.
    const restoreResult = await act(async () => AuthController.restorePersistedSession());
    expect(restoreResult).toEqual({ status: 'deferred' });
    expect(useAuthStore.getState().isRestoringSession).toBe(false);

    expect(screen.getByText('Checking your sign-in...')).toBeInTheDocument();
    expect(screen.queryByTestId('sign-in-qr-code')).not.toBeInTheDocument();
    expect(flows).toHaveLength(0);

    await act(async () => {
      revocation.resolve(undefined);
      await Promise.resolve();
    });

    await waitFor(() => expect(flows).toHaveLength(1));
    expect(useAuthStore.getState().isLoggingOut).toBe(true);
    await waitFor(() => expect(screen.getByTestId('sign-in-qr-code')).toHaveAttribute('data-qr-value', flows[0].url));
    expect(flows[0].cancelAuthFlow).not.toHaveBeenCalled();
    expect(flows[0].isCanceled()).toBe(false);

    // Approving the displayed QR completes sign-in cleanly.
    const sessionB = grantSession(PUBKY_B);
    act(() => {
      flows[0].approve(sessionB);
    });

    await waitFor(() => {
      const state = useAuthStore.getState();
      expect(state.currentUserPubky).toBe(PUBKY_B);
      expect(state.hasProfile).toBe(true);
    });
    expect(await screen.findByTestId('grouped-identity')).toHaveTextContent(groupPubky(PUBKY_B));
  });

  it('waits for delayed revocation across a deferred restore when an expired session logs out so the displayed QR stays active', async () => {
    seedCompletedSignIn(PUBKY_A);
    const flows = installTrackedQrFlows();
    const revocation = deferred<void>();
    mocks.claim.mockResolvedValue({ kind: 'session-rejected', sessionRef: 'session-1' });
    vi.spyOn(AuthApplication, 'logout').mockReturnValueOnce(revocation.promise);
    vi.spyOn(AuthApplication, 'restorePersistedSession').mockResolvedValueOnce({ status: 'deferred' });
    vi.spyOn(AuthApplication, 'userIsSignedUp').mockResolvedValue(true);

    render(<StoreClaimFlow />);
    await waitFor(() => expect(mocks.ensure).toHaveBeenCalledTimes(1));
    const claimButton = await screen.findByRole('button', { name: 'Claim this shop' });
    await waitFor(() => expect(claimButton).toBeEnabled());

    fireEvent.click(claimButton);

    expect(await screen.findByText('Your sign-in expired. Sign in again to claim this shop.')).toBeInTheDocument();
    await waitFor(() => expect(AuthApplication.logout).toHaveBeenCalledTimes(1));
    expect(useAuthStore.getState().session).toBeNull();

    const restoreResult = await act(async () => AuthController.restorePersistedSession());
    expect(restoreResult).toEqual({ status: 'deferred' });
    expect(useAuthStore.getState().isRestoringSession).toBe(false);

    expect(screen.getByText('Checking your sign-in...')).toBeInTheDocument();
    expect(screen.queryByTestId('sign-in-qr-code')).not.toBeInTheDocument();
    expect(flows).toHaveLength(0);

    await act(async () => {
      revocation.resolve(undefined);
      await Promise.resolve();
    });

    await waitFor(() => expect(flows).toHaveLength(1));
    expect(useAuthStore.getState().isLoggingOut).toBe(true);
    await waitFor(() => expect(screen.getByTestId('sign-in-qr-code')).toHaveAttribute('data-qr-value', flows[0].url));
    expect(flows[0].cancelAuthFlow).not.toHaveBeenCalled();
    expect(flows[0].isCanceled()).toBe(false);

    const sessionB = grantSession(PUBKY_B);
    act(() => {
      flows[0].approve(sessionB);
    });

    await waitFor(() => {
      const state = useAuthStore.getState();
      expect(state.currentUserPubky).toBe(PUBKY_B);
      expect(state.hasProfile).toBe(true);
    });
    expect(await screen.findByTestId('grouped-identity')).toHaveTextContent(groupPubky(PUBKY_B));
  });
});
