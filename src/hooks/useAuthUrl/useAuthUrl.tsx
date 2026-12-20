'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Session } from '@synonymdev/pubky';
import { useTranslations } from 'next-intl';
import { AuthController } from '@/controllers/auth/auth';
import { SIGN_IN_FAILED_MESSAGE, SIGN_IN_LINK_FAILED_MESSAGE, signInErrorCopy } from '@/libs/auth/sign-in-error-copy';
import { AuthErrorCode } from '@/libs/error/error.codes';
import {
  getWrongEnvironmentHomeserverMessage,
  isAppError,
  isAuthError,
  isTimeoutError,
  isWrongEnvironmentHomeserverError,
} from '@/libs/error/error.utils';
import { Logger } from '@/libs/logger/logger';
import { copyToClipboard } from '@/libs/utils/utils';
import { toast } from '@/molecules/Toaster/toast';
import { AUTH_FLOW_CANCELED_ERROR_NAME } from '@/services/homeserver/error.utils';
import type { UseAuthUrlOptions, UseAuthUrlReturn } from './useAuthUrl.types';

/** Returns true if the error indicates the auth flow has expired (timeout or SESSION_EXPIRED). */
const isAuthFlowExpiredError = (error: unknown): boolean => {
  if (!isAppError(error)) return false;
  if (isTimeoutError(error)) return true;
  return isAuthError(error) && error.code === AuthErrorCode.SESSION_EXPIRED;
};

const isAuthFlowCanceled = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'name' in error &&
  (error as { name?: unknown }).name === AUTH_FLOW_CANCELED_ERROR_NAME;

/**
 * Manages the authentication URL lifecycle for Pubky Ring and Bitkit authorization.
 * @param options - Configuration for auth URL generation (autoFetch and scoped encryption keys)
 * @returns URL state, loading/expired flags, and fetch/copy actions
 */
export function useAuthUrl(options: UseAuthUrlOptions = {}): UseAuthUrlReturn {
  const ui = useTranslations('useAuthUrl');
  const autoFetch = options.autoFetch ?? true;
  const withPrivKeys = options.withPrivKeys;

  const [url, setUrl] = useState('');
  const [isLoading, setIsLoading] = useState(autoFetch);
  const [isExpired, setIsExpired] = useState(false);
  const isMountedRef = useRef(true);
  const requestRef = useRef(0);

  const fetchUrl = useCallback(async (): Promise<void> => {
    const request = ++requestRef.current;
    const isCurrent = () => isMountedRef.current && requestRef.current === request;
    setIsLoading(true);
    setIsExpired(false);
    setUrl('');

    try {
      // Request auth URL from controller
      const { authorizationUrl, awaitApproval } =
        withPrivKeys === undefined
          ? await AuthController.getAuthUrl()
          : await AuthController.getAuthUrl({ withPrivKeys });

      awaitApproval
        .then(async (session: Session) => {
          // No isMountedRef guard here: initializeAuthenticatedSession updates global stores
          // and must run even if the component unmounted (e.g., mobile deeplink handoff where
          // the browser may unmount/remount the page while Pubky Ring is open).
          try {
            await AuthController.initializeAuthenticatedSession({ session });
          } catch (error) {
            // This approval lost to another sign-in; the winner owns the page.
            if (isAuthFlowCanceled(error)) return;
            const isWrongEnvironment = isWrongEnvironmentHomeserverError(error);
            if (!isWrongEnvironment && !isAppError(error)) {
              Logger.error('Failed to persist session and check profile:', error);
            }
            toast({
              variant: 'error',
              description: isWrongEnvironment
                ? getWrongEnvironmentHomeserverMessage()
                : signInErrorCopy(error, SIGN_IN_FAILED_MESSAGE),
            });
            if (isCurrent()) {
              setUrl('');
              setIsExpired(true);
            }
          }
        })
        .catch((error: unknown) => {
          if (!isCurrent()) return;
          // Another tab can sign out while the same guest sign-in screen stays mounted.
          const cancelled = isAuthFlowCanceled(error);
          if (!cancelled) Logger.error('Authorization promise rejected:', error);

          if (cancelled || isAuthFlowExpiredError(error)) {
            setUrl('');
            setIsExpired(true);
            return;
          }

          toast({
            variant: 'error',
            description: ui('authorizationFailedTryAgain'),
          });
        });

      if (!isCurrent()) return;
      setUrl(authorizationUrl ?? '');
    } catch (error) {
      if (!isAppError(error)) Logger.error('Failed to generate auth URL:', error);
      if (!isCurrent()) return;
      setIsExpired(true);
      // Another sign-in took over while this link was being made; it owns the page.
      if (isAuthFlowCanceled(error)) return;
      toast({
        variant: 'error',
        description: signInErrorCopy(error, SIGN_IN_LINK_FAILED_MESSAGE),
      });
    } finally {
      if (isCurrent()) {
        setIsLoading(false);
      }
    }
  }, [withPrivKeys, ui]);

  const copyAuthUrl = useCallback(async (): Promise<void> => {
    if (!url) return;
    try {
      await copyToClipboard({ text: url });
    } catch (error) {
      Logger.error('Failed to copy auth URL to clipboard', error);
    }
  }, [url]);

  useEffect(() => {
    isMountedRef.current = true;

    // We intentionally do NOT cancel the auth flow on unmount. The polling must survive
    // component lifecycle changes (e.g., mobile deeplink handoff where the browser may
    // unmount/remount the component while the user is in Pubky Ring). The AuthController
    // already self-manages flow lifetime: it cancels stale flows when a new one starts
    // (getAuthUrl), on successful session init, and on sign-out.
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!autoFetch) return;
    void fetchUrl();
  }, [autoFetch, fetchUrl]);

  return {
    url,
    isLoading,
    isExpired,
    fetchUrl,
    copyAuthUrl,
  };
}
