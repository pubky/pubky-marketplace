import { useTranslations } from 'next-intl';
import { Image } from '@/atoms/Image/Image';
import { Link } from '@/atoms/Link/Link';
import { Typography } from '@/atoms/Typography/Typography';
import { cn } from '@/libs/utils/utils';

/** `label` shows a centred caption above the badges, so they read as "install the app", not as the next step. */
export function BitkitDownloads({ compact = false, label }: { compact?: boolean; label?: string }) {
  const ui = useTranslations('BitkitDownloads');
  const badges = (
    <div
      className={cn(
        'grid w-full grid-cols-3 items-center',
        compact ? 'max-w-[19.6rem] gap-[0.525rem]' : 'max-w-md gap-3',
      )}
      role="group"
      aria-label={label ?? ui('getBitkit')}
    >
      <Link
        href="https://www.bitkit.to/"
        overrideDefaults
        className="min-w-0 rounded-sm transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand"
      >
        <Image src="/images/bitkit/logo.svg" alt={ui('bitkit')} width={164} height={48} className="w-full" />
      </Link>
      <Link
        href="https://get.bitkit.to/iOS"
        overrideDefaults
        className="min-w-0 rounded-sm transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand"
      >
        <Image
          src="/images/bitkit/app-store.png"
          alt={ui('downloadBitkitOnTheAppStore')}
          width={828}
          height={246}
          className="w-full"
        />
      </Link>
      <Link
        href="https://get.bitkit.to/PlayStore"
        overrideDefaults
        className="min-w-0 rounded-sm transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand"
      >
        <Image
          src="/images/bitkit/google-play.png"
          alt={ui('getBitkitOnGooglePlay')}
          width={828}
          height={247}
          className="w-full"
        />
      </Link>
    </div>
  );
  if (!label) return badges;
  return (
    <div className={cn('flex w-full flex-col items-center gap-2', compact ? 'max-w-[19.6rem]' : 'max-w-md')}>
      <Typography as="p" size="sm" className="text-center text-muted-foreground" aria-hidden="true">
        {label}
      </Typography>
      {badges}
    </div>
  );
}
