import { act, StrictMode } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToStaticMarkup, renderToString } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getShopHomeRoute } from '@/app/routes';
import { STORE_STATE_WINDOW_KEY, type StoreState } from '@/config/store-mode';
import { CommerceController } from '@/controllers/commerce/commerce';
import { useCanSellHere } from '@/hooks/useCanSellHere/useCanSellHere';
import { PUBKY_RUNTIME_ENV_NAMES } from '@/libs/runtime-config/runtime-config.schema';
import { Logo } from '@/molecules/Logo/Logo';
import { MarketplaceFinishSetupPanel } from '@/organisms/Marketplace/MarketplaceFinishSetupPanel';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useStoreSetupStore } from '@/stores/storeSetup/storeSetup.store';
import { SignInPage } from '@/templates/Auth/SignInPage/SignInPage';
import { setStoreMode, setStoreSeller, setStoreState } from '@/test-utils/store-mode';
import { StoreStateProvider, useStoreSeller, useStoreState } from './StoreStateProvider';

const SELLER = 'ybndrfg8ejkmcpqxot1uwisza345h769ybndrfg8ejkmcpqxot1u';
const BUYER = 'o'.repeat(52);

vi.mock('next/navigation', () => ({
  usePathname: () => '/marketplace/orders',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock('next/image', () => ({
  default: ({
    src,
    alt,
    width,
    height,
    className,
  }: {
    src: string;
    alt: string;
    width: number;
    height: number;
    className?: string;
  }) => <img src={src} alt={alt} width={width} height={height} className={className} />,
}));
vi.mock('@/providers/ShopHostSessionProvider/ShopHostSessionProvider', () => ({
  useIsShopHosted: () => false,
}));
vi.mock('@/organisms/SignIn/SignIn', () => ({
  SignInContent: ({ showPassport = true }: { showPassport?: boolean }) => (
    <div data-testid="sign-in-content" data-show-passport={String(showPassport)} />
  ),
  SignInFooter: () => null,
}));
vi.mock('@/organisms/SignInNavigation/SignInNavigation', () => ({
  SignInNavigation: () => null,
}));
vi.mock('@/config/base-path', () => ({
  getShopBaseUrl: () => 'https://shop.example',
  withBasePath: (value: string) => value,
}));
vi.mock('@/molecules/Toaster/toast', () => ({ toast: vi.fn() }));

function Probe() {
  const state = useStoreState();
  const seller = useStoreSeller();
  return <a href={getShopHomeRoute(state)}>{`${state.kind}:${seller ?? 'none'}`}</a>;
}

function CanSellProbe() {
  const canSell = useCanSellHere();
  return <div data-testid="can-sell">{String(canSell)}</div>;
}

function enableClaimModeEnv() {
  setStoreMode('single_seller');
  process.env[PUBKY_RUNTIME_ENV_NAMES.marketplaceGrantSessionEnabled] = 'true';
  process.env[PUBKY_RUNTIME_ENV_NAMES.marketplaceUrl] = 'https://marketplace.example.com';
}

function createTestQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity },
    },
  });
}

async function hydrateInClaimMode(state: StoreState, ui: React.ReactNode) {
  enableClaimModeEnv();
  // Server render has no window.__PUBKY_STORE__; without StoreStateProvider, getStoreState() falls back to unavailable.
  delete window[STORE_STATE_WINDOW_KEY];
  const ssrClient = createTestQueryClient();
  const ssrHtml = renderToString(
    <StrictMode>
      <QueryClientProvider client={ssrClient}>
        <StoreStateProvider state={state}>{ui}</StoreStateProvider>
      </QueryClientProvider>
    </StrictMode>,
  );

  // Browser inline script populates window.__PUBKY_STORE__ before React hydrates.
  window[STORE_STATE_WINDOW_KEY] = {
    kind: state.kind,
    seller: state.kind === 'claimed' ? state.seller : null,
    source: state.kind === 'claimed' ? state.source : null,
    claimMode: state.kind === 'off' ? false : state.claimMode,
  };

  const container = document.createElement('div');
  container.innerHTML = ssrHtml;
  document.body.appendChild(container);

  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const recoverableErrors: unknown[] = [];

  const clientQueryClient = createTestQueryClient();
  let root: ReturnType<typeof hydrateRoot> | null = null;
  await act(async () => {
    root = hydrateRoot(
      container,
      <StrictMode>
        <QueryClientProvider client={clientQueryClient}>
          <StoreStateProvider state={state}>{ui}</StoreStateProvider>
        </QueryClientProvider>
      </StrictMode>,
      {
        onRecoverableError: (error) => {
          recoverableErrors.push(error);
        },
      },
    );
  });

  return {
    ssrHtml,
    container,
    recoverableErrors,
    consoleError,
    consoleWarn,
    cleanup: async () => {
      await act(async () => {
        root?.unmount();
      });
      ssrClient.clear();
      clientQueryClient.clear();
      container.remove();
      consoleError.mockRestore();
      consoleWarn.mockRestore();
    },
  };
}

