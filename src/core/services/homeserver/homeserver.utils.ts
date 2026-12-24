import { type GrantAuthFlow, type Session } from '@synonymdev/pubky';
import { AppError } from '@/libs/error/error';
import { AuthErrorCode, ClientErrorCode, TimeoutErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import { httpResponseToError } from '@/libs/error/error.http';
import { ErrorCategory, ErrorService } from '@/libs/error/error.types';
import { HttpMethod, HttpStatusCode } from '@/libs/http/http.types';
import { Logger } from '@/libs/logger/logger';
import { sleep } from '@/libs/utils/utils';
import { createCanceledError, extractStatusCode, handleError } from './error.utils';
import type {
  CancelableAuthApproval,
  OwnedPath,
  TAssertOkParams,
  TCheckSessionExpirationParams,
  TGetOwnedResponseParams,
  TOwnedSessionPath,
  TResolveOwnedSessionPathParams,
} from './homeserver.types';

// URL protocol constants
const PUBKY_PROTOCOL = 'pubky://';
const PUBKYAUTH_PROTOCOL = 'pubkyauth://';
export const PUBKY_PREFIX = 'pubky';
const PUBKY_HOSTNAME_PREFIX = '_pubky.';

// Auth polling defaults
/** Default interval between auth flow polls in milliseconds */
const AUTH_POLL_INTERVAL_MS = 100;
/** Maximum auth poll attempts (3000 × 100ms = 5 minutes of polling; time parked on a hidden page does not count) */
const AUTH_POLL_MAX_ATTEMPTS = 3_000;

/**
 * Checks if a URL is an HTTP or HTTPS URL
 * @param url - The URL to check
 * @returns True if the URL is HTTP/HTTPS, false otherwise
 */
export const isHttpUrl = (url: string): boolean => {
  return url.startsWith('http://') || url.startsWith('https://');
};

/**
 * Extracts the pathname from various URL formats.
 *
 * Supported formats:
 * - `/pub/path` → `/pub/path` (relative path, returned as-is)
 * - `pubky://z32id/pub/path` → `/pub/path`
 * - `pubkyz32id/pub/path` → `/pub/path` (compact format)
 * - `https://example.com/pub/path` → `/pub/path`
 *
 * @param url - The URL to extract pathname from
 * @returns The pathname if found, null otherwise
 */
export const toPathname = (url: string): string | null => {
  if (url.startsWith('/')) return url;

  if (url.startsWith(PUBKY_PROTOCOL)) {
    const rest = url.slice(PUBKY_PROTOCOL.length);
    const idx = rest.indexOf('/');
    return idx === -1 ? null : rest.slice(idx);
  }

  if (url.startsWith(PUBKY_PREFIX) && !url.startsWith(PUBKYAUTH_PROTOCOL)) {
    const idx = url.indexOf('/', PUBKY_PREFIX.length);
    return idx === -1 ? null : url.slice(idx);
  }

  if (isHttpUrl(url)) {
    try {
      return new URL(url).pathname || null;
    } catch (error) {
      Logger.debug('Failed to parse URL pathname', { url, error });
      return null;
    }
  }

  return null;
};

/**
 * Extracts the Pubky z32 identifier from various URL formats.
 *
 * Supported formats:
 * - `pubky://z32id/path` → `z32id`
 * - `pubkyz32id/path` → `z32id` (compact format)
 * - `https://_pubky.z32id/path` → `z32id` (HTTP with pubky hostname)
 *
 * @param url - The URL to extract Pubky identifier from
 * @returns The Pubky z32 identifier if found, null otherwise
 */
export const extractPubkyZ32 = (url: string): string | null => {
  if (url.startsWith(PUBKY_PROTOCOL)) {
    const rest = url.slice(PUBKY_PROTOCOL.length);
    const idx = rest.indexOf('/');
    return (idx === -1 ? rest : rest.slice(0, idx)) || null;
  }

  if (url.startsWith(PUBKY_PREFIX) && !url.startsWith(PUBKYAUTH_PROTOCOL)) {
    const rest = url.slice(PUBKY_PREFIX.length);
    const idx = rest.indexOf('/');
    return (idx === -1 ? rest : rest.slice(0, idx)) || null;
  }

  if (isHttpUrl(url)) {
    try {
      const { hostname } = new URL(url);
      return hostname.startsWith(PUBKY_HOSTNAME_PREFIX) ? hostname.slice(PUBKY_HOSTNAME_PREFIX.length) || null : null;
    } catch (error) {
      Logger.debug('Failed to extract Pubky z32 from URL', { url, error });
      return null;
    }
  }

  return null;
};

/**
 * Times a flow is resumed after the relay could not be reached before the flow counts as dead. Each resume waits
 * until the page is visible (a second when it already is).
 */
const AUTH_POLL_MAX_RESUMES = 60;

/**
 * How long the relay keeps an approval (per the SDK docs). A flow older than this when the page is visible again
 * cannot find its approval, so it fails at once instead of resuming.
 */
export const AUTH_RELAY_RETENTION_MS = 5 * 60 * 1000;

/**
 * A transport failure with no HTTP status: the relay never answered (aborted, refused or offline fetch).
 * The SDK reports it as a `RequestError` without `data.statusCode`; an HTTP error response carries one.
 */
const isTransientPollError = (error: unknown): boolean => {
  if (extractStatusCode(error) !== undefined) return false;
  return error instanceof Error && error.name === 'RequestError';
};

/**
 * Resolves at once when the page is visible (after a second), else on the next `visibilitychange` to visible.
 * Aborting the signal resolves it early and drops the listener.
 */
const waitUntilVisible = (signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      clearTimeout(timer);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onChange);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const onChange = () => {
      if (document.visibilityState !== 'hidden') done();
    };
    signal?.addEventListener('abort', done);
    if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
      timer = setTimeout(done, 1000);
      return;
    }
    document.addEventListener('visibilitychange', onChange);
  });

