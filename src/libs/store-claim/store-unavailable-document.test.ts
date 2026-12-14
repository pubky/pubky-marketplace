import { describe, expect, it } from 'vitest';
import type { Language } from '@/i18n/locales';
import english from '../../../messages/en-US.json';
import spanish from '../../../messages/es.json';
import indonesian from '../../../messages/id.json';
import portuguese from '../../../messages/pt-PT.json';
import turkish from '../../../messages/tr.json';
import {
  renderStoreUnavailableHtml,
  STORE_UNAVAILABLE_HTML,
  STORE_UNAVAILABLE_MESSAGE,
  STORE_UNAVAILABLE_TITLE,
} from './store-unavailable-document';

const CATALOGS: Array<[Language, typeof english]> = [
  ['en-US', english],
  ['pt-PT', portuguese],
  ['es', spanish],
  ['tr', turkish],
  ['id', indonesian],
];

describe('STORE_UNAVAILABLE_HTML', () => {
  it('renders the served English 503 copy with noindex and rem-scaled spacing', () => {
    expect(STORE_UNAVAILABLE_HTML).toBe(renderStoreUnavailableHtml('en-US'));
    expect(STORE_UNAVAILABLE_HTML).toContain('<html lang="en-US">');
    expect(STORE_UNAVAILABLE_HTML).toContain(`<title>${STORE_UNAVAILABLE_TITLE}</title>`);
    expect(STORE_UNAVAILABLE_HTML).toContain(`<h1>${STORE_UNAVAILABLE_TITLE}</h1>`);
    expect(STORE_UNAVAILABLE_HTML).toContain(`<p>${STORE_UNAVAILABLE_MESSAGE}</p>`);
    expect(STORE_UNAVAILABLE_HTML).toContain('content="noindex,nofollow"');
    expect(STORE_UNAVAILABLE_HTML).toContain('gap:.75rem;padding:0 1.5rem');
    expect(STORE_UNAVAILABLE_HTML).not.toMatch(/\dpx\b/);
  });

  it.each(CATALOGS)('renders the published catalog copy and html lang for %s', (locale, catalog) => {
    const html = renderStoreUnavailableHtml(locale);

    expect(html).toContain(`<html lang="${locale}">`);
    expect(html).toContain(`<title>${catalog.StoreClaim.unavailableTitle}</title>`);
    expect(html).toContain(`<h1>${catalog.StoreClaim.unavailableTitle}</h1>`);
    expect(html).toContain(`<p>${catalog.StoreClaim.unavailableMessage}</p>`);
    expect(html).toContain('gap:.75rem;padding:0 1.5rem');
    expect(html).not.toMatch(/\dpx\b/);
  });
});
