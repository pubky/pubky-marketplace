import type { GrantSession } from '@synonymdev/pubky';
import { z } from 'zod';
import { getMarketplaceUrl } from '@/config/commerce';
import { type AppError, isAppError } from '@/libs/error/error';
import { safeFetch } from '@/libs/error/error.http';
import { ErrorCategory, ErrorService } from '@/libs/error/error.types';
import { HttpMethod, HttpStatusCode } from '@/libs/http/http.types';
import { AUTH_IO_TIMEOUT_MS, withIoDeadline } from '@/libs/http/io-deadline';
import { parseRetryAfterHeader } from '@/libs/http/response.utils';
import { Logger } from '@/libs/logger/logger';
import { HomeserverService } from '@/services/homeserver/homeserver';
import { marketplaceApprovalFailure } from './marketplace-approval-failure';
import { marketplaceSessionIdSchema } from './marketplace-session-id';

/** Signed `data.purpose` of the mint proof (marketplace-service `grant_session.rs`). */
export const GRANT_SESSION_PROOF_PURPOSE = 'marketplace-service/grant-session/v1';
/** Signed `data.purpose` of the challenge request. */
export const GRANT_SESSION_CHALLENGE_PURPOSE = 'marketplace-service/grant-session-challenge/v1';
/** `domain` of the homeserver proof document. */
export const GRANT_SESSION_PROOF_DOMAIN = 'marketplace-service/grant-session-proof/v1';
/** The proof document lives here, followed by the challenge id. */
export const GRANT_SESSION_PROOFS_PATH = '/pub/pubky.app/marketplace/v1/session-proofs/';

const OPERATION = 'marketplaceGrantSession';
const REVOKE_IO_TIMEOUT_MS = 5_000;

/**
 * `expires_at` is validated as part of the answer's shape only. Expiry is the
 * service's call (it refuses an expired challenge at mint); a client-side
 * clock check would only add skew failures.
 */
const challengeSchema = z.object({
  challenge_id: z.uuid(),
  expires_at: z.iso.datetime({ offset: true }),
});

const responseSchema = z.object({
  token: z.string(),
  session_id: marketplaceSessionIdSchema,
  pubky: z.string(),
  capabilities: z.string(),
  expires_at: z.iso.datetime({ offset: true }),
});

export type MintedGrantSession = {
  token: string;
  sessionId: string;
  pubky: string;
  capabilities: string;
  expiresAt: string;
};

/**
 * Gateway status codes on the final mint POST where the upstream service may
 * already have committed the session before the gateway failed to return it.
 */
const AMBIGUOUS_MINT_GATEWAY_STATUSES = new Set<number>([HttpStatusCode.BAD_GATEWAY, HttpStatusCode.GATEWAY_TIMEOUT]);

function isAmbiguousMintFailure(error: AppError): boolean {
  const statusCode = error.context?.statusCode;
  return (
    statusCode === undefined || (typeof statusCode === 'number' && AMBIGUOUS_MINT_GATEWAY_STATUSES.has(statusCode))
  );
}

function failure(code: string, status?: number, retryAfter?: number) {
  return marketplaceApprovalFailure(code, OPERATION, status, undefined, retryAfter);
}

async function errorCode(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as unknown;
  const code =
    typeof body === 'object' && body !== null && typeof (body as { error?: unknown }).error === 'string'
      ? (body as { error: string }).error
      : 'grant_session_unavailable';
  return /^[a-z_]{1,64}$/.test(code) ? code : 'grant_session_unavailable';
}

/**
 * Mints a marketplace session from the Shop's own sign-in grant, with no
 * signer approval. The grant's client key signs a challenge request; for the
 * service-issued challenge the grant session writes a single-use proof
 * document to its homeserver (only a live, unrevoked session can) and signs a
 * custom proof over it; the service verifies both before issuing a bearer
 * narrowed to the marketplace scopes. The proof document is deleted whatever
 * the outcome.
 */
export class MarketplaceGrantSessionService {
  private constructor() {}

