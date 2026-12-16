'use client';

import { useTranslations } from 'next-intl';
import { FooterLinks } from '@/atoms/FooterLinks/FooterLinks';
import { Link } from '@/atoms/Link/Link';
import { COMPLAINT_EMAIL, LEGAL_ENTITY_NAME } from '@/config/legal';
import { useIsEmbedded } from '@/hooks/useIsEmbedded/useIsEmbedded';
import { DialogPrivacy } from '@/organisms/DialogPrivacy/DialogPrivacy';
import { DialogTerms } from '@/organisms/DialogTerms/DialogTerms';

/**
 * Legal information for the embedded Shop. Embedded, the host app owns the page chrome, so the
 * Shop's own footer is not rendered; this strip keeps the Terms, the Privacy Policy, the
 * contracting entity, the complaint contact and the way to report a listing on every Shop page.
 * A top-level Shop renders nothing: the Terms, Privacy Policy and entity are in its Settings.
 */
export function EmbeddedLegalFooter() {
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('EmbeddedLegalFooter');
  const isEmbedded = useIsEmbedded();
  if (!isEmbedded) return null;

  return (
    <footer
      aria-label={ui('legal')}
      data-testid="embedded-legal-footer"
      className="m-auto flex w-full max-w-(--container-max-width) flex-col gap-1 px-6 pt-2 pb-8 xl:px-0"
    >
      <FooterLinks>
        {ui('pubkyMarketIsProvidedByLegalEntityName', { LEGAL_ENTITY_NAME: String(LEGAL_ENTITY_NAME) })}
        <DialogTerms />
        {' · '}
        <DialogPrivacy />
      </FooterLinks>
      <FooterLinks>
        {ui('complaints') + ' '}
        <Link href={`mailto:${COMPLAINT_EMAIL}`}>{productText('reportSynonymTo')}</Link>
        {' ' + ui('toReportAListingOpenItAndChoose')}
      </FooterLinks>
    </footer>
  );
}
