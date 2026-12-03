export const STORE_UNAVAILABLE_TITLE = 'This shop is temporarily unavailable';
export const STORE_UNAVAILABLE_MESSAGE = 'Please check back soon.';

const STORE_UNAVAILABLE_STYLES = [
  ':root{color-scheme:dark;background:#05050a;color:#ffffff}',
  '*{box-sizing:border-box}',
  'html,body{margin:0;min-height:100%;background:#05050a;color:#ffffff;font-family:"Inter Tight",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;-webkit-font-smoothing:antialiased}',
  'main{display:flex;min-height:100vh;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:0 24px;text-align:center}',
  'h1{margin:0;font-size:1.875rem;line-height:2.25rem;font-weight:700}',
  'p{margin:0;font-size:1rem;line-height:1.5rem;color:#89898f}',
].join('');

export const STORE_UNAVAILABLE_HTML = `<!doctype html><html lang="en-US"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${STORE_UNAVAILABLE_TITLE}</title><style>${STORE_UNAVAILABLE_STYLES}</style></head><body><main><h1>${STORE_UNAVAILABLE_TITLE}</h1><p>${STORE_UNAVAILABLE_MESSAGE}</p></main></body></html>`;
