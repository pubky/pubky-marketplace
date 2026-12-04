'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { AUTH_ROUTES } from '@/app/routes';
import { AuthController } from '@/controllers/auth/auth';
import { Logger } from '@/libs/logger/logger';
import { requestShopHostAction } from '@/libs/shop-session/bridge';
import { toast } from '@/molecules/Toaster/toast';
import type { UseSignOutResult } from './useSignOut.types';

export function useSignOut(): UseSignOutResult {
  const ui = useTranslations('useSignOut');
  const router = useRouter();
  const [isLoading, setIsLoading] = useState(false);

  const handleSignOut = async () => {
    if (requestShopHostAction('request-logout')) return;
    setIsLoading(true);
    try {
      await AuthController.logout();
      router.push(AUTH_ROUTES.LOGOUT);
    } catch (error) {
      Logger.error('Failed to sign out:', { error });
      toast({ variant: 'error', description: ui('couldNotSignOutTryAgain') });
      setIsLoading(false);
    }
  };

  return {
    handleSignOut,
    isLoading,
  };
}
