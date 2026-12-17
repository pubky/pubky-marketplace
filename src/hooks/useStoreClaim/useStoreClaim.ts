'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslations } from 'next-intl';
import { useForm, useWatch } from 'react-hook-form';
import { isStoreModeInsecureContext } from '@/config/store-mode';
import { AuthController } from '@/controllers/auth/auth';
import { readAuthEpoch } from '@/controllers/auth/auth-epoch';
import { CommerceController } from '@/controllers/commerce/commerce';
import { StoreClaimController } from '@/controllers/store-claim/store-claim';
import { useUserDetails } from '@/hooks/useUserDetails/useUserDetails';
import { useLocalizedFormResolver } from '@/i18n/useLocalizedFormResolver';
import { isAppError } from '@/libs/error/error';
import { ErrorCategory, ErrorService } from '@/libs/error/error.types';
import { getRetryAfter, hasHttpStatus } from '@/libs/error/error.utils';
import { Logger } from '@/libs/logger/logger';
import { groupPubky } from '@/libs/store-claim/format-pubky';
import {
  clearStoreClaimCode,
  isValidStoreClaimCode,
  normalizeStoreClaimCode,
  readStoreClaimCode,
  saveStoreClaimCode,
  subscribeStoreClaimCodeChange,
} from '@/libs/store-claim/store-claim-code';
import { markStoreClaimNavigation, navigateToClaimedStudio } from '@/libs/store-claim/store-claim-navigation';
import { readPersistedAuthIdentity, readPersistedGrantSessionRecordId } from '@/stores/auth/auth.persisted';
import { useAuthStore } from '@/stores/auth/auth.store';
import type { AuthState } from '@/stores/auth/auth.types';
import type messages from '../../../messages/en-US.json';
import {
  STORE_CLAIM_FORM_FIELDS,
  type StoreClaimFormData,
  storeClaimFormDefaults,
  storeClaimFormSchema,
} from './useStoreClaim.types';

type StoreClaimNotice = {
  key: keyof typeof messages.StoreClaim;
  values?: { seller: string; command: string };
  showRetryTime?: boolean;
  retryAfterSeconds?: number;
  refusal?: boolean;
  capability?: boolean;
  retry?: 'mint' | 'claim';
};

type ClaimAuthScope = {
  pubky: string;
  session: AuthState['session'];
  epoch: number;
  identityEpoch: number;
  durableAuthEpoch: number;
  persistedPresent: boolean;
  grantRecordId: string | null;
};

type AuthScopeSnapshot = {
  pubky: string | null;
  session: AuthState['session'];
  hasProfile: AuthState['hasProfile'];
  isRestoringSession: boolean;
  isLoggingOut: boolean;
};

type ClaimOwnerStatus = 'active' | 'restoring' | 'unadopted' | 'lost';

function hasCompletedAuth(
  state: Pick<AuthState, 'currentUserPubky' | 'session' | 'hasProfile' | 'isRestoringSession' | 'isLoggingOut'>,
): state is Pick<AuthState, 'hasProfile' | 'isRestoringSession' | 'isLoggingOut'> & {
  currentUserPubky: NonNullable<AuthState['currentUserPubky']>;
  session: NonNullable<AuthState['session']>;
  hasProfile: true;
} {
  return Boolean(
    state.currentUserPubky &&
    state.session &&
    state.hasProfile === true &&
    !state.isRestoringSession &&
    !state.isLoggingOut,
  );
}

function captureClaimAuthScope(
  pubky: string,
  session: AuthState['session'],
  epoch: number,
  identityEpoch: number,
  grantSessionRecordId: string | null | undefined,
): ClaimAuthScope {
  const persisted = readPersistedAuthIdentity();
  return {
    pubky,
    session,
    epoch,
    identityEpoch,
    durableAuthEpoch: readAuthEpoch(),
    persistedPresent: persisted.present,
    grantRecordId: grantSessionRecordId ?? readPersistedGrantSessionRecordId(),
  };
}

function isLocalAuthMatching(scope: ClaimAuthScope): boolean {
  const current = useAuthStore.getState();
  return hasCompletedAuth(current) && current.currentUserPubky === scope.pubky && current.session === scope.session;
}

function isForeignDurableSwitch(scope: ClaimAuthScope): boolean {
  if (!isLocalAuthMatching(scope)) return false;
  const persisted = readPersistedAuthIdentity();
  return persisted.pubky !== null && persisted.pubky !== scope.pubky;
}

