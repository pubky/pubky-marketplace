'use client';

import { useTranslations } from 'next-intl';
import { AUTH_ROUTES } from '@/app/routes';
import { Button } from '@/atoms/Button/Button';
import { Heading } from '@/atoms/Heading/Heading';
import { Typography } from '@/atoms/Typography/Typography';
import { getSocialHostUrl } from '@/config/social';
import { OnboardingLayout } from '@/molecules/OnboardingLayout/OnboardingLayout';

export function CompleteProfile() {
  const ui = useTranslations('CompleteProfile');
  return (
    <OnboardingLayout testId="profile-content">
      <section className="flex max-w-lg flex-col items-start gap-4 py-6">
        <Heading level={1} size="xl">
          {ui('completeYourPubkyProfile')}
        </Heading>
        <Typography as="p">{ui('openPubkyAppWithTheAccountYouUse')}</Typography>
        <Button asChild>
          <a href={getSocialHostUrl(AUTH_ROUTES.SIGN_IN)} target="_top">
            {ui('openPubkyApp')}
          </a>
        </Button>
        <Button variant="secondary" onClick={() => window.location.reload()}>
          {ui('checkForMyProfile')}
        </Button>
      </section>
    </OnboardingLayout>
  );
}
