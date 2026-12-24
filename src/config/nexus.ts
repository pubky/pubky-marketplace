import { ValidationErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import { ErrorService } from '@/libs/error/error.types';
import {
  getCdnUrlIfConfigured,
  getMarketplaceNexusUrlIfConfigured,
  getNexusUrlIfConfigured,
} from '@/libs/runtime-config/runtime-config';
import { PUBKY_RUNTIME_ENV_NAMES } from '@/libs/runtime-config/runtime-config.schema';

function requireIndexUrl(
  value: string | undefined,
  envName: string,
  operation: 'getNexusUrl' | 'getCdnUrl' | 'getMarketplaceNexusUrl',
): string {
  if (value !== undefined) return value;
  throw Err.validation(
    ValidationErrorCode.MISSING_FIELD,
    `${envName} is not configured: store mode reads profiles, shops and listings from homeservers instead of Nexus.`,
    { service: ErrorService.Nexus, operation, context: { envName } },
  );
}

// Runtime-configurable: read via getters at call time (PUBKY_RUNTIME_*, staging defaults in
// dev/test). See @/libs/runtime-config. `getMarketplaceNexusUrl` is for commerce/marketplace
// index reads ONLY and falls back to `getNexusUrl` when the override is unset.
// A store never holds these URLs, so calling a getter there fails loudly instead of requesting an index.
export const getNexusUrl = (): string =>
  requireIndexUrl(getNexusUrlIfConfigured(), PUBKY_RUNTIME_ENV_NAMES.nexusUrl, 'getNexusUrl');
export const getCdnUrl = (): string =>
  requireIndexUrl(getCdnUrlIfConfigured(), PUBKY_RUNTIME_ENV_NAMES.cdnUrl, 'getCdnUrl');
export const getMarketplaceNexusUrl = (): string =>
  requireIndexUrl(
    getMarketplaceNexusUrlIfConfigured(),
    PUBKY_RUNTIME_ENV_NAMES.marketplaceNexusUrl,
    'getMarketplaceNexusUrl',
  );

export const NEXUS_LISTINGS_PER_PAGE = 30; // The marketplace listing stream accepts at most 30 per page.
export const NEXUS_USERS_PER_PAGE = 10; // Number of users to fetch per page in streams
