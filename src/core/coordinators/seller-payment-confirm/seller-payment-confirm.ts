import { ACCOUNT_ROUTES, AUTH_ROUTES } from '@/app/routes';
import { getCommerceAdapterMode, isDurableCommerceMode } from '@/config/commerce';
import { CommerceController } from '@/controllers/commerce/commerce';
import { Coordinator } from '@/coordinators/base/coordinator';
import { routeToRegex } from '@/coordinators/base/coordinators.utils';
import type {
  SellerPaymentConfirmCoordinatorConfig,
  SellerPaymentConfirmCoordinatorState,
} from '@/coordinators/seller-payment-confirm/seller-payment-confirm.types';
import { SELLER_AUTO_CONFIRM_INTERVAL_MS, SELLER_MODE_RECHECK_INTERVAL_MS } from '@/libs/commerce/seller-auto-confirm';
import { Logger } from '@/libs/logger/logger';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useCommerceStore } from '@/stores/commerce/commerce.store';
import { useSellerPaymentConfirmStore } from '@/stores/seller-payment-confirm/seller-payment-confirm.store';

/**
 * SellerPaymentConfirmCoordinator
 *
 * Runs the seller's own automatic payment confirmation while their Shop is
 * open and visible: every pass asks `CommerceController` to confirm the
 * signed-in seller's matching payments, which it does only when that seller
 * turned the setting on in this browser. Several open tabs may confirm the same
 * order; the service lets one of them pay it.
 */
export class SellerPaymentConfirmCoordinator extends Coordinator<
  SellerPaymentConfirmCoordinatorConfig,
  SellerPaymentConfirmCoordinatorState
