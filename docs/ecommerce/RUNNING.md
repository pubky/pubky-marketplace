# Running the Marketplace Locally

How to run the marketplace locally. Current grant authentication and embedded deployment requirements are in [Grant authentication and App-owned sessions](../launch/grant-auth-session.md) and [Shop embedding](../launch/shop-embedding.md). Older live transport proofs below are labeled separately; they do not establish compatibility with the current grant-only UI.

Read [`status.md`](status.md) first if you want to know which parts are real and which are simulated before you start. New to the Shop: start with [`onboarding.md`](onboarding.md). Shipping a release: [`release.md`](release.md).

## TL;DR

```bash
HUSKY=0 npm ci   # HUSKY=0 keeps husky's prepare script from replacing your global git hooks

# terminal 1 — sandbox transaction service
npm run marketplace:dev

# terminal 2 — the app, with commerce switched on
PUBKY_RUNTIME_COMMERCE_ADAPTER_MODE=sandbox \
PUBKY_RUNTIME_MARKETPLACE_URL=http://localhost:3100 \
NEXT_PUBLIC_DB_NAME=franky-marketplace-sandbox \
npm run dev
```

Then sign in (the seed page is auth-gated on top of the adapter-mode gate), open <http://localhost:3000/marketplace/sandbox>, and press **Seed sandbox catalog**. Browse from <http://localhost:3000/marketplace>. The seeded catalog lives in the signed-in account's local database, so each account seeds its own copy.

Keep the sandbox database name separate from staging's database name. Changing
the adapter mode does not clear or isolate an existing browser cache. The seed
action preserves a database containing other listings and reports that it was
skipped; it reports ready only after the demo listings register with the local
transaction service. Existing demos can be registered again after that service
restarts. Do not clear site data to switch modes: that can remove local drafts.

## Why commerce is off unless you ask for it

`commerceAdapterMode` defaults to `unavailable`. In that mode the marketplace routes exist but no transactional command can be issued and the Marketplace entry does not appear in navigation, so a normal deployment is unaffected by any of this work. You have to opt in explicitly, per ADR 0019.

The four modes:

| Mode                    | Behavior                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unavailable` (default) | Browse-only. No commands. No nav entry. Fails closed.                                                                                                                                                                                                                                                                                                                                    |
| `sandbox`               | Full click-through against the in-memory service. Everything transactional is simulated and labeled.                                                                                                                                                                                                                                                                                     |
| `transaction-service`   | Commands and reads go to the durable Rust service with a marketplace bearer session. The current UI obtains it through a separate grant approval after homeserver sign-in; client, BFF and service grant support must be configured — see below.                                                                                                                                         |
| `locks-paykit`          | Everything `transaction-service` does, PLUS the real Locks/Paykit payment rails. The modes compose rather than exclude: the durable service stays the transactional authority (its worker independently verifies the Locks lifecycle and confirms payments); the client additionally submits the buyer's proof bundle and registers the correlation. See "Running a real payment" below. |

## Verifying the service is up

```bash
curl -s localhost:3100/health/live    # {"status":"live"}
curl -s localhost:3100/health/ready   # {"status":"ready","mode":"sandbox","storage":"memory"}
```

`storage: memory` is not a bug — this service holds all transactional state in memory and loses it on restart. That is what makes it a sandbox. Re-seed after restarting it.

## What you can click through

With sandbox mode on and the catalog seeded:

- browse, filter, and search the catalog; open a listing; view a seller's shop
- favorite listings and follow shops
- create and publish a listing (this writes a **real record to your homeserver**)
- add to cart and check out
- make and counter offers; bid on auctions
- advance a payment through its states using the visibly-labeled simulate buttons
- act on orders (ship, deliver, cancel, return)
- message a seller, including image attachments
- read notifications and set preferences

## Seeding

Demo data is opt-in and lives behind `/marketplace/sandbox`, which returns 404 unless the deployment is explicitly in sandbox mode. The seeded sellers are fictional (`'y'.repeat(52)` and friends), which is exactly why the page is gated — those records must never appear in a real catalog.

## Nexus discovery

In every mode **except sandbox**, the catalog refreshes itself from the Nexus marketplace index: it reads the listing stream (`GET /v0/stream/listings`), which carries the full card projection, and stores validated index entries directly — the canonical record is fetched from the seller's homeserver only when a listing is opened (or when the index has seen a newer revision than the cache; the homeserver stays canonical per ADR 0020). The catalog always renders from the local cache first; when Nexus is unreachable or does not serve the marketplace endpoints, the refresh fails quietly and browsing continues cache-only.

**Sandbox mode never queries Nexus.** The sandbox catalog is a self-contained demo seeded with fictional sellers, and mixing indexed network listings into it would blend real and simulated content — so with `commerceAdapterMode=sandbox` the browsing flow above works exactly as described with no Nexus involved.

The marketplace endpoints are implemented on the `main` branch of [`pubky/marketplace-nexus`](https://github.com/pubky/marketplace-nexus) (the earlier fork `BitcoinErrorLog/pubky-nexus` is frozen) and are deployed as a **dedicated marketplace-indexing Nexus** (`<marketplace Nexus URL>`), which both the production and the staging Shop reach through the override below. The **official** staging Nexus the app points at by default still has no marketplace endpoints — against it the listing stream 404s and the catalog stays cache-only.

Because a dedicated marketplace-indexing Nexus is deployed separately from the main social Nexus, the app supports an **optional marketplace-only override**: set `PUBKY_RUNTIME_MARKETPLACE_NEXUS_URL` to route ONLY the commerce/marketplace index reads at that deployment — listing stream and details, listing/shop tags, shop reviews/reputation, and the drops stream — while every social surface (posts, users, tags, files, streams, search) keeps using `PUBKY_RUNTIME_NEXUS_URL`. When the override is unset, marketplace reads fall back to the main `nexusUrl` — the variable is genuinely optional, including under the strict deployed-mode config parse. (Pointing the whole app at a marketplace-indexing Nexus with `PUBKY_RUNTIME_NEXUS_URL` still works for a single-Nexus setup.)

## Shared pubky.app sign-in

The supported integration is the same-origin App `/shop` wrapper around Shop `/shop-embed`. App owns the homeserver grant; Shop restores its exact SDK record and delegates sign-in, capability upgrades and logout to App. Standalone Shop continues to establish its own grant. This is not cross-origin SSO.

The old vibe session consumer and `#s=` cookie handoff are removed. Keep `NEXT_PUBLIC_VIBE_SESSION_BRIDGE_ORIGIN` and `NEXT_PUBLIC_VIBE_ID` unset; they do not enable a supported authentication path. [ADR 0029](../adr/0029-vibe-session-consumer.md) records the earlier design. Follow [Shop embedding](../launch/shop-embedding.md) for the current build path, runtime environment and BFF requirements.

