import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import { ErrorService } from '@/libs/error/error.types';
import { Logger } from '@/libs/logger/logger';
import { resetFragmentSessionExportCache } from '@/libs/vibe-session/fragment';
import { setStoreSeller, setStoreState } from '@/test-utils/store-mode';
import { RouteGuardProvider } from './RouteGuardProvider';

// Hoisted mocks
const mocks = vi.hoisted(() => {
  const unsubscribeCrossTabSignOut = vi.fn();
  const subscribeCrossTabSignOut = vi.fn(() => unsubscribeCrossTabSignOut);
  const mockRouterPush = vi.fn();
  const mockRouterRefresh = vi.fn();
  const mockResync = vi.fn();
  const resetMigrationStore = vi.fn();
  const mockToast = vi.fn();
  const mockSetShowSignInDialog = vi.fn();
  const restorePersistedSession = vi.fn().mockResolvedValue(true);
  const settlePendingGrantKeyCleanup = vi.fn().mockResolvedValue(true);

  return {
    subscribeCrossTabSignOut,
    unsubscribeCrossTabSignOut,
    mockRouterPush,
    mockRouterRefresh,
    mockResync,
    resetMigrationStore,
    mockToast,
    mockSetShowSignInDialog,
    restorePersistedSession,
    settlePendingGrantKeyCleanup,
    // Auth store state defaults
    hasHydrated: true,
    session: {} as unknown,
    sessionExport: null as unknown,
    currentUserPubky: 'test-pubky-z32' as string | null,
    wasDbReset: false,
    // Auth status defaults
    status: 'AUTHENTICATED' as string,
    isLoading: false,
    // Route defaults
    pathname: '/feed',
    marketplaceHome: '/marketplace',
  };
});

// Mock next/navigation
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.mockRouterPush, refresh: mocks.mockRouterRefresh }),
  usePathname: () => mocks.pathname,
}));

vi.mock('@/hooks/useAuthStatus/useAuthStatus', () => ({
  useAuthStatus: () => ({ status: mocks.status, isLoading: mocks.isLoading }),
}));

// Mock @/app
vi.mock('@/app/routes', () => ({
  ACCOUNT_ROUTES: { COMPLETE_PROFILE: '/complete-profile' },
  APP_ROUTES: {
    MARKETPLACE: '/marketplace',
    SETUP: '/setup',
  },
  ROOT_ROUTES: '/',
  MARKETPLACE_ROUTES: {
    CART: '/marketplace/cart',
    SELL: '/marketplace/sell',
    OFFERS: '/marketplace/offers',
  },
  PUBLIC_ROUTES: ['/', '/landing', '/marketplace', '/setup'],
  getMarketplaceHomeRoute: () => mocks.marketplaceHome,
  isDynamicPublicRoute: (path: string) => {
    const segments = path.split('/').filter(Boolean);
    return (
      (segments[0] === 'post' && segments.length === 3) ||
      (segments[0] === 'profile' && segments.length === 2 && segments[1].length === 52) ||
      (segments[0] === 'collections' && segments.length === 3 && segments[1] !== 'bookmarks')
    );
  },
  matchesAllowedRoute: (pathname: string, route: string, options?: { restrictExploreSubRoutes?: boolean }) => {
    const EXPLORE_ROUTES = ['/home', '/hot', '/search', '/collections', '/marketplace'];
    if (pathname === route) return true;
    if (options?.restrictExploreSubRoutes && EXPLORE_ROUTES.includes(route)) return false;
    return pathname.startsWith(`${route}/`);
  },
}));

// Mock @/providers/RouteGuardProvider/RouteGuardProvider.constants
vi.mock('@/providers/RouteGuardProvider/RouteGuardProvider.constants', async () => {
  const { getStoreState } = await import('@/config/store-mode');
  return {
    ROUTE_ACCESS_MAP: {
      AUTHENTICATED: {
        allowedRoutes: ['/feed', '/settings', '/collections', '/marketplace', '/setup'],
        get redirectTo() {
          return getStoreState().kind === 'unclaimed' ? '/setup' : '/feed';
        },
      },
      UNAUTHENTICATED: {
        allowedRoutes: ['/login', '/landing', '/home', '/hot', '/search', '/collections', '/marketplace'],
        redirectTo: '/login',
      },
      NEEDS_PROFILE_CREATION: { allowedRoutes: ['/complete-profile'], redirectTo: '/complete-profile' },
    },
  };
});

// Mock @/atoms
vi.mock('@/atoms/Spinner/Spinner', () => {
  return {
    Spinner: (props: Record<string, unknown>) => <div data-testid="spinner" {...props} />,
  };
});

