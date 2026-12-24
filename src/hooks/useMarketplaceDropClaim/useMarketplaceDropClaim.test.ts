import { act, renderHook, waitFor } from '@testing-library/react';
import * as intl from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommerceController } from '@/controllers/commerce/commerce';
import { DELIVERY_KEY_COPY } from '@/libs/commerce/delivery-key-copy';
import { DIGITAL_REGION_MESSAGE, REGION_UNAVAILABLE_MESSAGE, SELLER_LIMIT_MESSAGE } from '@/libs/commerce/eu-region';
import type { MarketplaceCommandResponse } from '@/libs/commerce/transaction-commands';
import { AppError } from '@/libs/error/error';
import { ClientErrorCode } from '@/libs/error/error.codes';
import { ErrorCategory, ErrorService } from '@/libs/error/error.types';
import { resetRuntimeConfigForTests } from '@/libs/runtime-config/runtime-config';
import { PUBKY_RUNTIME_ENV_NAMES } from '@/libs/runtime-config/runtime-config.schema';
import { toast } from '@/molecules/Toaster/toast';
import { useBuyerCountryStore } from '@/stores/buyer-country/buyer-country.store';
import { setStoreSeller } from '@/test-utils/store-mode';
import { useMarketplaceDropClaim } from './useMarketplaceDropClaim';

const SELLER = 's'.repeat(52);
const BUYER = 'b'.repeat(52);

const config = vi.hoisted(() => ({ mode: 'transaction-service' as string }));

vi.mock('@/config/commerce', async () => {
  const actual = await vi.importActual<typeof import('@/config/commerce')>('@/config/commerce');
  return { ...actual, getCommerceAdapterMode: () => config.mode };
});

const shopShipsTo = vi.hoisted(() => new Map<string, string[]>());

vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: {
    refreshShop: vi.fn(async (sellerPubky: string) => ({
      ownerPubky: sellerPubky,
      shipsToCountries: shopShipsTo.get(sellerPubky),
    })),
    getShop: vi.fn(async () => null),
    getOrFetchListingIfFound: vi.fn(async () => null),
    getMarketplaceListingProjection: vi.fn(),
    getMarketplaceOrders: vi.fn(async () => []),
    syncListingRegistration: vi.fn(),
    executeMarketplaceCommand: vi.fn(),
    getDeliveryAddresses: vi.fn(async () => []),
    resolveDeliveryKeysForCheckout: vi.fn(),
    commitAcceptDeliveryKeyChange: vi.fn(),
    sealDeliveryAddressForCheckout: vi.fn(),
  },
}));

vi.mock('@/molecules/Toaster/toast', () => ({
  toast: vi.fn(),
}));

vi.mock('@/libs/logger/logger', () => ({
  Logger: { error: vi.fn(), warn: vi.fn() },
}));

vi.mock('@/stores/auth/auth.store', () => ({
  useAuthStore: (selector: (state: { currentUserPubky: string | null }) => unknown) =>
    selector({ currentUserPubky: 'b'.repeat(52) }),
}));

const SELLER_KEY = { keyId: 'a'.repeat(32), publicKey: new Uint8Array(32).fill(7) };
const SEALED = { sellerPubky: SELLER, keyId: SELLER_KEY.keyId, envelope: 'E'.repeat(2795) };

const checkoutResponse = {
  ok: true,
  version: 1,
  commandId: '00000000-0000-4000-8000-000000002200',
  aggregateId: 'checkout:00000000-0000-4000-8000-000000002200',
  revision: 1,
  eventIds: [],
  result: { kind: 'checkout' },
} satisfies MarketplaceCommandResponse;

const savedAddress = {
  id: `${BUYER}:addr1`,
  owner_id: BUYER,
  label: 'Home',
  name: 'Alice Buyer',
  line1: '1 Market Street',
  line2: '',
  city: 'New York',
  region: 'NY',
  postal_code: '10001',
  country_code: 'us',
  is_default: true,
  last_used_at: null,
  created_at: 100,
  updated_at: 100,
};

function regionFlags(fence: boolean, digital: boolean) {
  delete process.env[PUBKY_RUNTIME_ENV_NAMES.euFenceEnabled];
  delete process.env[PUBKY_RUNTIME_ENV_NAMES.digitalRegionBlockEnabled];
  if (fence) process.env[PUBKY_RUNTIME_ENV_NAMES.euFenceEnabled] = 'true';
  if (digital) process.env[PUBKY_RUNTIME_ENV_NAMES.digitalRegionBlockEnabled] = 'true';
  resetRuntimeConfigForTests();
}

