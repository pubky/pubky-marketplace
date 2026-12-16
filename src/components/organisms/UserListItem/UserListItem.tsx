'use client';

import { Check, Loader2, StickyNote, Tag, UserMinus, UserRound, UserRoundPlus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { getUserProfileUrl } from '@/app/routes';
import { TagKind } from '@/application/tag/tag.types';
import { Button } from '@/atoms/Button/Button';
import { Container } from '@/atoms/Container/Container';
import { Typography } from '@/atoms/Typography/Typography';
import { getSocialHostUrl } from '@/config/social';
import { USER_LIST_TAG_MAX_LENGTH, USER_LIST_TAGS_MAX_TOTAL_CHARS } from '@/config/tags';
import { resolveFollowDisplayName } from '@/hooks/useFollowUser/useFollowUser.utils';
import { useRequireAuth } from '@/hooks/useRequireAuth/useRequireAuth';
import { useTtlSubscription } from '@/hooks/useTtlSubscription/useTtlSubscription';
import { cn, formatPublicKey } from '@/libs/utils/utils';
import { useAuthStore } from '@/stores/auth/auth.store';
import { AvatarWithFallback } from '../AvatarWithFallback/AvatarWithFallback';
import { ClickableTagsList } from '../ClickableTagsList/ClickableTagsList';
import type {
  FollowButtonProps,
  StatsSubtitleProps,
  UserListItemProps,
  UserStatsProps,
  VariantProps,
} from './UserListItem.types';

// =============================================================================
// Internal Components
// =============================================================================

/**
 * FollowButton
 * Renders an icon follow/unfollow button
 */
function FollowButton({ isFollowing, isLoading, isStatusLoading, displayName, onClick }: FollowButtonProps) {
  // Show loading if action is in progress OR if status is still being loaded
  const showLoading = isLoading || isStatusLoading;
  return (
    <Button
      data-cy="user-list-item-follow-toggle-btn"
      variant="secondary"
      size="icon"
      onClick={onClick}
      disabled={showLoading}
      className="group size-8 shrink-0 rounded-full p-1"
      aria-label={isFollowing ? `${'Unfollow'} ${displayName}` : `${'Follow'} ${displayName}`}
    >
      {showLoading ? (
        <Loader2 className="size-5 animate-spin" />
      ) : isFollowing ? (
        <>
          <Check className="size-5 group-hover:hidden" />
          <UserMinus className="hidden size-5 group-hover:block" />
        </>
      ) : (
        <UserRoundPlus className="size-5" />
      )}
    </Button>
  );
}

/**
 * MeButton
 * Disabled button shown when viewing own profile
 */
function MeButton({ className }: { className?: string }) {
  const ui = useTranslations('UserListItem');
  return (
    <Button
      data-cy="user-list-item-me-btn"
      variant="secondary"
      size="icon"
      className={cn(
        'size-8 shrink-0 cursor-not-allowed border-none bg-transparent p-1 opacity-100 hover:bg-transparent',
        className,
      )}
      aria-label={ui('thisIsYou')}
    >
      <UserRound strokeWidth={2} className="size-5" />
    </Button>
  );
}

/**
 * StatsSubtitle
 * Compact stats display with icons (for sidebar)
 */
function StatsSubtitle({ tags, posts }: StatsSubtitleProps) {
  return (
    <Container
      overrideDefaults
      className="flex items-center gap-3 text-xs font-medium tracking-[1.2px] text-muted-foreground"
    >
      <Container overrideDefaults className="flex items-center gap-1">
        <Tag className="size-3" />
        <Typography as="span" overrideDefaults>
          {tags}
        </Typography>
      </Container>
      <Container overrideDefaults className="flex items-center gap-1">
        <StickyNote className="size-3" />
        <Typography as="span" overrideDefaults>
          {posts}
        </Typography>
      </Container>
    </Container>
  );
}

/**
 * UserStats
 * Full stats display with labels (for profile pages)
 */
function UserStats({ tags, posts }: UserStatsProps) {
  const ui = useTranslations('UserListItem');
  return (
    <Container overrideDefaults className="flex shrink-0 items-center gap-3">
      <Container className="items-start">
        <Typography className="text-xs font-medium tracking-[1.2px] text-muted-foreground uppercase">
          {ui('tags')}
        </Typography>
        <Typography data-cy="profile-follower-item-tags-count" size="sm" className="font-bold">
          {tags}
        </Typography>
      </Container>
      <Container className="items-start">
        <Typography className="text-xs font-medium tracking-[1.2px] text-muted-foreground uppercase">
          {ui('posts')}
        </Typography>
        <Typography data-cy="profile-follower-item-posts-count" size="sm" className="font-bold">
          {posts}
        </Typography>
      </Container>
    </Container>
  );
}

/**
 * TagsList
 * Renders clickable tags with relationship indicator and toggle functionality
 */
function TagsList({ userId, className }: { userId: string; className?: string }) {
  return (
    <ClickableTagsList
      taggedId={userId}
      taggedKind={TagKind.USER}
      maxTagLength={USER_LIST_TAG_MAX_LENGTH}
      maxTotalChars={USER_LIST_TAGS_MAX_TOTAL_CHARS}
      showCount={false}
      className={className}
    />
  );
}

// =============================================================================
// Variant Components
// =============================================================================

/**
 * CompactVariant
 * For sidebars (WhoToFollow, ActiveUsers)
 */
function CompactVariant({
  user,
  avatarUrl,
  displayName,
  formattedPublicKey,
  stats,
  isFollowing,
  isLoading,
  isStatusLoading,
  isCurrentUser,
  showStats,
  className,
  dataTestId,
  onFollowClick,
  ttlRef,
  profileUrl,
}: VariantProps) {
  const ui = useTranslations('UserListItem');
  return (
    <Container
      ref={ttlRef}
      overrideDefaults
      className={cn('flex w-full items-center gap-2 pr-1', className)}
      data-testid={dataTestId || `user-list-item-${user.id}`}
    >
      {/* Clickable user area */}
      <a
        href={profileUrl}
        target="_top"
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left transition-opacity hover:opacity-80"
        aria-label={ui('viewDisplaynameSProfile', { displayName: String(displayName) })}
      >
        <AvatarWithFallback
          avatarUrl={avatarUrl}
          name={displayName}
          fallbackSeed={user.id}
          size="md"
          className="shrink-0"
        />

        <Container overrideDefaults className="flex max-w-25 min-w-0 flex-1 flex-col">
          <Typography as="span" overrideDefaults className="truncate text-sm font-bold text-foreground">
            {displayName}
          </Typography>
          {showStats ? (
            <StatsSubtitle tags={stats.tags} posts={stats.posts} />
          ) : (
            <Typography
              as="span"
              overrideDefaults
              className="truncate text-xs font-medium tracking-[1.2px] text-muted-foreground uppercase"
            >
              {formattedPublicKey}
            </Typography>
          )}
        </Container>
      </a>

      {/* Follow button or Me button */}
      {isCurrentUser ? (
        <MeButton />
      ) : (
        <FollowButton
          isFollowing={isFollowing}
          isLoading={isLoading}
          isStatusLoading={isStatusLoading}
          displayName={displayName}
          onClick={onFollowClick}
        />
      )}
    </Container>
  );
}

/**
 * FullVariant
 * For profile pages (Followers, Following)
 */
function FullVariant({
  user,
  avatarUrl,
  displayName,
  formattedPublicKey,
  stats,
  isFollowing,
  isLoading,
  isStatusLoading,
  isCurrentUser,
  className,
  dataTestId,
  onFollowClick,
  ttlRef,
  profileUrl,
}: VariantProps) {
  return (
    <Container
      ref={ttlRef}
      className={cn('gap-3 rounded-md bg-card p-6 lg:bg-transparent lg:p-0', className)}
      data-testid={dataTestId || `user-list-item-${user.id}`}
    >
      {/* Main row */}
      <Container overrideDefaults className="flex flex-wrap items-center justify-between gap-6 lg:flex-nowrap">
        {/* User info */}
        <a href={profileUrl} target="_top" className="flex min-w-0 flex-1 items-center gap-2">
          <AvatarWithFallback avatarUrl={avatarUrl} name={displayName} fallbackSeed={user.id} size="md" />
          <Container overrideDefaults className="min-w-0 flex-1 truncate">
            <Typography data-cy="profile-follower-item-name" size="sm" className="truncate font-bold">
              {displayName}
            </Typography>
            <Typography className="truncate text-xs font-medium tracking-[1.2px] text-muted-foreground uppercase">
              {formattedPublicKey}
            </Typography>
          </Container>
        </a>

        {/* Desktop: Tags — constrained pills prevent overlay */}
        <TagsList userId={user.id} className="hidden flex-nowrap justify-end *:max-w-[135px] xl:flex" />

        {/* Stats */}
        <UserStats tags={stats.tags} posts={stats.posts} />

        {/* Desktop: Follow Button */}
        {isCurrentUser ? (
          <MeButton className="hidden lg:flex" />
        ) : (
          <Container overrideDefaults className="hidden lg:flex">
            <FollowButton
              isFollowing={isFollowing}
              isLoading={isLoading}
              isStatusLoading={isStatusLoading}
              displayName={displayName}
              onClick={onFollowClick}
            />
          </Container>
        )}
      </Container>

      {/* Mobile: Bottom row */}
      <Container overrideDefaults className="flex flex-wrap items-center gap-3 lg:hidden">
        <TagsList userId={user.id} className="flex-1" />
        <Container overrideDefaults className="ml-auto">
          {isCurrentUser ? (
            <MeButton />
          ) : (
            <FollowButton
              isFollowing={isFollowing}
              isLoading={isLoading}
              isStatusLoading={isStatusLoading}
              displayName={displayName}
              onClick={onFollowClick}
            />
          )}
        </Container>
      </Container>
    </Container>
  );
}

// =============================================================================
// Main Component
// =============================================================================

/**
 * UserListItem
 *
 * Unified component for displaying user items in lists.
 * Supports two variants:
 * - `compact`: For sidebars (WhoToFollow, ActiveUsers) - avatar, name, subtitle, icon button
 * - `full`: For profile pages (Followers, Following) - avatar, name, pubky, tags, stats, icon button
 *
 * **TTL Tracking:**
 * Subscribes the user to TTL tracking when visible in the viewport.
 * This ensures user data gets refreshed when stale.
 */
export function UserListItem({
  user,
  variant = 'compact',
  isFollowing: isFollowingProp,
  isLoading = false,
  isStatusLoading = false,
  isCurrentUser = false,
  showStats = false,
  onFollowClick,
  className,
  'data-testid': dataTestId,
}: UserListItemProps) {
  // Auth requirement for follow action
  const { requireAuth } = useRequireAuth();
  const currentUserPubky = useAuthStore((state) => state.currentUserPubky);

  // Subscribe to TTL coordinator based on viewport visibility
  const { ref: ttlRef } = useTtlSubscription({
    type: 'user',
    id: user.id,
  });

  // Normalize user data
  const avatarUrl = user.avatarUrl || user.image || undefined;
  const displayName =
    user.name ||
    formatPublicKey({
      key: user.id,
    });
  const formattedPublicKey = formatPublicKey({
    key: user.id,
  });
  const stats = user.stats ||
    user.counts || {
      tags: 0,
      posts: 0,
    };
  const isFollowing = isFollowingProp ?? user.isFollowing ?? false;
  // Wrap follow click with auth requirement
  const handleFollowClick = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    requireAuth(() => onFollowClick?.(user.id, isFollowing, resolveFollowDisplayName(user.id, user.name)));
  };
  const commonProps: VariantProps = {
    user,
    avatarUrl,
    displayName,
    formattedPublicKey,
    stats,
    isFollowing,
    isLoading,
    isStatusLoading,
    isCurrentUser,
    showStats,
    className,
    dataTestId,
    profileUrl: getSocialHostUrl(getUserProfileUrl(user.id, currentUserPubky)),
    onFollowClick: handleFollowClick,
    ttlRef,
  };
  if (variant === 'compact') {
    return <CompactVariant {...commonProps} />;
  }
  return <FullVariant {...commonProps} />;
}