const isPageHidden = (): boolean => typeof document !== 'undefined' && document.visibilityState === 'hidden';

/**
 * Creates a cancelable auth approval wrapper around a GrantAuthFlow.
 * Pubky rc7: awaitApproval consumes the WASM handle, so we use tryPollOnce to keep flow.free() usable.
 * @param flow - The auth flow to wrap
 * @param options - Optional configuration: poll interval in milliseconds and `resume`, which reconnects to
 * the same relay channel. The SDK gives up on a flow after a few failed relay requests and never polls again,
 * so a later `tryPollOnce` cannot recover it; only a resumed flow can pick up an approval posted meanwhile.
 * With `releaseWhileHidden`, a resumable flow is also freed while the page is hidden and resumed once it is
 * visible, so the approval stays on the relay and the grant exchange only runs in the foreground.
 * @returns CancelableAuthApproval with awaitApproval promise and cancel function
 */
export const createCancelableAuthApproval = (
  initialFlow: Pick<GrantAuthFlow, 'tryPollOnce' | 'free'>,
  options?: {
    pollIntervalMs?: number;
    maxPollAttempts?: number;
    resume?: () => Pick<GrantAuthFlow, 'tryPollOnce' | 'free'> | Promise<Pick<GrantAuthFlow, 'tryPollOnce' | 'free'>>;
    releaseWhileHidden?: boolean;
    /** True once the SDK listener has sent its relay ACK (see `watchRelayAcks`); the flow is then never released. */
    ackSent?: () => boolean;
    onCanceledSession?: (session: Session) => Promise<void>;
  },
): CancelableAuthApproval => {
  let flow = initialFlow;
  const pollIntervalMs = options?.pollIntervalMs ?? AUTH_POLL_INTERVAL_MS;
  const maxPollAttempts = options?.maxPollAttempts ?? AUTH_POLL_MAX_ATTEMPTS;

  let canceled = false;
  let freed = false;
  const waiting = new AbortController();
  const releasable = Boolean(options?.resume && options.releaseWhileHidden);
  let endPause: (() => void) | null = null;

  let pendingPoll: Promise<unknown> | null = null;

  // Freeing a flow while its `tryPollOnce` future is still running lets that future write to freed WASM memory,
  // which later surfaces as a `memory access out of bounds` panic. A cancel during a poll frees once it settles.
  const freeFlow = () => {
    if (freed) return;
    freed = true;
    const target = flow;
    const release = () => {
      try {
        target.free();
      } catch {
        // Ignore double-free or already-finalized WASM objects.
      }
    };
    if (pendingPoll) void pendingPoll.then(release, release);
    else release();
  };

  /** Waits between polls; a hide ends the wait early. */
  const pause = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = () => {
        clearTimeout(timer);
        endPause = null;
        resolve();
      };
      endPause = done;
      timer = setTimeout(done, ms);
    });

  // The SDK listener ACKs an approval on the relay before queuing it for `tryPollOnce`, so freeing the flow drops
  // an approval it has already queued. A hide therefore triggers one more poll at once (WebKit throttles timers in
  // hidden pages), and the flow is only freed straight after a poll that found nothing and before the listener has
  // sent its ACK: from then on the relay may no longer hold the approval and only the live flow can deliver it.
  const pollNowIfHidden = () => {
    if (isPageHidden()) endPause?.();
  };
  if (releasable && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', pollNowIfHidden);
  }

  const cancel = () => {
    canceled = true;
    if (releasable && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', pollNowIfHidden);
    }
    waiting.abort();
    freeFlow();
  };

  const awaitApproval = (async () => {
    await sleep(0);

    const startedAt = Date.now();
    let attempts = 0;
    let resumes = 0;
    let resumeError: unknown;
    for (;;) {
      if (canceled) throw createCanceledError();
      // Parked: the flow was freed on a hidden page, so nothing took a later approval off the relay. Resume the
      // same channel once visible; the relay's retention counts from when the approval was published, not from
      // when this flow started, so the flow's age says nothing about whether it is still there.
      if (options?.resume && releasable && freed) {
        if (isPageHidden()) await waitUntilVisible(waiting.signal);
        if (canceled) throw createCanceledError();
        let resumed: Pick<GrantAuthFlow, 'tryPollOnce' | 'free'>;
        try {
          resumed = await options.resume();
        } catch (resumeFailure) {
          if (canceled) throw createCanceledError();
          throw Err.auth(AuthErrorCode.SESSION_EXPIRED, 'Auth flow could not be resumed', {
            service: ErrorService.Homeserver,
            operation: 'awaitApproval',
            context: { resumeError: resumeFailure instanceof Error ? resumeFailure.message : String(resumeFailure) },
            cause: resumeFailure,
          });
        }
        if (canceled) {
          try {
            resumed.free();
          } catch {
            // Ignore double-free or already-finalized WASM objects.
          }
          throw createCanceledError();
        }
        flow = resumed;
        freed = false;
        continue;
      }
      if (++attempts > maxPollAttempts) {
        throw Err.timeout(TimeoutErrorCode.REQUEST_TIMEOUT, 'Auth flow timed out after maximum attempts', {
          service: ErrorService.Homeserver,
          operation: 'awaitApproval',
          context: { maxAttempts: maxPollAttempts, statusCode: HttpStatusCode.REQUEST_TIMEOUT },
        });
      }

      try {
        const poll = flow.tryPollOnce();
        pendingPoll = poll;
        let maybeSession: Session | undefined;
        try {
          maybeSession = await poll;
        } finally {
          pendingPoll = null;
        }
        if (maybeSession) {
          if (canceled) {
            await options?.onCanceledSession?.(maybeSession);
            throw createCanceledError();
          }
          return maybeSession;
        }
      } catch (error) {
        if (canceled) throw createCanceledError();
        // A mobile browser cuts the page's network once it goes to the background (the user is approving in
        // Pubky Ring or Bitkit). The SDK gives up on the flow after a few failed relay requests, so wait until the
        // page is visible again and resume the flow on the same relay channel: an approval made meanwhile is
        // still there, and completes the sign-in.
        if (options?.resume && isTransientPollError(error) && ++resumes <= AUTH_POLL_MAX_RESUMES) {
          await waitUntilVisible(waiting.signal);
          if (canceled) throw createCanceledError();
          if (Date.now() - startedAt <= AUTH_RELAY_RETENTION_MS) {
            freeFlow();
            try {
              const resumed = await options.resume();
              if (canceled) {
                // cancel() freed the previous flow while this one was being resumed.
                try {
                  resumed.free();
                } catch {
                  // Ignore double-free or already-finalized WASM objects.
                }
                throw createCanceledError();
              }
              flow = resumed;
              freed = false;
              continue;
            } catch (resumeFailure) {
              if (canceled) throw createCanceledError();
              // The channel cannot be resumed: fall through to the dead-flow error below.
              resumeError = resumeFailure;
            }
          }
        }
        // From the caller's view, tryPollOnce is one-shot: one call, one outcome
        // (pubky SDK 0.8 — it doesn't loop or retry on our behalf). If it throws,
        // we treat the flow as dead and fail fast — showing "session expired" now
        // is better UX than letting the user wait minutes on a flow that may already be dead.
        throw Err.auth(AuthErrorCode.SESSION_EXPIRED, 'Auth flow polling failed', {
          service: ErrorService.Homeserver,
          operation: 'awaitApproval',
          context: {
            originalError: error instanceof Error ? error.message : String(error),
            resumeError: resumeError instanceof Error ? resumeError.message : undefined,
            statusCode: extractStatusCode(error),
          },
          cause: error,
        });
      }

      // A live SDK flow takes an approval off the relay as soon as it arrives and the next poll exchanges it. iOS
      // suspends a hidden page mid-exchange and WebKit aborts its IndexedDB and fetch work, losing the approval.
      // This poll found nothing queued and no ACK was sent, so freeing now leaves any approval on the relay for the
      // resumed flow. After an ACK the live flow keeps polling until the approval is queued.
      if (releasable && isPageHidden() && !options?.ackSent?.()) {
        freeFlow();
        continue;
      }
      await pause(pollIntervalMs);
    }
  })();

  return {
    awaitApproval: awaitApproval.finally(() => cancel()),
    cancel,
  };
};

