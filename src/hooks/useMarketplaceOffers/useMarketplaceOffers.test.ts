import { createElement, useEffect } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import * as intl from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH_EPOCH_KEY, bumpAuthEpoch } from '@/controllers/auth/auth-epoch';
import { endAuthScope } from '@/controllers/auth/auth-scope';
import { CommerceController } from '@/controllers/commerce/commerce';
import { marketplaceOfferDefaults } from '@/hooks/useMarketplaceOffer/useMarketplaceOffer.types';
import { AppError } from '@/libs/error/error';
import { ClientErrorCode } from '@/libs/error/error.codes';
import { ErrorCategory, ErrorService } from '@/libs/error/error.types';
import { toast } from '@/molecules/Toaster/toast';
import type { MarketplaceOffer } from '@/services/marketplace/marketplace';
import { useCommerceStore } from '@/stores/commerce/commerce.store';
import { parseContractFaithfulOffer } from '@/test/fixtures/commerce/offer-award';
import { setupFixedDateLocale } from '@/test-utils/date-locale';
import english from '../../../messages/en-US.json';
import spanish from '../../../messages/es.json';
import { useMarketplaceOffers } from './useMarketplaceOffers';

setupFixedDateLocale();

const SELLER = 'y'.repeat(52);
const BUYER = 'b'.repeat(52);
const OTHER_USER = 'z'.repeat(52);
const offer: MarketplaceOffer = {
  id: '00000000-0000-4000-8000-000000000940',
  aggregateId: 'offer:00000000-0000-4000-8000-000000000940',
  listingAggregateId: `listing:${SELLER}_boots_01`,
  buyerPubky: BUYER,
  sellerPubky: SELLER,
  revision: 1,
  state: 'pending',
  offeredBy: BUYER,
  amount: { amountMinor: 10_000, currency: 'USD', exponent: 2 },
  quantity: 1,
  message: 'Would you take this?',
  expiresAt: '2026-08-20T23:00:00.000Z',
  updatedAt: '2026-08-19T23:00:00.000Z',
};

const config = vi.hoisted(() => ({
  mode: 'sandbox' as string,
  currentUserPubky: 'y'.repeat(52) as string | null,
  isLoggingOut: false,
}));

vi.mock('@/config/commerce', async () => {
  const actual = await vi.importActual<typeof import('@/config/commerce')>('@/config/commerce');
  return { ...actual, getCommerceAdapterMode: () => config.mode, getCommercePollIntervalMs: () => 60_000 };
});

vi.mock('@/stores/auth/auth.store', () => {
  const getState = () => ({ currentUserPubky: config.currentUserPubky, isLoggingOut: config.isLoggingOut });
  return {
    useAuthStore: Object.assign(
      (selector: (state: { currentUserPubky: string | null; isLoggingOut: boolean }) => unknown) =>
        selector(getState()),
      { getState },
    ),
  };
});

vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: {
    getMarketplaceOffers: vi.fn(),
    executeMarketplaceCommand: vi.fn(),
  },
}));

vi.mock('@/molecules/Toaster/toast', () => ({
  toast: vi.fn(),
}));

vi.mock('@/libs/logger/logger', () => ({
  Logger: { error: vi.fn(), warn: vi.fn() },
}));