> {
  private static instance: SellerPaymentConfirmCoordinator | null = null;

  private disabledRoutes: RegExp[] = [
    routeToRegex(ACCOUNT_ROUTES.COMPLETE_PROFILE),
    routeToRegex(AUTH_ROUTES.LOGOUT),
    routeToRegex(AUTH_ROUTES.SIGN_IN),
  ];

  private unsubscribeSettingSync: (() => void) | null = null;
  private unsubscribeCommerceSession: (() => void) | null = null;
  private unsubscribeAutoConfirmSetting: (() => void) | null = null;
  private unsubscribeAuthAccount: (() => void) | null = null;
  private paymentConfirmationMode: 'unchecked' | 'seller' | 'draining' | 'inactive' = 'unchecked';
  private modeEpoch = 0;
  private passInFlight = false;
  private modeCheckInFlightEpoch: number | null = null;
  private lastModeCheckAt = 0;
  private healthRecheckTimer: ReturnType<typeof setTimeout> | null = null;
  private windowFocusHandler: (() => void) | null = null;
  private wasPageVisible = false;
  private lastWatcherRoute = '';

  private constructor() {
    // Confirmations run only while the seller can see their Shop, whatever
    // the notification polling's visibility setting says.
    super({
      initialConfig: {
        intervalMs: SELLER_AUTO_CONFIRM_INTERVAL_MS,
        pollOnStart: true,
        respectPageVisibility: true,
      },
    });
    this.wasPageVisible = this.getState().isPageVisible;
    this.lastWatcherRoute = this.getState().currentRoute;
  }

  public static getInstance(): SellerPaymentConfirmCoordinator {
    if (!SellerPaymentConfirmCoordinator.instance) {
      SellerPaymentConfirmCoordinator.instance = new SellerPaymentConfirmCoordinator();
    }
    return SellerPaymentConfirmCoordinator.instance;
  }

  public static resetInstance(): void {
    if (SellerPaymentConfirmCoordinator.instance) {
      SellerPaymentConfirmCoordinator.instance.destroy();
      SellerPaymentConfirmCoordinator.instance = null;
    }
  }

  public async start() {
    this.unsubscribeSettingSync ??= CommerceController.subscribeSellerPaymentAutoConfirmSync();
    this.unsubscribeCommerceSession ??= useCommerceStore.subscribe((state, prevState) => {
      if (state.marketplaceSession !== prevState.marketplaceSession) {
        this.resetModeAndEvaluate();
      }
    });
    this.unsubscribeAutoConfirmSetting ??= useSellerPaymentConfirmStore.subscribe((state, prevState) => {
      if (state.autoConfirmByPubky !== prevState.autoConfirmByPubky && this.paymentConfirmationMode === 'inactive') {
        this.resetModeAndEvaluate();
      }
    });
    this.unsubscribeAuthAccount ??= useAuthStore.subscribe((state, prevState) => {
      const accountLeftOrSwitched =
        prevState.currentUserPubky !== null && state.currentUserPubky !== prevState.currentUserPubky;
      const sessionDropped = prevState.session !== null && state.session === null;
      const logoutChanged = state.isLoggingOut !== prevState.isLoggingOut;
      if (accountLeftOrSwitched || sessionDropped || logoutChanged) {
        this.resetModeAndEvaluate();
      }
    });
    await super.start();
  }

  public stop(): void {
    this.modeEpoch += 1;
    this.paymentConfirmationMode = 'unchecked';
    this.lastModeCheckAt = 0;
    this.stopHealthWatcher();
    this.unsubscribeSettingSync?.();
    this.unsubscribeSettingSync = null;
    this.unsubscribeCommerceSession?.();
    this.unsubscribeCommerceSession = null;
    this.unsubscribeAutoConfirmSetting?.();
    this.unsubscribeAutoConfirmSetting = null;
    this.unsubscribeAuthAccount?.();
    this.unsubscribeAuthAccount = null;
    super.stop();
  }

  public configure(config: Partial<SellerPaymentConfirmCoordinatorConfig>): void {
    super.configure(config);
    if (config.disabledRoutes) this.disabledRoutes = config.disabledRoutes;
  }

  protected shouldPollAdditionalChecks(): boolean {
    if (!isDurableCommerceMode(getCommerceAdapterMode())) return false;
    if (useAuthStore.getState().isLoggingOut) return false;
    if (this.paymentConfirmationMode === 'inactive') return false;
    return CommerceController.hasActiveMarketplaceSession();
  }

  protected evaluateAndStartPolling(): void {
    const currentVisible = this.getState().isPageVisible;
    const currentRoute = this.getState().currentRoute;
    const becameVisible = !this.wasPageVisible && currentVisible;
    const routeChanged = this.lastWatcherRoute !== currentRoute;
    this.wasPageVisible = currentVisible;
    this.lastWatcherRoute = currentRoute;

    super.evaluateAndStartPolling();
    this.syncHealthWatcher(becameVisible || routeChanged);
  }

  protected async poll(): Promise<void> {
    if (this.passInFlight) return;
    if (!isDurableCommerceMode(getCommerceAdapterMode())) return;
    if (useAuthStore.getState().isLoggingOut) return;
    if (!CommerceController.hasActiveMarketplaceSession()) return;
    if (this.paymentConfirmationMode === 'inactive') return;
    this.passInFlight = true;
    const epoch = this.modeEpoch;
    try {
      const modeCheckDue =
        this.paymentConfirmationMode === 'unchecked' ||
        (this.paymentConfirmationMode === 'seller' &&
          Date.now() - this.lastModeCheckAt >= SELLER_MODE_RECHECK_INTERVAL_MS);
      if (modeCheckDue) {
        try {
          const mode = await CommerceController.fetchPaymentConfirmationMode();
          if (epoch !== this.modeEpoch) return;
          this.lastModeCheckAt = Date.now();
          // Even when the deployment default is `automatic`, earlier orders can
          // remain frozen in `paymentConfirmation === 'seller'`. Drain any open
          // seller-confirmed orders before going inactive.
          this.paymentConfirmationMode = mode === 'seller' ? 'seller' : 'draining';
        } catch (error) {
          if (this.paymentConfirmationMode === 'unchecked') throw error;
          // Transient /health failure while active in `seller` mode: keep
          // confirming waiting orders and retry /health on the next bounded
          // cadence instead of halting confirmations or spamming /health.
          this.lastModeCheckAt = Date.now();
          Logger.warn('Failed to recheck payment confirmation mode while active in seller mode', { error });
        }
      }
      if (epoch !== this.modeEpoch || !CommerceController.hasActiveMarketplaceSession()) return;
      let passSummary: { checkedOrders: boolean; hasRemainingSellerConfirmed: boolean } | undefined;
      const confirmed = await CommerceController.autoConfirmSellerPayments({
        onPassComplete: (summary) => {
          passSummary = summary;
        },
      });
      if (confirmed.length > 0) Logger.info('Confirmed seller payments automatically', { count: confirmed.length });
      if (epoch !== this.modeEpoch) return;
      if (this.paymentConfirmationMode === 'draining' && !passSummary?.hasRemainingSellerConfirmed) {
        this.paymentConfirmationMode = 'inactive';
        this.evaluateAndStartPolling();
      }
    } catch (error) {
      Logger.warn('Automatic seller payment confirmation pass failed', { error });
    } finally {
      this.passInFlight = false;
      if (epoch !== this.modeEpoch && this.shouldPoll()) {
        void this.poll();
      }
    }
  }

  protected isRouteAllowed(): boolean {
    const route = this.getState().currentRoute;
    return !this.disabledRoutes.some((pattern) => pattern.test(route));
  }

  private resetModeAndEvaluate(): void {
    this.modeEpoch += 1;
    this.paymentConfirmationMode = 'unchecked';
    this.lastModeCheckAt = 0;
    this.stopHealthWatcher();
    this.evaluateAndStartPolling();
  }

  private canWatchHealthMode(): boolean {
    if (this.paymentConfirmationMode !== 'inactive') return false;
    if (!this.getState().isManuallyStarted) return false;
    if (!isDurableCommerceMode(getCommerceAdapterMode())) return false;
    if (!CommerceController.hasActiveMarketplaceSession()) return false;
    const authState = useAuthStore.getState();
    if (
      !authState.selectIsAuthenticated() ||
      !authState.hasProfile ||
      !authState.currentUserPubky ||
      authState.isLoggingOut
    ) {
      return false;
    }
    if (!this.isRouteAllowed()) return false;
    if (this.getConfig().respectPageVisibility && !this.getState().isPageVisible) return false;
    return true;
  }

  private syncHealthWatcher(triggerImmediateCheck: boolean): void {
    if (!this.canWatchHealthMode()) {
      this.stopHealthWatcher();
      return;
    }
    if (typeof window !== 'undefined' && !this.windowFocusHandler) {
      this.windowFocusHandler = () => {
        if (this.canWatchHealthMode()) {
          void this.recheckPaymentConfirmationMode();
        }
      };
      window.addEventListener('focus', this.windowFocusHandler);
    }
    if (triggerImmediateCheck) {
      void this.recheckPaymentConfirmationMode();
    } else {
      this.scheduleHealthRecheck();
    }
  }

  private scheduleHealthRecheck(): void {
    if (
      this.healthRecheckTimer !== null ||
      this.modeCheckInFlightEpoch === this.modeEpoch ||
      !this.canWatchHealthMode()
    ) {
      return;
    }
    const epoch = this.modeEpoch;
    this.healthRecheckTimer = setTimeout(() => {
      this.healthRecheckTimer = null;
      if (epoch !== this.modeEpoch || !this.canWatchHealthMode()) return;
      void this.recheckPaymentConfirmationMode();
    }, SELLER_MODE_RECHECK_INTERVAL_MS);
  }

  private stopHealthWatcher(): void {
    if (this.healthRecheckTimer !== null) {
      clearTimeout(this.healthRecheckTimer);
      this.healthRecheckTimer = null;
    }
    if (typeof window !== 'undefined' && this.windowFocusHandler) {
      window.removeEventListener('focus', this.windowFocusHandler);
      this.windowFocusHandler = null;
    }
  }

  private async recheckPaymentConfirmationMode(): Promise<void> {
    if (this.modeCheckInFlightEpoch === this.modeEpoch || !this.canWatchHealthMode()) return;
    if (this.healthRecheckTimer !== null) {
      clearTimeout(this.healthRecheckTimer);
      this.healthRecheckTimer = null;
    }
    const epoch = this.modeEpoch;
    this.modeCheckInFlightEpoch = epoch;
    try {
      const mode = await CommerceController.fetchPaymentConfirmationMode();
      if (epoch !== this.modeEpoch || !this.canWatchHealthMode()) return;
      if (mode === 'seller') {
        this.lastModeCheckAt = Date.now();
        this.stopHealthWatcher();
        this.paymentConfirmationMode = 'seller';
        this.evaluateAndStartPolling();
      }
    } catch (error) {
      Logger.warn('Failed to recheck payment confirmation mode while drained', { error });
    } finally {
      if (this.modeCheckInFlightEpoch === epoch) {
        this.modeCheckInFlightEpoch = null;
      }
      if (epoch === this.modeEpoch && this.canWatchHealthMode()) {
        this.scheduleHealthRecheck();
      }
    }
  }
}
