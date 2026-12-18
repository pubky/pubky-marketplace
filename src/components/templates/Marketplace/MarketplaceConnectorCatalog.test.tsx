import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MARKETPLACE_ROUTES } from '@/app/routes';
import { CommerceController } from '@/controllers/commerce/commerce';
import { ConnectorsController } from '@/controllers/connectors/connectors';
import { connectorCatalogProductSchema } from '@/libs/commerce/connectors';
import { AuthErrorCode, TimeoutErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import { ErrorService } from '@/libs/error/error.types';
import { useCommerceStore } from '@/stores/commerce/commerce.store';
import { connectorRefusal } from '@/test-utils/connector-errors';
import { connectionFixture } from '@/test-utils/connector-fixtures';
import { MarketplaceConnectorCatalog } from './MarketplaceConnectorCatalog';

const mode = vi.hoisted(() => ({ value: 'transaction-service' as string }));

vi.mock('@/config/commerce', async () => {
  const actual = await vi.importActual<typeof import('@/config/commerce')>('@/config/commerce');
  return { ...actual, getCommerceAdapterMode: () => mode.value };
});

vi.mock('@/stores/auth/auth.store', () => ({
  useAuthStore: (selector: (state: { currentUserPubky: string }) => unknown) =>
    selector({ currentUserPubky: 'y'.repeat(52) }),
}));

vi.mock('@/organisms/Marketplace/MarketplaceContentLayout', () => ({
  MarketplaceContentLayout: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));

vi.mock('@/organisms/Marketplace/MarketplaceSectionNav', () => ({ MarketplaceSectionNav: () => null }));

vi.mock('@/organisms/Marketplace/MarketplaceSessionRequiredCard', () => ({
  MarketplaceSessionRequiredCard: () => <div data-testid="session-required" />,
}));

vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: { inventoryImportDefaults: vi.fn() },
}));

vi.mock('@/controllers/connectors/connectors', () => ({
  ConnectorsController: {
    fetchConnections: vi.fn(),
    fetchSelectedProducts: vi.fn(),
    fetchAlerts: vi.fn(async () => []),
    fetchSelection: vi.fn(),
    fetchMappings: vi.fn(),
    fetchCatalogPage: vi.fn(),
    commitSelection: vi.fn(),
    commitVariantMode: vi.fn(),
  },
}));

vi.mock('@/molecules/Toaster/toast', () => ({ toast: vi.fn() }));

const CONNECTION = connectionFixture({
  id: 'c1',
  provider: 'woocommerce',
  domain: 'dezentralshop.ch',
  status: 'connected',
  scopes: ['read_write'],
});

const PRODUCTS = [
  connectorCatalogProductSchema.parse({
    providerProductId: '1',
    title: 'Socks bundle',
    variants: [{ providerVariantId: '11', price: { amountMinor: 2500, currency: 'USD', exponent: 2 } }],
  }),
  connectorCatalogProductSchema.parse({
    providerProductId: '2',
    title: 'Notebook',
    variants: [{ providerVariantId: '21', price: { amountMinor: 1800, currency: 'USD', exponent: 2 } }],
  }),
];