function matchesAuthStoreScope(scope: ClaimAuthScope): boolean {
  if (!isLocalAuthMatching(scope)) return false;
  if (readAuthEpoch() !== scope.durableAuthEpoch) return false;
  const persisted = readPersistedAuthIdentity();
  if (scope.persistedPresent && !persisted.present) return false;
  if (persisted.pubky !== null && persisted.pubky !== scope.pubky) return false;
  const persistedGrantRecordId = readPersistedGrantSessionRecordId();
  if (persistedGrantRecordId !== null && persistedGrantRecordId !== scope.grantRecordId) return false;
  if (scope.grantRecordId !== null && persistedGrantRecordId === null) return false;
  return true;
}

function hasDurableOwnerLoss(pubky: string | null, scope: ClaimAuthScope | null): boolean {
  if (!pubky) return true;
  if (scope && readAuthEpoch() !== scope.durableAuthEpoch) return true;
  const persisted = readPersistedAuthIdentity();
  if (scope?.persistedPresent && !persisted.present) return true;
  if (persisted.pubky !== null && persisted.pubky !== pubky) return true;
  return false;
}

function claimOwnerStatus(scope: ClaimAuthScope): ClaimOwnerStatus {
  const current = useAuthStore.getState();
  if (current.currentUserPubky !== scope.pubky || Boolean(current.isLoggingOut)) return 'lost';
  if (readAuthEpoch() !== scope.durableAuthEpoch) return 'lost';
  const persisted = readPersistedAuthIdentity();
  if (scope.persistedPresent && !persisted.present) return 'lost';
  if (persisted.pubky !== null && persisted.pubky !== scope.pubky) return 'lost';
  const persistedGrantRecordId = readPersistedGrantSessionRecordId();
  const activeGrantRecordId = current.grantSessionRecordId ?? scope.grantRecordId;
  if (activeGrantRecordId !== null && persistedGrantRecordId === null) return 'lost';
  const restoring = Boolean(current.isRestoringSession);
  if (!current.session && !restoring) return 'lost';
  if (!current.session && restoring) return 'restoring';
  if (restoring && current.hasProfile !== true) return 'restoring';
  if (current.hasProfile !== true) return 'lost';
  if (persistedGrantRecordId !== null && persistedGrantRecordId !== activeGrantRecordId) return 'unadopted';
  return 'active';
}

const subscribeHydration = () => () => undefined;
const isHydratedClient = () => true;
const isHydratedServer = () => false;

const wait = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

function grantRefusal(reason: string): StoreClaimNotice {
  Logger.error('Shop claim sign-in was refused', { reason });
  return {
    key: 'grantRefused',
    refusal: true,
  };
}

function transientMintFailure(error: unknown): StoreClaimNotice | null {
  if (hasHttpStatus(error, 429)) {
    const retryAfterSeconds = isAppError(error) ? getRetryAfter(error) : undefined;
    return {
      key: 'serviceBusy',
      showRetryTime: true,
      retryAfterSeconds,
      retry: 'mint',
    };
  }
  const isHomeserverError = isAppError(error) && error.service === ErrorService.Homeserver;
  const isTransientServerStatus =
    hasHttpStatus(error, 500) || hasHttpStatus(error, 502) || hasHttpStatus(error, 503) || hasHttpStatus(error, 504);
  if (isTransientServerStatus && !isHomeserverError) {
    const retryAfterSeconds = isAppError(error) ? getRetryAfter(error) : undefined;
    return {
      key: 'serviceUnavailable',
      showRetryTime: true,
      retryAfterSeconds,
      retry: 'mint',
    };
  }
  if (
    (isTransientServerStatus && isHomeserverError) ||
    (isAppError(error) && (error.category === ErrorCategory.Network || error.category === ErrorCategory.Timeout))
  ) {
    const retryAfterSeconds = isAppError(error) ? getRetryAfter(error) : undefined;
    const marketplace = isAppError(error) && error.service === ErrorService.Marketplace;
    return {
      key: marketplace ? 'serviceUnreachable' : 'homeserverUnreachable',
      showRetryTime: true,
      retryAfterSeconds,
      retry: 'mint',
    };
  }
  return null;
}

function mintFailure(error: unknown): StoreClaimNotice {
  return transientMintFailure(error) ?? grantRefusal(isAppError(error) ? error.message : 'unknown');
}

