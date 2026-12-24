import { ChatApplication } from '@/application/chat/chat';
import type { ChatOpenResult, ChatOutboxSends, ChatSyncOutcome, ChatSyncReason } from '@/application/chat/chat.types';
import { CommerceApplication } from '@/application/commerce/commerce';
import { UserApplication } from '@/application/user/user';
import { CHAT_PING_MAX_HANDLING_ATTEMPTS } from '@/config/chat';
import { getStoreState } from '@/config/store-mode';
import { captureAuthScope } from '@/controllers/auth/auth-scope';
import { StoreSellerGate } from '@/controllers/store-seller-gate/store-seller-gate';
import { isChatPingSlot } from '@/libs/chat/paths';
import { isChatPing } from '@/libs/chat/schemas';
import { type AppError, isAppError } from '@/libs/error/error';
import { ValidationErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import { ErrorService } from '@/libs/error/error.types';
import { Logger } from '@/libs/logger/logger';
import { isPubkyIdentifier, stripPubkyPrefix } from '@/libs/utils/utils';
import type { ChatContext } from '@/models/chat/chat.schema';
import type { Pubky } from '@/models/models.types';
import type { StoreThreadRoles } from '@/pipes/commerce/store-seller-side';
import type { THomeserverResourceEvent } from '@/services/homeserver/homeserver.types';
import type { InboxAvailability, InboxPing, InboxPingRef } from '@/services/inbox/inbox.types';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useChatStore } from '@/stores/chat/chat.store';
import type { ChatConversationView, ChatMessageView, ChatSendParams } from './chat.types';

/** The refusal produced when a store thread is closed to this viewer. */
export function isStoreThreadRefusal(error: unknown): error is AppError {
  return isAppError(error) && error.code === 'FORBIDDEN' && error.operation === 'assertCanSellHere';
}

/**
 * UI and coordinator entry point for chat. `get*` reads Dexie, `fetch*`
 * touches homeservers or the inbox, `commit*` writes locally first and
 * syncs after. The signed-in pubky is implicit; every method throws when
 * nobody is signed in. Every write path captures the auth scope on entry, so
 * work still running when that pubky signs out stops before its next write.
 * In a store, a viewer who does not sell here communicates exclusively with
 * the claimed store seller (`isAllowedStorePeer`).
 */
export class ChatController {
  private constructor() {}

  private static me(): string {
    return useAuthStore.getState().selectCurrentUserPubky();
  }

  /**
   * In store mode, a viewer who does not sell here has only the claimed store seller as a counterparty.
   * Outside store mode and for the claimed store seller, every peer is allowed.
   */
  private static isAllowedStorePeer(me: string, peer: string): boolean {
    if (StoreSellerGate.canSellHere(me)) return true;
    const storeState = getStoreState();
    return storeState.kind === 'claimed' && stripPubkyPrefix(peer.trim()) === storeState.seller;
  }

  private static isStoreSyncSuspended(): boolean {
    const kind = getStoreState().kind;
    return kind === 'unclaimed' || kind === 'unavailable';
  }

  private static peerAllowed(me: string): ((peer: string) => boolean) | undefined {
    if (StoreSellerGate.canSellHere(me)) return undefined;
    return (peer) => this.isAllowedStorePeer(me, peer);
  }

  private static assertAllowedStorePeer(me: string, peer: string): void {
    if (!this.isAllowedStorePeer(me, peer)) StoreSellerGate.assertCanSellHere(me);
  }

  static normalizePeer(input: string): string {
    const peer = stripPubkyPrefix(input.trim());
    if (!isPubkyIdentifier(peer)) {
      throw Err.validation(ValidationErrorCode.INVALID_INPUT, 'That is not a valid Pubky.', {
        service: ErrorService.Local,
        operation: 'normalizePeer',
      });
    }
    return peer;
  }

  // ---------------------------------------------------------------- identity

  static async getOrFetchIdentity(): Promise<'ready' | 'needs_reauth'> {
    const signal = captureAuthScope();
    const store = useChatStore.getState();
    try {
      const state = await ChatApplication.ensureIdentity(this.me(), signal);
      signal.throwIfAborted();
      store.setIdentityState(state);
      return state;
    } catch (error) {
      if (!signal.aborted) store.setIdentityState('error');
      throw error;
    }
  }

  // ----------------------------------------------------------- local reads

