'use client';

import { useEffect, useRef, useState } from 'react';
import { Globe, Pencil, Plus, Trash2 } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/atoms/Button/Button';
import { Card, CardContent } from '@/atoms/Card/Card';
import { Container } from '@/atoms/Container/Container';
import { Input } from '@/atoms/Input/Input';
import { Label } from '@/atoms/Label/Label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/atoms/Select/Select';
import { Skeleton } from '@/atoms/Skeleton/Skeleton';
import { Typography } from '@/atoms/Typography/Typography';
import { isListingCurrencyCode, LISTING_CURRENCY_CODES, listingCurrencyPickerLabel } from '@/config/currencies';
import { FORM_LABEL_CLASSES } from '@/config/forms';
import { CommerceController } from '@/controllers/commerce/commerce';
import { useMarketplaceShippingProfiles } from '@/hooks/useMarketplaceShippingProfiles/useMarketplaceShippingProfiles';
import { useShippingThresholdsCapability } from '@/hooks/useShippingThresholdsCapability/useShippingThresholdsCapability';
import { assetForListingCurrency } from '@/libs/commerce/pricing';
import type { ShippingProfileSnapshot } from '@/libs/commerce/shipping-profile';
import { shippedCountries } from '@/libs/commerce/shipping-zones';
import {
  emptyShippingZone,
  formatShippingZoneFormIssue,
  hasThresholdShippingRate,
  type ShippingZoneFormValue,
  shippingZonesFromForm,
  shippingZonesToForm,
} from '@/libs/commerce/shipping-zones-form';
import { formatShipsToCountries, isAssignedCountryCode, parseShipsToField } from '@/libs/commerce/ships-to';
import { MarketplaceShippingZonesEditor } from '@/organisms/Marketplace/MarketplaceShippingZonesEditor';

type Draft = {
  profileId: string | null;
  name: string;
  currency: string;
  /** The stored profile's own decimals, kept when editing so its prices are never re-read in a different unit. */
  exponent: number;
  origins: string;
  excluded: string;
  zones: ShippingZoneFormValue[];
};

function newDraft(): Draft {
  return {
    profileId: null,
    name: '',
    currency: 'USD',
    exponent: assetForListingCurrency('USD').exponent,
    origins: '',
    excluded: '',
    zones: [emptyShippingZone()],
  };
}

function draftFromProfile({ record }: ShippingProfileSnapshot): Draft {
  return {
    profileId: record.profileId,
    name: record.name,
    currency: record.currency,
    exponent: record.exponent,
    origins: record.origins.join(', '),
    excluded: record.excludedCountries.join(', '),
    zones: shippingZonesToForm(record.zones, { currency: record.currency, exponent: record.exponent }),
  };
}

function countryListProblem(label: string, value: string): string | null {
  const invalid = parseShipsToField(value).filter((code) => !isAssignedCountryCode(code));
  return invalid.length > 0 ? `${label}: not a two-letter country code: ${invalid.join(', ')}.` : null;
}

/** What a profile ships to, for the list: the named countries, or "the rest of the world" when a zone covers it. */
function reachSummary(snapshot: ShippingProfileSnapshot): string {
  const countries = shippedCountries(snapshot.record.zones, snapshot.record.excludedCountries);
  if (countries === null) return 'Ships worldwide';
  return countries.length > 0 ? `Ships to ${formatShipsToCountries(countries)}` : 'Ships nowhere';
}

