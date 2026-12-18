import { getBasePath } from '@/config/base-path';
import { allowsThirdPartyAnalytics, getStoreState, type StoreState } from '@/config/store-mode';

function isSetupPathname(pathname: string | undefined): boolean {
  if (!pathname) return false;
  const trimmed = pathname.endsWith('/') && pathname.length > 1 ? pathname.slice(0, -1) : pathname;
  const normalized = trimmed.toLowerCase();
  const basePath = getBasePath().toLowerCase();
  return normalized === '/setup' || (basePath.length > 0 && normalized === `${basePath}/setup`);
}

/**
 * Whether browser Sentry Replay may initialize.
 * Disabled across claim-mode deployments and on `/setup` so Replay's history
 * URL list (`urls` / `initialUrl`) and recordings can never capture a `#claim=`
 * fragment, including on an already open `/setup` page receiving `hashchange`.
 */
export function shouldEnableSentryReplay(
  state?: StoreState,
  pathname: string | undefined = typeof window !== 'undefined' ? window.location.pathname : undefined,
): boolean {
  if (isSetupPathname(pathname)) return false;
  try {
    return allowsThirdPartyAnalytics(state ?? getStoreState());
  } catch {
    return false;
  }
}
