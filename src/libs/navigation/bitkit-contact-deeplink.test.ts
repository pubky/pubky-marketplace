import { describe, expect, it } from 'vitest';
import { bitkitContactDeeplink } from './bitkit-contact-deeplink';

describe('bitkitContactDeeplink', () => {
  it('builds the Bitkit add-contact link with pubky as the sole query parameter', () => {
    const seller = `pubky${'s'.repeat(52)}`;
    expect(bitkitContactDeeplink(seller)).toBe(`bitkit://contact?pubky=${seller}`);
  });

  it('percent-encodes characters that would break or add query parameters', () => {
    expect(bitkitContactDeeplink('pk:abc&foo=bar?baz=1')).toBe('bitkit://contact?pubky=pk%3Aabc%26foo%3Dbar%3Fbaz%3D1');
  });
});