  static async mint({ grant, pubky }: { grant: GrantSession; pubky: string }): Promise<MintedGrantSession> {
    const serviceUrl = getMarketplaceUrl();
    const audience = new URL(serviceUrl).origin;
    const post = async (path: string, proof: { grant: string; pop: string }) => {
      return await withIoDeadline(
        async (signal) => {
          const response = await safeFetch(
            `${serviceUrl}${path}`,
            {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ grant: proof.grant, pop: proof.pop }),
              cache: 'no-store',
              signal,
            },
            ErrorService.Marketplace,
            OPERATION,
          );
          if (!response.ok) {
            throw failure(
              await errorCode(response),
              response.status,
              parseRetryAfterHeader(response.headers.get('retry-after')),
            );
          }
          return { status: response.status, body: (await response.json().catch(() => null)) as unknown };
        },
        { service: ErrorService.Marketplace, operation: OPERATION, timeoutMs: AUTH_IO_TIMEOUT_MS },
      );
    };

    // The challenge exists only from now on, so a proof document for it cannot
    // have been staged earlier (for example before the grant was revoked).
    const issued = await post(
      '/v1/auth/grant-session-challenges',
      await grant.createCustomPop({ aud: audience, purpose: GRANT_SESSION_CHALLENGE_PURPOSE }),
    );
    const challenge = challengeSchema.safeParse(issued.body);
    if (!challenge.success) throw failure('grant_invalid_response', issued.status);
    const challengeId = challenge.data.challenge_id;
    const proofUri = `pubky://${pubky}${GRANT_SESSION_PROOFS_PATH}${challengeId}`;
    try {
      try {
        await HomeserverService.request({
          method: HttpMethod.PUT,
          url: proofUri,
          bodyJson: { aud: audience, challenge_id: challengeId, domain: GRANT_SESSION_PROOF_DOMAIN, pubky },
        });
      } catch (error) {
        // The grant session could not write its own homeserver: it expired or was revoked.
        if (isAppError(error) && error.category === ErrorCategory.Auth) throw failure('shop_session_expired');
        throw error;
      }
      const mintProof = await grant.createCustomPop({
        aud: audience,
        challenge_id: challengeId,
        purpose: GRANT_SESSION_PROOF_PURPOSE,
      });
      let minted: { status: number; body: unknown };
      try {
        minted = await post('/v1/auth/grant-sessions', mintProof);
      } catch (error) {
        // A network loss or gateway failure (502/504) on the final mint POST may have
        // committed server-side; attach `ambiguousCommit` without changing category/code
        // or re-logging telemetry so background retry does not mint an orphan session.
        if (isAppError(error) && isAmbiguousMintFailure(error)) {
          Object.defineProperty(error, 'context', {
            value: { ...error.context, ambiguousCommit: true },
            enumerable: true,
            configurable: true,
          });
        }
        throw error;
      }
      const parsed = responseSchema.safeParse(minted.body);
      if (!parsed.success || parsed.data.pubky !== pubky) throw failure('grant_invalid_response', minted.status);
      return {
        token: parsed.data.token,
        sessionId: parsed.data.session_id,
        pubky: parsed.data.pubky,
        capabilities: parsed.data.capabilities,
        expiresAt: parsed.data.expires_at,
      };
    } finally {
      await HomeserverService.delete(proofUri).catch(() => {
        Logger.warn('Could not delete the grant session proof document');
      });
    }
  }

  /**
   * Revokes a marketplace session at the service and reports whether the
   * service confirmed it gone (`2xx`, `401`, or `404`). Best effort: never
   * throws, and `keepalive` lets the request finish when the page is torn down.
   * Returns `false` only on network or server failure so callers can retain the
   * session for retry on sign-out or account switch.
   */
  static async revokeWithStatus({ token, sessionId }: { token: string; sessionId: string }): Promise<boolean> {
    try {
      const response = await withIoDeadline(
        (signal) =>
          fetch(`${getMarketplaceUrl()}/v1/auth/sessions/${encodeURIComponent(sessionId)}`, {
            method: 'DELETE',
            headers: { authorization: `Bearer ${token}` },
            cache: 'no-store',
            keepalive: true,
            signal,
          }),
        { service: ErrorService.Marketplace, operation: 'revokeMarketplaceSession', timeoutMs: REVOKE_IO_TIMEOUT_MS },
      );
      if (!response) return false;
      if (response.ok || response.status === 401 || response.status === 404) return true;
      Logger.warn('Could not revoke the marketplace session', { status: response.status });
      return false;
    } catch {
      Logger.warn('Could not revoke the marketplace session');
      return false;
    }
  }

  /**
   * Revokes a marketplace session at the service. Best effort: sign-out must
   * not wait on or fail with the network, and the service TTL still bounds a
   * session this call could not reach. `keepalive` lets the request finish
   * when the page is torn down right after sign-out (the host navigating away
   * from an embedded Shop, a tab closing).
   */
  static async revoke({ token, sessionId }: { token: string; sessionId: string }): Promise<void> {
    await this.revokeWithStatus({ token, sessionId });
  }
}
