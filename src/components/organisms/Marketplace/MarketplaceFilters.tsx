'use client';

import { type ReactNode, useId, useState } from 'react';
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Bitcoin,
  CalendarClock,
  Check,
  ChevronDown,
  Clock,
  DollarSign,
  Gavel,
  Grip,
  Layers,
  LayoutGrid,
  MapPin,
  Package,
  RotateCcw,
  Rows4,
  SlidersHorizontal,
  Star,
  Timer,
  Wallet,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/atoms/Button/Button';
import { Card } from '@/atoms/Card/Card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/atoms/DropdownMenu/DropdownMenu';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/atoms/Select/Select';
import { secondarySelectClasses } from '@/atoms/Select/Select.variants';
import { Typography } from '@/atoms/Typography/Typography';
import {
  isListingCurrencyCode,
  LISTING_CURRENCY_CODES,
  type ListingCurrencyCode,
  listingCurrencyName,
} from '@/config/currencies';
import {
  commerceAttributeSetKeys,
  commerceCategoryChildren,
  resolveCommerceCategory,
} from '@/config/taxonomy/taxonomy';
import { useDisplayCurrency } from '@/hooks/useDisplayCurrency/useDisplayCurrency';
import type { MarketplaceCatalogItem } from '@/hooks/useMarketplaceCatalog/useMarketplaceCatalog.utils';
import { collectMarketplaceAttributeFacets } from '@/hooks/useMarketplaceCatalog/useMarketplaceCatalog.utils';
import { useMarketplaceTaxonomy } from '@/i18n/useMarketplaceTaxonomy';
import { BTCIcon, PaypalIcon, Tether } from '@/icons';
import { SELLER_PAYMENT_BADGE_LABELS } from '@/libs/commerce/payment-badges';
import type { PaymentMethodFilter } from '@/libs/commerce/payment-method-filter';
import { cn } from '@/libs/utils/utils';
import { useCommerceStore } from '@/stores/commerce/commerce.store';
import type { CommerceSaleFormatFilter, CommerceSort } from '@/stores/commerce/commerce.types';
import { useMarketplaceDisplayStore } from '@/stores/marketplace-display/marketplace-display.store';
import { MARKETPLACE_CATEGORY_ICONS } from './MarketplaceCategoryIcons';

/** Facetable attribute keys, shown when the current category defines them. */
const FACET_KEYS = ['size', 'brand', 'color'] as const;
/** Most facet value chips rendered per attribute key. */
const MAX_FACET_VALUES = 10;

// Match the Collections dropdown trigger using the shared secondary button style.
const FILTER_TRIGGER_CLASS = cn(
  secondarySelectClasses('sm'),
  'max-w-64 text-xs data-[size=default]:h-8 [&>svg:last-child]:size-3.5',
);
const CATEGORY_MENU_CLASS =
  'w-64 max-h-[min(70vh,var(--radix-dropdown-menu-content-available-height))] overflow-y-auto border-border bg-background p-3';
const CATEGORY_ITEM_CLASS =
  'gap-2 py-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-foreground-strong/8 hover:text-foreground-strong focus:bg-foreground-strong/8 focus:text-foreground-strong data-[highlighted]:bg-foreground-strong/8 data-[highlighted]:text-foreground-strong data-[state=open]:bg-foreground-strong/8 data-[state=open]:text-foreground-strong data-[state=checked]:bg-foreground-strong/8 data-[state=checked]:text-foreground-strong data-[selected=true]:bg-foreground-strong/8 data-[selected=true]:text-foreground-strong';

const FILTER_MENU_CLASS = cn(
  CATEGORY_MENU_CLASS,
  'max-h-[min(70vh,var(--radix-select-content-available-height))] border shadow-xl ring-0 [&_[data-state=checked]_svg]:text-foreground-strong',
);
const FILTER_ITEM_CLASS = cn(CATEGORY_ITEM_CLASS, 'cursor-pointer rounded-sm pr-8 pl-2');

export interface MarketplaceFiltersProps {
  resultCount: number;
  searchControl?: ReactNode;
  sellControl?: ReactNode;
  /**
   * Items matching every filter except the attribute facets — the pool the
   * facet chips are computed from (see `useMarketplaceCatalog`).
   */
  facetPool?: MarketplaceCatalogItem[];
  countryFacetPool?: MarketplaceCatalogItem[];
  /**
   * The rails this deployment can filter by (see
   * `useMarketplacePaymentFilterOptions`). Empty or absent hides the
   * payment filter.
   */
  paymentMethodOptions?: readonly PaymentMethodFilter[];
}

