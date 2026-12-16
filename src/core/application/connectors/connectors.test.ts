import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type ConnectorConnection,
  type ConnectorMapping,
  connectorPushSchema,
  SHOPIFY_REQUIRED_SCOPES,
} from '@/libs/commerce/connectors';
import { AppError } from '@/libs/error/error';
import { Logger } from '@/libs/logger/logger';
import { MarketplaceConnectorsService } from '@/services/marketplace/marketplace-connectors';
import { connectorRefusal } from '@/test-utils/connector-errors';
import { connectionFixture } from '@/test-utils/connector-fixtures';
import { ConnectorsApplication } from './connectors';

const ACTOR = 'y'.repeat(52);
const ID = '11111111-1111-4111-8111-111111111111';

function connection(overrides: Record<string, unknown> = {}): ConnectorConnection {
  return connectionFixture({
    id: ID,
    provider: 'woocommerce',
    domain: 'dezentralshop.ch',
    status: 'connected',
    scopes: ['read_write'],
    ...overrides,
  });
}

function push(overrides: Record<string, unknown> = {}) {
  return connectorPushSchema.parse({
    id: '22222222-2222-4222-8222-222222222222',
    pubkyOrderId: 'order-1',
    provider: 'woocommerce',
    state: 'created',
    createdAt: '2026-10-15T12:00:00.000Z',
    updatedAt: '2026-10-15T12:00:00.000Z',
    ...overrides,
  });
}