vi.mock('@/libs/logger/logger', () => ({
  Logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

vi.mock('@/molecules/Toaster/toast', () => ({
  toast: mocks.mockToast,
}));

// Mock auth store
vi.mock('@/stores/auth/auth.store', () => ({
  useAuthStore: Object.assign(
    (selector: (state: Record<string, unknown>) => unknown) =>
      selector({
        hasHydrated: mocks.hasHydrated,
        session: mocks.session,
        sessionExport: mocks.sessionExport,
        currentUserPubky: mocks.currentUserPubky,
      }),
    {
      getState: () => ({
        setShowSignInDialog: mocks.mockSetShowSignInDialog,
      }),
    },
  ),
}));
vi.mock('@/stores/migration/migration.store', () => ({
  useMigrationStore: Object.assign(
    (selector: (state: Record<string, unknown>) => unknown) => selector({ wasDbReset: mocks.wasDbReset }),
    {
      getState: () => ({ reset: mocks.resetMigrationStore, wasDbReset: mocks.wasDbReset }),
    },
  ),
}));
vi.mock('@/controllers/auth/auth', () => ({
  AuthController: {
    restorePersistedSession: mocks.restorePersistedSession,
    subscribeCrossTabSignOut: mocks.subscribeCrossTabSignOut,
    settlePendingGrantKeyCleanup: mocks.settlePendingGrantKeyCleanup,
  },
}));
vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: {
    syncWatchlist: mocks.mockResync,
  },
}));

