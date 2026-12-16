import { getTranslations } from 'next-intl/server';
import { localizedMetadata } from '@/i18n/metadata';
import { CompleteProfile } from '@/templates/Account/CompleteProfile/CompleteProfile';

export async function generateMetadata() {
  const ui = await getTranslations('RouteCompleteProfilePage');
  return localizedMetadata({
    title: ui('completeProfile'),
    description: ui('completeTheProfileForYourExistingPubkyAccount'),
  });
}

export default function Page() {
  return <CompleteProfile />;
}