const PAYMENT_FILTER_ICONS = { bitcoin: BTCIcon, usdt: Tether, paypal: PaypalIcon } as const;

/** `US` → `United States`; falls back to the raw code for unknown values. */
function countryLabel(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

export function collectMarketplaceCountryFacets(items: MarketplaceCatalogItem[]): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const code = item.location.countryCode;
    if (code) counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  return [...counts.entries()].sort(([left], [right]) => left.localeCompare(right));
}

/** The dollar and bitcoin icons stay as they were; every other currency shows its code. */
function DisplayCurrencyGlyph({ code }: { code: ListingCurrencyCode }) {
  if (code === 'USD') return <DollarSign aria-hidden="true" className="size-4" />;
  if (code === 'BTC') return <Bitcoin aria-hidden="true" className="size-4" />;
  return (
    <span aria-hidden="true" className="text-xs font-semibold">
      {code}
    </span>
  );
}

export function MarketplaceFilters({
  resultCount,
  searchControl,
  sellControl,
  facetPool = [],
  countryFacetPool = facetPool,
  paymentMethodOptions = [],
}: MarketplaceFiltersProps) {
  const ui = useTranslations('MarketplaceFilters');
  const locale = useLocale();
  const hasActiveFilters = useCommerceStore((state) =>
    Boolean(
      state.query ||
      state.categoryId ||
      state.saleFormat !== 'all' ||
      state.countryCode ||
      state.paymentMethod ||
      state.conditions.length ||
      state.minimumPriceMinor !== null ||
      state.maximumPriceMinor !== null ||
      state.sort !== 'newest' ||
      Object.keys(state.attributeFilters).length > 0,
    ),
  );
  // What the phone's Filters toggle hides: the dropdown filters, not search, display currency or layout.
  const collapsedFilterCount = useCommerceStore(
    (state) =>
      Number(Boolean(state.categoryId)) +
      Number(state.saleFormat !== 'all') +
      Number(Boolean(state.countryCode)) +
      Number(Boolean(state.paymentMethod)) +
      Number(state.sort !== 'newest'),
  );
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersId = useId();
  const resetFilters = useCommerceStore((state) => state.resetFilters);
  const categoryId = useCommerceStore((state) => state.categoryId);
  const attributeFilters = useCommerceStore((state) => state.attributeFilters);
  const saleFormat = useCommerceStore((state) => state.saleFormat);
  const countryCode = useCommerceStore((state) => state.countryCode);
  const sort = useCommerceStore((state) => state.sort);
  const displayCurrency = useDisplayCurrency();
  const setDisplayCurrency = useMarketplaceDisplayStore((state) => state.setDisplayCurrency);
  const layout = useCommerceStore((state) => state.layout);
  const setCategoryId = useCommerceStore((state) => state.setCategoryId);
  const setAttributeFilter = useCommerceStore((state) => state.setAttributeFilter);
  const setSaleFormat = useCommerceStore((state) => state.setSaleFormat);
  const setCountryCode = useCommerceStore((state) => state.setCountryCode);
  const paymentMethod = useCommerceStore((state) => state.paymentMethod);
  const setPaymentMethod = useCommerceStore((state) => state.setPaymentMethod);
  const setSort = useCommerceStore((state) => state.setSort);
  const setLayout = useCommerceStore((state) => state.setLayout);

  // The seller-declared item locations actually present in the visible
  // catalog, with counts. The active selection stays listed even when it
  // currently matches nothing (the pool is filtered by it), so it can
  // always be seen and cleared.
  const countryCounts = new Map(collectMarketplaceCountryFacets(countryFacetPool));
  if (countryCode && !countryCounts.has(countryCode)) countryCounts.set(countryCode, 0);
  const countryOptions = [...countryCounts.entries()].sort(([left], [right]) => left.localeCompare(right));
  // The active selection stays listed even if the deployment stops offering it, so it can be cleared.
  const paymentOptions =
    paymentMethod && !paymentMethodOptions.includes(paymentMethod)
      ? [...paymentMethodOptions, paymentMethod]
      : paymentMethodOptions;

  return (
    <section aria-label={ui('marketFilters')} className="flex flex-col gap-4">
      <Card className="flex-row flex-wrap items-center gap-2 rounded-md p-6">
        {searchControl ?? (
          <Typography className="min-w-48 flex-1 text-sm text-muted-foreground">
            {ui('itemCount', { count: resultCount })}
          </Typography>
        )}
        <Button
          variant="secondary"
          size="sm"
          className={cn(FILTER_TRIGGER_CLASS, 'sm:hidden')}
          aria-expanded={filtersOpen}
          aria-controls={filtersId}
          aria-label={
            collapsedFilterCount > 0
              ? ui('filtersCollapsedfiltercountActive', { collapsedFilterCount: String(collapsedFilterCount) })
              : ui('filters')
          }
          onClick={() => setFiltersOpen((open) => !open)}
          data-testid="marketplace-filters-toggle"
        >
          <SlidersHorizontal aria-hidden="true" className="size-4" />
          {ui('filters')}
          {collapsedFilterCount > 0 && (
            <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-brand px-1.5 text-xs font-semibold text-brand-foreground">
              {collapsedFilterCount}
            </span>
          )}
          <ChevronDown
            aria-hidden="true"
            className={cn('size-3.5 transition-transform', filtersOpen && 'rotate-180')}
          />
        </Button>
        {/* Phones: behind the Filters toggle, so the listings start higher. Wider screens: always shown. */}
        <div id={filtersId} className={cn(filtersOpen ? 'contents' : 'hidden', 'sm:contents')}>
          <Select value={saleFormat} onValueChange={(value) => setSaleFormat(value as CommerceSaleFormatFilter)}>
            <SelectTrigger aria-label={ui('saleFormat')} className={FILTER_TRIGGER_CLASS}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" align="start" className={FILTER_MENU_CLASS}>
              <SelectItem className={FILTER_ITEM_CLASS} value="all">
                <LayoutGrid aria-hidden="true" className="size-4" />
                {ui('type')}
              </SelectItem>
              <SelectItem className={FILTER_ITEM_CLASS} value="fixed_price">
                <Star aria-hidden="true" className="size-4" />
                {ui('buyNow')}
              </SelectItem>
              <SelectItem className={FILTER_ITEM_CLASS} value="auction">
                <Gavel aria-hidden="true" className="size-4" />
                {ui('auctions')}
              </SelectItem>
              <SelectItem className={FILTER_ITEM_CLASS} value="drops">
                <CalendarClock aria-hidden="true" className="size-4" />
                {ui('drops')}
              </SelectItem>
            </SelectContent>
          </Select>
          <MarketplaceCategoryNavigation categoryId={categoryId} onSelect={setCategoryId} />

          <Select
            value={countryCode ?? 'anywhere'}
            onValueChange={(value) => setCountryCode(value === 'anywhere' ? null : value)}
          >
            <SelectTrigger aria-label={ui('itemLocation')} className={FILTER_TRIGGER_CLASS}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" align="start" className={FILTER_MENU_CLASS}>
              <SelectItem className={FILTER_ITEM_CLASS} value="anywhere">
                <MapPin aria-hidden="true" className="size-4" />
                {ui('anywhere')}
              </SelectItem>
              {countryOptions.map(([code, count]) => (
                <SelectItem className={FILTER_ITEM_CLASS} key={code} value={code}>
                  <MapPin aria-hidden="true" className="size-4" />
                  {countryLabel(code, locale)} · {count.toLocaleString(locale)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {paymentOptions.length > 0 && (
            <Select
              value={paymentMethod ?? 'any'}
              onValueChange={(value) => setPaymentMethod(paymentOptions.find((option) => option === value) ?? null)}
            >
              <SelectTrigger aria-label={ui('paymentMethod')} className={FILTER_TRIGGER_CLASS}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="start" className={FILTER_MENU_CLASS}>
                <SelectItem className={FILTER_ITEM_CLASS} value="any">
                  <Wallet aria-hidden="true" className="size-4" />
                  {ui('anyPayment')}
                </SelectItem>
                {paymentOptions.map((option) => {
                  const Icon = PAYMENT_FILTER_ICONS[option];
                  return (
                    <SelectItem className={FILTER_ITEM_CLASS} key={option} value={option}>
                      <Icon aria-hidden="true" focusable="false" className="size-4" />
                      {SELLER_PAYMENT_BADGE_LABELS[option]}
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
          )}

          <Select value={sort} onValueChange={(value) => setSort(value as CommerceSort)}>
            <SelectTrigger aria-label={ui('sortMarket')} className={FILTER_TRIGGER_CLASS}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" align="start" className={FILTER_MENU_CLASS}>
              <SelectItem className={FILTER_ITEM_CLASS} value="newest">
                <Clock aria-hidden="true" className="size-4" />
                {ui('newest')}
              </SelectItem>
              <SelectItem className={FILTER_ITEM_CLASS} value="price_low">
                <ArrowUpNarrowWide aria-hidden="true" className="size-4" />
                {ui('priceLow')}
              </SelectItem>
              <SelectItem className={FILTER_ITEM_CLASS} value="price_high">
                <ArrowDownWideNarrow aria-hidden="true" className="size-4" />
                {ui('priceHigh')}
              </SelectItem>
              <SelectItem className={FILTER_ITEM_CLASS} value="ending_soon">
                <Timer aria-hidden="true" className="size-4" />
                {ui('endingSoon')}
              </SelectItem>
            </SelectContent>
          </Select>
          <Select value={layout} onValueChange={(value) => setLayout(value === 'list' ? 'list' : 'grid')}>
            <SelectTrigger
              aria-label={ui('listingLayoutValue1', { value1: layout === 'list' ? ui('layoutList') : ui('grid') })}
              className={cn(FILTER_TRIGGER_CLASS, 'hidden sm:flex')}
            >
              {layout === 'list' ? (
                <Rows4 aria-hidden="true" className="size-4" />
              ) : (
                <Grip aria-hidden="true" className="size-4" />
              )}
            </SelectTrigger>
            <SelectContent position="popper" align="start" className={FILTER_MENU_CLASS}>
              <SelectItem className={FILTER_ITEM_CLASS} value="grid">
                <Grip aria-hidden="true" className="size-4" />
                {ui('grid')}
              </SelectItem>
              <SelectItem className={FILTER_ITEM_CLASS} value="list">
                <Rows4 aria-hidden="true" className="size-4" />
                {ui('list')}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        {/* Display currency is a preference, not a filter: it stays out on phones too. */}
        <Select
          value={displayCurrency}
          onValueChange={(value) => {
            if (isListingCurrencyCode(value)) setDisplayCurrency(value);
          }}
        >
          <SelectTrigger
            aria-label={ui('displayCurrencyName', { name: listingCurrencyName(displayCurrency, locale) })}
            className={FILTER_TRIGGER_CLASS}
          >
            <DisplayCurrencyGlyph code={displayCurrency} />
          </SelectTrigger>
          <SelectContent position="popper" align="end" className={FILTER_MENU_CLASS}>
            {LISTING_CURRENCY_CODES.map((code) => (
              <SelectItem key={code} className={FILTER_ITEM_CLASS} value={code}>
                <DisplayCurrencyGlyph code={code} />
                {listingCurrencyName(code, locale)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {hasActiveFilters && (
          <Button
            variant="dark-outline"
            size="icon"
            className="size-8 shrink-0 rounded-full border-border bg-glass text-foreground [.light_&]:shadow-none"
            aria-label={ui('resetSearchAndFilters')}
            title={ui('resetSearchAndFilters')}
            onClick={resetFilters}
          >
            <RotateCcw className="size-4" />
          </Button>
        )}
        {sellControl}
      </Card>

      <MarketplaceAttributeFacets
        categoryId={categoryId}
        facetPool={facetPool}
        attributeFilters={attributeFilters}
        onToggle={setAttributeFilter}
      />
    </section>
  );
}

function MarketplaceCategoryNavigation({
  categoryId,
  onSelect,
}: {
  categoryId: string | null;
  onSelect: (categoryId: string | null) => void;
}) {
  const ui = useTranslations('MarketplaceFilters');
  const taxonomy = useMarketplaceTaxonomy();
  const selected = categoryId ? resolveCommerceCategory(categoryId) : null;
  const Icon = selected ? (MARKETPLACE_CATEGORY_ICONS[selected.node.label] ?? Package) : Layers;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="secondary" size="sm" className={FILTER_TRIGGER_CLASS} aria-label={ui('category')}>
          <Icon aria-hidden="true" className="size-4" />
          <span className="max-w-40 truncate">{selected ? taxonomy.category(selected.node.id) : ui('category')}</span>
          <ChevronDown aria-hidden="true" className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className={CATEGORY_MENU_CLASS}>
        <DropdownMenuItem
          data-selected={!categoryId ? 'true' : undefined}
          className={CATEGORY_ITEM_CLASS}
          onSelect={() => onSelect(null)}
        >
          <Layers className="size-4" aria-hidden="true" />
          {ui('allCategories')}
          {!categoryId && <Check className="ml-auto size-4 text-foreground-strong" aria-hidden="true" />}
        </DropdownMenuItem>
        <CategoryMenuItems parentId={null} categoryId={categoryId} onSelect={onSelect} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CategoryMenuItems({
  parentId,
  categoryId,
  onSelect,
}: {
  parentId: string | null;
  categoryId: string | null;
  onSelect: (categoryId: string | null) => void;
}) {
  const ui = useTranslations('MarketplaceFilters');
  const taxonomy = useMarketplaceTaxonomy();
  return commerceCategoryChildren(parentId).map((node) => {
    const Icon = MARKETPLACE_CATEGORY_ICONS[node.label] ?? Package;
    const selected = categoryId === node.id;
    const content = (
      <>
        <Icon className="size-4" aria-hidden="true" />
        <span className="flex-1">{taxonomy.category(node.id)}</span>
        {selected && <Check className="size-4 text-foreground-strong" aria-hidden="true" />}
      </>
    );
    if (!commerceCategoryChildren(node.id).length) {
      return (
        <DropdownMenuItem
          key={node.id}
          data-selected={selected ? 'true' : undefined}
          className={CATEGORY_ITEM_CLASS}
          onSelect={() => onSelect(node.id)}
        >
          {content}
        </DropdownMenuItem>
      );
    }
    return (
      <DropdownMenuSub key={node.id}>
        <DropdownMenuSubTrigger data-selected={selected ? 'true' : undefined} className={CATEGORY_ITEM_CLASS}>
          {content}
        </DropdownMenuSubTrigger>
        <DropdownMenuPortal>
          <DropdownMenuSubContent className={CATEGORY_MENU_CLASS} sideOffset={6} collisionPadding={8}>
            <DropdownMenuItem
              data-selected={selected ? 'true' : undefined}
              className={CATEGORY_ITEM_CLASS}
              onSelect={() => onSelect(node.id)}
            >
              <Icon className="size-4" aria-hidden="true" />
              {ui('allInCategory', { category: taxonomy.category(node.id) })}
              {selected && <Check className="ml-auto size-4 text-foreground-strong" aria-hidden="true" />}
            </DropdownMenuItem>
            <CategoryMenuItems parentId={node.id} categoryId={categoryId} onSelect={onSelect} />
          </DropdownMenuSubContent>
        </DropdownMenuPortal>
      </DropdownMenuSub>
    );
  });
}

/**
 * Attribute facet chips for the current category (size/brand/color where the
 * category defines them), computed client-side over the cached catalog. The
 * scope note is honest: index projections do not carry attributes, so facets
 * cover items whose full record this device has cached.
 */
function MarketplaceAttributeFacets({
  categoryId,
  facetPool,
  attributeFilters,
  onToggle,
}: {
  categoryId: string | null;
  facetPool: MarketplaceCatalogItem[];
  attributeFilters: Record<string, string>;
  onToggle: (key: string, value: string | null) => void;
}) {
  const ui = useTranslations('MarketplaceFilters');
  const taxonomy = useMarketplaceTaxonomy();
  if (!categoryId) return null;
  const categoryFacetKeys = commerceAttributeSetKeys(categoryId).filter((key) =>
    (FACET_KEYS as readonly string[]).includes(key),
  );
  if (categoryFacetKeys.length === 0) return null;

  const facets = collectMarketplaceAttributeFacets(facetPool, categoryFacetKeys);
  const rows = categoryFacetKeys
    .map((key) => ({ key, values: (facets.get(key) ?? []).slice(0, MAX_FACET_VALUES) }))
    .filter(({ key, values }) => values.length > 0 || attributeFilters[key] !== undefined);
  if (rows.length === 0) return null;

  return (
    <div className="flex flex-col gap-2" data-cy="marketplace-attribute-facets">
      {rows.map(({ key, values }) => (
        <div key={key} className="flex items-center gap-2 overflow-x-auto pb-1">
          <Typography
            as="span"
            className="shrink-0 text-[11px] leading-4 font-medium tracking-[1.2px] text-muted-foreground uppercase"
          >
            {taxonomy.attribute(key)}
          </Typography>
          {values.map(({ value, count }) => {
            const isActive = attributeFilters[key] === value;
            return (
              <Button
                key={value}
                size="sm"
                variant={isActive ? 'default' : 'secondary'}
                className="shrink-0 rounded-full"
                aria-pressed={isActive}
                onClick={() => onToggle(key, isActive ? null : value)}
              >
                {taxonomy.value(key, value)} · {count}
              </Button>
            );
          })}
          {attributeFilters[key] !== undefined && !values.some(({ value }) => value === attributeFilters[key]) && (
            <Button
              size="sm"
              variant="default"
              className="shrink-0 rounded-full"
              aria-pressed
              onClick={() => onToggle(key, null)}
            >
              {taxonomy.value(key, attributeFilters[key])}
            </Button>
          )}
        </div>
      ))}
      <Typography as="p" className="text-xs text-muted-foreground">
        {ui('itemSpecificFiltersCoverListingsWhoseFullDetails')}
      </Typography>
    </div>
  );
}
