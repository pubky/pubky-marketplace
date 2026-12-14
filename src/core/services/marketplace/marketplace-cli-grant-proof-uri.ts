import { z } from 'zod';
import { commercePubkySchema } from '@/libs/commerce/transaction-contracts';

/** Canonical homeserver path prefix for single-use Shop BFF grant proof documents. */
export const CLI_GRANT_PROOF_PATH_PREFIX = '/pub/pubky.app/marketplace/v1/cli-grant-proofs/' as const;

/** Lowercase canonical UUID format enforced by both client and server proof paths. */
export const cliGrantChallengeIdSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

/** Returns the canonical proof path for `challengeId`, or `null` if non-canonical. */
export function canonicalCliGrantProofPath(challengeId: string): string | null {
  if (!cliGrantChallengeIdSchema.safeParse(challengeId).success) return null;
  return `${CLI_GRANT_PROOF_PATH_PREFIX}${challengeId}`;
}

/**
 * Builds the canonical `pubky://` proof URI for `(pubky, challengeId)`, or
 * returns `null` if either identifier is non-canonical.
 */
export function buildCanonicalCliGrantProofUri(pubky: string, challengeId: string): string | null {
  if (!commercePubkySchema.safeParse(pubky).success) return null;
  const path = canonicalCliGrantProofPath(challengeId);
  if (!path) return null;
  return `pubky://${pubky}${path}`;
}

/** Exact byte-for-byte check against the canonical `cli-grant-proofs` URI. */
export function isCanonicalCliGrantProofUri(uri: string, expectedPubky: string, expectedChallengeId: string): boolean {
  const canonical = buildCanonicalCliGrantProofUri(expectedPubky, expectedChallengeId);
  return canonical !== null && uri === canonical;
}
