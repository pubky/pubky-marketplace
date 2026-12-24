'use client';

import { useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, MapPin, Pencil, Plus, Star, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { getMarketplaceHomeRoute, matchMarketplaceDropRoute } from '@/app/routes';
import { Badge } from '@/atoms/Badge/Badge';
import { Button } from '@/atoms/Button/Button';
import { Card, CardContent } from '@/atoms/Card/Card';
import { Container } from '@/atoms/Container/Container';
import { Heading } from '@/atoms/Heading/Heading';
import { Link } from '@/atoms/Link/Link';
import { Skeleton } from '@/atoms/Skeleton/Skeleton';
import { Typography } from '@/atoms/Typography/Typography';
import { useDefaultAddressCountry } from '@/hooks/useDefaultAddressCountry/useDefaultAddressCountry';
import {
  bareDeliveryAddressId,
  useMarketplaceAddressBook,
} from '@/hooks/useMarketplaceAddressBook/useMarketplaceAddressBook';
import {
  type MarketplaceAddressFormData,
  marketplaceAddressFormDefaults,
  marketplaceAddressFormSchema,
} from '@/hooks/useMarketplaceAddressBook/useMarketplaceAddressBook.types';
import { useLocalizedFormResolver } from '@/i18n/useLocalizedFormResolver';
import type { CommerceDeliveryAddressModelSchema } from '@/models/commerce/commerce.schema';
import { ControlledInputField } from '@/molecules/ControlledInputField/ControlledInputField';
import { MarketplaceAddressFields } from '@/molecules/MarketplaceAddressFields/MarketplaceAddressFields';
import { SettingsSectionContent } from '@/molecules/Settings/SettingsSectionContent/SettingsSectionContent';
import { MarketplaceContentLayout } from '@/organisms/Marketplace/MarketplaceContentLayout';
import { useStoreState } from '@/providers/StoreStateProvider/StoreStateProvider';

export function MarketplaceAddressSettings() {
  const navigation = useTranslations('Navigation');
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('MarketplaceAddressSettings');
  const storeState = useStoreState();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { addresses, isLoading, save, remove, setDefault } = useMarketplaceAddressBook();
  const defaultAddressCountry = useDefaultAddressCountry();
  const returnTo = searchParams.get('returnTo');
  const returnPath = returnTo && matchMarketplaceDropRoute(returnTo) ? returnTo : null;
  // null: list only; 'new': creating; otherwise the composite id being edited.
  const [editingId, setEditingId] = useState<string | null>(null);
  const form = useForm<MarketplaceAddressFormData>({
    resolver: useLocalizedFormResolver(marketplaceAddressFormSchema),
    defaultValues: marketplaceAddressFormDefaults,
    mode: 'onChange',
  });

  const beginCreate = () => {
    form.reset({ ...marketplaceAddressFormDefaults, countryCode: defaultAddressCountry });
    setEditingId('new');
  };

  const beginEdit = (address: CommerceDeliveryAddressModelSchema) => {
    form.reset({
      label: address.label,
      name: address.name,
      line1: address.line1,
      line2: address.line2,
      city: address.city,
      region: address.region,
      postalCode: address.postal_code,
      countryCode: address.country_code,
    });
    setEditingId(address.id);
  };

  const submit = form.handleSubmit(async (data) => {
    const editing = addresses.find(({ id }) => id === editingId);
    if (await save(editing ? bareDeliveryAddressId(editing) : null, data)) {
      form.reset(marketplaceAddressFormDefaults);
      setEditingId(null);
      if (returnPath) router.push(returnPath);
    }
  });

  return (
    <MarketplaceContentLayout className="pb-28">
      <Container overrideDefaults className="flex w-full flex-col gap-6">
        <Link
          href={getMarketplaceHomeRoute(storeState)}
          overrideDefaults
          className="inline-flex w-fit items-center gap-2 text-sm text-muted-foreground"
        >
          <ArrowLeft className="size-4" />
          {storeState.kind !== 'off' ? navigation('shop') : ui('market')}
        </Link>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <Badge className="mb-4">{ui('savedAddressBookOnThisDevice')}</Badge>
            <Heading level={1} size="xl" className="text-4xl sm:text-6xl">
              {ui('deliveryAddresses')}
            </Heading>
            <Typography as="p" className="mt-2 max-w-xl text-muted-foreground">
              {productText('yourAddressIsEncryptedOnThisDeviceToThe')}
            </Typography>
          </div>
          {editingId === null && (
            <Button className="rounded-full" onClick={beginCreate}>
              <Plus className="size-4" />
              {ui('addAddress')}
            </Button>
          )}
        </div>

        {editingId !== null && (
          <Card className="rounded-md p-0 shadow-lg">
            <CardContent className="grid gap-6 p-6">
              <Typography as="h2" className="text-xl font-semibold">
                {editingId === 'new' ? ui('newAddress') : ui('editAddress')}
              </Typography>
              <SettingsSectionContent>
                <ControlledInputField
                  name="label"
                  control={form.control}
                  label={ui('label')}
                  placeholder={ui('home')}
                />
                <ControlledInputField name="name" control={form.control} label={ui('recipient')} />
                <MarketplaceAddressFields control={form.control} setValue={form.setValue} />
                <div className="flex gap-2">
                  <Button className="rounded-full" onClick={() => void submit()}>
                    {ui('saveAddress')}
                  </Button>
                  <Button variant="secondary" className="rounded-full" onClick={() => setEditingId(null)}>
                    {ui('cancel')}
                  </Button>
                </div>
              </SettingsSectionContent>
            </CardContent>
          </Card>
        )}

        {isLoading ? (
          <Skeleton className="h-32 w-full" />
        ) : addresses.length ? (
          <div className="grid gap-3">
            {addresses.map((address) => (
              <Card key={address.id} className="rounded-md p-0">
                <CardContent className="flex flex-wrap items-center justify-between gap-4 p-6">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Typography as="h2" className="font-semibold">
                        {address.label}
                      </Typography>
                      {address.is_default && <Badge variant="secondary">{ui('default')}</Badge>}
                    </div>
                    <Typography as="p" className="mt-1 text-sm text-muted-foreground">
                      {address.name} · {address.line1}
                      {address.line2 ? `, ${address.line2}` : ''}, {address.city}, {address.region}{' '}
                      {address.postal_code}, {address.country_code}
                    </Typography>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {!address.is_default && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="rounded-full"
                        onClick={() => void setDefault(address)}
                      >
                        <Star className="size-4" />
                        {ui('makeDefault')}
                      </Button>
                    )}
                    <Button
                      size="icon"
                      variant="ghost"
                      className="rounded-full"
                      aria-label={ui('editLabel', { label: String(address.label) })}
                      onClick={() => beginEdit(address)}
                    >
                      <Pencil className="size-4" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="rounded-full"
                      aria-label={ui('deleteLabel', { label: String(address.label) })}
                      onClick={() => void remove(address)}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        ) : editingId === null ? (
          <div className="flex min-h-48 flex-col items-center justify-center rounded-md text-center">
            <MapPin className="mb-3 size-10 text-muted-foreground" />
            <Heading level={2} size="md">
              {ui('noSavedAddresses')}
            </Heading>
            <Typography as="p" className="mt-2 max-w-md text-sm text-muted-foreground">
              {ui('saveAnAddressHereOrDuringCheckoutAnd')}
            </Typography>
          </div>
        ) : null}
      </Container>
    </MarketplaceContentLayout>
  );
}
