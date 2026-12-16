'use client';

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { APP_ROUTES } from '@/app/routes';
import { getCommerceAdapterMode, getDeployEnv } from '@/libs/runtime-config/runtime-config';

export function EnvironmentLabel() {
  const ui = useTranslations('EnvironmentLabel');
  const pathname = usePathname();
  const isMarketplace = pathname === APP_ROUTES.MARKETPLACE || pathname?.startsWith(`${APP_ROUTES.MARKETPLACE}/`);
  const mode = isMarketplace ? getCommerceAdapterMode() : undefined;
  const label = [
    getDeployEnv() === 'staging' ? ui('staging') : null,
    mode === 'sandbox' ? ui('sandbox') : mode === 'unavailable' ? ui('readOnly') : null,
  ]
    .filter(Boolean)
    .join(' · ');

  if (!label) return null;

  return (
    <span className="block w-max shrink-0 text-xs leading-none tracking-wide whitespace-nowrap text-brand">
      {label}
    </span>
  );
}
