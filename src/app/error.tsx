'use client';

import { useEffect } from 'react';
import * as Sentry from '@sentry/nextjs';
import { useTranslations } from 'next-intl';
import { Button } from '@/atoms/Button/Button';
import { Container } from '@/atoms/Container/Container';
import { Typography } from '@/atoms/Typography/Typography';
import { AppError } from '@/libs/error/error';
import { Logger } from '@/libs/logger/logger';

export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const ui = useTranslations('RouteError');
  useEffect(() => {
    Logger.error('[app/error] Route segment render error', error);
    // Next.js catches segment render errors before Sentry's automatic handlers.
    // AppError instances are already captured once by Err.* factories via captureAppError;
    // only capture the non-AppError path here to avoid double-emitting the same fingerprint.
    if (!(error instanceof AppError)) {
      Sentry.captureException(error);
    }
  }, [error]);

  return (
    <Container className="flex min-h-[50vh] flex-col items-center justify-center p-8 text-center">
      <Typography as="h2" size="lg">
        {ui('somethingWentWrong')}
      </Typography>
      <Typography size="md" className="mt-2 text-destructive">
        {error.message || ui('unexpectedErrorOccurred')}
      </Typography>
      <Button type="button" className="mt-4" variant="brand" onClick={reset}>
        {ui('tryAgain')}
      </Button>
    </Container>
  );
}
