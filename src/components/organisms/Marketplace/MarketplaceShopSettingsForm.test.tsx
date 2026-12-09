import { zodResolver } from '@hookform/resolvers/zod';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useForm } from 'react-hook-form';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type MarketplaceShopSettingsData,
  marketplaceShopSettingsDefaults,
  marketplaceShopSettingsSchema,
} from '@/hooks/useMarketplaceShopSettings/useMarketplaceShopSettings.types';
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard/useUnsavedChangesGuard';
import { UnsavedChangesDialog } from '@/molecules/Marketplace/UnsavedChangesDialog';
import { setStoreSeller } from '@/test-utils/store-mode';
import { asOpaque } from '@/test-utils/type-assertions';
import { type MarketplaceShopSettings, MarketplaceShopSettingsFormView } from './MarketplaceShopSettingsForm';

const SOLO_SELLER = 'ybndrfg8ejkmcpqxot1uwisza345h769ybndrfg8ejkmcpqxot1u';

vi.mock('@/hooks/useSellerAnnualLimit/useSellerAnnualLimit', () => ({
  useSellerAnnualLimit: () => ({ status: 'idle' }),
}));

const slot = {
  previewUrl: null,
  hasImage: false,
  error: null,
  inputRef: { current: null },
  choose: vi.fn(),
  onInputChange: vi.fn(),
  remove: vi.fn(),
};

function Harness({
  sellerStatus,
  seed = {
    countryCode: 'CH',
    shippingPolicy: 'Ships within a week.',
    returnPolicy: 'Returns within 14 days.',
  },
}: {
  sellerStatus: MarketplaceShopSettingsData['sellerStatus'];
  seed?: Partial<MarketplaceShopSettingsData>;
}) {
  const form = useForm<MarketplaceShopSettingsData>({
    resolver: zodResolver(marketplaceShopSettingsSchema),
    defaultValues: { ...marketplaceShopSettingsDefaults, name: 'Quiet Shop', ...seed, sellerStatus },
  });
  const settings = asOpaque<MarketplaceShopSettings>({
    isLoading: false,
    loadError: null,
    hasShop: true,
    revision: 3,
    isSaving: false,
    reload: vi.fn(),
    avatar: slot,
    banner: slot,
    form,
    submit: async () => {
      let valid = false;
      await form.handleSubmit(() => {
        valid = true;
      })();
      return valid;
    },
  });
  return <MarketplaceShopSettingsFormView settings={settings} />;
}

