import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useRequireAuth } from './useRequireAuth';

const host = vi.hoisted(() => ({ request: vi.fn(() => false) }));
const toastSpy = vi.hoisted(() => vi.fn());
vi.mock('@/libs/shop-session/bridge', () => ({ requestShopHostAction: host.request }));
vi.mock('@/molecules/Toaster/toast', () => ({ toast: toastSpy }));
const mockCurrentUserPubky = vi.hoisted(() => ({
  value: null as string | null,
  session: { grant: {} } as { grant?: object } | null,
  hasProfile: true as boolean | null,
  hasHydrated: true,
  isRestoringSession: false,
  isLoggingOut: false,
  sessionExport: null as string | null,
  grantSessionRecordId: null as string | null,
  sessionRestoreDeferred: false,
}));
const mockSetShowSignInDialog = vi.hoisted(() => vi.fn());

vi.mock('@/stores/auth/auth.store', () => ({
  useAuthStore: Object.assign(
    (selector: (state: { currentUserPubky: string | null }) => unknown) =>
      selector({ ...mockCurrentUserPubky, currentUserPubky: mockCurrentUserPubky.value }),
    {
      getState: () => ({
        ...mockCurrentUserPubky,
        currentUserPubky: mockCurrentUserPubky.value,
        setShowSignInDialog: mockSetShowSignInDialog,
      }),
    },
  ),
}));

beforeEach(() => {
  vi.clearAllMocks();
  mockCurrentUserPubky.value = null;
  mockCurrentUserPubky.session = { grant: {} };
  mockCurrentUserPubky.hasProfile = true;
  mockCurrentUserPubky.hasHydrated = true;
  mockCurrentUserPubky.isRestoringSession = false;
  mockCurrentUserPubky.isLoggingOut = false;
  mockCurrentUserPubky.sessionExport = null;
  mockCurrentUserPubky.grantSessionRecordId = null;
  mockCurrentUserPubky.sessionRestoreDeferred = false;
  host.request.mockReturnValue(false);
});

describe('useRequireAuth', () => {
  describe('isAuthenticated', () => {
    it('should return false when user is not authenticated', () => {
      mockCurrentUserPubky.value = null;

      const { result } = renderHook(() => useRequireAuth());

      expect(result.current.isAuthenticated).toBe(false);
    });

    it('should return true when user is authenticated', () => {
      mockCurrentUserPubky.value = 'test-pubky-123';

      const { result } = renderHook(() => useRequireAuth());

      expect(result.current.isAuthenticated).toBe(true);
    });
  });

  describe('requireAuth', () => {
    it('should execute action and return result when user is authenticated', () => {
      mockCurrentUserPubky.value = 'test-pubky-123';
      const mockAction = vi.fn(() => 'action-result');

      const { result } = renderHook(() => useRequireAuth());

      let returnValue: string | undefined;
      act(() => {
        returnValue = result.current.requireAuth(mockAction);
      });

      expect(mockAction).toHaveBeenCalledTimes(1);
      expect(returnValue).toBe('action-result');
      expect(mockSetShowSignInDialog).not.toHaveBeenCalled();
    });

    it('should open sign in dialog and return undefined when user is not authenticated', () => {
      mockCurrentUserPubky.value = null;
      const mockAction = vi.fn(() => 'action-result');

      const { result } = renderHook(() => useRequireAuth());

      let returnValue: string | undefined;
      act(() => {
        returnValue = result.current.requireAuth(mockAction);
      });

      expect(mockAction).not.toHaveBeenCalled();
      expect(returnValue).toBeUndefined();
      expect(mockSetShowSignInDialog).toHaveBeenCalledWith(true);
    });

    it('should be memoized and not change reference when dependencies stay the same', () => {
      mockCurrentUserPubky.value = 'test-pubky-123';

      const { result, rerender } = renderHook(() => useRequireAuth());
      const firstRequireAuth = result.current.requireAuth;

      rerender();

      expect(result.current.requireAuth).toBe(firstRequireAuth);
    });
  });
});