describe('RouteGuardProvider — migration resync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    window.history.replaceState(null, '', '/');
    window.sessionStorage.clear();
    resetFragmentSessionExportCache();

    // Reset defaults
    mocks.hasHydrated = true;
    mocks.session = {};
    mocks.sessionExport = null;
    mocks.currentUserPubky = 'test-pubky-z32';
    mocks.wasDbReset = false;
    mocks.status = 'AUTHENTICATED';
    mocks.isLoading = false;
    mocks.pathname = '/feed';
    mocks.mockResync.mockReset();
    mocks.mockRouterRefresh.mockReset();
    mocks.resetMigrationStore.mockReset();
    mocks.mockToast.mockReset();
    mocks.mockSetShowSignInDialog.mockReset();
    mocks.restorePersistedSession.mockReset();
    mocks.restorePersistedSession.mockResolvedValue({ status: 'restored' });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('preserves an authenticated destination through profile completion and consumes it once', () => {
    mocks.status = 'NEEDS_PROFILE_CREATION';
    mocks.pathname = '/marketplace/checkout';
    const { rerender } = render(
      <RouteGuardProvider>
        <div>Account content</div>
      </RouteGuardProvider>,
    );
    expect(mocks.mockRouterPush).toHaveBeenCalledWith('/complete-profile');
    expect(window.sessionStorage.getItem('pubky.routeGuard.returnTo')).toBe('/marketplace/checkout');
    mocks.pathname = '/complete-profile';
    rerender(
      <RouteGuardProvider>
        <div>Account content</div>
      </RouteGuardProvider>,
    );
    expect(window.sessionStorage.getItem('pubky.routeGuard.returnTo')).toBe('/marketplace/checkout');
    mocks.mockRouterPush.mockClear();
    mocks.status = 'AUTHENTICATED';
    rerender(
      <RouteGuardProvider>
        <div>Account content</div>
      </RouteGuardProvider>,
    );
    expect(mocks.mockRouterPush).toHaveBeenCalledExactlyOnceWith('/marketplace/checkout');
    expect(window.sessionStorage.getItem('pubky.routeGuard.returnTo')).toBeNull();
    mocks.pathname = '/marketplace/checkout';
    rerender(
      <RouteGuardProvider>
        <div>Account content</div>
      </RouteGuardProvider>,
    );
    expect(mocks.mockRouterPush).toHaveBeenCalledTimes(1);
  });

  it('keeps the query of a guarded deep link through profile completion', () => {
    mocks.status = 'NEEDS_PROFILE_CREATION';
    mocks.pathname = '/marketplace/checkout';
    window.history.replaceState(null, '', '/marketplace/checkout?offer=fictional-offer');
    const { rerender } = render(
      <RouteGuardProvider>
        <div>Account content</div>
      </RouteGuardProvider>,
    );
    expect(mocks.mockRouterPush).toHaveBeenCalledWith('/complete-profile');
    expect(window.sessionStorage.getItem('pubky.routeGuard.returnTo')).toBe(
      '/marketplace/checkout?offer=fictional-offer',
    );
    mocks.pathname = '/complete-profile';
    window.history.replaceState(null, '', '/complete-profile');
    mocks.mockRouterPush.mockClear();
    mocks.status = 'AUTHENTICATED';
    rerender(
      <RouteGuardProvider>
        <div>Account content</div>
      </RouteGuardProvider>,
    );
    expect(mocks.mockRouterPush).toHaveBeenCalledExactlyOnceWith('/marketplace/checkout?offer=fictional-offer');
    mocks.pathname = '/marketplace/checkout';
    window.history.replaceState(null, '', '/marketplace/checkout?offer=fictional-offer');
    rerender(
      <RouteGuardProvider>
        <div>Account content</div>
      </RouteGuardProvider>,
    );
    expect(mocks.mockRouterPush).toHaveBeenCalledTimes(1);
  });

  it('does not attach a query that belongs to another location', () => {
    mocks.status = 'NEEDS_PROFILE_CREATION';
    mocks.pathname = '/marketplace/checkout';
    window.history.replaceState(null, '', '/marketplace?offer=fictional-offer');
    render(
      <RouteGuardProvider>
        <div>Account content</div>
      </RouteGuardProvider>,
    );
    expect(window.sessionStorage.getItem('pubky.routeGuard.returnTo')).toBe('/marketplace/checkout');
  });

  it.each(['UNAUTHENTICATED', 'AUTHENTICATED'])('does not render completion for %s', (status) => {
    mocks.status = status;
    mocks.pathname = '/complete-profile';
    render(
      <RouteGuardProvider>
        <div>Profile form</div>
      </RouteGuardProvider>,
    );
    expect(screen.queryByText('Profile form')).not.toBeInTheDocument();
  });

  it('retries a pending grant-key cleanup once the auth store has hydrated', async () => {
    mocks.hasHydrated = false;
    const { rerender } = render(
      <RouteGuardProvider>
        <div>Protected Content</div>
      </RouteGuardProvider>,
    );
    expect(mocks.settlePendingGrantKeyCleanup).not.toHaveBeenCalled();

    mocks.hasHydrated = true;
    rerender(
      <RouteGuardProvider>
        <div>Protected Content</div>
      </RouteGuardProvider>,
    );
    await act(async () => {
      await vi.runAllTimersAsync();
    });

    expect(mocks.settlePendingGrantKeyCleanup).toHaveBeenCalledTimes(1);
  });

  it('syncs the private watchlist when wasDbReset is true and user is authenticated', async () => {
    mocks.wasDbReset = true;
    mocks.mockResync.mockResolvedValue(undefined);

    render(
      <RouteGuardProvider>
        <div>Protected Content</div>
      </RouteGuardProvider>,
    );

    await act(async () => {
      await vi.runAllTimersAsync();
    });

    expect(mocks.mockResync).toHaveBeenCalledWith();
  });

  it('waits for the restored grant before syncing a persisted identity', async () => {
    mocks.wasDbReset = true;
    mocks.session = null;
    mocks.isLoading = true;
    mocks.mockResync.mockResolvedValue(undefined);
    const children = <div>Market</div>;
    const view = render(<RouteGuardProvider>{children}</RouteGuardProvider>);
    expect(mocks.mockResync).not.toHaveBeenCalled();
    expect(mocks.resetMigrationStore).not.toHaveBeenCalled();

    mocks.session = {};
    mocks.isLoading = false;
    view.rerender(<RouteGuardProvider>{children}</RouteGuardProvider>);
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(mocks.mockResync).toHaveBeenCalledTimes(1);
  });

  it('keeps the public catalog available during a stalled grant restore after DB recreation', () => {
    mocks.wasDbReset = true;
    mocks.pathname = '/marketplace';
    mocks.isLoading = true;
    mocks.session = null;
    render(
      <RouteGuardProvider>
        <div>Public catalog</div>
      </RouteGuardProvider>,
    );

    expect(screen.getByText('Public catalog')).toBeVisible();
    expect(mocks.mockResync).not.toHaveBeenCalled();
    expect(mocks.resetMigrationStore).not.toHaveBeenCalled();
  });

  it('shows loading spinner while wasDbReset is true', () => {
    mocks.wasDbReset = true;
    mocks.mockResync.mockReturnValue(new Promise(() => {})); // never resolves

    render(
      <RouteGuardProvider>
        <div>Protected Content</div>
      </RouteGuardProvider>,
    );

    expect(screen.getByTestId('spinner')).toBeInTheDocument();
    expect(screen.queryByText('Protected Content')).not.toBeInTheDocument();
  });

  it('resets wasDbReset to false after resync completes', async () => {
    mocks.wasDbReset = true;
    mocks.mockResync.mockResolvedValue(undefined);

    render(
      <RouteGuardProvider>
        <div>Protected Content</div>
      </RouteGuardProvider>,
    );

    await act(async () => {
      await vi.runAllTimersAsync();
    });

    expect(mocks.resetMigrationStore).toHaveBeenCalled();
  });

  it('handles resync errors gracefully — logs warning, does not throw, still resets flag', async () => {
    mocks.wasDbReset = true;
    mocks.mockResync.mockRejectedValue(new Error('resync failed'));

    render(
      <RouteGuardProvider>
        <div>Protected Content</div>
      </RouteGuardProvider>,
    );

    await act(async () => {
      await vi.runAllTimersAsync();
    });

    // Should have logged a warning
    expect(Logger.warn).toHaveBeenCalledWith(
      'Migration re-sync degraded',
      expect.objectContaining({
        error: expect.any(Error),
        pubky: 'test-pubky-z32',
      }),
    );

    // Flag should still be reset
    expect(mocks.resetMigrationStore).toHaveBeenCalled();
  });

  it('resync exceeding 10s times out without crashing', async () => {
    mocks.wasDbReset = true;
    // resync never resolves — the timeout will fire
    mocks.mockResync.mockReturnValue(new Promise(() => {}));

    render(
      <RouteGuardProvider>
        <div>Protected Content</div>
      </RouteGuardProvider>,
    );

    // Advance past the 10s timeout
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_001);
    });

    // Timeout should trigger the catch path with a warning
    expect(Logger.warn).toHaveBeenCalledWith(
      'Migration re-sync degraded',
      expect.objectContaining({
        error: expect.any(Error),
      }),
    );

    // Flag should be reset in finally
    expect(mocks.resetMigrationStore).toHaveBeenCalled();
  });

  it('does NOT call resync when currentUserPubky is falsy', async () => {
    mocks.wasDbReset = true;
    mocks.currentUserPubky = null;

    render(
      <RouteGuardProvider>
        <div>Protected Content</div>
      </RouteGuardProvider>,
    );

    await act(async () => {
      await vi.runAllTimersAsync();
    });

    expect(mocks.mockResync).not.toHaveBeenCalled();
    // Should still reset wasDbReset since no user is logged in
    expect(mocks.resetMigrationStore).toHaveBeenCalled();
  });

  it('does NOT call resync when wasDbReset is false', async () => {
    mocks.wasDbReset = false;

    render(
      <RouteGuardProvider>
        <div>Protected Content</div>
      </RouteGuardProvider>,
    );

    await act(async () => {
      await vi.runAllTimersAsync();
    });

    expect(mocks.mockResync).not.toHaveBeenCalled();
    expect(mocks.resetMigrationStore).not.toHaveBeenCalled();
  });

  it('does NOT call resync twice when effect re-fires via dependency change mid-resync', async () => {
    mocks.wasDbReset = true;
    mocks.mockResync.mockReturnValue(new Promise(() => {})); // never resolves — resync stays in-flight

    const { rerender } = render(
      <RouteGuardProvider>
        <div>Protected Content</div>
      </RouteGuardProvider>,
    );

    // First fire: resync is now running
    expect(mocks.mockResync).toHaveBeenCalledTimes(1);

    // Simulate a dependency change that would re-fire the effect (e.g. hasHydrated toggles)
    mocks.hasHydrated = false;
    rerender(
      <RouteGuardProvider>
        <div>Protected Content</div>
      </RouteGuardProvider>,
    );
    mocks.hasHydrated = true;
    rerender(
      <RouteGuardProvider>
        <div>Protected Content</div>
      </RouteGuardProvider>,
    );

    // The ref guard should prevent a second call while the first is still pending
    expect(mocks.mockResync).toHaveBeenCalledTimes(1);
  });

  it('does NOT call resync twice when effect re-fires (StrictMode guard)', async () => {
    mocks.wasDbReset = true;
    mocks.mockResync.mockResolvedValue(undefined);

    render(
      <React.StrictMode>
        <RouteGuardProvider>
          <div>Protected Content</div>
        </RouteGuardProvider>
      </React.StrictMode>,
    );

    await act(async () => {
      await vi.runAllTimersAsync();
    });

    expect(mocks.mockResync).toHaveBeenCalledTimes(1);
  });

  it('shows loading text when wasDbReset is true', () => {
    mocks.wasDbReset = true;
    mocks.mockResync.mockReturnValue(new Promise(() => {}));

    render(
      <RouteGuardProvider>
        <div>Protected Content</div>
      </RouteGuardProvider>,
    );

    expect(screen.getByText('Loading...')).toBeInTheDocument();
  });

  it('shows redirecting text when route is inaccessible and not loading', () => {
    mocks.wasDbReset = false;
    mocks.isLoading = false;
    mocks.pathname = '/settings';
    mocks.status = 'UNAUTHENTICATED';

    render(
      <RouteGuardProvider>
        <div>Protected Content</div>
      </RouteGuardProvider>,
    );

    expect(screen.getByText('Redirecting...')).toBeInTheDocument();
  });

  it('allows unauthenticated users to render core explore routes after auth loading resolves', () => {
    mocks.status = 'UNAUTHENTICATED';
    mocks.isLoading = false;
    mocks.currentUserPubky = null;
    mocks.pathname = '/home';

    render(
      <RouteGuardProvider>
        <div>Explore Content</div>
      </RouteGuardProvider>,
    );

    expect(screen.getByText('Explore Content')).toBeInTheDocument();
    expect(mocks.mockRouterPush).not.toHaveBeenCalled();
  });

  it('allows unauthenticated users to render the collections overview after auth loading resolves', () => {
    mocks.status = 'UNAUTHENTICATED';
    mocks.isLoading = false;
    mocks.currentUserPubky = null;
    mocks.pathname = '/collections';

    render(
      <RouteGuardProvider>
        <div>Collections Content</div>
      </RouteGuardProvider>,
    );

    expect(screen.getByText('Collections Content')).toBeInTheDocument();
    expect(mocks.mockRouterPush).not.toHaveBeenCalled();
  });

  it('allows unauthenticated users to render a single collection page', () => {
    mocks.status = 'UNAUTHENTICATED';
    mocks.isLoading = false;
    mocks.currentUserPubky = null;
    mocks.pathname = '/collections/o1gg96ewuojmopcjbz8895478wdtxtzzber7aezq6ror5a91j7dy/0034BBBDFK83G';

    render(
      <RouteGuardProvider>
        <div>Single Collection Content</div>
      </RouteGuardProvider>,
    );

    expect(screen.getByText('Single Collection Content')).toBeInTheDocument();
    expect(mocks.mockRouterPush).not.toHaveBeenCalled();
  });

  it('still protects collections bookmarks for unauthenticated users', () => {
    mocks.status = 'UNAUTHENTICATED';
    mocks.isLoading = false;
    mocks.currentUserPubky = null;
    mocks.pathname = '/collections/bookmarks';

    render(
      <RouteGuardProvider>
        <div>Bookmarks Content</div>
      </RouteGuardProvider>,
    );

    expect(screen.getByText('Redirecting...')).toBeInTheDocument();
    expect(screen.queryByText('Bookmarks Content')).not.toBeInTheDocument();
  });

  it('allows authenticated users to render collections bookmarks via prefix matching', () => {
    mocks.status = 'AUTHENTICATED';
    mocks.isLoading = false;
    mocks.currentUserPubky = 'test-pubky-z32';
    mocks.pathname = '/collections/bookmarks';

    render(
      <RouteGuardProvider>
        <div>Bookmarks Content</div>
      </RouteGuardProvider>,
    );

    expect(screen.getByText('Bookmarks Content')).toBeInTheDocument();
    expect(mocks.mockRouterPush).not.toHaveBeenCalled();
  });

  it('still protects bookmarks for unauthenticated users', () => {
    mocks.status = 'UNAUTHENTICATED';
    mocks.isLoading = false;
    mocks.currentUserPubky = null;
    mocks.pathname = '/bookmarks';

    render(
      <RouteGuardProvider>
        <div>Bookmarks Content</div>
      </RouteGuardProvider>,
    );

    expect(screen.getByText('Redirecting...')).toBeInTheDocument();
    expect(screen.queryByText('Bookmarks Content')).not.toBeInTheDocument();
  });

  it('keeps profileless users on completion instead of core explore routes', () => {
    mocks.status = 'NEEDS_PROFILE_CREATION';
    mocks.isLoading = false;
    mocks.pathname = '/home';

    render(
      <RouteGuardProvider>
        <div>Explore Content</div>
      </RouteGuardProvider>,
    );

    expect(screen.getByText('Redirecting...')).toBeInTheDocument();
    expect(screen.queryByText('Explore Content')).not.toBeInTheDocument();
    expect(mocks.mockRouterPush).toHaveBeenCalledWith('/complete-profile');
  });
});

