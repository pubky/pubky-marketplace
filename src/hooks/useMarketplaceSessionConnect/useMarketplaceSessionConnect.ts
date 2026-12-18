'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AUTH_EPOCH_KEY, readAuthEpoch } from '@/controllers/auth/auth-epoch';
import { captureAuthScope } from '@/controllers/auth/auth-scope';
import { CommerceController } from '@/controllers/commerce/commerce';
import { readGrantSigner } from '@/hooks/useGrantSigner/useGrantSigner';
import {
  marketplaceApprovalSigner,
  marketplaceSignerChoice,
} from '@/hooks/useMarketplaceApprovalSigner/useMarketplaceApprovalSigner';
import { HOST_IDENTITY_STORAGE_KEY, readHostIdentity } from '@/libs/auth/host-identity';
import {
  MARKETPLACE_FAILURE_MESSAGES,
  marketplaceBootstrapFailureMessage,
  marketplaceFailureMessage,
} from '@/libs/commerce/failure-messages';
import { isAppError } from '@/libs/error/error';
import { ServerErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import { ErrorCategory, ErrorService } from '@/libs/error/error.types';
import { Logger } from '@/libs/logger/logger';
import { toSignerDeepLink } from '@/libs/navigation/bitkit-ios-url';
import { navigateTop } from '@/libs/navigation/navigate-top';
import {
  isPassportAttemptError,
  PassportAttemptError,
  type PassportAttemptFailure,
  startPassportAttempt,
} from '@/libs/passport/passport-popup';
import {
  getMarketplaceGrantFlowEnabled,
  getMarketplaceGrantSessionEnabled,
  getPassportOrigin,
  getPassportSignInEnabled,
} from '@/libs/runtime-config/runtime-config';
import { HOST_CLEANUP_EPOCH_STORAGE_KEY, readAppliedHostCleanupEpoch } from '@/libs/shop-session/cleanup';
import { copyToClipboard } from '@/libs/utils/utils';
import { beginMarketplaceBootstrapFlow } from '@/services/marketplace/marketplace-bootstrap-client';
import { beginMarketplaceGrantFlow, type MarketplaceGrantFlow } from '@/services/marketplace/marketplace-grant-client';
import { MarketplaceSessionService } from '@/services/marketplace/marketplace-session';
import { readPersistedAuthIdentity, readPersistedGrantSessionRecordId } from '@/stores/auth/auth.persisted';
import { useAuthStore } from '@/stores/auth/auth.store';
import { AUTH_PERSIST_KEY } from '@/stores/persistedKeys';
import type {
  MarketplaceSessionConnectStatus,
  UseMarketplaceSessionConnectOptions,
  UseMarketplaceSessionConnectReturn,
} from './useMarketplaceSessionConnect.types';

/** Cross-tab fence for interactive marketplace approvals sharing the browser's single flow cookie. */
export const MARKETPLACE_APPROVAL_FENCE_KEY = MarketplaceSessionService.APPROVAL_FENCE_STORAGE_KEY;
const APPROVAL_BEGIN_LOCK_NAME = 'pubky-marketplace-approval-begin';

/**
 * Serializes cross-tab flow creation and remote cancellation around the
 * browser's shared `__Host-shop-marketplace-grant` flow cookie so a losing
 * tab's late `Set-Cookie` cannot overwrite the winning tab's cookie.
 */
async function withApprovalBeginLock<T>(run: () => Promise<T>): Promise<T> {
  const locks = typeof globalThis.navigator !== 'undefined' ? globalThis.navigator.locks : undefined;
  if (!locks || typeof locks.request !== 'function') {
    return await run();
  }
  let entered = false;
  try {
    return await locks.request(APPROVAL_BEGIN_LOCK_NAME, async () => {
      entered = true;
      return await run();
    });
  } catch (error) {
    if (!entered) return await run();
    throw error;
  }
}

function readHostBoundarySafe(): { identity: string | null; cleanupEpoch: string | null } {
  let identity: string | null = null;
  let cleanupEpoch: string | null = null;
  try {
    identity = readHostIdentity();
  } catch {
    identity = null;
  }
  try {
    cleanupEpoch = readAppliedHostCleanupEpoch();
  } catch {
    cleanupEpoch = null;
  }
  return { identity, cleanupEpoch };
}

type ApprovalFenceRecord = {
  token: string;
  pubky: string;
  authEpoch: number;
};

function createApprovalFenceToken(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function readApprovalFence(): ApprovalFenceRecord | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(MARKETPLACE_APPROVAL_FENCE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const { token, pubky, authEpoch } = parsed as Partial<ApprovalFenceRecord>;
    if (
      typeof token !== 'string' ||
      token.length === 0 ||
      typeof pubky !== 'string' ||
      pubky.length === 0 ||
      typeof authEpoch !== 'number' ||
      !Number.isSafeInteger(authEpoch) ||
      authEpoch < 0
    ) {
      return null;
    }
    return { token, pubky, authEpoch };
  } catch {
    return null;
  }
}

function writeApprovalFence(record: ApprovalFenceRecord): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.localStorage.setItem(MARKETPLACE_APPROVAL_FENCE_KEY, JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

function clearApprovalFenceIfOwned(token: string | null): void {
  if (!token || typeof window === 'undefined') return;
  try {
    if (readApprovalFence()?.token === token) {
      window.localStorage.removeItem(MARKETPLACE_APPROVAL_FENCE_KEY);
    }
  } catch {
    // Storage unavailable; nothing to clear.
  }
}

/** The signed-in grant supplies only the bootstrap proof, never a homeserver cookie. */
function signedInPubky(): string | null {
  const session = useAuthStore.getState().session;
  if (!session?.grant) return null;
  return session.info.publicKey.z32();
}

/** Copy for a Passport purchase approval that ended without a result. Null returns to idle silently. */
export const PASSPORT_GRANT_FAILURE_COPY: Record<PassportAttemptFailure, string | null> = {
  blocked: 'Your browser blocked the Pubky Passport window. Allow pop-ups for this site and try again.',
  busy: 'A Pubky Passport window is already open. Finish or close it, then try again.',
  cancelled: null,
  closed: null,
  failed: 'Pubky Passport could not approve the request. Try again.',
  timeout: null,
};

export function useMarketplaceSessionConnect(
  options: UseMarketplaceSessionConnectOptions = {},
): UseMarketplaceSessionConnectReturn {
  const authSession = useAuthStore((state) => state.session);
  const [status, setStatus] = useState<MarketplaceSessionConnectStatus>('idle');
  const [authorizationUrl, setAuthorizationUrl] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isOpeningRing, setIsOpeningRing] = useState(false);
  // First-paint copy must match the flow `start()` will pick: grant reconnect
  // only when a marketplace bearer already exists.
  const [requestsGrantReconnect, setRequestsGrantReconnect] = useState(
    () => getMarketplaceGrantFlowEnabled() && Boolean(MarketplaceSessionService.getActiveSession()),
  );
  const [requestsGrantBootstrap, setRequestsGrantBootstrap] = useState(
    () => getMarketplaceGrantFlowEnabled() && signedInPubky() !== null && !MarketplaceSessionService.getActiveSession(),
  );
  // A Passport approval opens a popup, which needs a click: `start()` only
  // arms it and `startPassport()` runs it.
  const preferredSigner = options.signer ?? marketplaceSignerChoice(readGrantSigner(useAuthStore.getState()));
  const selectedSigner = preferredSigner === 'passport' && !getPassportSignInEnabled() ? null : preferredSigner;
  const requiresSignIn = !authSession?.grant;
  const requestsPassport =
    getMarketplaceGrantFlowEnabled() && selectedSigner === 'passport' && getPassportSignInEnabled();
  const approvalSigner = marketplaceApprovalSigner(selectedSigner);
  const requiresSignerChoice = selectedSigner === null;
  /** The Passport approval `start()` prepared, waiting for the user's click. */
  const passportRunRef = useRef<(() => void) | null>(null);
  const activePassportAbortRef = useRef<AbortController | null>(null);
  const activeGrantFlowRef = useRef<MarketplaceGrantFlow | null>(null);
  const activeApprovalFenceTokenRef = useRef<string | null>(null);
  const activeFenceGuardRef = useRef<{
    isCurrent: () => boolean;
    isSupersededByOtherTab: () => boolean;
    suppressRemoteCancel?: () => void;
  } | null>(null);
  const generationRef = useRef(0);
  // Every approval shares one flow cookie per browser, and a cancel response clears it. A flow is
  // created only after the previous one's creation and cancel have settled, or it loses its binding.
  const flowCookieChainRef = useRef<Promise<void>>(Promise.resolve());
  const onConnectedRef = useRef(options.onConnected);
  const visibilityHandlerRef = useRef<(() => void) | null>(null);

  // Keep the latest callback without making `start` depend on its identity.
  useEffect(() => {
    onConnectedRef.current = options.onConnected;
  });

  const removeVisibilityHandler = useCallback(() => {
    if (visibilityHandlerRef.current) {
      document.removeEventListener('visibilitychange', visibilityHandlerRef.current);
      visibilityHandlerRef.current = null;
    }
  }, []);

  const detachActiveFlow = useCallback((options?: { remoteCancel?: boolean }) => {
    generationRef.current += 1;
    passportRunRef.current = null;
    const activeGuard = activeFenceGuardRef.current;
    activeFenceGuardRef.current = null;
    if (options?.remoteCancel === false) {
      activeGuard?.suppressRemoteCancel?.();
    }
    const passportAbort = activePassportAbortRef.current;
    activePassportAbortRef.current = null;
    passportAbort?.abort();
    const fenceToken = activeApprovalFenceTokenRef.current;
    activeApprovalFenceTokenRef.current = null;
    const currentFence = readApprovalFence();
    const takenByOtherTab = Boolean(fenceToken && currentFence !== null && currentFence.token !== fenceToken);
    clearApprovalFenceIfOwned(fenceToken);
    const grantFlow = activeGrantFlowRef.current;
    activeGrantFlowRef.current = null;
    if (grantFlow) {
      // Only send a remote cancel (which clears the shared browser flow cookie)
      // when another tab has not taken over the cross-tab approval fence.
      if (options?.remoteCancel !== false && !takenByOtherTab) {
        flowCookieChainRef.current = flowCookieChainRef.current
          .then(() => withApprovalBeginLock(() => grantFlow.cancel()))
          .catch(() => undefined);
      } else {
        grantFlow.stop?.();
      }
    }
  }, []);

  /** Holds a Passport approval until the user clicks; the dialog shows the Passport button meanwhile. */
  const armPassport = useCallback((run: () => void) => {
    passportRunRef.current = run;
    setAuthorizationUrl('');
    setStatus('idle');
  }, []);

  const grantFlowEnabled = getMarketplaceGrantFlowEnabled();
  const requestsFullGrant = false;

  const start = useCallback(() => {
    detachActiveFlow();
    removeVisibilityHandler();
    setIsOpeningRing(false);
    setErrorMessage(null);

    const generation = generationRef.current;

    const liveAtStart = useAuthStore.getState();
    const expectedSession = authSession;
    const expectedPubky = signedInPubky();
    const expectedSessionOwner = liveAtStart.sessionOwner;
    const expectedHostGeneration = liveAtStart.hostGeneration;
    const expectedLiveGrantRecordId = liveAtStart.grantSessionRecordId ?? null;
    const expectedAuthScope = captureAuthScope();
    const expectedAuthEpoch = readAuthEpoch();
    const persistedAtStart = readPersistedAuthIdentity();
    const expectedPersistedPresent = persistedAtStart.present;
    const expectedPersistedGrantRecordId = readPersistedGrantSessionRecordId();
    const hostBoundaryAtStart = expectedSessionOwner === 'host' ? readHostBoundarySafe() : null;

    const isCurrentIdentity = () => {
      const live = useAuthStore.getState();
      if (
        expectedAuthScope.aborted ||
        readAuthEpoch() !== expectedAuthEpoch ||
        live.isLoggingOut ||
        live.session !== expectedSession ||
        signedInPubky() !== expectedPubky ||
        live.sessionOwner !== expectedSessionOwner ||
        live.hostGeneration !== expectedHostGeneration ||
        (live.grantSessionRecordId ?? null) !== expectedLiveGrantRecordId
      ) {
        return false;
      }
      if (expectedPubky === null) return true;
      if (live.sessionOwner === 'host') {
        if (!hostBoundaryAtStart) return true;
        const currentHostBoundary = readHostBoundarySafe();
        if (hostBoundaryAtStart.identity !== null && currentHostBoundary.identity !== hostBoundaryAtStart.identity) {
          return false;
        }
        if (currentHostBoundary.identity !== null && currentHostBoundary.identity !== expectedPubky) {
          return false;
        }
        if (currentHostBoundary.cleanupEpoch !== hostBoundaryAtStart.cleanupEpoch) {
          return false;
        }
        return true;
      }
      const persisted = readPersistedAuthIdentity();
      if (expectedPersistedPresent && !persisted.present) return false;
      if (persisted.pubky !== null && persisted.pubky !== expectedPubky) return false;
      const persistedGrantRecordId = readPersistedGrantSessionRecordId();
      if (expectedPersistedGrantRecordId !== null && persistedGrantRecordId !== expectedPersistedGrantRecordId) {
        return false;
      }
      if (expectedPersistedGrantRecordId === null && persistedGrantRecordId !== null) {
        return false;
      }
      if (
        expectedPersistedPresent &&
        expectedLiveGrantRecordId !== null &&
        persistedGrantRecordId !== expectedLiveGrantRecordId
      ) {
        return false;
      }
      return true;
    };

    const startApproval = () => {
      if (!grantFlowEnabled || !expectedPubky || !isCurrentIdentity()) {
        setAuthorizationUrl('');
        setRequestsGrantReconnect(false);
        setRequestsGrantBootstrap(false);
        setErrorMessage(
          !expectedPubky || !isCurrentIdentity()
            ? 'Sign in again to connect the marketplace.'
            : 'Market approvals are unavailable on this deployment.',
        );
        setStatus('error');
        return;
      }
      if (!selectedSigner) {
        setAuthorizationUrl('');
        setStatus('idle');
        return;
      }

      const runGrantFlow = (
        begin: () => Promise<MarketplaceGrantFlow>,
        failureMessage: (code: string) => string,
        onSessionMissing?: () => void,
        viaPassport = false,
      ) => {
        setAuthorizationUrl('');
        setStatus('creating');
        let grantFlow: MarketplaceGrantFlow | null = null;
        const approvalToken = createApprovalFenceToken();
        let fenceStored = false;
        let remoteCancelSuppressed = false;
        const ownsFence = () => {
          if (!fenceStored) return true;
          const current = readApprovalFence();
          return (
            current !== null &&
            current.token === approvalToken &&
            current.pubky === expectedPubky &&
            current.authEpoch === expectedAuthEpoch
          );
        };
        const fenceTakenByOtherTab = () => {
          if (!fenceStored) return false;
          const current = readApprovalFence();
          return current !== null && current.token !== approvalToken;
        };
        const supersededBySameAccountTab = () =>
          fenceStored && generationRef.current === generation && isCurrentIdentity() && !ownsFence();
        const isCurrentApproval = () => generationRef.current === generation && isCurrentIdentity() && ownsFence();
        const fenceGuard = {
          isCurrent: isCurrentApproval,
          isSupersededByOtherTab: supersededBySameAccountTab,
          suppressRemoteCancel: () => {
            remoteCancelSuppressed = true;
          },
        };
        const releaseOwnFence = () => {
          clearApprovalFenceIfOwned(approvalToken);
          if (activeApprovalFenceTokenRef.current === approvalToken) {
            activeApprovalFenceTokenRef.current = null;
          }
          if (activeFenceGuardRef.current === fenceGuard) {
            activeFenceGuardRef.current = null;
          }
        };
        const attach = async () => {
          const previous = flowCookieChainRef.current;
          let settle = () => {};
          flowCookieChainRef.current = new Promise<void>((resolve) => {
            settle = resolve;
          });
          try {
            await previous;
            if (generationRef.current !== generation || !isCurrentIdentity()) {
              throw new PassportAttemptError('cancelled');
            }
            fenceStored = writeApprovalFence({
              token: approvalToken,
              pubky: expectedPubky,
              authEpoch: expectedAuthEpoch,
            });
            activeApprovalFenceTokenRef.current = fenceStored ? approvalToken : null;
            activeFenceGuardRef.current = fenceGuard;
            return await withApprovalBeginLock(async () => {
              if (!isCurrentApproval()) {
                releaseOwnFence();
                throw new PassportAttemptError('cancelled');
              }
              const flow = await begin();
              if (!isCurrentApproval()) {
                const keepRemoteFlow = remoteCancelSuppressed || fenceTakenByOtherTab() || supersededBySameAccountTab();
                releaseOwnFence();
                if (keepRemoteFlow) {
                  flow.stop?.();
                } else {
                  await flow.cancel();
                }
                throw new PassportAttemptError('cancelled');
              }
              grantFlow = flow;
              activeGrantFlowRef.current = flow;
              setAuthorizationUrl(flow.authorizationUrl);
              setStatus('awaiting');
              return flow;
            });
          } finally {
            settle();
          }
        };
        let passportInterrupted = false;
        let pendingPassportConnected: Awaited<ReturnType<MarketplaceGrantFlow['awaitResult']>> | null = null;
        const revokePassportConnected = (result: Awaited<ReturnType<MarketplaceGrantFlow['awaitResult']>> | null) => {
          if (result?.status !== 'connected') return;
          MarketplaceSessionService.revokeUninstalledSession({
            token: result.token,
            sessionId: result.session_id,
            expiresAt: result.expires_at,
          });
        };
        const passportAbort = viaPassport ? new AbortController() : null;
        if (passportAbort) {
          activePassportAbortRef.current = passportAbort;
          passportAbort.signal.addEventListener(
            'abort',
            () => {
              passportInterrupted = true;
              const unclaimed = pendingPassportConnected;
              pendingPassportConnected = null;
              revokePassportConnected(unclaimed);
            },
            { once: true },
          );
        }
        const clearPassportAbort = () => {
          if (passportAbort && activePassportAbortRef.current === passportAbort) {
            activePassportAbortRef.current = null;
          }
        };
        const settled = viaPassport
          ? startPassportAttempt(
              async () => {
                const flow = await attach();
                const guardedResult = flow.awaitResult().then((result) => {
                  if (result.status === 'connected') {
                    if (passportInterrupted) {
                      revokePassportConnected(result);
                    } else {
                      pendingPassportConnected = result;
                    }
                  }
                  return result;
                });
                return {
                  authorizationUrl: flow.authorizationUrl,
                  result: guardedResult,
                  cancel: () => {
                    passportInterrupted = true;
                    const unclaimed = pendingPassportConnected;
                    pendingPassportConnected = null;
                    revokePassportConnected(unclaimed);
                    if (remoteCancelSuppressed || fenceTakenByOtherTab() || supersededBySameAccountTab()) {
                      flow.stop?.();
                      return;
                    }
                    return withApprovalBeginLock(() => flow.cancel());
                  },
                };
              },
              { passportOrigin: getPassportOrigin(), signal: passportAbort?.signal },
            )
              .catch((error: unknown) => {
                passportInterrupted = true;
                const unclaimed = pendingPassportConnected;
                pendingPassportConnected = null;
                revokePassportConnected(unclaimed);
                throw error;
              })
              .finally(clearPassportAbort)
          : attach().then((flow) => flow.awaitResult());
        void settled
          .then(async (result) => {
            pendingPassportConnected = null;
            if (generationRef.current !== generation || activeGrantFlowRef.current !== grantFlow) {
              releaseOwnFence();
              if (result.status === 'connected') {
                MarketplaceSessionService.revokeUninstalledSession({
                  token: result.token,
                  sessionId: result.session_id,
                  expiresAt: result.expires_at,
                });
              }
              return;
            }
            if (!isCurrentIdentity() || !ownsFence()) {
              const superseded = supersededBySameAccountTab();
              activeGrantFlowRef.current = null;
              releaseOwnFence();
              if (result.status === 'connected') {
                MarketplaceSessionService.revokeUninstalledSession({
                  token: result.token,
                  sessionId: result.session_id,
                  expiresAt: result.expires_at,
                });
              }
              setAuthorizationUrl('');
              setStatus(superseded ? 'superseded' : 'idle');
              return;
            }
            activeGrantFlowRef.current = null;
            setAuthorizationUrl('');
            if (result.status === 'connected') {
              if (!result.token || !result.pubky || result.capabilities === undefined || !result.expires_at) {
                MarketplaceSessionService.revokeUninstalledSession({
                  token: result.token,
                  sessionId: result.session_id,
                  expiresAt: result.expires_at,
                });
                throw Err.server(ServerErrorCode.INVALID_RESPONSE, 'grant_invalid_response', {
                  service: ErrorService.Marketplace,
                  operation: 'marketplaceApproval',
                });
              }
              if (!expectedPubky) {
                MarketplaceSessionService.revokeUninstalledSession({
                  token: result.token,
                  sessionId: result.session_id,
                  expiresAt: result.expires_at,
                });
                throw Err.server(ServerErrorCode.INVALID_RESPONSE, 'grant_invalid_response', {
                  service: ErrorService.Marketplace,
                  operation: 'marketplaceApproval',
                });
              }
              if (result.pubky !== expectedPubky) {
                releaseOwnFence();
                MarketplaceSessionService.revokeUninstalledSession({
                  token: result.token,
                  sessionId: result.session_id,
                  expiresAt: result.expires_at,
                });
                setStatus('mismatch');
                return;
              }
              if (!isCurrentApproval()) {
                const superseded = supersededBySameAccountTab();
                releaseOwnFence();
                MarketplaceSessionService.revokeUninstalledSession({
                  token: result.token,
                  sessionId: result.session_id,
                  expiresAt: result.expires_at,
                });
                setStatus(superseded ? 'superseded' : 'idle');
                return;
              }
              let session;
              try {
                session = MarketplaceSessionService.establishClaimedGrantSession(
                  {
                    token: result.token,
                    sessionId: result.session_id,
                    pubky: result.pubky,
                    capabilities: result.capabilities,
                    expiresAt: result.expires_at,
                  },
                  expectedPubky,
                );
              } catch (error) {
                MarketplaceSessionService.revokeUninstalledSession({
                  token: result.token,
                  sessionId: result.session_id,
                  expiresAt: result.expires_at,
                });
                if (!isAppError(error) || error.category !== ErrorCategory.Validation) throw error;
                releaseOwnFence();
                setErrorMessage(error.message);
                setStatus('error');
                return;
              }
              releaseOwnFence();
              CommerceController.writeMarketplaceSessionStore(session);
              setStatus('connected');
              onConnectedRef.current?.(session);
              return;
            }
            releaseOwnFence();
            if (result.status === 'mismatch') setStatus('mismatch');
            else if (result.status === 'expired') setStatus('expired');
            else if (result.status === 'cancelled') setStatus('cancelled');
            else {
              setErrorMessage(failureMessage('approval_invalid'));
              setStatus('error');
            }
          })
          .catch((error: unknown) => {
            const current = isCurrentApproval();
            const superseded = !current && supersededBySameAccountTab();
            releaseOwnFence();
            if (generationRef.current !== generation) return;
            activeGrantFlowRef.current = null;
            setAuthorizationUrl('');
            if (!current) {
              setStatus(superseded ? 'superseded' : 'idle');
              return;
            }
            if (isPassportAttemptError(error)) {
              if (error.reason === 'timeout') {
                setStatus('expired');
                return;
              }
              const message = PASSPORT_GRANT_FAILURE_COPY[error.reason];
              if (!message) {
                setStatus(error.reason === 'cancelled' ? 'cancelled' : 'idle');
                return;
              }
              setErrorMessage(message);
              setStatus('error');
              return;
            }
            const code = error instanceof Error ? error.message : '';
            if ((code === 'shop_session_missing' || code === 'shop_session_expired') && onSessionMissing) {
              Logger.warn('Marketplace grant reconnect needs a session; starting a new approval', { code });
              onSessionMissing();
              return;
            }
            if (!isAppError(error)) Logger.error('Marketplace grant flow failed', { error });
            setErrorMessage(failureMessage(code));
            setStatus('error');
          });
      };

      const viaPassport = selectedSigner === 'passport';
      if (viaPassport && !getPassportSignInEnabled()) {
        // Passport is switched off: no approval of any kind starts for this sign-in.
        setAuthorizationUrl('');
        setStatus('idle');
        return;
      }

      // With the grant flow on, every signed-in purchase approval is a
      // `signin_grant` link, which Bitkit and Pubky Ring 2.0+ both approve.
      // The browser writes a single-use proof using its active grant.
      const bootstrapPubky = signedInPubky();
      const runBootstrap = (pubky: string) => {
        setRequestsGrantReconnect(false);
        setRequestsGrantBootstrap(true);
        runGrantFlow(
          () => beginMarketplaceBootstrapFlow({ pubky }),
          (code) => marketplaceBootstrapFailureMessage(code, marketplaceApprovalSigner(selectedSigner)),
          undefined,
          viaPassport,
        );
      };
      if (grantFlowEnabled && bootstrapPubky && !MarketplaceSessionService.getActiveSession()) {
        setRequestsGrantReconnect(false);
        setRequestsGrantBootstrap(true);
        if (viaPassport) {
          armPassport(() => {
            if (generationRef.current !== generation || !isCurrentIdentity()) return;
            runBootstrap(bootstrapPubky);
          });
          return;
        }
        runBootstrap(bootstrapPubky);
        return;
      }

      // Reconnect grant cannot mint a first session: BFF createFlow requires a
      // paired cookie. When the BFF has none, the bootstrap mints the session
      // instead of opening a grant that 401s locally as "expired". A Passport
      // reconnect needs a fresh click for the bootstrap popup, so it ends with
      // the failure copy instead.
      if (grantFlowEnabled && MarketplaceSessionService.getActiveSession()) {
        setRequestsGrantBootstrap(false);
        setRequestsGrantReconnect(true);
        const onSessionMissing = viaPassport
          ? undefined
          : bootstrapPubky
            ? () => runBootstrap(bootstrapPubky)
            : undefined;
        const runReconnect = () =>
          runGrantFlow(
            beginMarketplaceGrantFlow,
            (code) => marketplaceFailureMessage(code, MARKETPLACE_FAILURE_MESSAGES.sessionStart),
            onSessionMissing,
            viaPassport,
          );
        if (viaPassport) {
          armPassport(() => {
            if (generationRef.current !== generation || !isCurrentIdentity()) return;
            runReconnect();
          });
          return;
        }
        runReconnect();
        return;
      }

      setStatus('error');
      setErrorMessage('Sign in again to connect the marketplace.');
    };

    // The sign-in grant can mint the session itself; the approval is only the fallback.
    if (getMarketplaceGrantSessionEnabled() && expectedPubky && !MarketplaceSessionService.getActiveSession()) {
      if (!isCurrentIdentity()) {
        setAuthorizationUrl('');
        setErrorMessage('Sign in again to connect the marketplace.');
        setStatus('error');
        return;
      }
      setAuthorizationUrl('');
      setStatus('creating');
      const grantMintGuard = {
        isCurrent: () => generationRef.current === generation && isCurrentIdentity(),
        isSupersededByOtherTab: () => false,
      };
      activeFenceGuardRef.current = grantMintGuard;
      void CommerceController.ensureMarketplaceSessionFromGrant({ retryAfterFailure: true })
        .catch(() => null)
        .then((session) => {
          if (activeFenceGuardRef.current === grantMintGuard) activeFenceGuardRef.current = null;
          if (generationRef.current !== generation) return;
          if (!isCurrentIdentity()) {
            setAuthorizationUrl('');
            setStatus('idle');
            return;
          }
          if (!session) {
            startApproval();
            return;
          }
          setStatus('connected');
          onConnectedRef.current?.(session);
        });
      return;
    }
    startApproval();
  }, [armPassport, authSession, detachActiveFlow, grantFlowEnabled, removeVisibilityHandler, selectedSigner]);

  /**
   * Runs the armed Pubky Passport approval. Call it from the click handler
   * itself: the popup must open before any await.
   */
  const startPassport = useCallback(() => {
    const run = passportRunRef.current;
    if (!run) return;
    passportRunRef.current = null;
    setErrorMessage(null);
    run();
  }, []);

  const resetFlow = useCallback(
    (nextStatus: 'idle' | 'superseded') => {
      detachActiveFlow({ remoteCancel: nextStatus !== 'superseded' });
      removeVisibilityHandler();
      setIsOpeningRing(false);
      setAuthorizationUrl('');
      setErrorMessage(null);
      setStatus(nextStatus);
    },
    [detachActiveFlow, removeVisibilityHandler],
  );

  const cancel = useCallback(() => {
    resetFlow('idle');
  }, [resetFlow]);

  const copyAuthUrl = useCallback(async () => {
    if (!authorizationUrl) return;
    await copyToClipboard({ text: authorizationUrl });
  }, [authorizationUrl]);

  const openInRing = useCallback(() => {
    if (!authorizationUrl) return;
    removeVisibilityHandler();
    setIsOpeningRing(true);
    const onVisibilityChange = () => {
      if (document.hidden) {
        removeVisibilityHandler();
        setIsOpeningRing(false);
      }
    };
    visibilityHandlerRef.current = onVisibilityChange;
    document.addEventListener('visibilitychange', onVisibilityChange, { once: true });
    navigateTop(toSignerDeepLink(authorizationUrl, selectedSigner));
  }, [authorizationUrl, removeVisibilityHandler, selectedSigner]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onStorage = (event: StorageEvent) => {
      if (
        event.key !== null &&
        event.key !== AUTH_EPOCH_KEY &&
        event.key !== AUTH_PERSIST_KEY &&
        event.key !== HOST_IDENTITY_STORAGE_KEY &&
        event.key !== HOST_CLEANUP_EPOCH_STORAGE_KEY &&
        event.key !== MARKETPLACE_APPROVAL_FENCE_KEY
      ) {
        return;
      }
      const guard = activeFenceGuardRef.current;
      if (!guard || guard.isCurrent()) return;
      const superseded = guard.isSupersededByOtherTab();
      resetFlow(superseded ? 'superseded' : 'idle');
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [resetFlow]);

  useEffect(() => {
    // Account switches and replacement sessions retire pending service approvals.
    cancel();
  }, [authSession, cancel]);

  useEffect(() => {
    return () => {
      // Unmount cancels outright: unlike sign-in, nothing global consumes the
      // approval — without a mounted dialog the session would connect
      // invisibly, and the single-use flow is cheap to restart.
      detachActiveFlow();
      removeVisibilityHandler();
    };
  }, [detachActiveFlow, removeVisibilityHandler]);

  return {
    status,
    authorizationUrl,
    errorMessage,
    requestsFullGrant,
    requestsGrantReconnect,
    requestsGrantBootstrap,
    requestsPassport,
    approvalSigner,
    requiresSignerChoice,
    requiresSignIn,
    start,
    startPassport,
    cancel,
    copyAuthUrl,
    openInRing,
    isOpeningRing,
  };
}
