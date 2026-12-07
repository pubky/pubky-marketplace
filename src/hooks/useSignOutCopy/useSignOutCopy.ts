'use client';

import { useTranslations } from 'next-intl';
import { useIsShopHosted } from '@/providers/ShopHostSessionProvider/ShopHostSessionProvider';

export const SIGN_OUT_COPY = {
  title: 'Sign out',
  host: 'Signs you out of Pubky App and the Shop in this browser.',
  grant: 'Signs you out of the Shop in this browser. pubky.app is not signed out.',
} as const;

/** The session owner determines which application handles sign-out. */
export function useSignOutCopy(): { title: string; description: string } {
  const productText = useTranslations('ProductCopy');
  const hosted = useIsShopHosted();
  return {
    title: productText('signOut'),
    description: hosted
      ? productText('signsYouOutOfPubkyAppAndTheShop')
      : productText('signsYouOutOfTheShopInThisBrowser'),
  };
}
