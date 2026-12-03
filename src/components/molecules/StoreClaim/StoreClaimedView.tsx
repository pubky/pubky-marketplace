'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { AUTH_ROUTES, getMarketplaceShopRoute, MARKETPLACE_ROUTES } from '@/app/routes';
import { Button } from '@/atoms/Button/Button';
import { Typography } from '@/atoms/Typography/Typography';
import { withBasePath } from '@/config/base-path';
import { AuthController } from '@/controllers/auth/auth';
import { groupPubky } from '@/libs/store-claim/format-pubky';
import {
  clearStoreClaimCode,
  readStoreClaimCode,
  subscribeStoreClaimCodeChange,
} from '@/libs/store-claim/store-claim-code';
import { storeRouteGuardReturnTo } from '@/providers/RouteGuardProvider/RouteGuardProvider.returnPath';
import { useAuthStore } from '@/stores/auth/auth.store';

export function StoreClaimedView({ seller }: { seller: string }) {
  const currentUserPubky = useAuthStore((state) => state.currentUserPubky);
  const hasSession = useAuthStore((state) => Boolean(state.session));
  const [switching, setSwitching] = useState(false);

  useEffect(() => {
    clearStoreClaimCode();
    return subscribeStoreClaimCodeChange(() => {
      if (readStoreClaimCode() !== '') clearStoreClaimCode({ notify: false });
    });
  }, []);

  const isAuthenticated = hasSession && Boolean(currentUserPubky);
  const isOwner = isAuthenticated && currentUserPubky === seller;

  const switchAccount = async () => {
    if (switching) return;
    setSwitching(true);
    try {
      await AuthController.logout();
      storeRouteGuardReturnTo(MARKETPLACE_ROUTES.DASHBOARD);
      window.location.assign(withBasePath(AUTH_ROUTES.SIGN_IN));
    } finally {
      setSwitching(false);
    }
  };

  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-6 py-10">
      <Typography as="h1" size="lg" className="text-3xl font-bold">
        This shop was claimed by <code className="break-all">{groupPubky(seller)}</code>
      </Typography>
      <div className="flex flex-wrap gap-3">
        <Button asChild>
          <Link href={getMarketplaceShopRoute(seller)}>Open the shop</Link>
        </Button>
        {isOwner ? (
          <Button asChild variant="secondary">
            <Link href={MARKETPLACE_ROUTES.DASHBOARD}>Open Seller Studio</Link>
          </Button>
        ) : isAuthenticated ? (
          <Button type="button" variant="secondary" disabled={switching} onClick={() => void switchAccount()}>
            Switch account to open Seller Studio
          </Button>
        ) : (
          <Button asChild variant="secondary">
            <Link href={AUTH_ROUTES.SIGN_IN} onClick={() => storeRouteGuardReturnTo(MARKETPLACE_ROUTES.DASHBOARD)}>
              Sign in to Seller Studio
            </Link>
          </Button>
        )}
      </div>
    </main>
  );
}
