import type { PublicKey, Session } from '@synonymdev/pubky';
import type { TKeypairParams } from '@/application/auth/auth.types';
import { HttpMethod } from '@/libs/http/http.types';

export type FetchOptions = {
  method?: HttpMethod;
  body?: string | Uint8Array;
};

export type THomeserverSignUpParams = TKeypairParams & {
  signupToken: string;
};

export type THomeserverPublicKeyParams = {
  publicKey: PublicKey;
};

export type THomeserverSessionResult = {
  session: Session;
};

export type TGenerateAuthUrlResult = {
  authorizationUrl: string;
  awaitApproval: Promise<Session>;
  cancelAuthFlow: () => void;
};

export type TGrantAuthUrlOptions = {
  /** Ask for scoped encryption keys. Omitted: the deploy default for {@link TGrantAuthUrlOptions.signer}. */
  withPrivKeys?: boolean;
  /** The Pubky Passport sign-in, whose scoped-key default has its own runtime switch. */
  signer?: 'passport';
};

export type THomeserverRestoreSessionParams = {
  sessionExport: string;
};

export type CancelableAuthApproval = {
  awaitApproval: Promise<Session>;
  cancel: () => void;
};

/**
 * Type alias for pub path pattern.
 * Represents paths that start with '/pub/' followed by any string.
 *
 * @example
 * ```typescript
 * const validPath: PubPath<string> = '/pub/user/profile';
 * const validPath2: PubPath<string> = '/pub/pubky.app/:rw';
 * ```
 */
export type PubPath<T extends string = string> = `/pub/${T}`;

/**
 * Type alias for private path pattern.
 * Represents paths that start with '/priv/' — the homeserver's authenticated
 * private storage (only the owner's sessions can read, list, or write).
 */
export type PrivPath<T extends string = string> = `/priv/${T}`;

/**
 * A path the current session owns outright: its own `/pub/` or `/priv/` tree.
 */
export type OwnedPath<T extends string = string> = PubPath<T> | PrivPath<T>;

export type THomeserverFetchParams = {
  url: string;
  options?: FetchOptions;
  /** The URL recorded in error context and logs; defaults to `url`. */
  logUrl?: string;
};

export type THomeserverRequestParams = {
  method: HttpMethod;
  url: string;
  bodyJson?: Record<string, unknown>;
  /** The URL recorded in error context and logs; defaults to `url`. Unpublished paths pass a redacted form. */
  logUrl?: string;
  /** A PUT or DELETE makes one attempt and never sleeps; the caller backs off outside its lock. */
  singleAttempt?: boolean;
  /** For GET requests, refuse a body larger than this before parsing JSON. */
  maxBytes?: number;
};

export type THomeserverGetJsonIfFoundParams = {
  url: string;
  /** Refuse a body larger than this before parsing it. Returns `{ found: false, tooLarge: true }` unless `rejectTooLarge` is set. */
  maxBytes?: number;
  /** Throw `PAYLOAD_TOO_LARGE` instead of returning `{ found: false, tooLarge: true }` when a record exceeds `maxBytes`. */
  rejectTooLarge?: boolean;
  /** The URL recorded in error context and logs; defaults to `url`. Unpublished paths pass a redacted form. */
  logUrl?: string;
  /**
   * Treat a failure to reach the resource (unresolvable owner, network, 5xx)
   * as `{ found: false, unreachable: true }` with a warning instead of an
   * error. For probes of other users' public records, where absence and
   * unreachability both mean "not now".
   */
  tolerateUnreachable?: boolean;
  /**
   * Read through public storage even when the path is the signed-in user's
   * own: `/pub/` is public, so a check that only reads does not need the
   * session, which may have been removed from the browser (#353).
   */
  publicRead?: boolean;
};

/** A GET that may find nothing: `json` is the parsed body, `undefined` for an empty or non-JSON one. */
export type THomeserverJsonIfFound<T> =
  | { found: false; unreachable?: boolean; tooLarge?: boolean }
  | { found: true; json: T | undefined };

export type TPutBlobParams = {
  /** Apply the small-record IO deadline to SDK writes of structured social data. */
  bounded?: boolean;
  url: string;
  blob: Uint8Array;
  /** The URL recorded in error context and logs; defaults to `url`. Unpublished paths pass a redacted form. */
  logUrl?: string;
};

export type TGetBlobParams = {
  url: string;
  /** The URL recorded in error context and logs; defaults to `url`. Unpublished paths pass a redacted form. */
  logUrl?: string;
  /** The most bytes to read; a larger body is refused before it is held in memory. */
  maxBytes?: number;
  /** Optional signal used to cancel the response stream if the caller times out. */
  signal?: AbortSignal;
};

export type THomeserverListParams = {
  baseDirectory: string;
  cursor?: string;
  reverse?: boolean;
  limit?: number;
  /** List direct children only instead of walking subdirectories. Defaults to `false`. */
  shallow?: boolean;
  /** Logged and put in error context instead of `baseDirectory`. */
  logUrl?: string;
};

export type THomeserverListAllParams = Pick<THomeserverListParams, 'baseDirectory'>;

export type THomeserverUserEvent = {
  cursor: string;
  eventType: string;
};

/** A user event with the resource it touched: `owner` (z32) and absolute `path`. */
export type THomeserverResourceEvent = THomeserverUserEvent & {
  owner: string;
  path: string;
};

/** Credentials the inbox service accepts: the grant JWS plus a client-signed custom proof. */
export type THomeserverInboxCredentials = {
  grant: string;
  pop: string;
};

// Utility function parameter types
export type TResolveOwnedSessionPathParams = {
  url: string;
  session: Session | null;
  ownedPathPrefixes: readonly string[];
};

export type TOwnedSessionPath = {
  session: Session;
  path: OwnedPath<string>;
};

export type TCheckSessionExpirationParams = {
  response: Response;
  url: string;
  signal?: AbortSignal;
};

export type TAssertOkParams = {
  response: Response;
  url: string;
  operation: string;
  signal?: AbortSignal;
};

export type TGetOwnedResponseParams = {
  session: Session;
  path: OwnedPath<string>;
  url: string;
  signal?: AbortSignal;
};

// Error utility function parameter types
export type TThrowSessionExpiredErrorParams = {
  errorMessage: string;
  additionalContext: Record<string, unknown>;
};

export type TThrowInvalidInputErrorParams = {
  errorMessage: string;
  additionalContext: Record<string, unknown>;
};

export type TThrowPkarrLookupErrorParams = {
  errorMessage: string;
  additionalContext: Record<string, unknown>;
};

export type TThrowHomeserverErrorParams = {
  statusCode: number;
  errorMessage: string;
  additionalContext: Record<string, unknown>;
};

export type THandleTypedErrorParams = {
  errorMessage: string;
  errorName: string | undefined;
  statusCode: number;
  additionalContext: Record<string, unknown>;
};

export type THandleErrorParams = {
  error: unknown;
  additionalContext?: Record<string, unknown>;
  statusCode?: number;
  alwaysUseHomeserverError?: boolean;
};