describe('RouteGuardProvider — return path', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState(null, '', '/');
    window.sessionStorage.clear();
    resetFragmentSessionExportCache();
    mocks.hasHydrated = true;
    mocks.session = null;
    mocks.sessionExport = null;
    mocks.currentUserPubky = null;
    mocks.wasDbReset = false;
    mocks.status = 'UNAUTHENTICATED';
    mocks.isLoading = false;
    mocks.pathname = '/marketplace/orders';
  });

  it('redirects an unauthenticated marketplace deep link then returns there after sign-in', () => {
    const { rerender } = render(
      <RouteGuardProvider>
        <div>Marketplace Orders</div>
      </RouteGuardProvider>,
    );

    expect(screen.getByText('Redirecting...')).toBeInTheDocument();
    expect(mocks.mockRouterPush).toHaveBeenCalledWith('/marketplace');
    expect(mocks.mockSetShowSignInDialog).toHaveBeenCalledTimes(1);
    expect(mocks.mockSetShowSignInDialog).toHaveBeenCalledWith(true);
    expect(mocks.mockToast).not.toHaveBeenCalledWith({
      variant: 'info',
      description: 'Sign in to open that page.',
    });

    mocks.mockRouterPush.mockClear();
    mocks.status = 'AUTHENTICATED';
    mocks.session = {};
    mocks.currentUserPubky = 'test-pubky-z32';
    mocks.pathname = '/marketplace';

    rerender(
      <RouteGuardProvider>
        <div>Sign In</div>
      </RouteGuardProvider>,
    );

    expect(mocks.mockRouterPush).toHaveBeenCalledWith('/marketplace/orders');
    expect(window.sessionStorage.getItem('pubky.routeGuard.returnTo')).toBeNull();
  });

  it.each(['/marketplace/cart', '/marketplace/sell', '/marketplace/offers'])(
    'opens sign-in and stores return-to for unauthenticated %s',
    (pathname) => {
      mocks.pathname = pathname;
      const protectedContent = `Protected ${pathname}`;

      render(
        <RouteGuardProvider>
          <div>{protectedContent}</div>
        </RouteGuardProvider>,
      );

      expect(mocks.mockRouterPush).toHaveBeenCalledWith('/marketplace');
      expect(mocks.mockSetShowSignInDialog).toHaveBeenCalledTimes(1);
      expect(mocks.mockSetShowSignInDialog).toHaveBeenCalledWith(true);
      expect(mocks.mockToast).not.toHaveBeenCalledWith({
        variant: 'info',
        description: 'Sign in to open that page.',
      });
      expect(window.sessionStorage.getItem('pubky.routeGuard.returnTo')).toBe(pathname);
      expect(screen.queryByText(protectedContent)).not.toBeInTheDocument();
    },
  );

  it('keeps the base redirect and toast for unauthenticated non-marketplace routes', () => {
    mocks.pathname = '/settings';

    render(
      <RouteGuardProvider>
        <div>Settings Content</div>
      </RouteGuardProvider>,
    );

    expect(mocks.mockRouterPush).toHaveBeenCalledWith('/login');
    expect(mocks.mockToast).toHaveBeenCalledWith({
      variant: 'info',
      description: 'Sign in to open that page.',
    });
    expect(mocks.mockSetShowSignInDialog).not.toHaveBeenCalled();
    expect(screen.queryByText('Settings Content')).not.toBeInTheDocument();
  });

  it('does not notify an authenticated marketplace route', () => {
    mocks.status = 'AUTHENTICATED';
    mocks.currentUserPubky = 'test-pubky-z32';
    mocks.session = {};
    mocks.pathname = '/marketplace/cart';

    render(
      <RouteGuardProvider>
        <div>Marketplace</div>
      </RouteGuardProvider>,
    );

    expect(mocks.mockRouterPush).not.toHaveBeenCalled();
    expect(mocks.mockToast).not.toHaveBeenCalled();
  });

  it('does not navigate to the stored marketplace route on a second sign-in', () => {
    const { rerender } = render(
      <RouteGuardProvider>
        <div>Marketplace Orders</div>
      </RouteGuardProvider>,
    );

    mocks.status = 'AUTHENTICATED';
    mocks.session = {};
    mocks.currentUserPubky = 'test-pubky-z32';
    mocks.pathname = '/login';
    rerender(
      <RouteGuardProvider>
        <div>Sign In</div>
      </RouteGuardProvider>,
    );
    expect(mocks.mockRouterPush).toHaveBeenCalledWith('/marketplace/orders');

    mocks.mockRouterPush.mockClear();
    mocks.status = 'UNAUTHENTICATED';
    mocks.session = null;
    mocks.currentUserPubky = null;
    rerender(
      <RouteGuardProvider>
        <div>Sign In</div>
      </RouteGuardProvider>,
    );

    mocks.status = 'AUTHENTICATED';
    mocks.session = {};
    mocks.currentUserPubky = 'test-pubky-z32';
    rerender(
      <RouteGuardProvider>
        <div>Sign In</div>
      </RouteGuardProvider>,
    );

    expect(mocks.mockRouterPush).not.toHaveBeenCalledWith('/marketplace/orders');
  });

  it('after restore with a stored return path, navigates once to that path', () => {
    window.sessionStorage.setItem('pubky.routeGuard.returnTo', '/marketplace/orders');
    mocks.status = 'AUTHENTICATED';
    mocks.session = {};
    mocks.currentUserPubky = 'test-pubky-z32';
    mocks.pathname = '/login';

    render(
      <RouteGuardProvider>
        <div>Sign In</div>
      </RouteGuardProvider>,
    );

    expect(mocks.mockRouterPush).toHaveBeenCalledTimes(1);
    expect(mocks.mockRouterPush).toHaveBeenCalledWith('/marketplace/orders');
    expect(window.sessionStorage.getItem('pubky.routeGuard.returnTo')).toBeNull();
  });

  it('after restore with no stored return path, navigates once to the authenticated default', () => {
    mocks.status = 'AUTHENTICATED';
    mocks.session = {};
    mocks.currentUserPubky = 'test-pubky-z32';
    mocks.pathname = '/login';

    render(
      <RouteGuardProvider>
        <div>Sign In</div>
      </RouteGuardProvider>,
    );

    expect(mocks.mockRouterPush).toHaveBeenCalledTimes(1);
    expect(mocks.mockRouterPush).toHaveBeenCalledWith('/feed');
  });
});

