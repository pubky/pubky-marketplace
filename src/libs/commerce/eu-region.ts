/**
 * The facts the EU scope fence (legal launch plan C1-C4) and the digital hold
 * (C3b) turn on, kept in one place so the Shop, its tests and the service agree.
 *
 * The EU-27 are the member states as ISO 3166-1 alpha-2 codes (Greece is `GR`).
 * The United Kingdom is not a member but takes part in the private-seller rule (C3) and the
 * digital hold (C3b). The annual limit and the re-confirmation point (C4, DAC7) are EU-only and
 * live in the service.
 */
export const EU_27 = [
  'AT',
  'BE',
  'BG',
  'CY',
  'CZ',
  'DE',
  'DK',
  'EE',
  'ES',
  'FI',
  'FR',
  'GR',
  'HR',
  'HU',
  'IE',
  'IT',
  'LT',
  'LU',
  'LV',
  'MT',
  'NL',
  'PL',
  'PT',
  'RO',
  'SE',
  'SI',
  'SK',
] as const;

const EU_SET: ReadonlySet<string> = new Set(EU_27);

export function isEuCountry(countryCode: string | null | undefined): boolean {
  return countryCode !== null && countryCode !== undefined && EU_SET.has(countryCode.toUpperCase());
}

/**
 * Whether a buyer in this country can buy only from a private seller (C3): the EU-27 and GB. UK
 * consumers buying from a business have a 14-day withdrawal right under the Consumer Contracts
 * Regulations 2013 that a "final sale" label can't remove. This is the one definition; it mirrors
 * the service's `is_private_seller_only_country`.
 */
export function isPrivateSellerOnlyCountry(countryCode: string | null | undefined): boolean {
  return isEuCountry(countryCode) || countryCode?.toUpperCase() === 'GB';
}

/** Countries whose buyers cannot have digital items at launch (C3b). */
export function isDigitalHeldCountry(countryCode: string | null | undefined): boolean {
  if (countryCode === null || countryCode === undefined) return false;
  const code = countryCode.toUpperCase();
  return EU_SET.has(code) || code === 'GB' || code === 'UK';
}

/**
 * What a seller declared in their own shop record: `undeclared` when the field is absent, and
 * `unknown` when the shop record could not be read at all, so nothing is known about the seller.
 */
export type SellerDeclaration = 'private' | 'trader' | 'undeclared' | 'unknown';

export function sellerDeclaration(shop: { sellerStatus?: string } | null | undefined): SellerDeclaration {
  return shop?.sellerStatus === 'private' || shop?.sellerStatus === 'trader' ? shop.sellerStatus : 'undeclared';
}

/**
 * A business or undeclared seller does not sell to buyers in the EU or UK while the fence is on.
 * An unknown seller is not blocked here: a failed read says nothing about them, and the service
 * decides from the record it reads itself.
 */
export function sellerUnavailableToPrivateOnlyBuyers(declaration: SellerDeclaration): boolean {
  return declaration === 'trader' || declaration === 'undeclared';
}

export const REGION_UNAVAILABLE_MESSAGE = 'Not available to buyers in the EU or UK';
export const DIGITAL_REGION_MESSAGE = 'Digital items aren’t available to buyers in the EU or UK yet';
export const SELLER_LIMIT_MESSAGE = 'This seller isn’t taking new orders right now.';
export const BUYER_COUNTRY_PROMPT = 'Country you live in';

/**
 * The refusal for one seller and one buyer country under the fence, or null.
 * `limitReached` is the seller's annual-limit state from the service.
 */
export function fenceRefusal(
  input: {
    buyerCountry: string | null;
    declaration: SellerDeclaration;
    limitReached?: boolean;
  },
  messages = { limitReached: SELLER_LIMIT_MESSAGE, unavailable: REGION_UNAVAILABLE_MESSAGE },
): string | null {
  if (input.limitReached) return messages.limitReached;
  if (isPrivateSellerOnlyCountry(input.buyerCountry) && sellerUnavailableToPrivateOnlyBuyers(input.declaration)) {
    return messages.unavailable;
  }
  return null;
}

/** The refusal for a digital line and a buyer country under the C3b hold, or null. */
export function digitalHoldRefusal(buyerCountry: string | null): string | null {
  return isDigitalHeldCountry(buyerCountry) ? DIGITAL_REGION_MESSAGE : null;
}

/**
 * The consumer-law lines of legal launch plan C5 (CRD 6a, UCPD 7(6)). At checkout they stay in
 * view, next to Pay; on the listing and in reviews they sit behind a small info icon.
 */
export const PRIVATE_SELLER_NOTICE =
  'This seller is a private individual. EU and UK consumer rights for buying from a business, like the 14-day right to cancel, don’t apply.';
export function namedPrivateSellerNotice(sellerName: string): string {
  return `${sellerName} is a private individual. EU and UK consumer rights for buying from a business, like the 14-day right to cancel, don’t apply.`;
}
export const ROLE_STATEMENT = 'You buy from the seller. Synonym isn’t a party to the sale and has no role in disputes.';

export const SALE_INFO_LABEL = 'About this sale';
export const SALE_INFO_ROLE =
  'You buy from the seller, not Synonym. Synonym provides the software, isn’t a party to the sale and has no role in disputes.';
export const SALE_INFO_PRIVATE =
  'This seller is a private individual, so EU and UK consumer rights for buying from a business, like the 14-day right to cancel, don’t apply.';

export const VERIFIED_PURCHASE_INFO_LABEL = 'About verified purchases';
export const VERIFIED_PURCHASE_INFO =
  'A verified purchase means the reviewer’s order with this seller was delivered or completed, as confirmed by the transaction service. Other reviews are marked unverified.';

export const BUYER_COUNTRY_INFO_LABEL = 'Why we ask for your country';
export const BUYER_COUNTRY_INFO =
  'We ask once and remember it on this device. It is sent with your order so the rules for your country can be applied. Your delivery address stays private to the seller.';
export const BUYER_COUNTRY_DIGITAL_INFO =
  'Digital items can’t be sold to buyers in the EU or UK yet, so we check your country first. We remember it on this device and send it with your order.';

export const SELLER_STATUS_COPY = {
  private: {
    label: 'Private seller',
    choice: 'I sell as a private individual',
    detail: 'You sell your own belongings and don’t trade as a business.',
  },
  trader: {
    label: 'Business seller',
    choice: 'I sell as a business',
    detail: 'You sell in the course of a trade, business or profession.',
  },
} as const;