/**
 * Bridges an owned path to the SDK's `Path` type. The published SDK typing is
 * `/pub/${string}` only, but the WASM runtime accepts any absolute session
 * path — the SDK's own capability docs use `/priv/foo.txt:r`, and `/priv/`
 * session reads/writes were verified against the live staging homeserver
 * (see docs/ecommerce/watchlist.md). This cast is the single, documented
 * point where the type-level lag is bridged.
 */
export const toSdkPath = (path: OwnedPath<string>): import('@synonymdev/pubky').Path =>
  path as import('@synonymdev/pubky').Path;

/**
 * Whether a session's normalized capability entries grant WRITE access to a
 * path. Entries look like `/pub/pubky.app/:rw`, `/priv/pubky.app/:rw`, or the
 * root `/:rw` a keypair/recovery-phrase sign-in yields; the segment after the
 * last `:` carries the abilities. A scope grants a path when the scope is the
 * path itself or a directory prefix of it.
 *
 * This is how the app detects, from session facts rather than by probing for
 * 403s, whether a legacy session (approved before the grant widened to
 * include `/priv/pubky.app/:rw`) can use private sync.
 */
export const capabilitiesGrantWrite = (capabilities: readonly string[], path: string): boolean => {
  return capabilities.some((entry) => {
    const separator = entry.lastIndexOf(':');
    if (separator <= 0) return false;
    const scope = entry.slice(0, separator);
    const abilities = entry.slice(separator + 1);
    if (!abilities.includes('w')) return false;
    if (scope === path) return true;
    const scopeAsDirectory = scope.endsWith('/') ? scope : `${scope}/`;
    return path.startsWith(scopeAsDirectory);
  });
};