export function useStoreClaim() {
  const ui = useTranslations('StoreClaim');
  const hydrated = useSyncExternalStore(subscribeHydration, isHydratedClient, isHydratedServer);
  const pubky = useAuthStore((state) => state.currentUserPubky);
  const session = useAuthStore((state) => state.session);
  const hasProfile = useAuthStore((state) => state.hasProfile);
  const isRestoringSession = useAuthStore((state) => Boolean(state.isRestoringSession));
  const isLoggingOut = useAuthStore((state) => Boolean(state.isLoggingOut));
  const [signingOut, setSigningOut] = useState(false);
  const authenticated = Boolean(
    pubky && session && hasProfile === true && !isRestoringSession && !isLoggingOut && !signingOut,
  );
  const { userDetails } = useUserDetails(authenticated ? pubky : null);
  const [initialCode] = useState(() => normalizeStoreClaimCode(readStoreClaimCode()));
  const form = useForm<StoreClaimFormData>({
    resolver: useLocalizedFormResolver(storeClaimFormSchema),
    defaultValues: {
      ...storeClaimFormDefaults,
      [STORE_CLAIM_FORM_FIELDS.CODE]: initialCode,
    },
    mode: 'onChange',
  });
  const rawCode = useWatch({ control: form.control, name: STORE_CLAIM_FORM_FIELDS.CODE }) ?? '';
  const prevCodeRef = useRef(initialCode);
  const [notice, setNotice] = useState<StoreClaimNotice | null>(null);
  const [minting, setMinting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [mintAttempt, setMintAttempt] = useState(0);
  const [retryAt, setRetryAt] = useState<number | null>(null);
  const [claimedPubky, setClaimedPubky] = useState<string | null>(null);
  const [pollFinished, setPollFinished] = useState(false);
  const claimed = Boolean(
    pubky &&
    claimedPubky === pubky &&
    !isLoggingOut &&
    !signingOut &&
    ((session && hasProfile === true) || isRestoringSession),
  );
  const claimedCodeRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const authEpochRef = useRef(0);
  const identityEpochRef = useRef(0);
  const submitRunRef = useRef(0);
  const pendingLogoutCountRef = useRef(0);
  const authScopeRef = useRef<AuthScopeSnapshot>({ pubky, session, hasProfile, isRestoringSession, isLoggingOut });
  const renderedAuthScopeRef = useRef<AuthScopeSnapshot>({
    pubky,
    session,
    hasProfile,
    isRestoringSession,
    isLoggingOut,
  });
  const claimedOwnerScopeRef = useRef<ClaimAuthScope | null>(null);
  const pendingFinishAfterRestoreRef = useRef<ClaimAuthScope | null>(null);

  const insecureContext = isStoreModeInsecureContext();
  const validCode = isValidStoreClaimCode(normalizeStoreClaimCode(rawCode));

  const isScopeCurrent = (scope: ClaimAuthScope): boolean =>
    mountedRef.current &&
    pendingLogoutCountRef.current === 0 &&
    authEpochRef.current === scope.epoch &&
    matchesAuthStoreScope(scope);

  const notifyIfForeignDurableSwitch = (scope: ClaimAuthScope): void => {
    if (mountedRef.current && authEpochRef.current === scope.epoch && isForeignDurableSwitch(scope)) {
      setNotice({ key: 'authChanged' });
    }
  };

  const getClaimOwnerStatus = (scope: ClaimAuthScope): ClaimOwnerStatus => {
    if (!mountedRef.current || identityEpochRef.current !== scope.identityEpoch) return 'lost';
    return claimOwnerStatus(scope);
  };

  useEffect(() => {
    if (initialCode.length > 0 && !isValidStoreClaimCode(initialCode)) {
      void form.trigger(STORE_CLAIM_FORM_FIELDS.CODE);
      clearStoreClaimCode({ notify: false });
    } else if (initialCode === '' && readStoreClaimCode() !== '') {
      clearStoreClaimCode({ notify: false });
    }
  }, [form, initialCode]);

  useEffect(() => {
    if (rawCode === prevCodeRef.current) return;
    prevCodeRef.current = rawCode;
    const normalized = normalizeStoreClaimCode(rawCode);
    setNotice((current) => (current?.refusal || current?.retry === 'mint' ? current : null));
    if (isValidStoreClaimCode(normalized)) saveStoreClaimCode(normalized);
    else if (readStoreClaimCode() !== '') clearStoreClaimCode({ notify: false });
  }, [rawCode]);

  useEffect(() => {
    return subscribeStoreClaimCodeChange(() => {
      const stored = readStoreClaimCode();
      const next = normalizeStoreClaimCode(stored);
      if (next.length > 0 && !isValidStoreClaimCode(next)) {
        clearStoreClaimCode({ notify: false });
      } else if (next === '' && stored !== '') {
        clearStoreClaimCode({ notify: false });
      }
      const rawCurrent = form.getValues(STORE_CLAIM_FORM_FIELDS.CODE);
      if (next === '' ? rawCurrent === '' : next === normalizeStoreClaimCode(rawCurrent)) return;
      prevCodeRef.current = next;
      form.reset({ [STORE_CLAIM_FORM_FIELDS.CODE]: next });
      if (next.length > 0) {
        setNotice((current) => (current?.refusal || current?.retry === 'mint' ? current : null));
        if (!isValidStoreClaimCode(next)) void form.trigger(STORE_CLAIM_FORM_FIELDS.CODE);
      }
    });
  }, [form]);

  useEffect(() => {
    if (retryAt === null) return;
    const timer = window.setTimeout(() => setRetryAt(null), Math.max(0, retryAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [retryAt]);

  useEffect(() => {
    mountedRef.current = true;
    const unsubscribe =
      typeof useAuthStore.subscribe === 'function'
        ? useAuthStore.subscribe((state) => {
            const prev = authScopeRef.current;
            const restoring = Boolean(state.isRestoringSession);
            const loggingOut = Boolean(state.isLoggingOut);
            const authChanged =
              state.currentUserPubky !== prev.pubky ||
              state.session !== prev.session ||
              state.hasProfile !== prev.hasProfile ||
              loggingOut !== prev.isLoggingOut;
            const restoreEndedWithoutAuth =
              !authChanged && (!state.session || state.hasProfile !== true) && prev.isRestoringSession && !restoring;
            if (!authChanged && !restoreEndedWithoutAuth) {
              if (prev.isRestoringSession !== restoring) {
                authScopeRef.current = { ...prev, isRestoringSession: restoring };
              }
              return;
            }
            const isSamePubkyRestore =
              authChanged &&
              prev.pubky !== null &&
              prev.pubky === state.currentUserPubky &&
              (!state.session || state.hasProfile !== true) &&
              restoring &&
              !loggingOut &&
              !hasDurableOwnerLoss(state.currentUserPubky, claimedOwnerScopeRef.current);
            const identityChanged =
              restoreEndedWithoutAuth ||
              prev.pubky !== state.currentUserPubky ||
              loggingOut ||
              ((!state.session || state.hasProfile !== true) && !isSamePubkyRestore);
            authScopeRef.current = {
              pubky: state.currentUserPubky,
              session: state.session,
              hasProfile: state.hasProfile,
              isRestoringSession: restoring,
              isLoggingOut: loggingOut,
            };
            authEpochRef.current += 1;
            submitRunRef.current += 1;
            claimedCodeRef.current = null;
            if (identityChanged) {
              identityEpochRef.current += 1;
              claimedOwnerScopeRef.current = null;
              pendingFinishAfterRestoreRef.current = null;
              if (mountedRef.current) {
                setClaimedPubky(null);
                setPollFinished(false);
              }
            }
          })
        : undefined;
    return () => {
      unsubscribe?.();
      mountedRef.current = false;
      claimedOwnerScopeRef.current = null;
      pendingFinishAfterRestoreRef.current = null;
      authEpochRef.current += 1;
      identityEpochRef.current += 1;
      submitRunRef.current += 1;
      if (claimedCodeRef.current && normalizeStoreClaimCode(readStoreClaimCode()) === claimedCodeRef.current) {
        clearStoreClaimCode();
      }
      claimedCodeRef.current = null;
    };
  }, []);

  useEffect(() => {
    const prevRendered = renderedAuthScopeRef.current;
    const renderedAuthChanged =
      prevRendered.pubky !== pubky ||
      prevRendered.session !== session ||
      prevRendered.hasProfile !== hasProfile ||
      prevRendered.isLoggingOut !== isLoggingOut;
    const renderedRestoreEnded =
      !renderedAuthChanged &&
      (!session || hasProfile !== true) &&
      prevRendered.isRestoringSession &&
      !isRestoringSession;
    if (!renderedAuthChanged && !renderedRestoreEnded) {
      if (prevRendered.isRestoringSession !== isRestoringSession) {
        renderedAuthScopeRef.current = { ...prevRendered, isRestoringSession };
      }
      return;
    }
    const isSamePubkyRestore =
      renderedAuthChanged &&
      prevRendered.pubky !== null &&
      prevRendered.pubky === pubky &&
      (!session || hasProfile !== true) &&
      isRestoringSession &&
      !isLoggingOut &&
      !hasDurableOwnerLoss(pubky, claimedOwnerScopeRef.current);
    const identityChanged =
      renderedRestoreEnded ||
      prevRendered.pubky !== pubky ||
      isLoggingOut ||
      ((!session || hasProfile !== true) && !isSamePubkyRestore);
    renderedAuthScopeRef.current = { pubky, session, hasProfile, isRestoringSession, isLoggingOut };

    const prevStore = authScopeRef.current;
    const storeAuthChanged =
      prevStore.pubky !== pubky ||
      prevStore.session !== session ||
      prevStore.hasProfile !== hasProfile ||
      prevStore.isLoggingOut !== isLoggingOut;
    const storeRestoreEnded =
      !storeAuthChanged && (!session || hasProfile !== true) && prevStore.isRestoringSession && !isRestoringSession;
    if (storeAuthChanged || storeRestoreEnded) {
      const storeSamePubkyRestore =
        storeAuthChanged &&
        prevStore.pubky !== null &&
        prevStore.pubky === pubky &&
        (!session || hasProfile !== true) &&
        isRestoringSession &&
        !isLoggingOut &&
        !hasDurableOwnerLoss(pubky, claimedOwnerScopeRef.current);
      const storeIdentityChanged =
        storeRestoreEnded ||
        prevStore.pubky !== pubky ||
        isLoggingOut ||
        ((!session || hasProfile !== true) && !storeSamePubkyRestore);
      authScopeRef.current = { pubky, session, hasProfile, isRestoringSession, isLoggingOut };
      authEpochRef.current += 1;
      submitRunRef.current += 1;
      claimedCodeRef.current = null;
      if (storeIdentityChanged) {
        identityEpochRef.current += 1;
      }
    }

    setSubmitting(false);
    if (identityChanged) {
      claimedOwnerScopeRef.current = null;
      pendingFinishAfterRestoreRef.current = null;
      setClaimedPubky(null);
      setPollFinished(false);
    }
  }, [pubky, session, hasProfile, isRestoringSession, isLoggingOut]);

  useEffect(() => {
    const pending = pendingFinishAfterRestoreRef.current;
    if (!pending || isRestoringSession) return;
    pendingFinishAfterRestoreRef.current = null;
    const currentStatus = (): ClaimOwnerStatus =>
      !mountedRef.current || identityEpochRef.current !== pending.identityEpoch ? 'lost' : claimOwnerStatus(pending);
    const clearOwner = () => {
      if (mountedRef.current && claimedOwnerScopeRef.current === pending) {
        claimedOwnerScopeRef.current = null;
        setClaimedPubky(null);
        setPollFinished(false);
      }
    };
    if (currentStatus() !== 'active') {
      clearOwner();
      return;
    }
    void StoreClaimController.fetchStoreState()
      .catch(() => null)
      .then((state) => {
        if (currentStatus() !== 'active') {
          clearOwner();
          return;
        }
        if (state?.kind === 'claimed' && state.seller === pending.pubky) {
          markStoreClaimNavigation();
          navigateToClaimedStudio();
          return;
        }
        setPollFinished(true);
      });
  }, [pubky, session, hasProfile, isRestoringSession, isLoggingOut, claimedPubky]);

  useEffect(() => {
    if (!authenticated || !pubky || !session || insecureContext || claimed) {
      setMinting(false);
      return;
    }
    const authState = useAuthStore.getState();
    if (!hasCompletedAuth(authState) || authState.currentUserPubky !== pubky || authState.session !== session) {
      setMinting(false);
      return;
    }
    const scope = captureClaimAuthScope(
      pubky,
      session,
      authEpochRef.current,
      identityEpochRef.current,
      authState.grantSessionRecordId,
    );
    if (!matchesAuthStoreScope(scope)) {
      setMinting(false);
      if (isLocalAuthMatching(scope)) {
        setNotice({ key: 'authChanged' });
      }
      return;
    }
    let active = true;
    const isCurrent = () =>
      active &&
      mountedRef.current &&
      pendingLogoutCountRef.current === 0 &&
      authEpochRef.current === scope.epoch &&
      matchesAuthStoreScope(scope);
    setMinting(true);
    setNotice(null);
    CommerceController.ensureMarketplaceSessionFromGrant({ retryAfterFailure: true, throwOnFailure: true })
      .then((mintedSession) => {
        if (!isCurrent()) {
          if (active && mountedRef.current && authEpochRef.current === scope.epoch && isForeignDurableSwitch(scope)) {
            setNotice({ key: 'authChanged' });
          }
          return;
        }
        if (!mintedSession) setNotice(grantRefusal('grant_session_unavailable'));
      })
      .catch((error: unknown) => {
        if (!isCurrent()) {
          if (active && mountedRef.current && authEpochRef.current === scope.epoch && isForeignDurableSwitch(scope)) {
            setNotice({ key: 'authChanged' });
          }
          return;
        }
        const failure = mintFailure(error);
        setNotice(failure);
        if (failure.retryAfterSeconds !== undefined) {
          setRetryAt(Date.now() + failure.retryAfterSeconds * 1_000);
        }
      })
      .finally(() => {
        if (active && mountedRef.current) setMinting(false);
      });
    return () => {
      active = false;
    };
  }, [authenticated, pubky, session, insecureContext, mintAttempt, claimed]);

  const clearCodeField = () => {
    clearStoreClaimCode();
    prevCodeRef.current = '';
    form.reset(storeClaimFormDefaults);
  };

  const retryMint = () => {
    setNotice(null);
    setRetryAt(null);
    setMintAttempt((attempt) => attempt + 1);
  };

  const runLogout = async () => {
    pendingLogoutCountRef.current += 1;
    setSigningOut(true);
    try {
      await AuthController.logout();
    } catch (error) {
      Logger.warn('Shop claim sign-out failed', { error });
    } finally {
      pendingLogoutCountRef.current = Math.max(0, pendingLogoutCountRef.current - 1);
      if (mountedRef.current && pendingLogoutCountRef.current === 0) {
        setSigningOut(false);
      }
    }
  };

  const useDifferentIdentity = async () => {
    authEpochRef.current += 1;
    identityEpochRef.current += 1;
    submitRunRef.current += 1;
    claimedCodeRef.current = null;
    claimedOwnerScopeRef.current = null;
    pendingFinishAfterRestoreRef.current = null;
    setClaimedPubky(null);
    setPollFinished(false);
    setSubmitting(false);
    clearCodeField();
    setNotice(null);
    await runLogout();
  };

  const expireSession = async (scope: ClaimAuthScope, usedSessionRef: string | null = null) => {
    if (!isScopeCurrent(scope)) return;
    if (CommerceController.adoptNewerMarketplaceSession(scope.pubky, usedSessionRef)) {
      setNotice({
        key: 'sessionUpdated',
        retry: 'claim',
      });
      return;
    }
    setNotice({ key: 'sessionExpired' });
    clearCodeField();
    await runLogout();
  };

  const finish = async (scope: ClaimAuthScope, submittedCode: string) => {
    if (!isScopeCurrent(scope)) return;
    if (normalizeStoreClaimCode(readStoreClaimCode()) === submittedCode) {
      clearStoreClaimCode();
    }
    claimedCodeRef.current = submittedCode;
    claimedOwnerScopeRef.current = scope;
    pendingFinishAfterRestoreRef.current = null;
    setClaimedPubky(scope.pubky);
    setPollFinished(false);
    const clearClaimedOwner = () => {
      if (mountedRef.current && claimedOwnerScopeRef.current === scope) {
        claimedOwnerScopeRef.current = null;
        pendingFinishAfterRestoreRef.current = null;
        setClaimedPubky(null);
        setPollFinished(false);
      }
    };
    const abortIfLost = (): boolean => {
      if (getClaimOwnerStatus(scope) !== 'lost') return false;
      clearClaimedOwner();
      return true;
    };
    await StoreClaimController.fetchStoreState(true).catch(() => null);
    if (abortIfLost()) return;
    let claimedAnswers = 0;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await wait(1_000);
      if (abortIfLost()) return;
      const state = await StoreClaimController.fetchStoreState().catch(() => null);
      const status = getClaimOwnerStatus(scope);
      if (status === 'lost') {
        clearClaimedOwner();
        return;
      }
      claimedAnswers = state?.kind === 'claimed' && state.seller === scope.pubky ? claimedAnswers + 1 : 0;
      if (claimedAnswers >= 2 && status === 'active') {
        markStoreClaimNavigation();
        navigateToClaimedStudio();
        return;
      }
    }
    const finalStatus = getClaimOwnerStatus(scope);
    if (finalStatus === 'active') {
      setPollFinished(true);
      return;
    }
    if (finalStatus === 'restoring') {
      pendingFinishAfterRestoreRef.current = scope;
      return;
    }
    clearClaimedOwner();
  };

  const submit = async (): Promise<boolean> => {
    if (!authenticated || retryAt !== null || submitting || pendingLogoutCountRef.current > 0) return false;
    const authState = useAuthStore.getState();
    if (!hasCompletedAuth(authState) || authState.currentUserPubky !== pubky || authState.session !== session) {
      return false;
    }
    const scope = captureClaimAuthScope(
      authState.currentUserPubky,
      authState.session,
      authEpochRef.current,
      identityEpochRef.current,
      authState.grantSessionRecordId,
    );
    let succeeded = false;
    await form.handleSubmit(async (data) => {
      if (!isScopeCurrent(scope)) {
        if (
          mountedRef.current &&
          pendingLogoutCountRef.current === 0 &&
          authEpochRef.current === scope.epoch &&
          isLocalAuthMatching(scope)
        ) {
          setNotice({ key: 'authChanged' });
        }
        return;
      }
      const submitRun = ++submitRunRef.current;
      const normalized = normalizeStoreClaimCode(data.code);
      setSubmitting(true);
      setNotice(null);
      let freshMintKind: 'missing-session' | 'session-rejected' | 'session-source' | null = null;
      let freshMintSessionRef: string | null = null;
      try {
        let freshMint = false;
        let retriedSupersededBearer = false;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const result = await StoreClaimController.claim(normalized, scope.pubky);
          if (
            (result.kind === 'success' || result.kind === 'already-claimed') &&
            normalizeStoreClaimCode(readStoreClaimCode()) === normalized
          ) {
            clearStoreClaimCode();
          }
          if (!isScopeCurrent(scope)) {
            notifyIfForeignDurableSwitch(scope);
            return;
          }
          if (result.kind === 'success') {
            succeeded = true;
            await finish(scope, normalized);
            return;
          }
          if (result.kind === 'invalid-code') {
            setNotice({ key: 'invalidCode' });
            return;
          }
          if (result.kind === 'session-capability') {
            setNotice({
              key: 'capabilityRequired',
              capability: true,
            });
            return;
          }
          if (
            result.kind === 'missing-session' ||
            result.kind === 'stale-session' ||
            result.kind === 'session-rejected' ||
            result.kind === 'session-source'
          ) {
            const sessionRef = result.kind === 'missing-session' ? null : result.sessionRef;
            if (CommerceController.adoptNewerMarketplaceSession(scope.pubky, sessionRef)) {
              if (!retriedSupersededBearer) {
                retriedSupersededBearer = true;
                continue;
              }
              setNotice({
                key: 'sessionUpdated',
                retry: 'claim',
              });
              return;
            }
            if (result.kind === 'stale-session') {
              setNotice({ key: 'confirmSignIn' });
              clearCodeField();
              await runLogout();
              return;
            }
            if ((result.kind === 'session-rejected' || result.kind === 'missing-session') && freshMint) {
              await expireSession(scope, sessionRef);
              return;
            }
            if (freshMint) {
              Logger.error('Shop claim sign-in was refused', { reason: 'claim_session_source' });
              setNotice({ key: 'signInUnavailable', refusal: true });
              return;
            }
            freshMint = true;
            freshMintKind = result.kind;
            freshMintSessionRef = sessionRef;
            if (sessionRef !== null) {
              const cleared = CommerceController.clearMarketplaceSessionIfRef(sessionRef);
              if (!cleared && CommerceController.adoptNewerMarketplaceSession(scope.pubky, sessionRef)) {
                freshMint = false;
                freshMintKind = null;
                freshMintSessionRef = null;
                if (!retriedSupersededBearer) {
                  retriedSupersededBearer = true;
                  continue;
                }
                setNotice({
                  key: 'sessionUpdated',
                  retry: 'claim',
                });
                return;
              }
            } else {
              CommerceController.clearMarketplaceSession();
            }
            const mintedSession = await CommerceController.ensureMarketplaceSessionFromGrant({
              retryAfterFailure: true,
              throwOnFailure: true,
              forceFresh: true,
            });
            freshMintKind = null;
            freshMintSessionRef = null;
            if (!isScopeCurrent(scope)) {
              notifyIfForeignDurableSwitch(scope);
              return;
            }
            if (!mintedSession) {
              if (result.kind === 'session-rejected' || result.kind === 'missing-session') {
                await expireSession(scope, sessionRef);
              } else {
                setNotice(grantRefusal('grant_session_unavailable'));
              }
              return;
            }
            continue;
          }
          if (result.kind === 'already-claimed') {
            if (result.seller === scope.pubky) {
              succeeded = true;
              await finish(scope, normalized);
              return;
            }
            const state = await StoreClaimController.fetchStoreState(true).catch(() => null);
            if (!isScopeCurrent(scope)) {
              notifyIfForeignDurableSwitch(scope);
              return;
            }
            if (state?.kind === 'claimed' && state.seller === scope.pubky) {
              succeeded = true;
              await finish(scope, normalized);
              return;
            }
            const confirmedSeller = state?.kind === 'claimed' ? state.seller : result.seller;
            if (confirmedSeller) {
              setNotice({
                key: 'ownerKnown',
                values: { seller: groupPubky(confirmedSeller), command: './solo claim-release' },
              });
              return;
            }
            if (state?.kind === 'unclaimed') {
              setNotice({
                key: 'existingSeller',
              });
              return;
            }
            setNotice({
              key: 'ownerUnknown',
            });
            return;
          }
          setNotice({
            key: 'claimFailed',
            showRetryTime: true,
            retryAfterSeconds: result.retryAfterSeconds,
            retry: 'claim',
          });
          if (result.retryAfterSeconds !== undefined) {
            setRetryAt(Date.now() + result.retryAfterSeconds * 1_000);
          }
          return;
        }
      } catch (error) {
        if (!isScopeCurrent(scope)) {
          notifyIfForeignDurableSwitch(scope);
          return;
        }
        if (freshMintKind === 'session-rejected' || freshMintKind === 'missing-session') {
          const transient = transientMintFailure(error);
          if (transient) {
            setNotice(transient);
            if (transient.retryAfterSeconds !== undefined) setRetryAt(Date.now() + transient.retryAfterSeconds * 1_000);
          } else {
            await expireSession(scope, freshMintSessionRef);
          }
        } else if (freshMintKind === 'session-source' || freshMintFailure(error)) {
          const failure = mintFailure(error);
          setNotice(failure);
          if (failure.retryAfterSeconds !== undefined) setRetryAt(Date.now() + failure.retryAfterSeconds * 1_000);
        } else {
          setNotice({
            key: 'connectionFailed',
            retry: 'claim',
          });
        }
      } finally {
        if (mountedRef.current && submitRunRef.current === submitRun) {
          setSubmitting(false);
        }
      }
    })();
    return succeeded;
  };

  // Keep notices in state by key so changing language also updates an outstanding notice.
  const message = notice ? ui(notice.key, notice.values) : '';
  const retryHint = notice?.showRetryTime
    ? notice.retryAfterSeconds === undefined
      ? ui('retrySoon')
      : ui('retryAfter', { seconds: notice.retryAfterSeconds })
    : '';

  return {
    form,
    hydrated,
    validCode,
    pubky: authenticated ? pubky : null,
    restoring: isRestoringSession || Boolean(session && !authenticated),
    signingOut,
    profileName: userDetails?.name ?? null,
    profileImage: userDetails?.image ?? null,
    insecureContext,
    notice: notice && { ...notice, message: retryHint ? `${message} ${retryHint}` : message },
    busy: minting || submitting,
    submitting,
    claimed,
    pollFinished,
    retryDisabled: retryAt !== null,
    submit,
    retryMint,
    useDifferentIdentity,
    continueToStudio: () => {
      const ownerScope = claimedOwnerScopeRef.current;
      if (!mountedRef.current || !claimedPubky || !ownerScope || ownerScope.pubky !== claimedPubky) return;
      const status = getClaimOwnerStatus(ownerScope);
      if (status === 'restoring') return;
      if (status !== 'active') {
        claimedOwnerScopeRef.current = null;
        pendingFinishAfterRestoreRef.current = null;
        setClaimedPubky(null);
        setPollFinished(false);
        if (status === 'unadopted') setNotice({ key: 'authChanged' });
        return;
      }
      markStoreClaimNavigation();
      navigateToClaimedStudio();
    },
  };
}

function freshMintFailure(error: unknown): boolean {
  return isAppError(error) && error.operation === 'marketplaceGrantSession';
}
