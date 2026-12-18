// Type-only imports are erased at compile time; the WASM module itself is only ever
// loaded through the dynamic import in loadLocksSdk(), never at module scope, so this
// file stays safe to pull into server-rendered module graphs.
import { z } from 'zod';
import { withBasePath } from '@/config/base-path';
import { getLocksUrl, getPaykitSetupCreatorParam, getPaykitSetupUrl } from '@/config/commerce';
import { LOCKS_SUBMIT_REFUSAL_CODES, type LocksSubmitRefusalCode } from '@/libs/commerce/locks-submit-refusal';
import { isAppError } from '@/libs/error/error';
import { ServerErrorCode, ValidationErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import { httpResponseToError, safeFetch } from '@/libs/error/error.http';
import { ErrorService } from '@/libs/error/error.types';
import { parseResponseOrThrow } from '@/libs/http/response.utils';

type LocksSdkModule = typeof import('@synonymdev/locks-sdk');

/*
 * TRANSPORT DECISION — SDK vs raw HTTP (see docs/ecommerce/locks-sdk-provenance.md):
 *
 * The Locks browser SDK (`@synonymdev/locks-sdk`, npm) is used for what it can do
 * from ANY deployment: canonical identifier generation (`BundleId.generate()`), pure
 * WASM with no network. Every network route in this service deliberately stays on the
 * Lock Server's documented HTTP contract at the explicitly configured `getLocksUrl()`:
 *
 * 1. The SDK offers NO configured-endpoint mode. Its clients (`Locks.forServer` /
 *    `forCreator` / `forContentLock`) accept only pubkys and resolve the Lock Server's
 *    HTTP endpoint through pkarr (`LocksOptions` configures relays, nothing else).
 *    This app's `locks-paykit` activation is fail-closed on an EXPLICIT
 *    `PUBKY_RUNTIME_LOCKS_URL`; routing payments to whatever endpoint a pkarr record
 *    names would bypass that operator decision.
 * 2. The SDK additionally requires browser-usable domain endpoints in the resolved
 *    records. The composed regtest environment — the only place real payments are
 *    live-verified (`npm run test:marketplace:locks`) — publishes compose-internal
 *    endpoints, so the SDK's viewer surface cannot reach it and the live proof would
 *    be lost.
 * 3. The frontend-session exchange has a third, independent reason: the SDK's
 *    `exchangeFrontendSessionCode` returns an opaque `Session` handle and never
 *    exposes the raw `session_token`/`creator` pair the seller-connect flow consumes.
 *
 * The HTTP surface used here (proof-bundle submission, lifecycle lookups, credential
 * issuance, guarded proxy reads, frontend sessions) is live-verified against the
 * pinned Lock Server revision by `npm run test:marketplace:locks`, which bounds the
 * drift risk the SDK would otherwise eliminate.
 */

const lifecycleSchema = z.object({
  creator: z.string().min(1),
  bundle_id: z.string().min(1).max(128),
  status: z.enum(['pending', 'in_progress', 'completed', 'failed', 'expired']),
  submitted_at: z.string(),
  started_at: z.string().nullable(),
  completed_at: z.string().nullable(),
  failure_message: z.string().nullable(),
  // Lock Servers with durable invoice admission (pubky/locks#72) add these;
  // older ones omit them, so both stay optional.
  status_message: z.string().nullable().optional(),
  admission_deadline_at: z.string().nullable().optional(),
  terminal_reason: z.string().nullable().optional(),
  // Lock Servers from v0.1.1-rc2 echo the proof bundle's `client_reference` with
  // the lock terms the task verifies (pubky/locks#52); older ones omit it.
  client_binding: z
    .object({
      client_reference: z.string(),
      pubky_lock_resource: z.string(),
      criterion_ids: z.array(z.string()),
    })
    .nullish(),
});

const accessCredentialSchema = z.object({
  credential: z.string().min(1),
  expires_at: z.string(),
});

const frontendSessionSchema = z.object({
  session_token: z.string().min(1),
  creator: z.string().min(1),
});

export type LocksVerificationLifecycle = z.infer<typeof lifecycleSchema>;

const MAX_CLIENT_REFERENCE_BYTES = 64;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/u;

/**
 * The Lock Server accepts a `client_reference` of 1 to 64 UTF-8 bytes without
 * control characters and stores it verbatim (pubky/locks#52).
 */
export function isValidLocksClientReference(value: string): boolean {
  return (
    value.length > 0 &&
    new TextEncoder().encode(value).length <= MAX_CLIENT_REFERENCE_BYTES &&
    !CONTROL_CHARACTERS.test(value)
  );
}

/**
 * Whether the task carries `clientReference`. The transaction service confirms
 * a completed task only when its echoed binding equals the reference it minted
 * for the payment, so a task without it can never pay the order. A Lock Server
 * older than v0.1.1-rc2 echoes no binding at all.
 */
export function locksTaskCarriesClientReference(task: LocksVerificationLifecycle, clientReference: string): boolean {
  return task.client_binding?.client_reference === clientReference;
}
export type LocksAccessCredential = z.infer<typeof accessCredentialSchema>;

/**
 * A Lock Server creator frontend session, exchanged from the one-time `code`
 * the hosted legacy-connect flow posts back. The token is creator bearer
 * material: never persist or log it.
 */
export type LocksFrontendSession = z.infer<typeof frontendSessionSchema>;

let sdkModulePromise: Promise<LocksSdkModule> | null = null;

/**
 * Loads and initializes the Locks SDK WASM module exactly once. The dynamic
 * import keeps the ~1.3 MB WASM binary out of every server-rendered and initial-client
 * module graph; it is only fetched when a Locks operation actually runs in the browser.
 */
async function loadLocksSdk(): Promise<LocksSdkModule> {
  sdkModulePromise ??= (async () => {
    const sdk = await import('@synonymdev/locks-sdk');
    await sdk.default();
    return sdk;
  })();
  try {
    return await sdkModulePromise;
  } catch (error) {
    // A failed WASM fetch/instantiation must stay retryable on the next call.
    sdkModulePromise = null;
    throw error;
  }
}

function toLocksError(error: unknown, operation: string): unknown {
  if (isAppError(error)) return error;
  const message = error instanceof Error ? error.message : String(error);
  return Err.server(ServerErrorCode.UNKNOWN_ERROR, 'Locks SDK call failed.', {
    service: ErrorService.Locks,
    operation,
    cause: error,
    context: { message },
  });
}

export class LocksGatewayService {
  private constructor() {}

  /**
   * Generates a canonical Locks bundle id through the SDK. Bundle ids are
   * Crockford base32 identifiers validated by the Lock Server; callers must never
   * mint their own (upstream guidance: no hand-written substitutes for Locks
   * canonicalization or identifiers).
   */
  static async generateBundleId(): Promise<string> {
    try {
      const sdk = await loadLocksSdk();
      return sdk.BundleId.generate().toString();
    } catch (error) {
      throw toLocksError(error, 'generateBundleId');
    }
  }

  /**
   * Submits the Paykit proof bundle for one payment. `clientReference` is the
   * value the transaction service minted for that payment in
   * `payment.prepare_locks`; the Lock Server stores it with the task and echoes
   * it, so the service can confirm only the task submitted for that payment.
   * A Lock Server older than v0.1.1-rc2 refuses the unknown field outright
   * (`deny_unknown_fields`, 400 `invalid_request`), so no task or payment
   * request exists. Should a server accept the field without binding it, this
   * fails when the answer does not echo the reference, and the buyer must not
   * pay a request the service will refuse to confirm.
   */
  private static requireLocksUrl(operation: string): string {
    const locksUrl = getLocksUrl();
    if (!locksUrl) {
      throw Err.server(
        ServerErrorCode.SERVICE_UNAVAILABLE,
        'Locks payment server is not configured in this deployment.',
        {
          service: ErrorService.Locks,
          operation,
        },
      );
    }
    return locksUrl;
  }

  static async submitPaykitProof({
    creatorPubky,
    readerPubky,
    bundleId,
    lockResource,
    criterionId,
    clientReference,
  }: {
    creatorPubky: string;
    readerPubky: string;
    bundleId: string;
    lockResource: string;
    criterionId: string;
    clientReference: string;
  }): Promise<LocksVerificationLifecycle> {
    if (!isValidLocksClientReference(clientReference)) {
      throw Err.validation(
        ValidationErrorCode.INVALID_INPUT,
        'The payment reference is not valid for the Lock Server.',
        {
          service: ErrorService.Locks,
          operation: 'submitPaykitProof',
          context: { clientReferenceValid: false },
        },
      );
    }
    if (!lockResource.startsWith(`pubky://${creatorPubky}/`)) {
      throw Err.validation(ValidationErrorCode.INVALID_INPUT, 'Locks resource owner does not match the creator.', {
        service: ErrorService.Locks,
        operation: 'submitPaykitProof',
        context: { ownerMatches: false },
      });
    }
    const url = `${this.requireLocksUrl('submitPaykitProof')}/proof-bundles`;
    const lifecycle = await this.postLifecycle(url, {
      submitted_proof_bundle: {
        version: 1,
        bundle_id: bundleId,
        pubky_lock_resource: toLocksResource(lockResource),
        reader_public_key: withPubkyPrefix(readerPubky),
        client_reference: clientReference,
        proofs: [
          {
            criterion_id: criterionId,
            verifier_type: 'paykit-payment',
            payload: {},
          },
        ],
      },
    });
    if (!locksTaskCarriesClientReference(lifecycle, clientReference)) {
      throw Err.server(ServerErrorCode.INVALID_RESPONSE, 'The Lock Server did not bind the payment reference.', {
        service: ErrorService.Locks,
        operation: 'submitPaykitProof',
        context: { clientBindingEchoed: lifecycle.client_binding != null },
      });
    }
    return lifecycle;
  }

  static async lookupVerification(creatorPubky: string, bundleId: string): Promise<LocksVerificationLifecycle> {
    const url = `${this.requireLocksUrl('lookupVerification')}/verification-task-lookups`;
    return await this.postLifecycle(url, {
      creator: withPubkyPrefix(creatorPubky),
      bundle_id: bundleId,
    });
  }

  /**
   * {@link lookupVerification}, but `null` when the Lock Server holds no task
   * for the handle (`404 verification_task_not_found`): the submit never
   * reached it, so the same bundle id can be submitted without a second task.
   */
  static async findVerification(creatorPubky: string, bundleId: string): Promise<LocksVerificationLifecycle | null> {
    const url = `${this.requireLocksUrl('findVerification')}/verification-task-lookups`;
    return await this.postLifecycle(
      url,
      { creator: withPubkyPrefix(creatorPubky), bundle_id: bundleId },
      { notFoundAsNull: true },
    );
  }

  static async issueAccessCredential(creatorPubky: string, bundleId: string): Promise<LocksAccessCredential> {
    const url = `${this.requireLocksUrl('issueAccessCredential')}/access-credentials`;
    const response = await safeFetch(
      url,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ creator: withPubkyPrefix(creatorPubky), bundle_id: bundleId }),
      },
      ErrorService.Locks,
      'issueAccessCredential',
    );
    if (!response.ok) throw httpResponseToError(response, ErrorService.Locks, 'issueAccessCredential', url);
    // Access credentials are bearer material — no body excerpt on parse failure.
    const raw = await parseResponseOrThrow<unknown>(response, ErrorService.Locks, 'issueAccessCredential', url);
    const parsed = accessCredentialSchema.safeParse(raw);
    if (!parsed.success) {
      throw Err.server(ServerErrorCode.INVALID_RESPONSE, 'Locks returned an invalid access credential response.', {
        service: ErrorService.Locks,
        operation: 'issueAccessCredential',
        context: { statusCode: response.status },
      });
    }
    return parsed.data;
  }

  static async fetchGuardedContent(relativePath: string, credential: string): Promise<Blob> {
    const safePath = relativePath
      .split('/')
      .filter(Boolean)
      .map((segment) => encodeURIComponent(segment))
      .join('/');
    const url = `${this.requireLocksUrl('fetchGuardedContent')}/priv-resources/content/${safePath}`;
    const response = await safeFetch(
      url,
      { method: 'GET', headers: { authorization: `Bearer ${credential}` } },
      ErrorService.Locks,
      'fetchGuardedContent',
    );
    if (!response.ok) throw httpResponseToError(response, ErrorService.Locks, 'fetchGuardedContent', url);
    return await response.blob();
  }

  /**
   * Exchanges the hosted legacy-connect completion (`code` + the caller's own
   * `state`, delivered to `return_to`) for a creator frontend session. This is
   * the client's proof that the Lock Server actually holds creator authority
   * for the seller. The Shop's seller setup no longer asks for it; the live
   * Locks payment suite (`npm run test:marketplace:locks`) uses it to connect
   * its seller.
   */
  static async createFrontendSession(code: string, state: string): Promise<LocksFrontendSession> {
    const url = `${this.requireLocksUrl('createFrontendSession')}/frontend-sessions`;
    const response = await safeFetch(
      url,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code, state }),
      },
      ErrorService.Locks,
      'createFrontendSession',
    );
    if (!response.ok) throw httpResponseToError(response, ErrorService.Locks, 'createFrontendSession', url);
    // Frontend session_token is creator bearer material — no body excerpt.
    const raw = await parseResponseOrThrow<unknown>(response, ErrorService.Locks, 'createFrontendSession', url);
    const parsed = frontendSessionSchema.safeParse(raw);
    if (!parsed.success) {
      throw Err.server(ServerErrorCode.INVALID_RESPONSE, 'Locks returned an invalid frontend session response.', {
        service: ErrorService.Locks,
        operation: 'createFrontendSession',
        context: { statusCode: response.status },
      });
    }
    return parsed.data;
  }

  static buildPaykitSetupUrl(returnTo: string, state: string, creator: string): string {
    const url = new URL(getPaykitSetupUrl());
    url.searchParams.set('return_to', returnTo);
    url.searchParams.set('state', state);
    if (getPaykitSetupCreatorParam()) url.searchParams.set('creator', creator);
    return url.toString();
  }

  /**
   * Upstream paykit-server reconnect URL (`GET /setup/reconnect`). Without
   * `asset` it also asks Bitkit for a Bitcoin account, so the approval moves
   * Bitcoin receiving to a new account and cancels unaccepted requests on the
   * old one (paykit-server#106). `asset: 'USDT'` asks for the USDT address
   * alone and keeps the Bitcoin account (paykit-server#111). Unlike
   * `/setup` (which rejects `creator`), reconnect requires it, so it is always
   * sent regardless of `paykitSetupCreatorParam`. The configured
   * `paykitSetupUrl` is the full setup URL (it already ends in `/setup`), so
   * the route is built from its origin as exactly `/setup/reconnect`.
   * Paykit parses `creator` only in its canonical `pubky<z32>` form and
   * answers 400 invalid_request to the bare z32 id the Shop holds. The
   * controller passes only a validated bare 52-character id, so the prefix is
   * added unconditionally, as the service's `pubky_app_key` does.
   */
  static buildPaykitReconnectUrl(returnTo: string, state: string, creator: string, asset?: 'USDT'): string {
    const url = new URL('/setup/reconnect', new URL(getPaykitSetupUrl()).origin);
    url.searchParams.set('creator', `pubky${creator}`);
    url.searchParams.set('return_to', returnTo);
    url.searchParams.set('state', state);
    if (asset) url.searchParams.set('asset', asset);
    return url.toString();
  }

  /**
   * Whether the Paykit Server already holds this creator, read through the Shop's own `/api/paykit-creator`
   * (the Paykit Server sends no CORS headers, so a browser cannot ask it). Throws when the answer is
   * unavailable (a 429 or 503 included): that says nothing about the creator.
   */
  static async isPaykitCreatorHeld(creator: string): Promise<boolean> {
    const operation = 'LocksGatewayService.isPaykitCreatorHeld';
    // Errors carry the query-free route, so a failed lookup never logs the creator it asked about.
    const endpoint = withBasePath('/api/paykit-creator');
    const url = `${endpoint}?${new URLSearchParams({ creator: `pubky${creator}` })}`;
    const response = await safeFetch(
      url,
      { method: 'GET', credentials: 'omit', cache: 'no-store' },
      ErrorService.Paykit,
      operation,
      endpoint,
    );
    if (!response.ok) throw httpResponseToError(response, ErrorService.Paykit, operation, endpoint);
    const body = z
      .object({ held: z.boolean() })
      .safeParse(await parseResponseOrThrow<unknown>(response, ErrorService.Paykit, operation, endpoint));
    if (!body.success) {
      throw Err.server(ServerErrorCode.INVALID_RESPONSE, 'Paykit creator-held response is invalid', {
        service: ErrorService.Paykit,
        operation,
        context: { endpoint, statusCode: response.status },
      });
    }
    return body.data.held;
  }

  private static async postLifecycle(url: string, body: Record<string, unknown>): Promise<LocksVerificationLifecycle>;
  private static async postLifecycle(
    url: string,
    body: Record<string, unknown>,
    options: { notFoundAsNull: true },
  ): Promise<LocksVerificationLifecycle | null>;
  private static async postLifecycle(
    url: string,
    body: Record<string, unknown>,
    options?: { notFoundAsNull: true },
  ): Promise<LocksVerificationLifecycle | null> {
    const response = await safeFetch(
      url,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
      ErrorService.Locks,
      'postLifecycle',
    );
    if (options?.notFoundAsNull && response.status === 404) return null;
    if (!response.ok) {
      const locksCode = await readLocksRefusalCode(response);
      throw httpResponseToError(
        response,
        ErrorService.Locks,
        'postLifecycle',
        url,
        locksCode ? { locksCode } : undefined,
      );
    }
    const raw = await parseResponseOrThrow<unknown>(response, ErrorService.Locks, 'postLifecycle', url);
    const parsed = lifecycleSchema.safeParse(raw);
    if (!parsed.success) {
      throw Err.server(ServerErrorCode.INVALID_RESPONSE, 'Locks returned an invalid lifecycle response.', {
        service: ErrorService.Locks,
        operation: 'postLifecycle',
        context: { statusCode: response.status },
      });
    }
    return parsed.data;
  }
}

/**
 * The Lock Server's stable error code from a refused submit or lookup, kept
 * only when it is one the Shop has buyer copy for. The server's message and
 * any other body text are discarded.
 */
async function readLocksRefusalCode(response: Response): Promise<LocksSubmitRefusalCode | undefined> {
  try {
    const body: unknown = await response.json();
    const code = (body as { error?: { code?: unknown } } | null)?.error?.code;
    return LOCKS_SUBMIT_REFUSAL_CODES.find((known) => known === code);
  } catch {
    return undefined;
  }
}

// `p`, `u`, `b`, `k` and `y` are z-base-32 characters, so a bare 52-character
// id can itself start with `pubky`; only the 57-character form is prefixed.
const PREFIXED_PUBKY_LENGTH = 'pubky'.length + 52;

function withPubkyPrefix(pubky: string): string {
  return pubky.length === PREFIXED_PUBKY_LENGTH && pubky.startsWith('pubky') ? pubky : `pubky${pubky}`;
}

function toLocksResource(resource: string): string {
  return resource.startsWith('pubky://') ? `pubky${resource.slice('pubky://'.length)}` : resource;
}