describe('RouteGuardProvider — session restore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState(null, '', '/');
    window.sessionStorage.clear();
    resetFragmentSessionExportCache();
    mocks.hasHydrated = true;
    mocks.session = null;
    mocks.sessionExport = 'session-export';
    mocks.currentUserPubky = null;
    mocks.wasDbReset = false;
    mocks.status = 'UNAUTHENTICATED';
    mocks.isLoading = false;
    mocks.pathname = '/home';
    mocks.mockToast.mockReset();
    mocks.restorePersistedSession.mockReset();
    mocks.restorePersistedSession.mockResolvedValue({ status: 'restored' });
  });

  it('toasts when persisted session restore fails for wrong-environment homeserver', async () => {
    mocks.restorePersistedSession.mockRejectedValue(
      Err.auth(AuthErrorCode.WRONG_ENVIRONMENT_HOMESERVER, 'wrong env', {
        service: ErrorService.Homeserver,
        operation: 'assertUserHomeserverAllowed',
      }),
    );

    render(
      <RouteGuardProvider>
        <div>Protected Content</div>
      </RouteGuardProvider>,
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.mockToast).toHaveBeenCalledWith({
      variant: 'error',
      description: 'This key is linked to a different homeserver. Use a production account on this site.',
    });
    expect(Logger.error).not.toHaveBeenCalled();
  });

  it('does not start a second restore when sessionExport flips during an in-flight restore', async () => {
    let resolveRestore: ((value: { status: 'restored' }) => void) | undefined;
    mocks.restorePersistedSession.mockReturnValue(
      new Promise<{ status: 'restored' }>((resolve) => {
        resolveRestore = resolve;
      }),
    );
    mocks.sessionExport = 'session-export';

    const { rerender } = render(
      <RouteGuardProvider>
        <div>Explore Content</div>
      </RouteGuardProvider>,
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.restorePersistedSession).toHaveBeenCalledOnce();

    mocks.sessionExport = null;
    rerender(
      <RouteGuardProvider>
        <div>Explore Content</div>
      </RouteGuardProvider>,
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.restorePersistedSession).toHaveBeenCalledOnce();

    await act(async () => {
      resolveRestore?.({ status: 'restored' });
    });
  });

  it('does not restore after logout when no credentials are persisted', async () => {
    mocks.sessionExport = null;

    render(
      <RouteGuardProvider>
        <div>Explore Content</div>
      </RouteGuardProvider>,
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.restorePersistedSession).not.toHaveBeenCalled();
    expect(screen.getByText('Explore Content')).toBeInTheDocument();
    expect(mocks.mockRouterPush).not.toHaveBeenCalled();
  });

  it('does not restore a retired cookie fragment after logout', async () => {
    mocks.sessionExport = null;
    window.history.replaceState(null, '', '/#s=pending-session-export');

    render(
      <RouteGuardProvider>
        <div>Explore Content</div>
      </RouteGuardProvider>,
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.restorePersistedSession).not.toHaveBeenCalled();
  });

  it('reaches terminal unauthenticated UI after a deferred persist restore without looping', async () => {
    mocks.session = null;
    mocks.sessionExport = 'session-export';
    mocks.status = 'UNAUTHENTICATED';
    mocks.isLoading = false;
    mocks.pathname = '/home';
    mocks.restorePersistedSession.mockResolvedValue({ status: 'deferred' });

    const { rerender } = render(
      <RouteGuardProvider>
        <div>Explore Content</div>
      </RouteGuardProvider>,
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.restorePersistedSession).toHaveBeenCalledOnce();
    expect(screen.getByText('Explore Content')).toBeInTheDocument();
    expect(mocks.mockRouterPush).not.toHaveBeenCalled();

    rerender(
      <RouteGuardProvider>
        <div>Explore Content</div>
      </RouteGuardProvider>,
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.restorePersistedSession).toHaveBeenCalledOnce();
    expect(screen.getByText('Explore Content')).toBeInTheDocument();
  });

  it('redirects a deferred unauthenticated user off a protected route without a restore loop', async () => {
    mocks.session = null;
    mocks.sessionExport = 'session-export';
    mocks.status = 'UNAUTHENTICATED';
    mocks.isLoading = false;
    mocks.pathname = '/feed';
    mocks.restorePersistedSession.mockResolvedValue({ status: 'deferred' });

    render(
      <RouteGuardProvider>
        <div>Protected Content</div>
      </RouteGuardProvider>,
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.restorePersistedSession).toHaveBeenCalledOnce();
    expect(screen.getByText('Redirecting...')).toBeInTheDocument();
    expect(mocks.mockRouterPush).toHaveBeenCalledWith('/login');
    expect(screen.queryByText('Protected Content')).not.toBeInTheDocument();
  });
});

