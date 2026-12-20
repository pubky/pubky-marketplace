import { z } from 'zod';
import { commercePubkySchema } from '@/libs/commerce/transaction-contracts';
import { isAppError } from '@/libs/error/error';
import { ErrorCategory } from '@/libs/error/error.types';
import { HttpMethod } from '@/libs/http/http.types';
import { Logger } from '@/libs/logger/logger';
import { getMarketplaceGrantPollMilliseconds } from '@/libs/runtime-config/runtime-config';
import { HomeserverService } from '@/services/homeserver/homeserver';
import { createApprovalPolling, postApproval } from './marketplace-approval-client';
import {
  createBoundedPollSignal,
  isTransientApprovalPollFailure,
  marketplaceApprovalFailure,
  nextApprovalPollDelayMs,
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

function bootstrapFailure(code: string) {
  return marketplaceApprovalFailure(code, 'marketplaceBootstrap');
}

function post(path: string, body: unknown, signal?: AbortSignal): Promise<unknown> {
  return postApproval('marketplaceBootstrap', path, body, signal);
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

  const { waitSignal, cancelSignal, stop, cancel } = createApprovalPolling(cancelFlow);
  const expiresAtMs = Date.parse(verified.expires_at);
  return {
    authorizationUrl: verified.authorization_url,
    awaitResult: async () => {
      let consecutiveErrors = 0;
      while (!waitSignal.aborted && Date.now() < expiresAtMs) {
        let result: z.infer<typeof pollSchema>;
        const pollTimeout = createBoundedPollSignal(expiresAtMs, cancelSignal);
        try {
          result = pollSchema.parse(
            await post(`/api/marketplace/bootstrap-flows/${verified.state_id}/status`, {}, pollTimeout.signal),
          );
          consecutiveErrors = 0;
        } catch (error) {
          if (waitSignal.aborted) break;
          if (Date.now() >= expiresAtMs) break;
          // Another poll holds the claim lease; it finishes the approval.
          if (error instanceof Error && error.message === 'claim_in_progress') {
            const remainingMs = Math.max(0, expiresAtMs - Date.now());
            const waitMs = getMarketplaceGrantPollMilliseconds();
            if (waitMs >= remainingMs) {
              await sleepAbortable(remainingMs, waitSignal);
              break;
            }
            await sleepAbortable(waitMs, waitSignal);
            continue;
          }
          if (!isTransientApprovalPollFailure(error)) throw error;
          consecutiveErrors += 1;
          const remainingMs = Math.max(0, expiresAtMs - Date.now());
          const delayMs = nextApprovalPollDelayMs(getMarketplaceGrantPollMilliseconds(), consecutiveErrors, error);
          if (delayMs >= remainingMs) {
            await sleepAbortable(remainingMs, waitSignal);
            break;
          }
          await sleepAbortable(delayMs, waitSignal);
          continue;
        } finally {
          pollTimeout.cleanup();
        }
        if (cancelSignal.aborted || (waitSignal.aborted && result.status !== 'connected')) break;
        if (!['awaiting', 'verifying'].includes(result.status)) return result;
        const remainingMs = Math.max(0, expiresAtMs - Date.now());
        const waitMs = getMarketplaceGrantPollMilliseconds();
        if (waitMs >= remainingMs) {
          await sleepAbortable(remainingMs, waitSignal);
          break;
        }
        await sleepAbortable(waitMs, waitSignal);
      }
      throw bootstrapFailure(waitSignal.aborted ? 'flow_cancelled' : 'flow_expired');
    },
    stop,
    cancel,
  };
}
