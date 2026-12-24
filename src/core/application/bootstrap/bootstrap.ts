import { UserApplication } from '@/application/user/user';
import { getModerationId } from '@/config/moderation';
import { isStoreMode } from '@/config/store-mode';
import { isAppError } from '@/libs/error/error.utils';
import { Logger } from '@/libs/logger/logger';
import type { Pubky } from '@/models/models.types';

export class BootstrapApplication {
  private static moderationFollowAbortController: AbortController | null = null;

  private constructor() {}

  /** Cancel detached moderation-follow work before account-local state changes ownership. */
  static cancelModerationFollow(): void {
    this.moderationFollowAbortController?.abort();
    this.moderationFollowAbortController = null;
  }

  /** The Shop starts its follow independently of sign-in. Each Market surface fetches the data it displays. */
  static async initialize({ pubky, signal }: { pubky: Pubky; signal?: AbortSignal }): Promise<void> {
    this.cancelModerationFollow();
    if (signal?.aborted) return;
    if (isStoreMode()) return await this.initializeStore({ pubky, signal });
    const controller = new AbortController();
    this.moderationFollowAbortController = controller;
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    void this.ensureModerationFollow(pubky, controller).finally(() => signal?.removeEventListener('abort', abort));
  }

  /**
   * A store's sign-in reads no Nexus and creates no moderation follow. It caches the user's own
   * profile from their homeserver so the header can name them; a failed read leaves the name out
   * and never fails sign-in.
   */
  private static async initializeStore({ pubky, signal }: { pubky: Pubky; signal?: AbortSignal }): Promise<void> {
    try {
      await UserApplication.fetchDetails(signal ? { userId: pubky, signal } : { userId: pubky });
    } catch (error) {
      if (signal?.aborted) throw error;
      // AppError factories already report at their origin. Only unexpected raw failures need a warning.
      if (!isAppError(error)) Logger.warn('Unexpected profile read failure during store sign-in', { error });
    }
    signal?.throwIfAborted();
  }

  /** Keep the one-time default follow off the authentication critical path. */
  private static async ensureModerationFollow(pubky: Pubky, controller: AbortController): Promise<void> {
    const { signal } = controller;
    try {
      await UserApplication.ensureModerationFollow({
        follower: pubky,
        moderationId: getModerationId(),
        signal,
      });
    } catch (error) {
      // AppError factories already report at their origin. Only unexpected raw failures need a warning.
      if (!signal.aborted && !isAppError(error)) {
        Logger.warn('Unexpected moderation-follow bootstrap failure', { error });
      }
    } finally {
      if (this.moderationFollowAbortController === controller) this.moderationFollowAbortController = null;
    }
  }
}