describe('StoreStateProvider', () => {
  beforeEach(() => {
    useAuthStore.setState({ currentUserPubky: null });
    useStoreSetupStore.getState().reset();
    vi.spyOn(CommerceController, 'getShop').mockResolvedValue(null);
    vi.spyOn(CommerceController, 'refreshShop').mockImplementation(() => new Promise(() => undefined));
  });

  afterEach(() => {
    setStoreSeller(undefined);
    setStoreMode(undefined);
    setStoreState(undefined);
    delete process.env[PUBKY_RUNTIME_ENV_NAMES.marketplaceGrantSessionEnabled];
    delete process.env[PUBKY_RUNTIME_ENV_NAMES.marketplaceUrl];
    delete window[STORE_STATE_WINDOW_KEY];
    useAuthStore.setState({ currentUserPubky: null });
    useStoreSetupStore.getState().reset();
    vi.restoreAllMocks();
  });

  it('supplies request-scoped claim state during SSR without relying on window globals', () => {
    enableClaimModeEnv();
    delete window[STORE_STATE_WINDOW_KEY];
    const claimed: StoreState = { kind: 'claimed', seller: SELLER, source: 'claim', claimMode: true };
    const html = renderToStaticMarkup(
      <StoreStateProvider state={claimed}>
        <Probe />
      </StoreStateProvider>,
    );
    expect(html).toContain(`href="/marketplace/shop/${SELLER}"`);
    expect(html).toContain(`claimed:${SELLER}`);
  });

  it('falls back to getStoreState() outside the provider', () => {
    setStoreState({ kind: 'claimed', seller: SELLER, source: 'pinned', claimMode: false });
    const html = renderToStaticMarkup(<Probe />);
    expect(html).toContain(`href="/marketplace/shop/${SELLER}"`);
    expect(html).toContain(`claimed:${SELLER}`);
  });

  it('keeps Logo (StoreLogo) and guest selling gate SSR/hydration identical in a claimed claim-mode store', async () => {
    const claimed: StoreState = { kind: 'claimed', seller: SELLER, source: 'claim', claimMode: true };
    const hydrated = await hydrateInClaimMode(
      claimed,
      <>
        <Logo />
        <CanSellProbe />
      </>,
    );

    try {
      expect(hydrated.ssrHtml).toContain(`href="/marketplace/shop/${SELLER}"`);
      expect(hydrated.ssrHtml).toContain('data-testid="store-logo"');
      expect(hydrated.ssrHtml).toContain('data-testid="can-sell">false<');
      expect(hydrated.recoverableErrors).toEqual([]);
      expect(hydrated.consoleError).not.toHaveBeenCalled();
      expect(hydrated.consoleWarn).not.toHaveBeenCalled();
      expect(hydrated.container.querySelector('a[data-cy="header-logo"]')?.getAttribute('href')).toBe(
        `/marketplace/shop/${SELLER}`,
      );
      expect(hydrated.container.querySelector('[data-testid="store-logo"]')).not.toBeNull();
      expect(hydrated.container.querySelector('[data-testid="can-sell"]')?.textContent).toBe('false');
    } finally {
      await hydrated.cleanup();
    }
  });

  it('supplies request-scoped claim state to MarketplaceFinishSetupPanel and useCanSellHere without window globals', () => {
    enableClaimModeEnv();
    delete window[STORE_STATE_WINDOW_KEY];
    const claimed: StoreState = { kind: 'claimed', seller: SELLER, source: 'claim', claimMode: true };

    useAuthStore.setState({ currentUserPubky: SELLER });
    render(
      <StoreStateProvider state={claimed}>
        <MarketplaceFinishSetupPanel catalogEmpty />
      </StoreStateProvider>,
    );
    expect(screen.getByRole('heading', { name: 'Finish setting up your shop' })).toBeInTheDocument();

    const sellerGate = renderHook(() => useCanSellHere(), {
      wrapper: ({ children }) => <StoreStateProvider state={claimed}>{children}</StoreStateProvider>,
    });
    expect(sellerGate.result.current).toBe(true);

    useAuthStore.setState({ currentUserPubky: BUYER });
    const buyerGate = renderHook(() => useCanSellHere(), {
      wrapper: ({ children }) => <StoreStateProvider state={claimed}>{children}</StoreStateProvider>,
    });
    expect(buyerGate.result.current).toBe(false);
  });

  it.each([
    { label: 'unclaimed', state: { kind: 'unclaimed', claimMode: true } as StoreState, expectedPassport: 'false' },
    {
      label: 'claimed',
      state: { kind: 'claimed', seller: SELLER, source: 'claim', claimMode: true } as StoreState,
      expectedPassport: 'true',
    },
  ])(
    'keeps SignInPage Passport visibility identical across SSR and hydration while $label',
    async ({ state, expectedPassport }) => {
      const hydrated = await hydrateInClaimMode(state, <SignInPage />);

      try {
        expect(hydrated.ssrHtml).toContain(`data-show-passport="${expectedPassport}"`);
        expect(hydrated.recoverableErrors).toEqual([]);
        expect(hydrated.consoleError).not.toHaveBeenCalled();
        expect(hydrated.consoleWarn).not.toHaveBeenCalled();
        expect(
          hydrated.container.querySelector('[data-testid="sign-in-content"]')?.getAttribute('data-show-passport'),
        ).toBe(expectedPassport);
      } finally {
        await hydrated.cleanup();
      }
    },
  );
});