it('does not treat a retained legacy identity as authority', () => {
  mockCurrentUserPubky.value = 'retained-pubky';
  mockCurrentUserPubky.session = null;
  const action = vi.fn();
  const { result } = renderHook(() => useRequireAuth());
  act(() => result.current.requireAuth(action));
  expect(action).not.toHaveBeenCalled();
  expect(result.current.isAuthenticated).toBe(false);
  expect(mockSetShowSignInDialog).toHaveBeenCalledWith(true);
});

it('requests App-owned sign-in and shows feedback for a hosted action without authority', () => {
  mockCurrentUserPubky.value = 'retained-pubky';
  mockCurrentUserPubky.session = null;
  host.request.mockReturnValue(true);
  mockSetShowSignInDialog.mockClear();
  const { result } = renderHook(() => useRequireAuth());
  act(() => result.current.requireAuth(vi.fn()));
  expect(host.request).toHaveBeenCalledWith('request-login');
  expect(mockSetShowSignInDialog).not.toHaveBeenCalled();
  expect(toastSpy).toHaveBeenCalledWith({
    variant: 'info',
    description: 'Sign in to Pubky App to continue.',
  });
});

it.each([
  [
    'isRestoringSession',
    () => {
      mockCurrentUserPubky.isRestoringSession = true;
    },
  ],
  [
    'hasHydrated=false',
    () => {
      mockCurrentUserPubky.hasHydrated = false;
    },
  ],
  [
    'pending grant restore',
    () => {
      mockCurrentUserPubky.session = null;
      mockCurrentUserPubky.grantSessionRecordId = 'grant-1';
    },
  ],
  [
    'profile discovery pending',
    () => {
      mockCurrentUserPubky.hasProfile = null;
    },
  ],
  [
    'isLoggingOut',
    () => {
      mockCurrentUserPubky.isLoggingOut = true;
    },
  ],
] as const)('surfaces restoring feedback instead of dropping or requesting login while %s', (_, setPending) => {
  mockCurrentUserPubky.value = 'restoring-pubky';
  setPending();
  host.request.mockReturnValue(true);
  const action = vi.fn();
  const { result } = renderHook(() => useRequireAuth());

  act(() => result.current.requireAuth(action));

  expect(action).not.toHaveBeenCalled();
  expect(host.request).not.toHaveBeenCalled();
  expect(mockSetShowSignInDialog).not.toHaveBeenCalled();
  expect(toastSpy).toHaveBeenCalledWith({
    variant: 'info',
    description: 'Restoring your session. Try again in a moment.',
  });
});

it('treats hasProfile=false with a live grant session as unauthenticated (not restoring) and requests sign-in', () => {
  mockCurrentUserPubky.value = 'incomplete-profile-pubky';
  mockCurrentUserPubky.session = { grant: {} };
  mockCurrentUserPubky.hasProfile = false;
  const action = vi.fn();

  const { result } = renderHook(() => useRequireAuth());

  expect(result.current.isAuthenticated).toBe(false);
  act(() => result.current.requireAuth(action));

  expect(action).not.toHaveBeenCalled();
  expect(mockSetShowSignInDialog).toHaveBeenCalledWith(true);
  expect(toastSpy).not.toHaveBeenCalled();
});

it('treats a non-null grantless session as unauthenticated (not restoring) and requests sign-in', () => {
  mockCurrentUserPubky.value = 'cookie-only-pubky';
  mockCurrentUserPubky.session = {};
  mockCurrentUserPubky.hasProfile = true;
  host.request.mockReturnValue(true);
  const action = vi.fn();

  const { result } = renderHook(() => useRequireAuth());

  expect(result.current.isAuthenticated).toBe(false);
  act(() => result.current.requireAuth(action));

  expect(action).not.toHaveBeenCalled();
  expect(host.request).toHaveBeenCalledWith('request-login');
  expect(mockSetShowSignInDialog).not.toHaveBeenCalled();
  expect(toastSpy).toHaveBeenCalledWith({
    variant: 'info',
    description: 'Sign in to Pubky App to continue.',
  });
});
