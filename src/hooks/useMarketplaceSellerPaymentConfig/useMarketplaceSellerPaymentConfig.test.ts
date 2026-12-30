import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

  describe('a load overtaken by a newer answer', () => {
    const stored = { ...config, bitcoinSetup: 'setup_required' as const };

    /** Loads once, then starts a second load whose answer the test controls. */
    async function reloadInFlight() {
      let answer: (value: SellerPaymentConfigOwnView) => void = () => {};
      let fail: (reason: Error) => void = () => {};
      vi.mocked(CommerceController.getMyPaymentConfig)
        .mockReset()
        .mockResolvedValueOnce(stored)
        .mockImplementationOnce(
          () =>
            new Promise((resolve, reject) => {
              answer = resolve;
              fail = reject;
            }),
        );
      const { result } = renderHook(() => useMarketplaceSellerPaymentConfig());
      await waitFor(() => expect(result.current.config).toEqual(stored));
      let reload: Promise<unknown> = Promise.resolve();
      act(() => {
        reload = result.current.refresh();
      });
      expect(result.current.isLoading).toBe(true);
      const settle = (finish: () => void) =>
        act(async () => {
          finish();
          await reload;
        });
      return { result, answer: () => settle(() => answer(stored)), fail: () => settle(() => fail(error('load'))) };
    }

    it('ends loading and keeps a Bitkit confirmation made meanwhile', async () => {
      const { result, answer } = await reloadInFlight();
      act(() => result.current.commitAccountClaimed(true));

      await answer();

      expect(result.current.isLoading).toBe(false);
      expect(result.current.accountClaimed).toBe(true);
    });

    it('ends loading and keeps a configuration saved meanwhile', async () => {
      const saved = { ...config, paypalMerchantEmail: 'seller@example.com' };
      vi.mocked(CommerceController.putMyPaymentConfig).mockReset().mockResolvedValue(saved);
      const { result, answer } = await reloadInFlight();
      await act(async () => {
        await result.current.save({ bitcoinEnabled: true, paypalMerchantEmail: 'seller@example.com' });
      });

      await answer();

      expect(result.current.isLoading).toBe(false);
      expect(result.current.config).toEqual(saved);
      expect(result.current.accountClaimed).toBe(true);
    });

    it('ends loading without an error when it fails after a Bitkit confirmation', async () => {
      const { result, fail } = await reloadInFlight();
      act(() => result.current.commitAccountClaimed(true));

      await fail();

      expect(result.current.isLoading).toBe(false);
      expect(result.current.loadError).toBeNull();
      expect(result.current.accountClaimed).toBe(true);
    });

    it('keeps loading until the newest load ends', async () => {
      const { result, answer } = await reloadInFlight();
      let answerNewest: (value: SellerPaymentConfigOwnView) => void = () => {};
      vi.mocked(CommerceController.getMyPaymentConfig).mockImplementationOnce(
        () => new Promise((resolve) => (answerNewest = resolve)),
      );
      let newest: Promise<unknown> = Promise.resolve();
      act(() => {
        newest = result.current.refresh();
      });

      await answer();
      expect(result.current.isLoading).toBe(true);

      await act(async () => {
        answerNewest(config);
        await newest;
      });
      expect(result.current.isLoading).toBe(false);
      expect(result.current.config).toEqual(config);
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

    it('adopts a definite answer from a save or a config-only refresh, and keeps it when a service omits the field', async () => {
      vi.mocked(CommerceController.getMyPaymentConfig)
        .mockReset()
        .mockResolvedValueOnce({ ...config, bitcoinSetup: 'setup_required' })
        .mockResolvedValueOnce({ ...config, bitcoinSetup: undefined });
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

    it.each(
      (['save', 'refreshOwnConfig'] as const).flatMap((action) =>
        (['setup_required', 'unavailable'] as const).map((bitcoinSetup) => ({ action, bitcoinSetup })),
      ),
    )(
      'stops calling Bitkit connected when a $action answers $bitcoinSetup, without an action',
      async ({ action, bitcoinSetup }) => {
        const answer = { ...config, bitcoinSetup, bitcoinSetupAction: null } as const;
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

    it('lets a save supersede an older full load of the same session', async () => {
      let returnOlder!: (value: SellerPaymentConfigOwnView) => void;
      vi.mocked(CommerceController.getMyPaymentConfig)
        .mockReset()
        .mockResolvedValueOnce({ ...config, bitcoinSetup: 'setup_required' })
        .mockReturnValueOnce(new Promise((resolve) => (returnOlder = resolve)));
      vi.mocked(CommerceController.putMyPaymentConfig).mockReset().mockResolvedValue(config);
      const { result } = renderHook(() => useMarketplaceSellerPaymentConfig());
      await waitFor(() => expect(result.current.accountClaimed).toBe(false));

      let older!: Promise<unknown>;
      act(() => {
        older = result.current.refresh();
      });
      await act(async () => {
        await result.current.save({ bitcoinEnabled: true, paypalMerchantEmail: '' });
      });
      await act(async () => {
        returnOlder({ ...config, bitcoinSetup: 'setup_required' });
        await older;
      });
      expect(result.current.accountClaimed).toBe(true);
      expect(result.current.config).toEqual(config);
      expect(result.current.isLoading).toBe(false);
    });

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

  describe('an answer to a session that has ended', () => {
    const session = {
      pubky: 'y'.repeat(52),
      capabilities: '/pub/pubky.app/:rw',
      expiresAt: '2026-09-21T12:00:00.000Z',
      issuedAt: '2026-09-13T12:00:00.000Z',
    };
    const newSessions = [
      ['the same seller renewed it', { ...session, issuedAt: '2026-09-13T13:00:00.000Z' }],
      ['another seller signed in', { ...session, pubky: 'o'.repeat(52) }],
    ] as const;
    const notReady = {
      ...config,
      bitcoinEnabled: false,
      bitcoinSetup: 'setup_required',
      bitcoinSetupAction: null,
    } as const;

    function deferred<T>() {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((settle) => (resolve = settle));
      return { promise, resolve };
    }

    beforeEach(() => {
      vi.mocked(toast).mockClear();
      vi.mocked(CommerceController.getMyPaymentConfig)
        .mockReset()
        .mockResolvedValueOnce({ ...config, bitcoinEnabled: false });
      useCommerceStore.setState({ marketplaceSession: session });
    });
    afterEach(() => {
      useCommerceStore.getState().reset();
    });

    /** Starts ready with Bitcoin off; `start` runs in that session, and its answer comes back only after the next one loads. */
    async function answerAfterNewSession<T>(
      newSession: typeof session,
      oldAnswer: ReturnType<typeof deferred<SellerPaymentConfigOwnView>>,
      start: (hook: ReturnType<typeof useMarketplaceSellerPaymentConfig>) => Promise<T>,
    ) {
      const newLoad = deferred<SellerPaymentConfigOwnView>();
      const { result } = renderHook(() => useMarketplaceSellerPaymentConfig());
      await waitFor(() => expect(result.current.accountClaimed).toBe(true));
      let started!: Promise<T>;
      act(() => {
        started = start(result.current);
      });
      vi.mocked(CommerceController.getMyPaymentConfig).mockReturnValueOnce(newLoad.promise);
      act(() => useCommerceStore.setState({ marketplaceSession: newSession }));

      let answer!: T;
      await act(async () => {
        oldAnswer.resolve({ ...config, bitcoinEnabled: false });
        answer = await started;
      });
      const whileLoading = { ...result.current };
      await act(async () => {
        newLoad.resolve(notReady);
        await newLoad.promise;
      });
      return { answer, whileLoading, result };
    }

    it.each(newSessions)('ignores a save when %s, and leaves the loading to the new load', async (_, newSession) => {
      const put = deferred<SellerPaymentConfigOwnView>();
      vi.mocked(CommerceController.putMyPaymentConfig).mockReset().mockReturnValueOnce(put.promise);

      const { answer, whileLoading, result } = await answerAfterNewSession(newSession, put, (hook) =>
        hook.save({ bitcoinEnabled: false, paypalMerchantEmail: '' }),
      );

      expect(answer).toBe(false);
      expect(toast).not.toHaveBeenCalled();
      expect(whileLoading).toMatchObject({ isLoading: true, isSaving: false });
      expect(result.current).toMatchObject({ isLoading: false, accountClaimed: null, config: notReady });
    });

    it.each(['refresh', 'refreshOwnConfig'] as const)(
      'reads no connection from a %s, so a finished setup is not confirmed with it',
      async (action) => {
        const read = deferred<SellerPaymentConfigOwnView>();
        vi.mocked(CommerceController.getMyPaymentConfig).mockReturnValueOnce(read.promise);

        const { answer, whileLoading, result } = await answerAfterNewSession<unknown>(newSessions[0][1], read, (hook) =>
          hook[action](),
        );

        expect(answer).toBeNull();
        expect(whileLoading.isLoading).toBe(true);
        expect(result.current).toMatchObject({ isLoading: false, accountClaimed: null, config: notReady });
      },
    );
  });
});
