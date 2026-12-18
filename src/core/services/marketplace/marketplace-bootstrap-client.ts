import { z } from 'zod';
import { withBasePath } from '@/config/base-path';
import { commercePubkySchema } from '@/libs/commerce/transaction-contracts';
import { isAppError } from '@/libs/error/error';
import { ErrorCategory } from '@/libs/error/error.types';
import { HttpMethod } from '@/libs/http/http.types';
import { Logger } from '@/libs/logger/logger';
import { getMarketplaceGrantPollMilliseconds } from '@/libs/runtime-config/runtime-config';
import { HomeserverService } from '@/services/homeserver/homeserver';
import {
  createBoundedPollSignal,
  isTransientApprovalPollFailure,
  marketplaceApprovalFailure,
  nextApprovalPollDelayMs,
  parseRetryAfterMs,
  sleepAbortable,
} from './marketplace-approval-failure';
import { buildCanonicalCliGrantProofUri, cliGrantChallengeIdSchema } from './marketplace-cli-grant-proof-uri';
import type { MarketplaceGrantFlow } from './marketplace-grant-client';
import { isMarketplaceSessionGrantUrl } from './marketplace-session-grant';
import { marketplaceSessionIdSchema } from './marketplace-session-id';

/**
 * Browser purchase bootstrap for every grant-backed Shop sign-in. The Shop session proves write access to its
 * own homeserver with a single-use proof document, the Shop BFF runs the CLI
 * verifier's checks and opens a marketplace `signin_grant`, and after the
 * signer approves it the BFF claims the bearer.
 */
const challengeSchema = z.object({
  challenge_id: cliGrantChallengeIdSchema,
  expires_at: z.iso.datetime({ offset: true }),
  nonce: z.string().min(1),
  proof_document: z.record(z.string(), z.unknown()),
  proof_uri: z.string().min(1),
  result_cpk: z.string(),
  result_delivery_id: z.string(),
});
const verifySchema = z.object({
  authorization_url: z.string().startsWith('pubkyauth://signin_grant'),
  expires_at: z.iso.datetime({ offset: true }),
  state_id: z.uuid(),
  status: z.literal('awaiting'),
});
const pollSchema = z.object({
  status: z.enum(['awaiting', 'verifying', 'connected', 'mismatch', 'expired', 'cancelled', 'failed']),
  state_id: z.uuid().optional(),
  token: z.string().optional(),
  session_id: marketplaceSessionIdSchema
    .nullable()
    .transform((value) => value ?? undefined)
    .optional(),
  pubky: z.string().optional(),
  capabilities: z.string().optional(),
  expires_at: z.string().optional(),
});

function bootstrapFailure(code: string, status?: number, retryAfterMs?: number) {
  return marketplaceApprovalFailure(code, 'marketplaceBootstrap', status, retryAfterMs);
}

async function readJson(response: Response): Promise<unknown> {
  const body = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) {
    const code =
      typeof body === 'object' && body !== null && typeof (body as { error?: unknown }).error === 'string'
        ? (body as { error: string }).error
        : 'grant_unavailable';
    throw bootstrapFailure(
      /^[a-z_]{1,64}$/.test(code) ? code : 'grant_unavailable',
      response.status,
      parseRetryAfterMs(response.headers.get('retry-after')),
    );
  }
  return body;
}

async function post(path: string, body: unknown, signal?: AbortSignal): Promise<unknown> {
  return await readJson(
    await fetch(withBasePath(path), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    }),
  );
}

