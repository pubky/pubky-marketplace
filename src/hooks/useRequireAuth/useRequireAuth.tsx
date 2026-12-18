'use client';

import { useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { requestShopHostAction } from '@/libs/shop-session/bridge';
import { toast } from '@/molecules/Toaster/toast';
import { isAuthSessionPending } from '@/stores/auth/auth.selectors';
import { useAuthStore } from '@/stores/auth/auth.store';
import type { AuthState } from '@/stores/auth/auth.types';
import type { UseRequireAuthResult } from './useRequireAuth.types';

/**
 * Hook for handling authentication requirements in components.
 *
 * Provides:
 * - `isAuthenticated`: boolean indicating if user is logged in
 * - `requireAuth`: wrapper function that either executes the action or surfaces
 *   session-restore / sign-in feedback
 *
 * The sign-in dialog state is managed globally in authStore.
 * DialogSignIn should be rendered once in the app layout, not in individual components.
 */
function hasAccountAuthority(state: AuthState): boolean {
  return Boolean(
    state.currentUserPubky && state.session?.grant && state.hasProfile === true && !isAuthSessionPending(state),
  );
}

export function useRequireAuth(): UseRequireAuthResult {
  const ui = useTranslations('useRequireAuth');
  const isAuthenticated = useAuthStore(hasAccountAuthority);

  const requireAuth = useCallback(
    <T,>(action: () => T): T | undefined => {
      // Use getState() directly to avoid stale closure - auth state may change between
      // when this callback is created and when it's executed (e.g., user logs in/out)
      const state = useAuthStore.getState();
      if (hasAccountAuthority(state)) {
        return action();
      }
      if (isAuthSessionPending(state)) {
        toast({ variant: 'info', description: ui('restoringSessionTryAgain') });
        return undefined;
      }
      if (requestShopHostAction('request-login')) {
        toast({ variant: 'info', description: ui('continueInPubkyAppToSignIn') });
        return undefined;
      }
      state.setShowSignInDialog(true);
      return undefined;
    },
    [ui],
  );

  return {
    isAuthenticated,
    requireAuth,
  };
}
