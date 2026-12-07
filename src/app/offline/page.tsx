import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { getSiteName } from '@/config/metadata';
import { localizedMetadata } from '@/i18n/metadata';

export async function generateMetadata() {
  const ui = await getTranslations('RouteOfflinePage');
  return localizedMetadata({
    title: ui('offlineValue1', { value1: String(getSiteName()) }),
    description: ui('youAreCurrentlyOffline'),
    robots: false,
  });
}

export default function Offline() {
  const ui = useTranslations('RouteOfflinePage');
  return (
    <div className="flex h-screen flex-col items-center justify-center gap-4 px-4 text-center">
      <h2 className="text-2xl font-bold">{ui('youReOffline')}</h2>
      <p className="text-muted-foreground">{ui('pleaseCheckYourInternetConnectionAndTryAgain')}</p>
    </div>
  );
}
