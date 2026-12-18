/** @vitest-environment node */
import { describe, expect, it } from 'vitest';
import { assertSafeHomeserverUrl, buildCanonicalHomeserverProofUrl, HomeserverFetchDenied, proofPath } from './ssrf';

describe('CLI homeserver SSRF policy', () => {
  it('rejects http, userinfo, query, fragment, and IP literals before DNS', () => {
    const denied = [
      'http://homeserver.example/pub/x',
      'https://user:pass@homeserver.example/pub/x',
      'https://homeserver.example/pub/x?q=1',
      'https://homeserver.example/pub/x#frag',
      'https://127.0.0.1/pub/x',
      'https://169.254.169.254/pub/x',
      'https://[::1]/pub/x',
      'https://[fd00:ec2::254]/pub/x',
    ];
    for (const href of denied) {
      expect(() => assertSafeHomeserverUrl(new URL(href)), href).toThrow(HomeserverFetchDenied);
    }
  });

  it('accepts an https hostname origin used for the proof GET', () => {
    expect(() => assertSafeHomeserverUrl(new URL('https://homeserver.example/pub/x'))).not.toThrow();
  });

  it('rejects a non-UUID proof path so the GET URL cannot be steered', () => {
    expect(() => proofPath('../etc/passwd')).toThrow(HomeserverFetchDenied);
    expect(() => proofPath('not-a-uuid')).toThrow(HomeserverFetchDenied);
    expect(() => proofPath('018F4F36-7A61-7D4E-8F22-3E31ED45D2AF')).toThrow(HomeserverFetchDenied);
    expect(proofPath('018f4f36-7a61-7d4e-8f22-3e31ed45d2af')).toBe(
      '/pub/pubky.app/marketplace/v1/cli-grant-proofs/018f4f36-7a61-7d4e-8f22-3e31ed45d2af',
    );
  });

  it('pins the canonical homeserver proof URL and rejects origin or path smuggling', () => {
    const id = '018f4f36-7a61-7d4e-8f22-3e31ed45d2af';
    expect(buildCanonicalHomeserverProofUrl('https://homeserver.example', id).href).toBe(
      `https://homeserver.example/pub/pubky.app/marketplace/v1/cli-grant-proofs/${id}`,
    );
    expect(buildCanonicalHomeserverProofUrl('https://homeserver.example:443/', id).href).toBe(
      `https://homeserver.example/pub/pubky.app/marketplace/v1/cli-grant-proofs/${id}`,
    );

    const deniedOrigins = [
      'http://homeserver.example',
      'https://homeserver.example/subpath',
      'https://homeserver.example/a/..',
      'https://homeserver.example//',
      'https://homeserver.example?',
      'https://homeserver.example?q=1',
      'https://homeserver.example#',
      'https://homeserver.example#frag',
      'https://@homeserver.example',
      'https://user:pass@homeserver.example',
      'https://homeserver.example:8443',
      'https://127.0.0.1',
      ' https://homeserver.example',
      'not-a-url',
    ];
    for (const badOrigin of deniedOrigins) {
      expect(() => buildCanonicalHomeserverProofUrl(badOrigin, id), badOrigin).toThrow(HomeserverFetchDenied);
    }
    expect(() => buildCanonicalHomeserverProofUrl('https://homeserver.example', id.toUpperCase())).toThrow(
      HomeserverFetchDenied,
    );
    expect(() => buildCanonicalHomeserverProofUrl('https://homeserver.example', '../shop.json')).toThrow(
      HomeserverFetchDenied,
    );
  });
});
