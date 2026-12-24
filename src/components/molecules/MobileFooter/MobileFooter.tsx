'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Bell,
  FileText,
  Flame,
  Home,
  Library,
  MessageCircle,
  Search,
  Settings,
  Store,
  UserRound,
  UserRoundPlus,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { APP_ROUTES, isNavItemActive, MARKETPLACE_ROUTES, PROFILE_ROUTES, SETTINGS_ROUTES } from '@/app/routes';
import { Badge } from '@/atoms/Badge/Badge';
import { Button } from '@/atoms/Button/Button';
import { Container } from '@/atoms/Container/Container';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/atoms/DropdownMenu/DropdownMenu';
import { Typography } from '@/atoms/Typography/Typography';
import { getCommerceAdapterMode } from '@/config/commerce';
import { getSocialHostUrl, usesSocialHostNavigation } from '@/config/social';
import { useAvatarUrl } from '@/hooks/useAvatarUrl/useAvatarUrl';
import { useChatUnread } from '@/hooks/useChatUnread/useChatUnread';
import { useCurrentUserProfile } from '@/hooks/useCurrentUserProfile/useCurrentUserProfile';
import { useIsEmbedded } from '@/hooks/useIsEmbedded/useIsEmbedded';
import { useKeyboardOffset } from '@/hooks/useKeyboardOffset/useKeyboardOffset';
import { useMarketplaceCartCount } from '@/hooks/useMarketplaceCartCount/useMarketplaceCartCount';
import { useMarketplaceNavAttention } from '@/hooks/useMarketplaceNavAttention/useMarketplaceNavAttention';
import { usePublicRoute } from '@/hooks/usePublicRoute/usePublicRoute';
import { useStoreLinkServed } from '@/hooks/useStoreLinkServed/useStoreLinkServed';
import { cn } from '@/libs/utils/utils';
import { AvatarWithFallback } from '@/organisms/AvatarWithFallback/AvatarWithFallback';
import { useStoreState } from '@/providers/StoreStateProvider/StoreStateProvider';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useNotificationStore } from '@/stores/notification/notification.store';

export interface MobileFooterProps {
  className?: string;
}

type FooterNavItem = {
  href: string;
  activePrefix?: string;
  icon: typeof Store;
  label: string;
};

/**
 * MobileFooter - Bottom navigation for mobile devices
 *
 * Hidden for unauthenticated users on public routes (single post, profile)
 * following pubky-app pattern.
 */
