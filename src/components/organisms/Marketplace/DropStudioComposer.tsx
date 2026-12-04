'use client';

import { CheckCircle2, ExternalLink, Loader2, RefreshCw, XCircle } from 'lucide-react';
import { useLocale } from 'next-intl';
import { useTranslations } from 'next-intl';
import { Controller, useWatch } from 'react-hook-form';
import { MARKETPLACE_ROUTES } from '@/app/routes';
import { Badge } from '@/atoms/Badge/Badge';
import { Button } from '@/atoms/Button/Button';
import { Card, CardContent } from '@/atoms/Card/Card';
import { Checkbox } from '@/atoms/Checkbox/Checkbox';
import { Input } from '@/atoms/Input/Input';
import { Label } from '@/atoms/Label/Label';
import { Link } from '@/atoms/Link/Link';
import { RadioGroup, RadioGroupItem } from '@/atoms/RadioGroup/RadioGroup';
import { Typography } from '@/atoms/Typography/Typography';
import { FORM_LABEL_CLASSES } from '@/config/forms';
import { type UseDropStudioResult } from '@/hooks/useDropStudio/useDropStudio';
import {
  DROP_DESCRIPTION_MAX_CHARS,
  DROP_MAX_LISTINGS,
  DROP_MAX_PER_BUYER_LIMIT,
  DROP_MAX_TOTAL_QUANTITY,
  DROP_STUDIO_FIELDS,
  DROP_TITLE_MAX_CHARS,
  type DropStudioData,
  type DropStudioListingRegistration,
} from '@/hooks/useDropStudio/useDropStudio.types';
import { formatCommerceMoney } from '@/libs/commerce/format';
import { ControlledInputField } from '@/molecules/ControlledInputField/ControlledInputField';
import { ControlledTextareaField } from '@/molecules/ControlledTextareaField/ControlledTextareaField';
import { RequiredToPublishSummary } from '@/molecules/Marketplace/RequiredToPublishSummary';
import { SettingsSectionContent } from '@/molecules/Settings/SettingsSectionContent/SettingsSectionContent';
import { DropStudioPreviewCard } from '@/organisms/Marketplace/DropStudioPreviewCard';

export interface DropStudioComposerProps {
  studio: UseDropStudioResult;
}

/**
 * The Drop Studio composer: bundle registered listings, set the schedule and
 * caps, pick a truthful stock display, and publish. Publishing reports two
 * separate truths — the record PUT to the seller's homeserver and the
 * `drop.sync` service registration — with a retry that re-runs only the sync.
 */
