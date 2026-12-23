import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CommerceController } from '@/controllers/commerce/commerce';
import { REGION_UNAVAILABLE_MESSAGE } from '@/libs/commerce/eu-region';
import { MARKETPLACE_FAILURE_MESSAGES } from '@/libs/commerce/failure-messages';
import type { SellerPaymentConfigOwnView } from '@/libs/commerce/payment-methods';
import {
  COMMERCE_BLOCKED_MESSAGE,
  COMMERCE_UNKNOWN_REGION_MESSAGE,
  SELLING_BLOCKED_COUNTRY_MESSAGE,
  SELLING_BLOCKED_MESSAGE,
} from '@/libs/commerce/region-modes';
import { AppError } from '@/libs/error/error';
import { AuthErrorCode, ClientErrorCode } from '@/libs/error/error.codes';
import { ErrorCategory, ErrorService } from '@/libs/error/error.types';
import { toast } from '@/molecules/Toaster/toast';
import { useCommerceStore } from '@/stores/commerce/commerce.store';
import { asOpaque } from '@/test-utils/type-assertions';
import { useMarketplaceSellerPaymentConfig } from './useMarketplaceSellerPaymentConfig';

vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: {
    getMyPaymentConfig: vi.fn(),
    putMyPaymentConfig: vi.fn(),
  },
}));
vi.mock('@/molecules/Toaster/toast', () => ({ toast: vi.fn() }));
vi.mock('@/libs/logger/logger', () => ({ Logger: { error: vi.fn(), warn: vi.fn() } }));

const error = (operation: string) =>
  new AppError({
    category: ErrorCategory.Client,
    code: ClientErrorCode.CONFLICT,
    message: `SENTINEL_SELLER_PAYMENT_${operation}`,
    service: ErrorService.Marketplace,
    operation,
  });

const config = {
  bitcoinEnabled: true,
  bitcoinSetup: 'ready' as const,
  paypalMerchantEmail: null,
  updatedAt: '2026-09-09T00:00:00.000Z',
};

