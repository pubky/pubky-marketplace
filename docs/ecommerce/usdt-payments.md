# USDT payments (flagged, default off)

The Shop can carry USDT (USDT0 on Arbitrum One) as an asset a buyer can pay with in Bitkit, through the single Paykit checkout entry beside PayPal (decision PK1, below). It ships behind one flag and is off by default: with the flag off the Shop's behaviour for Bitcoin and PayPal is unchanged and nothing USDT-shaped is rendered.

## The flag

| Where                         | Name                                                          | Default | Meaning                                                                     |
| ----------------------------- | ------------------------------------------------------------- | ------- | --------------------------------------------------------------------------- |
| Shop runtime config           | `PUBKY_RUNTIME_USDT_PAYMENTS_ENABLED` (`usdtPaymentsEnabled`) | `false` | The Shop may offer USDT                                                     |
| Marketplace service `/health` | `usdt_payments: { available: true }`                          | absent  | The service has USDT on; absent when its own `USDT_PAYMENTS_ENABLED` is off |

The service is authoritative. A new USDT offer needs both: the Shop flag on AND `/health` reporting `usdt_payments.available`. `useUsdtPaymentsCapability()` (via `CommerceController.fetchUsdtPaymentsAvailable`) is the one gate; USDT is offered only when its status is `available`. It is not available while loading and after a failed read, and with the Shop flag off it never calls `/health`.

The gate covers new offers only. An order that already carries `payment_asset: "USDT"` (or the legacy `payment_method: "usdt"`) is always parsed and displayed, so it never shows as Bitcoin and never strands money after a flag flip.

The flag does not cover the Locks path. Once locks#75 and a `[usdt]` Paykit config are deployed, a Locks invoice for a USD-priced locked listing offers USDT to every buyer of a seller who approved a USDT address, whatever this flag says: the invoice offers every approved option and neither the service nor the Shop shapes it. The flag only controls whether the Shop mentions USDT on that path. A `locked` settlement can also carry a USDT payment after locks#75, and the Shop will not know the rail, so a locked receipt must not be labelled "Bitcoin".

## Payment option model

`src/libs/commerce/payment-options.ts` separates the buyer-facing method label from what the buyer sends and where it settles:

- Method label (`PaymentMethodKind`, wire `payment_method`): `paykit`, `paypal`, and the legacy Paykit binds `bitcoin` and `usdt` that orders placed before PK1 still carry (`stripe` is read as unbound).
- Asset: `BTC`, `USDT` (fiat methods carry none; the asset is the order's own currency).
- Network: `bitcoin`, `arbitrum-one`.
- Settlement mode: `locked` (Lock Server entitlement) or a service-verified mode: `paykit`, `gateway-notified`, `processor`, `seller-attested`.
- Option id: `{method}.{asset}.{network}`, or `{method}.fiat` for fiat methods: `paykit.btc.bitcoin`, `paykit.usdt.arbitrum-one`, `paypal.fiat`, `stripe.fiat`.

The order projection accepts the optional, display-only `paymentAsset`, `paymentNetwork`, `paymentAmountMinor`, `paymentExponent` and `paymentQuoteBasis`. A value the Shop does not recognise is dropped for that order; it never fails the order parse. `formatUsdt` renders USDT millionths with six decimals. Receipts and summaries group the digits ("$1,250.00, paid as 1,250.000000 USDT", and the amount in a recorded refund line; UX audit P12) with `formatUsdt(millionths, { grouped: true })`; every amount the buyer must pay or the seller must send ("Pay exactly", the checkout quote, "Amount to send", "Refund to send") stays ungrouped so it can be read back and copied digit for digit.

Listings are priced in the studio's listing currencies (USD, EUR, CHF, GBP, JPY, CAD, AUD or BTC); USDT is a payment method, never a price currency. The same rule applies to Locks and Paykit requests: the lock or request asset is the price denomination, and a USD-priced listing may be paid in quoted BTC or USDT. A non-USD fiat price is converted to USD cents by the service at bind, so USDT stays at parity with those cents.

## Gated surfaces

- The seller's "How you get paid" settings render a USDT card (below) when `useUsdtPaymentsCapability()` reports `available`, or `unreadable` (the Shop flag is on but `/health` could not be read), in which case the card says USDT can't be checked right now instead of disappearing. With the Shop flag off, or `/health` answering without the key, there is no card.
- `availablePaymentMethods(config, { usdtPaymentsAvailable })` offers `paykit` (then `paypal`) and `sellerPaykitAssets(config, { usdtPaymentsAvailable })` names its assets: USDT only when the gate is on AND the seller's public config carries `usdtAvailable: true` (or lists `USDT` in `acceptedAssets`). Callers that omit the option get Bitcoin only.
- `getUsdtPaymentsEnabled()` (`@/config/commerce`) reads the runtime flag.
- The `/health` capability read sits beside `getDigitalDeliveryCapability` in `MarketplaceGatewayService`.

## Seller settings: Accept USDT

`MarketplaceGetPaidSettings` adds a "USDT" card after the Bitcoin card when the gate is on (`MarketplaceUsdtSellerSetup`). Flag off, the DOM and the save request are unchanged.

**Wire contract** (own payment configuration, `GET`/`PUT /v0/sellers/me/payment-config`; pinned in `src/libs/commerce/usdt-seller-setup.ts`, fixtures in `src/test/fixtures/commerce/seller-payment-config-usdt.wire.ts`). The fields exist only while the service's USDT flag is on:

| Field (wire / Shop)                     | Values                                   | Meaning                                                                             |
| --------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------- |
| `usdt_enabled` / `usdtEnabled`          | boolean                                  | The seller's Shop-level consent, written by the toggle                              |
| `usdt_setup` / `usdtSetup`              | `ready`, `setup_required`, `unavailable` | The service's signed Paykit `/setup/status {asset: "USDT"}` result                  |
| `usdt_setup_action` / `usdtSetupAction` | `setup`, `reconnect`, `null`             | The Bitkit flow for a `setup_required` seller; `null` when `ready` or `unavailable` |

The Bitcoin card reads the same choice from `bitcoin_setup_action` / `bitcoinSetupAction` (`setup`, `reconnect`, `null`), which the service sends beside `bitcoin_setup` on the upstream Paykit API whatever its USDT flag says; the key is absent on the fork and on a service that predates it. `setup_required` with a `null` action means that Paykit did not say which one it is: the card then says that Bitkit can't be checked and offers "Check again".

`deriveUsdtSellerReadiness` collapses them to `ready`, `setup`, `reconnect` or `unavailable`. Only a `ready` status from the service means ready: the sign-in type never decides it, and a Ring-only seller is never ready. A missing or unknown status, or `setup_required` without a usable action, fails closed to `unavailable`, and `unavailable` never offers an authorization flow. A seller who has never saved a payment configuration has no own view (the service answers `null`), so the card reads `unavailable` until a first save.

**States and copy.**

| State         | Shown                                                              | Action                                                       |
| ------------- | ------------------------------------------------------------------ | ------------------------------------------------------------ |
| `ready`       | "USDT ready"; the Accept USDT toggle is usable                     | none                                                         |
| `reconnect`   | "USDT needs Bitkit. Pubky Ring can't share a USDT address."        | "Add USDT in Bitkit" (setup iframe)                          |
| `setup`       | the same line                                                      | "Set up Bitkit payments" (setup iframe, as for Bitcoin)      |
| `unavailable` | the same line, "USDT can't be checked right now. Try again later." | "Check again" (re-reads the own configuration and `/health`) |

The toggle stays disabled until `ready` (it can always be switched off), and the seller's consent saves with the rest of the form. The own configuration is the single source of USDT readiness. A save sends `usdt_enabled` only when the own configuration reported it (the service reports `usdt_enabled`, `usdt_setup` and `usdt_setup_action` together, only while its flag is on), so saving PayPal or Bitcoin never resets the consent. A service without those keys (flag off, or S1 deployed without S2) never receives the field, which it would refuse as unknown and fail the whole save.

**Setup and reconnect.** Every step opens the same Paykit page, `GET <setup origin>/setup?creator&return_to&state`, in the embedded iframe with its `paykit-setup-callback` listener. `creator` is the seller in the `pubky<z32>` form upstream Paykit parses, or the bare z32 id for the fork. Paykit knows from `creator` whether the seller is new or comes back. A seller who comes back keeps their Bitcoin account by choosing it in Bitkit, where "New account" may be preselected. The service's `setup` or `reconnect` only picks the words: "Connect Bitkit" for a new seller, "Reconnect Bitkit" for one Paykit holds, "Add USDT in Bitkit" on the USDT card. If the seller chooses another Bitcoin account than before, Paykit cancels the payment requests buyers haven't accepted yet. The dialogs of Reconnect Bitkit and Add USDT in Bitkit say so, because every approval is for the whole shop. On completion the Shop re-reads the own configuration, and for USDT it closes the dialog only when the service now reports `ready`. While the service can't say, the dialog claims neither success nor failure and offers "Check again". The Shop never receives or displays the USDT address: it lives in Bitkit and paykit-server.

A failed setup is most likely paykit-server's five-minute flow running out. The failure callback carries only `setup-failed`, so the Shop can't read the reason. A first setup then offers "Connect Bitkit" for a new code, a reconnect offers Retry.

## Refund address (W4)

The marketplace never holds funds, so a USDT refund is two human steps the Shop only records: the buyer confirms an Arbitrum One USDT address on the order page (or at checkout, when an order that is still waiting for payment has one in review), and the seller sends the refund with an ordinary USDT send in Bitkit and records the Arbitrum transaction hash with "Record refund". While a payment is in review there is no "Record refund": the seller resolves the review as "Refunded" with the hash, so that the order never ends with a review still open. When the service has an Arbitrum RPC (`ARBITRUM_RPC_URL`), it reads that transaction's receipt: a hash Arbitrum doesn't show, a reverted transaction or one that sent the buyer's address no USDT0 is refused, and the record keeps `received_units`, the USDT millionths that reached the address. The Shop then says "Checked on Arbitrum", or shows what was received against what was recorded when it is short. Without that field the refund is unchecked and the Shop says so. The Paykit `resolved: refunded` outcome is an annotation, never a verified refund.

These surfaces render for any order whose projection carries `paymentAsset: "USDT"`, whatever the new-offer flag says: a USDT order that already exists must stay refundable after the flag flips. Bitcoin, PayPal and Stripe orders never carry the field, so nothing changes for them.

Wire contract with the service's S6 slice (`src/libs/commerce/usdt-refund.ts`, fixtures in `src/test/fixtures/commerce/usdt-refund.wire.ts`):

| What                                                    | Shape                                                                                                                                                             |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Buyer command `refund.confirm_destination`              | `{ order_id, address }`; the buyer may replace the address until a refund is recorded, then the service answers `INVALID_STATE`                                   |
| Participant order projection `refund_destination`       | `{ address, network: "arbitrum-one", asset: "USDT", source, confirmed_at }`, null or absent until confirmed; `source` is only displayed                           |
| Seller command `refund.record_external` on a USDT order | `transaction_id` is the Arbitrum hash, `0x` + 64 hex (lowercase on the wire, the Shop lowercases what the seller pastes); refused without a confirmed destination |
| Refusal `reason` values                                 | `refund_destination_required`, `invalid_refund_destination`, `invalid_refund_reference`, each mapped to static copy                                               |

The address check is `0x` + 40 hex; a mixed-case address must carry a valid EIP-55 checksum, an all-lowercase or all-uppercase one is accepted as typed. The buyer must also tick "This address accepts USDT on Arbitrum One" and sees the exchange-deposit warning.

Both parties get a "Look up address on Arbiscan" link beside the confirmed address (the panels, the seller's resolve panel and the Record refund dialog), and the order card's recorded-refund line adds "Look up transaction on Arbiscan" for the recorded hash (UX audit P6). They are plain links to `https://arbiscan.io/tx/<hash>` and `/address/<address>`, worded as a lookup: the Shop never checks the transfer and never calls it verified. A recorded reference that is not exactly `0x` plus 64 hex characters gets no link, because it comes from the seller and never becomes part of a URL (`src/libs/commerce/arbiscan.ts`).

A USDT payment on an order priced in satoshis or BTC (one Paykit request carries USDT for every currency the service converts, with the rate fixed at prepare) is refunded in USDT0, not in the order's currency: the refund form starts at the whole amount paid (`payment_amount_minor`), accepts up to six decimals, and the service records `external_refund.amount_minor` in millionths, capped at the amount paid (`usdtRefundCap`, `formatUsdtRefundAmount`). A USD order keeps cents at parity. A return request in order units has no exact USDT figure, so the seller is asked to send the whole amount paid. The buyer's return request itself stays in the order's own currency on every rail (`orderReturnEntry`): `return.request` compares it with the merchandise total, so the form starts there, never at the USDT received or at a Bitcoin payable that includes the payment code.

On every USDT order the amount paid is what the observed transfer carried (`payment_amount_minor`), not the quote, so a transfer for another amount (an abandoned amount-mismatch review) is refunded as it arrived. A USD order's refund form, "Refund amount" and partial-refund labels use the USDT received in whole cents, the lower cent when it falls between two (`usdtRefundCapMinor`, `orderRefundEntry`): an underpaid order cannot record more than arrived, and an overpaid one can record its excess. A buyer's return request stays within the order total, as the service caps it there.

The "send it back to the address I paid from" choice appears only when the order projection carries the optional `payment_address`. The service sends it when Paykit names the address a payment came from; otherwise the buyer enters an address, or picks the one their Paykit wallet publishes at `/pub/paykit/v0/apps/<app>/endpoints/usdt-arbitrum-address` (`src/libs/commerce/paykit-refund-endpoint.ts`). Only a wallet on the older Paykit publishes that one, and only for a buyer who shares payment details publicly.

## Resolving a USDT payment in manual review (W5)

A USDT payment can land in manual review (late, or an amount that does not match). The seller resolves it from the order's payment status card with the same three outcomes and the same endpoint as Bitcoin: `POST /v0/orders/{id}/bitcoin/resolve` with an `Idempotency-Key`, which the service's S6 slice widens from Bitcoin to USDT orders. On a seller-confirmed order (`payment_confirmation: seller`, the service's default) an included, on-time transfer of the offered amount waits for the seller instead of paying: both parties see it as _Payment seen_, and the seller confirms it with the same `confirm-bitcoin-payment` step and card as Bitcoin. On an automatic order USDT is paid at inclusion and has no such step.

The panel renders for any order whose projection carries `paymentAsset: "USDT"` (or the `usdt` method), seller only, Paykit payment in `manual_review`, whatever the new-offer flag says: an existing USDT order is never stranded. Bitcoin and USDT share one form with the same words (`SellerPaymentResolutionReview`); the rail picks the schema and what the form asks for a refund (`paymentReviewRail`).

| What                                         | Shape                                                                                                                                                                  |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Outcomes                                     | `paid`, `refunded`, `abandoned`, unchanged; `paid` is hidden while the payment review reason is `refund_required`                                                      |
| `external_refund_reference` of a USDT refund | The Arbitrum transaction hash, `0x` + 64 hex (lowercase on the wire; the Shop lowercases what the seller pastes). Bitcoin keeps its 1 to 64 printable ASCII characters |
| A USDT refund also needs                     | The refund address the buyer confirmed (W4). Without one the panel asks the seller to wait, and the service refuses with `refund_destination_required`                 |
| What a refund records                        | The whole quoted USDT amount in order units; the buyer's address is copied into `external_refund.destination_address`                                                  |
| Refusal `reason` values read in USDT terms   | `invalid_refund_reference` ("Enter the Arbitrum transaction hash (0x followed by 64 characters)."), `refund_destination_required`; every other reason keeps its copy   |

The panel shows the order total beside its parity USDT amount ("$137.00 · 137.000000 USDT"), the buyer's refund address and the amount to send, and says the refund is recorded by the seller and not checked on Arbitrum. Like the refund-address flow it never says "verified" or "confirmed on Arbitrum"; the Paykit `resolved: refunded` outcome the service sends afterwards is an annotation only.

The contract is pinned in `src/libs/commerce/usdt-payment-review.ts`, with wire fixtures in `src/test/fixtures/commerce/usdt-payment-review.wire.ts`. Until S6 merges they are hand-written from its PR; replace them with captures then.

## Sellers who accept USDT but not Bitcoin

One Paykit request pays such a seller too, so the default storefront (`shop.json`, which Bitkit needs to make a seller the buyer's contact) is published when the payment configuration has `bitcoinEnabled` or `usdtEnabled`, on save and on load (`CommerceController.putMyPaymentConfig` and `getMyPaymentConfig`).

## Deploy order

The Shop that accepts `usdt` in its order projection must be deployed before the service's USDT flag is ever turned on: an older Shop rejects an unknown `payment_method` and breaks the order page.

## Checkout, status and refusals (W3)

### One Paykit entry (decision PK1)

The checkout offers ONE Paykit entry beside PayPal, never separate Bitcoin and USDT entries. The buyer picks Bitcoin or USDT in Bitkit; one Paykit request carries every asset the seller accepts. The tile names the assets and the wallet ("Bitcoin via Bitkit", "Bitcoin or USDT via Bitkit", `paykitPickerLabel`), and the submit button names the next step for the selected method ("Send request to Bitkit": Bitkit has no link to open yet, so the button says what it does; "Continue to PayPal", `CHECKOUT_SUBMIT_LABEL`), so the tile is never read as a second Pay button. The button keeps "Pay" only when no method is available, which is the label the disabled-state notes ("so Pay stays disabled") refer to. The note under the picker says "Pay in Bitkit (Bitcoin or USDT)" when the gate is on and every seller in the cart takes USDT, and "Pay in Bitkit (Bitcoin)" otherwise (`paykitAwaitingTitle`, `src/libs/commerce/paykit-rail.ts`). A Locks checkout always says Bitcoin, and the sandbox, which binds no real rail, shows no note and never reads the USDT capability. The seller's "Accept USDT" toggle stays the seller's consent: the service turns it into the assets the request offers.

- The bind sends `{ method: 'paykit' }` (cart, drop, offer and the order page's picker, "Continue with Paykit"). Before payment the order shows a neutral state: "Pay in Bitkit (Bitcoin or USDT)" with "Approve in Bitkit by <approval deadline>." and, when USDT is on offer, the Bitkit USDT hint and the finality expectation ("If you pay in USDT, the seller ships once Arbitrum finalizes your payment, usually in about 15–20 minutes.").
- The assets named come from the seller configs (`accepted_assets`, else `bitcoinAvailable` / `usdtAvailable`) at checkout and from the order's own `accepted_assets` once bound; an order that carries none was bound before the service reported them and means Bitcoin only. A multi-seller cart names only the assets every seller accepts and, when a seller who does not take USDT keeps it off, says who (`usdtMissingOptionExplanation`).
- USDT is no longer limited to USD totals at the picker. The service fixes one rate at prepare for a Bitcoin-priced or other-currency cart, so the Shop does not guess. The USDT figure it can state exactly, a USD total at parity, appears as "12.000000 USDT · USDT0 on Arbitrum One if you pay in USDT". The indicative bitcoin estimate stays while Bitcoin is on offer.
- After payment everything follows the rail the buyer ACTUALLY paid on. `observedPaymentRail` reads `payment_asset` (`BTC` or `USDT`, null until a payment is seen), and falls back to the legacy `payment_method` (`bitcoin` or `usdt`) for orders placed before PK1. Every rail-keyed table below (`bitcoin-buyer-status.ts`, `usdt-buyer-status.ts`, the refund and review copy) is reached through that one function; nothing is duplicated. A `paykit` order whose Bitcoin request is already seen (`detected`, `awaiting_seller_confirmation`, `confirmed`) follows the Bitcoin tables before `payment_asset` is recorded.
- A payment seen on both rails, or any review the service cannot attribute to a rail, shows the generic review copy, and the seller resolves it with the neutral "Resolve payment review" form.
- A bind refusal for `paykit` reads in Paykit terms, never "Bitcoin" or "USDT" (`PAYKIT_PAYMENT_METHOD_REASON_MESSAGES`).

Deploy order: the service that accepts the `paykit` bind goes first; this Shop merges after it. Orders already bound as `bitcoin` or `usdt` keep rendering unchanged.

Two more lines can follow the Paykit note (UX audit P3 and P13):

- When USDT is on offer, any cart with a shipped or pickup line adds the finality expectation above. A cart whose lines are all digital omits it, because a service-sealed digital line releases at inclusion.
- A cart with more than one seller adds "You'll approve one request per seller in Bitkit.", because the bind sends one Paykit request per seller.

Once the request is bound, the order page's neutral Paykit panel (`BuyerPaykitPaymentProgress`) shows the same approve-by line, and so does a USDT-observed order's pay panel (`BuyerUsdtPaymentProgress`) (UX audit P4). The line comes first in both panels. When it names a time and the item is held for longer (`approvalEndsBeforeHold`), "The item is held for you until" replaces "Pay by" under it. "Pay by" stays under a line without a time, and on an auction winner's order while its time is the request's payment deadline instead of the end of the hold. Bitkit expires a request the buyer has not approved at its `proposal_expires_at`, before "Pay by" (#358). An `upstream` order whose request is active carries that instant (`paykitApprovalExpiresAt`), so the line names it. For any other order, and from a service that does not send it, `approveInBitkitDeadline` works it out for the Paykit server in use (`PUBKY_RUNTIME_PAYKIT_SERVER_API`). `upstream` ends it a minute before the request's payment deadline, or after half of the payment window when that is shorter than two minutes. The order does not carry the window either, but while two minutes are left it was at least that long, so until then the line names the order's Paykit deadline (`paykitExpiresAt`) less a minute. A line worked out this way names no time after that, or while the request is not active yet and the order has only the longer hold from the bind. `fork` ends it at the payment deadline itself. There the line names the midpoint of the order's creation and its Paykit deadline (`paykitExpiresAt`, or the hold less its 60 s margin when absent), which is earlier than it has to be and never later than the wallet's own deadline. Once that midpoint has passed, the line names no time. Without a usable `paykitApprovalExpiresAt`, an auction order, an order whose deadline is more than an hour after it was created (bound late, so the midpoint could already be past), and an order with no deadline read "Approve in Bitkit soon: Bitkit expires a request you have not approved before the payment window ends." The panel of an order bound to `bitcoin` names `paykitApprovalExpiresAt` in the same words once the request is in Bitkit, apart from the "Pay by" time; without it, it reads "Open Bitkit to approve and pay by" that time. When the order carries the end of the approval, the buyer is asked for it until then; without it, until the request's payment deadline, although `upstream` may already refuse in the last minute. A payment approved in time can still arrive as long as the hold lasts. From then on (`isApprovalInBitkitOver`) both panels, and the one of an order bound to `bitcoin`, ask for no approval: they read "If a payment is still pending in Bitkit, another wallet or another device, let it finish or resolve it before you order again." instead, without a "Pay by" time and the USDT wallet hint, and the neutral panel's title reads "Awaiting payment". The amount of a USDT-observed order then reads "Order total" instead of "Pay exactly". An order that carries neither time can stay open past its hold: once the hold is over, both panels and the amount read the same way (`isPaykitPaymentTimeOver`), and only the "Pay by" time stays. An order bound to `bitcoin` doesn't look at the hold here. The line is hidden once the wallet delivery failed, and while the delivery state is `waiting_for_buyer`, because the request isn't in Bitkit yet, and once the hold is over: while the state is `waiting_for_buyer`, both panels read "Waiting for Bitkit. Keep Bitkit open to receive the payment request."; the "Pay by" deadline stays visible. The same panel repeats the finality line above for non-digital orders. The checkout itself never shows an accept-by line, because the window starts at activation.

### Order status

Everything below renders whenever an order's observed rail is USDT (`payment_asset: "USDT"`, or the legacy `payment_method: "usdt"`), whatever the flag says. It lives in `usdt-buyer-status.ts` as its own rail-keyed table; the Bitcoin tables are untouched and a USDT order that carries a Paykit request state is never read as a Bitcoin order.

| Phase                                                      | Buyer                                                                            | Seller                                                                                       |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| awaiting                                                   | Waiting for your USDT payment                                                    | Waiting for the buyer's USDT payment                                                         |
| received (paid at inclusion, finality `pending` or absent) | USDT payment received. The seller ships once Arbitrum finalizes it.              | Payment received. Don't ship yet: Arbitrum hasn't finalized it. Shipping unlocks on its own. |
| final                                                      | USDT payment confirmed                                                           | Payment final. You can ship.                                                                 |
| re-checking (finality `reverted`)                          | Your payment is being re-checked on Arbitrum. You don't need to do anything yet. | The buyer's payment is being re-checked on Arbitrum. Don't ship.                             |

While a payment is re-checking, the seller also reads "If the payment doesn't come back, check Bitkit before approving any cancellation." (UX audit P10). It follows plan §2.5: money that never settled owes no refund, and the seller checks Bitkit before approving. The order carries no re-check timestamp, so the line is conditional and shows for the whole re-checking phase rather than only after a long one; a threshold needs a field from S3.

Once the seller records a refund on a paid order, neither party reads the sentences of the last three phases or the re-checking line: the order has ended, so nobody ships or waits any more. The amount paid, the network and the badge stay; only "Payment being re-checked" becomes "Refunded".

A paid order shows "$137.00, paid as 137.000000 USDT" and the network on the status card and in the receipt. A manual-review USDT payment reuses the existing review copy for the buyer; an amount mismatch reads "The USDT amount does not match. The seller is reviewing it." Checkout and the "Checkout in progress" card in Orders show the same line instead of the time left to pay, and the card's button reads "View payment". The seller's line is keyed to the review reason (UX audit P11): `late_settlement` reads "This USDT payment arrived when the order could no longer be paid automatically, so you decide the outcome below. No funds are held by this marketplace." (the service also uses it when the request ended or the seller disconnected while the payment was on its way), `amount_mismatch` reads "This USDT payment doesn't match the order total, so you decide the outcome below. No funds are held by this marketplace." `refund_required` keeps its own copy, and an unpinned or missing reason keeps the generic review line.

A transfer that already counts for another order isn't a payment of this one: the order waits and expires as unpaid. If a review is open when that turns out, the service ends it, and the order reads as any other unpaid one. If the payment server no longer reports the transfer, the review stays open and the seller's form adds "Payment disappeared: Yes".

When a payment has `review_reason: upstream_inconsistent`, the seller checks their wallet and records the outcome in Orders. An unpaid checkout can reach this state after its payment window expires. If the review closes as abandoned, its closure alone does not establish that the seller owes a refund.

A `review_reason` the Shop does not know reads as `unknown`. The order stays readable and waits for the seller. An unknown reason doesn't prove that money arrived, so the buyer reads "The seller is reviewing this payment." on both rails and before an asset is known, and the seller reads the generic review line only once a transfer is proven; until then the resolve form speaks for itself. As with `upstream_inconsistent`, its closure alone does not establish a refund.

A review resolved as Refunded leaves the payment `confirmed` with `resolution_outcome: refunded`, and its review reason and finality stay. The Shop reads the outcome first, on both rails: the badge says "Refunded", nothing says that the payment is confirmed or that the seller can ship, and nothing asks for the refund again. The recorded refund stays on the order.

A Locks-verified (`locked`) receipt carries no payment method, so it is never labelled Bitcoin; after locks#75 the rail that paid it may be USDT and the Shop does not know which.

### The pinned service contract

`src/libs/commerce/usdt-settlement-contract.ts` holds everything the Shop assumes about the upcoming service status work (S3), so the real fields swap in at one file:

- `payment_finality` on the order projection: `pending | final | reverted`, tolerant (an unknown value reads as absent). Absent on a paid USDT order fails closed to "received, not final".
- The command refusal `error.reason === "payment_not_final"` on `fulfillment.ship`, `fulfillment.mark_ready` and `fulfillment.confirm_pickup`.

`src/test/fixtures/commerce/usdt-orders.ts` pins the wire shapes. They are hand-written from the plan until a real service build produces captured responses.

### Fulfilment gate

Until a USDT payment is `final`, Add tracking, the shipping label's "Mark shipped", Mark ready for pickup and the pickup handover are disabled, and the seller sees "Wait to ship: this USDT payment isn't final on Arbitrum yet. This usually takes about 15–20 minutes." A refusal from the service shows the same copy. Service-sealed digital orders release at inclusion and are never gated.

### Why the Paykit entry may not say USDT

When a seller in a multi-seller cart does not take USDT, a muted line under the picker says why (UX audit P5, `usdtMissingOptionExplanation`): "USDT isn't available for this cart: Film Camera Supply doesn't accept USDT." It shows only when the gate is open and at least one seller in the cart takes USDT, so a cart whose sellers never offered USDT stays silent, and never in the sandbox or on a Locks checkout. The order page's method picker has no such line.

### Refusals

| Reason                                                                               | Copy                                                                                                                               |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `paykit_*`, `seller_account_unclaimed` on a `paykit` bind                            | The Bitcoin string with "Paykit" for "Bitcoin" (`PAYKIT_PAYMENT_METHOD_REASON_MESSAGES`)                                           |
| `seller_setup_pending` on a `paykit` bind                                            | This seller's Paykit setup isn't finished, so they can't take a payment yet. Choose another payment method, or contact the seller. |
| `usdt_unavailable`, `usdt_seller_not_ready`, `buyer_usdt_wallet_required` (reserved) | Static USDT copy in the main table, for a service that still answers with them                                                     |

A `paykit` bind tags its refusal with `context.paymentMethod: "paykit"` so the toast picks the Paykit string; a legacy Bitcoin or PayPal refusal is unchanged. The USDT refusal memory (`usdtRefusals`) is gone: nothing binds `usdt` any more, so there is no repeated refusal to remember.

### Not in W3

- Notification copy for payment and finality events: the closed notification types carry no asset, and the service has not named those USDT types. The one USDT type the service emits today, `refund_destination_confirmed` (S6, seller only), is in the closed set and reads "The buyer confirmed a USDT refund address". Deploy this before S6 so sellers never see "unrecognized marketplace event".
- A Locks pay-step hint "Bitcoin or USDT": it needs locks#75 deployed, and nothing signals that to the Shop yet.
- The seller manual-review resolution for a USDT payment (W5), and the USDT refund address and hash (W4).
