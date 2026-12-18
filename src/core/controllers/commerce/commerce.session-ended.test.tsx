import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MarketplaceGetPaidSettings } from '@/organisms/Marketplace/MarketplaceGetPaidSettings';
import { MARKETPLACE_SESSION_STORAGE_KEY, MarketplaceSessionService } from '@/services/marketplace/marketplace-session';
import { MARKETPLACE_SESSION_GRANT } from '@/services/marketplace/marketplace-session-grant';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useCommerceStore } from '@/stores/commerce/commerce.store';
import { CommerceController } from './commerce';

const PUBKY = 'y'.repeat(52);
const SESSION_TOKENS = {
  ttl: 'T'.repeat(43),
  drop: 'D'.repeat(43),
  signout: 'S'.repeat(43),
  old: 'O'.repeat(43),
  next: 'N'.repeat(43),
};

const config = vi.hoisted(() => ({
  mode: 'transaction-service' as string,
}));

vi.mock('@/config/commerce', async () => {
  const actual = await vi.importActual<typeof import('@/config/commerce')>('@/config/commerce');
  return {
    ...actual,
    getCommerceAdapterMode: () => config.mode,
    getMarketplaceUrl: () => 'http://127.0.0.1:8080',
  };
});

vi.mock('@/hooks/useMarketplaceSellerPaymentConfig/useMarketplaceSellerPaymentConfig', () => ({
  useMarketplaceSellerPaymentConfig: () => ({
    config: null,
    isLoading: false,
    loadError: null,
    claimStatus: 'idle',
    save: vi.fn(),
    claimBitcoinAccount: vi.fn(),
    removeBitcoinAccount: vi.fn(),
  }),
}));

vi.mock('@/organisms/Marketplace/MarketplaceSessionConnectDialog', () => ({
  MarketplaceSessionConnectDialog: () => <button type="button">Approve in Pubky Ring</button>,
}));

function DropSessionProbe() {
  const marketplaceSession = useCommerceStore((state) => state.marketplaceSession);
  return <p>{marketplaceSession !== null ? 'drop-has-session' : 'drop-no-session'}</p>;
}

function establishIntoStore(expiresAt: string, token: string) {
  const info = MarketplaceSessionService.establishClaimedGrantSession(
    { token, pubky: PUBKY, capabilities: MARKETPLACE_SESSION_GRANT, expiresAt },
    PUBKY,
  );
  CommerceController.writeMarketplaceSessionStore(info);
  return info;
}

async function flushSessionEnded() {
  await Promise.resolve();
  await Promise.resolve();
}