export function MobileFooter({ className }: MobileFooterProps) {
  const ui = useTranslations('MobileFooter');
  const navigation = useTranslations('Navigation');
  const pathname = usePathname();
  const isAuthenticated = useAuthStore((state) => Boolean(state.session));
  const setShowSignInDialog = useAuthStore((state) => state.setShowSignInDialog);
  const { isPublicExploreRoute } = usePublicRoute();
  const { userDetails, currentUserPubky } = useCurrentUserProfile();
  const socialHostNav = usesSocialHostNavigation();
  // Shop notifications and unread conversations share the account badge.
  const unreadNotifications = useNotificationStore((state) => state.selectMarketplaceUnread());
  // Honest device-local unread: conversations whose last received message
  // postdates the local read checkpoint.
  const unreadMessages = useChatUnread({ enabled: !socialHostNav });
  const marketplaceCartCount = useMarketplaceCartCount();
  const marketplaceAttention = useMarketplaceNavAttention();
  const accountUnread = unreadNotifications + unreadMessages;
  const { isKeyboardVisible } = useKeyboardOffset();
  const isEmbedded = useIsEmbedded();
  const isLinkServed = useStoreLinkServed();
  const storeMode = useStoreState().kind !== 'off';
  const showNotificationsMenuItem = !storeMode || isLinkServed(MARKETPLACE_ROUTES.NOTIFICATIONS);
  const showMessagesMenuItem = !storeMode || isLinkServed(APP_ROUTES.MESSAGES);
  const showSettingsMenuItem = isLinkServed(MARKETPLACE_ROUTES.SETTINGS);
  const hasAccountMenuItems = !storeMode || showNotificationsMenuItem || showMessagesMenuItem || showSettingsMenuItem;

  // Get avatar URL and fallback initial - same logic as desktop header
  const avatarUrl = useAvatarUrl(currentUserPubky ? userDetails : null, userDetails?.indexed_at);
  const avatarName = userDetails?.name || 'U';
  // Marketplace stays out of primary navigation until the commerce adapter is
  // explicitly configured; production defaults to 'unavailable' (ADR 0019).
  const marketplaceNavItems: FooterNavItem[] =
    getCommerceAdapterMode() !== 'unavailable'
      ? [
          {
            href: APP_ROUTES.MARKETPLACE,
            activePrefix: APP_ROUTES.MARKETPLACE,
            icon: Store,
            label: socialHostNav || storeMode ? ui('shop') : ui('market'),
          },
        ]
      : [];
  const socialNavItems: FooterNavItem[] = [
    {
      href: APP_ROUTES.HOME,
      icon: Home,
      label: ui('home'),
    },
    {
      href: APP_ROUTES.SEARCH,
      icon: Search,
      label: ui('search'),
    },
    {
      href: APP_ROUTES.HOT,
      icon: Flame,
      label: ui('hot'),
    },
    ...marketplaceNavItems,
    {
      href: APP_ROUTES.COLLECTIONS,
      activePrefix: APP_ROUTES.COLLECTIONS,
      icon: Library,
      label: ui('collections'),
    },
  ];
  const navItems = (
    socialHostNav
      ? [...socialNavItems, { href: SETTINGS_ROUTES.ACCOUNT, icon: Settings, label: ui('settings') }]
      : socialNavItems
  ).filter((item) => isLinkServed(item.href));
  // Hide footer for guests only on non-explore routes. Core explore and dynamic public
  // routes (/home, /post/..., /profile/...) use the public explore footer.
  // While typing the nav would float on the keyboard and take the space the input needs.
  if (isEmbedded || isKeyboardVisible || (!isAuthenticated && !isPublicExploreRoute)) {
    return null;
  }

  return (
    <Container
      overrideDefaults
      className={cn(
        'fixed bottom-0 z-40 w-full overflow-x-auto bg-gradient-to-t from-background via-background/95 to-transparent px-3 py-4 lg:hidden',
        socialHostNav && 'px-1 min-[360px]:px-3',
        className,
      )}
    >
      <Container
        overrideDefaults
        className="mx-auto flex max-w-[380px] items-center justify-between sm:max-w-[600px] md:max-w-[720px]"
      >
        {navItems.map((item) => {
          const Icon = item.icon;
          const isShop = item.href === APP_ROUTES.MARKETPLACE;
          const NavLink = isShop ? Link : 'a';
          const itemIsActive = isShop && isNavItemActive(pathname, item);
          const itemBadgeCount = isShop ? marketplaceCartCount + marketplaceAttention : 0;
          return (
            <NavLink
              key={item.href}
              href={isShop ? item.href : getSocialHostUrl(item.href)}
              {...(isShop ? { prefetch: false } : { target: '_top' })}
              aria-label={
                itemBadgeCount > 0
                  ? navigation('marketBadge', {
                      label: item.label,
                      cart: marketplaceCartCount,
                      attention: marketplaceAttention,
                    })
                  : item.label
              }
              className={cn(
                socialHostNav
                  ? 'flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full p-2 transition-all sm:p-3'
                  : 'rounded-full p-3 transition-all',
                itemBadgeCount > 0 && 'relative inline-flex',
                itemIsActive ? 'bg-secondary' : 'border border-border bg-glass backdrop-blur-sm hover:bg-glass-hover',
              )}
            >
              <Icon className="h-6 w-6" />
              {itemBadgeCount > 0 && (
                <Badge
                  data-cy="mobile-marketplace-counter"
                  className="absolute -right-1 -bottom-1 h-5 w-5 rounded-full bg-brand shadow-sm"
                  variant="secondary"
                >
                  <Typography
                    className={cn('font-semibold text-brand-foreground', itemBadgeCount > 21 && 'text-xs')}
                    size="xs"
                  >
                    {itemBadgeCount > 21 ? '21+' : itemBadgeCount}
                  </Typography>
                </Badge>
              )}
            </NavLink>
          );
        })}
        {isAuthenticated && socialHostNav ? (
          <a
            href={getSocialHostUrl(APP_ROUTES.PROFILE)}
            target="_top"
            aria-label={ui('profile')}
            data-cy="footer-nav-profile-btn"
            className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full"
          >
            <AvatarWithFallback
              avatarUrl={avatarUrl}
              name={avatarName}
              fallbackSeed={currentUserPubky || avatarName}
              size="lg"
              className="h-10 w-10 cursor-pointer sm:h-12 sm:w-12"
              alt={ui('profile')}
            />
          </a>
        ) : isAuthenticated ? (
          hasAccountMenuItems ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  data-cy="footer-nav-profile-btn"
                  variant="ghost"
                  size="icon"
                  aria-label={ui('accountMenu')}
                  className="relative size-12 shrink-0 rounded-full"
                >
                  <AvatarWithFallback
                    avatarUrl={avatarUrl}
                    name={avatarName}
                    fallbackSeed={currentUserPubky || avatarName}
                    size="lg"
                    className="cursor-pointer"
                    alt={ui('profile')}
                  />
                  {accountUnread > 0 && (
                    <Badge
                      data-testid="mobile-notification-counter"
                      data-cy="mobile-notification-counter"
                      className="absolute right-0 bottom-0 h-5 w-5 rounded-full bg-brand shadow-sm"
                      variant="secondary"
                    >
                      <Typography
                        className={cn('font-semibold text-brand-foreground', accountUnread > 21 && 'text-xs')}
                        size="xs"
                      >
                        {accountUnread > 21 ? '21+' : accountUnread}
                      </Typography>
                    </Badge>
                  )}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="end" sideOffset={12} className="w-72 p-2">
                {/* A store has no profile page or posts: Activity stands in for notifications. */}
                {!storeMode && (
                  <DropdownMenuItem asChild>
                    <a
                      href={getSocialHostUrl(PROFILE_ROUTES.PROFILE_PAGE)}
                      target="_top"
                      className="min-h-12 gap-2 px-4 py-2 text-sm font-medium"
                    >
                      <UserRound className="size-5 shrink-0" aria-hidden="true" />
                      {ui('profile')}
                    </a>
                  </DropdownMenuItem>
                )}
                {showNotificationsMenuItem && (
                  <DropdownMenuItem asChild>
                    <Link
                      href={MARKETPLACE_ROUTES.NOTIFICATIONS}
                      className="min-h-12 gap-2 px-4 py-2 text-sm font-medium"
                    >
                      <Bell className="size-5 shrink-0" aria-hidden="true" />
                      <span className="flex-1">{storeMode ? navigation('activity') : ui('notifications')}</span>
                      {unreadNotifications > 0 && (
                        <span className="text-brand">{unreadNotifications > 21 ? '21+' : unreadNotifications}</span>
                      )}
                    </Link>
                  </DropdownMenuItem>
                )}
                {showMessagesMenuItem && (
                  <DropdownMenuItem asChild>
                    <Link href={APP_ROUTES.MESSAGES} className="min-h-12 gap-2 px-4 py-2 text-sm font-medium">
                      <MessageCircle className="size-5 shrink-0" aria-hidden="true" />
                      <span className="flex-1">{ui('messages')}</span>
                      {unreadMessages > 0 && (
                        <span className="text-brand">{unreadMessages > 21 ? '21+' : unreadMessages}</span>
                      )}
                    </Link>
                  </DropdownMenuItem>
                )}
                {!storeMode && (
                  <DropdownMenuItem asChild>
                    <a
                      href={getSocialHostUrl(PROFILE_ROUTES.POSTS)}
                      target="_top"
                      className="min-h-12 gap-2 px-4 py-2 text-sm font-medium"
                    >
                      <FileText className="size-5 shrink-0" aria-hidden="true" />
                      {ui('myPosts')}
                    </a>
                  </DropdownMenuItem>
                )}
                {showSettingsMenuItem && (
                  <DropdownMenuItem asChild>
                    <Link href={MARKETPLACE_ROUTES.SETTINGS} className="min-h-12 gap-2 px-4 py-2 text-sm font-medium">
                      <Settings className="size-5 shrink-0" aria-hidden="true" />
                      {ui('settings')}
                    </Link>
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <div
              data-cy="footer-nav-profile-btn"
              className="relative flex size-12 shrink-0 items-center justify-center"
            >
              <AvatarWithFallback
                avatarUrl={avatarUrl}
                name={avatarName}
                fallbackSeed={currentUserPubky || avatarName}
                size="lg"
                alt={ui('profile')}
              />
            </div>
          )
        ) : (
          <Button
            variant="secondary"
            size="icon"
            className={cn(
              'items-center justify-center border border-border bg-glass [.light_&]:shadow-none',
              socialHostNav ? 'size-11 shrink-0 sm:size-12' : 'size-12',
            )}
            aria-label={ui('joinPubky')}
            onClick={() => setShowSignInDialog(true)}
          >
            <UserRoundPlus className="size-6" />
          </Button>
        )}
      </Container>
    </Container>
  );
}
