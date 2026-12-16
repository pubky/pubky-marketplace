import { getTranslations } from 'next-intl/server';
import { getSiteName } from '@/config/metadata';
import { localizedMetadata } from '@/i18n/metadata';

export { NotFound as default } from '@/templates/Public/NotFound/NotFound';

export async function generateMetadata() {
  const ui = await getTranslations('RouteNotfound');
  return localizedMetadata({
    title: ui('pageNotFoundValue1', { value1: String(getSiteName()) }),
    description: ui('thePageYouAreLookingForDoesNot'),
    robots: false,
  });
}
