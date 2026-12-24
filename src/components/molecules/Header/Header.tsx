'use client';

import * as React from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Flame, Home, Library, MessageCircle, Settings, Store, UserRoundPlus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { APP_ROUTES, isNavItemActive, MARKETPLACE_ROUTES, SETTINGS_ROUTES } from '@/app/routes';
import { Badge } from '@/atoms/Badge/Badge';
import { Button } from '@/atoms/Button/Button';
import { Container } from '@/atoms/Container/Container';
import { Heading } from '@/atoms/Heading/Heading';
import { Link } from '@/atoms/Link/Link';
import { Typography } from '@/atoms/Typography/Typography';
import { getCommerceAdapterMode } from '@/config/commerce';
import { getGithubLink, getTelegramLink, getTwitterGetpubkyLink } from '@/config/externalLinks';
import { getSocialHostUrl, usesSocialHostNavigation } from '@/config/social';
import { useChatUnread } from '@/hooks/useChatUnread/useChatUnread';
import { useMarketplaceCartCount } from '@/hooks/useMarketplaceCartCount/useMarketplaceCartCount';
import { useMarketplaceNavAttention } from '@/hooks/useMarketplaceNavAttention/useMarketplaceNavAttention';
import { useRequireAuth } from '@/hooks/useRequireAuth/useRequireAuth';
import { useStoreLinkServed } from '@/hooks/useStoreLinkServed/useStoreLinkServed';
import { Github2, Telegram, XTwitter } from '@/icons';
import { cn } from '@/libs/utils/utils';
import { AvatarWithFallback } from '@/organisms/AvatarWithFallback/AvatarWithFallback';
import { SearchInput } from '@/organisms/SearchInput/SearchInput';
import { useStoreState } from '@/providers/StoreStateProvider/StoreStateProvider';
import { useAuthStore } from '@/stores/auth/auth.store';

export interface HeaderContainerProps {
  children: React.ReactNode;
  className?: string;
  classNameNav?: string;
}
export const HeaderContainer = ({ children, className, classNameNav }: HeaderContainerProps) => {
  const pathname = usePathname();
  const isMarketplace =
    pathname === APP_ROUTES.MARKETPLACE || Boolean(pathname?.startsWith(`${APP_ROUTES.MARKETPLACE}/`));
  return (
    <Container
      overrideDefaults
      as="header"
      className={cn(
        'pointer-events-none sticky top-0 z-(--z-sticky-header) w-full p-0 sm:py-6',
        isMarketplace ? 'bg-background' : 'bg-linear-to-b from-(--background) from-50% to-transparent',
        className,
      )}
    >
      <Container
        as="nav"
        size="container"
        className={cn(
          'pointer-events-auto mx-auto flex h-24 w-full flex-row flex-wrap items-center justify-between gap-4 sm:flex-nowrap sm:gap-6',
          'p-6',
          classNameNav,
        )}
      >
        {children}
      </Container>
    </Container>
  );
};
export const HeaderTitle = ({ currentTitle }: { currentTitle: string }) => {
  return (
    <Container className="hidden flex-1 md:flex">
      <Heading level={2} size="lg" className="font-normal text-muted-foreground">
        {currentTitle}
      </Heading>
    </Container>
  );
};
export function HeaderSocialLinks({ ...props }: React.HTMLAttributes<HTMLDivElement>) {
  // A store is the seller's site; it does not point visitors at Pubky's own channels.
  if (useStoreState().kind !== 'off') return null;
  return (
    <Container
      data-testid="header-social-links"
      className={cn('mr-6 hidden flex-row justify-end gap-6 md:flex', props.className)}
    >
      <Link href={getGithubLink()} target="_blank" variant="muted" size="default">
        <Github2 className="h-6 w-6" />
      </Link>
      <Link href={getTwitterGetpubkyLink()} target="_blank" variant="muted" size="default">
        <XTwitter className="h-6 w-6" />
      </Link>
      <Link href={getTelegramLink()} target="_blank" variant="muted" size="default">
        <Telegram className="h-6 w-6" />
      </Link>
    </Container>
  );
}
type NavigationItemConfig = {
  href: string;
  icon: React.ComponentType<{
    className?: string;
  }>;
  label: string;
  dataCy?: string;
  activePrefix?: string;
  /** Off-site link (the social host): plain `<a>`, never active, never auth-gated. */
  external?: boolean;
};
type HeaderNavigationButtonsProps = {
  counter?: number;
  avatarImage?: string;
  avatarName?: string;
  avatarSeed?: string;
  className?: string;
};
// Marketplace stays out of primary navigation until the commerce adapter is
// explicitly configured; production defaults to 'unavailable' (ADR 0019).
const isMarketplaceNavEnabled = () => getCommerceAdapterMode() !== 'unavailable';

const marketplaceNavItem: NavigationItemConfig = {
  href: APP_ROUTES.MARKETPLACE,
  icon: Store,
  label: 'market',
  dataCy: 'header-marketplace-btn',
  activePrefix: APP_ROUTES.MARKETPLACE,
};

