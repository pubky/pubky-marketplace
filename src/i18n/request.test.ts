import { expect, it, vi } from 'vitest';
import portuguese from '../../messages/pt-PT.json';
import getRequestConfig from './request';

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => new Headers({ 'Accept-Language': 'fr-FR' }),
}));
vi.mock('next-intl/server', () => ({ getRequestConfig: (configure: unknown) => configure }));
vi.mock('@/libs/runtime-config/runtime-config', () => ({ getLocale: () => 'pt_PT' }));

it('loads the deployment catalog on requests without a supported preference', async () => {
  const config = await getRequestConfig({ requestLocale: Promise.resolve(undefined) });
  expect(config.locale).toBe('pt-PT');
  expect(config.messages?.Language).toEqual(portuguese.Language);
});
