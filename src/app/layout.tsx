import './globals.css';
import type { Viewport } from 'next';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getTranslations } from 'next-intl/server';
import { TooltipProvider } from '@/atoms/Tooltip/Tooltip';
import { getSiteName } from '@/config/metadata';
import { COLORS } from '@/config/theme';
import { TOOLTIP_DELAY_MS } from '@/config/ui';
import { LanguageSync } from '@/i18n/LanguageSync';
import { localizedMetadata } from '@/i18n/metadata';
import { buildMarketplacePromoPrepaintScript } from '@/libs/commerce/promo-prepaint';
import { renderPerRequestOutsideVercel } from '@/libs/runtime-config/render-mode';
import { RootContainer } from '@/molecules/ContainerRoot/ContainerRoot';
import { EmbeddedDocumentFlag } from '@/molecules/EmbeddedDocumentFlag/EmbeddedDocumentFlag';
import { EmbeddedExternalLinks } from '@/molecules/EmbeddedExternalLinks/EmbeddedExternalLinks';
import { EmbeddedLegalFooter } from '@/molecules/EmbeddedLegalFooter/EmbeddedLegalFooter';
import { ServiceWorkerRegistration } from '@/molecules/ServiceWorkerRegistration/ServiceWorkerRegistration';
import { StructuredData } from '@/molecules/StructuredData/StructuredData';
import { ThemeSync } from '@/molecules/ThemeSync/ThemeSync';
import { Toaster } from '@/molecules/Toaster/Toaster';
import { CoordinatorsManager } from '@/organisms/CoordinatorsManager/CoordinatorsManager';
import { DialogSignIn } from '@/organisms/DialogSignIn/DialogSignIn';
import { Header } from '@/organisms/Header/Header';
import { DatabaseProvider } from '@/providers/DatabaseProvider/DatabaseProvider';
import { ErrorBoundaryProvider } from '@/providers/ErrorBoundaryProvider/ErrorBoundaryProvider';
import { GlobalErrorHandlerProvider } from '@/providers/GlobalErrorHandlerProvider/GlobalErrorHandlerProvider';
import { RouteGuardProvider } from '@/providers/RouteGuardProvider/RouteGuardProvider';
import { ShopHostSessionProvider } from '@/providers/ShopHostSessionProvider/ShopHostSessionProvider';

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  themeColor: COLORS.background,
};

export async function generateMetadata() {
  const t = await getTranslations('SiteMetadata');
  const description = t('description');
  return localizedMetadata({
    title: getSiteName(),
    description,
  });
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  await renderPerRequestOutsideVercel();

  return (
    <RootContainer locale={await getLocale()}>
      <NextIntlClientProvider>
        <LanguageSync />
        {/* Raw inline script: it must run during parsing, before the promo's first paint. */}
        <script
          id="marketplace-promo-prepaint-check"
          dangerouslySetInnerHTML={{ __html: buildMarketplacePromoPrepaintScript() }}
        />
        {/*
        Rendered as a sibling of the DatabaseProvider/RouteGuardProvider tree below (not a
        descendant): those are client components that gate {children} behind IndexedDB/auth
        readiness, so anything inside them is missing from the initial server-rendered HTML.
      */}
        <StructuredData />
        <ThemeSync />
        <TooltipProvider delayDuration={TOOLTIP_DELAY_MS}>
          <GlobalErrorHandlerProvider>
            <ErrorBoundaryProvider>
              <DatabaseProvider>
                <ShopHostSessionProvider>
                  <RouteGuardProvider>
                    <CoordinatorsManager />
                    <ServiceWorkerRegistration />
                    <EmbeddedDocumentFlag />
                    <EmbeddedExternalLinks />
                    <Header />
                    {children}
                    <EmbeddedLegalFooter />
                    <Toaster />
                    <DialogSignIn />
                  </RouteGuardProvider>
                  {/* Outside RouteGuardProvider: it waits on the restore this dialog answers. */}
                </ShopHostSessionProvider>
              </DatabaseProvider>
            </ErrorBoundaryProvider>
          </GlobalErrorHandlerProvider>
        </TooltipProvider>
      </NextIntlClientProvider>
    </RootContainer>
  );
}