## Dev server hygiene

Turbopack's persistent cache under `.next` grows with every rebuild and, after a large merge or a long session, can leave the dev server pegging every core or serving a stale module graph (pages stuck on the app loader, `Module … was instantiated` errors in the console, IndexedDB "object store not found" in a fresh browser context). Stop the server, delete `.next`, and start it again; a cold compile takes a minute or two. Do this after any merge of `master` before trusting a browser or e2e run.

## Running the tests

```bash
bash scripts/prepush.sh                             # the pre-push gate: changed-file prettier/eslint, typecheck, related tests
npm run typecheck
npm run lint
npm run test                                        # the whole unit suite
npm run test:marketplace                            # sandbox service
npm run test:marketplace:service                    # durable Rust service transport, needs it running (see below)
npm run test:marketplace:locks                      # LIVE real-payment purchase, needs the composed stack (see below)
npm run test:marketplace:drops                      # LIVE FCFS drop race on the deployed staging stack (see below)
LAUNCH_E2E_MODE=synthetic bash scripts/ci-launch-e2e.sh # CI browser journey; reuses a standalone production build
bash scripts/vrt-linux.sh [spec...]                 # Linux visual regression in Docker (npm run test:vrt is the same)
```

The synthetic launch gate runs the real SDK and production UI against isolated network fixtures. It requires positive Shop sign-in, exact saved-grant reload, separate marketplace approval, proof upload/verification/removal and an authorized seller inventory read. It does not establish live backend or signer compatibility. For an opt-in live run, use `LAUNCH_E2E_MODE=live` with the seller secret and a correctly configured grant-enabled BFF/service; unsupported live configuration fails rather than silently switching to fixtures.

Run `bash scripts/prepush.sh` before every push; its last line is `PREPUSH OK <sha> <seconds> fast`. Releases use `PREPUSH_FULL=1 bash scripts/prepush.sh`, which adds Linux VRT for every spec that renders a changed file.