const messagesNavItem: NavigationItemConfig = {
  href: APP_ROUTES.MESSAGES,
  icon: MessageCircle,
  label: 'messages',
  dataCy: 'header-messages-btn',
  activePrefix: APP_ROUTES.MESSAGES,
};

const getSocialNavigationItems = (): NavigationItemConfig[] => [
  {
    href: APP_ROUTES.HOME,
    icon: Home,
    label: 'home',
    dataCy: 'header-home-btn',
  },
  {
    href: APP_ROUTES.HOT,
    icon: Flame,
    label: 'hot',
    dataCy: 'header-hot-btn',
  },
  ...(isMarketplaceNavEnabled() ? [marketplaceNavItem] : []),
  {
    href: APP_ROUTES.COLLECTIONS,
    icon: Library,
    label: 'collections',
    dataCy: 'header-collections-btn',
    activePrefix: APP_ROUTES.COLLECTIONS,
  },
  messagesNavItem,
  {
    href: SETTINGS_ROUTES.ACCOUNT,
    icon: Settings,
    label: 'settings',
    dataCy: 'header-settings-btn',
    activePrefix: APP_ROUTES.SETTINGS,
  },
];
const getNavigationItems = (isLinkServed: (href: string) => boolean, storeMode: boolean): NavigationItemConfig[] => {
  const items = getSocialNavigationItems();
  if (storeMode) {
    return items
      .filter((item) => isLinkServed(item.href))
      .map((item) => (item.href === APP_ROUTES.MARKETPLACE ? { ...item, label: 'shop' } : item));
  }
  const mirrorApp = usesSocialHostNavigation();
  return items
    .filter((item) => !mirrorApp || item.href !== APP_ROUTES.MESSAGES)
    .map((item) => {
      if (item.href === APP_ROUTES.MARKETPLACE) return mirrorApp ? { ...item, label: 'shop' } : item;
      if (item.href === APP_ROUTES.MESSAGES) return item;
      return { ...item, href: getSocialHostUrl(item.href), external: true };
    });
};

