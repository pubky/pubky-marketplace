import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupPubky } from '@/libs/store-claim/format-pubky';
import { saveStoreClaimCode, STORE_CLAIM_CODE_SESSION_KEY } from '@/libs/store-claim/store-claim-code';
import {
  clearRouteGuardReturnTo,
  ROUTE_GUARD_RETURN_TO_STORAGE_KEY,
} from '@/providers/RouteGuardProvider/RouteGuardProvider.returnPath';
import { StoreClaimedView } from './StoreClaimedView';

const SELLER = 'o'.repeat(52);
const OTHER = 'y'.repeat(52);

const auth = vi.hoisted(() => ({
  pubky: null as string | null,
  session: null as object | null,
  logout: vi.fn(),
}));

vi.mock('@/stores/auth/auth.store', () => ({
  useAuthStore: (selector: (state: { currentUserPubky: string | null; session: object | null }) => unknown) =>
    selector({ currentUserPubky: auth.pubky, session: auth.session }),
}));

vi.mock('@/controllers/auth/auth', () => ({
  AuthController: {
    logout: auth.logout,
  },
}));

describe('StoreClaimedView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    auth.pubky = null;
    auth.session = null;
    auth.logout.mockImplementation(async () => {
      clearRouteGuardReturnTo();
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    window.sessionStorage.clear();
  });

  it('shows the grouped seller and clears a stored code for signed-out guests', () => {
    window.sessionStorage.setItem(STORE_CLAIM_CODE_SESSION_KEY, 'code');

    render(<StoreClaimedView seller={SELLER} />);

    expect(screen.getByRole('heading').textContent).toContain(groupPubky(SELLER));
    expect(screen.getByRole('link', { name: 'Open the shop' })).toHaveAttribute('href', `/marketplace/shop/${SELLER}`);
    expect(screen.getByRole('link', { name: 'Sign in to Seller Studio' })).toHaveAttribute('href', '/sign-in');
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBeNull();
  });

  it('links directly to Seller Studio when signed in as the store owner', () => {
    auth.pubky = SELLER;
    auth.session = {};

    render(<StoreClaimedView seller={SELLER} />);

    expect(screen.getByRole('link', { name: 'Open Seller Studio' })).toHaveAttribute('href', '/marketplace/dashboard');
    expect(screen.queryByRole('link', { name: 'Sign in to Seller Studio' })).not.toBeInTheDocument();
  });

  it('logs out, stores the dashboard return path, and opens /sign-in when signed in as a non-owner', async () => {
    auth.pubky = OTHER;
    auth.session = {};
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });

    render(<StoreClaimedView seller={SELLER} />);

    const button = screen.getByRole('button', { name: 'Switch account to open Seller Studio' });
    fireEvent.click(button);

    await waitFor(() => expect(assign).toHaveBeenCalledExactlyOnceWith('/sign-in'));
    expect(auth.logout).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem(ROUTE_GUARD_RETURN_TO_STORAGE_KEY)).toBe('/marketplace/dashboard');
  });

  it('clears codes arriving via post-mount change events and unsubscribes on unmount', () => {
    const { unmount } = render(<StoreClaimedView seller={SELLER} />);

    act(() => {
      saveStoreClaimCode('0123456789ABCDEFGHJKMNPQRSTVWXYZ');
    });
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBeNull();

    unmount();

    saveStoreClaimCode('0123456789ABCDEFGHJKMNPQRSTVWXYZ');
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBe('0123456789ABCDEFGHJKMNPQRSTVWXYZ');
  });
});