VRT runs in the pinned Playwright container (`mcr.microsoft.com/playwright:v1.60.0-noble`), so it needs Docker but no local browsers. Only Linux baselines (`*-linux.png`) are committed and gate merges. Regenerate them for the specs you changed with `VRT_LINUX_UPDATE=1 bash scripts/vrt-linux.sh <spec...>` followed by `bash scripts/vrt-revert-outside.sh <spec...>`, or with the **VRT Update Baselines** workflow; the rules are in [`release.md`](release.md#visual-regression-baselines). No `TZ` env var is needed (or honored as a mechanism): the VRT harness freezes the system clock and pins the default formatting time zone to UTC in every browser — including WebKit, which ignores `TZ` — so timestamped surfaces render identically locally and in CI. See the "Time determinism" block in `src/test-utils/vrt.setup.ts` for the rules.

## Running the marketplace E2E journeys

`cypress/e2e/marketplace.cy.ts` drives the buyer, seller, and bidder journeys through the browser against the sandbox adapter. The browser user performs every step a real user can perform in the UI; counterparty identities that cannot hold a browser session (a seeded fictional seller and a scripted buyer) act through the sandbox service's own HTTP API using its actual identity model — the trusted `x-pubky-actor` header.

It needs three local services:

```bash
# 1. A local pubky testnet (homeserver + pkarr relay + http relay) with
#    token-required signup, so onboarding's invite-code step works.
cargo install pubky-testnet
cat > /tmp/pubky-homeserver-e2e.toml <<'EOF'
[general]
signup_mode = "token_required"
database_url = "postgres://postgres:postgres@localhost:5432/postgres?pubky-test=true"

[storage]
type = "in_memory"
EOF
pubky-testnet --homeserver-config /tmp/pubky-homeserver-e2e.toml

# 2. A FRESH sandbox transaction service. Its state is in-memory and the spec
#    assumes seeded quantities, so restart it before every run.
MARKETPLACE_MODE=sandbox npm run marketplace:start

# 3. The app, pointed at both.
PUBKY_RUNTIME_COMMERCE_ADAPTER_MODE=sandbox \
PUBKY_RUNTIME_MARKETPLACE_URL=http://localhost:3100 \
PUBKY_RUNTIME_HOMESERVER=8pinxxgqs41n4aididenw5apqp1urfmzdztr8jt4abrkdn435ewo \
PUBKY_RUNTIME_HOMESERVER_URL=http://localhost:6286 \
PUBKY_RUNTIME_TESTNET=true \
PUBKY_RUNTIME_DEFAULT_HTTP_RELAY=http://localhost:15412/inbox/ \
npm run dev

# then
npx cypress run -P cypress --browser chrome --spec cypress/e2e/marketplace.cy.ts
```

The homeserver admin endpoint on port 6288 matches the Cypress defaults (`HOMESERVER_ADMIN_URL`, password `admin`), so invite codes are minted automatically. Nexus is not needed: sandbox mode never queries it, and the feed pages degrade gracefully. One consequence of not running a local Nexus is that the post-onboarding welcome dialog (which renders only after the new user's details sync back from Nexus) legitimately never appears — the marketplace onboarding helper treats it as optional and says why.

## Running against the durable transaction service

`services/marketplace/` is the **sandbox adapter only**. The real, durable transaction service is a separate Rust service with PostgreSQL persistence and authenticated bearer sessions:

<https://github.com/pubky/pubky-marketplace-service>

```bash
git clone https://github.com/pubky/pubky-marketplace-service
cd pubky-marketplace-service
docker compose up -d --wait
export DATABASE_URL='postgres://marketplace:marketplace@localhost:55432/marketplace'
cargo test --workspace   # optional but recommended
cargo run -p marketplace-service   # listens on 127.0.0.1:8080
```

Then run the app against it. These variables select the transport; they do not configure purchase approval. For new sessions, also provision the [grant BFF and matching service configuration](../launch/shop-embedding.md#shop-bff-prerequisites), and set `PUBKY_RUNTIME_MARKETPLACE_GRANT_FLOW_ENABLED=true`. Without that support, the UI reports approval unavailable:

```bash
PUBKY_RUNTIME_COMMERCE_ADAPTER_MODE=transaction-service \
PUBKY_RUNTIME_MARKETPLACE_URL=http://127.0.0.1:8080 \
npm run dev
```

The client selects a wholly different transport in this mode (`MarketplaceTransactionService`):

- **Auth is real.** When grant-session minting is enabled, the active homeserver sign-in grant proves possession with a single-use proof document and the service mints the bearer after sign-in or restore, without another signer approval. When no usable bearer can be restored or minted, the connect UI falls back to the separate marketplace approval: the grant writes a bootstrap proof, then the Shop BFF verifies it and starts the approval. The resulting service bearer authorizes commands through `Authorization: Bearer`; the forgeable `x-pubky-actor` header does not exist on this path. The client keeps the bearer in memory and a `localStorage` mirror, bounded by expiry and identity. The BFF separately holds an encrypted server-side pairing referenced by an HttpOnly cookie. Sign-out/account changes clear service credentials; a hosted cleanup boundary is not acknowledged until the BFF confirms cookie removal. [`service-auth.md`](service-auth.md) also documents older AuthToken compatibility paths, which the current UI does not use.
- **Wire casing is snake_case** per ADR 0019 §3; the client converts its camelCase contracts at the transport boundary in both directions.
- **The ported command set is accepted** — listings, offers, bids, checkout, order cancellation, fulfillment, returns, external-refund evidence, and reviews. Kinds the durable service does not implement (`payment.sandbox_advance`, the sandbox's plaintext `message.send`, notification read state/preferences) are rejected client-side before any bytes are sent, and the UI withholds those affordances in this mode.
- **Reads come from the service's role-scoped projections** (listings, offers, orders with embedded payment/shipment/return/refund/review sub-objects, payments, receipts, and notifications). The interactive shopping UI sources every `expected_revision` from a fresh projection read and treats `REVISION_CONFLICT` as refetch-and-retry.

### Connecting the session from the UI

When grant-session minting is enabled, Shop mints the marketplace bearer from the active homeserver sign-in grant after sign-in or restore, and durable-mode screens need no further approval. A refused mint is not repeated for that sign-in without an explicit retry.

When no usable bearer can be restored or minted, durable-mode screens that need a session offer a marketplace approval action as the fallback. If the homeserver grant is missing, the dialog first offers standalone sign-in or **Continue in Pubky App** for a hosted session. Once authority is available:

1. The active grant writes the single-use bootstrap proof and the BFF verifies it.
2. Shop opens a separate `pubkyauth://signin_grant` approval for the same identity, using Ring, Bitkit or enabled Passport. Hosted and local-key sessions ask the user to choose an external signer; a recovery key is not retained for later purchases.
3. Closing the dialog cancels the attempt. Identity/session changes invalidate pending work, and failures offer a fresh attempt.
4. Successful approval yields the marketplace bearer and refreshes the waiting surfaces.

The approval flow is bounded by the backend expiry; expired or rejected approvals are not reused. A valid persisted bearer can resume after reload until expiry or refusal. A 401 or expired bearer returns the surface to reconnect. The marketplace bearer remains a separate service credential with its own lifecycle; with grant-session minting disabled, homeserver sign-in alone does not yield one. See [the current grant contract](../launch/grant-auth-session.md#commerce-session-and-approval-ownership).

To prove the transport against the running service (session establishment, snake_case commands, idempotent replay, revision conflicts, report reads):

```bash
npm run test:marketplace:service
```

This transport integration suite mints sessions through the grant challenge/live-proof API. It needs the service on `127.0.0.1:8080` (override with `MARKETPLACE_SERVICE_URL`) and three distinct existing homeserver accounts supplied through `MARKETPLACE_INTEGRATION_SECRET_SELLER`, `MARKETPLACE_INTEGRATION_SECRET_BUYER` and `MARKETPLACE_INTEGRATION_SECRET_BYSTANDER` (32-byte secret hex, never committed). Random unregistered identities cannot write the proof document. Configure the test network to match the service's `HOMESERVER_URL`, enable `MARKETPLACE_GRANT_SESSION_ENABLED`, set `PUBLIC_SERVICE_ORIGIN` to the service origin, and allow the Shop client ID in `MARKETPLACE_GRANT_SESSION_CLIENT_IDS`. This is a transport test, not a browser signer/bootstrap test. Use the synthetic launch gate for the current UI/SDK contract and perform deployed grant QA separately.

The live inventory, drops, private-data and payment harnesses use that same grant-session API. Their existing staging-token, saved-identity or local-stack prerequisites below still apply, with the grant-service configuration above. Public-only delegated grants verify private-key denial and inventory-session isolation. The private-data test no longer mints a legacy identity-only AuthToken; its inventory-only service bearer must still be refused private keys. None of these live suites runs as part of the offline unit gate.

The client's state tables are held in lockstep with the service's canonical contract: `contracts/state-machines.json` from the service repo is vendored at `src/libs/commerce/contracts/state-machines.json`, and `src/libs/commerce/state-machines.contract.test.ts` fails CI on any drift. When the service contract changes, re-vendor the file and reconcile the TypeScript — the service is canonical.

### Chat (every mode)

Buyer↔seller chat does not depend on the commerce adapter mode: it needs a signed-in session holding the chat scopes (`/pub/chat/v0/:rw`, `/priv/chat/v0/:rw`, part of the sign-in grant) and the homeserver. Each message is an end-to-end encrypted file on the sender's own homeserver; delivery runs on the peer homeserver's event stream, optional `pubky/inbox` pings and reconciliation. Design and threat model: [`../chat/README.md`](../chat/README.md); decision: [ADR 0030](../adr/0030-chat-transport.md).

Facts to know: a session approved before the chat scopes existed shows "Messages need a newer sign-in approval" until the user signs in again; a message to someone who has not set up messages yet stays queued ("Waiting for them to set up messages") and goes out once their key is published; the inbox (`PUBKY_RUNTIME_INBOX_URL`) is what makes a stranger's first message arrive at once, and it needs a grant session (Bitkit, Ring grant, Passport) because a Ring cookie session cannot sign the inbox proof; without it chat still works through streams and reconciliation. History and read state follow the account to other devices. One message is at most 4,096 bytes; no attachments.

To run chat against a local Pubky testnet with an inbox, start the stack from [pubky-docker](https://github.com/pubky/pubky-docker) and an inbox container built from the `pubky/inbox` Dockerfile (full recipe in [`../chat/README.md`](../chat/README.md), "Local development"):

```bash
docker run -d --name pubky-inbox-dev --network pubky-docker_pubky -p 8088:8080 \
  -e INBOX_DATABASE__URL=postgres://test_user:test_pass@postgres:5432/inbox -e INBOX_AUTH__AUDIENCE=http://localhost:8088 \
  -e 'INBOX_SERVER__CORS_ALLOWED_ORIGINS=["http://localhost:3000"]' -v pubky-inbox-dev-data:/data pubky-inbox:dev

PUBKY_RUNTIME_TESTNET=true PUBKY_RUNTIME_HOMESERVER=8pinxxgqs41n4aididenw5apqp1urfmzdztr8jt4abrkdn435ewo \
PUBKY_RUNTIME_HOMESERVER_URL=http://localhost:6286 PUBKY_RUNTIME_NEXUS_URL=http://localhost:8080 \
PUBKY_RUNTIME_CDN_URL=http://localhost:8080/static PUBKY_RUNTIME_DEFAULT_HTTP_RELAY=http://localhost:15412/inbox/ \
PUBKY_RUNTIME_INBOX_URL=http://localhost:8088 PUBKY_RUNTIME_INBOX_AUDIENCE=http://localhost:8088 npm run dev
```

To prove chat live — two accounts, real crypto, real homeserver — against that stack (dev server, homeserver and inbox container running):

```bash
npm run test:e2e:chat
```

The script (`src/test/e2e/chat-two-accounts.mjs`) drives two Playwright browser contexts signed in through the grant sign-in link with a Node-side signer, and checks: keys published, a message reaches the other thread, a reply reaches the open thread live, thread order, the unread badge appears and clears on read, both tabs hold an inbox session, a ping-only delivery with the event stream blocked, history survives a reload, a fresh browser context rebuilds the conversation from the homeservers, the published key file carries no secret, and the message files on the homeserver are ciphertext. Where Playwright cannot install its own browser, set `CHROMIUM_PATH` to an existing `chrome-headless-shell`. It is intentionally not part of the unit gates.

## Cross-account live proof (stranger reads a published listing)

The serialized-nulls bug — every published listing unloadable by anyone except its cached seller — shipped because no test ever viewed a listing as a **stranger**: every test either read its own writes back from the local cache or used already-normalized fixtures. This suite makes the stranger journey a first-class live proof against the REAL staging homeserver:

1. Identity A signs up, uploads real media bytes, and publishes a listing through the real create path — with the wire record carrying the exact explicit nulls shipped studios serialize (`region: null`, `sku: null`, `priceOverride: null`); the suite verifies the nulls are really in the raw homeserver JSON. A also publishes their shop record.
2. The local IndexedDB cache is destroyed, identity B signs up fresh, and the suite asserts B's cache is empty.
3. B loads the listing through the REAL read path (`getOrFetchListing` → homeserver fetch → normalizer) and asserts the parsed record is renders-ready: nulls normalized to honest absences, title/price/condition format, the media URL resolves to a fetchable HTTPS URL with the published content hash, and the read populated B's local-first cache.
4. B loads A's shop page data the way `MarketplaceShop.tsx` does: the canonical shop record, the tolerated Nexus seller-catalog refresh, and the local-first seller listings.

The staging homeserver requires single-use signup tokens, so this is a run-on-demand suite, never a standing gate. Generate two tokens from the staging homeserver admin endpoint (`GET https://admin.homeserver.staging.pubky.app/generate_signup_token` with the `X-Admin-Password` header — the password is intentionally not written down in this repo; ask the team), then:

```bash
MARKETPLACE_STAGING_SIGNUP_TOKEN_A=XXXX-XXXX-XXXX \
MARKETPLACE_STAGING_SIGNUP_TOKEN_B=YYYY-YYYY-YYYY \
npm run test:marketplace:cross-account
```

The harness prints the throwaway identity secrets it generates; if a run fails after signup (tokens consumed), re-run with `MARKETPLACE_STAGING_SECRET_A`/`MARKETPLACE_STAGING_SECRET_B` instead of tokens to sign back in. It passed against the live staging homeserver on 2026-08-21.

## Drops (durable modes only)

Drops (ADR 0026, phase D1 — FCFS) run only against the durable transaction service: server time is the feature, so sandbox mode gets no drops and shows the affordances as unavailable, labeled. With the app in `transaction-service` (or `locks-paykit`) mode:

- **Shopper surfaces.** The drops calendar at `/marketplace/drops` (fed by the dedicated Nexus's `GET /v0/stream/drops`; it degrades honestly to an empty state when the configured index lacks the stream) and the drop page at `/marketplace/drop/{seller}/{dropId}` — server-corrected countdown, the pre-T-0 **ready check** (session + address + per-buyer allowance staged before launch), the FCFS claim through the existing checkout path with the service's refusal copy rendered verbatim (never a fake queue), and the ended/archive states. Paid drop orders show their edition badge on the orders timeline; the "Edition N of M" line renders only from the offline-verified `pubky-drop-edition+v1` attestation.
- **Merchant surfaces.** The **Drop Studio** at `/marketplace/sell/drops`: a composer over existing listings with the two-truth publish status (record on your homeserver / registered with the service — the same split listings have), mission control with visibility-bounded polling during the window, a typed-CANCEL kill switch, and post-end release-listings returning remaining stock to open sale.

**Sandbox payment advancement on staging.** The deployed staging service runs with `SANDBOX_PAYMENTS_ENABLED=true`, so buyer-driven sandbox payment advancement works there — staging handles no real orders, and the sandbox path stands in for a real payment rail. The service-side gate defaults to `false`, and per the service README it **must stay `false` on any deployment handling real orders**: with the flag at its default the service rejects `payment.sandbox_advance` outright regardless of what any client sends (the client's own transport allowlist refuses to send it at all — a courtesy, not the boundary).

To prove the whole D1 path live — real records and `drop.sync` on the deployed stack, two real buyers racing the last unit, exactly one winner, terminal sell-out, gapless edition, offline-verified attestation inside the portable receipt on the winner's own homeserver:

```bash
npm run test:marketplace:drops
```

It needs three single-use staging signup tokens (`MARKETPLACE_STAGING_SIGNUP_TOKEN_SELLER`, `MARKETPLACE_STAGING_SIGNUP_TOKEN_BUYER_A`, `MARKETPLACE_STAGING_SIGNUP_TOKEN_BUYER_B` — one per identity) or, on re-runs, a saved-identities JSON file whose path OUTSIDE the repo is supplied at run time via `MARKETPLACE_STAGING_DROP_IDENTITIES_FILE`; the harness writes that file itself on the first successful signup and prefers it afterward so tokens are not burned. `MARKETPLACE_SERVICE_URL` and `MARKETPLACE_NEXUS_URL` override the deployed defaults. Tokens, secrets, and the identities-file path are never committed. Like the other staging proofs, it is run-on-demand, never a standing gate. It passed on 2026-08-23 — see the proof ledger in [`status.md`](status.md).

## Running a real Locks/Paykit payment (`locks-paykit` mode)

Real payments work end to end on regtest, with the wallet's protocol role exercised by the composed environment's real tooling (`paykit-companion-auth` approves the watch-only companion claim; `paykit-reader-demo` receives the private Paykit Payment Request). The real Bitkit wallet leg (companion claim, in-app Payment Request, swipe-to-pay, on-chain confirmation) was proven on regtest on 2026-08-22; production runs the same flow against mainnet Paykit — see [`status.md`](status.md).

The Paykit server the Shop talks to is a runtime choice. Merging code keeps the runtime default at `PUBKY_RUNTIME_PAYKIT_SERVER_API=fork`, which targets the `BitcoinErrorLog/paykit-server` fork (rc55) that older deployments run. Deploying against `pubky/paykit-server` on Paykit v0.2 (Bitkit 3.3 or later) with `pubky/locks` (rc10) requires explicitly setting `PUBKY_RUNTIME_PAYKIT_SERVER_API=upstream` on the Shop alongside `PAYKIT_SERVER_API=upstream` on the marketplace service and the matching `PUBKY_RUNTIME_PAYKIT_SETUP_URL`; omitting `PUBKY_RUNTIME_PAYKIT_SERVER_API` serves `paykitServerApi: "fork"`, creating holds for requests current Bitkit buyers cannot receive. Switch the Shop, the service and the setup URL together only once the v0.2 server runs and the requests the older server sent have drained (one payment window, 30 minutes by default): an older `pubky/paykit-server` ends a request after at most half of its window, and the order page would name a later time to approve it. See [`../environment.md`](../environment.md#marketplace-and-payments-runtime).

Three pieces must run:

1. **The composed payments environment** (Lock Server, Paykit Server, Bitcoin regtest, Fulcrum, pinned Pubky testnet). It lives in its own repo checkout (`payments-env`); `./scripts/up.sh` brings it up with Lock Server on `13000` and Paykit Server on `13001`, and its own `verify.sh` re-proves the protocol leg independently. The live test drives the seller's homeserver write through the app's own homeserver path in the SDK's testnet mode, which talks to the testnet's fixed localhost ports. Publish the testnet on those stock ports in `payments-env/.env` (`LOCKS_DHT_PORT=6881`, `LOCKS_PKARR_RELAY_PORT=15411`, `LOCKS_HTTP_RELAY_PORT=15412`, `LOCKS_HOMESERVER_HTTP_PORT=6286`, `LOCKS_HOMESERVER_PUBKY_PORT=6287`, `LOCKS_HOMESERVER_ADMIN_PORT=6288`) instead of the shifted example values, and keep the `creator-demo` port (default `18080`) clear of the service's port.
2. **The durable transaction service, with Locks verification enabled.** The three `LOCKS_*` values are all-or-nothing; the service fails closed at startup on a partial configuration and refuses `payment.register_locks` entirely when they are absent:

```bash
DATABASE_URL='postgres://marketplace:marketplace@localhost:55432/marketplace' \
LOCKS_SERVER_URL='http://localhost:13000' \
LOCKS_BUNDLE_ENCRYPTION_KEY="$(openssl rand -hex 32)" \
LOCKS_LOOKUP_HMAC_KEY="$(openssl rand -hex 32)" \
DIGITAL_DELIVERY_ENCRYPTION_KEY="$(openssl rand -hex 32)" \
HOMESERVER_URL='http://localhost:6286' \
NEXUS_URL='http://127.0.0.1:9' \
PAYKIT_SERVER_API=upstream \
cargo run -p marketplace-service --bin marketplace-service
```

The service also refuses to boot without the refusal-audit settings (`REFUSAL_AUDIT_DATABASE_URL`, `REFUSAL_AUDIT_RETENTION_DATABASE_URL`, `REFUSAL_AUDIT_HMAC_ROOT_B64`, `REFUSAL_AUDIT_HMAC_KEY_EPOCH` and the three attestations); see the service README's _Run_ section. The audit logins are created by the service's migrations, so run the service once, then give them passwords with `ALTER ROLE marketplace_refusal_audit_writer_login PASSWORD '...'` and `ALTER ROLE marketplace_refusal_audit_retention PASSWORD '...'` (and `GRANT CONNECT ON DATABASE marketplace` to both) matching the URLs. `DIGITAL_DELIVERY_ENCRYPTION_KEY` is required because a Locks listing is digital and checkout refuses digital lines without it. The Nexus URL only needs to be a well-formed `http(s)` URL here: an unreachable index fails open. To use a port other than `8080` (the `creator-demo` container publishes `8080` by default), set `BIND_ADDR` and pass `MARKETPLACE_SERVICE_URL` to the test.

3. **The app in `locks-paykit` mode.** Activation is validated fail-closed: every payment-rail URL must be EXPLICITLY set or the runtime config parse throws — the mode never activates on defaulted localhost URLs. For Paykit v0.2 (`pubky/paykit-server` with Bitkit 3.3 or later), pass `PUBKY_RUNTIME_PAYKIT_SERVER_API=upstream` explicitly (omit it or set `fork` only when targeting the `BitcoinErrorLog/paykit-server` fork):

```bash
PUBKY_RUNTIME_COMMERCE_ADAPTER_MODE=locks-paykit \
PUBKY_RUNTIME_MARKETPLACE_URL=http://127.0.0.1:8080 \
PUBKY_RUNTIME_LOCKS_URL=http://localhost:13000 \
PUBKY_RUNTIME_PAYKIT_SETUP_URL=http://localhost:13001/setup \
PUBKY_RUNTIME_PAYKIT_SERVER_API=upstream \
npm run dev
```

Seller setup reads Bitkit readiness from the marketplace service: the seller's own payment config carries `bitcoin_setup` (`ready`, `setup_required` or `unavailable`), which the service asks paykit-server for on every read (fork and upstream alike). Sellers never connect the Lock Server; deploy a service that sends `bitcoin_setup` before this Shop, or the Bitcoin step shows "We can't check Bitkit right now".

What the buyer flow does (and deliberately does not do): after checkout creates an order with an `awaiting_entitlement` payment, the buyer's "Request payment in your wallet" action submits a proof bundle to the Lock Server (which signs and sends the real invoice request to Paykit Server) and registers the correlation with the transaction service via `payment.register_locks`, sourcing `expected_revision` from a fresh projection read. Registration flips the payment to the `locks` adapter — permanently refusing sandbox advancement — and **never advances the payment**: the service's worker independently verifies the Locks lifecycle and confirms exactly once. The buyer-visible status is limited to awaiting payment, confirmed, window expired, and manual review; detection and confirmation counts stay internal per the upstream contract. Payment status comes from the order projections that Checkout and Orders already reload on the commerce poll interval (`PUBKY_RUNTIME_COMMERCE_POLL_INTERVAL_MS`) while they are open; the Locks card adds no status reads of its own. A registered payment the service holds past its window while the Lock Server task can still complete (`LOCKS_LIVE_TASK_HOLD_SECONDS`, default 26 h 10 min) therefore shows its late confirmation on the next reload. Only the Lock Server task read is bounded: a registered payment keeps being checked until ten minutes after its payment window (the service's registration grace), or fifteen minutes from the start when the window is missing, not a usable date, or more than a day away. When the service pauses cancellation for an active payment (`locks_task_live`), the Shop says cancelling is paused while the payment is in progress and to try again once it is not; it states no time, because the refusal carries none and the saved payment cannot show whether another device registered it. Payment status and the task read pick up again after a reload (the correlation — including the bearer bundle id in plaintext — is persisted in origin-scoped Dexie `commerce_locks_correlations` and wiped on sign-out/account switch; the Dexie name and the bundle id do not isolate identities). After confirmation, a digital order unlocks its content through a short-lived Locks access credential and the delivered bytes are BLAKE3-verified against the listing record before being offered.

To prove the whole path live — proof bundle, `payment.register_locks`, private Payment Request receipt, on-chain regtest payment, worker confirmation, order `paid` with a durable receipt, and a hash-verified guarded read:

```bash
# expects payments-env checked out as a sibling directory (override: PAYMENTS_ENV_DIR)
npm run test:marketplace:locks
```

This live suite uses no mocks and fails loudly when a dependency is missing. It orchestrates the environment's own tooling over `docker compose` for the seller-side setup and the wallet-simulation roles, and exercises the client's own services (`LocksGatewayService`, `MarketplaceGatewayService`, `CommerceApplication`) for every marketplace-side step. Each run creates a fresh buyer identity (an invoice binds to its reader, so exactly one Payment Request must be actionable) and writes its observed facts to `.live-out/`.

## Troubleshooting

**Marketplace missing from navigation.** Expected unless `PUBKY_RUNTIME_COMMERCE_ADAPTER_MODE` is set to something other than `unavailable`.

**Catalog empty.** Seed it at `/marketplace/sandbox`. If that page 404s, the app is not in sandbox mode.

**`/marketplace/sandbox` 404s.** The env var is not reaching the app. Locally the server reads it when it renders each page, from the environment `npm run dev` started with, so restart `npm run dev` after setting it.

**Everything transactional errors after a restart.** The sandbox service lost its memory. Re-seed.

**Local data disappeared once after upgrading.** Expected. The marketplace adds Dexie tables, which requires a database version change, and the app recreates the database on version change (ADR 0023). Feeds and profiles re-sync from your homeserver; device-local drafts do not.
