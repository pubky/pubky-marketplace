import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatApplication } from '@/application/chat/chat';
import type { ChatOutboxSends } from '@/application/chat/chat.types';
import { CommerceApplication } from '@/application/commerce/commerce';
import { UserApplication } from '@/application/user/user';
import { endAuthScope } from '@/controllers/auth/auth-scope';
import { ChatController, isStoreThreadRefusal } from '@/controllers/chat/chat';
import type { ChatContext } from '@/models/chat/chat.schema';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useChatStore } from '@/stores/chat/chat.store';
import { setStoreSeller, setStoreState } from '@/test-utils/store-mode';

const STORE_SELLER = 's'.repeat(52);
const VIEWER = 'y'.repeat(52);
const MY_BUYER = 'b'.repeat(52);
const FRIEND = 'f'.repeat(52);
const OTHER_SELLER = 'o'.repeat(52);
const ASKER = 'a'.repeat(52);
const STRANGER = 'x'.repeat(52);

const thread = (peer: string, context: ChatContext | null = null, unreadCount = 1) => ({
  id: `${VIEWER}|${peer}`,
  owner_id: VIEWER,
  peer_pubky: peer,
  last_context: context,
  unreadCount,
});

const threads = [
  thread(STORE_SELLER, { orderId: 'order-bought' }),
  thread(MY_BUYER, { orderId: 'order-sold' }),
  thread(FRIEND, null),
  thread(OTHER_SELLER, { listingId: 'boots' }),
  thread(ASKER, { listingId: 'my-lamp' }),
  thread(STRANGER, { listingId: 'gone' }),
];

const CACHED = new Set([`${OTHER_SELLER}:boots`]);
const ON_HOMESERVERS = new Set([`${VIEWER}:my-lamp`, `${STORE_SELLER}:hat`]);

const peers = (rows: { peer_pubky: string }[]) => rows.map(({ peer_pubky }) => peer_pubky);
const refused = { code: 'FORBIDDEN', operation: 'assertCanSellHere' };