  /**
   * The inbox list; `includeEmpty` also returns threads that were only opened (the coordinator streams
   * them). In a store, a buyer's list holds only the conversation with the store seller.
   */
  static async getConversations(options: { includeEmpty?: boolean } = {}): Promise<ChatConversationView[]> {
    const me = this.me();
    const sellsHere = StoreSellerGate.canSellHere(me);
    const conversations = await ChatApplication.getConversations(me, options);
    if (sellsHere) return conversations;
    const storeState = getStoreState();
    return storeState.kind === 'claimed' ? conversations.filter((row) => row.peer_pubky === storeState.seller) : [];
  }

  static async getConversation(peerPubky: string): Promise<ChatConversationView | null> {
    const me = this.me();
    if (!this.isAllowedStorePeer(me, peerPubky)) return null;
    return await ChatApplication.getConversation(me, peerPubky);
  }

  static async getMessages(
    peerPubky: string,
    options: { before?: string; limit?: number } = {},
  ): Promise<ChatMessageView[]> {
    const me = this.me();
    if (!this.isAllowedStorePeer(me, peerPubky)) return [];
    return await ChatApplication.getMessages(me, peerPubky, options);
  }

  /** Whether the thread with a peer is shown in the active store scope. */
  static async getConversationShown(peerPubky: string): Promise<boolean> {
    return this.isAllowedStorePeer(this.me(), peerPubky);
  }

  static async getMessageCount(peerPubky: string): Promise<number> {
    const me = this.me();
    if (!this.isAllowedStorePeer(me, peerPubky)) return 0;
    return await ChatApplication.getMessageCount(me, peerPubky);
  }

  /** Conversations with unread messages, for the nav badge. */
  static async getUnreadConversationCount(): Promise<number> {
    const pubky = useAuthStore.getState().currentUserPubky;
    if (!pubky) return 0;
    if (StoreSellerGate.canSellHere(pubky)) return await ChatApplication.getUnreadConversationCount(pubky);
    const storeState = getStoreState();
    if (storeState.kind !== 'claimed') return 0;
    const conversation = await this.getConversation(storeState.seller);
    return conversation !== null && conversation.unreadCount > 0 ? 1 : 0;
  }

  /**
   * One-counterparty store chat scopes non-seller viewers directly via `isAllowedStorePeer`,
   * so no order-history or listing lookup is needed. Clears any stale cached roles and returns null.
   */
  static async fetchStoreThreadRoles(_signal: AbortSignal = captureAuthScope()): Promise<StoreThreadRoles | null> {
    const me = useAuthStore.getState().currentUserPubky;
    if (!me || StoreSellerGate.canSellHere(me)) return null;
    if (useChatStore.getState().storeThreadRoles !== null) {
      useChatStore.getState().setStoreThreadRoles(null);
    }
    return null;
  }

  /** For a viewer who cannot sell here, only queued messages for the claimed store seller may go out. */
  private static outboxSends(me: string): ChatOutboxSends | undefined {
    if (StoreSellerGate.canSellHere(me)) return undefined;
    return async ({ peer_pubky }) => this.isAllowedStorePeer(me, peer_pubky);
  }

  // ------------------------------------------------------------------ writes

  /** Opens the thread with a peer about `context`. */
  static async commitOpenConversation(
    peerPubky: string,
    context?: ChatContext,
    { write = true }: { write?: boolean } = {},
  ): Promise<ChatOpenResult> {
    const me = this.me();
    const signal = captureAuthScope();
    const peer = this.normalizePeer(peerPubky);
    const stores = write ? context : undefined;
    this.assertAllowedStorePeer(me, peer);
    return await ChatApplication.openConversation(me, peer, stores, signal);
  }

  /** Queues locally (the UI updates at once), then starts delivery. Returns the message row id. */
  static async commitSendMessage(params: ChatSendParams): Promise<string> {
    const me = this.me();
    const signal = captureAuthScope();
    const peer = this.normalizePeer(params.peerPubky);
    this.assertAllowedStorePeer(me, peer);
    const id = await ChatApplication.queueMessage(me, { peer, body: params.body, context: params.context }, signal);
    void this.flushOutboxFor(me, signal);
    if (params.context) void this.followSellerOnIntent(me, peer, params.context, signal);
    return id;
  }

