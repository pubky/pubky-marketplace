import { ZustandGet } from '../stores.types';
import { AuthState, AuthStore } from './auth.types';

/**
 * True while account authentication is still settling (hydration, persisted or
 * host session restore, profile discovery, or logout). Callers should keep
 * auth-gated purchase actions busy/disabled rather than treating the viewer as
 * signed out.
 */
export function isAuthSessionPending(
  state: Partial<
    Pick<
      AuthState,
      | 'hasHydrated'
      | 'isRestoringSession'
      | 'isLoggingOut'
      | 'session'
      | 'sessionExport'
      | 'grantSessionRecordId'
      | 'sessionRestoreDeferred'
      | 'hasProfile'
    >
  >,
): boolean {
  const isSessionRestorePending =
    (Boolean(state.sessionExport) || Boolean(state.grantSessionRecordId)) &&
    state.session === null &&
    !state.sessionRestoreDeferred;

  return (
    state.hasHydrated === false ||
    Boolean(state.isRestoringSession) ||
    isSessionRestorePending ||
    Boolean(state.isLoggingOut) ||
    (Boolean(state.session) && state.hasProfile === null)
  );
}

// Selectors - State access functions with validation
export const createAuthSelectors = (get: ZustandGet<AuthStore>) => ({
  // call: useAuthStore((state) => state.selectCurrentUserPubky())
  selectCurrentUserPubky: () => {
    const pubky = get().currentUserPubky;
    if (pubky === null) {
      throw new Error('Current user pubky is not available. User may not be authenticated.');
    }
    return pubky;
  },

  /**
   * User is authenticated when they have a valid session
   */
  selectIsAuthenticated: () => {
    const state = get();
    return state.session !== null;
  },

  /**
   * Selects the current session
   */
  selectSession: () => get().session,
});
