import { CommerceController } from '@/controllers/commerce/commerce';
import { getMarketplaceGrantSessionEnabled } from '@/libs/runtime-config/runtime-config';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useCommerceStore } from '@/stores/commerce/commerce.store';

/**
 * Keeps a grant-backed sign-in supplied with a marketplace session, so the
 * seller and buyer never see the "Enable selling" approval: after sign-in or
 * restore, and again when the session expires or is rejected, it asks
 * {@link CommerceController.ensureMarketplaceSessionFromGrant} to adopt or
 * mint one. Off unless `marketplaceGrantSessionEnabled`. A refused mint, or a
 * minted session the service rejected, is not retried for the same sign-in;
 * the approval flow stays the fallback.
 */
export class MarketplaceGrantSessionCoordinator {
  private static instance: MarketplaceGrantSessionCoordinator | null = null;

  private started = false;
  private generation = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribers: Array<() => void> = [];

  private constructor() {}

  public static getInstance(): MarketplaceGrantSessionCoordinator {
    if (!MarketplaceGrantSessionCoordinator.instance) {
      MarketplaceGrantSessionCoordinator.instance = new MarketplaceGrantSessionCoordinator();
    }
    return MarketplaceGrantSessionCoordinator.instance;
  }

  public static resetInstance(): void {
    MarketplaceGrantSessionCoordinator.instance?.stop();
    MarketplaceGrantSessionCoordinator.instance = null;
  }

  public start(): void {
    if (this.started) return;
    this.started = true;
    this.unsubscribers = [
      useAuthStore.subscribe((state, previous) => {
        if (state.session !== previous.session || state.isLoggingOut !== previous.isLoggingOut) {
          this.generation += 1;
          this.clearRetryTimer();
          this.evaluate();
        }
      }),
      useCommerceStore.subscribe((state, previous) => {
        if (state.marketplaceSession) {
          this.clearRetryTimer();
          return;
        }
        if (previous.marketplaceSession && !state.marketplaceSession) {
          this.generation += 1;
          this.clearRetryTimer();
          this.evaluate();
        }
      }),
    ];
    this.evaluate();
  }

  public stop(): void {
    this.started = false;
    this.generation += 1;
    this.clearRetryTimer();
    for (const unsubscribe of this.unsubscribers) unsubscribe();
    this.unsubscribers = [];
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private evaluate(): void {
    if (!this.started || !getMarketplaceGrantSessionEnabled()) return;
    const auth = useAuthStore.getState();
    const session = auth.session;
    if (!session?.grant || auth.isLoggingOut) return;
    if (useCommerceStore.getState().marketplaceSession) {
      this.clearRetryTimer();
      return;
    }
    const generation = ++this.generation;
    this.clearRetryTimer();
    // The controller resolves null on refusal; nothing here may reject unhandled.
    void CommerceController.ensureMarketplaceSessionFromGrant()
      .then((installed) => {
        if (!this.started || generation !== this.generation || installed) return;
        const currentAuth = useAuthStore.getState();
        if (currentAuth.session !== session || currentAuth.isLoggingOut) return;
        if (useCommerceStore.getState().marketplaceSession) return;
        const retryDelayMs = CommerceController.getGrantSessionRetryDelayMs();
        if (retryDelayMs === null) return;
        this.clearRetryTimer();
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null;
          if (!this.started || generation !== this.generation) return;
          this.evaluate();
        }, retryDelayMs);
      })
      .catch(() => undefined);
  }
}