  /**
   * A buyer's message about a listing or an order is intent, like a cart or a
   * checkout: follow the seller the same way (honours the privacy setting).
   * The seller is derived from the context, never assumed to be the peer, so
   * a seller replying about an order does not follow the buyer. Best effort;
   * the message never waits on it.
   */
  private static async followSellerOnIntent(
    me: string,
    peer: string,
    context: ChatContext,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      const seller = await this.sellerForContext(me, peer, context);
      if (!seller || signal.aborted) return;
      await UserApplication.ensureSellerFollow({ follower: me as Pubky, seller: seller as Pubky, signal });
    } catch (error) {
      if (!isAppError(error)) Logger.warn('Could not follow the seller for this message', { error });
    }
  }

  /** The seller the context names, when the current user is its buyer side and the peer is that seller. */
  private static async sellerForContext(me: string, peer: string, context: ChatContext): Promise<string | null> {
    if (context.orderId) {
      const orders = await CommerceApplication.getMarketplaceOrders(me);
      const order = orders.find((candidate) => candidate.id === context.orderId);
      return order && order.buyerPubky === me && order.sellerPubky === peer ? peer : null;
    }
    if (context.listingId) {
      // A listing is cached under its seller's composite id; the peer is the seller only if it is theirs.
      const listing = await CommerceApplication.getListing(`${peer}:${context.listingId}`);
      return listing ? peer : null;
    }
    return null;
  }

  /** Puts a failed message back in the queue; in a store, one in a sale thread or about a sale stays failed. */
  static async commitRetryMessage(id: string): Promise<void> {
    const me = this.me();
    const signal = captureAuthScope();
    const sends = this.outboxSends(me);
    signal.throwIfAborted();
    await ChatApplication.retryMessage(me, id, signal, { sends });
    void this.flushOutboxFor(me, signal);
  }

  static async commitFlushOutbox(): Promise<void> {
    const pubky = useAuthStore.getState().currentUserPubky;
    if (!pubky) return;
    await this.flushOutboxFor(pubky, captureAuthScope());
  }

  /**
   * Flushes under the caller's scope, so a flush that follows a send or retry ends with that identity.
   * In a store, a message queued for a peer outside the store stays queued.
   */
  private static async flushOutboxFor(me: string, signal: AbortSignal): Promise<void> {
    try {
      await ChatApplication.flushOutbox(me, signal, { sends: this.outboxSends(me) });
    } catch (error) {
      if (!signal.aborted) {
        Logger.warn('Chat outbox flush failed; queued messages wait for the next attempt', { error });
      }
    }
  }

  static async commitMarkRead(peerPubky: string, at: number = Date.now()): Promise<void> {
    const me = this.me();
    if (!this.isAllowedStorePeer(me, peerPubky)) return;
    const signal = captureAuthScope();
    if (await ChatApplication.markRead(me, peerPubky, at, signal)) {
      void ChatApplication.flushPrivState(me, signal).catch((error: unknown) => {
        Logger.warn('Chat read state write failed; it retries on the next sync', { error });
      });
    }
  }

  // ------------------------------------------------------------- network

  static async fetchConversationUpdates(
    peerPubky: string,
    reason: ChatSyncReason,
    hintFile?: string,
  ): Promise<ChatSyncOutcome> {
    const me = this.me();
    if (!this.isAllowedStorePeer(me, peerPubky)) return 'skipped';
    const signal = captureAuthScope();
    const sends = this.outboxSends(me);
    return await ChatApplication.syncConversation(me, peerPubky, {
      reason,
      hintFile,
      signal,
      sends,
    });
  }

  static async fetchAllConversationUpdates(reason: ChatSyncReason): Promise<void> {
    const me = this.me();
    const peerAllowed = this.peerAllowed(me);
    const store = useChatStore.getState();
    if (this.isStoreSyncSuspended()) {
      store.setSyncStatus('idle');
      return;
    }
    const signal = captureAuthScope();
    store.setSyncStatus('syncing');
    try {
      const sends = this.outboxSends(me);
      await ChatApplication.syncAll(me, reason, signal, { sends, peerAllowed });
      signal.throwIfAborted();
      store.setSyncStatus('idle');
    } catch (error) {
      if (!signal.aborted) store.setSyncStatus('error');
      throw error;
    }
  }

  static async fetchRebuild(): Promise<void> {
    const me = this.me();
    const peerAllowed = this.peerAllowed(me);
    if (this.isStoreSyncSuspended()) return;
    const signal = captureAuthScope();
    const sends = this.outboxSends(me);
    await ChatApplication.rebuildFromHomeserver(me, signal, { sends, peerAllowed });
  }

  static async fetchSeededConversations(peers: string[]): Promise<void> {
    const me = this.me();
    const allowedPeers = StoreSellerGate.canSellHere(me)
      ? peers
      : peers.filter((peer) => this.isAllowedStorePeer(me, peer));
    if (allowedPeers.length === 0) return;
    const signal = captureAuthScope();
    const sends = this.outboxSends(me);
    await ChatApplication.seedConversations(me, allowedPeers, signal, { sends });
  }

  static async fetchInboxAvailability(): Promise<InboxAvailability> {
    const signal = captureAuthScope();
    const store = useChatStore.getState();
    try {
      const availability = await ChatApplication.ensureInbox(this.me(), signal);
      signal.throwIfAborted();
      store.setInboxStatus(availability);
      return availability;
    } catch (error) {
      if (!signal.aborted) store.setInboxStatus('unavailable');
      throw error;
    }
  }

  static async fetchInboxPings(signal?: AbortSignal): Promise<InboxPing[]> {
    return await ChatApplication.waitForPings(this.me(), signal);
  }

  /** Failed handling attempts per ping (sender, slot, revision), so a ping that keeps failing is dropped. */
  private static pingFailures = new Map<string, number>();

  /**
   * Handles the pings in our slot family and returns the ones to ack. The
   * inbox returns the oldest pending pings first and an ack applies to the
   * whole account, so: another app's slot is never touched; a chat slot with
   * an unreadable payload is acked (dropped) at once; a chat ping whose
   * handling throws is left for the next poll and dropped after
   * CHAT_PING_MAX_HANDLING_ATTEMPTS, so neither can sit at the front of the
   * poll window forever and hide newer pings.
   */
  static async handleInboxPings(pings: InboxPing[]): Promise<InboxPingRef[]> {
    const me = this.me();
    const sends = this.outboxSends(me);
    if (this.isStoreSyncSuspended()) return [];
    const signal = captureAuthScope();
    const handled: InboxPingRef[] = [];
    // Without a ready identity nothing can be handled; acking would discard first contacts.
    if ((await this.getOrFetchIdentity()) !== 'ready') return handled;
    for (const ping of pings) {
      if (!isChatPingSlot(ping.slot)) continue;
      // Leave pings from non-store counterparties untouched on the shared account inbox.
      if (!this.isAllowedStorePeer(me, ping.sender)) continue;
      const ref: InboxPingRef = { sender: ping.sender, slot: ping.slot, revision: ping.revision };
      if (!isChatPing(ping)) {
        Logger.warn('Chat ping with an unreadable payload dropped', { slot: ping.slot });
        handled.push(ref);
        continue;
      }
      const key = `${ping.sender}|${ping.slot}|${ping.revision}`;
      try {
        await ChatApplication.handlePing(me, ping, signal, { sends });
        this.pingFailures.delete(key);
        handled.push(ref);
      } catch (error) {
        if (signal.aborted) throw error;
        const attempts = (this.pingFailures.get(key) ?? 0) + 1;
        if (attempts >= CHAT_PING_MAX_HANDLING_ATTEMPTS) {
          this.pingFailures.delete(key);
          handled.push(ref);
          Logger.warn('Chat ping dropped after repeated handling failures', { attempts, error });
        } else {
          this.pingFailures.set(key, attempts);
          Logger.warn('Chat ping handling failed; left on the inbox for the next poll', { attempts, error });
        }
      }
    }
    // Bounded: entries leave on success or drop; a flood of distinct failing pings must not grow it forever.
    if (this.pingFailures.size > 1_000) this.pingFailures.clear();
    return handled;
  }

  static async commitAckInboxPings(pings: InboxPingRef[]): Promise<void> {
    await ChatApplication.ackPings(this.me(), pings, captureAuthScope());
  }

  /** A live event stream over one homeserver for the given peers and conversation folders. */
  static async subscribeChatEventStream(params: {
    homeserver: string;
    users: Array<[string, string | null]>;
    pathPrefixes: string[];
  }): Promise<ReadableStream<THomeserverResourceEvent>> {
    return await ChatApplication.subscribeEventStream(params);
  }

  static async fetchPeerHomeserver(peerPubky: string): Promise<string | null> {
    const me = this.me();
    if (!this.isAllowedStorePeer(me, peerPubky)) return null;
    return await ChatApplication.resolvePeerHomeserver(me, peerPubky, captureAuthScope());
  }

  // ------------------------------------------------------------- teardown

  /** Sign-out: drop every chat row and the inbox session; resets the store. */
  static async clearForSignOut(pubky: string | null): Promise<void> {
    useChatStore.getState().reset();
    await ChatApplication.clearSession(pubky);
  }

  /** Account switch or a cleanup that keeps one account: this tab's view state is stale either way. */
  static clearSessionsOfOtherAccounts(keepPubky: string): void {
    useChatStore.getState().reset();
    ChatApplication.clearSessionsOfOtherAccounts(keepPubky);
  }
}