describe('RouteGuardProvider — store mode', () => {
  const STORE_SELLER = 'ybndrfg8ejkmcpqxot1uwisza345h769ybndrfg8ejkmcpqxot1u';
  const STORE_HOME = `/marketplace/shop/${STORE_SELLER}`;

  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState(null, '', '/');
    window.sessionStorage.clear();
    resetFragmentSessionExportCache();
    mocks.hasHydrated = true;
    mocks.session = {};
    mocks.sessionExport = null;
    mocks.currentUserPubky = STORE_SELLER;
    mocks.wasDbReset = false;
    mocks.status = 'AUTHENTICATED';
    mocks.isLoading = false;
    mocks.pathname = '/marketplace/sell';
    mocks.restorePersistedSession.mockResolvedValue({ status: 'restored' });
  });

  afterEach(() => {
    setStoreSeller(undefined);
    setStoreState(undefined);
    mocks.marketplaceHome = '/marketplace';
  });

  const renderGuard = () =>
    render(
      <RouteGuardProvider>
        <div>Selling tools</div>
      </RouteGuardProvider>,
    );

  it('opens the selling tools for the store seller', () => {
    setStoreSeller(STORE_SELLER);
    renderGuard();

    expect(screen.getByText('Selling tools')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Not Found' })).not.toBeInTheDocument();
  });

  it.each(['/marketplace/sell', '/marketplace/dashboard', `/marketplace/listing/${STORE_SELLER}/1/edit`])(
    'shows not found at %s to a signed-in user who is not the store seller',
    (pathname) => {
      setStoreSeller(STORE_SELLER);
      mocks.currentUserPubky = 'b'.repeat(52);
      mocks.pathname = pathname;
      renderGuard();

      expect(screen.getByRole('heading', { name: 'Not Found' })).toBeInTheDocument();
      expect(screen.queryByText('Selling tools')).not.toBeInTheDocument();
      expect(mocks.mockRouterPush).not.toHaveBeenCalled();
    },
  );

  it('serves shared pages to any signed-in user', () => {
    setStoreSeller(STORE_SELLER);
    mocks.currentUserPubky = 'b'.repeat(52);
    mocks.pathname = '/marketplace/cart';
    renderGuard();

    expect(screen.getByText('Selling tools')).toBeInTheDocument();
  });

  it('opens a buyer conversation only with the store seller', () => {
    setStoreSeller(STORE_SELLER);
    mocks.currentUserPubky = 'b'.repeat(52);
    mocks.pathname = `/messages/${STORE_SELLER}`;
    const { unmount } = renderGuard();
    expect(screen.queryByRole('heading', { name: 'Not Found' })).not.toBeInTheDocument();
    unmount();

    mocks.pathname = `/messages/${'c'.repeat(52)}`;
    renderGuard();
    expect(screen.getByRole('heading', { name: 'Not Found' })).toBeInTheDocument();
  });

  it('opens every conversation of the store seller', () => {
    setStoreSeller(STORE_SELLER);
    mocks.pathname = `/messages/${'b'.repeat(52)}`;
    renderGuard();

    expect(screen.queryByRole('heading', { name: 'Not Found' })).not.toBeInTheDocument();
  });

  it('keeps the selling tools open to every seller outside store mode', () => {
    mocks.currentUserPubky = 'b'.repeat(52);
    renderGuard();

    expect(screen.getByText('Selling tools')).toBeInTheDocument();
  });

  it('returns setup through required profile completion', () => {
    setStoreState({ kind: 'unclaimed', claimMode: true });
    mocks.status = 'NEEDS_PROFILE_CREATION';
    mocks.pathname = '/setup';
    const { rerender } = renderGuard();

    expect(mocks.mockRouterPush).toHaveBeenCalledExactlyOnceWith('/complete-profile');
    expect(window.sessionStorage.getItem('pubky.routeGuard.returnTo')).toBe('/setup');

    mocks.pathname = '/complete-profile';
    rerender(
      <RouteGuardProvider>
        <div>Selling tools</div>
      </RouteGuardProvider>,
    );
    expect(screen.getByText('Selling tools')).toBeInTheDocument();

    mocks.status = 'AUTHENTICATED';
    rerender(
      <RouteGuardProvider>
        <div>Selling tools</div>
      </RouteGuardProvider>,
    );
    expect(mocks.mockRouterPush).toHaveBeenLastCalledWith('/setup');
    expect(window.sessionStorage.getItem('pubky.routeGuard.returnTo')).toBeNull();
  });

  it('keeps setup open to an unauthenticated visitor', () => {
    setStoreState({ kind: 'unclaimed', claimMode: true });
    mocks.status = 'UNAUTHENTICATED';
    mocks.session = null;
    mocks.currentUserPubky = null;
    mocks.pathname = '/setup';
    renderGuard();

    expect(screen.getByText('Selling tools')).toBeInTheDocument();
    expect(mocks.mockRouterPush).not.toHaveBeenCalled();
  });

  it('does not send the unclaimed holding page through profile completion', () => {
    setStoreState({ kind: 'unclaimed', claimMode: true });
    mocks.status = 'NEEDS_PROFILE_CREATION';
    mocks.pathname = '/';
    renderGuard();

    expect(screen.getByText('Selling tools')).toBeInTheDocument();
    expect(mocks.mockRouterPush).not.toHaveBeenCalled();
  });

  it('redirects an authenticated user on /sign-in to /setup while the store is unclaimed', () => {
    setStoreState({ kind: 'unclaimed', claimMode: true });
    mocks.status = 'AUTHENTICATED';
    mocks.pathname = '/sign-in';
    renderGuard();

    expect(mocks.mockRouterPush).toHaveBeenCalledExactlyOnceWith('/setup');
  });

  it('opens sign-in on the store seller shop for a guest deep link', () => {
    setStoreSeller(STORE_SELLER);
    mocks.marketplaceHome = STORE_HOME;
    mocks.session = null;
    mocks.currentUserPubky = null;
    mocks.status = 'UNAUTHENTICATED';
    renderGuard();

    expect(screen.queryByRole('heading', { name: 'Not Found' })).not.toBeInTheDocument();
    expect(mocks.mockRouterPush).toHaveBeenCalledWith(STORE_HOME);
    expect(mocks.mockSetShowSignInDialog).toHaveBeenCalledWith(true);
    expect(window.sessionStorage.getItem('pubky.routeGuard.returnTo')).toBe('/marketplace/sell');
  });
});
