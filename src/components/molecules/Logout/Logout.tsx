'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { AUTH_ROUTES, ROOT_ROUTES } from '@/app/routes';
import { BasePathImage as Image } from '@/atoms/BasePathImage/BasePathImage';
import { Card } from '@/atoms/Card/Card';
import { Container } from '@/atoms/Container/Container';
import { PageHeader } from '@/atoms/PageHeader/PageHeader';
import { PageSubtitle } from '@/atoms/PageSubtitle/PageSubtitle';
import { ButtonsNavigation } from '../ButtonsNavigation/ButtonsNavigation';
import { PageTitle } from '../Page/Page';

export const SIGNED_OUT_COPY =
  'You have signed out of the Shop. If you signed in with Pubky Ring, pubky.app in this browser is signed out too.';

export const LogoutContent = () => {
  const ui = useTranslations('Logout');
  return (
    <Container size="container" className="mb-6">
      <LogoutHeader />
      <Card data-testid="logout-image-card" className="w-full items-center justify-center rounded-md p-6 lg:p-12">
        <Image src="/images/tag.webp" alt={ui('pubkyTag')} width={192} height={192} className="size-48" priority />
      </Card>
    </Container>
  );
};

export const LogoutHeader = () => {
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('Logout');
  return (
    <PageHeader>
      <PageTitle size="large">
        {ui('seeYou') + ' '}
        <span className="text-brand">{ui('soon')}</span>
      </PageTitle>
      <PageSubtitle>{productText('youHaveSignedOutOfTheShopIfYou')}</PageSubtitle>
    </PageHeader>
  );
};

export const LogoutNavigation = () => {
  const router = useRouter();
  const onHandleBackButton = () => {
    router.push(ROOT_ROUTES);
  };

  const onHandleContinueButton = () => {
    router.push(AUTH_ROUTES.SIGN_IN);
  };

  return (
    <ButtonsNavigation
      id="logout-navigation"
      backText={'Homepage'}
      continueText={'Sign back in'}
      onHandleContinueButton={onHandleContinueButton}
      onHandleBackButton={onHandleBackButton}
    />
  );
};