describe('MarketplaceShopSettingsForm declaration', () => {
  it('moves focus to the declaration when a save is attempted without one', async () => {
    const user = userEvent.setup();
    render(<Harness sellerStatus="" />);

    await user.click(screen.getByRole('button', { name: 'Save storefront' }));

    expect(await screen.findByText(/Choose whether you sell as a private individual/)).toBeInTheDocument();
    const group = screen.getByRole('radiogroup', { name: 'How do you sell?' });
    expect(group.contains(document.activeElement)).toBe(true);
  });

  it('does not take focus when the declaration is already made', async () => {
    const user = userEvent.setup();
    render(<Harness sellerStatus="private" />);

    await user.click(screen.getByRole('button', { name: 'Save storefront' }));

    expect(screen.queryByText(/Choose whether you sell as a private individual/)).not.toBeInTheDocument();
  });

  it('asks for a country and both policies on a new shop instead of publishing suggestions', async () => {
    const user = userEvent.setup();
    render(<Harness sellerStatus="private" seed={{}} />);

    expect(screen.getByLabelText('Country')).toHaveValue('');
    expect(screen.getByLabelText('Country')).toHaveAttribute('placeholder', 'Two-letter code');
    expect(screen.getByLabelText('Shipping policy')).toHaveValue('');
    expect(screen.getByLabelText('Shipping policy')).toHaveAttribute(
      'placeholder',
      'e.g. Ships within three business days.',
    );
    expect(screen.getByLabelText('Return policy')).toHaveValue('');
    expect(screen.getByLabelText('Return policy')).toHaveAttribute(
      'placeholder',
      'e.g. Returns accepted within 30 days unless marked final sale.',
    );

    await user.click(screen.getByRole('button', { name: 'Save storefront' }));

    expect(await screen.findByText('Country is required.')).toBeInTheDocument();
    expect(screen.getByText('Shipping policy is required.')).toBeInTheDocument();
    expect(screen.getByText('Return policy is required.')).toBeInTheDocument();
  });

  it('saves once the seller has typed a country and the policies', async () => {
    const user = userEvent.setup();
    render(<Harness sellerStatus="private" seed={{}} />);

    await user.type(screen.getByLabelText('Country'), 'ch');
    await user.type(screen.getByLabelText('Shipping policy'), 'Ships within a week.');
    await user.type(screen.getByLabelText('Return policy'), 'Returns within 14 days.');
    await user.click(screen.getByRole('button', { name: 'Save storefront' }));

    expect(screen.queryByText('Country is required.')).not.toBeInTheDocument();
    expect(screen.queryByText('Shipping policy is required.')).not.toBeInTheDocument();
  });

  it('does not offer Not specified in Marketplace mode', () => {
    render(<Harness sellerStatus="" />);

    expect(screen.queryByRole('radio', { name: /Not specified/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole('radio')).toHaveLength(2);
  });

  it('requires declaration and policies on an existing undeclared shop in Marketplace mode', async () => {
    const user = userEvent.setup();
    render(<Harness sellerStatus="" seed={{ countryCode: 'CH', shippingPolicy: '', returnPolicy: '' }} />);

    expect(screen.queryByRole('radio', { name: /Not specified/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save storefront' }));

    expect(await screen.findByText('Shipping policy is required.')).toBeInTheDocument();
    expect(screen.getByText('Return policy is required.')).toBeInTheDocument();
    expect(screen.getByText(/Choose whether you sell as a private individual/)).toBeInTheDocument();
  });

  it('does not invoke onSaved if the form unmounts while save is in flight', async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    let resolveSubmit!: (value: boolean) => void;

    const AsyncHarness = () => {
      const form = useForm<MarketplaceShopSettingsData>({
        resolver: zodResolver(marketplaceShopSettingsSchema),
        defaultValues: {
          ...marketplaceShopSettingsDefaults,
          name: 'Quiet Shop',
          countryCode: 'CH',
          shippingPolicy: 'Ships within a week.',
          returnPolicy: 'Returns within 14 days.',
          sellerStatus: 'private',
        },
      });
      const settings = asOpaque<MarketplaceShopSettings>({
        isLoading: false,
        loadError: null,
        hasShop: true,
        revision: 3,
        isSaving: false,
        reload: vi.fn(),
        avatar: slot,
        banner: slot,
        form,
        submit: () =>
          new Promise<boolean>((resolve) => {
            resolveSubmit = resolve;
          }),
      });
      return <MarketplaceShopSettingsFormView settings={settings} onSaved={onSaved} />;
    };

    const { unmount } = render(<AsyncHarness />);
    await user.click(screen.getByRole('button', { name: 'Save storefront' }));
    unmount();

    await act(async () => {
      resolveSubmit(true);
    });
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('does not invoke onSaved if route navigation occurs while save is in flight', async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    let resolveSubmit!: (value: boolean) => void;
    const originalPathname = window.location.pathname;

    const AsyncHarness = () => {
      const form = useForm<MarketplaceShopSettingsData>({
        resolver: zodResolver(marketplaceShopSettingsSchema),
        defaultValues: {
          ...marketplaceShopSettingsDefaults,
          name: 'Quiet Shop',
          countryCode: 'CH',
          shippingPolicy: 'Ships within a week.',
          returnPolicy: 'Returns within 14 days.',
          sellerStatus: 'private',
        },
      });
      const settings = asOpaque<MarketplaceShopSettings>({
        isLoading: false,
        loadError: null,
        hasShop: true,
        revision: 3,
        isSaving: false,
        reload: vi.fn(),
        avatar: slot,
        banner: slot,
        form,
        submit: () =>
          new Promise<boolean>((resolve) => {
            resolveSubmit = resolve;
          }),
      });
      return <MarketplaceShopSettingsFormView settings={settings} onSaved={onSaved} />;
    };

    try {
      window.history.replaceState({}, '', '/marketplace/my-shop');
      render(<AsyncHarness />);
      await user.click(screen.getByRole('button', { name: 'Save storefront' }));
      window.history.pushState({}, '', '/marketplace/dashboard');

      await act(async () => {
        resolveSubmit(true);
      });
      expect(onSaved).not.toHaveBeenCalled();
    } finally {
      window.history.replaceState({}, '', originalPathname);
    }
  });

  describe('Solo shop mode', () => {
    afterEach(() => {
      setStoreSeller(undefined);
    });

    it('saves without a seller declaration or shipping and return policies', async () => {
      setStoreSeller(SOLO_SELLER);
      const user = userEvent.setup();
      const onSaved = vi.fn();
      const HarnessWithCallback = () => {
        const form = useForm<MarketplaceShopSettingsData>({
          resolver: zodResolver(marketplaceShopSettingsSchema),
          defaultValues: { ...marketplaceShopSettingsDefaults, name: 'Solo Shop', countryCode: 'US' },
        });
        const settings = asOpaque<MarketplaceShopSettings>({
          isLoading: false,
          loadError: null,
          hasShop: true,
          revision: 1,
          isSaving: false,
          reload: vi.fn(),
          avatar: slot,
          banner: slot,
          form,
          submit: async () => {
            let valid = false;
            await form.handleSubmit(() => {
              valid = true;
            })();
            return valid;
          },
        });
        return <MarketplaceShopSettingsFormView settings={settings} onSaved={onSaved} />;
      };

      render(<HarnessWithCallback />);
      expect(screen.getByRole('radio', { name: /Not specified/ })).toBeChecked();
      await user.click(screen.getByRole('button', { name: 'Save storefront' }));

      expect(onSaved).toHaveBeenCalledOnce();
      expect(screen.queryByText(/Choose whether you sell as a private individual/)).not.toBeInTheDocument();
      expect(screen.queryByText('Shipping policy is required.')).not.toBeInTheDocument();
      expect(screen.queryByText('Return policy is required.')).not.toBeInTheDocument();
    });

    it.each(['private', 'trader'] as const)(
      'clears a saved %s seller declaration via Not specified, reopens as unset, and allows re-declaring',
      async (initialStatus) => {
        setStoreSeller(SOLO_SELLER);
        const user = userEvent.setup();
        const savedStatuses: MarketplaceShopSettingsData['sellerStatus'][] = [];

        const ClearingHarness = ({ sellerStatus }: { sellerStatus: MarketplaceShopSettingsData['sellerStatus'] }) => {
          const form = useForm<MarketplaceShopSettingsData>({
            resolver: zodResolver(marketplaceShopSettingsSchema),
            defaultValues: { ...marketplaceShopSettingsDefaults, name: 'Solo Shop', countryCode: 'US', sellerStatus },
          });
          const settings = asOpaque<MarketplaceShopSettings>({
            isLoading: false,
            loadError: null,
            hasShop: true,
            revision: 3,
            isSaving: false,
            isDirty: form.formState.isDirty,
            reload: vi.fn(),
            avatar: slot,
            banner: slot,
            form,
            submit: async () => {
              let valid = false;
              await form.handleSubmit((data) => {
                savedStatuses.push(data.sellerStatus);
                form.reset({ ...data, confirmPrivateStatus: false });
                valid = true;
              })();
              return valid;
            },
          });
          const leaveGuard = useUnsavedChangesGuard(settings.isDirty);
          return (
            <>
              <a href="/marketplace/dashboard">Back to My shop</a>
              <MarketplaceShopSettingsFormView settings={settings} />
              <UnsavedChangesDialog
                open={leaveGuard.pendingLink !== null}
                subject="storefront"
                onStay={leaveGuard.stay}
                onLeave={leaveGuard.leave}
              />
            </>
          );
        };

        const { unmount } = render(<ClearingHarness sellerStatus={initialStatus} />);
        const initialRadio = screen.getByRole('radio', {
          name: initialStatus === 'private' ? /private individual/i : /as a business/i,
        });
        expect(initialRadio).toBeChecked();
        expect(screen.getByRole('radio', { name: /Not specified/ })).not.toBeChecked();

        await user.click(screen.getByRole('radio', { name: /Not specified/ }));
        expect(screen.getByRole('radio', { name: /Not specified/ })).toBeChecked();

        // Unsaved clear triggers navigation guard before saving.
        const link = screen.getByRole('link', { name: 'Back to My shop' });
        const followed = vi.fn();
        const onClick = (event: Event) => {
          if (event.target === link) {
            event.preventDefault();
            followed();
          }
        };
        document.addEventListener('click', onClick);
        await user.click(link);
        expect(await screen.findByTestId('unsaved-changes-dialog')).toBeInTheDocument();
        expect(followed).not.toHaveBeenCalled();
        await user.click(screen.getByRole('button', { name: 'Keep editing' }));
        await waitFor(() => expect(screen.queryByTestId('unsaved-changes-dialog')).not.toBeInTheDocument());

        await user.click(screen.getByRole('button', { name: 'Save storefront' }));
        expect(savedStatuses).toEqual(['']);

        // Post-save reset clears dirty state so navigation proceeds without warning.
        await user.click(link);
        expect(screen.queryByTestId('unsaved-changes-dialog')).not.toBeInTheDocument();
        expect(followed).toHaveBeenCalledTimes(1);
        document.removeEventListener('click', onClick);

        unmount();
        render(<ClearingHarness sellerStatus={savedStatuses[0]} />);
        expect(screen.getByRole('radio', { name: /Not specified/ })).toBeChecked();

        const redeclareStatus = initialStatus === 'private' ? 'trader' : 'private';
        await user.click(
          screen.getByRole('radio', {
            name: redeclareStatus === 'private' ? /private individual/i : /as a business/i,
          }),
        );
        await user.click(screen.getByRole('button', { name: 'Save storefront' }));
        expect(savedStatuses).toEqual(['', redeclareStatus]);
      },
    );
  });
});
