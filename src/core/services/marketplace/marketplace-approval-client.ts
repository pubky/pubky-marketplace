import { withBasePath } from '@/config/base-path';
import { ErrorService } from '@/libs/error/error.types';
import { withIoDeadline } from '@/libs/http/io-deadline';
import { marketplaceApprovalFailure, parseRetryAfterMs } from './marketplace-approval-failure';

// A reconnect can make three serial service calls of up to 10s each, plus database work.
// These POSTs run under the shared flow-cookie lock. Bound the fetch and the body read together.
const APPROVAL_REQUEST_TIMEOUT_MS = 60_000;

export function postApproval(
  operation: 'marketplaceBootstrap' | 'marketplaceGrantReconnect',
  path: string,
  payload: unknown,
  pollSignal?: AbortSignal,
): Promise<unknown> {
  const request = async (signal: AbortSignal) => {
    const response = await fetch(withBasePath(path), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
    const body: unknown = await response.json().catch(() => null);
    signal.throwIfAborted();
    if (!response.ok) {
      const code =
        typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string'
          ? body.error
          : 'grant_unavailable';
      throw marketplaceApprovalFailure(
        /^[a-z_]{1,64}$/.test(code) ? code : 'grant_unavailable',
        operation,
        response.status,
        parseRetryAfterMs(response.headers.get('retry-after')),
      );
    }
    return body;
  };
  // Status polls have their own claim budget and flow expiry.
  if (pollSignal) return request(pollSignal);
  return withIoDeadline(request, {
    service: ErrorService.Marketplace,
    operation,
    timeoutMs: APPROVAL_REQUEST_TIMEOUT_MS,
  });
}

/**
 * A new tab owns the cookie after supersession. Stop sleeping and starting polls,
 * but let the current bounded poll deliver a claimed session to the hook for revocation.
 * Explicit cancellation also interrupts that request and retires the remote flow.
 */
export function createApprovalPolling(cancelRemote: () => Promise<void>) {
  const stopped = new AbortController();
  const cancelled = new AbortController();
  const stop = () => stopped.abort();
  return {
    waitSignal: stopped.signal,
    cancelSignal: cancelled.signal,
    stop,
    cancel: async () => {
      if (stopped.signal.aborted) return;
      stop();
      cancelled.abort();
      await cancelRemote();
    },
  };
}