/** The seller's reusable shipping profiles: where they ship from, which countries they ship to, and what each zone charges. */
export function MarketplaceShippingProfilesCard() {
  const locale = useLocale();
  const ui = useTranslations('MarketplaceShippingProfilesCard');
  const zonesUi = useTranslations('MarketplaceShippingZonesEditor');
  const { state, save, remove } = useMarketplaceShippingProfiles();
  const shippingThresholdsAvailable = useShippingThresholdsCapability();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const mountedRef = useRef(true);
  const draftSessionRef = useRef(0);
  const submitTokenRef = useRef(0);
  const activeSubmitRef = useRef<number | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      draftSessionRef.current += 1;
      activeSubmitRef.current = null;
    };
  }, []);

  const openDraft = (next: Draft) => {
    draftSessionRef.current += 1;
    activeSubmitRef.current = null;
    setSaving(false);
    setProblems([]);
    setDraft(next);
  };

  const cancelDraft = () => {
    draftSessionRef.current += 1;
    activeSubmitRef.current = null;
    setSaving(false);
    setDraft(null);
    setProblems([]);
  };

  const editingStored = draft !== null && draft.profileId !== null;
  const knownCurrency = draft !== null && isListingCurrencyCode(draft.currency);
  const currency = draft && isListingCurrencyCode(draft.currency) ? draft.currency : 'USD';
  const asset =
    draft !== null && editingStored
      ? { currency: draft.currency, exponent: draft.exponent }
      : assetForListingCurrency(currency);

  const submit = async () => {
    if (!draft || activeSubmitRef.current !== null) return;
    const snapshot = draft;
    const session = draftSessionRef.current;
    const token = ++submitTokenRef.current;
    activeSubmitRef.current = token;
    setSaving(true);
    try {
      const found: string[] = [];
      const name = snapshot.name.trim();
      if (name === '' || name.length > 100) found.push('Give the profile a name of 1-100 characters.');
      for (const problem of [
        countryListProblem('Ships from', snapshot.origins),
        countryListProblem('Never ship to', snapshot.excluded),
      ]) {
        if (problem) found.push(problem);
      }
      const storedZones =
        state.status === 'ready'
          ? (state.profiles.find(({ record }) => record.profileId === snapshot.profileId)?.record.zones ?? [])
          : [];
      let thresholdsAvailableForSubmit = shippingThresholdsAvailable;
      if (hasThresholdShippingRate(snapshot.zones)) {
        try {
          thresholdsAvailableForSubmit = (await CommerceController.fetchShippingThresholdsAvailable()) === true;
        } catch {
          thresholdsAvailableForSubmit = false;
        }
        if (draftSessionRef.current !== session || activeSubmitRef.current !== token) return;
      }
      const zones = shippingZonesFromForm(snapshot.zones, asset, storedZones, {
        shippingThresholdsAvailable: thresholdsAvailableForSubmit,
      });
      if (!zones.ok) {
        found.push(
          ...zones.issues.map((issue) =>
            formatShippingZoneFormIssue(issue, {
              positiveFreeOverThreshold: ({ zone, rate, currency: currencyCode }) =>
                zonesUi('positiveFreeOverThresholdError', {
                  zone: String(zone),
                  rate: String(rate),
                  currency: currencyCode,
                }),
              thresholdNotSupported: ({ zone, rate }) =>
                zonesUi('thresholdNotSupportedError', {
                  zone: String(zone),
                  rate: String(rate),
                }),
            }),
          ),
        );
      }
      setProblems(found);
      if (found.length > 0 || !zones.ok) return;
      const saved = await save(snapshot.profileId, {
        name,
        currency: asset.currency,
        exponent: asset.exponent,
        origins: parseShipsToField(snapshot.origins),
        excludedCountries: parseShipsToField(snapshot.excluded),
        zones: zones.zones,
      });
      if (draftSessionRef.current !== session || activeSubmitRef.current !== token) return;
      if (saved) setDraft(null);
    } finally {
      if (activeSubmitRef.current === token) {
        activeSubmitRef.current = null;
        if (mountedRef.current) setSaving(false);
      }
    }
  };

  return (
    <Card role="region" aria-labelledby="shipping-profiles-heading" className="rounded-md p-0 shadow-lg">
      <CardContent className="grid gap-6 p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <Typography as="h2" id="shipping-profiles-heading" className="text-xl font-semibold">
              {ui('shippingProfiles')}
            </Typography>
            <Typography as="p" className="mt-1 max-w-xl text-sm text-muted-foreground">
              {ui('aProfileSaysWhereYourGoodsShipFrom')}
            </Typography>
          </div>
          {draft === null && state.status === 'ready' && (
            <Button className="rounded-full" onClick={() => openDraft(newDraft())}>
              <Plus className="size-4" />
              {ui('addProfile')}
            </Button>
          )}
        </div>

        {draft !== null && (
          <div
            className="grid gap-4"
            role="group"
            aria-label={draft.profileId ? ui('editShippingProfile') : ui('newShippingProfile')}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <Container className="gap-2">
                <Label htmlFor="shipping-profile-name" className={FORM_LABEL_CLASSES}>
                  {ui('profileName')}
                </Label>
                <Input
                  theme="dashed"
                  id="shipping-profile-name"
                  value={draft.name}
                  disabled={saving}
                  placeholder={ui('printfulWorldwide')}
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                />
              </Container>
              <Container className="gap-2">
                <Label htmlFor="shipping-profile-currency" className={FORM_LABEL_CLASSES}>
                  {ui('currency')}
                </Label>
                <Select
                  value={editingStored ? draft.currency : currency}
                  disabled={saving || draft.profileId !== null}
                  onValueChange={(next) =>
                    setDraft({
                      ...draft,
                      currency: next,
                      exponent: assetForListingCurrency(next as typeof currency).exponent,
                    })
                  }
                >
                  <SelectTrigger theme="secondary" id="shipping-profile-currency" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {LISTING_CURRENCY_CODES.map((code) => (
                      <SelectItem key={code} value={code}>
                        {listingCurrencyPickerLabel(code, locale)}
                      </SelectItem>
                    ))}
                    {editingStored && !knownCurrency && (
                      <SelectItem value={draft.currency}>{draft.currency}</SelectItem>
                    )}
                  </SelectContent>
                </Select>
                {draft.profileId !== null && (
                  <Typography as="p" className="text-xs text-muted-foreground">
                    {ui('aProfilePricesOnlyListingsInItsOwn')}
                  </Typography>
                )}
              </Container>
              <Container className="gap-2">
                <Label htmlFor="shipping-profile-origins" className={FORM_LABEL_CLASSES}>
                  {ui('shipsFromOptional')}
                </Label>
                <Input
                  theme="dashed"
                  id="shipping-profile-origins"
                  value={draft.origins}
                  disabled={saving}
                  placeholder={ui('usDe')}
                  onChange={(event) => setDraft({ ...draft, origins: event.target.value })}
                />
              </Container>
              <Container className="gap-2">
                <Label htmlFor="shipping-profile-excluded" className={FORM_LABEL_CLASSES}>
                  {ui('neverShipToOptional')}
                </Label>
                <Input
                  theme="dashed"
                  id="shipping-profile-excluded"
                  value={draft.excluded}
                  disabled={saving}
                  placeholder="RU"
                  onChange={(event) => setDraft({ ...draft, excluded: event.target.value })}
                />
              </Container>
            </div>
            <MarketplaceShippingZonesEditor
              idPrefix="shipping-profile"
              zones={draft.zones}
              asset={asset}
              disabled={saving}
              shippingThresholdsAvailable={shippingThresholdsAvailable}
              onChange={(zones) => setDraft({ ...draft, zones })}
            />
            {problems.length > 0 && (
              <ul role="alert" className="grid list-disc gap-1 pl-5 text-sm text-destructive">
                {problems.map((problem) => (
                  <li key={problem}>{problem}</li>
                ))}
              </ul>
            )}
            <div className="flex gap-2">
              <Button className="rounded-full" disabled={saving} onClick={() => void submit()}>
                {ui('saveProfile')}
              </Button>
              <Button variant="secondary" className="rounded-full" disabled={saving} onClick={cancelDraft}>
                {ui('cancel')}
              </Button>
            </div>
          </div>
        )}

        {state.status === 'loading' && <Skeleton className="h-20 w-full" />}
        {state.status === 'error' && (
          <Typography as="p" className="text-sm text-destructive" role="alert">
            {ui('yourShippingProfilesCouldNotBeLoadedReload')}
          </Typography>
        )}
        {state.status === 'ready' && (
          <div className="grid gap-3">
            {state.profiles.map((snapshot) => (
              <div
                key={snapshot.record.profileId}
                className="flex flex-wrap items-center justify-between gap-4 rounded-md border border-border p-4"
              >
                <div className="min-w-0">
                  <Typography as="h3" className="font-semibold">
                    {snapshot.record.name}
                  </Typography>
                  <Typography as="p" className="mt-1 text-sm text-muted-foreground">
                    {snapshot.record.zones.length} {snapshot.record.zones.length === 1 ? ui('zone') : ui('zones')} ·{' '}
                    {snapshot.record.currency} · {reachSummary(snapshot)}
                  </Typography>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    size="icon"
                    variant="ghost"
                    className="rounded-full"
                    disabled={saving}
                    aria-label={ui('editName', { name: String(snapshot.record.name) })}
                    onClick={() => openDraft(draftFromProfile(snapshot))}
                  >
                    <Pencil className="size-4" />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="rounded-full"
                    disabled={saving}
                    aria-label={ui('deleteName', { name: String(snapshot.record.name) })}
                    onClick={() => void remove(snapshot.record.profileId)}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              </div>
            ))}
            {state.unreadable.map((profileId) => (
              <Typography key={profileId} as="p" className="text-sm text-destructive" role="alert">
                {ui('theProfileFile')}
                {profileId}
                {ui('cannotBeReadAsAShippingProfileSo')}
              </Typography>
            ))}
            {state.profiles.length === 0 && state.unreadable.length === 0 && draft === null && (
              <div className="flex min-h-32 flex-col items-center justify-center text-center">
                <Globe className="mb-3 size-8 text-muted-foreground" />
                <Typography as="p" className="max-w-md text-sm text-muted-foreground">
                  {ui('noShippingProfilesYetAddOneToShip')}
                </Typography>
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