describe('useMarketplaceOffers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    config.mode = 'sandbox';
    config.currentUserPubky = SELLER;
    config.isLoggingOut = false;
    useCommerceStore.getState().reset();
    vi.mocked(CommerceController.getMarketplaceOffers).mockResolvedValue([offer]);
    vi.mocked(CommerceController.executeMarketplaceCommand).mockResolvedValue({
      ok: true,
      version: 1,
      commandId: '00000000-0000-4000-8000-000000000941',
      aggregateId: offer.aggregateId,
      revision: 2,
      eventIds: ['00000000-0000-4000-8000-000000000942'],
      result: { kind: 'offer' },
    });
    vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue('00000000-0000-4000-8000-000000000941');
  });

  it('accepts an incoming offer at its current revision', async () => {
    const { result } = renderHook(() => useMarketplaceOffers());
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(() => result.current.act(offer, 'offer.accept'));

    expect(CommerceController.executeMarketplaceCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        aggregateId: offer.aggregateId,
        expectedRevision: 1,
        kind: 'offer.accept',
        payload: { offerId: offer.id },
      }),
    );
  });

  describe('the accepted-offer toast', () => {
    const accepted = parseContractFaithfulOffer('accepted', 'active');
    const pending: MarketplaceOffer = { ...accepted, state: 'pending', award: undefined };

    async function acceptAndReload(reloaded: MarketplaceOffer[]) {
      vi.mocked(CommerceController.getMarketplaceOffers).mockResolvedValue([pending]);
      const { result } = renderHook(() => useMarketplaceOffers());
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      vi.mocked(CommerceController.getMarketplaceOffers).mockResolvedValue(reloaded);
      await act(() => result.current.act(pending, 'offer.accept'));
    }

    it("names the close of the window the service set for this offer's award", async () => {
      await acceptAndReload([accepted]);

      expect(toast).toHaveBeenCalledWith({
        title: "Offer accepted. The buyer's checkout window closes Sep 15, 2026, 9:58 AM.",
      });
    });

    it('uses the current language when an accepted offer refresh settles and when no deadline is available', async () => {
      const actual = await vi.importActual<typeof intl>('next-intl');
      const translations = vi.spyOn(intl, 'useTranslations').mockImplementation(actual.useTranslations);
      const selected = vi.spyOn(intl, 'useLocale').mockImplementation(actual.useLocale);
      let language: 'en-US' | 'es' = 'en-US';
      function Wrapper(props: { children: React.ReactNode }) {
        return createElement(actual.NextIntlClientProvider, {
          ...props,
          locale: language,
          messages: language === 'es' ? spanish : english,
          timeZone: 'UTC',
        });
      }
      try {
        const refresh = Promise.withResolvers<MarketplaceOffer[]>();
        vi.mocked(CommerceController.getMarketplaceOffers)
          .mockResolvedValueOnce([pending])
          .mockReturnValueOnce(refresh.promise);
        const { result, rerender } = renderHook(() => useMarketplaceOffers(), { wrapper: Wrapper });
        await waitFor(() => expect(result.current.isLoading).toBe(false));
        const acting = result.current.act(pending, 'offer.accept');
        await waitFor(() => expect(CommerceController.getMarketplaceOffers).toHaveBeenCalledTimes(2));
        language = 'es';
        rerender();
        await act(async () => {
          refresh.resolve([accepted]);
          await acting;
        });
        const date = new Date(accepted.award!.convertBy).toLocaleString('es', {
          dateStyle: 'medium',
          timeStyle: 'short',
        });
        expect(toast).toHaveBeenLastCalledWith({
          title: `Oferta aceptada. El comprador tiene hasta el ${date} para completar la compra.`,
        });
        vi.mocked(CommerceController.getMarketplaceOffers).mockResolvedValue([pending]);
        await act(() => result.current.act(pending, 'offer.accept'));
        expect(toast).toHaveBeenLastCalledWith({ title: 'Oferta aceptada.' });
      } finally {
        translations.mockRestore();
        selected.mockRestore();
      }
    });

    it('follows a longer window instead of a fixed one', async () => {
      await acceptAndReload([{ ...accepted, award: { ...accepted.award!, convertBy: '2026-09-15T10:28:42.884Z' } }]);

      expect(toast).toHaveBeenCalledWith({
        title: "Offer accepted. The buyer's checkout window closes Sep 15, 2026, 10:28 AM.",
      });
    });

    it.each([
      ['the reload carries no award', [pending]],
      ['the reload does not list the offer', []],
    ])('names no window when %s', async (_label, reloaded) => {
      await acceptAndReload(reloaded);

      expect(toast).toHaveBeenCalledWith({ title: 'Offer accepted.' });
    });

    it('names no window when the reload fails', async () => {
      vi.mocked(CommerceController.getMarketplaceOffers).mockResolvedValue([pending]);
      const { result } = renderHook(() => useMarketplaceOffers());
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      vi.mocked(CommerceController.getMarketplaceOffers).mockRejectedValue(new Error('offline'));
      await act(() => result.current.act(pending, 'offer.accept'));

      expect(toast).toHaveBeenCalledWith({ title: 'Offer accepted.' });
    });

    it('never states a fixed length', async () => {
      await acceptAndReload([accepted]);

      expect(vi.mocked(toast).mock.calls.flat()).not.toContainEqual(
        expect.objectContaining({ title: expect.stringMatching(/\d+ minutes/) }),
      );
    });
  });

  it('confirms a decline in one line', async () => {
    const { result } = renderHook(() => useMarketplaceOffers());
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(() => result.current.act(offer, 'offer.reject'));

    expect(toast).toHaveBeenCalledWith({ title: 'Offer declined.' });
  });

  it('submits revised private counteroffer terms', async () => {
    const { result } = renderHook(() => useMarketplaceOffers());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => {
      result.current.form.setValue('amount', '110.00');
      result.current.form.setValue('quantity', '1');
      result.current.form.setValue('message', 'Meet me here.');
    });

    await act(() => result.current.counter(offer));

    expect(CommerceController.executeMarketplaceCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'offer.counter',
        payload: expect.objectContaining({
          offerId: offer.id,
          amount: { amountMinor: 11_000, currency: 'USD', exponent: 2 },
        }),
      }),
    );
  });

  it('refetches offers and asks for a retry on a revision conflict', async () => {
    const { result } = renderHook(() => useMarketplaceOffers());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    vi.mocked(CommerceController.executeMarketplaceCommand).mockResolvedValue({
      ok: false,
      error: { code: 'REVISION_CONFLICT', message: 'The aggregate changed.', currentRevision: 2 },
    });
    vi.mocked(CommerceController.getMarketplaceOffers).mockClear();

    let succeeded = true;
    await act(async () => {
      succeeded = await result.current.act(offer, 'offer.accept');
    });

    expect(succeeded).toBe(false);
    expect(CommerceController.getMarketplaceOffers).toHaveBeenCalled();
    const { toast } = await import('@/molecules/Toaster/toast');
    expect(vi.mocked(toast)).toHaveBeenCalledWith(
      expect.objectContaining({ description: expect.stringContaining('reloaded') }),
    );
  });

  it('names a removed listing when accepting is refused with LISTING_NOT_ACTIVE', async () => {
    const { toast } = await import('@/molecules/Toaster/toast');
    const { result } = renderHook(() => useMarketplaceOffers());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    vi.mocked(CommerceController.executeMarketplaceCommand).mockResolvedValueOnce({
      ok: false,
      error: {
        code: 'LISTING_NOT_ACTIVE',
        message: 'The seller is not selling this listing right now.',
        reason: 'listing_removed',
      },
    });

    await act(async () => {
      await result.current.act(offer, 'offer.accept');
    });

    expect(vi.mocked(toast).mock.calls.at(-1)?.[0]?.description).toBe('The seller removed this listing.');
  });

  it('maps server and thrown sentinel failures to static copy', async () => {
    const sentinel = 'SENTINEL_SERVER_TEXT_offers';
    const { toast } = await import('@/molecules/Toaster/toast');
    const { result } = renderHook(() => useMarketplaceOffers());
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    vi.mocked(CommerceController.executeMarketplaceCommand).mockResolvedValueOnce({
      ok: false,
      error: { code: 'INVALID_STATE', message: sentinel },
    });
    await act(async () => {
      await result.current.act(offer, 'offer.accept');
    });
    expect(vi.mocked(toast).mock.calls[0]?.[0]?.description).toBeTypeOf('string');
    expect(JSON.stringify(vi.mocked(toast).mock.calls)).not.toContain(sentinel);

    vi.mocked(CommerceController.executeMarketplaceCommand).mockRejectedValueOnce(
      new AppError({
        category: ErrorCategory.Client,
        code: ClientErrorCode.CONFLICT,
        message: sentinel,
        service: ErrorService.Marketplace,
        operation: 'respondToOffer',
      }),
    );
    await act(async () => {
      await result.current.act(offer, 'offer.accept');
    });
    expect(JSON.stringify(vi.mocked(toast).mock.calls)).not.toContain(sentinel);
  });

  it('pauses offer polling while document is hidden', async () => {
    vi.useFakeTimers();
    const setVisibility = (state: DocumentVisibilityState) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    try {
      renderHook(() => useMarketplaceOffers());
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(CommerceController.getMarketplaceOffers).toHaveBeenCalledTimes(1);

      setVisibility('hidden');
      await act(async () => vi.advanceTimersByTimeAsync(240_000));
      expect(CommerceController.getMarketplaceOffers).toHaveBeenCalledTimes(1);

      setVisibility('visible');
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(CommerceController.getMarketplaceOffers).toHaveBeenCalledTimes(2);
    } finally {
      setVisibility('visible');
      vi.useRealTimers();
    }
  });

  afterEach(() => {
    config.mode = 'sandbox';
    config.currentUserPubky = SELLER;
    config.isLoggingOut = false;
    useCommerceStore.getState().reset();
  });

  it('synchronously masks prior account offers before effects flush, clears draft form terms, and never leaks A offers when B rejects', async () => {
    const accountAOffer: MarketplaceOffer = {
      ...offer,
      id: '00000000-0000-4000-8000-000000000949',
      message: 'Private Account A counteroffer terms',
    };
    vi.mocked(CommerceController.getMarketplaceOffers)
      .mockResolvedValueOnce([accountAOffer])
      .mockRejectedValueOnce(new Error('account B read failed'));

    const observed: Array<{
      owner: string | null;
      beforeEffects: boolean;
      offers: MarketplaceOffer[];
      isLoading: boolean;
      error: string | null;
      needsSession: boolean;
    }> = [];
    let effectsFlushed = false;

    const { result, rerender } = renderHook(() => {
      const value = useMarketplaceOffers();
      observed.push({
        owner: config.currentUserPubky,
        beforeEffects: !effectsFlushed,
        offers: value.offers,
        isLoading: value.isLoading,
        error: value.error,
        needsSession: value.needsSession,
      });
      useEffect(() => {
        effectsFlushed = true;
      });
      return value;
    });

    await waitFor(() => expect(result.current.offers).toHaveLength(1));
    act(() => {
      result.current.form.setValue('amount', '95.00');
      result.current.form.setValue('message', 'Secret draft for A');
    });
    expect(result.current.form.getValues('message')).toBe('Secret draft for A');

    observed.length = 0;
    effectsFlushed = false;
    config.currentUserPubky = OTHER_USER;
    rerender();

    // First render for account B BEFORE passive effects flush must never expose account A offers.
    expect(observed.length).toBeGreaterThanOrEqual(1);
    expect(observed[0]).toMatchObject({
      owner: OTHER_USER,
      beforeEffects: true,
      offers: [],
      isLoading: true,
      error: null,
      needsSession: false,
    });
    expect(observed.every((snapshot) => snapshot.offers.length === 0)).toBe(true);

    // Account B's read rejects: account A's offers remain absent and draft counteroffer terms are reset.
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.offers).toEqual([]);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.form.getValues()).toEqual(marketplaceOfferDefaults);
  });

  it('synchronously masks offers during isLoggingOut and pauses polling until logout clears', async () => {
    const { result, rerender } = renderHook(() => useMarketplaceOffers());
    await waitFor(() => expect(result.current.offers).toHaveLength(1));
    vi.mocked(CommerceController.getMarketplaceOffers).mockClear();

    config.isLoggingOut = true;
    rerender();

    expect(result.current.offers).toEqual([]);
    expect(result.current.isLoading).toBe(false);
    expect(CommerceController.getMarketplaceOffers).not.toHaveBeenCalled();

    config.currentUserPubky = null;
    config.isLoggingOut = false;
    rerender();

    expect(result.current.offers).toEqual([]);
    expect(result.current.isLoading).toBe(false);
    expect(CommerceController.getMarketplaceOffers).not.toHaveBeenCalled();
  });

  it('fences late reads after cross-tab AUTH_EPOCH_KEY bump and recovers cleanly on storage event or endAuthScope()', async () => {
    let resolveStale: ((value: MarketplaceOffer[]) => void) | undefined;
    vi.mocked(CommerceController.getMarketplaceOffers)
      .mockResolvedValueOnce([offer])
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveStale = resolve;
          }),
      )
      .mockResolvedValueOnce([]);

    const { result } = renderHook(() => useMarketplaceOffers());
    await waitFor(() => expect(result.current.offers).toHaveLength(1));

    // Start an in-flight refresh, then another tab bumps AUTH_EPOCH_KEY.
    const pendingRefresh = result.current.refresh();
    bumpAuthEpoch();

    // Storage event synchronously masks previous offers and restarts with the fresh epoch.
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: AUTH_EPOCH_KEY }));
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.offers).toEqual([]);

    // Stale read from before the epoch bump settles late: must be ignored.
    await act(async () => {
      resolveStale?.([offer]);
      await pendingRefresh;
    });
    expect(result.current.offers).toEqual([]);

    // Same-tab endAuthScope() aborts and recovers cleanly instead of sticking in loading.
    vi.mocked(CommerceController.getMarketplaceOffers).mockResolvedValueOnce([offer]);
    await act(async () => {
      endAuthScope();
    });
    await waitFor(() => expect(result.current.offers).toHaveLength(1));
    expect(result.current.isLoading).toBe(false);
  });
});