/**
 * Resolves an owned session path from a URL.
 * Checks if the URL matches the current session's pubky and is a path the
 * session owns outright (its own /pub/* or /priv/* tree).
 *
 * @param url - The URL to resolve
 * @param session - The current session (or null if not authenticated)
 * @param ownedPathPrefixes - The owned path prefixes (e.g., ['/pub/', '/priv/'])
 * @returns Object with session and path if owned, null otherwise
 */
export const resolveOwnedSessionPath = ({
  url,
  session,
  ownedPathPrefixes,
}: TResolveOwnedSessionPathParams): TOwnedSessionPath | null => {
  if (!session) return null;

  const pathname = toPathname(url);
  if (!pathname || !ownedPathPrefixes.some((prefix) => pathname.startsWith(prefix))) return null;
  const path = pathname as TOwnedSessionPath['path'];

  if (url.startsWith('/')) return { session, path };

  const sessionPubky = session.info?.publicKey?.z32?.();
  if (!sessionPubky) return null;

  const urlPubky = extractPubkyZ32(url);
  if (!urlPubky || urlPubky !== sessionPubky) return null;

  return { session, path };
};

/** Byte ceiling for error message bodies read from non-OK homeserver responses (e.g. 401). */
const MAX_ERROR_BODY_BYTES = 16 * 1024;

