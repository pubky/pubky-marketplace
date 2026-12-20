import { z } from 'zod';
import { withBasePath } from '@/config/base-path';
import { ServerErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import { ErrorService } from '@/libs/error/error.types';
import { getMarketplaceGrantPollMilliseconds } from '@/libs/runtime-config/runtime-config';
import { createApprovalPolling, postApproval } from './marketplace-approval-client';
import {
  createBoundedPollSignal,
  isTransientApprovalPollFailure,
  marketplaceApprovalFailure,
  nextApprovalPollDelayMs,
  sleepAbortable,
} from './marketplace-approval-failure';
import { isMarketplaceSessionGrantUrl } from './marketplace-session-grant';
import { marketplaceSessionIdSchema } from './marketplace-session-id';

const createSchema = z.object({
  authorization_url: z.string().startsWith('pubkyauth://signin_grant'),
  expires_at: z.iso.datetime({ offset: true }),
  state_id: z.uuid(),
  status: z.literal('awaiting'),
});
const statusSchema = z.object({
  status: z.enum(['awaiting', 'verifying', 'connected', 'mismatch', 'expired', 'cancelled', 'failed', 'abandoned']),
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

export type MarketplaceGrantFlow = {
  authorizationUrl: string;
  awaitResult: () => Promise<z.infer<typeof statusSchema>>;
  cancel: () => Promise<void>;
  /** Stops future polls but delivers an in-flight claim for cleanup without cancelling the shared cookie. */
  stop?: () => void;
};

function grantFailure(code: string) {
  return marketplaceApprovalFailure(code, 'marketplaceGrantReconnect');
}

function post(path: string, signal?: AbortSignal): Promise<unknown> {
  return postApproval('marketplaceGrantReconnect', path, {}, signal);
}

export async function pairMarketplaceBffSession(session: {
  token: string;
  pubky: string;
  sessionId: string;
}): Promise<void> {
  const response = await fetch(withBasePath('/api/marketplace/session'), {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      authorization: `Bearer ${session.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ pubky: session.pubky, session_id: session.sessionId }),
  });
  if (!response.ok) throw grantFailure('marketplace_session_pair_failed');
}

/**
 * Unpairs the BFF session. With `ownedSessionId` the BFF unpairs only when
 * its bridge still holds that marketplace session: the cookie is shared
 * across tabs, and another tab may have paired a newer one. Without it (sign-
 * out) the bridge is removed whatever it holds.
 */
export async function clearMarketplaceBffSession(ownedSessionId?: string): Promise<void> {
  const query = ownedSessionId === undefined ? '' : `?session_id=${encodeURIComponent(ownedSessionId)}`;
  await fetch(withBasePath(`/api/marketplace/session${query}`), {
    method: 'DELETE',
    credentials: 'same-origin',
  }).catch(() => undefined);
}

/** Host identity boundaries cannot acknowledge cleanup until the BFF has cleared its shared cookie. */
export async function clearMarketplaceBffSessionConfirmed(): Promise<void> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4_000);
  try {
    const response = await fetch(withBasePath('/api/marketplace/session'), {
      method: 'DELETE',
      credentials: 'same-origin',
      signal: controller.signal,
    });
    if (response.ok) return;
  } catch {
    // A network failure or timeout leaves the durable cleanup marker pending for retry.
  } finally {
    clearTimeout(timeout);
  }
  throw Err.server(ServerErrorCode.SERVICE_UNAVAILABLE, 'marketplace_session_clear_failed', {
    service: ErrorService.Marketplace,
    operation: 'clearMarketplaceBffSession',
  });
}

export async function beginMarketplaceGrantFlow(): Promise<MarketplaceGrantFlow> {
  const created = createSchema.parse(await post('/api/marketplace/grant-flows'));
  const { waitSignal, cancelSignal, stop, cancel } = createApprovalPolling(async () => {
    await post(`/api/marketplace/grant-flows/${created.state_id}/cancel`).catch(() => undefined);
  });
  // Never show a signer a QR that asks for more than the marketplace session grant.
  if (!isMarketplaceSessionGrantUrl(created.authorization_url)) {
    await cancel();
    throw Err.server(ServerErrorCode.SERVICE_UNAVAILABLE, 'result_denied', {
      service: ErrorService.Marketplace,
      operation: 'marketplaceGrantReconnect',
    });
  }
  const expiresAtMs = Date.parse(created.expires_at);
  return {
    authorizationUrl: created.authorization_url,
    awaitResult: async () => {
      let consecutiveErrors = 0;
      while (!waitSignal.aborted && Date.now() < expiresAtMs) {
        let result: z.infer<typeof statusSchema>;
        const pollTimeout = createBoundedPollSignal(expiresAtMs, cancelSignal);
        try {
          result = statusSchema.parse(
            await post(`/api/marketplace/grant-flows/${created.state_id}/status`, pollTimeout.signal),
          );
          consecutiveErrors = 0;
        } catch (error) {
          if (waitSignal.aborted) break;
          if (Date.now() >= expiresAtMs) break;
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
      throw grantFailure(waitSignal.aborted ? 'flow_cancelled' : 'flow_expired');
    },
    stop,
    cancel,
  };
}
