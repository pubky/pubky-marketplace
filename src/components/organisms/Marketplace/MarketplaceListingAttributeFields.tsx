'use client';

import { useTranslations } from 'next-intl';
import { Controller, type UseFormReturn, useWatch } from 'react-hook-form';
import { Button } from '@/atoms/Button/Button';
import { Container } from '@/atoms/Container/Container';
import { Input } from '@/atoms/Input/Input';
import { Label } from '@/atoms/Label/Label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/atoms/Select/Select';
import { Typography } from '@/atoms/Typography/Typography';
import { FORM_LABEL_CLASSES, FORM_REQUIRED_LABEL_CLASSES } from '@/config/forms';
import { isStoreMode } from '@/config/store-mode';
import {
  COMMERCE_BRAND_SUGGESTIONS,
  type CommerceAttributeField,
  commerceAttributeFieldsFor,
} from '@/config/taxonomy/taxonomy';
import {
  CREATE_MARKETPLACE_LISTING_FIELDS,
  type CreateMarketplaceListingData,
  listingAttributeFormField,
} from '@/hooks/useCreateMarketplaceListing/useCreateMarketplaceListing.types';
import { useMarketplaceTaxonomy } from '@/i18n/useMarketplaceTaxonomy';
import { cn } from '@/libs/utils/utils';

/** Radix selects cannot hold an empty-string item, so optional selects map this sentinel to "". */
const NOT_SPECIFIED = '__not_specified__';

export interface MarketplaceListingAttributeFieldsProps {
  form: UseFormReturn<CreateMarketplaceListingData>;
  isPublishing: boolean;
}

/**
 * The category-dependent "item specifics" block of the sell/edit studio:
 * once a category is chosen, the attribute fields its taxonomy entry defines
 * appear (size is required for fashion leaves with a size chart; everything
 * else is optional). Attributes on foreign records that this form cannot
 * express are preserved outside the form (see `partitionListingAttributes`).
 */
export function MarketplaceListingAttributeFields({ form, isPublishing }: MarketplaceListingAttributeFieldsProps) {
  const ui = useTranslations('MarketplaceListingAttributeFields');
  const categoryId = useWatch({ control: form.control, name: CREATE_MARKETPLACE_LISTING_FIELDS.CATEGORY });
  const fields = categoryId ? commerceAttributeFieldsFor(categoryId) : [];
  if (fields.length === 0) return null;

  return (
    <div className="flex flex-col gap-4" data-cy="marketplace-listing-attributes">
      <div>
        <Typography as="h3" className="font-semibold">
          {ui('itemSpecifics')}
        </Typography>
        <Typography as="p" className="text-sm text-muted-foreground">
          {ui('detailsBuyersExpectForThisCategoryOnlyFilled')}
        </Typography>
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        {fields.map((field) => (
          <AttributeField key={field.key} field={field} form={form} isPublishing={isPublishing} />
        ))}
      </div>
    </div>
  );
}

function AttributeField({
  field: sourceField,
  form,
  isPublishing,
}: {
  field: CommerceAttributeField;
  form: UseFormReturn<CreateMarketplaceListingData>;
  isPublishing: boolean;
}) {
  const taxonomy = useMarketplaceTaxonomy();
  const field = {
    ...sourceField,
    label: taxonomy.attribute(sourceField.key),
    options: sourceField.options?.map((option) => ({
      ...option,
      label: taxonomy.value(sourceField.key, option.value),
    })),
  };
  const formField = listingAttributeFormField(field.key);
  if (!formField) return null;

  switch (field.input) {
    case 'select':
      return <AttributeSelect field={field} form={form} formField={formField} isPublishing={isPublishing} />;
    case 'multi-select':
      return <AttributeMultiSelect field={field} form={form} formField={formField} isPublishing={isPublishing} />;
    case 'brand':
      return <AttributeBrandInput field={field} form={form} formField={formField} isPublishing={isPublishing} />;
    case 'text':
      return <AttributeTextInput field={field} form={form} formField={formField} isPublishing={isPublishing} />;
  }
}

interface AttributeInputProps {
  field: CommerceAttributeField;
  form: UseFormReturn<CreateMarketplaceListingData>;
  formField: string;
  isPublishing: boolean;
}

