import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LANGUAGE_COOKIE } from '@/i18n/locales';
import portuguese from '../../../../../messages/pt-PT.json';
import { LanguageSelector } from './LanguageSelector';

vi.unmock('next-intl');
const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

describe('Language selector in Settings', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
  });
  afterEach(() => {
    refresh.mockClear();
    document.cookie = LANGUAGE_COOKIE + '=; Path=/; Max-Age=0';
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    vi.unstubAllGlobals();
  });

  it.each([false, true])('persists a choice at the origin root (compact guest control: %s)', async (compact) => {
    vi.stubGlobal('BroadcastChannel', undefined);
    render(
      <NextIntlClientProvider locale="pt-PT" messages={portuguese} timeZone="UTC">
        <LanguageSelector compact={compact} />
      </NextIntlClientProvider>,
    );
    const trigger = screen.getByRole('combobox', { name: /Selecionar idioma/ });
    if (!compact) expect(trigger).toHaveTextContent('Português (Portugal)');
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const options = screen.getAllByRole('option');
    expect(
      options.map((option) => option.querySelector('[lang]')?.previousElementSibling?.textContent).filter(Boolean),
    ).toEqual(['🇺🇸', '🇵🇹', '🇪🇸', '🇹🇷', '🇮🇩']);
    expect(screen.queryByRole('option', { name: 'Português (Brasil)' })).not.toBeInTheDocument();
    const choice = screen.getByRole('option', { name: 'Español' });
    expect(choice).toHaveClass('cursor-pointer');
    expect(trigger).toHaveClass('cursor-pointer');
    fireEvent.click(choice);
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith('/api/language', expect.objectContaining({ body: JSON.stringify('es') })),
    );
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it.each([false, true])('opens a phone sheet and marks the active language (compact: %s)', async (compact) => {
    vi.stubGlobal('innerWidth', 390);
    vi.stubGlobal('BroadcastChannel', undefined);
    render(
      <NextIntlClientProvider locale="pt-PT" messages={portuguese} timeZone="UTC">
        <LanguageSelector compact={compact} />
      </NextIntlClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /Selecionar idioma/ }));
    const sheet = screen.getByRole('dialog', { name: /Selecionar idioma/ });
    expect(within(sheet).getByRole('button', { name: 'Português (Portugal)', pressed: true })).toHaveTextContent('🇵🇹');
    expect(within(sheet).queryByRole('button', { name: 'Português (Brasil)' })).not.toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Türkçe' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith('/api/language', expect.objectContaining({ body: JSON.stringify('tr') })),
    );
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it.each([false, true])(
    'remembers the current browser language when explicitly selected on a phone (compact: %s)',
    async (compact) => {
      vi.stubGlobal('innerWidth', 390);
      render(
        <NextIntlClientProvider locale="pt-PT" messages={portuguese} timeZone="UTC">
          <LanguageSelector compact={compact} />
        </NextIntlClientProvider>,
      );
      expect(document.cookie).not.toContain(LANGUAGE_COOKIE + '=');
      fireEvent.click(screen.getByRole('button', { name: /Selecionar idioma/ }));
      fireEvent.click(
        within(screen.getByRole('dialog')).getByRole('button', { name: 'Português (Portugal)', pressed: true }),
      );
      await waitFor(() =>
        expect(fetch).toHaveBeenCalledWith('/api/language', expect.objectContaining({ body: JSON.stringify('pt-PT') })),
      );
      expect(refresh).not.toHaveBeenCalled();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    },
  );
});
