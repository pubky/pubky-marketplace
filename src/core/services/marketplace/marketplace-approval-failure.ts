import { AppError, isAppError } from '@/libs/error/error';
import { AuthErrorCode, ClientErrorCode, ServerErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import { ErrorCategory, ErrorService } from '@/libs/error/error.types';
import { parseRetryAfterHeader } from '@/libs/http/response.utils';

const MAX_APPROVAL_POLL_BACKOFF_MS = 15_000;

/** Parses a Retry-After header (delta-seconds or HTTP-date) into milliseconds without capping server-supplied waits. */
export function parseRetryAfterMs(header: string | null): number | undefined {
  const seconds = parseRetryAfterHeader(header);
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return undefined;
  return Math.min(seconds * 1_000, Number.MAX_SAFE_INTEGER);
}

/** Expected approval states are control flow, not failed-service telemetry. */
export function marketplaceApprovalFailure(
  message: string,
  operation: string,
  status?: number,
  retryAfterMs?: number,
  retryAfter?: number,
): AppError {
  const common = {
    message,
    service: ErrorService.Marketplace,
    operation,
    context: {
      statusCode: status,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      ...(retryAfter !== undefined ? { retryAfter } : {}),
    },
  };
  if (
    (status === undefined || status === 401) &&
    (message === 'shop_session_missing' || message === 'shop_session_expired')
  ) {
    return new AppError({ ...common, category: ErrorCategory.Auth, code: AuthErrorCode.SESSION_EXPIRED });
  }
  if ((status === undefined || status === 409) && message === 'claim_in_progress') {
    return new AppError({ ...common, category: ErrorCategory.Client, code: ClientErrorCode.CONFLICT });
  }
  if ((status === undefined || status === 410) && (message === 'flow_expired' || message === 'flow_cancelled')) {
    return new AppError({ ...common, category: ErrorCategory.Client, code: ClientErrorCode.GONE });
  }
  // This browser's one flow cookie now binds a newer approval (another tab) or none (expired).
  if (
    ((status === undefined || status === 401) && message === 'flow_binding_missing') ||
    ((status === undefined || status === 403) && message === 'flow_binding_denied')
  ) {
    return new AppError({ ...common, category: ErrorCategory.Client, code: ClientErrorCode.CONFLICT });
  }
  return Err.server(ServerErrorCode.SERVICE_UNAVAILABLE, message, common);
}

/**
 * Whether a QR approval status poll failure is transient (5xx, 429, 408, or
 * network/abort error) and should back off instead of aborting the active QR.
 */
export function isTransientApprovalPollFailure(error: unknown): boolean {
  if (isAppError(error)) {
    const statusCode = error.context?.statusCode;
    if (typeof statusCode === 'number') {
      return statusCode >= 500 || statusCode === 408 || statusCode === 429;
    }
    return error.category === ErrorCategory.Network || error.category === ErrorCategory.Server;
  }
  return (
    error instanceof TypeError ||
    ((error instanceof Error || error instanceof DOMException) && error.name === 'AbortError')
  );
}

export function nextApprovalPollDelayMs(baseMs: number, consecutiveErrors: number, error?: unknown): number {
  const retryAfterMs =
    isAppError(error) && typeof error.context?.retryAfterMs === 'number' ? error.context.retryAfterMs : undefined;
  if (retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
    return Math.max(baseMs, retryAfterMs);
  }
  const exponential = Math.max(1, baseMs) * 2 ** Math.min(Math.max(1, consecutiveErrors), 4);
  return Math.max(baseMs, Math.min(MAX_APPROVAL_POLL_BACKOFF_MS, exponential));
}

/**
 * Per-request timeout for BFF `/status` polls (exported for unit tests).
 *
 * A `/status` poll also claims a completed approval via `claimGrantResult` (4
 * upstream service calls + DB heartbeats, preceded by `getGrantStatus` and, on
 * reconnect flows, `verifyAuthenticatedBridge`'s 2 service calls). The BFF
 * config (`src/server/marketplace-grant/config.ts`) defaults `serviceTimeoutMs`
 * to 5s (max 10s) and caps `claimLeaseSeconds` at 90s, so 95s sits cleanly
 * above the server's worst-case claim budget while still bounding a dead socket
 * (and `createBoundedPollSignal` still aborts sooner on `expires_at` or cancel).
 */
export const APPROVAL_POLL_REQUEST_TIMEOUT_MS = 95_000;

/** Resolves after `ms` or immediately if `signal` aborts, clearing its timer cleanly. */
export function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Creates a per-poll AbortSignal bounded by both the flow's cancel controller
 * and the shorter of the remaining flow lifetime or a finite request timeout.
 */
export function createBoundedPollSignal(
  expiresAtMs: number,
  cancelSignal: AbortSignal,
  requestTimeoutMs = APPROVAL_POLL_REQUEST_TIMEOUT_MS,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const abort = () => {
    if (!controller.signal.aborted) controller.abort();
  };
  if (cancelSignal.aborted) {
    abort();
    return { signal: controller.signal, cleanup: () => {} };
  }
  const remainingMs = Math.max(1, expiresAtMs - Date.now());
  const timeoutMs = Math.min(requestTimeoutMs, remainingMs);
  const timer = setTimeout(abort, timeoutMs);
  cancelSignal.addEventListener('abort', abort, { once: true });
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      cancelSignal.removeEventListener('abort', abort);
    },
  };
}

/**
 * No marketplace session is held on this device yet. Surfaces render the
 * session-connect affordance for it, so it is control flow, not telemetry.
 */
export function marketplaceSessionRequired(message: string, operation: string): AppError {
  return new AppError({
    category: ErrorCategory.Auth,
    code: AuthErrorCode.SESSION_EXPIRED,
    message,
    service: ErrorService.Marketplace,
    operation,
  });
}