describe('CommerceController marketplace session-ended binding', () => {
  beforeEach(() => {
    config.mode = 'transaction-service';
    vi.stubGlobal('fetch', vi.fn());
    MarketplaceSessionService.clearSession();
    useCommerceStore.getState().reset();
    useAuthStore.setState({ currentUserPubky: PUBKY });
    CommerceController.bindMarketplaceSessionStore();
  });

  afterEach(() => {
    CommerceController.unbindMarketplaceSessionStore();
    MarketplaceSessionService.clearSession();
    useCommerceStore.getState().reset();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('nulls the store and session UI after TTL expiry, drop-lifecycle 401, and sign-out', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-08-20T12:00:00.000Z'));
    await establishIntoStore('2026-08-20T13:00:00.000Z', SESSION_TOKENS.ttl);

    render(
      <>
        <DropSessionProbe />
        <MarketplaceGetPaidSettings />
      </>,
    );
    expect(screen.getByText('drop-has-session')).toBeInTheDocument();
    expect(screen.queryByText(/Enable selling to save your payment methods\./)).not.toBeInTheDocument();

    vi.setSystemTime(new Date('2026-08-20T12:59:31.000Z'));
    expect(MarketplaceSessionService.getActiveSession()).toBeNull();
    await flushSessionEnded();

    await waitFor(() => {
      expect(useCommerceStore.getState().marketplaceSession).toBeNull();
      expect(screen.getByText('drop-no-session')).toBeInTheDocument();
      expect(screen.getAllByText(/Enable selling to save your payment methods\./).length).toBeGreaterThan(0);
    });

    vi.setSystemTime(new Date('2026-08-20T14:00:00.000Z'));
    await establishIntoStore('2026-08-21T14:00:00.000Z', SESSION_TOKENS.drop);
    await waitFor(() => expect(screen.getByText('drop-has-session')).toBeInTheDocument());

    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: 'The session is invalid or expired.' } }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await expect(CommerceController.cancelDrop('drop1', 1)).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
    await flushSessionEnded();

    await waitFor(() => {
      expect(useCommerceStore.getState().marketplaceSession).toBeNull();
      expect(MarketplaceSessionService.getActiveSession()).toBeNull();
      expect(screen.getByText('drop-no-session')).toBeInTheDocument();
      expect(screen.getAllByText(/Enable selling to save your payment methods\./).length).toBeGreaterThan(0);
    });

    await establishIntoStore('2026-08-21T16:00:00.000Z', SESSION_TOKENS.signout);
    await waitFor(() => expect(screen.getByText('drop-has-session')).toBeInTheDocument());
    CommerceController.clearMarketplaceSession();
    await flushSessionEnded();

    expect(useCommerceStore.getState().marketplaceSession).toBeNull();
    expect(MarketplaceSessionService.getActiveSession()).toBeNull();
    await waitFor(() => {
      expect(screen.getByText('drop-no-session')).toBeInTheDocument();
      expect(screen.getAllByText(/Enable selling to save your payment methods\./).length).toBeGreaterThan(0);
    });
    expect(window.localStorage.getItem(MARKETPLACE_SESSION_STORAGE_KEY)).toBeNull();
  });

  it('keeps a newer grant approval after a clear and never resurrects the cleared session', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-08-20T12:00:00.000Z'));
    const cleared = establishIntoStore('2026-08-20T13:00:00.000Z', SESSION_TOKENS.old);

    vi.setSystemTime(new Date('2026-08-20T12:59:31.000Z'));
    expect(MarketplaceSessionService.getActiveSession()).toBeNull();
    await flushSessionEnded();
    expect(useCommerceStore.getState().marketplaceSession).toBeNull();

    vi.setSystemTime(new Date('2026-08-20T13:00:00.000Z'));
    const session = establishIntoStore('2026-08-20T15:00:00.000Z', SESSION_TOKENS.next);
    await flushSessionEnded();
    expect(session.issuedAt).not.toBe(cleared.issuedAt);
    expect(useCommerceStore.getState().marketplaceSession).toEqual(session);
    expect(MarketplaceSessionService.getActiveSession()).toMatchObject({ token: SESSION_TOKENS.next });

    CommerceController.writeMarketplaceSessionStore(cleared);
    expect(useCommerceStore.getState().marketplaceSession).toEqual(session);
    expect(useCommerceStore.getState().marketplaceSession?.issuedAt).not.toBe(cleared.issuedAt);
  });

  it('updates useCommerceStore.marketplaceSession when adopting a longer-lived cross-tab replacement (Greptile P2)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-08-20T12:00:00.000Z'));
    const initial = establishIntoStore('2026-08-20T13:00:00.000Z', SESSION_TOKENS.old);
    expect(useCommerceStore.getState().marketplaceSession?.expiresAt).toBe(initial.expiresAt);

    // Sibling tab persists a longer-lived replacement session and triggers storage adoption.
    const nextExpiry = '2026-08-21T12:00:00.000Z';
    const siblingBlob = JSON.stringify({
      token: SESSION_TOKENS.next,
      sessionId: '22222222-2222-4222-8222-222222222222',
      pubky: PUBKY,
      capabilities: MARKETPLACE_SESSION_GRANT,
      expiresAt: nextExpiry,
    });
    window.localStorage.setItem(MARKETPLACE_SESSION_STORAGE_KEY, siblingBlob);
    window.dispatchEvent(new StorageEvent('storage', { key: MARKETPLACE_SESSION_STORAGE_KEY, newValue: siblingBlob }));

    expect(MarketplaceSessionService.getActiveSession()?.token).toBe(SESSION_TOKENS.next);
    expect(useCommerceStore.getState().marketplaceSession?.expiresAt).toBe(nextExpiry);
    expect(Date.parse(useCommerceStore.getState().marketplaceSession!.issuedAt)).toBeGreaterThan(
      Date.parse(initial.issuedAt),
    );

    // 401 recovery adopting an even newer replacement also refreshes the store without nulling it.
    const thirdExpiry = '2026-08-22T12:00:00.000Z';
    window.localStorage.setItem(
      MARKETPLACE_SESSION_STORAGE_KEY,
      JSON.stringify({
        token: SESSION_TOKENS.drop,
        sessionId: '33333333-3333-4333-8333-333333333333',
        pubky: PUBKY,
        capabilities: MARKETPLACE_SESSION_GRANT,
        expiresAt: thirdExpiry,
      }),
    );
    MarketplaceSessionService.clearSessionIfBearer(SESSION_TOKENS.next, 'rejected');
    await flushSessionEnded();

    expect(MarketplaceSessionService.getActiveSession()?.token).toBe(SESSION_TOKENS.drop);
    expect(useCommerceStore.getState().marketplaceSession?.expiresAt).toBe(thirdExpiry);

    // While logging out, cross-tab adoption must not write back into the commerce store.
    useAuthStore.setState({ isLoggingOut: true });
    const fourthExpiry = '2026-08-23T12:00:00.000Z';
    const fourthBlob = JSON.stringify({
      token: SESSION_TOKENS.ttl,
      sessionId: '44444444-4444-4444-8444-444444444444',
      pubky: PUBKY,
      capabilities: MARKETPLACE_SESSION_GRANT,
      expiresAt: fourthExpiry,
    });
    window.localStorage.setItem(MARKETPLACE_SESSION_STORAGE_KEY, fourthBlob);
    window.dispatchEvent(new StorageEvent('storage', { key: MARKETPLACE_SESSION_STORAGE_KEY, newValue: fourthBlob }));
    expect(useCommerceStore.getState().marketplaceSession?.expiresAt).toBe(thirdExpiry);
  });
});