describe('ChatController one-counterparty and seller-side gating in a store', () => {
  beforeEach(() => {
    useAuthStore.setState({ currentUserPubky: VIEWER });
    vi.spyOn(ChatApplication, 'getConversations').mockResolvedValue(threads as never);
    vi.spyOn(ChatApplication, 'getConversation').mockImplementation(
      async (_me, peer) => (threads.find(({ peer_pubky }) => peer_pubky === peer) ?? null) as never,
    );
    vi.spyOn(ChatApplication, 'getMessages').mockResolvedValue([{ id: 'm1' }] as never);
    vi.spyOn(ChatApplication, 'getMessageCount').mockResolvedValue(1);
    vi.spyOn(ChatApplication, 'getUnreadConversationCount').mockResolvedValue(threads.length);
    vi.spyOn(ChatApplication, 'queueMessage').mockResolvedValue('message-id');
    vi.spyOn(ChatApplication, 'flushOutbox').mockResolvedValue(undefined as never);
    vi.spyOn(ChatApplication, 'retryMessage').mockResolvedValue(undefined as never);
    vi.spyOn(ChatApplication, 'openConversation').mockResolvedValue({ state: 'ready' } as never);
    vi.spyOn(ChatApplication, 'markRead').mockResolvedValue(false);
    vi.spyOn(ChatApplication, 'ensureIdentity').mockResolvedValue('ready');
    vi.spyOn(ChatApplication, 'syncConversation').mockResolvedValue('synced');
    vi.spyOn(ChatApplication, 'syncAll').mockResolvedValue(undefined);
    vi.spyOn(ChatApplication, 'rebuildFromHomeserver').mockResolvedValue(undefined);
    vi.spyOn(ChatApplication, 'seedConversations').mockResolvedValue(undefined);
    vi.spyOn(ChatApplication, 'handlePing').mockResolvedValue(undefined);
    vi.spyOn(ChatApplication, 'resolvePeerHomeserver').mockResolvedValue('https://homeserver.example');
    vi.spyOn(CommerceApplication, 'getMarketplaceOrders').mockResolvedValue([
      { id: 'order-bought', buyerPubky: VIEWER, sellerPubky: STORE_SELLER },
      { id: 'order-bought-other', buyerPubky: VIEWER, sellerPubky: OTHER_SELLER },
      { id: 'order-sold', buyerPubky: MY_BUYER, sellerPubky: VIEWER },
    ] as never);
    vi.spyOn(CommerceApplication, 'getMarketplaceOrderParties').mockResolvedValue(null);
    vi.spyOn(CommerceApplication, 'getListing').mockImplementation(
      async (compositeListingId) =>
        (CACHED.has(compositeListingId) ? { id: compositeListingId.split(':')[1] } : null) as never,
    );
    vi.spyOn(CommerceApplication, 'getOrFetchListingIfFound').mockImplementation(
      async (owner, id) => (ON_HOMESERVERS.has(`${owner}:${id}`) ? { id } : null) as never,
    );
    vi.spyOn(UserApplication, 'ensureSellerFollow').mockResolvedValue(undefined as never);
  });

  afterEach(() => {
    setStoreState(undefined);
    setStoreSeller(undefined);
    useChatStore.getState().reset();
    useAuthStore.setState({ currentUserPubky: null });
    vi.restoreAllMocks();
  });

  it('scopes reads, counts, and shown-checks to the claimed store seller for a buyer', async () => {
    setStoreSeller(STORE_SELLER);
    await ChatController.fetchStoreThreadRoles();

    expect(peers(await ChatController.getConversations())).toEqual([STORE_SELLER]);
    expect(await ChatController.getUnreadConversationCount()).toBe(1);
    expect((await ChatController.getConversation(STORE_SELLER))?.peer_pubky).toBe(STORE_SELLER);
    expect(await ChatController.getConversationShown(STORE_SELLER)).toBe(true);
    expect(await ChatController.getMessages(STORE_SELLER)).toHaveLength(1);
    expect(await ChatController.getMessageCount(STORE_SELLER)).toBe(1);

    for (const peer of [MY_BUYER, ASKER, FRIEND, OTHER_SELLER, STRANGER]) {
      expect(await ChatController.getConversation(peer)).toBeNull();
      expect(await ChatController.getConversationShown(peer)).toBe(false);
      expect(await ChatController.getMessages(peer)).toEqual([]);
      expect(await ChatController.getMessageCount(peer)).toBe(0);
    }
  });

  it('allows opening, sending, syncing, resolving, and marking read only with the claimed store seller', async () => {
    setStoreSeller(STORE_SELLER);
    await ChatController.fetchStoreThreadRoles();

    for (const peer of [MY_BUYER, ASKER, FRIEND, OTHER_SELLER, STRANGER]) {
      await expect(ChatController.commitOpenConversation(peer)).rejects.toMatchObject(refused);
      await expect(
        ChatController.commitSendMessage({
          peerPubky: peer,
          body: 'Blocked in solo store',
          context: peer === OTHER_SELLER ? { orderId: 'order-bought-other' } : undefined,
        }),
      ).rejects.toMatchObject(refused);
      await ChatController.commitMarkRead(peer, 123);
      expect(await ChatController.fetchConversationUpdates(peer, 'open')).toBe('skipped');
      expect(await ChatController.fetchPeerHomeserver(peer)).toBeNull();
    }
    await ChatController.fetchSeededConversations([OTHER_SELLER, FRIEND]);

    expect(ChatApplication.openConversation).not.toHaveBeenCalled();
    expect(ChatApplication.queueMessage).not.toHaveBeenCalled();
    expect(ChatApplication.markRead).not.toHaveBeenCalled();
    expect(ChatApplication.syncConversation).not.toHaveBeenCalled();
    expect(ChatApplication.seedConversations).not.toHaveBeenCalled();
    expect(ChatApplication.resolvePeerHomeserver).not.toHaveBeenCalled();

    await expect(ChatController.commitOpenConversation(STORE_SELLER)).resolves.toEqual({ state: 'ready' });
    await expect(
      ChatController.commitSendMessage({
        peerPubky: STORE_SELLER,
        body: 'Question about my order',
        context: { orderId: 'order-bought' },
      }),
    ).resolves.toBe('message-id');
    await ChatController.commitMarkRead(STORE_SELLER, 456);
    expect(await ChatController.fetchConversationUpdates(STORE_SELLER, 'open')).toBe('synced');
    expect(await ChatController.fetchPeerHomeserver(STORE_SELLER)).toBe('https://homeserver.example');
    await ChatController.fetchSeededConversations([STORE_SELLER, OTHER_SELLER]);

    expect(ChatApplication.openConversation).toHaveBeenCalledTimes(1);
    expect(ChatApplication.queueMessage).toHaveBeenCalledTimes(1);
    expect(ChatApplication.markRead).toHaveBeenCalledWith(VIEWER, STORE_SELLER, 456, expect.any(AbortSignal));
    expect(ChatApplication.syncConversation).toHaveBeenCalledTimes(1);
    expect(ChatApplication.seedConversations).toHaveBeenCalledWith(
      VIEWER,
      [STORE_SELLER],
      expect.any(AbortSignal),
      expect.objectContaining({ sends: expect.any(Function) }),
    );
    await vi.waitFor(() =>
      expect(UserApplication.ensureSellerFollow).toHaveBeenCalledWith(
        expect.objectContaining({ follower: VIEWER, seller: STORE_SELLER }),
      ),
    );
  });

  it('writes to the store seller even when roles cannot be read', async () => {
    setStoreSeller(STORE_SELLER);
    vi.mocked(CommerceApplication.getMarketplaceOrders).mockRejectedValue(new Error('offline'));

    await expect(ChatController.commitOpenConversation(STORE_SELLER)).resolves.toEqual({ state: 'ready' });
    await expect(ChatController.commitSendMessage({ peerPubky: STORE_SELLER, body: 'Still allowed' })).resolves.toBe(
      'message-id',
    );
  });

  it('recognizes only the store thread refusal', async () => {
    setStoreSeller(STORE_SELLER);
    const refusal = await ChatController.commitOpenConversation(MY_BUYER).catch((error: unknown) => error);
    const other = await ChatController.commitOpenConversation('not-a-pubky').catch((error: unknown) => error);

    expect(isStoreThreadRefusal(refusal)).toBe(true);
    expect(isStoreThreadRefusal(other)).toBe(false);
    expect(isStoreThreadRefusal(new Error('unavailable'))).toBe(false);
  });

  it('holds non-store-seller outbox messages and pings unsent across automatic sign-in, reconcile, retry, and ping flushes', async () => {
    setStoreSeller(STORE_SELLER);
    await ChatController.fetchStoreThreadRoles();

    const capturedFilters = new Map<string, ChatOutboxSends>();
    vi.mocked(ChatApplication.flushOutbox).mockImplementation(async (_me, _signal, options) => {
      if (options?.sends) capturedFilters.set('flushOutbox', options.sends);
    });
    vi.mocked(ChatApplication.retryMessage).mockImplementation(async (_me, _id, _signal, options) => {
      if (options?.sends) capturedFilters.set('retryMessage', options.sends);
    });
    vi.mocked(ChatApplication.syncConversation).mockImplementation(async (_me, _peer, options) => {
      if (options.sends) capturedFilters.set('syncConversation', options.sends);
      return 'synced';
    });
    vi.mocked(ChatApplication.syncAll).mockImplementation(async (_me, _reason, _signal, options) => {
      if (options?.sends) capturedFilters.set('syncAll', options.sends);
    });
    vi.mocked(ChatApplication.rebuildFromHomeserver).mockImplementation(async (_me, _signal, options) => {
      if (options?.sends) capturedFilters.set('rebuildFromHomeserver', options.sends);
    });
    vi.mocked(ChatApplication.seedConversations).mockImplementation(async (_me, _peers, _signal, options) => {
      if (options?.sends) capturedFilters.set('seedConversations', options.sends);
    });
    vi.mocked(ChatApplication.handlePing).mockImplementation(async (_me, _ping, _signal, options) => {
      if (options?.sends) capturedFilters.set('handlePing', options.sends);
    });

    await ChatController.fetchRebuild();
    await ChatController.commitFlushOutbox();
    await ChatController.fetchAllConversationUpdates('reconcile');
    await ChatController.fetchConversationUpdates(STORE_SELLER, 'reconcile');
    await ChatController.fetchSeededConversations([STORE_SELLER]);
    await ChatController.commitRetryMessage('queued-msg-1');
    const handledPings = await ChatController.handleInboxPings([
      {
        sender: STORE_SELLER,
        slot: `chat-${'f'.repeat(32)}`,
        revision: 1,
        payload: JSON.stringify({
          v: 0,
          t: 'chat',
          folder: 'a'.repeat(32),
          file: '1700000000000-01234567.json',
        }),
      },
    ] as never);

    expect(handledPings).toHaveLength(1);
    expect(ChatApplication.handlePing).toHaveBeenCalledTimes(1);
    expect([...capturedFilters.keys()].sort()).toEqual([
      'flushOutbox',
      'handlePing',
      'rebuildFromHomeserver',
      'retryMessage',
      'seedConversations',
      'syncAll',
      'syncConversation',
    ]);
    for (const sends of capturedFilters.values()) {
      expect(await sends({ peer_pubky: STORE_SELLER, context: { orderId: 'order-bought' } })).toBe(true);
      expect(await sends({ peer_pubky: OTHER_SELLER, context: { orderId: 'order-bought-other' } })).toBe(false);
      expect(await sends({ peer_pubky: FRIEND, context: null })).toBe(false);
      expect(await sends({ peer_pubky: MY_BUYER, context: { orderId: 'order-sold' } })).toBe(false);
      expect(await sends({ peer_pubky: ASKER, context: { listingId: 'my-lamp' } })).toBe(false);
    }
  });

  it.each([
    ['unclaimed', { kind: 'unclaimed', claimMode: true } as const],
    ['unavailable', { kind: 'unavailable', claimMode: true } as const],
  ])(
    'fails closed for every peer on reads, writes, and outbox flushes when claim state is %s',
    async (_label, state) => {
      setStoreState(state);
      useAuthStore.setState({ currentUserPubky: STORE_SELLER });

      expect(await ChatController.getConversations()).toEqual([]);
      expect(await ChatController.getUnreadConversationCount()).toBe(0);
      for (const peer of [STORE_SELLER, OTHER_SELLER, FRIEND, MY_BUYER]) {
        expect(await ChatController.getConversation(peer)).toBeNull();
        expect(await ChatController.getConversationShown(peer)).toBe(false);
        expect(await ChatController.getMessages(peer)).toEqual([]);
        expect(await ChatController.getMessageCount(peer)).toBe(0);
        await expect(ChatController.commitOpenConversation(peer)).rejects.toMatchObject(refused);
        await expect(ChatController.commitSendMessage({ peerPubky: peer, body: 'Nope' })).rejects.toMatchObject(
          refused,
        );
        await ChatController.commitMarkRead(peer, 1);
        expect(await ChatController.fetchConversationUpdates(peer, 'open')).toBe('skipped');
        expect(await ChatController.fetchPeerHomeserver(peer)).toBeNull();
      }
      await ChatController.fetchSeededConversations([STORE_SELLER, OTHER_SELLER]);

      let capturedSends: ChatOutboxSends | undefined;
      vi.mocked(ChatApplication.flushOutbox).mockImplementation(async (_me, _signal, options) => {
        capturedSends = options?.sends;
      });
      await ChatController.commitFlushOutbox();
      expect(capturedSends).toBeTypeOf('function');
      expect(await capturedSends!({ peer_pubky: STORE_SELLER, context: null })).toBe(false);
      expect(await capturedSends!({ peer_pubky: OTHER_SELLER, context: { orderId: 'order-bought-other' } })).toBe(
        false,
      );
      expect(ChatApplication.openConversation).not.toHaveBeenCalled();
      expect(ChatApplication.queueMessage).not.toHaveBeenCalled();
      expect(ChatApplication.markRead).not.toHaveBeenCalled();
      expect(ChatApplication.syncConversation).not.toHaveBeenCalled();
      expect(ChatApplication.seedConversations).not.toHaveBeenCalled();
      expect(ChatApplication.resolvePeerHomeserver).not.toHaveBeenCalled();
    },
  );

  it('reads each account roles independently and discards aborted roles reads', async () => {
    setStoreSeller(STORE_SELLER);
    const otherViewer = 'z'.repeat(52);

    const first = await ChatController.fetchStoreThreadRoles();
    expect(first?.viewer).toBe(VIEWER);

    useAuthStore.setState({ currentUserPubky: otherViewer });
    let resolveOrders!: (rows: unknown[]) => void;
    vi.mocked(CommerceApplication.getMarketplaceOrders).mockImplementationOnce(
      () => new Promise((resolve) => (resolveOrders = resolve)) as never,
    );
    const pending = ChatController.fetchStoreThreadRoles();
    endAuthScope();
    resolveOrders([{ id: 'late-order', buyerPubky: otherViewer, sellerPubky: STORE_SELLER }]);

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(useChatStore.getState().storeThreadRoles?.viewer).toBe(VIEWER);
  });

  it('keeps every thread and reads no orders for the store seller and outside store mode', async () => {
    const cases: Array<{ seller: string | undefined; viewer: string }> = [
      { seller: STORE_SELLER, viewer: STORE_SELLER },
      { seller: undefined, viewer: VIEWER },
    ];

    for (const { seller, viewer } of cases) {
      vi.clearAllMocks();
      useChatStore.getState().reset();
      setStoreSeller(seller);
      useAuthStore.setState({ currentUserPubky: viewer });

      expect(await ChatController.fetchStoreThreadRoles()).toBeNull();
      expect(await ChatController.getConversations()).toHaveLength(threads.length);
      expect(await ChatController.getUnreadConversationCount()).toBe(threads.length);
      for (const peer of [STORE_SELLER, MY_BUYER, FRIEND, OTHER_SELLER, ASKER, STRANGER]) {
        expect((await ChatController.getConversation(peer))?.peer_pubky).toBe(peer);
        expect(await ChatController.getConversationShown(peer)).toBe(true);
        expect(await ChatController.getMessages(peer)).toHaveLength(1);
        expect(await ChatController.getMessageCount(peer)).toBe(1);
      }

      await expect(ChatController.commitOpenConversation(MY_BUYER)).resolves.toEqual({ state: 'ready' });
      await expect(ChatController.commitSendMessage({ peerPubky: MY_BUYER, body: 'Reply' })).resolves.toBe(
        'message-id',
      );
      await ChatController.commitFlushOutbox();
      expect(vi.mocked(ChatApplication.flushOutbox).mock.calls.at(-1)?.[2]).toEqual({ sends: undefined });
      expect(CommerceApplication.getMarketplaceOrders).not.toHaveBeenCalled();
    }
  });
});
