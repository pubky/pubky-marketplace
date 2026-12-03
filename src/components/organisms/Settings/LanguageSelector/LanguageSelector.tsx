'use client';

import { useState, useSyncExternalStore } from 'react';
import { Check, ChevronDown, Languages } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/atoms/Button/Button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/atoms/Dialog/Dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/atoms/Select/Select';
import { getBreakpoint } from '@/config/theme';
import { isLanguage, type Language, LANGUAGES } from '@/i18n/locales';
import { useLanguagePreference } from '@/i18n/useLanguagePreference';

const FLAGS: Record<Language, string> = {
  'en-US': '🇺🇸',
  'pt-BR': '🇧🇷',
  'pt-PT': '🇵🇹',
  es: '🇪🇸',
  tr: '🇹🇷',
  id: '🇮🇩',
};
const languages = Object.keys(LANGUAGES) as Language[];
const phoneBreakpoint = getBreakpoint('sm');

function subscribeToPhoneViewport(notify: () => void) {
  window.addEventListener('resize', notify);
  return () => window.removeEventListener('resize', notify);
}

function isPhoneViewport() {
  return window.innerWidth < phoneBreakpoint;
}

function LanguageName({ code }: { code: Language }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span aria-hidden="true">{FLAGS[code]}</span>
      <span lang={code}>{LANGUAGES[code]}</span>
    </span>
  );
}

export function LanguageSelector({ compact = false }: { compact?: boolean } = {}) {
  const { locale, selectLanguage, pending } = useLanguagePreference();
  const t = useTranslations('Language');
  const phone = useSyncExternalStore(subscribeToPhoneViewport, isPhoneViewport, () => false);

  const active = isLanguage(locale) ? locale : 'en-US';
  if (phone)
    return <PhoneLanguageSelector pending={pending} active={active} compact={compact} onSelect={selectLanguage} />;

  return (
    <Select disabled={pending} value={active} onValueChange={selectLanguage}>
      <SelectTrigger
        aria-label={compact ? t('select') : t('select') + ' · ' + LANGUAGES[active]}
        title={compact ? t('title') : undefined}
        className={
          compact
            ? 'size-12 shrink-0 cursor-pointer justify-center rounded-full border bg-glass data-[size=default]:h-12 [&>svg:last-child]:hidden'
            : 'w-full cursor-pointer sm:w-72'
        }
      >
        {compact ? <Languages aria-hidden="true" className="size-5" /> : <SelectValue />}
      </SelectTrigger>
      <SelectContent position={compact ? 'popper' : 'item-aligned'} align={compact ? 'end' : 'center'}>
        {languages.map((code) => (
          <SelectItem key={code} value={code} textValue={LANGUAGES[code]} className="cursor-pointer">
            <LanguageName code={code} />
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function PhoneLanguageSelector({
  pending,
  active,
  compact,
  onSelect,
}: {
  pending: boolean;
  active: Language;
  compact: boolean;
  onSelect: (language: Language) => void;
}) {
  const t = useTranslations('Language');
  const [open, setOpen] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          disabled={pending}
          variant={compact ? 'ghost' : 'outline'}
          aria-label={compact ? t('select') : t('select') + ' · ' + LANGUAGES[active]}
          title={compact ? t('title') : undefined}
          className={
            compact ? 'size-12 shrink-0 justify-center rounded-full border bg-glass p-0' : 'w-full justify-between'
          }
        >
          {compact ? (
            <Languages aria-hidden="true" className="size-5" />
          ) : (
            <>
              <LanguageName code={active} />
              <ChevronDown aria-hidden="true" />
            </>
          )}
        </Button>
      </DialogTrigger>
      <DialogContent className="w-full gap-3 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        <DialogHeader>
          <DialogTitle>{t('select')}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col">
          {languages.map((code) => (
            <Button
              disabled={pending}
              key={code}
              variant="ghost"
              aria-pressed={active === code}
              className="min-h-12 w-full justify-between px-3"
              onClick={() => {
                setOpen(false);
                onSelect(code);
              }}
            >
              <LanguageName code={code} />
              {active === code && <Check aria-hidden="true" className="size-5" />}
            </Button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