describe('useMarketplaceSellerPaymentConfig', () => {
  it('uses static copy for configuration load and save failures', async () => {
    vi.mocked(CommerceController.getMyPaymentConfig).mockRejectedValueOnce(error('load'));
    const { result } = renderHook(() => useMarketplaceSellerPaymentConfig());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.loadError).toBeTruthy();
    expect(result.current.loadError).not.toContain('SENTINEL_SELLER_PAYMENT_load');

    vi.mocked(CommerceController.putMyPaymentConfig).mockRejectedValueOnce(error('save'));
    await act(async () => {
      await result.current.save({
        bitcoinEnabled: true,
        paypalMerchantEmail: '',
      });
    });
    const saveDescription = vi.mocked(toast).mock.calls.at(-1)?.[0]?.description;
    expect(saveDescription).toBeTypeOf('string');
    expect(saveDescription).not.toContain('SENTINEL_SELLER_PAYMENT_save');
  });

  describe('a refused save', () => {
    const refusal = (context: Record<string, unknown>) =>
      new AppError({
        category: ErrorCategory.Client,
        code: ClientErrorCode.BAD_REQUEST,
        message: 'SENTINEL_SERVICE_TEXT',
        service: ErrorService.Marketplace,
        operation: 'putMyPaymentConfig',
        context: { statusCode: 409, ...context },
      });

    async function saveRefusedWith(error: AppError) {
      vi.mocked(CommerceController.getMyPaymentConfig).mockResolvedValue(config);
      vi.mocked(CommerceController.putMyPaymentConfig).mockRejectedValueOnce(error);
      const { result } = renderHook(() => useMarketplaceSellerPaymentConfig());
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      vi.mocked(toast).mockClear();
      let saved: unknown;
      await act(async () => {
        saved = await result.current.save({ bitcoinEnabled: true, paypalMerchantEmail: '' });
      });
      return { saved, toasts: vi.mocked(toast).mock.calls.map(([call]) => call) };
    }

    it.each([
      ['SELLER_UNAVAILABLE_IN_REGION', 'seller_region_blocked', SELLING_BLOCKED_COUNTRY_MESSAGE],
      ['SELLER_UNAVAILABLE_IN_REGION', 'seller_ip_blocked', SELLING_BLOCKED_MESSAGE],
      ['COMMERCE_UNAVAILABLE_IN_REGION', 'buyer_region_blocked', COMMERCE_BLOCKED_MESSAGE],
      ['COMMERCE_UNAVAILABLE_IN_REGION', 'buyer_region_unknown', COMMERCE_UNKNOWN_REGION_MESSAGE],
    ])('raises one error toast with the sentence for %s / %s', async (serviceCode, reason, sentence) => {
      const { saved, toasts } = await saveRefusedWith(refusal({ serviceCode, reason }));

      expect(saved).toBe(false);
      expect(toasts).toEqual([{ variant: 'error', title: 'Saving payment settings failed', description: sentence }]);
    });

    it('reads the code alone when the service sent no reason', async () => {
      const { toasts } = await saveRefusedWith(refusal({ serviceCode: 'SELLER_UNAVAILABLE_IN_REGION' }));
      expect(toasts[0]).toMatchObject({ variant: 'error', description: REGION_UNAVAILABLE_MESSAGE });
    });

    it('keeps the static copy, and never the service text, for any other refusal', async () => {
      const { toasts } = await saveRefusedWith(
        refusal({ serviceCode: 'INVALID_STATE', reason: 'invalid_paypal_email' }),
      );

      expect(toasts).toEqual([
        {
          variant: 'error',
          title: 'Saving payment settings failed',
          description: MARKETPLACE_FAILURE_MESSAGES.paymentSettingsSave,
        },
      ]);
    });

    it('keeps the static copy for a failure that is not a service refusal', async () => {
      const { saved, toasts } = await saveRefusedWith(asOpaque<AppError>(new Error('offline')));

      expect(saved).toBe(false);
      expect(toasts[0]).toMatchObject({ description: MARKETPLACE_FAILURE_MESSAGES.paymentSettingsSave });
    });
  });

  it('refetches payment config and claim state when the marketplace session becomes active', async () => {
    const sessionError = new AppError({
      category: ErrorCategory.Auth,
      code: AuthErrorCode.SESSION_EXPIRED,
      message: 'Connect a marketplace session to continue.',
      service: ErrorService.Marketplace,
      operation: 'getMyPaymentConfig',
    });
    useCommerceStore.setState({ marketplaceSession: null });
    vi.mocked(CommerceController.getMyPaymentConfig).mockRejectedValueOnce(sessionError).mockResolvedValueOnce(config);

    const { result } = renderHook(() => useMarketplaceSellerPaymentConfig());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.loadError).toBe('Your marketplace session expired. Reconnect and try again.');

    await act(async () => {
      useCommerceStore.getState().setMarketplaceSession({
        pubky: 'y'.repeat(52),
        capabilities: '/pub/pubky.app/:rw',
        expiresAt: '2026-09-21T12:00:00.000Z',
        issuedAt: '2026-09-13T12:00:00.000Z',
      });
    });

    await waitFor(() => {
      expect(result.current.config).toEqual(config);
      expect(result.current.accountClaimed).toBe(true);
      expect(result.current.loadError).toBeNull();
      expect(result.current.isLoading).toBe(false);
    });
    expect(CommerceController.getMyPaymentConfig).toHaveBeenCalledTimes(2);
    useCommerceStore.getState().reset();
  });

  it('sends only the Bitcoin and PayPal rails when saving', async () => {
    vi.mocked(CommerceController.getMyPaymentConfig).mockResolvedValue(config);
    vi.mocked(CommerceController.putMyPaymentConfig).mockReset().mockResolvedValue(config);
    const { result } = renderHook(() => useMarketplaceSellerPaymentConfig());
    await waitFor(() => expect(result.current.config).not.toBeNull());

    await act(async () => {
      await result.current.save({ bitcoinEnabled: true, paypalMerchantEmail: ' seller@example.com ' });
    });

    expect(vi.mocked(CommerceController.putMyPaymentConfig).mock.calls[0]?.[0]).toStrictEqual({
      bitcoinEnabled: true,
      paypalMerchantEmail: 'seller@example.com',
    });
    expect(result.current).not.toHaveProperty('clearStripeKey');
    expect(result.current).not.toHaveProperty('startClaim');
  });

  describe('USDT consent and readiness', () => {
    const usdtConfig = {
      ...config,
      usdtEnabled: true,
      usdtSetup: 'ready' as const,
      usdtSetupAction: null,
    };

    it('sends usdtEnabled only when the caller supplies it', async () => {
      vi.mocked(CommerceController.getMyPaymentConfig).mockResolvedValue(config);
      vi.mocked(CommerceController.putMyPaymentConfig).mockReset().mockResolvedValue(config);
      const { result } = renderHook(() => useMarketplaceSellerPaymentConfig());
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      const base = { bitcoinEnabled: true, paypalMerchantEmail: '' };

      await act(async () => {
        await result.current.save(base);
      });
      expect(vi.mocked(CommerceController.putMyPaymentConfig).mock.calls[0]?.[0]).not.toHaveProperty('usdtEnabled');

      await act(async () => {
        await result.current.save({ ...base, usdtEnabled: false });
      });
      expect(vi.mocked(CommerceController.putMyPaymentConfig).mock.calls[1]?.[0]).toMatchObject({ usdtEnabled: false });
    });

    it('refreshOwnConfig re-reads only the stored configuration, without a loading state', async () => {
      vi.mocked(CommerceController.getMyPaymentConfig)
        .mockReset()
        .mockResolvedValueOnce(config)
        .mockResolvedValue(usdtConfig);
      const { result } = renderHook(() => useMarketplaceSellerPaymentConfig());
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      let refreshed: unknown;
      await act(async () => {
        refreshed = await result.current.refreshOwnConfig();
      });
      expect(refreshed).toEqual(usdtConfig);
      expect(result.current.config).toEqual(usdtConfig);
      expect(result.current.isLoading).toBe(false);
      expect(CommerceController.getMyPaymentConfig).toHaveBeenCalledTimes(2);
    });

    it('refreshOwnConfig resolves null and keeps the last configuration when the read fails', async () => {
      vi.mocked(CommerceController.getMyPaymentConfig)
        .mockReset()
        .mockResolvedValueOnce(usdtConfig)
        .mockRejectedValueOnce(error('refresh'));
      const { result } = renderHook(() => useMarketplaceSellerPaymentConfig());
      await waitFor(() => expect(result.current.config).toEqual(usdtConfig));

      let refreshed: unknown = 'unset';
      await act(async () => {
        refreshed = await result.current.refreshOwnConfig();
      });
      expect(refreshed).toBeNull();
      expect(result.current.config).toEqual(usdtConfig);
      expect(result.current.loadError).toBeNull();
    });

    it('lets only the latest overlapping refreshOwnConfig update the configuration', async () => {
      let releaseStale: (value: typeof config) => void = () => {};
      vi.mocked(CommerceController.getMyPaymentConfig)
        .mockReset()
        .mockResolvedValueOnce(config)
        .mockImplementationOnce(() => new Promise((resolve) => (releaseStale = resolve)))
        .mockResolvedValueOnce(usdtConfig);
      const { result } = renderHook(() => useMarketplaceSellerPaymentConfig());
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      let stale: Promise<unknown> = Promise.resolve();
      act(() => {
        stale = result.current.refreshOwnConfig();
      });
      await act(async () => {
        await result.current.refreshOwnConfig();
      });
      await act(async () => {
        releaseStale({ ...config, bitcoinEnabled: false });
        await stale;
      });
      expect(result.current.config).toEqual(usdtConfig);
    });
  });

  describe('Bitkit setup from bitcoin_setup', () => {
    it.each([
      ['ready', true],
      ['setup_required', false],
      ['unavailable', null],
      [undefined, null],
    ] as const)('reads bitcoinSetup=%s as accountClaimed=%s', async (bitcoinSetup, expected) => {
      vi.mocked(CommerceController.getMyPaymentConfig)
        .mockReset()
        .mockResolvedValue({ ...config, bitcoinSetup });
      const { result } = renderHook(() => useMarketplaceSellerPaymentConfig());
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(result.current.accountClaimed).toBe(expected);
    });

    it('returns the fresh answer from refresh, as the Bitkit callback expects', async () => {
      vi.mocked(CommerceController.getMyPaymentConfig)
        .mockReset()
        .mockResolvedValueOnce({ ...config, bitcoinSetup: 'setup_required' })
        .mockResolvedValueOnce(config);
      const { result } = renderHook(() => useMarketplaceSellerPaymentConfig());
      await waitFor(() => expect(result.current.accountClaimed).toBe(false));

      let claimed: unknown;
      await act(async () => {
        claimed = await result.current.refresh();
      });
      expect(claimed).toBe(true);
      expect(result.current.accountClaimed).toBe(true);
    });

    it('adopts a definite answer from a save or a config-only refresh, and keeps it on unavailable', async () => {
      vi.mocked(CommerceController.getMyPaymentConfig)
        .mockReset()
        .mockResolvedValueOnce({ ...config, bitcoinSetup: 'setup_required' })
        .mockResolvedValueOnce({ ...config, bitcoinSetup: 'unavailable' });
      vi.mocked(CommerceController.putMyPaymentConfig).mockReset().mockResolvedValue(config);
      const { result } = renderHook(() => useMarketplaceSellerPaymentConfig());
      await waitFor(() => expect(result.current.accountClaimed).toBe(false));

      await act(async () => {
        await result.current.save({ bitcoinEnabled: true, paypalMerchantEmail: '' });
      });
      expect(result.current.accountClaimed).toBe(true);

      await act(async () => {
        await result.current.refreshOwnConfig();
      });
      expect(result.current.accountClaimed).toBe(true);
    });

    it.each([
      ['unavailable', { bitcoinSetup: 'unavailable', bitcoinSetupAction: null }],
      ['setup_required without an action', { bitcoinSetup: 'setup_required', bitcoinSetupAction: null }],
    ] as const)('keeps asking for the reconnect when a later answer is %s', async (_, answer) => {
      vi.mocked(CommerceController.getMyPaymentConfig)
        .mockReset()
        .mockResolvedValueOnce({ ...config, bitcoinSetup: 'setup_required', bitcoinSetupAction: 'reconnect' })
        .mockResolvedValueOnce({ ...config, ...answer });
      vi.mocked(CommerceController.putMyPaymentConfig)
        .mockReset()
        .mockResolvedValue({ ...config, ...answer });
      const { result } = renderHook(() => useMarketplaceSellerPaymentConfig());
      await waitFor(() => expect(result.current.accountClaimed).toBe(false));

      await act(async () => {
        await result.current.refreshOwnConfig();
      });
      expect(result.current.accountClaimed).toBe(false);
      expect(result.current.config?.bitcoinSetupAction).toBe('reconnect');

      await act(async () => {
        await result.current.save({ bitcoinEnabled: false, paypalMerchantEmail: '' });
      });
      expect(result.current.accountClaimed).toBe(false);
      expect(result.current.config?.bitcoinSetupAction).toBe('reconnect');
    });

    it.each(['save', 'refreshOwnConfig'] as const)(
      'stops calling Bitkit connected when a %s says it is not ready, without saying why',
      async (action) => {
        const answer = { ...config, bitcoinSetup: 'setup_required', bitcoinSetupAction: null } as const;
        vi.mocked(CommerceController.getMyPaymentConfig)
          .mockReset()
          .mockResolvedValueOnce(config)
          .mockResolvedValueOnce(answer);
        vi.mocked(CommerceController.putMyPaymentConfig).mockReset().mockResolvedValue(answer);
        const { result } = renderHook(() => useMarketplaceSellerPaymentConfig());
        await waitFor(() => expect(result.current.accountClaimed).toBe(true));

        await act(async () => {
          if (action === 'save') await result.current.save({ bitcoinEnabled: true, paypalMerchantEmail: '' });
          else await result.current.refreshOwnConfig();
        });
        expect(result.current.accountClaimed).toBeNull();
      },
    );

    it.each([
      ['an answer that Bitkit is not ready', { bitcoinSetup: 'setup_required', bitcoinSetupAction: null }, null],
      ['a definite answer', { bitcoinSetup: 'setup_required', bitcoinSetupAction: 'reconnect' }, false],
    ] as const)(
      'ignores an older full load after %s, and stops loading once it returns',
      async (_, answer, expected) => {
        let returnOlder!: (value: typeof config) => void;
        vi.mocked(CommerceController.getMyPaymentConfig)
          .mockReset()
          .mockResolvedValueOnce(config)
          .mockReturnValueOnce(new Promise((resolve) => (returnOlder = resolve)))
          .mockResolvedValueOnce({ ...config, ...answer });
        const { result } = renderHook(() => useMarketplaceSellerPaymentConfig());
        await waitFor(() => expect(result.current.accountClaimed).toBe(true));

        let older!: Promise<unknown>;
        act(() => {
          older = result.current.refresh();
        });
        // The refresh starts after the load, so only the load's answer is the older one.
        await act(async () => {
          await result.current.refreshOwnConfig();
        });
        await act(async () => {
          returnOlder(config);
          await older;
        });
        expect(result.current.accountClaimed).toBe(expected);
        expect(result.current.config?.bitcoinSetup).toBe('setup_required');
        expect(result.current.isLoading).toBe(false);
      },
    );

    it('never lets an older config refresh replace a newer Bitkit confirmation', async () => {
      let releaseStale: (value: SellerPaymentConfigOwnView) => void = () => {};
      vi.mocked(CommerceController.getMyPaymentConfig)
        .mockReset()
        .mockResolvedValueOnce({ ...config, bitcoinSetup: 'setup_required' })
        .mockImplementationOnce(() => new Promise((resolve) => (releaseStale = resolve)))
        .mockResolvedValueOnce(config);
      const { result } = renderHook(() => useMarketplaceSellerPaymentConfig());
      await waitFor(() => expect(result.current.accountClaimed).toBe(false));

      let stale: Promise<unknown> = Promise.resolve();
      act(() => {
        stale = result.current.refreshOwnConfig();
      });
      await act(async () => {
        await result.current.refresh();
      });
      expect(result.current.accountClaimed).toBe(true);

      let staleResult: unknown;
      await act(async () => {
        releaseStale({ ...config, bitcoinSetup: 'setup_required', bitcoinEnabled: false });
        staleResult = await stale;
      });
      expect(staleResult).toMatchObject({ bitcoinSetup: 'setup_required' });
      expect(result.current.accountClaimed).toBe(true);
      expect(result.current.config).toEqual(config);
    });
  });
});