describe('useMarketplaceDropClaim', () => {
  afterEach(() => {
    regionFlags(false, false);
    useBuyerCountryStore.setState({ country: null });
  });

  beforeEach(() => {
    vi.clearAllMocks();
    regionFlags(false, false);
    useBuyerCountryStore.setState({ country: null });
    shopShipsTo.clear();
    config.mode = 'transaction-service';
    vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue('00000000-0000-4000-8000-000000002200');
    vi.mocked(CommerceController.getDeliveryAddresses).mockResolvedValue([savedAddress] as never);
    vi.mocked(CommerceController.resolveDeliveryKeysForCheckout).mockResolvedValue({
      ok: true,
      keys: new Map([[SELLER, SELLER_KEY]]),
    });
    vi.mocked(CommerceController.sealDeliveryAddressForCheckout).mockResolvedValue([SEALED]);
    vi.mocked(CommerceController.getMarketplaceListingProjection).mockResolvedValue({
      aggregateId: `listing:${SELLER}_listing1`,
      sellerPubky: SELLER,
      listingId: 'listing1',
      serverRevision: 4,
      state: 'available',
      availableQuantity: 3,
      reservedQuantity: 0,
      unitPrice: { amountMinor: 4_500, currency: 'USD', exponent: 2 },
      saleFormat: 'fixed_price',
      auction: null,
    } as never);
    vi.mocked(CommerceController.executeMarketplaceCommand).mockResolvedValue(checkoutResponse);
  });

  describe.each([
    ['pt-BR', 'Produto reservado', 'Continue a compra para pagar.', 'Prazo para pagamento:'],
    ['pt-PT', 'Produto reservado', 'Continue a compra para pagar.', 'Prazo para pagamento:'],
    ['es', 'Producto reservado', 'Continúa con la compra para pagar.', 'Hora límite para pagar:'],
  ])('reservation confirmation in %s', (locale, title, nextStep, deadlineLabel) => {
    it.each([false, true])('tells the buyer how to proceed (has deadline: %s)', async (hasDeadline) => {
      const actual = await vi.importActual<typeof intl>('next-intl');
      const { default: messages } = await import(`../../../messages/${locale}.json`);
      const translations = vi
        .spyOn(intl, 'useTranslations')
        .mockImplementation((namespace) => actual.createTranslator({ locale, messages, namespace }));
      const language = vi.spyOn(intl, 'useLocale').mockReturnValue(locale);
      const deadline = new Date('2026-09-15T13:05:00Z');
      if (hasDeadline) {
        vi.mocked(CommerceController.executeMarketplaceCommand).mockResolvedValueOnce({
          ...checkoutResponse,
          result: { kind: 'checkout', hold_expires_at: deadline.toISOString() },
        });
      }
      try {
        const { result } = renderHook(() => useMarketplaceDropClaim());
        await waitFor(() => expect(result.current.claimAddress).not.toBeNull());
        await act(async () => {
          expect(await result.current.claim(SELLER, 'listing1', 1)).toBe(true);
        });
        const time = deadline.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
        expect(toast).toHaveBeenCalledWith({
          title,
          description: hasDeadline ? `${deadlineLabel} ${time}.` : nextStep,
        });
      } finally {
        language.mockRestore();
        translations.mockRestore();
      }
    });
  });

  it('claims exactly one unit of one listing through the existing checkout path', async () => {
    const onClaimed = vi.fn();
    const { result } = renderHook(() => useMarketplaceDropClaim(onClaimed));
    await waitFor(() => expect(result.current.claimAddress).not.toBeNull());

    let ok = false;
    await act(async () => {
      ok = await result.current.claim(SELLER, 'listing1', 1);
    });

    expect(ok).toBe(true);
    expect(CommerceController.executeMarketplaceCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'checkout.create',
        payload: expect.objectContaining({
          lines: [{ listingAggregateId: `listing:${SELLER}_listing1`, expectedRevision: 4, quantity: 1 }],
          deliveryAddressEnvelopes: [SEALED],
        }),
      }),
    );
    expect(CommerceController.sealDeliveryAddressForCheckout).toHaveBeenCalledWith({
      checkoutCommandId: '00000000-0000-4000-8000-000000002200',
      address: expect.objectContaining({ name: 'Alice Buyer', countryCode: 'US' }),
      keys: new Map([[SELLER, SELLER_KEY]]),
    });
    const sent = vi.mocked(CommerceController.executeMarketplaceCommand).mock.calls[0][0] as {
      payload: Record<string, unknown>;
    };
    expect(sent.payload).not.toHaveProperty('deliveryAddress');
    expect(onClaimed).toHaveBeenCalledTimes(1);
    expect(result.current.claimedListingIds.has(`${SELLER}:listing1`)).toBe(true);
    expect(result.current.failure).toBeNull();
  });

  it('does not claim when the seller has no delivery key', async () => {
    vi.mocked(CommerceController.resolveDeliveryKeysForCheckout).mockResolvedValue({
      ok: false,
      sellerPubky: SELLER,
      problem: { kind: 'no_key' },
    });
    const { result } = renderHook(() => useMarketplaceDropClaim());
    await waitFor(() => expect(result.current.claimAddress).not.toBeNull());

    let ok = true;
    await act(async () => {
      ok = await result.current.claim(SELLER, 'listing1', 1);
    });

    expect(ok).toBe(false);
    expect(CommerceController.executeMarketplaceCommand).not.toHaveBeenCalled();
    expect(result.current.failure).toBe(DELIVERY_KEY_COPY.noKey);
  });

  describe('per-size listings', () => {
    const sizedProjection = (soldOut: Record<string, boolean>) =>
      ({
        aggregateId: `listing:${SELLER}_listing1`,
        sellerPubky: SELLER,
        listingId: 'listing1',
        serverRevision: 4,
        state: 'available',
        availableQuantity: 3,
        reservedQuantity: 0,
        unitPrice: { amountMinor: 4_500, currency: 'USD', exponent: 2 },
        saleFormat: 'fixed_price',
        auction: null,
        variants: Object.entries(soldOut).map(([variantId, value]) => ({ variantId, soldOut: value })),
      }) as never;

    it('sends the size the buyer chose on the claim line', async () => {
      vi.mocked(CommerceController.getMarketplaceListingProjection).mockResolvedValue(
        sizedProjection({ size_s: true, size_m: false }),
      );
      const { result } = renderHook(() => useMarketplaceDropClaim());
      await waitFor(() => expect(result.current.claimAddress).not.toBeNull());

      let ok = false;
      await act(async () => {
        ok = await result.current.claim(SELLER, 'listing1', 1, 'size_m');
      });

      expect(ok).toBe(true);
      expect(CommerceController.executeMarketplaceCommand).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({
            lines: [expect.objectContaining({ quantity: 1, variantId: 'size_m' })],
          }),
        }),
      );
    });

    it('never picks a size: a per-size listing without one is refused before any command', async () => {
      vi.mocked(CommerceController.getMarketplaceListingProjection).mockResolvedValue(
        sizedProjection({ size_s: false, size_m: false }),
      );
      const { result } = renderHook(() => useMarketplaceDropClaim());
      await waitFor(() => expect(result.current.claimAddress).not.toBeNull());

      let ok = true;
      await act(async () => {
        ok = await result.current.claim(SELLER, 'listing1', 1);
      });

      expect(ok).toBe(false);
      expect(result.current.failure).toBe('Choose an option for this item.');
      expect(CommerceController.executeMarketplaceCommand).not.toHaveBeenCalled();
    });

    it('refuses a size the projection reports sold out before any command', async () => {
      vi.mocked(CommerceController.getMarketplaceListingProjection).mockResolvedValue(
        sizedProjection({ size_s: true, size_m: false }),
      );
      const { result } = renderHook(() => useMarketplaceDropClaim());
      await waitFor(() => expect(result.current.claimAddress).not.toBeNull());

      await act(async () => {
        await result.current.claim(SELLER, 'listing1', 1, 'size_s');
      });

      expect(result.current.failure).toBe('That option is sold out. Choose another.');
      expect(CommerceController.executeMarketplaceCommand).not.toHaveBeenCalled();
    });

    it('shows the plain copy when the service refuses the size', async () => {
      vi.mocked(CommerceController.getMarketplaceListingProjection).mockResolvedValue(
        sizedProjection({ size_s: false, size_m: false }),
      );
      vi.mocked(CommerceController.executeMarketplaceCommand).mockResolvedValue({
        ok: false,
        error: { code: 'INVALID_STATE', message: 'Wire text', reason: 'variant_sold_out' },
      } as never);
      const { result } = renderHook(() => useMarketplaceDropClaim());
      await waitFor(() => expect(result.current.claimAddress).not.toBeNull());

      await act(async () => {
        await result.current.claim(SELLER, 'listing1', 1, 'size_m');
      });

      expect(result.current.failure).toBe('That option is sold out. Choose another.');
    });
  });

  it('does not claim to an address outside the seller’s destination countries', async () => {
    shopShipsTo.set(SELLER, ['CH']);
    const { result } = renderHook(() => useMarketplaceDropClaim());
    await waitFor(() => expect(result.current.claimAddress).not.toBeNull());

    let ok = true;
    await act(async () => {
      ok = await result.current.claim(SELLER, 'listing1', 1);
    });

    expect(ok).toBe(false);
    expect(result.current.failure).toBe('This seller ships only to Switzerland. Choose pickup if offered.');
    expect(CommerceController.resolveDeliveryKeysForCheckout).not.toHaveBeenCalled();
    expect(CommerceController.sealDeliveryAddressForCheckout).not.toHaveBeenCalled();
    expect(CommerceController.executeMarketplaceCommand).not.toHaveBeenCalled();
  });

  it('keeps the payment deadline from the claimed order for the confirmation surface', async () => {
    vi.mocked(CommerceController.getMarketplaceOrders).mockResolvedValue([
      {
        state: 'pending_payment',
        holdExpiresAt: '2026-09-15T13:00:00.000Z',
        lines: [{ listingAggregateId: `listing:${SELLER}_listing1` }],
      } as never,
    ]);
    const { result } = renderHook(() => useMarketplaceDropClaim());
    await waitFor(() => expect(result.current.claimAddress).not.toBeNull());

    await act(async () => {
      await result.current.claim(SELLER, 'listing1', 1);
    });

    expect(result.current.claimDeadlines?.get(`${SELLER}:listing1`)).toBe('2026-09-15T13:00:00.000Z');
  });

  it('maps service refusal messages to static client copy', async () => {
    for (const [code, message, expected] of [
      ['INVALID_STATE', 'The drop has not started.', "This drop hasn't started yet."],
      ['INVALID_STATE', 'The drop has ended.', 'This drop has ended.'],
      ['INSUFFICIENT_INVENTORY', 'The drop is sold out.', 'This drop is sold out.'],
      [
        'INVALID_STATE',
        "You have reached this drop's per-buyer limit.",
        "You have reached this drop's per-buyer limit.",
      ],
    ]) {
      vi.mocked(CommerceController.executeMarketplaceCommand).mockResolvedValueOnce({
        ok: false,
        error: { code, message },
      } as never);
      const { result } = renderHook(() => useMarketplaceDropClaim());
      await waitFor(() => expect(result.current.claimAddress).not.toBeNull());

      await act(async () => {
        await result.current.claim(SELLER, 'listing1', 1);
      });
      expect(result.current.failure).toBe(expected);
    }
  });

  describe('with the regional rules on', () => {
    const sentPayload = () =>
      (vi.mocked(CommerceController.executeMarketplaceCommand).mock.calls[0][0] as { payload: Record<string, unknown> })
        .payload;

    it('sends the claim address country as the buyer country even when the device remembers none', async () => {
      regionFlags(true, false);
      const { result } = renderHook(() => useMarketplaceDropClaim());
      await waitFor(() => expect(result.current.claimAddress).not.toBeNull());

      await act(async () => {
        await result.current.claim(SELLER, 'listing1', 1);
      });

      expect(sentPayload()).toMatchObject({ buyerCountry: 'US' });
      expect(result.current.failure).toBeNull();
    });

    it('sends the claim address country on the digital hold flag alone', async () => {
      regionFlags(false, true);
      const { result } = renderHook(() => useMarketplaceDropClaim());
      await waitFor(() => expect(result.current.claimAddress).not.toBeNull());

      await act(async () => {
        await result.current.claim(SELLER, 'listing1', 1);
      });

      expect(sentPayload()).toMatchObject({ buyerCountry: 'US' });
    });

    it('sends no buyer country with both flags off', async () => {
      const { result } = renderHook(() => useMarketplaceDropClaim());
      await waitFor(() => expect(result.current.claimAddress).not.toBeNull());

      await act(async () => {
        await result.current.claim(SELLER, 'listing1', 1);
      });

      expect(sentPayload()).not.toHaveProperty('buyerCountry');
    });

    it('says why the service refused, not the generic claim failure', async () => {
      regionFlags(true, true);
      for (const [error, expected] of [
        [{ code: 'SELLER_UNAVAILABLE_IN_REGION', message: 'x' }, REGION_UNAVAILABLE_MESSAGE],
        [{ code: 'SELLER_ANNUAL_LIMIT_REACHED', message: 'x' }, SELLER_LIMIT_MESSAGE],
        [{ code: 'DIGITAL_UNAVAILABLE_IN_REGION', message: 'x', reason: 'eu_buyer' }, `${DIGITAL_REGION_MESSAGE}.`],
      ] as const) {
        vi.mocked(CommerceController.executeMarketplaceCommand).mockResolvedValueOnce({ ok: false, error } as never);
        const { result } = renderHook(() => useMarketplaceDropClaim());
        await waitFor(() => expect(result.current.claimAddress).not.toBeNull());

        await act(async () => {
          await result.current.claim(SELLER, 'listing1', 1);
        });
        expect(result.current.failure).toBe(expected);
      }
    });
  });

  it('uses refusal fallback for an unknown service refusal', async () => {
    vi.mocked(CommerceController.executeMarketplaceCommand).mockResolvedValueOnce({
      ok: false,
      error: { code: 'UNKNOWN_CODE', message: 'SENTINEL_SERVER_TEXT_drop' },
    } as never);
    const { result } = renderHook(() => useMarketplaceDropClaim());
    await waitFor(() => expect(result.current.claimAddress).not.toBeNull());

    await act(async () => {
      await result.current.claim(SELLER, 'listing1', 1);
    });
    expect(result.current.failure).toBe('The claim could not be completed.');
    expect(result.current.failure).not.toContain('SENTINEL_SERVER_TEXT_drop');
  });

  it('refreshes the public drop and ready check after a refusal', async () => {
    const refresh = vi.fn(async () => {});
    vi.mocked(CommerceController.executeMarketplaceCommand).mockResolvedValueOnce({
      ok: false,
      error: { code: 'INVALID_STATE', message: 'The drop has ended.' },
    } as never);
    const { result } = renderHook(() => useMarketplaceDropClaim(refresh));
    await waitFor(() => expect(result.current.claimAddress).not.toBeNull());

    await act(async () => {
      await result.current.claim(SELLER, 'listing1', 1);
    });

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('maps thrown sentinel failures to static copy', async () => {
    const sentinel = 'SENTINEL_SERVER_TEXT_drop_claim';
    vi.mocked(CommerceController.executeMarketplaceCommand).mockRejectedValueOnce(
      new AppError({
        category: ErrorCategory.Client,
        code: ClientErrorCode.CONFLICT,
        message: sentinel,
        service: ErrorService.Marketplace,
        operation: 'claim',
      }),
    );
    const { result } = renderHook(() => useMarketplaceDropClaim());
    await waitFor(() => expect(result.current.claimAddress).not.toBeNull());

    await act(async () => {
      await result.current.claim(SELLER, 'listing1', 1);
    });
    expect(result.current.failure).toBeTypeOf('string');
    expect(result.current.failure).not.toContain(sentinel);
  });

  it('refreshes the public drop and ready check after a thrown claim error', async () => {
    const refresh = vi.fn(async () => {});
    vi.mocked(CommerceController.executeMarketplaceCommand).mockRejectedValueOnce(new Error('service failure'));
    const { result } = renderHook(() => useMarketplaceDropClaim(refresh));
    await waitFor(() => expect(result.current.claimAddress).not.toBeNull());

    await act(async () => {
      await result.current.claim(SELLER, 'listing1', 1);
    });

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('keeps a successful claim when the success refresh callback throws', async () => {
    const refresh = vi.fn(async () => {
      throw new Error('refresh failure');
    });
    const { result } = renderHook(() => useMarketplaceDropClaim(refresh));
    await waitFor(() => expect(result.current.claimAddress).not.toBeNull());

    let ok = false;
    await act(async () => {
      ok = await result.current.claim(SELLER, 'listing1', 1);
    });

    expect(ok).toBe(true);
    expect(result.current.failure).toBeNull();
    expect(result.current.claimedListingIds.has(`${SELLER}:listing1`)).toBe(true);
  });

  it('heals an unregistered listing with one sync before giving up', async () => {
    vi.mocked(CommerceController.getMarketplaceListingProjection)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        aggregateId: `listing:${SELLER}_listing1`,
        serverRevision: 1,
      } as never);
    vi.mocked(CommerceController.syncListingRegistration).mockResolvedValue({ ok: true } as never);

    const { result } = renderHook(() => useMarketplaceDropClaim());
    await waitFor(() => expect(result.current.claimAddress).not.toBeNull());

    let ok = false;
    await act(async () => {
      ok = await result.current.claim(SELLER, 'listing1', 1);
    });
    expect(ok).toBe(true);
    expect(CommerceController.syncListingRegistration).toHaveBeenCalledTimes(1);
  });

  it('says the listing was removed when the sync reports the seller deleted it', async () => {
    const aggregateId = `listing:${SELLER}_listing1`;
    vi.mocked(CommerceController.getMarketplaceListingProjection).mockResolvedValue(null);
    vi.mocked(CommerceController.syncListingRegistration).mockResolvedValue({
      ok: true,
      version: 1,
      commandId: '018f47d2-6a27-7c23-a62f-000000000752',
      aggregateId,
      revision: 2,
      eventIds: [],
      result: { kind: 'listing_deleted', listing: { aggregateId, serverRevision: 2 } },
    } as never);

    const { result } = renderHook(() => useMarketplaceDropClaim());
    await waitFor(() => expect(result.current.claimAddress).not.toBeNull());

    let ok = true;
    await act(async () => {
      ok = await result.current.claim(SELLER, 'listing1', 1);
    });

    expect(ok).toBe(false);
    expect(result.current.failure).toBe('This listing was removed.');
    expect(CommerceController.getMarketplaceListingProjection).toHaveBeenCalledTimes(1);
    expect(CommerceController.executeMarketplaceCommand).not.toHaveBeenCalled();
  });

  it('refuses to claim without a saved delivery address, with honest guidance', async () => {
    vi.mocked(CommerceController.getDeliveryAddresses).mockResolvedValue([] as never);
    const { result } = renderHook(() => useMarketplaceDropClaim());
    await waitFor(() => expect(result.current.addresses).toHaveLength(0));

    let ok = true;
    await act(async () => {
      ok = await result.current.claim(SELLER, 'listing1', 1);
    });
    expect(ok).toBe(false);
    expect(result.current.failure).toContain('delivery address');
    expect(CommerceController.executeMarketplaceCommand).not.toHaveBeenCalled();
  });

  it('fails closed at zero allowance before reading a projection or issuing a command', async () => {
    const { result } = renderHook(() => useMarketplaceDropClaim());
    await waitFor(() => expect(result.current.claimAddress).not.toBeNull());

    let ok = true;
    await act(async () => {
      ok = await result.current.claim(SELLER, 'listing1', 0);
    });

    expect(ok).toBe(false);
    expect(CommerceController.getMarketplaceListingProjection).not.toHaveBeenCalled();
    expect(CommerceController.executeMarketplaceCommand).not.toHaveBeenCalled();
  });

  it('refuses the seller from claiming their own drop before reading a projection', async () => {
    const { result } = renderHook(() => useMarketplaceDropClaim());
    await waitFor(() => expect(result.current.claimAddress).not.toBeNull());

    await act(async () => {
      await expect(result.current.claim(BUYER, 'listing1', 1)).resolves.toBe(false);
    });
    expect(result.current.failure).toBe('You cannot claim from your own drop');
    expect(CommerceController.getMarketplaceListingProjection).not.toHaveBeenCalled();
    expect(CommerceController.executeMarketplaceCommand).not.toHaveBeenCalled();
  });

  it('refuses claiming a digitalLock listing when the store does not sell Locks items', async () => {
    setStoreSeller(SELLER);
    try {
      vi.mocked(CommerceController.getOrFetchListingIfFound).mockResolvedValueOnce({
        digitalLock: {
          policyUri: `pubky://${SELLER}/pub/locks.app/policies/listing1.json`,
          criterionId: 'c1',
          contentPath: 'file.zip',
          resourceHash: 'a'.repeat(64),
          minimumConfirmations: 1,
        },
      } as never);
      const { result } = renderHook(() => useMarketplaceDropClaim());
      await waitFor(() => expect(result.current.claimAddress).not.toBeNull());

      let ok = true;
      await act(async () => {
        ok = await result.current.claim(SELLER, 'listing1', 1);
      });

      expect(ok).toBe(false);
      expect(result.current.failure).toBe('Digital items unlocked through Locks are not available in this deployment.');
      expect(CommerceController.executeMarketplaceCommand).not.toHaveBeenCalled();
    } finally {
      setStoreSeller(undefined);
    }
  });
});
