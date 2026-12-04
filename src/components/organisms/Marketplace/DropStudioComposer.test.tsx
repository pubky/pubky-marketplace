import { render as renderElement, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactElement } from 'react';
import { useForm } from 'react-hook-form';
import { describe, expect, it, vi } from 'vitest';
import { type DropStudioData, dropStudioDefaults, dropStudioSchema } from '@/hooks/useDropStudio/useDropStudio.types';
import { useLocalizedFormResolver } from '@/i18n/useLocalizedFormResolver';
import english from '../../../../messages/en-US.json';
import turkish from '../../../../messages/tr.json';
import { DropStudioComposer } from './DropStudioComposer';

vi.mock('./DropStudioPreviewCard', () => ({
  DropStudioPreviewCard: () => <div data-testid="drop-preview" />,
}));

vi.unmock('next-intl');

function render(element: ReactElement, locale: 'en-US' | 'tr' = 'en-US') {
  return renderElement(
    <NextIntlClientProvider locale={locale} messages={locale === 'tr' ? turkish : english} timeZone="UTC">
      {element}
    </NextIntlClientProvider>,
  );
}

function Harness({
  valid,
  withEnd = false,
  scheduled = false,
  overrides = {},
}: {
  valid: boolean;
  withEnd?: boolean;
  scheduled?: boolean;
  overrides?: Partial<DropStudioData>;
}) {
  const form = useForm<DropStudioData>({
    defaultValues: valid
      ? {
          ...dropStudioDefaults,
          title: 'Winter capsule',
          listingIds: ['item1'],
          startsAtLocal: '2026-09-20T10:00',
          endsAtLocal: withEnd ? '2026-09-21T10:00' : '',
          totalQuantity: '10',
          ...overrides,
        }
      : {
          ...dropStudioDefaults,
          listingIds: ['item1'],
          startsAtLocal: '2026-09-20T10:00',
          totalQuantity: '0',
        },
    mode: 'onBlur',
    resolver: useLocalizedFormResolver(dropStudioSchema),
  });
  const publish = async () => {
    await form.handleSubmit(
      () => undefined,
      () => undefined,
    )();
  };
  return (
    <DropStudioComposer
      studio={{
        form,
        listings: [
          {
            listing_id: 'item1',
            record: {
              title: 'Numbered print',
              media: [],
              sale: { format: 'fixed_price', unitPrice: { amountMinor: 100, currency: 'USD', exponent: 2 } },
            },
          } as never,
        ],
        catalog: 'loaded',
        retryCatalog: () => undefined,
        isDurable: true,
        registration: { item1: 'registered' },
        registerListing: async () => undefined,
        publishStatus: scheduled ? { record: 'ok', sync: 'ok' } : { record: 'idle', sync: 'idle' },
        publishErrors: [],
        publishedDropId: null,
        publish,
        retrySync: async () => undefined,
      }}
    />
  );
}

describe('DropStudioComposer publish guidance', () => {
  it.each(['en-US', 'pt-BR', 'pt-PT', 'es', 'tr', 'id'])(
    'shows the localized schema errors when publishing in %s',
    async (locale) => {
      Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
      const { default: messages } = await import(`../../../../messages/${locale}.json`);
      const user = userEvent.setup();
      const scenarios = [
        {
          overrides: {
            title: 'x'.repeat(121),
            description: 'x'.repeat(2001),
            startsAtLocal: '',
            endsAtLocal: '2026-02-30T10:00',
            totalQuantity: '1000001',
            perBuyerLimit: '101',
          },
          keys: [
            'dropTitleLimit',
            'dropDescriptionLimit',
            'dropLaunchTimeRequired',
            'dropEndTimeInvalid',
            'dropQuantityLimit',
            'dropBuyerLimitMaximum',
          ],
        },
        {
          overrides: { listingIds: Array(21).fill('item1'), startsAtLocal: '2026-02-30T10:00', perBuyerLimit: '0' },
          keys: ['dropListingsLimit', 'dropLaunchTimeInvalid', 'dropBuyerLimitPositive'],
        },
      ];
      for (const { overrides, keys } of scenarios) {
        const view = renderElement(
          <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
            <Harness valid overrides={overrides} />
          </NextIntlClientProvider>,
        );
        await user.click(screen.getByRole('button', { name: messages.DropStudioComposer.publishDrop }));
        for (const key of keys) {
          expect(messages.Validation[key]).toBeTypeOf('string');
          expect(
            (await screen.findAllByText(messages.Validation[key], { normalizer: (value) => value.trim() })).length,
          ).toBeGreaterThan(0);
        }
        view.unmount();
      }
    },
  );

  it('reports successful registration when the scheduled badge is translated', () => {
    render(<Harness valid scheduled />, 'tr');
    expect(screen.getByText(turkish.DropStudioComposer.scheduled)).toBeInTheDocument();
    expect(screen.getByText(turkish.DropStudioComposer.theDropIsRegisteredAndWaitingForThe)).toBeInTheDocument();
    expect(screen.queryByText(turkish.DropStudioComposer.theDropIsNotRegisteredWithTheService)).not.toBeInTheDocument();
  });

  it('renders the optional end empty by default', () => {
    render(<Harness valid />);

    expect(screen.getByLabelText('End (optional — empty runs until sell-out or cancel)')).toHaveValue('');
    expect(screen.queryByRole('button', { name: 'Clear' })).not.toBeInTheDocument();
  });

  it('clears an explicit end time', async () => {
    const user = userEvent.setup();
    render(<Harness valid withEnd />);

    expect(screen.getByLabelText('End (optional — empty runs until sell-out or cancel)')).toHaveValue(
      '2026-09-21T10:00',
    );
    await user.click(screen.getByRole('button', { name: 'Clear' }));

    expect(screen.getByLabelText('End (optional — empty runs until sell-out or cancel)')).toHaveValue('');
    expect(screen.queryByRole('button', { name: 'Clear' })).not.toBeInTheDocument();
  });

  it('scrolls and focuses the first invalid field and links the outstanding fields', async () => {
    const user = userEvent.setup();
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView });
    render(<Harness valid={false} />);

    await user.click(screen.getByRole('button', { name: 'Publish drop' }));

    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center' });
    expect(document.activeElement).toHaveAttribute('id', 'title');
    expect(screen.getByText('Required to publish')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Drop title' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Total quantity' })).toBeInTheDocument();
  });

  it('shows no required summary for a valid form', async () => {
    const user = userEvent.setup();
    render(<Harness valid />);

    await user.click(screen.getByRole('button', { name: 'Publish drop' }));

    expect(screen.queryByText('Required to publish')).not.toBeInTheDocument();
  });
});
