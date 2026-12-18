import { describe, expect, it } from 'vitest';
import {
  buildCanonicalCliGrantProofUri,
  canonicalCliGrantProofPath,
  CLI_GRANT_PROOF_PATH_PREFIX,
  isCanonicalCliGrantProofUri,
} from './marketplace-cli-grant-proof-uri';

const PUBKY = 'y'.repeat(52);
const OTHER_PUBKY = 'o'.repeat(52);
const CHALLENGE_ID = '018f4f36-7a61-7d4e-8f22-3e31ed45d2af';
const OTHER_CHALLENGE_ID = '11111111-1111-4111-8111-111111111111';
const CANONICAL_URI = `pubky://${PUBKY}${CLI_GRANT_PROOF_PATH_PREFIX}${CHALLENGE_ID}`;

describe('canonical BFF cli-grant-proofs URI pinning', () => {
  it('builds and validates the exact canonical proof URI and path', () => {
    expect(canonicalCliGrantProofPath(CHALLENGE_ID)).toBe(`${CLI_GRANT_PROOF_PATH_PREFIX}${CHALLENGE_ID}`);
    expect(buildCanonicalCliGrantProofUri(PUBKY, CHALLENGE_ID)).toBe(CANONICAL_URI);
    expect(isCanonicalCliGrantProofUri(CANONICAL_URI, PUBKY, CHALLENGE_ID)).toBe(true);
  });

  it.each([
    ['uppercase challenge id', CHALLENGE_ID.toUpperCase()],
    ['path traversal challenge id', '../shop.json'],
    ['challenge id with query', `${CHALLENGE_ID}?a=1`],
    ['challenge id with fragment', `${CHALLENGE_ID}#frag`],
    ['challenge id with trailing slash', `${CHALLENGE_ID}/`],
    ['non-uuid string', 'not-a-uuid'],
    ['empty string', ''],
  ])('rejects non-canonical challenge id (%s)', (_label, badId) => {
    expect(canonicalCliGrantProofPath(badId)).toBeNull();
    expect(buildCanonicalCliGrantProofUri(PUBKY, badId)).toBeNull();
    expect(isCanonicalCliGrantProofUri(CANONICAL_URI, PUBKY, badId)).toBe(false);
  });

  it.each([
    ['short pubky', 'y'.repeat(51)],
    ['uppercase pubky', 'Y'.repeat(52)],
    ['non-z32 characters', '0'.repeat(52)],
    ['userinfo smuggling', `user@${PUBKY}`],
    ['host smuggling', `${PUBKY}@evil.example`],
    ['path smuggling', `${PUBKY}/pub`],
  ])('rejects non-canonical pubky (%s)', (_label, badPubky) => {
    expect(buildCanonicalCliGrantProofUri(badPubky, CHALLENGE_ID)).toBeNull();
    expect(isCanonicalCliGrantProofUri(CANONICAL_URI, badPubky, CHALLENGE_ID)).toBe(false);
  });

  it.each([
    ['different pubky host', `pubky://${OTHER_PUBKY}${CLI_GRANT_PROOF_PATH_PREFIX}${CHALLENGE_ID}`],
    ['different challenge id', `pubky://${PUBKY}${CLI_GRANT_PROOF_PATH_PREFIX}${OTHER_CHALLENGE_ID}`],
    ['arbitrary shop record under same pubky', `pubky://${PUBKY}/pub/pubky.app/marketplace/v1/shop.json`],
    ['arbitrary profile record under same pubky', `pubky://${PUBKY}/pub/pubky.app/profile.json`],
    ['private record under same pubky', `pubky://${PUBKY}/priv/pubky.app/marketplace/v2/keys/${CHALLENGE_ID}.json`],
    ['dot-segment traversal', `pubky://${PUBKY}${CLI_GRANT_PROOF_PATH_PREFIX}${CHALLENGE_ID}/../shop.json`],
    ['percent-encoded traversal', `pubky://${PUBKY}${CLI_GRANT_PROOF_PATH_PREFIX}%2e%2e/shop.json`],
    ['percent-encoded slash', `pubky://${PUBKY}${CLI_GRANT_PROOF_PATH_PREFIX}${CHALLENGE_ID}%2fextra`],
    ['double slash in path', `pubky://${PUBKY}/${CLI_GRANT_PROOF_PATH_PREFIX}${CHALLENGE_ID}`],
    ['trailing slash', `${CANONICAL_URI}/`],
    ['extra path segment', `${CANONICAL_URI}/extra`],
    ['query smuggling', `${CANONICAL_URI}?x=1`],
    ['fragment smuggling', `${CANONICAL_URI}#frag`],
    ['https scheme drift', `https://${PUBKY}${CLI_GRANT_PROOF_PATH_PREFIX}${CHALLENGE_ID}`],
    ['uppercase scheme drift', `PUBKY://${PUBKY}${CLI_GRANT_PROOF_PATH_PREFIX}${CHALLENGE_ID}`],
    ['port drift', `pubky://${PUBKY}:443${CLI_GRANT_PROOF_PATH_PREFIX}${CHALLENGE_ID}`],
    ['userinfo host drift', `pubky://${PUBKY}@evil.example${CLI_GRANT_PROOF_PATH_PREFIX}${CHALLENGE_ID}`],
    ['leading whitespace', ` ${CANONICAL_URI}`],
    ['trailing whitespace', `${CANONICAL_URI} `],
  ])('rejects non-canonical proof URI (%s)', (_label, badUri) => {
    expect(isCanonicalCliGrantProofUri(badUri, PUBKY, CHALLENGE_ID)).toBe(false);
  });
});
