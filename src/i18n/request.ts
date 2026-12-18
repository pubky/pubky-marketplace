import { cookies, headers } from 'next/headers';
import { getRequestConfig } from 'next-intl/server';
import { getLocale as getDeploymentLocale } from '@/libs/runtime-config/runtime-config';
import { type Language, LANGUAGE_COOKIE, resolveLanguage } from './locales';

// A dynamic path would also bundle catalogs that are not available for release.
const loadCatalog = {
  'en-US': () => import('../../messages/en-US.json'),
  'pt-PT': () => import('../../messages/pt-PT.json'),
  es: () => import('../../messages/es.json'),
  tr: () => import('../../messages/tr.json'),
  id: () => import('../../messages/id.json'),
} satisfies Record<Language, () => Promise<unknown>>;

export default getRequestConfig(async () => {
  const [cookieStore, requestHeaders] = await Promise.all([cookies(), headers()]);
  const locale = resolveLanguage(
    cookieStore.get(LANGUAGE_COOKIE)?.value,
    requestHeaders.get('accept-language'),
    getDeploymentLocale(),
  );
  return { locale, timeZone: 'UTC', messages: (await loadCatalog[locale]()).default };
});
