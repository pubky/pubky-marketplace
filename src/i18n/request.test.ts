import { beforeEach, expect, it, vi } from 'vitest';
import portuguese from '../../messages/pt-PT.json';
import { LANGUAGES } from './locales';
import getRequestConfig from './request';

const request = vi.hoisted(() => ({ browser: 'fr-FR', saved: '' }));

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => ({ value: request.saved }) }),
  headers: async () => new Headers({ 'Accept-Language': request.browser }),
}));
vi.mock('next-intl/server', () => ({ getRequestConfig: (configure: unknown) => configure }));
vi.mock('@/libs/runtime-config/runtime-config', () => ({ getLocale: () => 'pt_PT' }));

beforeEach(() => {
  request.saved = '';
  request.browser = 'fr-FR';
});

it('loads European Portuguese for a Brazilian browser with a stale pt-BR cookie', async () => {
  request.saved = 'pt-BR';
  request.browser = 'pt-BR';
  const config = await getRequestConfig({ requestLocale: Promise.resolve(undefined) });
  expect(config.locale).toBe('pt-PT');
  expect(config.messages?.Language).toEqual(portuguese.Language);
});

it.each(Object.keys(LANGUAGES))('loads the matching catalog for a saved %s preference', async (locale) => {
  request.saved = locale;
  const config = await getRequestConfig({ requestLocale: Promise.resolve(undefined) });
  const { default: messages } = await import(`../../messages/${locale}.json`);
  expect(config.locale).toBe(locale);
  expect(config.messages?.Language).toEqual(messages.Language);
});

it('loads the deployment catalog on requests without a supported preference', async () => {
  const config = await getRequestConfig({ requestLocale: Promise.resolve(undefined) });
  expect(config.locale).toBe('pt-PT');
  expect(config.messages?.Language).toEqual(portuguese.Language);
});
