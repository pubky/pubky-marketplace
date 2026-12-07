import { ShieldAlert } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { getMarketplaceListingRoute, getMarketplaceShopRoute } from '@/app/routes';
import { Card, CardContent } from '@/atoms/Card/Card';
import { Link } from '@/atoms/Link/Link';
import { Typography } from '@/atoms/Typography/Typography';
import { MODERATION_DECISION_COPY } from '@/config/commerce-copy';
import { COMPLAINT_EMAIL } from '@/config/legal';
import { parseListingUri } from '@/libs/commerce/listingUri';
import { commercePubkySchema } from '@/libs/commerce/transaction-contracts';
import { formatDateTime } from '@/libs/utils/dateTime';
import type { MarketplaceModerationDecision } from '@/services/marketplace/marketplace-projections';

const PROFILE_URI_PATTERN = /^pubky:\/\/([^/]+)\/pub\/pubky\.app\/profile\.json$/;

/** Where the restricted item can be opened in the Shop, or null for a review or a malformed target. */
export function moderationTargetLink(
  decision: Pick<MarketplaceModerationDecision, 'restriction' | 'targetUri'>,
  label: (key: 'viewListing' | 'viewShop') => string = (key) => MODERATION_DECISION_COPY[key],
): { href: string; label: string } | null {
  if (decision.restriction === 'listing_removed') {
    const listing = parseListingUri(decision.targetUri);
    return listing
      ? {
          href: getMarketplaceListingRoute(listing.sellerPubky, listing.listingId),
          label: label('viewListing'),
        }
      : null;
  }
  if (decision.restriction === 'shop_suspended') {
    const owner = PROFILE_URI_PATTERN.exec(decision.targetUri)?.[1];
    return owner && commercePubkySchema.safeParse(owner).success
      ? { href: getMarketplaceShopRoute(owner), label: label('viewShop') }
      : null;
  }
  return null;
}

export function moderationAutomationCopy(
  decision: Pick<MarketplaceModerationDecision, 'automatedDetection' | 'automatedDecision'>,
  message: (key: keyof typeof MODERATION_DECISION_COPY.automation) => string = (key) =>
    MODERATION_DECISION_COPY.automation[key],
): string {
  if (decision.automatedDetection && decision.automatedDecision) return message('detectedAndDecided');
  if (decision.automatedDetection) return message('detectedOnly');
  if (decision.automatedDecision) return message('decidedOnly');
  return message('none');
}

/** The appeal email, with the decision's reference in the subject when it is known. */
export function moderationAppealHref(reference: string | null): string {
  const subject =
    reference === null ? MODERATION_DECISION_COPY.unreadableSubject : MODERATION_DECISION_COPY.appealSubject(reference);
  return `mailto:${COMPLAINT_EMAIL}?subject=${encodeURIComponent(subject)}`;
}

function Section({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <Typography as="h3" className="text-sm font-semibold">
        {label}
      </Typography>
      {children}
    </div>
  );
}

function Body({ children, testId }: { children: React.ReactNode; testId?: string }) {
  return (
    <Typography as="p" className="text-sm whitespace-pre-line text-muted-foreground" data-testid={testId}>
      {children}
    </Typography>
  );
}

/**
 * The statement of reasons on a `moderation_decision` notification: what was
 * restricted, where and for how long, when, why, on what facts, whether
 * automated means were used, and how to contest it. `decision` is null when
 * the service sent a statement this build cannot read; the card then still
 * points to the appeal route.
 */
export function MarketplaceModerationDecisionCard({
  decision,
  createdAt,
}: {
  decision: MarketplaceModerationDecision | null | undefined;
  createdAt: string;
}) {
  const ui = useTranslations('ModerationDecision');
  const locale = useLocale();
  return (
    <Card className="rounded-md p-0" data-testid="moderation-decision-card">
      <CardContent className="space-y-4 p-6">
        <div className="flex items-center gap-4">
          <div className="rounded-full bg-amber-500/15 p-3 text-amber-600">
            <ShieldAlert className="size-5" />
          </div>
          <Typography as="h2" className="font-semibold">
            {ui('heading')}
          </Typography>
          <time dateTime={createdAt} className="ml-auto text-xs text-muted-foreground">
            {formatDateTime(new Date(createdAt), { locale })}
          </time>
        </div>
        {decision ? (
          <ModerationDecisionDetails decision={decision} />
        ) : (
          <>
            <Body testId="moderation-decision-unreadable">{ui('unreadable', { email: COMPLAINT_EMAIL })}</Body>
            <Link href={moderationAppealHref(null)} className="text-sm" data-testid="moderation-decision-appeal">
              {ui('appealAction')}
            </Link>
            <Body>{ui('otherRedress')}</Body>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function ModerationDecisionDetails({ decision }: { decision: MarketplaceModerationDecision }) {
  const ui = useTranslations('ModerationDecision');
  const locale = useLocale();
  const target = moderationTargetLink(decision, ui);
  return (
    <>
      <Section label={ui('whatLabel')}>
        <Body testId="moderation-decision-restriction">{ui(decision.restriction)}</Body>
        {target ? (
          <Link href={target.href} className="text-sm">
            {target.label}
          </Link>
        ) : null}
      </Section>
      <Section label={ui('scopeLabel')}>
        <Body>{decision.territorialScope}</Body>
      </Section>
      <Section label={ui('durationLabel')}>
        <Body testId="moderation-decision-duration">
          {decision.endsAt
            ? ui('until', { date: formatDateTime(new Date(decision.endsAt), { locale }) })
            : ui('untilLifted')}
        </Body>
      </Section>
      <Section label={ui('decidedLabel')}>
        <Body>{formatDateTime(new Date(decision.decidedAt), { locale })}</Body>
      </Section>
      <Section label={ui('groundLabel')}>
        <Body testId="moderation-decision-ground">{ui(decision.ground, { reference: decision.groundReference })}</Body>
        <Body>{decision.explanation}</Body>
      </Section>
      <Section label={ui('factsLabel')}>
        <Body testId="moderation-decision-basis">{ui(decision.basis)}</Body>
        <Body>{decision.facts}</Body>
      </Section>
      <Section label={ui('automationLabel')}>
        <Body testId="moderation-decision-automation">{moderationAutomationCopy(decision, ui)}</Body>
        {decision.automatedMeans ? <Body>{decision.automatedMeans}</Body> : null}
      </Section>
      <Section label={ui('redressLabel')}>
        <Body>{ui('appeal', { email: COMPLAINT_EMAIL })}</Body>
        <Link href={moderationAppealHref(decision.id)} className="text-sm" data-testid="moderation-decision-appeal">
          {ui('appealAction')}
        </Link>
        <Body>{ui('otherRedress')}</Body>
      </Section>
      <Section label={ui('referenceLabel')}>
        <Body testId="moderation-decision-reference">{decision.id}</Body>
      </Section>
    </>
  );
}
