'use client';

import { usePathname } from 'next/navigation';
import { getShopHomeRoute, isLogoLandingRoute, ROOT_ROUTES } from '@/app/routes';
import { BasePathImage as Image } from '@/atoms/BasePathImage/BasePathImage';
import { Link } from '@/atoms/Link/Link';
import { handleFeedNavClick } from '@/libs/utils/feedScrollTop';
import { cn } from '@/libs/utils/utils';
import { StoreLogo } from '@/molecules/StoreLogo/StoreLogo';
import { useStoreState } from '@/providers/StoreStateProvider/StoreStateProvider';

interface LogoProps {
  width?: number;
  height?: number;
  noLink?: boolean;
}

const DEFAULT_LOGO_WIDTH = 109;
/** Rendered logo height in px (matches `h-[36px]` / SVG aspect ratio). */
const DEFAULT_LOGO_HEIGHT = 36;

const isDefaultSize = (width: number, height: number) => width === DEFAULT_LOGO_WIDTH && height === DEFAULT_LOGO_HEIGHT;

const logoLinkClassName = (width: number, height: number, className?: string) =>
  cn('flex items-center', isDefaultSize(width, height) && 'min-h-[36px] min-w-[109px]', className);

const logoImageClassName = (width: number, height: number, className?: string) =>
  cn('-mt-1', isDefaultSize(width, height) && 'h-[36px] w-[109px]', className);

const logoSizeStyle = (width: number, height: number) =>
  isDefaultSize(width, height) ? undefined : ({ minWidth: width, minHeight: height } as const);

const logoImageStyle = (width: number, height: number) =>
  isDefaultSize(width, height) ? undefined : ({ width, height } as const);

export function Logo({
  width = DEFAULT_LOGO_WIDTH,
  height = DEFAULT_LOGO_HEIGHT,
  noLink = false,
  className,
  style,
  onClick,
  ...props
}: LogoProps & React.HTMLAttributes<HTMLAnchorElement>) {
  const pathname = usePathname();
  const storeState = useStoreState();
  const isLandingRoute = isLogoLandingRoute(pathname);
  const homeRoute = getShopHomeRoute(storeState);
  const isHome = pathname === homeRoute;
  const href = isLandingRoute ? ROOT_ROUTES : homeRoute;

  if (storeState.kind !== 'off') return <StoreLogo noLink={noLink} className={className} />;

  return !noLink ? (
    <Link
      href={href}
      prefetch={false}
      data-cy="header-logo"
      onClick={(event) => {
        onClick?.(event);
        if (isLandingRoute || event.defaultPrevented) return;
        handleFeedNavClick(event, { isActive: isHome, smoothScrollWhenActive: true });
      }}
      className={logoLinkClassName(width, height, className)}
      style={{ ...logoSizeStyle(width, height), ...style }}
      {...props}
    >
      <LogoImage width={width} height={height} />
    </Link>
  ) : (
    <LogoImage width={width} height={height} className={className} />
  );
}

// Both wordmarks are rendered and the `.light` class on <html> picks one via
// CSS, so the logo is right from the first paint without reading the theme in JS.
const LogoImage = ({ width, height, className }: { width: number; height: number; className?: string }) => (
  <>
    <Image
      src="/pubky-logo.svg"
      alt="Pubky"
      className={logoImageClassName(width, height, cn('[.light_&]:hidden', className))}
      style={logoImageStyle(width, height)}
      width={width}
      height={height}
    />
    <Image
      src="/pubky-logo-on-light.svg"
      alt="Pubky"
      className={logoImageClassName(width, height, cn('hidden [.light_&]:block', className))}
      style={logoImageStyle(width, height)}
      width={width}
      height={height}
    />
  </>
);