describe('ConnectorsApplication', () => {
  beforeEach(() => {
    vi.spyOn(Logger, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  describe('startWooCommerce', () => {
    it('sends the normalized domain and returns the store own approval link', async () => {
      const url = 'https://dezentralshop.ch/wc-auth/v1/authorize?scope=read_write&user_id=nonce';
      const connect = vi.spyOn(MarketplaceConnectorsService, 'connect').mockResolvedValue({
        kind: 'connector_connect',
        connection: connection({ status: 'draft' }),
        authorizeUrl: url,
      });

      const started = await ConnectorsApplication.startWooCommerce(ACTOR, ' https://Dezentralshop.ch/ ');

      expect(connect).toHaveBeenCalledWith(ACTOR, { provider: 'woocommerce', domain: 'dezentralshop.ch' });
      expect(started.authorizeUrl).toBe(url);
    });

    it('refuses plain http and junk before anything is sent', async () => {
      const connect = vi.spyOn(MarketplaceConnectorsService, 'connect');
      await expect(ConnectorsApplication.startWooCommerce(ACTOR, 'http://shop.example.com')).rejects.toThrow(/https/);
      await expect(ConnectorsApplication.startWooCommerce(ACTOR, 'nope')).rejects.toThrow(/store address/);
      expect(connect).not.toHaveBeenCalled();
    });

    it('refuses an approval link that leads to another site', async () => {
      vi.spyOn(MarketplaceConnectorsService, 'connect').mockResolvedValue({
        kind: 'connector_connect',
        connection: connection({ status: 'draft' }),
        authorizeUrl: 'https://evil.example/wc-auth/v1/authorize',
      });
      await expect(ConnectorsApplication.startWooCommerce(ACTOR, 'dezentralshop.ch')).rejects.toBeInstanceOf(AppError);
    });

    it('refuses a missing approval link', async () => {
      vi.spyOn(MarketplaceConnectorsService, 'connect').mockResolvedValue({
        kind: 'connector_connect',
        connection: connection({ status: 'draft' }),
        authorizeUrl: null,
      });
      await expect(ConnectorsApplication.startWooCommerce(ACTOR, 'dezentralshop.ch')).rejects.toBeInstanceOf(AppError);
    });
  });

  describe('connectWooCommerceWithKeys', () => {
    it('creates the connection, then sends the key pair', async () => {
      vi.spyOn(MarketplaceConnectorsService, 'connect').mockResolvedValue({
        kind: 'connector_connect',
        connection: connection({ status: 'draft' }),
        authorizeUrl: null,
      });
      const put = vi.spyOn(MarketplaceConnectorsService, 'putCredentials').mockResolvedValue(connection());

      const result = await ConnectorsApplication.connectWooCommerceWithKeys(ACTOR, {
        address: 'dezentralshop.ch',
        consumerKey: ' ck_abc12345 ',
        consumerSecret: 'cs_abc12345',
      });

      expect(put).toHaveBeenCalledWith(ACTOR, ID, { consumerKey: 'ck_abc12345', consumerSecret: 'cs_abc12345' });
      expect(result.status).toBe('connected');
    });

    it('deletes the draft it created when the service refuses the keys, and reports the refusal', async () => {
      vi.spyOn(MarketplaceConnectorsService, 'connect').mockResolvedValue({
        kind: 'connector_connect',
        connection: connection({ status: 'draft' }),
        authorizeUrl: null,
      });
      vi.spyOn(MarketplaceConnectorsService, 'putCredentials').mockRejectedValue(
        connectorRefusal('credentials_rejected', 422),
      );
      const disconnect = vi.spyOn(MarketplaceConnectorsService, 'disconnect').mockResolvedValue();

      const error = await ConnectorsApplication.connectWooCommerceWithKeys(ACTOR, {
        address: 'dezentralshop.ch',
        consumerKey: 'ck_abc12345',
        consumerSecret: 'cs_abc12345',
      }).catch((caught: unknown) => caught);

      expect(disconnect).toHaveBeenCalledWith(ACTOR, ID);
      expect((error as AppError).context).toMatchObject({ reason: 'credentials_rejected' });
    });

    it('reports the refusal even when the draft cannot be deleted', async () => {
      vi.spyOn(MarketplaceConnectorsService, 'connect').mockResolvedValue({
        kind: 'connector_connect',
        connection: connection({ status: 'draft' }),
        authorizeUrl: null,
      });
      vi.spyOn(MarketplaceConnectorsService, 'putCredentials').mockRejectedValue(
        connectorRefusal('credentials_rejected', 422),
      );
      vi.spyOn(MarketplaceConnectorsService, 'disconnect').mockRejectedValue(
        connectorRefusal('connection_not_found', 404),
      );

      const error = await ConnectorsApplication.connectWooCommerceWithKeys(ACTOR, {
        address: 'dezentralshop.ch',
        consumerKey: 'ck_abc12345',
        consumerSecret: 'cs_abc12345',
      }).catch((caught: unknown) => caught);

      expect((error as AppError).context).toMatchObject({ reason: 'credentials_rejected' });
    });

    it('does not delete anything when the keys are saved', async () => {
      vi.spyOn(MarketplaceConnectorsService, 'connect').mockResolvedValue({
        kind: 'connector_connect',
        connection: connection({ status: 'draft' }),
        authorizeUrl: null,
      });
      vi.spyOn(MarketplaceConnectorsService, 'putCredentials').mockResolvedValue(connection());
      const disconnect = vi.spyOn(MarketplaceConnectorsService, 'disconnect').mockResolvedValue();
      await ConnectorsApplication.connectWooCommerceWithKeys(ACTOR, {
        address: 'dezentralshop.ch',
        consumerKey: 'ck_abc12345',
        consumerSecret: 'cs_abc12345',
      });
      expect(disconnect).not.toHaveBeenCalled();
    });

    it('does not create anything when a key is empty', async () => {
      const connect = vi.spyOn(MarketplaceConnectorsService, 'connect');
      await expect(
        ConnectorsApplication.connectWooCommerceWithKeys(ACTOR, {
          address: 'dezentralshop.ch',
          consumerKey: 'ck_abc12345',
          consumerSecret: '   ',
        }),
      ).rejects.toThrow('Both keys are required.');
      expect(connect).not.toHaveBeenCalled();
    });
  });

  describe('Shopify draft', () => {
    it('creates a draft for the canonical domain and returns the connection with the URLs the service built', async () => {
      const draft = connection({ provider: 'shopify', domain: 'your-store.myshopify.com', status: 'draft' });
      const connect = vi.spyOn(MarketplaceConnectorsService, 'connect').mockResolvedValue({
        kind: 'connector_connect',
        connection: draft,
        authorizeUrl: null,
      });

      const created = await ConnectorsApplication.startShopify(ACTOR, 'Your-Store');

      expect(connect).toHaveBeenCalledWith(ACTOR, { provider: 'shopify', domain: 'your-store.myshopify.com' });
      expect(created.urls.launch).toContain('/v1/connectors/shopify/c/');
      expect(created.urls).toEqual(draft.urls);
    });

    it('refuses a store address that is not a myshopify.com domain', async () => {
      await expect(ConnectorsApplication.startShopify(ACTOR, 'example.com')).rejects.toThrow(
        /your-store.myshopify.com/,
      );
    });

    describe('resolving what the seller typed', () => {
      it('takes a myshopify.com address, a handle or an admin URL as it is, without asking the service', async () => {
        const resolve = vi.spyOn(MarketplaceConnectorsService, 'resolveShop');
        for (const input of ['Your-Store', 'your-store.myshopify.com', 'https://admin.shopify.com/store/your-store']) {
          await expect(ConnectorsApplication.resolveShopifyAddress(ACTOR, input)).resolves.toEqual({
            shop: 'your-store.myshopify.com',
            domain: null,
          });
        }
        expect(resolve).not.toHaveBeenCalled();
      });

      it("asks the service about a store's own domain and returns the shop it names", async () => {
        const resolve = vi.spyOn(MarketplaceConnectorsService, 'resolveShop').mockResolvedValue({
          kind: 'connector_shop',
          provider: 'shopify',
          shop: 'your-store.myshopify.com',
          domain: 'shop.example',
        });
        await expect(
          ConnectorsApplication.resolveShopifyAddress(ACTOR, ' https://Shop.Example/collections/all?x=1 '),
        ).resolves.toEqual({ shop: 'your-store.myshopify.com', domain: 'shop.example' });
        expect(resolve).toHaveBeenCalledWith(ACTOR, { provider: 'shopify', domain: 'shop.example' });
      });

      it('refuses an address that cannot be a web address, without asking the service', async () => {
        const resolve = vi.spyOn(MarketplaceConnectorsService, 'resolveShop');
        await expect(ConnectorsApplication.resolveShopifyAddress(ACTOR, 'not a store')).rejects.toThrow(
          /your-store.myshopify.com/,
        );
        expect(resolve).not.toHaveBeenCalled();
      });

      it('passes the service refusal on untouched', async () => {
        vi.spyOn(MarketplaceConnectorsService, 'resolveShop').mockRejectedValue(
          connectorRefusal('not_a_shopify_store', 422),
        );
        await expect(ConnectorsApplication.resolveShopifyAddress(ACTOR, 'blog.example')).rejects.toMatchObject({
          context: { reason: 'not_a_shopify_store' },
        });
      });
    });

    it('seals the keys and returns the connection with credentials saved', async () => {
      const saved = connection({ provider: 'shopify', status: 'draft', credentialsSaved: true });
      const put = vi.spyOn(MarketplaceConnectorsService, 'putCredentials').mockResolvedValue(saved);
      const result = await ConnectorsApplication.saveShopifyCredentials(ACTOR, ID, {
        clientId: ' client-id-1 ',
        clientSecret: 'client-secret-1',
      });
      expect(put).toHaveBeenCalledWith(ACTOR, ID, { clientId: 'client-id-1', clientSecret: 'client-secret-1' });
      expect(result.credentialsSaved).toBe(true);
    });

    it('does not send an empty key', async () => {
      const put = vi.spyOn(MarketplaceConnectorsService, 'putCredentials');
      await expect(
        ConnectorsApplication.saveShopifyCredentials(ACTOR, ID, { clientId: 'a', clientSecret: '  ' }),
      ).rejects.toThrow('Both keys are required.');
      expect(put).not.toHaveBeenCalled();
    });
  });

  describe('replaceCredentials', () => {
    it.each([
      ['shopify', { clientId: 'one-value', clientSecret: 'two-value' }],
      ['woocommerce', { consumerKey: 'one-value', consumerSecret: 'two-value' }],
    ] as const)('names the %s fields', async (provider, expected) => {
      const put = vi.spyOn(MarketplaceConnectorsService, 'putCredentials').mockResolvedValue(connection());
      await ConnectorsApplication.replaceCredentials(
        ACTOR,
        { id: ID, provider },
        { first: 'one-value', second: 'two-value' },
      );
      expect(put).toHaveBeenCalledWith(ACTOR, ID, expected);
    });
  });

  describe('saveVariantMode', () => {
    it('sends the setting and returns the updated connection', async () => {
      const put = vi.spyOn(MarketplaceConnectorsService, 'putSettings').mockResolvedValue({
        kind: 'connector_settings',
        connection: connection({ variantMode: 'split' }),
        unmappedListings: [{ listingId: 'boots_01', mappingsRemoved: 2 }],
      });
      const updated = await ConnectorsApplication.saveVariantMode(ACTOR, ID, 'split');
      expect(put).toHaveBeenCalledWith(ACTOR, ID, { variantMode: 'split' });
      expect(updated.connection.variantMode).toBe('split');
      expect(updated.unmappedListings).toEqual([{ listingId: 'boots_01', mappingsRemoved: 2 }]);
    });
  });

  describe('checkConnection', () => {
    const page = {
      kind: 'connector_catalog' as const,
      connectionId: ID,
      products: [{ providerProductId: '1', title: 'A', options: [], imageUrls: [], variants: [], selected: false }],
      nextPage: null,
    };
    const shopCheck = {
      kind: 'connector_check' as const,
      connectionId: ID,
      shopName: 'Your Store',
      grantedScopes: [...SHOPIFY_REQUIRED_SCOPES],
      missingScopes: [],
      locationCount: 2,
      catalogReadable: true,
    };

    it('asks the store for its name, scopes and locations, and reads the first catalog page', async () => {
      vi.spyOn(MarketplaceConnectorsService, 'list').mockResolvedValue([connection({ provider: 'shopify' })]);
      vi.spyOn(MarketplaceConnectorsService, 'check').mockResolvedValue(shopCheck);
      vi.spyOn(MarketplaceConnectorsService, 'catalog').mockResolvedValue(page);

      const check = await ConnectorsApplication.checkConnection(ACTOR, ID);

      expect(check.health?.state).toBe('connected');
      expect(check).toMatchObject({
        catalogReadable: true,
        productCount: 1,
        store: { shopName: 'Your Store', locationCount: 2 },
      });
    });

    it('still reads the catalog for a store type that has no check yet', async () => {
      vi.spyOn(MarketplaceConnectorsService, 'list').mockResolvedValue([connection()]);
      vi.spyOn(MarketplaceConnectorsService, 'check').mockRejectedValue(connectorRefusal('invalid_request', 422));
      vi.spyOn(MarketplaceConnectorsService, 'catalog').mockResolvedValue(page);

      const check = await ConnectorsApplication.checkConnection(ACTOR, ID);

      expect(check).toMatchObject({ catalogReadable: true, productCount: 1, store: null });
      expect(check.health?.state).toBe('connected');
    });

    it('does not look at the store while the connection is a draft', async () => {
      vi.spyOn(MarketplaceConnectorsService, 'list').mockResolvedValue([connection({ status: 'draft' })]);
      const checkRoute = vi.spyOn(MarketplaceConnectorsService, 'check');
      const catalog = vi.spyOn(MarketplaceConnectorsService, 'catalog');
      const check = await ConnectorsApplication.checkConnection(ACTOR, ID);
      expect(check.health?.state).toBe('connecting');
      expect(checkRoute).not.toHaveBeenCalled();
      expect(catalog).not.toHaveBeenCalled();
    });

    it('names a missing permission the store reports even when the list still says connected', async () => {
      vi.spyOn(MarketplaceConnectorsService, 'list').mockResolvedValue([connection({ provider: 'shopify' })]);
      vi.spyOn(MarketplaceConnectorsService, 'check').mockResolvedValue({
        ...shopCheck,
        grantedScopes: ['read_products'],
        missingScopes: ['write_orders'],
      });
      vi.spyOn(MarketplaceConnectorsService, 'catalog').mockResolvedValue(page);

      const check = await ConnectorsApplication.checkConnection(ACTOR, ID);

      expect(check.health).toMatchObject({ state: 'needs_attention', missingScopes: ['write_orders'] });
      expect(check.health?.reasons).toEqual([{ code: 'missingScopes', values: { scopes: 'write_orders' } }]);
    });

    it('shows a connection that needs attention as the service lists it', async () => {
      vi.spyOn(MarketplaceConnectorsService, 'list').mockResolvedValue([
        connection({
          provider: 'shopify',
          status: 'needs_attention',
          scopes: ['read_products'],
          missingScopes: ['read_inventory', 'write_orders'],
        }),
      ]);
      vi.spyOn(MarketplaceConnectorsService, 'check').mockResolvedValue({
        ...shopCheck,
        missingScopes: ['read_inventory', 'write_orders'],
      });
      vi.spyOn(MarketplaceConnectorsService, 'catalog').mockResolvedValue(page);

      const check = await ConnectorsApplication.checkConnection(ACTOR, ID);

      expect(check.health?.missingScopes).toEqual(['read_inventory', 'write_orders']);
      expect(check.health?.reasons).toEqual([
        { code: 'missingScopes', values: { scopes: 'read_inventory, write_orders' } },
      ]);
    });

    it('re-reads the connection when the store rejects the key during the check', async () => {
      const rejected = connection({ status: 'error', lastError: { message: 'credentials_rejected' } });
      vi.spyOn(MarketplaceConnectorsService, 'list')
        .mockResolvedValueOnce([connection({ provider: 'shopify' })])
        .mockResolvedValueOnce([rejected]);
      vi.spyOn(MarketplaceConnectorsService, 'check').mockRejectedValue(connectorRefusal('credentials_rejected'));

      const check = await ConnectorsApplication.checkConnection(ACTOR, ID);

      expect(check.health?.state).toBe('needs_attention');
      expect(check.catalogReadable).toBe(false);
    });

    it('re-reads the connection when only the catalog read is rejected', async () => {
      const rejected = connection({ status: 'error', lastError: { message: 'credentials_rejected' } });
      vi.spyOn(MarketplaceConnectorsService, 'list')
        .mockResolvedValueOnce([connection()])
        .mockResolvedValueOnce([rejected]);
      vi.spyOn(MarketplaceConnectorsService, 'check').mockRejectedValue(connectorRefusal('invalid_request', 422));
      vi.spyOn(MarketplaceConnectorsService, 'catalog').mockRejectedValue(connectorRefusal('credentials_rejected'));

      const check = await ConnectorsApplication.checkConnection(ACTOR, ID);

      expect(check.health?.state).toBe('needs_attention');
    });

    it('says nothing when the connection is gone', async () => {
      vi.spyOn(MarketplaceConnectorsService, 'list').mockResolvedValue([]);
      expect(await ConnectorsApplication.checkConnection(ACTOR, ID)).toEqual({
        connection: null,
        health: null,
        productCount: null,
        catalogReadable: false,
        store: null,
      });
    });
  });

  describe('selection and mappings', () => {
    it('saves a sorted, de-duplicated selection', async () => {
      const put = vi.spyOn(MarketplaceConnectorsService, 'putSelection').mockResolvedValue(['1', '2']);
      await ConnectorsApplication.saveSelection(ACTOR, ID, ['2', '1', '2']);
      expect(put).toHaveBeenCalledWith(ACTOR, ID, ['1', '2']);
    });

    it('adds mappings to the current set and replaces a link for the same listing variant or store variant', async () => {
      const current: ConnectorMapping[] = [
        { listingId: 'woo-1', variantId: 'a', providerProductId: '1', providerVariantId: '10' },
        { listingId: 'woo-2', variantId: 'a', providerProductId: '2', providerVariantId: '20' },
        { listingId: 'woo-9', variantId: 'z', providerProductId: '9', providerVariantId: '90' },
      ];
      vi.spyOn(MarketplaceConnectorsService, 'mappings').mockResolvedValue(current);
      const put = vi.spyOn(MarketplaceConnectorsService, 'putMappings').mockResolvedValue([]);

      const result = await ConnectorsApplication.addMappings(ACTOR, ID, [
        { listingId: 'woo-1', variantId: 'a', providerProductId: '1', providerVariantId: '11' },
        { listingId: 'woo-3', variantId: 'q', providerProductId: '2', providerVariantId: '20' },
      ]);

      expect(put).toHaveBeenCalledWith(ACTOR, ID, [
        { listingId: 'woo-9', variantId: 'z', providerProductId: '9', providerVariantId: '90' },
        { listingId: 'woo-1', variantId: 'a', providerProductId: '1', providerVariantId: '11' },
        { listingId: 'woo-3', variantId: 'q', providerProductId: '2', providerVariantId: '20' },
      ]);
      expect(result.skippedListingIds).toEqual([]);
    });

    it('leaves out a listing the service does not hold and writes the rest', async () => {
      const kept: ConnectorMapping = {
        listingId: 'woo-9',
        variantId: 'z',
        providerProductId: '9',
        providerVariantId: '90',
      };
      vi.spyOn(MarketplaceConnectorsService, 'mappings').mockResolvedValue([kept]);
      const put = vi
        .spyOn(MarketplaceConnectorsService, 'putMappings')
        .mockRejectedValueOnce(connectorRefusal('listing_not_found', 422, { listingId: 'woo-2' }))
        .mockResolvedValueOnce([]);

      const result = await ConnectorsApplication.addMappings(ACTOR, ID, [
        { listingId: 'woo-1', variantId: 'a', providerProductId: '1', providerVariantId: '10' },
        { listingId: 'woo-2', variantId: 'a', providerProductId: '2', providerVariantId: '20' },
        { listingId: 'woo-2', variantId: 'b', providerProductId: '2', providerVariantId: '21' },
      ]);

      expect(result.skippedListingIds).toEqual(['woo-2']);
      expect(put).toHaveBeenCalledTimes(2);
      expect(put).toHaveBeenLastCalledWith(ACTOR, ID, [
        kept,
        { listingId: 'woo-1', variantId: 'a', providerProductId: '1', providerVariantId: '10' },
      ]);
    });

    it('passes on any other refusal', async () => {
      vi.spyOn(MarketplaceConnectorsService, 'mappings').mockResolvedValue([]);
      vi.spyOn(MarketplaceConnectorsService, 'putMappings').mockRejectedValue(
        connectorRefusal('mapping_conflict', 409),
      );
      await expect(
        ConnectorsApplication.addMappings(ACTOR, ID, [
          { listingId: 'woo-1', variantId: 'a', providerProductId: '1', providerVariantId: '10' },
        ]),
      ).rejects.toMatchObject({ context: { reason: 'mapping_conflict' } });
    });

    it('reads every page of the chosen products', async () => {
      const page = (id: string, nextPage: string | null) => ({
        kind: 'connector_catalog' as const,
        connectionId: ID,
        products: [
          { providerProductId: id, title: id, options: [], imageUrls: [], variants: [], selected: true },
          { providerProductId: `${id}-other`, title: 'x', options: [], imageUrls: [], variants: [], selected: false },
        ],
        nextPage,
      });
      const catalog = vi
        .spyOn(MarketplaceConnectorsService, 'catalog')
        .mockResolvedValueOnce(page('1', 'p2'))
        .mockResolvedValueOnce(page('2', null));

      const products = await ConnectorsApplication.selectedProducts(ACTOR, ID);

      expect(products.map((product) => product.providerProductId)).toEqual(['1', '2']);
      expect(catalog).toHaveBeenNthCalledWith(
        1,
        ACTOR,
        ID,
        expect.objectContaining({ page: null, selected: true, signal: expect.any(AbortSignal) }),
      );
      expect(catalog).toHaveBeenNthCalledWith(
        2,
        ACTOR,
        ID,
        expect.objectContaining({ page: 'p2', selected: true, signal: expect.any(AbortSignal) }),
      );
    });

    it('reports page progress while reading chosen products', async () => {
      const page = (id: string, nextPage: string | null) => ({
        kind: 'connector_catalog' as const,
        connectionId: ID,
        products: [{ providerProductId: id, title: id, options: [], imageUrls: [], variants: [], selected: true }],
        nextPage,
      });
      vi.spyOn(MarketplaceConnectorsService, 'catalog')
        .mockResolvedValueOnce(page('1', 'p2'))
        .mockResolvedValueOnce(page('2', null));
      const progress: Array<{ page: number; found: number }> = [];

      await ConnectorsApplication.selectedProducts(ACTOR, ID, {
        onProgress: (next) => progress.push(next),
      });

      expect(progress).toEqual([
        { page: 1, found: 0 },
        { page: 2, found: 1 },
      ]);
    });

    it('times out a stalled selected-products page and aborts the underlying signal', async () => {
      vi.useFakeTimers();
      try {
        let passedSignal: AbortSignal | undefined;
        vi.spyOn(MarketplaceConnectorsService, 'catalog').mockImplementation((_actor, _id, options) => {
          passedSignal = options?.signal;
          return new Promise(() => {});
        });

        const pending = ConnectorsApplication.selectedProducts(ACTOR, ID, {
          pageTimeoutMs: 500,
          totalTimeoutMs: 5_000,
        });
        const expectation = expect(pending).rejects.toMatchObject({
          category: 'timeout',
          code: 'REQUEST_TIMEOUT',
        });
        await vi.advanceTimersByTimeAsync(500);
        await expectation;
        expect(passedSignal?.aborted).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it('enforces the total timeout across rate-limit retries and aborts cleanly when cancelled', async () => {
      vi.useFakeTimers();
      try {
        vi.spyOn(MarketplaceConnectorsService, 'catalog').mockRejectedValue(
          connectorRefusal('provider_rate_limited', 429, { retryAfter: 30 }),
        );

        const pending = ConnectorsApplication.selectedProducts(ACTOR, ID, {
          pageTimeoutMs: 10_000,
          totalTimeoutMs: 1_000,
        });
        const expectation = expect(pending).rejects.toMatchObject({
          category: 'timeout',
          code: 'REQUEST_TIMEOUT',
        });
        await vi.advanceTimersByTimeAsync(1_000);
        await expectation;

        const controller = new AbortController();
        let capturedSignal: AbortSignal | undefined;
        vi.spyOn(MarketplaceConnectorsService, 'catalog').mockImplementation((_actor, _id, options) => {
          capturedSignal = options?.signal;
          return new Promise((_resolve, reject) => {
            options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true });
          });
        });

        const cancelled = ConnectorsApplication.selectedProducts(ACTOR, ID, { signal: controller.signal });
        controller.abort(new DOMException('Cancelled', 'AbortError'));
        await expect(cancelled).rejects.toThrow();
        expect(capturedSignal?.aborted).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('reading the catalog while the store throttles', () => {
    const page = (id: string, nextPage: string | null) => ({
      kind: 'connector_catalog' as const,
      connectionId: ID,
      products: [{ providerProductId: id, title: id, options: [], imageUrls: [], variants: [], selected: true }],
      nextPage,
    });

    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('asks for the throttled page again after the wait the service names, then carries on', async () => {
      const catalog = vi
        .spyOn(MarketplaceConnectorsService, 'catalog')
        .mockResolvedValueOnce(page('1', 'p2'))
        .mockRejectedValueOnce(connectorRefusal('provider_rate_limited', 429, { retryAfter: 12 }))
        .mockResolvedValueOnce(page('2', null));

      const done = ConnectorsApplication.selectedProducts(ACTOR, ID);
      await vi.advanceTimersByTimeAsync(11_999);
      expect(catalog).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      const products = await done;

      expect(products.map((product) => product.providerProductId)).toEqual(['1', '2']);
      expect(catalog).toHaveBeenNthCalledWith(
        2,
        ACTOR,
        ID,
        expect.objectContaining({ page: 'p2', selected: true, signal: expect.any(AbortSignal) }),
      );
      expect(catalog).toHaveBeenNthCalledWith(
        3,
        ACTOR,
        ID,
        expect.objectContaining({ page: 'p2', selected: true, signal: expect.any(AbortSignal) }),
      );
    });

    it('waits at least 2 s and at most 30 s whatever the service names, and 5 s when it names nothing', async () => {
      const catalog = vi
        .spyOn(MarketplaceConnectorsService, 'catalog')
        .mockRejectedValueOnce(connectorRefusal('provider_rate_limited', 429, { retryAfter: 0 }))
        .mockRejectedValueOnce(connectorRefusal('provider_rate_limited', 429, { retryAfter: 3600 }))
        .mockRejectedValueOnce(connectorRefusal('provider_rate_limited', 429))
        .mockResolvedValueOnce(page('1', null));

      const done = ConnectorsApplication.catalogPage(ACTOR, ID);
      await vi.advanceTimersByTimeAsync(1_999);
      expect(catalog).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(catalog).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(29_999);
      expect(catalog).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(catalog).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(4_999);
      expect(catalog).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(1);

      await expect(done).resolves.toMatchObject({ nextPage: null });
      expect(catalog).toHaveBeenCalledTimes(4);
    });

    it('gives up after four retries and hands the store busy refusal to the caller', async () => {
      const catalog = vi
        .spyOn(MarketplaceConnectorsService, 'catalog')
        .mockRejectedValue(connectorRefusal('provider_rate_limited', 429, { retryAfter: 2 }));

      const done = ConnectorsApplication.catalogPage(ACTOR, ID);
      const settled = expect(done).rejects.toMatchObject({ context: { reason: 'provider_rate_limited' } });
      await vi.advanceTimersByTimeAsync(8_000);
      await settled;

      expect(catalog).toHaveBeenCalledTimes(5);
    });

    it('stops waiting as soon as the read is abandoned', async () => {
      const catalog = vi
        .spyOn(MarketplaceConnectorsService, 'catalog')
        .mockRejectedValue(connectorRefusal('provider_rate_limited', 429, { retryAfter: 30 }));
      const controller = new AbortController();

      const done = ConnectorsApplication.catalogPage(ACTOR, ID, { signal: controller.signal });
      const settled = expect(done).rejects.toMatchObject({ name: 'AbortError' });
      await vi.advanceTimersByTimeAsync(1_000);
      controller.abort();
      await settled;

      await vi.advanceTimersByTimeAsync(60_000);
      expect(catalog).toHaveBeenCalledTimes(1);
    });

    it('does not retry any other refusal', async () => {
      const catalog = vi
        .spyOn(MarketplaceConnectorsService, 'catalog')
        .mockRejectedValue(connectorRefusal('credentials_rejected'));

      await expect(ConnectorsApplication.catalogPage(ACTOR, ID)).rejects.toMatchObject({
        context: { reason: 'credentials_rejected' },
      });
      expect(catalog).toHaveBeenCalledTimes(1);
    });

    it('retries the pages of a whole-catalog read too', async () => {
      const catalog = vi
        .spyOn(MarketplaceConnectorsService, 'catalog')
        .mockRejectedValueOnce(connectorRefusal('provider_rate_limited', 429, { retryAfter: 2 }))
        .mockResolvedValueOnce(page('1', null));

      const done = ConnectorsApplication.allProducts(ACTOR, ID);
      await vi.advanceTimersByTimeAsync(2_000);

      expect((await done).map((product) => product.providerProductId)).toEqual(['1']);
      expect(catalog).toHaveBeenCalledTimes(2);
    });
  });

  describe('pushOverview', () => {
    it('merges pushes of every finished connection, newest first, with unresolved alerts', async () => {
      const second = connection({ id: '33333333-3333-4333-8333-333333333333', domain: 'other.example' });
      vi.spyOn(MarketplaceConnectorsService, 'list').mockResolvedValue([
        connection(),
        second,
        connection({ id: '44444444-4444-4444-8444-444444444444', status: 'draft' }),
      ]);
      const pushes = vi.spyOn(MarketplaceConnectorsService, 'pushes').mockImplementation(async (_actor, id) => ({
        pushes:
          id === ID
            ? [push({ id: 'p-old', pubkyOrderId: 'o-old', updatedAt: '2026-10-15T10:00:00.000Z' })]
            : [push({ id: 'p-new', pubkyOrderId: 'o-new', updatedAt: '2026-10-15T11:00:00.000Z' })],
        nextCursor: null,
      }));
      const alerts = vi.spyOn(MarketplaceConnectorsService, 'alerts').mockResolvedValue([]);

      const overview = await ConnectorsApplication.pushOverview(ACTOR);

      expect(pushes).toHaveBeenCalledTimes(2);
      expect(alerts).toHaveBeenCalledWith(ACTOR, { unresolved: true });
      expect(overview.pushes.map((row) => row.push.id)).toEqual(['p-new', 'p-old']);
      expect(overview.pushes[0]?.connection.domain).toBe('other.example');
    });
  });

  describe('linking listings made outside a store import', () => {
    const tee = {
      providerProductId: 'gid://shopify/Product/1',
      handle: 'tee',
      title: 'Tee',
      options: [],
      imageUrls: [],
      selected: false,
      variants: [
        {
          providerVariantId: 'gid://shopify/ProductVariant/11',
          sku: 'TEE-1',
          optionValues: [],
          price: { amountMinor: 2500, currency: 'USD', exponent: 2 },
        },
      ],
    };
    const csvListing = {
      listingId: 'csv-tee',
      title: 'Tee',
      variants: [{ id: 'v1', sku: 'TEE-1', options: {}, enabled: true }],
    };
    const handmade = { listingId: 'scarf', title: 'Scarf', variants: [{ id: 'v1', options: {}, enabled: true }] };

    it('links the listings that match by SKU and sends again the orders that waited for a link', async () => {
      const catalog = vi.spyOn(MarketplaceConnectorsService, 'catalog').mockResolvedValue({
        kind: 'connector_catalog',
        connectionId: ID,
        products: [tee],
        nextPage: null,
      });
      vi.spyOn(MarketplaceConnectorsService, 'mappings').mockResolvedValue([]);
      const put = vi
        .spyOn(MarketplaceConnectorsService, 'putMappings')
        .mockImplementation(async (_actor, _id, mappings) => [...mappings]);
      const pushes = vi.spyOn(MarketplaceConnectorsService, 'pushes').mockResolvedValue({
        pushes: [
          push({ id: 'p1', pubkyOrderId: 'waiting', state: 'quarantined', quarantineReason: 'no_mapped_lines' }),
          push({ id: 'p2', pubkyOrderId: 'other', state: 'quarantined', quarantineReason: 'provider_rejected' }),
        ],
        nextCursor: null,
      });
      const retry = vi.spyOn(MarketplaceConnectorsService, 'retryPush').mockResolvedValue(push({ state: 'sending' }));

      const result = await ConnectorsApplication.autoLinkListings(ACTOR, connection({ provider: 'shopify' }), [
        csvListing,
        handmade,
      ]);

      expect(catalog).toHaveBeenCalledWith(ACTOR, ID, { page: null });
      expect(put).toHaveBeenCalledWith(ACTOR, ID, [
        {
          listingId: 'csv-tee',
          variantId: 'v1',
          providerProductId: 'gid://shopify/Product/1',
          providerVariantId: 'gid://shopify/ProductVariant/11',
          sku: 'TEE-1',
        },
      ]);
      expect(result.linked.map((entry) => entry.listingId)).toEqual(['csv-tee']);
      expect(result.unlinked).toEqual([{ listingId: 'scarf', title: 'Scarf', reason: 'no_match' }]);
      expect(pushes).toHaveBeenCalledWith(ACTOR, ID, { state: 'quarantined', limit: 50 });
      expect(retry).toHaveBeenCalledTimes(1);
      expect(retry).toHaveBeenCalledWith(ACTOR, ID, 'waiting');
      expect(result.resent).toBe(1);
    });

    it('writes nothing and resends nothing when no listing matches', async () => {
      vi.spyOn(MarketplaceConnectorsService, 'catalog').mockResolvedValue({
        kind: 'connector_catalog',
        connectionId: ID,
        products: [tee],
        nextPage: null,
      });
      vi.spyOn(MarketplaceConnectorsService, 'mappings').mockResolvedValue([]);
      const put = vi.spyOn(MarketplaceConnectorsService, 'putMappings');
      const pushes = vi.spyOn(MarketplaceConnectorsService, 'pushes');

      const result = await ConnectorsApplication.autoLinkListings(ACTOR, connection(), [handmade]);

      expect(put).not.toHaveBeenCalled();
      expect(pushes).not.toHaveBeenCalled();
      expect(result.unlinked).toHaveLength(1);
    });

    it('links a listing matched by hand and refuses an empty link', async () => {
      vi.spyOn(MarketplaceConnectorsService, 'mappings').mockResolvedValue([]);
      vi.spyOn(MarketplaceConnectorsService, 'putMappings').mockImplementation(async (_a, _i, mappings) => [
        ...mappings,
      ]);
      vi.spyOn(MarketplaceConnectorsService, 'pushes').mockResolvedValue({ pushes: [], nextCursor: null });
      const mapping = {
        listingId: 'scarf',
        variantId: 'v1',
        providerProductId: 'gid://shopify/Product/1',
        providerVariantId: 'gid://shopify/ProductVariant/11',
      };
      await expect(ConnectorsApplication.linkListing(ACTOR, ID, [mapping])).resolves.toEqual({
        linked: true,
        resent: 0,
      });
      await expect(ConnectorsApplication.linkListing(ACTOR, ID, [])).rejects.toBeInstanceOf(AppError);
    });

    it('checks every live store and names one that could not be checked', async () => {
      const broken = connection({ id: '55555555-5555-4555-8555-555555555555', domain: 'down.myshopify.com' });
      vi.spyOn(MarketplaceConnectorsService, 'list').mockResolvedValue([
        connection(),
        broken,
        connection({ id: '66666666-6666-4666-8666-666666666666', status: 'draft' }),
      ]);
      vi.spyOn(MarketplaceConnectorsService, 'catalog').mockImplementation(async (_actor, id) => {
        if (id === broken.id) throw connectorRefusal('provider_unavailable', 502);
        return { kind: 'connector_catalog', connectionId: ID, products: [tee], nextPage: null };
      });
      vi.spyOn(MarketplaceConnectorsService, 'mappings').mockResolvedValue([]);
      vi.spyOn(MarketplaceConnectorsService, 'putMappings').mockImplementation(async (_a, _i, mappings) => [
        ...mappings,
      ]);
      vi.spyOn(MarketplaceConnectorsService, 'pushes').mockResolvedValue({ pushes: [], nextCursor: null });

      const result = await ConnectorsApplication.autoLinkAcrossStores(ACTOR, [csvListing]);

      expect(result.linked).toBe(1);
      expect(result.failedStores.map((store) => store.domain)).toEqual(['down.myshopify.com']);
    });
  });
});
