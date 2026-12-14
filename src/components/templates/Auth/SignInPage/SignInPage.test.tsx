import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOSTED_SIGN_IN_MESSAGE } from '@/libs/auth/sign-in-error-copy';
import { requestShopHostAction } from '@/libs/shop-session/bridge';
import { useIsShopHosted } from '@/providers/ShopHostSessionProvider/ShopHostSessionProvider';
import { setStoreState } from '@/test-utils/store-mode';
import { SignInPage } from './SignInPage';

vi.mock('@/providers/ShopHostSessionProvider/ShopHostSessionProvider', () => ({ useIsShopHosted: vi.fn() }));
vi.mock('@/libs/shop-session/bridge', () => ({ requestShopHostAction: vi.fn().mockReturnValue(true) }));
vi.mock('@/organisms/SignIn/SignIn', () => ({
  SignInContent: ({ showPassport = true }: { showPassport?: boolean }) => (
    <div data-testid="standalone-sign-in" data-show-passport={String(showPassport)} />
  ),
  SignInFooter: () => null,
}));
vi.mock('@/organisms/SignInNavigation/SignInNavigation', () => ({ SignInNavigation: () => null }));

beforeEach(() => {
  vi.mocked(requestShopHostAction).mockClear();
  setStoreState({ kind: 'off' });
});

afterEach(() => {
  setStoreState({ kind: 'off' });
});

describe('SignInPage', () => {
  it('renders the Shop sign-in with Passport enabled when the Shop is not embedded or unclaimed', () => {
    vi.mocked(useIsShopHosted).mockReturnValue(false);
    render(<SignInPage />);

    expect(screen.getByTestId('standalone-sign-in')).toHaveAttribute('data-show-passport', 'true');
    expect(screen.queryByRole('button', { name: 'Continue in Pubky App' })).not.toBeInTheDocument();
  });

  it('hides Passport on /sign-in when the store is unclaimed', () => {
    vi.mocked(useIsShopHosted).mockReturnValue(false);
    setStoreState({ kind: 'unclaimed', claimMode: true });
    render(<SignInPage />);

    expect(screen.getByTestId('standalone-sign-in')).toHaveAttribute('data-show-passport', 'false');
  });

  it('hands sign-in to Pubky App on a tap when embedded, without starting a Shop sign-in', async () => {
    vi.mocked(useIsShopHosted).mockReturnValue(true);
    render(<SignInPage />);

    expect(screen.queryByTestId('standalone-sign-in')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(HOSTED_SIGN_IN_MESSAGE);
    expect(requestShopHostAction).not.toHaveBeenCalled();

    await userEvent.setup().click(screen.getByRole('button', { name: 'Continue in Pubky App' }));
    expect(requestShopHostAction).toHaveBeenCalledExactlyOnceWith('request-login');
  });
});