/**
 * Checks if the response indicates a session expiration (401 Unauthorized).
 * If so, throws a SESSION_EXPIRED error with a bounded response message.
 *
 * @param response - The response to check
 * @param url - The URL that was requested
 * @throws {AppError} When response status is 401
 */
export const checkSessionExpiration = async ({
  response,
  url,
  signal,
}: TCheckSessionExpirationParams): Promise<void> => {
  if (response.status === HttpStatusCode.UNAUTHORIZED) {
    let errorMessage = 'Session expired';
    try {
      const bytes = await readResponseBytes(response, MAX_ERROR_BODY_BYTES, url, { reportTooLarge: false, signal });
      const text = new TextDecoder().decode(bytes);
      if (text) {
        errorMessage = text;
      }
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? error;
      // Oversized or unreadable 401 bodies are cancelled by readResponseBytes; fall back to default message.
    }
    throw Err.auth(AuthErrorCode.SESSION_EXPIRED, errorMessage, {
      service: ErrorService.Homeserver,
      operation: 'checkSessionExpiration',
      context: { endpoint: url, statusCode: HttpStatusCode.UNAUTHORIZED },
    });
  }
};

/**
 * Asserts that a response is OK, throwing an error if not.
 * Checks for session expiration and throws appropriate errors.
 *
 * @param response - The response to check
 * @param url - The URL that was requested
 * @param operation - The operation name for error context
 * @throws {AppError} When response is not OK
 */
export const assertOk = async ({ response, url, operation, signal }: TAssertOkParams): Promise<void> => {
  if (response.ok) return;
  await checkSessionExpiration({ response, url, signal });
  await response.body?.cancel().catch(() => undefined);
  throw httpResponseToError(response, ErrorService.Homeserver, operation, url);
};

/**
 * Gets a response from session storage with error handling and validation.
 * Attempts to get the response, handles errors, and asserts the response is OK.
 *
 * @param session - The session to get the response from
 * @param path - The path to get
 * @param url - The URL for error context
 * @returns The response from storage
 * @throws {HomeserverError} When response is not OK or storage.get fails
 */
export const getOwnedResponse = async ({ session, path, url, signal }: TGetOwnedResponseParams): Promise<Response> => {
  const response = await session.storage.get(toSdkPath(path)).catch((error) =>
    // Transforms the error into an AppError and re-throws to caller
    handleError({ error, additionalContext: { url, method: HttpMethod.GET } }),
  );
  if (signal?.aborted) {
    await response.body?.cancel().catch(() => undefined);
    throw signal.reason ?? new DOMException('Aborted', 'AbortError');
  }

  await assertOk({ response, url, operation: 'getOwnedResponse', signal });
  return response;
};

