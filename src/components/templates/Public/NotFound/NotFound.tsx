/** The app's 404 screen: the root `not-found` page, and store routes the viewer may not open. */
import { useTranslations } from 'next-intl';

export function NotFound() {
  const ui = useTranslations('NotFound');
  return (
    <div className="flex h-screen flex-col items-center justify-center">
      <h2 className="text-2xl font-bold">{ui('notFound')}</h2>
      <p>{ui('couldNotFindRequestedResource')}</p>
    </div>
  );
}