type NavigationButtonProps = {
  /** Present → navigates client-side via Link. Omit (and pass onClick) for auth-gated items. */
  href?: string;
  onClick?: () => void;
  icon: React.ComponentType<{
    className?: string;
  }>;
  label: string;
  isActive: boolean;
  dataCy?: string;
  external?: boolean;
  showNew?: boolean;
  newLabel?: string;
  /** Honest device-local count (e.g. unread conversations); 0 hides the badge. */
  badgeCount?: number;
  accessibleName?: string;
};
const NavigationButton = ({
  href,
  onClick,
  icon: Icon,
  label,
  isActive,
  dataCy,
  external = false,
  showNew = false,
  newLabel,
  badgeCount = 0,
  accessibleName,
}: NavigationButtonProps) => {
  const accessibleLabel = accessibleName ?? (showNew && newLabel ? `${label}, ${newLabel}` : label);
  const button = (
    <Button
      data-cy={href ? undefined : dataCy}
      className={cn(
        'h-12 w-12 backdrop-blur-md',
        isActive ? '' : 'border border-border bg-glass [.light_&]:shadow-none',
        showNew && 'border-brand bg-glass text-brand hover:bg-brand/10',
      )}
      variant="secondary"
      size="icon"
      aria-label={accessibleLabel}
      onClick={href ? undefined : onClick}
    >
      <Icon className="size-6" />
    </Button>
  );
  const content = (
    <>
      {button}
      {badgeCount > 0 && (
        <Badge
          data-cy={dataCy ? `${dataCy}-counter` : undefined}
          className="absolute -right-1 -bottom-1 h-5 w-5 rounded-full bg-brand shadow-sm"
          variant="secondary"
        >
          <Typography className={cn('font-semibold text-brand-foreground', badgeCount > 21 && 'text-xs')} size="xs">
            {badgeCount > 21 ? '21+' : badgeCount}
          </Typography>
        </Badge>
      )}
      {showNew && newLabel ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-14 left-1/2 -translate-x-1/2 text-xs font-semibold text-brand uppercase"
        >
          {newLabel}
        </span>
      ) : null}
    </>
  );
  const needsRelativeWrap = showNew || badgeCount > 0;
  if (href && external) {
    return (
      <a href={href} target="_top" data-cy={dataCy} className={needsRelativeWrap ? 'relative inline-flex' : undefined}>
        {content}
      </a>
    );
  }
  return href ? (
    <Link
      href={href}
      prefetch={false}
      data-cy={dataCy}
      className={needsRelativeWrap ? 'relative inline-flex' : undefined}
    >
      {content}
    </Link>
  ) : (
    <span className={needsRelativeWrap ? 'relative inline-flex' : undefined}>{content}</span>
  );
};
export function HeaderNavigationButtons({
  counter = 0,
  avatarImage,
  avatarName = 'U',
  avatarSeed,
  className,
}: HeaderNavigationButtonsProps) {
  const ui = useTranslations('Header');
  const navigation = useTranslations('Navigation');
  const pathname = usePathname();
  // Honest badge: conversations on THIS device whose last received message
  // postdates the local read checkpoint — never a server-claimed count.
  const unreadMessages = useChatUnread({ enabled: !usesSocialHostNavigation() });
  const marketplaceCartCount = useMarketplaceCartCount();
  const marketplaceAttention = useMarketplaceNavAttention();
  const isLinkServed = useStoreLinkServed();
  const counterString = counter > 21 ? '21+' : counter.toString();
  const storeMode = useStoreState().kind !== 'off';
  const externalProfile = !storeMode && usesSocialHostNavigation();
  const profileHref = externalProfile ? getSocialHostUrl(APP_ROUTES.PROFILE) : MARKETPLACE_ROUTES.NOTIFICATIONS;
  const profileLinkServed = externalProfile || isLinkServed(MARKETPLACE_ROUTES.NOTIFICATIONS);
  const avatarContent = (
    <>
      <AvatarWithFallback
        avatarUrl={avatarImage}
        name={avatarName}
        fallbackSeed={avatarSeed || avatarName}
        size="lg"
        className={profileLinkServed ? 'cursor-pointer' : undefined}
        alt={ui('profile')}
      />
      {!usesSocialHostNavigation() && !storeMode && counter > 0 && (
        <Badge
          data-cy="header-notification-counter"
          className="absolute right-0 bottom-0 h-5 w-5 rounded-full bg-brand shadow-sm"
          variant="secondary"
        >
          <Typography className={cn('font-semibold text-brand-foreground', counter > 21 && 'text-xs')} size="xs">
            {counterString}
          </Typography>
        </Badge>
      )}
    </>
  );
  return (
    <Container className={cn('hidden w-auto flex-row items-center justify-start gap-3 lg:flex', className)}>
      {getNavigationItems(isLinkServed, storeMode).map((item) => {
        const isMessagesItem = item.href === APP_ROUTES.MESSAGES;
        const isMarketplaceItem = item.href === APP_ROUTES.MARKETPLACE;
        return (
          <NavigationButton
            key={item.href}
            href={item.href}
            icon={item.icon}
            label={navigation(item.label)}
            isActive={!item.external && isNavItemActive(pathname, item)}
            dataCy={item.dataCy}
            external={item.external}
            badgeCount={
              isMessagesItem ? unreadMessages : isMarketplaceItem ? marketplaceCartCount + marketplaceAttention : 0
            }
            accessibleName={
              isMarketplaceItem
                ? navigation('marketBadge', {
                    label: navigation(item.label),
                    cart: marketplaceCartCount,
                    attention: marketplaceAttention,
                  })
                : isMessagesItem && unreadMessages > 0
                  ? navigation('unreadBadge', { label: navigation(item.label), count: unreadMessages })
                  : undefined
            }
          />
        );
      })}

      {profileLinkServed ? (
        <Link
          data-cy="header-nav-profile-btn"
          className="relative"
          href={profileHref}
          target={externalProfile ? '_top' : '_self'}
        >
          {avatarContent}
        </Link>
      ) : (
        <div data-cy="header-nav-profile-btn" className="relative">
          {avatarContent}
        </div>
      )}
    </Container>
  );
}

type HeaderExploreNavigationButtonsProps = {
  className?: string;
  showSearch?: boolean;
};

export function HeaderExploreNavigationButtons({
  className,
  showSearch = true,
}: HeaderExploreNavigationButtonsProps = {}) {
  const ui = useTranslations('Header');
  const navigation = useTranslations('Navigation');
  const pathname = usePathname();
  const router = useRouter();
  const { requireAuth } = useRequireAuth();
  const setShowSignInDialog = useAuthStore((state) => state.setShowSignInDialog);
  const isLinkServed = useStoreLinkServed();
  const storeMode = useStoreState().kind !== 'off';

  return (
    <Container className={cn('hidden min-w-0 flex-1 flex-row items-center justify-end gap-3 lg:flex', className)}>
      {showSearch && !storeMode && <SearchInput />}
      {getNavigationItems(isLinkServed, storeMode).map((item) => {
        // Messages need a Shop session. The social App owns access to its settings.
        const requiresAuth = item.href === APP_ROUTES.MESSAGES;
        return (
          <NavigationButton
            key={item.href}
            href={requiresAuth ? undefined : item.href}
            onClick={requiresAuth ? () => requireAuth(() => router.push(item.href)) : undefined}
            icon={item.icon}
            label={navigation(item.label)}
            isActive={!item.external && isNavItemActive(pathname, item)}
            dataCy={item.dataCy}
            external={item.external}
          />
        );
      })}

      <Button
        variant="secondary"
        size="icon"
        className="h-12 w-12 border border-border bg-glass [.light_&]:shadow-none"
        onClick={() => setShowSignInDialog(true)}
        aria-label={ui('joinPubky')}
        data-testid="header-explore-join-button"
      >
        <UserRoundPlus className="size-6" />
      </Button>
    </Container>
  );
}
