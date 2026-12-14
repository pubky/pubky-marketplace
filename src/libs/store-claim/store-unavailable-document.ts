import type { Language } from '@/i18n/locales';
import english from '../../../messages/en-US.json';
import spanish from '../../../messages/es.json';
import indonesian from '../../../messages/id.json';
import portuguese from '../../../messages/pt-PT.json';
import turkish from '../../../messages/tr.json';

type StoreUnavailableCopy = {
  title: string;
  message: string;
};

const STORE_UNAVAILABLE_COPY: Record<Language, StoreUnavailableCopy> = {
  'en-US': {
    title: english.StoreClaim.unavailableTitle,
    message: english.StoreClaim.unavailableMessage,
  },
  'pt-PT': {
    title: portuguese.StoreClaim.unavailableTitle,
    message: portuguese.StoreClaim.unavailableMessage,
  },
  es: {
    title: spanish.StoreClaim.unavailableTitle,
    message: spanish.StoreClaim.unavailableMessage,
  },
  tr: {
    title: turkish.StoreClaim.unavailableTitle,
    message: turkish.StoreClaim.unavailableMessage,
  },
  id: {
    title: indonesian.StoreClaim.unavailableTitle,
    message: indonesian.StoreClaim.unavailableMessage,
  },
};

export const STORE_UNAVAILABLE_TITLE = STORE_UNAVAILABLE_COPY['en-US'].title;
export const STORE_UNAVAILABLE_MESSAGE = STORE_UNAVAILABLE_COPY['en-US'].message;

const STORE_UNAVAILABLE_STYLES = [
  ':root{color-scheme:dark;background:#05050a;color:#ffffff}',
  '*{box-sizing:border-box}',
  'html,body{margin:0;min-height:100%;background:#05050a;color:#ffffff;font-family:"Inter Tight",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;-webkit-font-smoothing:antialiased}',
  'main{display:flex;min-height:100vh;flex-direction:column;align-items:center;justify-content:center;gap:.75rem;padding:0 1.5rem;text-align:center}',
  'h1{margin:0;font-size:1.875rem;line-height:2.25rem;font-weight:700}',
  'p{margin:0;font-size:1rem;line-height:1.5rem;color:#89898f}',
].join('');

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function renderStoreUnavailableHtml(locale: Language = 'en-US'): string {
  const copy = STORE_UNAVAILABLE_COPY[locale] ?? STORE_UNAVAILABLE_COPY['en-US'];
  const title = escapeHtml(copy.title);
  const message = escapeHtml(copy.message);
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${title}</title><style>${STORE_UNAVAILABLE_STYLES}</style></head><body><main><h1>${title}</h1><p>${message}</p></main></body></html>`;
}

export const STORE_UNAVAILABLE_HTML = renderStoreUnavailableHtml('en-US');