export async function beginMarketplaceBootstrapFlow({ pubky }: { pubky: string }): Promise<MarketplaceGrantFlow> {
  if (!commercePubkySchema.safeParse(pubky).success) throw bootstrapFailure('invalid_request');
  const parsedChallenge = challengeSchema.safeParse(await post('/api/marketplace/bootstrap-challenges', { pubky }));
  if (!parsedChallenge.success) throw bootstrapFailure('invalid_request');
  const challenge = parsedChallenge.data;
  const canonicalProofUri = buildCanonicalCliGrantProofUri(pubky, challenge.challenge_id);
  if (!canonicalProofUri || challenge.proof_uri !== canonicalProofUri) {
    throw bootstrapFailure('invalid_request');
  }

  let verified: z.infer<typeof verifySchema>;
  try {
    try {
      await HomeserverService.request({
        method: HttpMethod.PUT,
        url: canonicalProofUri,
        bodyJson: challenge.proof_document,
      });
    } catch (error) {
      // The grant session could not write its own homeserver: it expired or was revoked.
      if (isAppError(error) && error.category === ErrorCategory.Auth) throw bootstrapFailure('shop_session_expired');
      throw error;
    }
    verified = verifySchema.parse(
      await post(`/api/marketplace/bootstrap-challenges/${challenge.challenge_id}/verify`, { nonce: challenge.nonce }),
    );
  } finally {
    // Single-use either way: the verify consumed the challenge or refused it.
    await HomeserverService.delete(canonicalProofUri).catch(() => {
      Logger.warn('Could not delete the purchase bootstrap proof document');
    });
  }

  const cancelFlow = async () => {
    await post(`/api/marketplace/bootstrap-flows/${verified.state_id}/cancel`, {}).catch(() => undefined);
  };
  // Never show Bitkit a QR that asks for more than the marketplace session grant.
  if (!isMarketplaceSessionGrantUrl(verified.authorization_url)) {
    await cancelFlow();
    throw bootstrapFailure('result_denied');
  }

  let cancelled = false;
  const abortController = new AbortController();
  const expiresAtMs = Date.parse(verified.expires_at);
  return {
    authorizationUrl: verified.authorization_url,
    awaitResult: async () => {
      let consecutiveErrors = 0;
      while (!cancelled && Date.now() < expiresAtMs) {
        let result: z.infer<typeof pollSchema>;
        const pollTimeout = createBoundedPollSignal(expiresAtMs, abortController.signal);
        try {
          result = pollSchema.parse(
            await post(`/api/marketplace/bootstrap-flows/${verified.state_id}/status`, {}, pollTimeout.signal),
          );
          consecutiveErrors = 0;
        } catch (error) {
          if (cancelled) break;
          if (Date.now() >= expiresAtMs) break;
          // Another poll holds the claim lease; it finishes the approval.
          if (error instanceof Error && error.message === 'claim_in_progress') {
            const remainingMs = Math.max(0, expiresAtMs - Date.now());
            const waitMs = getMarketplaceGrantPollMilliseconds();
            if (waitMs >= remainingMs) {
              await sleepAbortable(remainingMs, abortController.signal);
              break;
            }
            await sleepAbortable(waitMs, abortController.signal);
            continue;
          }
          if (!isTransientApprovalPollFailure(error)) throw error;
          consecutiveErrors += 1;
          const remainingMs = Math.max(0, expiresAtMs - Date.now());
          const delayMs = nextApprovalPollDelayMs(getMarketplaceGrantPollMilliseconds(), consecutiveErrors, error);
          if (delayMs >= remainingMs) {
            await sleepAbortable(remainingMs, abortController.signal);
            break;
          }
          await sleepAbortable(delayMs, abortController.signal);
          continue;
        } finally {
          pollTimeout.cleanup();
        }
        if (cancelled) break;
        if (!['awaiting', 'verifying'].includes(result.status)) return result;
        const remainingMs = Math.max(0, expiresAtMs - Date.now());
        const waitMs = getMarketplaceGrantPollMilliseconds();
        if (waitMs >= remainingMs) {
          await sleepAbortable(remainingMs, abortController.signal);
          break;
        }
        await sleepAbortable(waitMs, abortController.signal);
      }
      throw bootstrapFailure(cancelled ? 'flow_cancelled' : 'flow_expired');
    },
    stop: () => {
      cancelled = true;
      abortController.abort();
    },
    cancel: async () => {
      if (cancelled) return;
      cancelled = true;
      abortController.abort();
      await cancelFlow();
    },
  };
}