export function DropStudioComposer({ studio }: DropStudioComposerProps) {
  const displayLocale = useLocale();
  const labels = useTranslations('MarketplaceUiLabels');
  const ui = useTranslations('DropStudioComposer');
  const { form, listings, registration, publishStatus } = studio;
  const selectedListingIds = useWatch({ control: form.control, name: DROP_STUDIO_FIELDS.LISTING_IDS });
  const title = useWatch({ control: form.control, name: DROP_STUDIO_FIELDS.TITLE });
  const description = useWatch({ control: form.control, name: DROP_STUDIO_FIELDS.DESCRIPTION });
  const startsAtLocal = useWatch({ control: form.control, name: DROP_STUDIO_FIELDS.STARTS_AT });
  const endsAtLocal = useWatch({ control: form.control, name: DROP_STUDIO_FIELDS.ENDS_AT });

  const isPublishing = publishStatus.record === 'publishing' || publishStatus.sync === 'syncing';
  const everySelectedRegistered =
    selectedListingIds.length > 0 && selectedListingIds.every((id) => registration[id] === 'registered');
  const previewMediaUri =
    selectedListingIds
      .map((listingId) => listings.find((row) => row.listing_id === listingId))
      .flatMap((listing) => listing?.record.media.filter((asset) => asset.type === 'image') ?? [])[0]?.url ?? null;
  const publishIssues = getDropPublishIssues(form.formState.errors, studio.publishErrors);

  const toggleListing = (listingId: string, checked: boolean) => {
    const current = form.getValues(DROP_STUDIO_FIELDS.LISTING_IDS);
    const next = checked
      ? [...current.filter((id) => id !== listingId), listingId]
      : current.filter((id) => id !== listingId);
    form.setValue(DROP_STUDIO_FIELDS.LISTING_IDS, next, { shouldValidate: true });
  };

  return (
    <form
      className="flex flex-col gap-8"
      onSubmit={(event) => {
        event.preventDefault();
        void studio.publish().then(async () => {
          const formIsValid = await form.trigger();
          if (!formIsValid) {
            const firstInvalidField = Object.values(DROP_STUDIO_FIELDS).find(
              (field) => form.getFieldState(field as keyof DropStudioData).error,
            );
            if (firstInvalidField) scrollToDropStudioField(firstInvalidField);
          }
        });
      }}
    >
      <section className="grid min-w-0 gap-6 rounded-md bg-card p-6 shadow-lg">
        <Typography as="h2" className="text-xl font-semibold">
          {ui('announce')}
        </Typography>
        <SettingsSectionContent>
          <ControlledInputField
            name={DROP_STUDIO_FIELDS.TITLE}
            control={form.control}
            label={ui('dropTitle')}
            placeholder={ui('winterCapsule100NumberedPieces')}
            maxLength={DROP_TITLE_MAX_CHARS}
            disabled={isPublishing}
          />
          <ControlledTextareaField
            name={DROP_STUDIO_FIELDS.DESCRIPTION}
            control={form.control}
            label={ui('description')}
            placeholder={ui('whatIsDroppingAndWhyItMatters')}
            maxLength={DROP_DESCRIPTION_MAX_CHARS}
            disabled={isPublishing}
          />
        </SettingsSectionContent>
      </section>

      <section
        id={DROP_STUDIO_FIELDS.LISTING_IDS}
        tabIndex={-1}
        className="grid min-w-0 gap-6 rounded-md bg-card p-6 shadow-lg"
      >
        <Typography as="h2" className="text-xl font-semibold">
          {ui('listingsInThisDrop')}
        </Typography>
        <Typography as="p" className="text-sm text-muted-foreground">
          {ui('aDropBundlesUpTo')} {DROP_MAX_LISTINGS} {ui('ofYourPublishedListingsEachListingMustBe')}
        </Typography>
        <SettingsSectionContent>
          {studio.catalog === 'loading' ? (
            <Card className="rounded-md p-0">
              <CardContent className="flex items-center gap-2 p-6 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
                {ui('loadingYourListings')}
              </CardContent>
            </Card>
          ) : studio.catalog === 'unavailable' ? (
            <Card className="rounded-md p-0">
              <CardContent className="flex flex-col gap-3 p-6">
                <Typography as="p" className="text-sm text-muted-foreground">
                  {ui('yourCatalogCouldNotBeLoadedRetry')}
                </Typography>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="w-fit rounded-full"
                  onClick={studio.retryCatalog}
                >
                  <RefreshCw className="size-3.5" />
                  {ui('retry')}
                </Button>
              </CardContent>
            </Card>
          ) : listings.length === 0 ? (
            <Card className="rounded-md p-0">
              <CardContent className="flex flex-col gap-2 p-6">
                <Typography as="p" className="text-sm text-muted-foreground">
                  {ui('youHaveNoActiveListingsToBundleYet')}
                </Typography>
                <Link href={MARKETPLACE_ROUTES.SELL} className="inline-flex items-center gap-1 text-sm">
                  {ui('createAListingFirst')}
                  <ExternalLink className="size-3.5" />
                </Link>
              </CardContent>
            </Card>
          ) : (
            <ul className="flex flex-col gap-2">
              {listings.map((listing) => {
                const isSelected = selectedListingIds.includes(listing.listing_id);
                return (
                  <li
                    key={listing.listing_id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-md p-3"
                  >
                    <div className="flex items-center gap-3">
                      <Checkbox
                        id={`drop-listing-${listing.listing_id}`}
                        checked={isSelected}
                        disabled={isPublishing || (!isSelected && selectedListingIds.length >= DROP_MAX_LISTINGS)}
                        onCheckedChange={(checked) => toggleListing(listing.listing_id, checked === true)}
                        aria-label={ui('includeTitleInTheDrop', { title: String(listing.record.title) })}
                      />
                      <Label htmlFor={`drop-listing-${listing.listing_id}`} className="cursor-pointer">
                        <span className="font-medium">{listing.record.title}</span>
                        <span className="ml-2 text-sm text-muted-foreground">
                          {listing.record.sale.format === 'fixed_price'
                            ? formatCommerceMoney(listing.record.sale.unitPrice, displayLocale)
                            : ui('auction')}
                        </span>
                      </Label>
                    </div>
                    {isSelected && (
                      <DropStudioListingRegistrationChip
                        state={registration[listing.listing_id] ?? 'checking'}
                        onRegister={() => void studio.registerListing(listing.listing_id)}
                        disabled={isPublishing}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {form.formState.errors.listingIds && (
            <Typography as="p" role="alert" className="text-sm text-destructive [.light_&]:text-error-foreground">
              {form.formState.errors.listingIds.message}
            </Typography>
          )}
        </SettingsSectionContent>
      </section>

      <section className="grid min-w-0 gap-6 rounded-md bg-card p-6 shadow-lg">
        <Typography as="h2" className="text-xl font-semibold">
          {ui('schedule')}
        </Typography>
        <SettingsSectionContent>
          <div className="grid gap-4 sm:grid-cols-2">
            <DropStudioScheduleField
              form={form}
              name={DROP_STUDIO_FIELDS.STARTS_AT}
              label={ui('launchYourLocalTime')}
              value={startsAtLocal}
              disabled={isPublishing}
            />
            <DropStudioScheduleField
              form={form}
              name={DROP_STUDIO_FIELDS.ENDS_AT}
              label={ui('endOptionalEmptyRunsUntilSellOutOr')}
              value={endsAtLocal}
              disabled={isPublishing}
            />
          </div>
          <Typography as="p" className="text-sm text-muted-foreground">
            {ui('serverTimeGovernsTheseTimesAreYourStated')}
          </Typography>
        </SettingsSectionContent>
      </section>

      <section className="grid min-w-0 gap-6 rounded-md bg-card p-6 shadow-lg">
        <Typography as="h2" className="text-xl font-semibold">
          {ui('caps')}
        </Typography>
        <SettingsSectionContent>
          <div className="grid gap-4 sm:grid-cols-2">
            <ControlledInputField
              name={DROP_STUDIO_FIELDS.TOTAL_QUANTITY}
              control={form.control}
              label={ui('totalQuantity')}
              labelHint={labels('totalQuantityHint', { max: DROP_MAX_TOTAL_QUANTITY })}
              placeholder={ui('howManyUnitsInTotal')}
              disabled={isPublishing}
            />
            <ControlledInputField
              name={DROP_STUDIO_FIELDS.PER_BUYER_LIMIT}
              control={form.control}
              label={ui('perBuyerLimit')}
              labelHint={labels('perBuyerQuantityHint', { max: DROP_MAX_PER_BUYER_LIMIT })}
              placeholder="1"
              disabled={isPublishing}
            />
          </div>
          <Typography as="p" className="text-sm text-muted-foreground">
            {ui('theServiceEnforcesBothCapsUnderConcurrencyPer')}
          </Typography>
        </SettingsSectionContent>
      </section>

      <section className="grid min-w-0 gap-6 rounded-md bg-card p-6 shadow-lg">
        <Typography as="h2" className="text-xl font-semibold">
          {ui('stockDisplay')}
        </Typography>
        <SettingsSectionContent>
          <Controller
            name={DROP_STUDIO_FIELDS.STOCK_DISPLAY}
            control={form.control}
            render={({ field }) => (
              <RadioGroup value={field.value} onValueChange={field.onChange} disabled={isPublishing}>
                <RadioGroupItem
                  value="exact"
                  variant="box"
                  label={ui('exact')}
                  description={ui('buyersSeeTheExactRemainingCountStraightFrom')}
                />
                <RadioGroupItem
                  value="bands"
                  variant="box"
                  label={ui('bands')}
                  description={ui('buyersSeeCoarseTruthfulBandsPlentyLowLast')}
                />
                <RadioGroupItem
                  value="hidden"
                  variant="box"
                  label={ui('hidden')}
                  description={ui('buyersSeeNoStockLevelAtAll')}
                />
              </RadioGroup>
            )}
          />
          <Typography as="p" className="text-sm text-muted-foreground">
            {ui('whicheverYouPickStockIsNeverInventedThe')}
          </Typography>
        </SettingsSectionContent>
      </section>

      <section className="grid min-w-0 gap-6 rounded-md bg-card p-6 shadow-lg">
        <Typography as="h2" className="text-xl font-semibold">
          {ui('format')}
        </Typography>
        <SettingsSectionContent>
          <div className="flex items-center gap-2">
            <Badge variant="secondary">{labels('firstComeFirstServed')}</Badge>
            <Typography as="p" className="text-sm text-muted-foreground">
              {ui('fcfsIsARaceTheServiceAnswersInstantly')}
            </Typography>
          </div>
          <Typography as="p" className="text-sm text-muted-foreground">
            {ui('theDropSTermsAreLockedAtLaunch')}
          </Typography>
        </SettingsSectionContent>
      </section>

      <section className="grid min-w-0 gap-6 rounded-md bg-card p-6 shadow-lg">
        <Typography as="h2" className="text-xl font-semibold">
          {ui('previewAsShopper')}
        </Typography>
        <SettingsSectionContent>
          <DropStudioPreviewCard
            title={title}
            description={description}
            mediaUri={previewMediaUri}
            startsAtIso={toPreviewIso(startsAtLocal)}
            endsAtIso={
              endsAtLocal !== '' && !Number.isNaN(Date.parse(endsAtLocal)) ? new Date(endsAtLocal).toISOString() : null
            }
            listingCount={selectedListingIds.length}
          />
        </SettingsSectionContent>
      </section>

      <section className="flex flex-col gap-3">
        {studio.publishErrors.length > 0 && (
          <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-4">
            {publishStatus.record !== 'failed' && (
              <Typography as="p" className="text-sm font-semibold text-destructive [.light_&]:text-error-foreground">
                {ui('theDropRecordIsNotValidYet')}
              </Typography>
            )}
            <ul className="mt-1 list-disc pl-5">
              {studio.publishErrors.map((message) => (
                <li key={message} className="text-sm text-destructive [.light_&]:text-error-foreground">
                  {message}
                </li>
              ))}
            </ul>
          </div>
        )}
        {!everySelectedRegistered && selectedListingIds.length > 0 && (
          <Typography as="p" className="text-sm text-muted-foreground">
            {ui('publishingUnlocksOnceEveryBundledListingShowsRegistered')}
          </Typography>
        )}
        {publishIssues.length > 0 && (
          <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3" role="alert">
            <RequiredToPublishSummary
              items={publishIssues.map(({ field, label, message }) => ({
                id: field,
                label: DROP_STUDIO_FIELD_LABELS[field] ? labels(label) : label,
                description: message,
                onSelect: () => scrollToDropStudioField(field),
              }))}
              titleClassName="text-sm font-semibold text-destructive [.light_&]:text-error-foreground"
              listClassName="mt-1 list-disc pl-5 text-sm"
              itemClassName="text-destructive underline underline-offset-2 [.light_&]:text-error-foreground"
            />
          </div>
        )}
        <Button
          type="submit"
          className="w-fit rounded-full"
          disabled={isPublishing || !everySelectedRegistered || publishStatus.record === 'ok'}
        >
          {publishStatus.record === 'publishing' ? ui('publishing') : ui('publishDrop')}
        </Button>
        <DropStudioPublishTruths studio={studio} />
      </section>
    </form>
  );
}

const DROP_STUDIO_FIELD_LABELS: Record<string, string> = {
  title: 'dropTitle',
  description: 'description',
  listingIds: 'listings',
  startsAtLocal: 'launchTime',
  endsAtLocal: 'endTime',
  totalQuantity: 'totalQuantity',
  perBuyerLimit: 'perBuyerLimit',
  stockDisplay: 'stockDisplay',
};

function getDropPublishIssues(
  errors: Record<string, { message?: unknown } | undefined>,
  publishErrors: string[],
): { field: string; label: string; message: string }[] {
  const issues = Object.entries(errors)
    .filter(([, error]) => error)
    .map(([field, error]) => ({
      field,
      label: DROP_STUDIO_FIELD_LABELS[field] ?? field,
      message: typeof error?.message === 'string' ? error.message : '',
    }));
  for (const error of publishErrors) {
    const [field, ...messageParts] = error.split(':');
    if (DROP_STUDIO_FIELD_LABELS[field] && !issues.some((issue) => issue.field === field)) {
      issues.push({ field, label: DROP_STUDIO_FIELD_LABELS[field], message: messageParts.join(':').trim() });
    }
  }
  return issues;
}

function scrollToDropStudioField(field: string): void {
  const control = document.getElementById(field) ?? document.getElementById(`drop-${field}`);
  if (!control) return;
  control.scrollIntoView({ block: 'center' });
  if (control instanceof HTMLElement) control.focus();
}

/** Publish status summary with the homeserver/service detail available on demand. */
function DropStudioPublishTruths({ studio }: { studio: UseDropStudioResult }) {
  const ui = useTranslations('DropStudioComposer');
  const { publishStatus, publishedDropId } = studio;
  if (publishStatus.record === 'idle' || publishStatus.record === 'publishing') return null;
  const isScheduled = publishStatus.record === 'ok' && publishStatus.sync === 'ok';
  const statusLabel = isScheduled ? ui('scheduled') : ui('draft');
  return (
    <div className="flex flex-col gap-2 rounded-md p-4" role="status">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={isScheduled ? 'secondary' : 'outline'}>{statusLabel}</Badge>
        <Typography as="p" className="text-sm text-muted-foreground">
          {isScheduled ? ui('theDropIsRegisteredAndWaitingForThe') : ui('theDropIsNotRegisteredWithTheService')}
        </Typography>
      </div>
      <details className="rounded-md p-3">
        <summary className="cursor-pointer text-sm font-medium">{ui('technicalDetails')}</summary>
        <div className="mt-3 flex flex-col gap-2">
          <DropStudioTruthRow
            label={ui('recordOnYourHomeserver')}
            state={publishStatus.record === 'ok' ? 'ok' : 'failed'}
          />
          <div className="flex flex-wrap items-center gap-2">
            <DropStudioTruthRow
              label={ui('registeredWithTheService')}
              state={publishStatus.sync === 'ok' ? 'ok' : publishStatus.sync === 'syncing' ? 'pending' : 'failed'}
            />
            {publishStatus.sync === 'failed' && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="rounded-full"
                onClick={() => void studio.retrySync()}
              >
                <RefreshCw className="size-3.5" />
                {ui('retryRegistration')}
              </Button>
            )}
          </div>
        </div>
      </details>
      {publishStatus.record === 'ok' && publishedDropId && (
        <Link href={`${MARKETPLACE_ROUTES.SELL_DROPS}/${publishedDropId}`} className="inline-flex w-fit text-sm">
          {ui('openMissionControl')}
        </Link>
      )}
    </div>
  );
}

function DropStudioTruthRow({ label, state }: { label: string; state: 'ok' | 'pending' | 'failed' }) {
  const ui = useTranslations('DropStudioComposer');
  return (
    <span className="inline-flex items-center gap-1.5 text-sm">
      {state === 'ok' && <CheckCircle2 className="size-4 text-brand" aria-hidden />}
      {state === 'pending' && <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />}
      {state === 'failed' && (
        <XCircle className="size-4 text-destructive [.light_&]:text-error-foreground" aria-hidden />
      )}
      {label}
      <span className="sr-only">
        {state === 'ok' ? ui('done') : state === 'pending' ? ui('inProgress') : ui('failed')}
      </span>
    </span>
  );
}

function DropStudioListingRegistrationChip({
  state,
  onRegister,
  disabled,
}: {
  state: DropStudioListingRegistration;
  onRegister: () => void;
  disabled: boolean;
}) {
  const ui = useTranslations('DropStudioComposer');
  if (state === 'registered') {
    return <Badge variant="secondary">{ui('registered')}</Badge>;
  }
  if (state === 'checking') {
    return (
      <Badge variant="outline">
        <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />
        {ui('checking')}
      </Badge>
    );
  }
  return (
    <span className="inline-flex items-center gap-2">
      <Badge variant="outline">{state === 'unregistered' ? ui('notRegistered') : ui('registrationUnknown')}</Badge>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        className="rounded-full"
        disabled={disabled}
        onClick={onRegister}
      >
        {ui('register')}
      </Button>
    </span>
  );
}

/**
 * datetime-local inputs speak the device time zone; the record speaks UTC.
 * Rendering both under the field is the explicit-timezone requirement — the
 * seller sees exactly what the public record will say.
 */
function DropStudioScheduleField({
  form,
  name,
  label,
  value,
  disabled,
}: {
  form: UseDropStudioResult['form'];
  name: typeof DROP_STUDIO_FIELDS.STARTS_AT | typeof DROP_STUDIO_FIELDS.ENDS_AT;
  label: string;
  value: string;
  disabled: boolean;
}) {
  const ui = useTranslations('DropStudioComposer');
  const locale = useLocale();
  const parsedMs = value.trim() === '' ? Number.NaN : Date.parse(value);
  const error = form.formState.errors[name];
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={`drop-${name}`} className={FORM_LABEL_CLASSES}>
        {label}
      </Label>
      <Controller
        name={name}
        control={form.control}
        render={({ field }) => (
          <div className="flex items-center gap-2">
            <Input
              theme="dashed"
              id={`drop-${name}`}
              type="datetime-local"
              value={field.value}
              onChange={field.onChange}
              onBlur={field.onBlur}
              max="9999-12-31T23:59"
              disabled={disabled}
              aria-invalid={!!error}
            />
            {name === DROP_STUDIO_FIELDS.ENDS_AT && field.value !== '' && (
              <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => field.onChange('')}>
                {ui('clear')}
              </Button>
            )}
          </div>
        )}
      />
      {!Number.isNaN(parsedMs) && (
        <Typography as="p" className="text-xs text-muted-foreground">
          {ui('local')} {new Date(parsedMs).toLocaleString(locale)} {ui('utc')}{' '}
          {new Date(parsedMs).toISOString().replace('T', ' ').slice(0, 16)}
        </Typography>
      )}
      {error && (
        <Typography as="p" role="alert" className="text-sm text-destructive [.light_&]:text-error-foreground">
          {error.message}
        </Typography>
      )}
    </div>
  );
}

function toPreviewIso(startsAtLocal: string): string {
  const parsed = Date.parse(startsAtLocal);
  // An unset/invalid launch previews as "one hour from now" so the card shows
  // the announced shape — labeled an estimate either way.
  return Number.isNaN(parsed) ? new Date(Date.now() + 60 * 60_000).toISOString() : new Date(parsed).toISOString();
}
