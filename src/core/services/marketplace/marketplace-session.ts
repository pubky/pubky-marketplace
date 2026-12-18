import { z } from 'zod';
import { CAPABILITIES, RING_COOKIE_CAPABILITIES } from '@/config/app';
import { getCommerceAdapterMode, isDurableCommerceMode } from '@/config/commerce';
import { MARKETPLACE_FAILURE_MESSAGES } from '@/libs/commerce/failure-messages';
import { commercePubkySchema } from '@/libs/commerce/transaction-contracts';
import { AuthErrorCode, ValidationErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import { ErrorService } from '@/libs/error/error.types';
import { Logger } from '@/libs/logger/logger';
import { getMarketplaceGrantFlowEnabled } from '@/libs/runtime-config/runtime-config';
import {
  clearMarketplaceBffSession,
  clearMarketplaceBffSessionConfirmed,
  pairMarketplaceBffSession,
} from './marketplace-grant-client';
import { resetMarketplaceNotificationDiagnostics } from './marketplace-notification-diagnostics';
import { resetMarketplaceOrderDiagnostics } from './marketplace-order-diagnostics';
import {
  LEGACY_SHOP_SIGN_IN_GRANT,
  MARKETPLACE_CLAIMABLE_GRANTS,
  MARKETPLACE_PREVIOUS_SESSION_GRANT,
  MARKETPLACE_SESSION_GRANT,
  PREVIOUS_SHOP_SIGN_IN_GRANT,
  type SessionReplacementRejection,
  sessionReplacementRejection,
} from './marketplace-session-grant';
import { marketplaceSessionIdSchema } from './marketplace-session-id';
import { revokeHeldMarketplaceSession, revokeHeldMarketplaceSessions } from './marketplace-session-revocation';

/** Every grant a purchase-session writer may have persisted. */
const MARKETPLACE_RESTORABLE_GRANTS = [
  MARKETPLACE_SESSION_GRANT,
  MARKETPLACE_PREVIOUS_SESSION_GRANT,
  RING_COOKIE_CAPABILITIES,
  LEGACY_SHOP_SIGN_IN_GRANT,
  PREVIOUS_SHOP_SIGN_IN_GRANT,
  CAPABILITIES,
] as const;

/**
 * Treat a session as expired slightly before the server does, so a request
 * never departs with a token that dies in flight.
 */
const SESSION_EXPIRY_MARGIN_MS = 30_000;

/** Maximum opaque session markers kept in memory for comparing in-flight requests. */
const MAX_REMEMBERED_SESSION_REFS = 32;

/** `localStorage` key for the persisted session (see the class docs for the storage contract). */
export const MARKETPLACE_SESSION_STORAGE_KEY = 'pubky.marketplace.session.v1';

/**
 * Opaque session bearer as issued by `POST /v1/auth/sessions`: 32 random
 * bytes, URL-safe base64 without padding (43 characters). See
 * marketplace-service `auth.rs` (`URL_SAFE_NO_PAD.encode([u8; 32])`).
 */
const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

const sessionResponseSchema = z.object({
  token: z.string().regex(SESSION_TOKEN_PATTERN),
  sessionId: marketplaceSessionIdSchema.optional(),
  pubky: commercePubkySchema,
  capabilities: z.string(),
  expiresAt: z.iso.datetime({ offset: true }),
});

/** Session facts safe to hand to callers — never includes the bearer token. */
export type MarketplaceSessionInfo = {
  pubky: string;
  capabilities: string;
  expiresAt: string;
  /** Client clock when this bearer was established or restored; last-write-wins key. */
  issuedAt: string;
};

export type MarketplaceSessionEndedReason = 'expired' | 'rejected' | 'cleared';

export type MarketplaceSessionEndedEvent = {
  reason: MarketplaceSessionEndedReason;
  issuedAt: string;
};

type MarketplaceSessionReplacedEvent = {
  previousPubky: string;
  nextPubky: string;
};

type StoredMarketplaceSession = {
  token: string;
  sessionId?: string;
  pubky: string;
  capabilities: string;
  expiresAtMs: number;
  expiresAt: string;
  issuedAt: string;
};

type DisplacedMarketplaceSession = {
  token: string;
  sessionId: string;
  pubky: string;
  expiresAtMs?: number;
};

type PendingDisplacedRevocation = {
  pubky: string;
  invalidated: boolean;
};

/**
 * Holds the Marketplace Transaction Service session for the signed-in browser
 * session: in memory for request use, mirrored to `localStorage` so reloads,
 * new tabs, and browser restarts do not force a fresh signer approval.
 *
 * Storage contract (a deliberate, documented loosening of the original
 * memory-only rule — see `docs/ecommerce/service-auth.md`; widened from
 * per-tab `sessionStorage` to `localStorage` on user decision: signer
 * approval is a rare ceremony, and the service-side TTL — not tab lifetime —
 * bounds the token):
 *  - The opaque bearer token plus its facts (pubky, capabilities, expiry) are
 *    written ONLY to `localStorage` under {@link MARKETPLACE_SESSION_STORAGE_KEY}.
 *    It survives tabs and restarts until the service TTL expires or the user
 *    signs out.
 *  - Never IndexedDB, never cookies, never logged.
 *  - Restore is account-scoped: {@link restorePersistedSession} validates the
 *    stored blob and adopts it only when its pubky matches the account whose
 *    app session was just restored. Sign-out (and account switch, which
 *    funnels through the same cleanup) clears it via
 *    `CommerceApplication.clearMarketplaceSessionForSignOut()`.
 *  - A restored token the service no longer accepts surfaces as a 401, which
 *    clears the session and re-shows the reconnect affordance — expiry is the
 *    service's call, not this cache's.
 *
 * Browser approvals establish sessions from verified grant results through
 * {@link establishClaimedGrantSession}; existing approved credentials remain
 * available through the account-scoped restore and revocation paths.
 */
export class MarketplaceSessionService {
  private constructor() {}

  static readonly APPROVAL_FENCE_STORAGE_KEY = 'pubky.marketplace.approval-fence.v1';
  private static readonly MAX_RETAINED_DISPLACED_SESSIONS = 32;

  private static session: StoredMarketplaceSession | null = null;
  private static lastSessionPubky: string | null = null;
  private static storageListenerInstalled = false;
  private static signOutGeneration = 0;
  private static pendingDisplacedRevocations = new Set<PendingDisplacedRevocation>();
  private static unrevokedDisplacedSessions = new Map<string, DisplacedMarketplaceSession>();
  private static activeSessionRef: string | null = null;
  private static nextSessionRef = 0;
  private static tokenByRef = new Map<string, string>();
  private static sessionEndedListeners = new Set<(event: MarketplaceSessionEndedEvent) => void>();
  private static sessionReplacedListeners = new Set<(event: MarketplaceSessionReplacedEvent) => void>();
  private static sessionAdoptedListeners = new Set<(session: MarketplaceSessionInfo) => void>();

  /**
   * Fires after the in-memory session is dropped (TTL margin, 401/mismatch, or
   * explicit clear). Controllers subscribe; this service never touches stores.
   */
  static onSessionEnded(listener: (event: MarketplaceSessionEndedEvent) => void): () => void {
    this.sessionEndedListeners.add(listener);
    return () => {
      this.sessionEndedListeners.delete(listener);
    };
  }

  /**
   * Fires synchronously, before the new session is installed, whenever a new
   * session replaces a live one. Unlike {@link onSessionEnded} nothing ended
   * for the user, so listeners only drop what they hold for the old session.
   */
  static onSessionReplaced(listener: (event: MarketplaceSessionReplacedEvent) => void): () => void {
    this.sessionReplacedListeners.add(listener);
    return () => {
      this.sessionReplacedListeners.delete(listener);
    };
  }

  /**
   * Fires when this service adopts a sibling tab's replacement session from
   * `localStorage` (via `storage` event or 401 recovery). Controllers subscribe
   * so the store mirror (`expiresAt`, `capabilities`, `issuedAt`) stays in sync
   * without this service touching stores directly.
   */
  static onSessionAdopted(listener: (session: MarketplaceSessionInfo) => void): () => void {
    this.sessionAdoptedListeners.add(listener);
    return () => {
      this.sessionAdoptedListeners.delete(listener);
    };
  }

  /**
   * Restores a persisted session from `localStorage` for the given account.
   * Called once the app's own session restore has identified who is signed in
   * (`AuthController.restorePersistedSession`), and again by Seller Studio and
   * own-drop loads. Anything that does not validate — malformed blob, already
   * past the expiry margin, a grant no writer may store — removes the stored
   * value while the slot still holds exactly what was read, and returns null,
   * so a stale token can never outlive its checks. Another account's record
   * is not this caller's: it is left for its owner, and sign-out removes it.
   *
   * `localStorage` is shared across tabs, so the slot can hold another tab's
   * narrower session. A restore never replaces a wider in-memory session for
   * the same pubky: it keeps memory, leaves the other tab's blob alone, and
   * returns the in-memory facts so the store mirror stays on the wider one.
   */
  static restorePersistedSession(expectedPubky: string): MarketplaceSessionInfo | null {
    if (!isDurableCommerceMode(getCommerceAdapterMode())) return null;
    // Expire memory before reading the slot, so the expiry cleanup runs
    // against the old bearer and never against the candidate read below.
    const previous = this.getActiveSession();
    const raw = this.readStorage();
    if (raw === null) return null;

    const parsed = sessionResponseSchema.safeParse(this.parseJson(raw));
    if (!parsed.success) {
      this.removePersistedRecordIfUnchanged(raw);
      return null;
    }
    if (parsed.data.pubky !== expectedPubky) return null;
    const { token, sessionId, pubky, capabilities, expiresAt } = parsed.data;
    const expiresAtMs = Date.parse(expiresAt);
    if (Date.now() >= expiresAtMs - SESSION_EXPIRY_MARGIN_MS) {
      this.removePersistedRecordIfUnchanged(raw);
      return null;
    }
    const rejection = this.replacementRejection(
      pubky,
      capabilities,
      MARKETPLACE_RESTORABLE_GRANTS,
      'restorePersistedSession',
    );
    if (rejection === 'unexpected_capabilities') {
      this.removePersistedRecordIfUnchanged(raw);
      const current = this.getActiveSession();
      return current?.pubky === expectedPubky ? this.toPublicInfo(current) : null;
    }
    if (rejection === 'narrower_than_current') {
      const current = this.getActiveSession();
      return current ? this.toPublicInfo(current) : null;
    }

    const issuedAt = new Date().toISOString();
    const installed = this.installSession({ token, sessionId, pubky, capabilities, expiresAt, expiresAtMs, issuedAt });
    if (previous && previous.pubky === pubky && previous.token !== token && previous.sessionId !== sessionId) {
      this.revokeDisplacedSession(previous);
    }
    if (getMarketplaceGrantFlowEnabled() && sessionId) {
      void pairMarketplaceBffSession({ token, pubky, sessionId }).catch(() => {
        Logger.warn('Marketplace grant reconnect is unavailable for the restored session.');
      });
    }
    Logger.info('Restored marketplace transaction session', { pubky, expiresAt });
    return this.toPublicInfo(installed);
  }

  /**
   * Returns the stored session (including the bearer token) when still valid,
   * dropping it once it reaches the expiry margin. Transport-layer use only.
   */
  static getActiveSession(): StoredMarketplaceSession | null {
    if (!this.session) return null;
    if (Date.now() >= this.session.expiresAtMs - SESSION_EXPIRY_MARGIN_MS) {
      this.clearSession('expired');
      return null;
    }
    return this.session;
  }

  /**
   * Returns the active session alongside its opaque in-process marker so callers
   * can identify the bearer used by a request without letting the raw token leave
   * this service. Transport-layer use only.
   */
  static getActiveSessionWithRef(): { session: StoredMarketplaceSession; sessionRef: string } | null {
    const session = this.getActiveSession();
    if (!session) return null;
    if (!this.activeSessionRef || this.tokenByRef.get(this.activeSessionRef) !== session.token) {
      const ref = `session-${++this.nextSessionRef}`;
      this.activeSessionRef = ref;
      this.rememberSessionRef(ref, session.token);
    }
    return { session, sessionRef: this.activeSessionRef };
  }

  /**
   * Drops the in-memory session (TTL margin, revocation, a refused bearer)
   * and only the persisted record and BFF pairing that belong to it.
   * `localStorage` and the BFF cookie are shared across tabs: another tab may
   * already hold a newer bearer there, and it must survive this tab's expiry.
   * Sign-out and account switch use {@link clearForSignOut} instead.
   */
  static clearSession(reason: MarketplaceSessionEndedReason = 'cleared'): void {
    const ended = this.session;
    this.session = null;
    if (reason === 'cleared') this.lastSessionPubky = null;
    this.activeSessionRef = null;
    resetMarketplaceNotificationDiagnostics();
    resetMarketplaceOrderDiagnostics();
    if (!ended) return;
    this.removePersistedSessionIfOwned(ended.token);
    if (getMarketplaceGrantFlowEnabled() && ended.sessionId) void clearMarketplaceBffSession(ended.sessionId);
    this.notifySessionEnded({ reason, issuedAt: ended.issuedAt });
  }

  /**
   * Drops the session only when `token` is still the in-memory bearer. A
   * 401 answers the bearer a request carried; if the session was replaced
   * while the request was in flight, the newer one stays. When another tab
   * already wrote a valid same-account replacement into `localStorage` (for
   * example after revoking the predecessor on reconnect), adopt it cleanly
   * without emitting a rejection that would lock out grant-session recovery.
   */
  static clearSessionIfBearer(token: string, reason: MarketplaceSessionEndedReason): void {
    if (this.session?.token !== token) return;
    if (reason === 'rejected' && this.tryAdoptReplacementFromStorage({ requireNewerOrWider: false })) {
      return;
    }
    this.clearSession(reason);
  }

  /**
   * Drops the session only when the active in-memory bearer matches opaque `sessionRef`.
   * Returns true when a matching bearer was cleared.
   */
  static clearSessionIfRef(sessionRef: string, reason: MarketplaceSessionEndedReason): boolean {
    const active = this.getActiveSession();
    if (!active) return false;
    const expectedToken = this.tokenByRef.get(sessionRef);
    const matches =
      (this.activeSessionRef !== null && this.activeSessionRef === sessionRef) ||
      (expectedToken !== undefined && active.token === expectedToken);
    if (!matches) return false;
    this.clearSession(reason);
    this.retainClaimBearer(active);
    return true;
  }

  private static parsePersistedNewerBearer(
    pubky: string,
    usedToken: string | null,
  ): (z.infer<typeof sessionResponseSchema> & { expiresAtMs: number }) | null {
    if (!isDurableCommerceMode(getCommerceAdapterMode())) return null;
    const raw = this.readStorage();
    if (raw === null) return null;
    const parsed = sessionResponseSchema.safeParse(this.parseJson(raw));
    if (!parsed.success) return null;
    if (parsed.data.pubky !== pubky || parsed.data.token === usedToken) return null;
    const expiresAtMs = Date.parse(parsed.data.expiresAt);
    if (Number.isNaN(expiresAtMs) || Date.now() >= expiresAtMs - SESSION_EXPIRY_MARGIN_MS) return null;
    if (
      sessionReplacementRejection(
        parsed.data.capabilities,
        MARKETPLACE_RESTORABLE_GRANTS,
        this.getActiveSession(),
        pubky,
      ) !== null
    ) {
      return null;
    }
    return { ...parsed.data, expiresAtMs };
  }

  /**
   * Returns a newer active in-memory session for `pubky`, or adopts a newer valid
   * persisted session from `localStorage` whose bearer differs from `usedSessionRef`
   * (or any valid session when `usedSessionRef` is `null`), installing it directly
   * into memory so `onSessionReplaced` fires without emitting `onSessionEnded`,
   * touching `localStorage`, or issuing BFF/remote revocation requests.
   */
  static adoptNewerSession(
    pubky: string,
    usedSessionRef: string | null,
  ): { session: MarketplaceSessionInfo; adoptedFromStorage: boolean } | null {
    if (!isDurableCommerceMode(getCommerceAdapterMode())) return null;
    const usedToken = usedSessionRef === null ? null : (this.tokenByRef.get(usedSessionRef) ?? null);
    if (usedSessionRef !== null && usedToken === null) return null;
    const active = this.getActiveSession();
    if (active && active.pubky === pubky && active.token !== usedToken) {
      return { session: this.toPublicInfo(active), adoptedFromStorage: false };
    }
    const candidate = this.parsePersistedNewerBearer(pubky, usedToken);
    if (!candidate) return null;
    const nowMs = Date.now();
    const activeMs = active ? Date.parse(active.issuedAt) : Number.NaN;
    const issuedAt = new Date(!Number.isNaN(activeMs) && nowMs <= activeMs ? activeMs + 1 : nowMs).toISOString();
    const installed = this.installSession({
      token: candidate.token,
      sessionId: candidate.sessionId,
      pubky: candidate.pubky,
      capabilities: candidate.capabilities,
      expiresAt: candidate.expiresAt,
      expiresAtMs: candidate.expiresAtMs,
      issuedAt,
    });
    if (active && active.sessionId !== candidate.sessionId) this.retainClaimBearer(active);
    resetMarketplaceNotificationDiagnostics();
    resetMarketplaceOrderDiagnostics();
    Logger.info('Adopted newer persisted marketplace transaction session', { pubky, expiresAt: candidate.expiresAt });
    return { session: this.toPublicInfo(installed), adoptedFromStorage: true };
  }

  /**
   * Sign-out and account switch: the user leaves, so no purchase bearer may
   * stay at rest for this browser, whichever tab persisted it, and none may
   * stay valid at the service: the in-memory bearer and the persisted one (a
   * newer one another tab wrote) are both revoked there. The only path that
   * removes a record it did not write.
   */
  static clearForSignOut(options?: { confirmBff?: boolean }): void | Promise<void> {
    const ended = this.session;
    const persisted = this.persistedBearer();
    this.signOutGeneration += 1;
    for (const pending of this.pendingDisplacedRevocations) {
      pending.invalidated = true;
    }
    this.pendingDisplacedRevocations.clear();
    const displaced = [...this.unrevokedDisplacedSessions.values()];
    this.unrevokedDisplacedSessions.clear();
    this.session = null;
    this.lastSessionPubky = null;
    this.activeSessionRef = null;
    this.tokenByRef.clear();
    resetMarketplaceNotificationDiagnostics();
    resetMarketplaceOrderDiagnostics();
    this.removePersistedSession();
    this.clearApprovalFenceForSignOut();
    if (ended) this.notifySessionEnded({ reason: 'cleared', issuedAt: ended.issuedAt });
    revokeHeldMarketplaceSessions([ended, persisted, ...displaced]);
    if (options?.confirmBff) return clearMarketplaceBffSessionConfirmed();
    if (getMarketplaceGrantFlowEnabled()) void clearMarketplaceBffSession();
  }

  /**
   * Account switch without a sign-out (a sign-in ceremony for another
   * account): the account that left owns nothing here any more, so its
   * bearer goes from memory, from rest and from the service, whichever tab
   * persisted it. A bearer `keepPubky` already holds (the ceremony may have
   * minted one) stays, and is persisted again if the departed record had kept
   * it out of the slot.
   */
  static clearOtherAccounts(keepPubky: string): void {
    const departedMemory = this.session && this.session.pubky !== keepPubky ? this.session : null;
    if (departedMemory) this.clearSession('cleared');
    if (this.lastSessionPubky !== null && this.lastSessionPubky !== keepPubky) {
      this.lastSessionPubky = null;
    }
    this.clearApprovalFenceOfOtherAccounts(keepPubky);
    const keptRef = this.session && this.activeSessionRef ? this.activeSessionRef : null;
    const keptToken = this.session?.token ?? null;
    this.tokenByRef.clear();
    if (keptRef && keptToken) this.tokenByRef.set(keptRef, keptToken);
    const stored = this.persistedBearer();
    const departedStored = stored && stored.pubky !== keepPubky ? stored : null;
    for (const pending of this.pendingDisplacedRevocations) {
      if (pending.pubky !== keepPubky) {
        pending.invalidated = true;
        this.pendingDisplacedRevocations.delete(pending);
      }
    }
    const departedDisplaced: DisplacedMarketplaceSession[] = [];
    for (const [token, entry] of this.unrevokedDisplacedSessions) {
      if (entry.pubky !== keepPubky) {
        departedDisplaced.push(entry);
        this.unrevokedDisplacedSessions.delete(token);
      }
    }
    revokeHeldMarketplaceSessions([departedMemory, departedStored, ...departedDisplaced]);
    if (!stored || stored.pubky === keepPubky) return;
    this.removePersistedSession();
    if (getMarketplaceGrantFlowEnabled() && typeof stored.sessionId === 'string') {
      void clearMarketplaceBffSession(stored.sessionId);
    }
    if (this.session) {
      const { token, sessionId, pubky, capabilities, expiresAt } = this.session;
      this.writePersistedSession({ token, sessionId, pubky, capabilities, expiresAt });
    }
  }

  private static toPublicInfo(session: StoredMarketplaceSession): MarketplaceSessionInfo {
    return {
      pubky: session.pubky,
      capabilities: session.capabilities,
      expiresAt: session.expiresAt,
      issuedAt: session.issuedAt,
    };
  }

  /**
   * Best-effort service revocation for a claimed bearer that will never be
   * installed (stale cross-tab approval, identity mismatch, or validation
   * refusal). Never touches this tab's active session, `localStorage`, or BFF
   * bridge cookie.
   */
  static revokeUninstalledSession(input: { token?: string; sessionId?: string; expiresAt?: string }): void {
    if (!input.token || !input.sessionId) return;
    const expiresAtMs = input.expiresAt ? Date.parse(input.expiresAt) : Number.NaN;
    revokeHeldMarketplaceSessions([
      {
        token: input.token,
        sessionId: input.sessionId,
        expiresAtMs: Number.isNaN(expiresAtMs) ? undefined : expiresAtMs,
      },
    ]);
  }

  static establishClaimedGrantSession(
    input: {
      token: string;
      sessionId?: string;
      pubky: string;
      capabilities: string;
      expiresAt: string;
    },
    expectedPubky: string,
  ): MarketplaceSessionInfo {
    const parsed = sessionResponseSchema.parse(input);
    if (parsed.pubky !== expectedPubky) {
      throw Err.auth(AuthErrorCode.FORBIDDEN, 'Marketplace returned a session for a different account.', {
        service: ErrorService.Marketplace,
        operation: 'establishClaimedGrantSession',
      });
    }
    this.assertMayReplace(
      parsed.pubky,
      parsed.capabilities,
      MARKETPLACE_CLAIMABLE_GRANTS,
      'establishClaimedGrantSession',
    );
    const previous = this.getActiveSession();
    const parsedExpiresAtMs = Date.parse(parsed.expiresAt);
    if (
      previous &&
      previous.pubky === parsed.pubky &&
      previous.token !== parsed.token &&
      previous.expiresAtMs > parsedExpiresAtMs &&
      sessionReplacementRejection(previous.capabilities, null, parsed, parsed.pubky) === null
    ) {
      this.revokeUninstalledSession({
        token: parsed.token,
        sessionId: parsed.sessionId,
        expiresAt: parsed.expiresAt,
      });
      return this.toPublicInfo(previous);
    }
    const persistedBefore = this.persistedBearer();
    const issuedAt = new Date().toISOString();
    const installed = this.installSession({
      ...parsed,
      expiresAtMs: parsedExpiresAtMs,
      issuedAt,
    });
    const persistence = this.writePersistedSession(parsed);
    const willPairReplacement =
      getMarketplaceGrantFlowEnabled() &&
      Boolean(parsed.sessionId) &&
      persistence !== 'ssr' &&
      persistence !== 'kept_newer';
    const persistedAfter = this.persistedBearer();
    const previousMatchesPersisted =
      Boolean(previous) &&
      Boolean(persistedAfter) &&
      (persistedAfter!.token === previous!.token ||
        (Boolean(previous!.sessionId) && persistedAfter!.sessionId === previous!.sessionId));
    if (
      previous &&
      previous.token !== parsed.token &&
      previous.sessionId !== parsed.sessionId &&
      !previousMatchesPersisted
    ) {
      this.revokeDisplacedSession(previous);
      if (getMarketplaceGrantFlowEnabled() && previous.sessionId && !willPairReplacement) {
        void clearMarketplaceBffSession(previous.sessionId);
      }
    }
    if (
      persistence === 'written' &&
      persistedBefore &&
      persistedBefore.pubky === parsed.pubky &&
      persistedBefore.token !== parsed.token &&
      persistedBefore.sessionId !== parsed.sessionId &&
      persistedBefore.token !== previous?.token &&
      !(previous?.sessionId && persistedBefore.sessionId === previous.sessionId)
    ) {
      this.revokeDisplacedSession(persistedBefore);
    }
    if (willPairReplacement && parsed.sessionId) {
      void pairMarketplaceBffSession({
        token: parsed.token,
        pubky: parsed.pubky,
        sessionId: parsed.sessionId,
      }).catch(() => {
        Logger.warn('Marketplace grant reconnect is unavailable for the claimed session.');
      });
    }
    resetMarketplaceNotificationDiagnostics();
    resetMarketplaceOrderDiagnostics();
    return this.toPublicInfo(installed);
  }

  private static installSession(next: StoredMarketplaceSession): StoredMarketplaceSession {
    this.ensureStorageSyncListener();
    const previousPubky = this.session?.pubky ?? this.lastSessionPubky;
    if (this.session || (previousPubky !== null && previousPubky !== next.pubky)) {
      const event: MarketplaceSessionReplacedEvent = {
        previousPubky: previousPubky!,
        nextPubky: next.pubky,
      };
      for (const listener of [...this.sessionReplacedListeners]) listener(event);
    }
    this.unrevokedDisplacedSessions.delete(next.token);
    const ref = `session-${++this.nextSessionRef}`;
    this.activeSessionRef = ref;
    this.rememberSessionRef(ref, next.token);
    this.session = next;
    this.lastSessionPubky = next.pubky;
    return next;
  }

  private static pruneExpiredDisplacedSessions(nowMs = Date.now()): void {
    for (const [token, entry] of this.unrevokedDisplacedSessions) {
      if (entry.expiresAtMs !== undefined && entry.expiresAtMs > 0 && entry.expiresAtMs <= nowMs) {
        this.unrevokedDisplacedSessions.delete(token);
      }
    }
  }

  // A bearer refused for claiming can still authorize purchases. Claim recovery
  // stays local, but sign-out must also retire a bearer only this tab held.
  private static retainClaimBearer({ token, sessionId, pubky, expiresAtMs }: StoredMarketplaceSession): void {
    if (sessionId) this.retainDisplacedSession({ token, sessionId, pubky, expiresAtMs });
  }

  private static retainDisplacedSession(entry: DisplacedMarketplaceSession): void {
    const nowMs = Date.now();
    this.pruneExpiredDisplacedSessions(nowMs);
    if (entry.expiresAtMs !== undefined && entry.expiresAtMs > 0 && entry.expiresAtMs <= nowMs) return;
    if (this.session?.token === entry.token) return;
    if (this.session && this.session.pubky !== entry.pubky) return;
    this.unrevokedDisplacedSessions.delete(entry.token);
    this.unrevokedDisplacedSessions.set(entry.token, entry);
    while (this.unrevokedDisplacedSessions.size > this.MAX_RETAINED_DISPLACED_SESSIONS) {
      const oldestKey = this.unrevokedDisplacedSessions.keys().next().value;
      if (oldestKey === undefined) break;
      this.unrevokedDisplacedSessions.delete(oldestKey);
    }
  }

  private static revokeDisplacedSession(displaced: {
    token: string;
    sessionId?: unknown;
    pubky: unknown;
    expiresAtMs?: number;
  }): void {
    const parsedSessionId = marketplaceSessionIdSchema.safeParse(displaced.sessionId);
    if (!parsedSessionId.success || typeof displaced.pubky !== 'string') return;
    if (displaced.expiresAtMs !== undefined && displaced.expiresAtMs > 0 && displaced.expiresAtMs <= Date.now()) {
      return;
    }
    const entry: DisplacedMarketplaceSession = {
      token: displaced.token,
      sessionId: parsedSessionId.data,
      pubky: displaced.pubky,
      expiresAtMs: displaced.expiresAtMs,
    };
    const pending: PendingDisplacedRevocation = { pubky: entry.pubky, invalidated: false };
    this.pendingDisplacedRevocations.add(pending);
    const generation = this.signOutGeneration;
    void revokeHeldMarketplaceSession(entry).then(
      (confirmed) => {
        this.pendingDisplacedRevocations.delete(pending);
        if (confirmed) {
          this.unrevokedDisplacedSessions.delete(entry.token);
          return;
        }
        if (pending.invalidated || this.signOutGeneration !== generation) return;
        this.retainDisplacedSession(entry);
      },
      () => {
        this.pendingDisplacedRevocations.delete(pending);
      },
    );
  }

  private static ensureStorageSyncListener(): void {
    if (this.storageListenerInstalled || typeof window === 'undefined') return;
    this.storageListenerInstalled = true;
    window.addEventListener('storage', (event: StorageEvent) => {
      if (event.key !== MARKETPLACE_SESSION_STORAGE_KEY) return;
      this.tryAdoptReplacementFromStorage({ requireNewerOrWider: true });
    });
  }

  private static tryAdoptReplacementFromStorage({ requireNewerOrWider }: { requireNewerOrWider: boolean }): boolean {
    if (!isDurableCommerceMode(getCommerceAdapterMode())) return false;
    const current = this.session;
    if (!current) return false;
    const raw = this.readStorage();
    if (raw === null) return false;
    const parsed = sessionResponseSchema.safeParse(this.parseJson(raw));
    if (!parsed.success) return false;
    const candidate = parsed.data;
    if (candidate.pubky !== current.pubky || candidate.token === current.token) return false;
    const expiresAtMs = Date.parse(candidate.expiresAt);
    if (Number.isNaN(expiresAtMs) || Date.now() >= expiresAtMs - SESSION_EXPIRY_MARGIN_MS) return false;
    if (sessionReplacementRejection(candidate.capabilities, MARKETPLACE_RESTORABLE_GRANTS, current, current.pubky)) {
      return false;
    }
    if (requireNewerOrWider) {
      const strictlyWider = sessionReplacementRejection(current.capabilities, null, candidate, current.pubky) !== null;
      if (expiresAtMs <= current.expiresAtMs && !strictlyWider) return false;
    }
    const nowMs = Date.now();
    const currentIssuedMs = Date.parse(current.issuedAt);
    const issuedAt = new Date(
      !Number.isNaN(currentIssuedMs) && nowMs <= currentIssuedMs ? currentIssuedMs + 1 : nowMs,
    ).toISOString();
    const installed = this.installSession({
      token: candidate.token,
      sessionId: candidate.sessionId,
      pubky: candidate.pubky,
      capabilities: candidate.capabilities,
      expiresAt: candidate.expiresAt,
      expiresAtMs,
      issuedAt,
    });
    if (current.sessionId !== candidate.sessionId) {
      this.revokeDisplacedSession(current);
    }
    resetMarketplaceNotificationDiagnostics();
    resetMarketplaceOrderDiagnostics();
    const info = this.toPublicInfo(installed);
    for (const listener of [...this.sessionAdoptedListeners]) listener(info);
    return true;
  }

  private static clearApprovalFenceForSignOut(): void {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.removeItem(this.APPROVAL_FENCE_STORAGE_KEY);
    } catch {
      // Storage unavailable.
    }
  }

  private static clearApprovalFenceOfOtherAccounts(keepPubky: string): void {
    if (typeof window === 'undefined') return;
    try {
      const raw = window.localStorage.getItem(this.APPROVAL_FENCE_STORAGE_KEY);
      if (raw === null) return;
      const parsed = this.parseJson(raw) as { pubky?: unknown } | null;
      if (!parsed || typeof parsed !== 'object' || parsed.pubky !== keepPubky) {
        window.localStorage.removeItem(this.APPROVAL_FENCE_STORAGE_KEY);
      }
    } catch {
      // Storage unavailable.
    }
  }

  private static rememberSessionRef(ref: string, token: string): void {
    this.tokenByRef.set(ref, token);
    while (this.tokenByRef.size > MAX_REMEMBERED_SESSION_REFS) {
      const oldest = this.tokenByRef.keys().next().value;
      if (oldest === undefined) break;
      this.tokenByRef.delete(oldest);
    }
  }

  /**
   * The one check every path that puts a purchase session into memory or
   * storage runs first: the establish writers through {@link assertMayReplace},
   * the persisted restore directly.
   */
  private static replacementRejection(
    pubky: string,
    capabilities: string,
    accepted: readonly string[] | null,
    operation: string,
  ): SessionReplacementRejection | null {
    const rejection = sessionReplacementRejection(capabilities, accepted, this.getActiveSession(), pubky);
    if (rejection) {
      Logger.warn('Refused a marketplace session that would replace the current one', { rejection, operation });
    }
    return rejection;
  }

  private static assertMayReplace(
    pubky: string,
    capabilities: string,
    accepted: readonly string[] | null,
    operation: string,
  ): void {
    const rejection = this.replacementRejection(pubky, capabilities, accepted, operation);
    if (!rejection) return;
    throw Err.validation(
      ValidationErrorCode.INVALID_INPUT,
      rejection === 'narrower_than_current'
        ? MARKETPLACE_FAILURE_MESSAGES.sessionGrantNarrower
        : MARKETPLACE_FAILURE_MESSAGES.sessionGrantUnexpected,
      { service: ErrorService.Marketplace, operation, context: { rejection } },
    );
  }

  private static notifySessionEnded(event: MarketplaceSessionEndedEvent): void {
    const listeners = [...this.sessionEndedListeners];
    queueMicrotask(() => {
      for (const listener of listeners) listener(event);
    });
  }

  // localStorage access is wrapped because browsers can refuse it (disabled
  // storage, private-mode quirks); a session that cannot persist is still a
  // working in-memory session, so persistence failures only log.
  /**
   * Persists a freshly minted session unless the slot already holds a
   * different bearer that outlives it: another tab minted after this tab's
   * request left, and its newer record must not be overwritten.
   */
  private static writePersistedSession(
    session: z.infer<typeof sessionResponseSchema>,
  ): 'written' | 'kept_newer' | 'storage_unavailable' | 'ssr' {
    if (typeof window === 'undefined') return 'ssr';
    const stored = this.persistedBearer();
    if (stored && stored.token !== session.token && stored.expiresAtMs > Date.parse(session.expiresAt)) {
      Logger.warn('Kept a newer marketplace session another tab persisted.');
      return 'kept_newer';
    }
    try {
      window.localStorage.setItem(MARKETPLACE_SESSION_STORAGE_KEY, JSON.stringify(session));
      return 'written';
    } catch {
      Logger.warn('Could not persist the marketplace session; it will last until the next reload only.');
      return 'storage_unavailable';
    }
  }

  /** The bearer, account, BFF pairing and expiry of the persisted record, or null when there is none to compare. */
  private static persistedBearer(): { token: string; pubky: unknown; sessionId: unknown; expiresAtMs: number } | null {
    const raw = this.readStorage();
    if (raw === null) return null;
    const value = this.parseJson(raw);
    if (typeof value !== 'object' || value === null) return null;
    const { token, pubky, sessionId, expiresAt } = value as {
      token?: unknown;
      pubky?: unknown;
      sessionId?: unknown;
      expiresAt?: unknown;
    };
    if (typeof token !== 'string') return null;
    const expiresAtMs = typeof expiresAt === 'string' ? Date.parse(expiresAt) : Number.NaN;
    return { token, pubky, sessionId, expiresAtMs: Number.isNaN(expiresAtMs) ? 0 : expiresAtMs };
  }

  /** Removes the persisted record only when it still carries `token`. */
  private static removePersistedSessionIfOwned(token: string): void {
    if (this.persistedBearer()?.token !== token) return;
    this.removePersistedSession();
  }

  /** Removes the persisted record only when it is still exactly `raw`. */
  private static removePersistedRecordIfUnchanged(raw: string): void {
    if (this.readStorage() !== raw) return;
    this.removePersistedSession();
  }

  private static removePersistedSession(): void {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.removeItem(MARKETPLACE_SESSION_STORAGE_KEY);
    } catch {
      // Removal failing means storage is unavailable, so nothing persisted either.
    }
  }

  private static readStorage(): string | null {
    if (typeof window === 'undefined') return null;
    try {
      return window.localStorage.getItem(MARKETPLACE_SESSION_STORAGE_KEY);
    } catch {
      return null;
    }
  }

  private static parseJson(raw: string): unknown {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
}