describe('MarketplaceConnectorCatalog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mode.value = 'transaction-service';
    useCommerceStore.setState({ marketplaceSession: null });
    vi.mocked(ConnectorsController.fetchConnections).mockResolvedValue([CONNECTION]);
    vi.mocked(ConnectorsController.fetchSelection).mockResolvedValue([]);
    vi.mocked(ConnectorsController.fetchMappings).mockResolvedValue([]);
    vi.mocked(ConnectorsController.fetchCatalogPage).mockResolvedValue({
      kind: 'connector_catalog',
      connectionId: 'c1',
      products: PRODUCTS,
      nextPage: null,
    });
  });

  it('names the store and lists its products', async () => {
    render(<MarketplaceConnectorCatalog connectionId="c1" />);

    expect(await screen.findByTestId('connector-catalog')).toBeInTheDocument();
    expect(screen.getByText(/Choose which products of dezentralshop.ch \(WooCommerce\)/)).toBeInTheDocument();
    expect(screen.getAllByTestId('connector-product')).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Store connections' })).toHaveAttribute(
      'href',
      MARKETPLACE_ROUTES.SETTINGS_STORE_CONNECTIONS,
    );
  });

  it('saves the products the seller ticks', async () => {
    const user = userEvent.setup();
    vi.mocked(ConnectorsController.commitSelection).mockResolvedValue(['2']);
    render(<MarketplaceConnectorCatalog connectionId="c1" />);
    await screen.findByTestId('connector-catalog');

    await user.click(screen.getByRole('checkbox', { name: 'Also publish Notebook on Pubky' }));
    await user.click(screen.getByRole('button', { name: 'Save choice' }));

    await waitFor(() => expect(ConnectorsController.commitSelection).toHaveBeenCalledWith('c1', ['2']));
  });

  it('offers Try again when the first read of the catalog fails, and loads it on the second try', async () => {
    const user = userEvent.setup();
    vi.mocked(ConnectorsController.fetchCatalogPage)
      .mockRejectedValueOnce(connectorRefusal('provider_rate_limited', 429))
      .mockResolvedValue({ kind: 'connector_catalog', connectionId: 'c1', products: PRODUCTS, nextPage: null });
    render(<MarketplaceConnectorCatalog connectionId="c1" />);

    expect(await screen.findByRole('alert')).toHaveTextContent('The store is busy. Wait a minute, then try again.');
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByTestId('connector-catalog')).toBeInTheDocument();
    expect(screen.getAllByTestId('connector-product')).toHaveLength(2);
  });

  it('keeps Publish off while the rest of the catalog is still loading, so only one read of the store runs', async () => {
    let release: (page: unknown) => void = () => {};
    vi.mocked(ConnectorsController.fetchSelection).mockResolvedValue(['2']);
    vi.mocked(ConnectorsController.fetchCatalogPage)
      .mockResolvedValueOnce({ kind: 'connector_catalog', connectionId: 'c1', products: PRODUCTS, nextPage: 'p2' })
      .mockImplementationOnce(() => new Promise((resolve) => (release = resolve)) as never);
    render(<MarketplaceConnectorCatalog connectionId="c1" />);
    await screen.findByTestId('connector-catalog');

    expect(screen.getByRole('button', { name: 'Publish chosen products' })).toBeDisabled();
    expect(screen.getByTestId('connector-import-loading-first')).toBeInTheDocument();

    release({ kind: 'connector_catalog', connectionId: 'c1', products: [], nextPage: null });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Publish chosen products' })).toBeEnabled());
    expect(screen.queryByTestId('connector-import-loading-first')).not.toBeInTheDocument();
  });

  describe('publishing the chosen products', () => {
    it('keeps Publish off until the choice is saved, and says why at each step', async () => {
      const user = userEvent.setup();
      vi.mocked(ConnectorsController.commitSelection).mockResolvedValue(['2']);
      render(<MarketplaceConnectorCatalog connectionId="c1" />);
      await screen.findByTestId('connector-catalog');
      expect(screen.getByRole('button', { name: 'Publish chosen products' })).toBeDisabled();
      expect(screen.getByTestId('connector-import-choose-first')).toHaveTextContent(
        'Choose at least one product and save your choice to publish.',
      );

      await user.click(screen.getByRole('checkbox', { name: 'Also publish Notebook on Pubky' }));

      expect(screen.queryByTestId('connector-import-choose-first')).not.toBeInTheDocument();
      expect(screen.getByTestId('connector-import-save-first')).toHaveTextContent('Save your choice to publish it.');
      expect(screen.getByRole('button', { name: 'Publish chosen products' })).toBeDisabled();

      await user.click(screen.getByRole('button', { name: 'Save choice' }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Publish chosen products' })).toBeEnabled());
      expect(screen.queryByTestId('connector-import-choose-first')).not.toBeInTheDocument();
      expect(screen.queryByTestId('connector-import-save-first')).not.toBeInTheDocument();
    });

    it('immediately shows loading progress while reading chosen products and lets the seller cancel without reloading the catalog', async () => {
      const user = userEvent.setup();
      let capturedSignal: AbortSignal | undefined;
      let reportProgress: ((progress: { page: number; found: number }) => void) | undefined;
      vi.mocked(ConnectorsController.fetchSelection).mockResolvedValue(['2']);
      vi.mocked(ConnectorsController.fetchSelectedProducts).mockImplementation((_id, options) => {
        capturedSignal = options?.signal;
        reportProgress = options?.onProgress;
        return new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      });

      render(<MarketplaceConnectorCatalog connectionId="c1" />);
      await screen.findByTestId('connector-catalog');
      expect(ConnectorsController.fetchCatalogPage).toHaveBeenCalledTimes(1);

      await user.click(screen.getByRole('button', { name: 'Publish chosen products' }));

      expect(await screen.findByTestId('connector-import-loading')).toHaveTextContent(
        'Reading your chosen products from the store.',
      );
      act(() => reportProgress?.({ page: 2, found: 1 }));
      expect(screen.getByTestId('connector-import-loading')).toHaveTextContent(
        'Reading your chosen products from the store (page 2, 1 product found so far).',
      );

      await user.click(screen.getByTestId('connector-import-cancel'));

      expect(capturedSignal?.aborted).toBe(true);
      expect(await screen.findByTestId('connector-catalog')).toBeInTheDocument();
      expect(screen.queryByTestId('connector-import-message')).not.toBeInTheDocument();
      expect(ConnectorsController.fetchCatalogPage).toHaveBeenCalledTimes(1);
    });

    it('returns to the picker with a clear alert when reading chosen products times out or fails', async () => {
      const user = userEvent.setup();
      vi.mocked(ConnectorsController.fetchSelection).mockResolvedValue(['2']);
      vi.mocked(ConnectorsController.fetchSelectedProducts)
        .mockRejectedValueOnce(
          Err.timeout(TimeoutErrorCode.REQUEST_TIMEOUT, 'Request timed out', {
            service: ErrorService.Marketplace,
            operation: 'selectedProducts',
          }),
        )
        .mockRejectedValueOnce(connectorRefusal('provider_unavailable', 502));
      render(<MarketplaceConnectorCatalog connectionId="c1" />);
      await screen.findByTestId('connector-catalog');

      await user.click(screen.getByRole('button', { name: 'Publish chosen products' }));
      expect(await screen.findByTestId('connector-import-message')).toHaveTextContent(
        'Reading your chosen products from the store took too long.',
      );
      expect(screen.getByTestId('connector-catalog')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Publish chosen products' }));
      expect(await screen.findByTestId('connector-import-message')).toHaveTextContent(
        'The chosen products could not be read from your store.',
      );
    });

    it('opens the session prompt when the marketplace session expires during Publish', async () => {
      const user = userEvent.setup();
      vi.mocked(ConnectorsController.fetchSelection).mockResolvedValue(['2']);
      vi.mocked(ConnectorsController.fetchSelectedProducts).mockRejectedValueOnce(
        Err.auth(AuthErrorCode.SESSION_EXPIRED, 'Session expired', {
          service: ErrorService.Marketplace,
          operation: 'getConnectorCatalog',
          context: { statusCode: 401 },
        }),
      );
      render(<MarketplaceConnectorCatalog connectionId="c1" />);
      await screen.findByTestId('connector-catalog');

      await user.click(screen.getByRole('button', { name: 'Publish chosen products' }));

      expect(await screen.findByTestId('session-required')).toBeInTheDocument();
    });

    it('keeps Publish available when a delayed 401 from session A arrives after session B is active', async () => {
      const user = userEvent.setup();
      const seller = 'y'.repeat(52);
      const sessionA = {
        pubky: seller,
        capabilities: '/pub/pubky.app/:rw',
        issuedAt: '2026-12-16T10:00:00.000Z',
        expiresAt: '2026-12-16T11:00:00.000Z',
      };
      const sessionB = {
        pubky: seller,
        capabilities: '/pub/pubky.app/:rw',
        issuedAt: '2026-12-16T10:05:00.000Z',
        expiresAt: '2026-12-16T12:00:00.000Z',
      };
      useCommerceStore.setState({ marketplaceSession: sessionA });
      vi.mocked(ConnectorsController.fetchSelection).mockResolvedValue(['2']);

      let rejectSessionARead: (error: unknown) => void = () => {};
      vi.mocked(ConnectorsController.fetchSelectedProducts).mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectSessionARead = reject;
          }),
      );

      render(<MarketplaceConnectorCatalog connectionId="c1" />);
      await screen.findByTestId('connector-catalog');

      await user.click(screen.getByRole('button', { name: 'Publish chosen products' }));
      expect(await screen.findByTestId('connector-import-loading')).toBeInTheDocument();

      act(() => {
        useCommerceStore.setState({ marketplaceSession: sessionB });
      });

      await act(async () => {
        rejectSessionARead(
          Err.auth(AuthErrorCode.SESSION_EXPIRED, 'Session expired', {
            service: ErrorService.Marketplace,
            operation: 'getConnectorCatalog',
            context: { statusCode: 401 },
          }),
        );
      });

      expect(await screen.findByTestId('connector-catalog')).toBeInTheDocument();
      expect(screen.queryByTestId('session-required')).not.toBeInTheDocument();
      await waitFor(() => expect(screen.getByRole('button', { name: 'Publish chosen products' })).toBeEnabled());
    });

    it('reads the saved choice from the store and opens the settings, filled in from the shop', async () => {
      const user = userEvent.setup();
      vi.mocked(ConnectorsController.fetchSelection).mockResolvedValue(['2']);
      vi.mocked(ConnectorsController.fetchSelectedProducts).mockResolvedValue([
        connectorCatalogProductSchema.parse({ ...PRODUCTS[1], selected: true }),
      ]);
      vi.mocked(CommerceController.inventoryImportDefaults).mockResolvedValue({
        countryCode: 'US',
        shipping: null,
        currency: null,
      });
      render(<MarketplaceConnectorCatalog connectionId="c1" />);
      await screen.findByTestId('connector-catalog');

      await user.click(screen.getByRole('button', { name: 'Publish chosen products' }));

      expect(await screen.findByTestId('connector-import-settings')).toHaveTextContent(
        '1 product from dezentralshop.ch',
      );
      expect(screen.getByLabelText('Ships from (country code)')).toHaveValue('US');
      expect(screen.getByRole('combobox', { name: 'Shipping' })).toHaveTextContent('Choose shipping');

      await user.click(screen.getByRole('button', { name: 'Back to products' }));
      expect(await screen.findByTestId('connector-catalog')).toBeInTheDocument();
    });

    it('shows how the variants become listings on the settings step and switches it before Review import', async () => {
      const user = userEvent.setup();
      vi.mocked(ConnectorsController.fetchSelection).mockResolvedValue(['2']);
      vi.mocked(ConnectorsController.fetchSelectedProducts).mockResolvedValue([
        connectorCatalogProductSchema.parse({
          ...PRODUCTS[1],
          selected: true,
          variants: [
            { providerVariantId: '21', price: { amountMinor: 1800, currency: 'USD', exponent: 2 } },
            { providerVariantId: '22', price: { amountMinor: 1800, currency: 'USD', exponent: 2 } },
            { providerVariantId: '23', price: { amountMinor: 1800, currency: 'USD', exponent: 2 } },
          ],
        }),
      ]);
      vi.mocked(CommerceController.inventoryImportDefaults).mockResolvedValue({
        countryCode: 'US',
        shipping: null,
        currency: null,
      });
      vi.mocked(ConnectorsController.commitVariantMode).mockResolvedValue({
        connection: { ...CONNECTION, variantMode: 'split' },
        unmappedListings: [],
      });
      render(<MarketplaceConnectorCatalog connectionId="c1" />);
      await screen.findByTestId('connector-catalog');
      await user.click(screen.getByRole('button', { name: 'Publish chosen products' }));
      await screen.findByTestId('connector-import-settings');

      expect(screen.getByTestId('connector-import-variant-mode-state')).toHaveTextContent(
        'Sizes and colours stay together as one listing: 1 listing with 3 variants.',
      );

      await user.click(screen.getByRole('switch', { name: 'One listing per size or variant' }));

      expect(ConnectorsController.commitVariantMode).toHaveBeenCalledWith('c1', 'split');
      await waitFor(() =>
        expect(screen.getByTestId('connector-import-variant-mode-state')).toHaveTextContent(
          'Every size or variant becomes its own listing: 3 listings.',
        ),
      );
      expect(screen.getByRole('button', { name: 'Review import' })).toBeInTheDocument();
    });

    it('waits for the saved setting before Review import plans anything', async () => {
      const user = userEvent.setup();
      let settle: (value: { connection: typeof CONNECTION; unmappedListings: never[] }) => void = () => undefined;
      vi.mocked(ConnectorsController.fetchSelection).mockResolvedValue(['2']);
      vi.mocked(ConnectorsController.fetchSelectedProducts).mockResolvedValue([
        connectorCatalogProductSchema.parse({ ...PRODUCTS[1], selected: true }),
      ]);
      vi.mocked(CommerceController.inventoryImportDefaults).mockResolvedValue({
        countryCode: 'US',
        shipping: { mode: 'free', minDays: 3, maxDays: 10 } as never,
        currency: 'USD',
      });
      vi.mocked(ConnectorsController.commitVariantMode).mockImplementation(
        () => new Promise((resolve) => (settle = resolve as typeof settle)),
      );
      render(<MarketplaceConnectorCatalog connectionId="c1" />);
      await screen.findByTestId('connector-catalog');
      await user.click(screen.getByRole('button', { name: 'Publish chosen products' }));
      await screen.findByTestId('connector-import-settings');

      await user.click(screen.getByRole('switch', { name: 'One listing per size or variant' }));
      expect(screen.getByRole('button', { name: 'Review import' })).toBeDisabled();

      await act(async () => settle({ connection: { ...CONNECTION, variantMode: 'split' }, unmappedListings: [] }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Review import' })).toBeEnabled());
      expect(screen.getByRole('switch', { name: 'One listing per size or variant' })).toBeChecked();
    });

    it('says to choose products first when nothing is saved', async () => {
      vi.mocked(ConnectorsController.fetchSelection).mockResolvedValue(['2']);
      vi.mocked(ConnectorsController.fetchSelectedProducts).mockResolvedValue([]);
      render(<MarketplaceConnectorCatalog connectionId="c1" />);
      await screen.findByTestId('connector-catalog');

      await userEvent.setup().click(screen.getByRole('button', { name: 'Publish chosen products' }));

      expect(await screen.findByTestId('connector-import-message')).toHaveTextContent(
        'Choose at least one product and save your choice first.',
      );
    });
  });

  it('says so when the connection is not one of the seller connections', async () => {
    render(<MarketplaceConnectorCatalog connectionId="other" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('This store connection was not found.');
  });

  it('shows the catalog failure instead of an empty list', async () => {
    vi.mocked(ConnectorsController.fetchCatalogPage).mockRejectedValue(connectorRefusal('provider_unavailable', 502));
    render(<MarketplaceConnectorCatalog connectionId="c1" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('The store catalog could not be loaded');
  });
});
