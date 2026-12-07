'use client';

import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { EyeOff } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Avatar, AvatarFallback, AvatarImage } from '@/atoms/Avatar/Avatar';
import { Container } from '@/atoms/Container/Container';
import { ModerationController } from '@/controllers/moderation/moderation';
import { Logger } from '@/libs/logger/logger';
import { cn } from '@/libs/utils/utils';
import { ModerationType } from '@/models/moderation/moderation.schema';
import { FacehashAvatar } from '@/molecules/FacehashAvatar/FacehashAvatar';
import type { AvatarWithFallbackProps } from './AvatarWithFallback.types';
import {
  extractUserIdFromAvatarUrl,
  resolveAvatarFallbackInitial,
  resolveAvatarFallbackSeed,
} from './AvatarWithFallback.utils';

export type { AvatarWithFallbackProps };
export function AvatarWithFallback({
  avatarUrl,
  name,
  fallbackSeed,
  size = 'default',
  className,
  fallbackClassName,
  alt,
  'data-testid': dataTestId,
}: AvatarWithFallbackProps) {
  const ui = useTranslations('AvatarWithFallback');
  const [imageError, setImageError] = useState(false);

  // Extract userId from CDN URL for moderation
  const userId = extractUserIdFromAvatarUrl(avatarUrl);
  const resolvedFallbackSeed = resolveAvatarFallbackSeed({
    fallbackSeed,
    userId,
    name,
  });
  const fallbackInitial = resolveAvatarFallbackInitial({
    name,
    seed: resolvedFallbackSeed,
  });

  const moderationStatus = useLiveQuery(async () => {
    try {
      if (!userId) return null;
      return await ModerationController.getModerationStatus(userId, ModerationType.PROFILE);
    } catch (error) {
      Logger.error('[AvatarWithFallback] Failed to query moderation status', {
        userId,
        error,
      });
      return null;
    }
  }, [userId]);

  // Show image immediately, apply blur only when status confirms
  const shouldBlur = moderationStatus?.is_blurred ?? false;
  const handleUnblur = () => {
    if (!userId) return;
    ModerationController.unBlur(userId);
  };

  // Reset error state when avatar URL changes
  useEffect(() => {
    setImageError(false);
  }, [avatarUrl]);
  return (
    // `key` forces remount so Radix Avatar resets its 'loaded' state and shows the fallback (#526).
    // TODO: cover with E2E/VRT — jsdom can't reproduce real image loading.
    <Avatar key={avatarUrl ?? 'fallback'} size={size} className={className} data-testid={dataTestId}>
      {avatarUrl && !imageError && (
        <>
          <AvatarImage
            src={avatarUrl}
            alt={alt || name}
            onError={() => setImageError(true)}
            className={cn(shouldBlur && 'blur-xs')}
          />

          {shouldBlur && (
            <Container
              overrideDefaults
              role="button"
              tabIndex={0}
              aria-label={ui('showBlurredContent')}
              onClick={(e) => {
                e.stopPropagation();
                handleUnblur();
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  e.stopPropagation();
                  handleUnblur();
                }
              }}
              className="absolute inset-0 flex cursor-pointer items-center justify-center"
            >
              <EyeOff className="size-1/2 max-h-10 max-w-10" />
            </Container>
          )}
        </>
      )}
      {/* Always render fallback - Radix shows it while image loads or if image fails */}
      <AvatarFallback className={cn('overflow-hidden border-none', fallbackClassName)}>
        <FacehashAvatar seed={resolvedFallbackSeed} initial={fallbackInitial} />
      </AvatarFallback>
    </Avatar>
  );
}
