'use client';

import { type Dispatch, type SetStateAction, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ROOT_ROUTES } from '@/app/routes';
import { Container } from '@/atoms/Container/Container';
import { PageHeader } from '@/atoms/PageHeader/PageHeader';
import { PageSubtitle } from '@/atoms/PageSubtitle/PageSubtitle';
import { Spinner } from '@/atoms/Spinner/Spinner';
import { AuthController } from '@/controllers/auth/auth';
import { Logger } from '@/libs/logger/logger';
import { ButtonsNavigation } from '@/molecules/ButtonsNavigation/ButtonsNavigation';
import { ContentCard } from '@/molecules/Content/Content';
import { LogoutContent, LogoutNavigation } from '@/molecules/Logout/Logout';
import { PageTitle } from '@/molecules/Page/Page';
import { useAuthStore } from '@/stores/auth/auth.store';

type LogoutViewState = 'idle' | 'loading' | 'success' | 'error';

async function handleRouteLogout(setViewState: Dispatch<SetStateAction<LogoutViewState>>) {
  setViewState('loading');
  try {
    await AuthController.logout();
    setViewState('success');
  } catch (error) {
    Logger.error('Failed to logout from /logout route', { error });
    setViewState('error');
  } finally {
    useAuthStore.getState().setIsLoggingOut(false);
  }
}

export function Logout() {
  const ui = useTranslations('Logout');
  const router = useRouter();
  const isHydrated = useAuthStore((state) => state.hasHydrated);
  const session = useAuthStore((state) => state.session);
  const sessionExport = useAuthStore((state) => state.sessionExport);
  const grantSessionRecordId = useAuthStore((state) => state.grantSessionRecordId);
  const isLoggingOut = useAuthStore((state) => state.isLoggingOut);
  const [viewState, setViewState] = useState<LogoutViewState>('idle');

  const isSignedOut = session === null && sessionExport === null && !grantSessionRecordId;

  useEffect(() => {
    if (!isHydrated) return;

    if (viewState !== 'idle') return;

    if (isSignedOut) {
      useAuthStore.getState().setIsLoggingOut(false);
      setViewState('success');
      return;
    }

    if (isLoggingOut) {
      return;
    }

    void handleRouteLogout(setViewState);
  }, [isHydrated, isLoggingOut, isSignedOut, viewState]);

  const onHandleHome = () => {
    router.push(ROOT_ROUTES);
  };

  const onHandleRetry = () => {
    void handleRouteLogout(setViewState);
  };

  const renderLoadingState = () => (
    <Container size="container" className="mb-6">
      <PageHeader>
        <PageTitle size="large">{ui('signingYouOut')}</PageTitle>
        <PageSubtitle>{ui('weReEndingYourSessionSecurely')}</PageSubtitle>
      </PageHeader>
      <ContentCard layout="column">
        <Container className="items-center justify-center gap-4 py-10">
          <Spinner size="lg" />
        </Container>
      </ContentCard>
    </Container>
  );

  const renderErrorState = () => (
    <>
      <Container size="container" className="mb-6">
        <PageHeader>
          <PageTitle size="large">{ui('weCouldnTSignYouOutYet')}</PageTitle>
          <PageSubtitle>{ui('pleaseTryAgainToFinishSigningOutSecurely')}</PageSubtitle>
        </PageHeader>
      </Container>
      <div className="onboarding-nav mt-auto w-full lg:mt-0">
        <ButtonsNavigation
          id="logout-error-navigation"
          backText={'Homepage'}
          continueText={'Retry'}
          onHandleBackButton={onHandleHome}
          onHandleContinueButton={onHandleRetry}
        />
      </div>
    </>
  );

  const renderSuccessState = () => (
    <>
      <LogoutContent />
      <div className="onboarding-nav mt-auto w-full lg:mt-0">
        <LogoutNavigation />
      </div>
    </>
  );

  const shouldShowLoading = !isHydrated || viewState === 'loading' || (viewState === 'idle' && !isSignedOut);

  const content = shouldShowLoading
    ? renderLoadingState()
    : viewState === 'error'
      ? renderErrorState()
      : renderSuccessState();

  return (
    <Container size="container" className="h-screen-without-page-header-auth-pages max-w-screen-xl gap-0 px-6 lg:px-10">
      {content}
    </Container>
  );
}