function AttributeSelect({ field, form, formField, isPublishing }: AttributeInputProps) {
  const ui = useTranslations('MarketplaceListingAttributeFields');
  const inputId = `marketplace-attribute-${field.key}`;
  const required = field.required && !isStoreMode();
  return (
    <Container className="gap-2">
      <Label
        htmlFor={inputId}
        // A required item specific (Size on sized apparel) blocks publishing like the fields marked in the form.
        className={cn(FORM_LABEL_CLASSES, required && FORM_REQUIRED_LABEL_CLASSES)}
        data-required={required || undefined}
      >
        {field.label}
        {!required && ` ${ui('optional')}`}
      </Label>
      <Controller
        name={formField as typeof CREATE_MARKETPLACE_LISTING_FIELDS.ATTR_SIZE}
        control={form.control}
        render={({ field: controller, fieldState }) => (
          <>
            <Select
              value={controller.value === '' ? undefined : controller.value}
              onValueChange={(value) => controller.onChange(value === NOT_SPECIFIED ? '' : value)}
              disabled={isPublishing}
            >
              <SelectTrigger
                theme="secondary"
                id={inputId}
                className="w-full"
                aria-invalid={!!fieldState.error}
                aria-required={required || undefined}
              >
                <SelectValue
                  placeholder={
                    required ? ui('chooseAValue1', { value1: String(field.label.toLowerCase()) }) : ui('notSpecified')
                  }
                />
              </SelectTrigger>
              <SelectContent>
                {!required && <SelectItem value={NOT_SPECIFIED}>{ui('notSpecified')}</SelectItem>}
                {(field.options ?? []).map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {fieldState.error && (
              <Typography as="p" role="alert" className="text-sm text-destructive">
                {fieldState.error.message}
              </Typography>
            )}
          </>
        )}
      />
    </Container>
  );
}

function AttributeMultiSelect({ field, form, formField, isPublishing }: AttributeInputProps) {
  const ui = useTranslations('MarketplaceListingAttributeFields');
  return (
    <Container className="gap-2 sm:col-span-2">
      <Label className={FORM_LABEL_CLASSES}>
        {ui('optionalLimit', { label: field.label, limit: field.maxValues ?? 1 })}
      </Label>
      <Controller
        name={formField as typeof CREATE_MARKETPLACE_LISTING_FIELDS.ATTR_COLORS}
        control={form.control}
        render={({ field: controller, fieldState }) => {
          const selected: string[] = controller.value ?? [];
          const toggle = (value: string) => {
            if (selected.includes(value)) {
              controller.onChange(selected.filter((entry) => entry !== value));
            } else if (field.maxValues === undefined || selected.length < field.maxValues) {
              controller.onChange([...selected, value]);
            }
          };
          return (
            <>
              <div
                role="group"
                aria-label={field.label}
                className="flex flex-wrap gap-2"
                data-cy={`marketplace-attribute-${field.key}`}
              >
                {(field.options ?? []).map((option) => {
                  const isSelected = selected.includes(option.value);
                  const isAtLimit = !isSelected && field.maxValues !== undefined && selected.length >= field.maxValues;
                  return (
                    <Button
                      key={option.value}
                      type="button"
                      size="sm"
                      variant={isSelected ? 'default' : 'secondary'}
                      className="rounded-full"
                      aria-pressed={isSelected}
                      disabled={isPublishing || isAtLimit}
                      onClick={() => toggle(option.value)}
                    >
                      {option.label}
                    </Button>
                  );
                })}
              </div>
              {fieldState.error && (
                <Typography as="p" role="alert" className="text-sm text-destructive">
                  {fieldState.error.message}
                </Typography>
              )}
            </>
          );
        }}
      />
    </Container>
  );
}

function AttributeBrandInput({ field, form, formField, isPublishing }: AttributeInputProps) {
  const ui = useTranslations('MarketplaceListingAttributeFields');
  const inputId = `marketplace-attribute-${field.key}`;
  const datalistId = `${inputId}-suggestions`;
  return (
    <Container className="gap-2">
      <Label htmlFor={inputId} className={FORM_LABEL_CLASSES}>
        {field.label} {ui('optional')}
      </Label>
      <Controller
        name={formField as typeof CREATE_MARKETPLACE_LISTING_FIELDS.ATTR_BRAND}
        control={form.control}
        render={({ field: controller, fieldState }) => (
          <>
            <Input
              theme="dashed"
              id={inputId}
              list={datalistId}
              value={controller.value}
              placeholder={ui('startTypingForSuggestionsOrEnterAnyBrand')}
              disabled={isPublishing}
              aria-invalid={!!fieldState.error}
              onChange={(event) => controller.onChange(event.target.value)}
            />
            <datalist id={datalistId}>
              {COMMERCE_BRAND_SUGGESTIONS.map((brand) => (
                <option key={brand.value} value={brand.label} />
              ))}
            </datalist>
            {fieldState.error && (
              <Typography as="p" role="alert" className="text-sm text-destructive">
                {fieldState.error.message}
              </Typography>
            )}
          </>
        )}
      />
    </Container>
  );
}

function AttributeTextInput({ field, form, formField, isPublishing }: AttributeInputProps) {
  const ui = useTranslations('MarketplaceListingAttributeFields');
  const inputId = `marketplace-attribute-${field.key}`;
  const placeholder =
    field.key === 'model'
      ? ui('eGAe1Program')
      : field.key === 'medium'
        ? ui('eGOilOnCanvas')
        : field.key === 'author'
          ? ui('eGUrsulaKLeGuin')
          : field.key === 'format'
            ? ui('eGHardcoverLpBluRay')
            : field.key === 'material'
              ? ui('eGSterlingSilver')
              : '';
  return (
    <Container className="gap-2">
      <Label htmlFor={inputId} className={FORM_LABEL_CLASSES}>
        {field.label} {ui('optional')}
      </Label>
      <Controller
        name={formField as typeof CREATE_MARKETPLACE_LISTING_FIELDS.ATTR_MODEL}
        control={form.control}
        render={({ field: controller, fieldState }) => (
          <>
            <Input
              theme="dashed"
              id={inputId}
              value={controller.value}
              placeholder={placeholder}
              disabled={isPublishing}
              aria-invalid={!!fieldState.error}
              onChange={(event) => controller.onChange(event.target.value)}
            />
            {fieldState.error && (
              <Typography as="p" role="alert" className="text-sm text-destructive">
                {fieldState.error.message}
              </Typography>
            )}
          </>
        )}
      />
    </Container>
  );
}
