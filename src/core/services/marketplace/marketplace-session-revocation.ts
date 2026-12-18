import { MarketplaceGrantSessionService } from './marketplace-grant-session';
import { marketplaceSessionIdSchema } from './marketplace-session-id';

/**
 * A bearer this browser held for the marketplace service, as read from memory
 * or from the persisted record. `sessionId` and `expiresAtMs` come from
 * storage that another tab or an older Shop wrote, so both are untrusted.
 */
export type HeldMarketplaceBearer = {
  token: string;
  sessionId?: unknown;
  expiresAtMs?: number;
};

/**
 * Revokes one held bearer and reports whether the service confirmed it gone
 * (`2xx`, `401`, or `404`) or whether it was not revocable (missing/invalid id
 * or already expired). Returns `false` only when a live revocable bearer could
 * not be revoked due to a network or server failure, so callers can retain it
 * for retry on sign-out or account switch.
 */
export async function revokeHeldMarketplaceSession(bearer: HeldMarketplaceBearer | null): Promise<boolean> {
  if (!bearer) return true;
  const sessionId = marketplaceSessionIdSchema.safeParse(bearer.sessionId);
  if (!sessionId.success) return true;
  if (bearer.expiresAtMs !== undefined && bearer.expiresAtMs > 0 && bearer.expiresAtMs <= Date.now()) return true;
  return await MarketplaceGrantSessionService.revokeWithStatus({ token: bearer.token, sessionId: sessionId.data });
}

/**
 * Ends every distinct held bearer at the service. Sign-out and account switch
 * use it: removing a bearer from the browser does not end it at the service,
 * where it stays valid until `AUTH_SESSION_TTL_SECONDS` (24 hours) and is
 * otherwise usable by anyone who copied it. A bearer without a session id (a
 * service that predates the id) cannot be addressed and is left to expire, as
 * is one whose expiry has already passed. Best effort and never throws:
 * sign-out must not wait on or fail with the network.
 */
export function revokeHeldMarketplaceSessions(held: readonly (HeldMarketplaceBearer | null)[]): void {
  const seen = new Set<string>();
  for (const bearer of held) {
    if (!bearer || seen.has(bearer.token)) continue;
    seen.add(bearer.token);
    const sessionId = marketplaceSessionIdSchema.safeParse(bearer.sessionId);
    if (!sessionId.success) continue;
    if (bearer.expiresAtMs !== undefined && bearer.expiresAtMs > 0 && bearer.expiresAtMs <= Date.now()) continue;
    void MarketplaceGrantSessionService.revoke({ token: bearer.token, sessionId: sessionId.data });
  }
}
