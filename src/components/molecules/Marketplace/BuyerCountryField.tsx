'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Input } from '@/atoms/Input/Input';
import { Label } from '@/atoms/Label/Label';
import { Typography } from '@/atoms/Typography/Typography';
import { BUYER_COUNTRY_INFO } from '@/libs/commerce/eu-region';
import { canonicalCountryCode } from '@/libs/commerce/postal-address';
import { countryDisplayName, isAssignedCountryCode } from '@/libs/commerce/ships-to';
import { InfoHint } from '@/molecules/InfoHint/InfoHint';

export interface BuyerCountryFieldProps {
  value: string | null;
  onChange: (countryCode: string | null) => void;
  id?: string;
  disabled?: boolean;
  /** Replaces the standard explanation behind the info icon, for a surface with its own reason to ask. */
  info?: string;
  autoFocus?: boolean;
}

/**
 * "Country you live in": asked once, remembered on this device, and sent in clear text with the
 * commands that sell (legal launch plan C2). The delivery address itself stays sealed. A typed code
 * counts only once the buyer confirms it (Enter, leaving the field, or pressing anywhere outside it), never
 * mid-typing. The outside press matters on iPhone, where tapping a disabled button keeps the field focused.
 */
export function BuyerCountryField({
  value,
  onChange,
  id = 'buyer-country',
  disabled,
  info = BUYER_COUNTRY_INFO,
  autoFocus,
}: BuyerCountryFieldProps) {
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('BuyerCountryField');
  const [draft, setDraft] = useState(value ?? '');
  const canonical = canonicalCountryCode(draft);
  const invalid = draft.trim() !== '' && !isAssignedCountryCode(canonical);

  useEffect(() => setDraft(value ?? ''), [value]);

  const commit = () => {
    if (isAssignedCountryCode(canonical) && canonical !== value) onChange(canonical);
  };

  const inputRef = useRef<HTMLInputElement>(null);
  const pending = isAssignedCountryCode(canonical) && canonical !== value;
  useEffect(() => {
    if (!pending) return;
    // Capture phase, so the country counts before the pressed button's own click runs.
    const onPointerDown = (event: PointerEvent) => {
      if (!inputRef.current?.contains(event.target as Node)) onChange(canonical);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [pending, canonical, onChange]);

  return (
    <div className="grid gap-2" data-testid="buyer-country-field">
      <div className="flex items-center gap-1.5">
        <Label htmlFor={id}>{productText('countryYouLiveIn')}</Label>
        <InfoHint label={productText('whyWeAskForYourCountry')}>{info}</InfoHint>
      </div>
      <Input
        ref={inputRef}
        id={id}
        value={draft}
        onChange={(event) => setDraft(event.target.value.toUpperCase().slice(0, 2))}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commit();
        }}
        enterKeyHint="done"
        autoFocus={autoFocus}
        placeholder={ui('twoLetterCodeForExampleDe')}
        autoComplete="country"
        maxLength={2}
        disabled={disabled}
        aria-invalid={invalid}
      />
      {(invalid || isAssignedCountryCode(canonical)) && (
        <Typography as="p" className="text-sm text-muted-foreground" data-testid="buyer-country-hint">
          {invalid ? ui('useATwoLetterCountryCode') : countryDisplayName(canonical)}
        </Typography>
      )}
    </div>
  );
}