/**
 * Runs a GET that may find nothing: `null` when the homeserver answers 404,
 * whether the client throws it or returns it, before any error is created,
 * so a missing record is neither logged nor reported. Every other failure
 * is handled like any GET.
 */
export const getResponseOrNullWhenMissing = async (
  load: () => Promise<Response>,
  url: string,
  operation: string,
  signal?: AbortSignal,
): Promise<Response | null> => {
  const response = await load().catch((error: unknown) => {
    if (signal?.aborted) throw signal.reason ?? error;
    if (extractStatusCode(error) === HttpStatusCode.NOT_FOUND) return null;
    return handleError({ error, additionalContext: { url, method: HttpMethod.GET } });
  });
  if (response === null) return null;
  if (signal?.aborted) {
    await response.body?.cancel().catch(() => undefined);
    throw signal.reason ?? new DOMException('Aborted', 'AbortError');
  }
  if (response.status === HttpStatusCode.NOT_FOUND) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  await assertOk({ response, url, operation, signal });
  return response;
};

/**
 * Reads a response body, refusing more than `maxBytes`: a declared
 * `Content-Length` over the limit is refused before reading, and a stream is
 * cancelled as soon as it passes the limit or `signal` aborts, so an oversized
 * or stalled body is never held in memory. Without `maxBytes` the whole body is read.
 */
export const readResponseBytes = async (
  response: Response,
  maxBytes: number | undefined,
  url: string,
  { reportTooLarge = true, signal }: { reportTooLarge?: boolean; signal?: AbortSignal } = {},
): Promise<Uint8Array<ArrayBuffer>> => {
  if (signal?.aborted) {
    await response.body?.cancel().catch(() => undefined);
    throw signal.reason ?? new DOMException('Aborted', 'AbortError');
  }
  const tooLarge = () =>
    reportTooLarge
      ? Err.client(ClientErrorCode.PAYLOAD_TOO_LARGE, 'The homeserver returned more bytes than expected.', {
          service: ErrorService.Homeserver,
          operation: 'readResponseBytes',
          context: { endpoint: url, maxBytes },
        })
      : new AppError({
          category: ErrorCategory.Client,
          code: ClientErrorCode.PAYLOAD_TOO_LARGE,
          message: 'The homeserver returned more bytes than expected.',
          service: ErrorService.Homeserver,
          operation: 'readResponseBytes',
          context: { endpoint: url, maxBytes },
        });
  if (maxBytes !== undefined) {
    const declared = Number(response.headers.get('content-length') ?? Number.NaN);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw tooLarge();
    }
  }
  if (!response.body) {
    const bytes =
      typeof response.arrayBuffer === 'function'
        ? new Uint8Array(await response.arrayBuffer())
        : new TextEncoder().encode(await response.text());
    if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
    if (maxBytes !== undefined && bytes.byteLength > maxBytes) throw tooLarge();
    return bytes;
  }
  if (maxBytes === undefined && !signal) {
    return new Uint8Array(await response.arrayBuffer());
  }
  const reader = response.body.getReader();
  const onAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
      if (done) break;
      total += value.byteLength;
      if (maxBytes !== undefined && total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw tooLarge();
      }
      chunks.push(value);
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
};

/**
 * Reads a bounded response body and parses JSON, returning `undefined` for
 * empty or non-JSON payloads and throwing `PAYLOAD_TOO_LARGE` over `maxBytes`.
 */
export const parseBoundedResponseOrUndefined = async <T>({
  response,
  maxBytes,
  url,
  reportTooLarge = true,
  signal,
}: {
  response: Response;
  maxBytes?: number;
  url: string;
  reportTooLarge?: boolean;
  signal?: AbortSignal;
}): Promise<T | undefined> => {
  const bytes = await readResponseBytes(response, maxBytes, url, { reportTooLarge, signal });
  const text = new TextDecoder().decode(bytes);
  if (!text.trim()) return undefined;
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
};
