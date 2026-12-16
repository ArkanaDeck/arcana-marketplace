# Arkana marketplace

## Configuration and deployment

Copy `.env.example` to `.env.local`, replace its placeholders, then run `npm install` and `npm run dev`. The example file contains only placeholders and is safe to commit; `.env.local` is ignored.

### Xcode Cloud

Xcode Cloud's `ios/App/ci_scripts/ci_post_clone.sh` delegates to `ci/ci_post_clone.sh`. This script installs dependencies with `npm install`, runs `node ci/generate-apple-secret.js`, builds the web assets, and syncs Capacitor iOS. Configure `APPLE_KEY_ID` and `APPLE_PRIVATE_KEY` as workflow environment variables, along with `APPLE_TEAM_ID` and `APPLE_CLIENT_ID` as appropriate. Alternatively, provide `APPLE_PRIVATE_KEY_PATH` pointing to a securely provisioned P8 file. The generator reads exported environment variables; it does not load local dotenv files. Missing or invalid Apple signing credentials fail the script.

The generated client secret is discarded rather than printed into Cloud logs or bundled into the app. This generation step does not configure Supabase's Apple provider automatically. Configure the app's public `VITE_` values in the workflow environment as well, and never commit private keys or secret env files.

### Premium seller badges

A seller has a public premium badge while any of their listings has an active, unexpired paid store-link promotion with an HTTPS URL. Each promotion lasts 30 days; continuing premium status requires a renewed paid promotion with a future expiry, not a permanent entitlement or automatic charge. The `public_profiles.is_premium` field computes this from existing promotions; no subscription, new payment, or extra store-link access is granted. Home-feed, marketplace, and seller-profile cards reuse the same purple badge styling. New badges are non-clickable; existing website store-link buttons are unchanged and remain hidden on iOS.

Apply `supabase/migrations/20261109000001_public_seller_premium_status.sql` before deploying or syncing a client that selects `public_profiles.is_premium`. The feed batches public seller-status lookups without accessing private profile fields. Expired promotions stop qualifying on the next feed/profile load.

### iOS keyboard controls

The app relies on the system keyboard accessory to finish text entry. It does not render a floating web "Done" button over the bottom tabs. Native and iOS web form controls use at least 16px text to prevent focus zoom, including inline-styled Edit Profile fields and portalled dialogs. When the keyboard finishes hiding, the iOS bridge immediately resets both WebKit page zoom and the outer scroll view to the normal 1x scale (not the minimum zoom scale) and restores only the outer WebView offset, leaving the inner form's scroll position intact. On iOS Safari (arkcards.com), once focus leaves the last form field the page briefly pins `maximum-scale=1` to drop any leftover zoom back to 1x, then restores the original viewport tag. Pinch zoom remains available. Rebuild the native app after changing this Swift handler. When testing on a device, focus and dismiss inputs and textareas on Edit Profile, search, sign-in, and Create Listing repeatedly; verify the header and tabs return to their original positions, the form remains scrollable, and typed text is preserved. Also dismiss the keyboard without submitting, switch between fields, and repeat in landscape and on iPad.

### Listing image alignment

Marketplace/Search ("See all") uses a two-column grid at mobile and desktop widths, square cropped thumbnails, two-line titles, compact price pills, and condition tags. Descriptions and purchase/chat actions appear only after opening the full listing. Owner edit/delete controls, sold-order confirmation, premium badges, and safety menus remain available. Listing-detail images use centered `object-contain` images, and horizontal detail-image tracks remain scrollable. Other listing surfaces keep their existing layouts.

### Giveaway prices and payment links

Free giveaways and swaps store `price = 0`; sale listings require a finite positive price. The form, publishing API, and `listings_price_matches_type` database constraint enforce this distinction. Giveaways display `FREE` in the compact grid and listing detail.

The dedicated Direct Payment Link field accepts HTTPS Stripe checkout/payment links, PayPal, Wise, Revolut, and Monzo domains, or the HTTPS origin of the seller's currently active verified store link. Exact-host matching rejects lookalike domains, embedded credentials, custom ports, and arbitrary websites. The database trigger also validates direct profile writes. An expired store promotion cannot authorize a new store payment link; existing unchanged links are preserved. Bio/description link filtering is unchanged: a payment-provider URL in ordinary bio text does not receive this dedicated-field exemption. External purchase links remain hidden from buyers in the iOS app.

In Vercel, add the following values to **Production**, and use the live payment credentials only after testing previews with sandbox/test credentials:

- Public: `VITE_APP_URL`, `VITE_SITE_NAME`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_STRIPE_PUBLISHABLE_KEY`, `VITE_PAYPAL_ENABLED`
- Server-only: `SUPABASE_SERVICE_ROLE_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_ENV`, `PAYPAL_PARTNER_MERCHANT_ID`, `CRON_SECRET`
- Safety email (server-only): `RESEND_API_KEY`; optional order email sender: `RESEND_FROM_EMAIL`
- Optional fees: `STRIPE_PROCESSING_FEE_PERCENT`, `STRIPE_PROCESSING_FEE_FIXED`, `PAYPAL_PROCESSING_FEE_PERCENT`, `PAYPAL_PROCESSING_FEE_FIXED`

Set `VITE_APP_URL` to the canonical HTTPS production URL without a trailing slash. Configure Stripe's webhook endpoint as `https://your-domain/api/stripe-webhook` and copy its signing secret into `STRIPE_WEBHOOK_SECRET`. Configure `CRON_SECRET` as a long random value; Vercel provides it to the scheduled payout endpoint. The repository's `vercel.json` applies a restrictive CSP, HSTS, clickjacking protection, MIME sniffing protection, referrer policy, permissions policy, and cross-origin opener policy.

### Immediate listing publication and iOS API routing

Standard listing publication sends an authenticated JSON `POST` to `/api/tarot?action=submit-listing-batch`. After validating the listing details and 3-6 uploaded Supabase public image URLs belonging to the seller, the handler saves all submitted listings in one database insert as approved and active. Standard listings have no listing fee, AI authenticity check, external moderation call, or pending-payment gate. Paid store-link promotions retain Stripe checkout or verified App Store purchases.

Leaving the Create Listing view (including Back or confirmed discard) resets the store-link checkbox, URL, and transient purchase state. Sign-out and account changes also clear saved promotion drafts. Unused App Store purchase credits remain available, but a late purchase result cannot re-enable the promotion on an abandoned form. To verify, enter a URL, leave and return, then enable the checkbox again: the URL must be empty. Repeat after sign-out and with a purchase completing after navigation.

AI verification and moderation have been permanently removed, including the OpenAI dependency. Remove obsolete `OPENAI_API_KEY`, `VISION_AI_ENDPOINT`, `VISION_AI_API_KEY`, `VISION_AI_MODEL`, and `VITE_VISION_AI_ENDPOINT` settings from deployments if present. Existing database badge columns and historical migrations remain for compatibility, but the app neither reads nor grants AI badges. Retired verification endpoints and the old authenticated tarot submission action return HTTP 410; the batch status and payment handlers remain for earlier purchases.

Native iOS `/api/` requests use `VITE_API_ORIGIN` (default `https://arkcards.com`); configure that origin without an API path in the environment building the iOS web assets. Changing this public value requires rebuilding and syncing the native app, not just redeploying Vercel.

For the production backend at `https://arkcards.com`, open **Vercel project → Settings → Environment Variables**, select **Production**, and configure:

| Name | Value | Purpose |
| --- | --- | --- |
| `VITE_API_ORIGIN` | `https://arkcards.com` | Public native backend origin; also set this in the local or Xcode Cloud environment that builds the iOS assets. |

Redeploy the backend after changing its environment variables. For a local iOS build, set `VITE_API_ORIGIN=https://arkcards.com` in `.env.local`, run `npm run build` and `npm run cap:sync:ios`, then rebuild and install through Xcode. For Xcode Cloud, set the same variable in the workflow environment and create a new build. The website deliberately keeps `/api/` requests same-origin; this variable does not redirect browser requests to a separate backend.

The publish button in `src/main-layout.tsx` calls `publishListingBundle` in `src/lib/listings.ts`. Its standard-listing fetch uses `/api/tarot?action=submit-listing-batch`; startup in `src/main.tsx` installs `src/lib/native-api-routing.ts`, which rewrites that URL to `https://arkcards.com/api/tarot?action=submit-listing-batch` on native devices. `capacitor://localhost` is the local app origin, not the backend destination.

Deploy the updated backend and rebuild the native app to remove the old UI. Verify native connectivity with an `OPTIONS` request to the listing endpoint using `Origin: capacitor://localhost`, `Access-Control-Request-Method: POST`, and `Access-Control-Request-Headers: content-type,authorization`; expect `204` and `Access-Control-Allow-Origin: capacitor://localhost`. An authenticated standard-listing submission should return `requiresPayment: false`, `feePence: 0`, and approved, active `listings`. Database failures return an error and are logged under `[arkana:tarot:submit-listing-batch]`.

PayPal credentials are server-only and must not use the `VITE_` prefix. Set `VITE_PAYPAL_ENABLED=true` only when PayPal is configured. Use `PAYPAL_ENV=sandbox` with PayPal sandbox credentials while testing and `PAYPAL_ENV=live` with live credentials in production. `PAYPAL_SECRET_KEY` remains supported as a temporary compatibility fallback.

Seller PayPal payouts also require `profiles.paypal_merchant_id`. Configure the processing fee rates with `STRIPE_PROCESSING_FEE_PERCENT`, `STRIPE_PROCESSING_FEE_FIXED`, `PAYPAL_PROCESSING_FEE_PERCENT`, and `PAYPAL_PROCESSING_FEE_FIXED`; fixed values are in the account currency and default to zero.

### Public seller profiles

Seller URLs use `/app/profile/<user-uuid>`; slugs are not supported. The lookup trims and normalizes UUIDs, reads only the public profile projection, and uses the returned profile ID for ownership checks, chat, and reporting. Invalid routes, missing profiles, and database failures are surfaced separately. Requests from an abandoned seller view cannot overwrite the current page.

Apply `supabase/migrations/20261027000001_public_seller_profile_visibility.sql` to the production Supabase database before deploying this fix. The migration explicitly makes `public_profiles` an owner-evaluated, security-barrier view owned by `postgres`, and grants read access to `anon` and `authenticated`. This is intentional: owner-only RLS on the underlying `profiles` table would otherwise hide other sellers when a view uses `security_invoker = true`. The view exposes only public display fields, active paid website links, and seller-provided payment links; email, payout details, and other private columns remain excluded. Do not grant public SELECT access to the underlying `profiles` table or disable its RLS.

To verify after migration, open a real seller URL signed out and from a different account. Confirm the name, bio, and listings appear, including for sellers without active listings. Check that nonexistent UUIDs show a missing-profile message and malformed routes show an invalid-URL message. If a valid UUID still returns no row, verify that it actually has a matching `profiles.id` row; a route alone is not evidence that a profile exists. Run `node node_modules/vitest/vitest.mjs run src/lib/seller-profile.test.ts src/main-layout.tsx` for regression coverage.

### Marketplace conversations

The Messages navigation link opens `/messages`; `/app/messages` remains supported. The inbox lists the signed-in user's buyer and seller threads from `chats`, with public display names from `public_profiles`, listing details, and the latest `messages.text` preview. It sorts by latest activity and refreshes on incoming messages, window focus, or Refresh. Existing conversations remain accessible when their listing is sold or completed; there is no separate archived/active flag on chats.

Selecting a thread opens the existing chat screen using `?chatId=<chat-uuid>`. Sale, swap, and free-listing actions all use `openDashboardChat` to create or reopen the listing's conversation, with a type-appropriate opening message. Reopening does not resend the same opening message.

Live subscriptions explicitly bind the current Supabase access token before subscribing. Thread history merges with realtime/send responses by message ID, refreshes after reconnection/focus, and polls while visible as a fallback. Verify with separate buyer and seller accounts: start each listing type, open Messages from both accounts, confirm the public name/listing/preview and latest-first order, open a row and reply, and reopen without a duplicate greeting. Unrelated accounts must not see the thread.

### Three-layer message notifications

Apply the three `20261209...` migrations (listing/payment/notifications, block visibility, and exact read receipts) before deploying the client. A transactional INSERT trigger adds one recipient-only `message_notifications` row per new marketplace message. Historical messages are not retroactively marked unread. Blocked chats are excluded from alerts.

Apply `supabase/migrations/20261216000001_message_realtime_recovery.sql` to ensure both Realtime tables are published, index the subscription filter keys, and restore block-aware message reads for both marketplace chats and legacy rooms. The client refreshes Realtime auth and rejoins on foreground or network recovery. Disconnect warnings appear only on the visible Messages screen after eight seconds; unread polling continues during reconnects.

1. **In-app:** a red unread count appears on the Messages navigation icon/link. Recipient notification inserts show a reply toast. Reading a visible, focused thread acknowledges only explicitly displayed message IDs, not a timestamp watermark; unseen arrivals remain unread even when timestamps match or history fetches race with realtime. Counts persist across sessions and refresh across devices, on focus/reconnect, and every 30 seconds if realtime is unavailable.
2. **iOS:** `@capacitor/push-notifications` requests permission after sign-in, registers APNs tokens using `register_push_token`, and unregisters this device before sign-out. The native build supplies sandbox for Debug and production for Release. Tokens are reassigned on account switches, never exposed in public profiles, and invalid APNs registrations are removed. Pushes include a sound, unread app-icon badge, and validated `chatId` routing to the exact conversation. Foreground pushes rely on the in-app toast instead of a duplicate iOS banner. Badge counts also synchronize when the app refreshes or reads a thread.
3. **Email:** the `notify-new-message` Edge Function processes a leased, retryable outbox independently of push permission and push failures. Emails include sender name, deck title, escaped message preview, and an HTTPS reply link. There is a 30-second reading grace period and a 10-minute per-recipient/per-conversation email cooldown, with stable per-message Resend idempotency keys. Successful pushes are recorded per device to avoid repeating them when only email needs a retry. Already-read and blocked conversations do not send alerts.

The Edge Function calls the server-only `/api/community?action=new-message-email` gateway, reusing Vercel's existing `RESEND_API_KEY`; it does not require exporting that secret to Supabase or adding a Vercel function. The gateway authenticates the Supabase service-role key, looks up the saved recipient rather than accepting a client-selected email address, rechecks read state/cooldown, and sends from `ArkCards <messages@arkcards.com>`. Ensure the `arkcards.com` sender domain is verified in Resend. The Vercel gateway and Edge Function must use the same project's service-role key.

Deployment configuration (never use `VITE_` for these secrets):

- Supabase Edge Function secrets: `MESSAGE_NOTIFICATION_SECRET` (random shared webhook secret), `APNS_TEAM_ID`, `APNS_KEY_ID`, and `APNS_PRIVATE_KEY` (APNs-enabled P8 key, not an assumed Sign in with Apple key). Supabase supplies `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`.
- Supabase Vault: `message_notification_url` = `https://<project-ref>.supabase.co/functions/v1/notify-new-message`; `message_notification_secret` must equal the Edge Function webhook secret.
- Deploy with `npx supabase functions deploy notify-new-message --use-api`. JWT gateway verification is disabled for this function because SQL dispatch authenticates using `x-notification-secret`; unauthenticated requests are rejected by the handler.
- The migration installs an immediate `pg_net` wake-up and a `pg_cron` retry sweep every minute. Provider failures never roll back saved messages. Inspect `message_notifications.last_error`, pending jobs, Edge Function logs, and cron run history for delivery problems. Retries use capped exponential backoff; neither APNs acceptance nor Resend acceptance guarantees final user delivery.

Validation:

- `npm test` includes notification lifecycle, payment-host spoofing, email gateway authorization/idempotency, and APNs payload/signature tests.
- `npx supabase db query --remote --yes --file supabase/tests/message_notifications.sql` uses synthetic fixtures inside a transaction and rolls them all back, including HTTP wake-ups. It checks Realtime publication membership, participant and recipient RLS, read boundaries, blocked visibility, cooldown expiry/retries, token reassignment, free prices, and payment URL enforcement.
- For a real-device release check, enable Push Notifications for `com.arkcards.app` in the Apple Developer portal and refresh the signing profile if necessary. Install an Archive/TestFlight build, test locked/background/foreground/cold-start notification taps, verify badge clearing after reading, and repeat with push denied and on the web to check email delivery. Physical APNs delivery requires the APNs secrets and appropriate provisioning.
- Build and sync locally with `npm run build && npx cap sync ios`, then resolve Swift packages in Xcode before going offline. Keep the existing app ID, signing team, StoreKit product, and local-web-bundle configuration. Do not stage local `project.pbxproj` changes. Cached Swift packages and a valid cached signing profile are required for an offline signed Archive.

Batch fixes and verification before **one commit and one `git push origin main`**; avoid incremental deployments against the Vercel Hobby daily limit.

### Report and block menus

Safety actions are available from the three-dot menu in seller, listing-detail, and chat headers. Compact marketplace grid cards deliberately have no overlay menu so deck photos stay unobstructed; open a listing to report it. Seller-profile cards offer **Report listing** only; **Report seller** and **Block user** live in the seller header to avoid duplicate block controls. Native screens place their menu opposite Back in the native header.

The shared `CommunitySafetyActions` component retains the existing report RPC, block/unblock calls, confirmation, and feedback. Menus support keyboard navigation, Escape, outside-click dismissal, and 44px touch targets. Dropdowns render outside card containers so they are not clipped. To verify, test reporting, cancel/retry, and block/unblock with two test accounts on desktop and a narrow mobile viewport; confirm opening a card menu does not also open the listing.

After `submit_content_report` or a `user_blocks` insert succeeds, the shared safety helpers start a non-blocking, authenticated POST to `https://arkcards.com/api/community?action=report` (`/api/report` is rewritten there for older clients). Unblocking does not send an alert. The API verifies the caller's Supabase session and ownership of the saved report/block before sending through the official Resend SDK. Report details come from the saved support message, not client-supplied reporter identity or reason. Block alerts identify the blocked user and source screen and state that no additional reason was collected. The email includes the saved event's UK timestamp (GMT/BST), with user text HTML-escaped. Per-event Resend idempotency keys protect against duplicate notifications within the provider's idempotency window.

Set `RESEND_API_KEY` in Vercel's server environment and verify the `arkcards.com` sender domain in Resend to enable `ArkCards Safety <security@arkcards.com>`. The safety recipients and sender are fixed in `server/lib/report-handler.js`; `RESEND_FROM_EMAIL` only controls existing order emails. Deploy the API and rebuild/sync the native client to install the new hooks; no database migration is needed. The route supports web/native CORS preflights. Delivery is best-effort: notification failures are logged in the client and API without undoing saves or delaying confirmation, and the original report remains in the support inbox. No email delivery was exercised by automated tests; tests mock the provider.

### Crystal Ball support Telegram alerts

The 🔮 support modal posts each message to the absolute `https://arkcards.com/api/community?action=support` URL (`/api/support` is rewritten there for older app builds) from both the website and the native iOS app. The route answers CORS preflights, verifies the caller's Supabase session, and saves to `support_tickets` / `support_messages` with the existing columns as that user, so the current RLS policies still apply. Only after the save succeeds does it send a Markdown `sendMessage` to Telegram with the message (Markdown characters escaped), user ID and UK timestamp. Telegram failures or missing configuration are logged in a separate `try/catch` and never undo or block the saved ticket. Signing in is still required.

Set the server-only `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` in Vercel, and make sure `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` (or `SUPABASE_ANON_KEY`) are available to functions. Deploy the API before shipping the client change, then rebuild/sync the iOS app. Message the bot once first so it is allowed to message your chat.

### Contact-link filtering

The shared scanner and masking helper live in `src/utils/urlFilter.ts`. Outgoing marketplace chat messages (including opening messages) are masked before the database insert for all tiers. Existing stored messages are not changed. The scanner targets HTTP(S)/`www.` links, bare `.com`, `.net`, `.org`, `.co.uk`, `.io`, `.link`, `.app`, `.xyz` domains, and standard email addresses. Phone numbers, street addresses, and postcodes remain untouched.

Listing creation/edits and profile bio saves with detected links check the server-derived `public_profiles.is_premium` purple-badge status, including promotion expiry. This covers the seller's active listing promotions; neither the store-link UI selection nor an unfulfilled StoreKit transaction grants an exemption. Standard accounts receive an inline validation error without uploads, database writes, or clearing their form fields. If premium status cannot be verified, an inline retry error stops the save rather than bypassing validation. Errors clear when the relevant text is edited.

Standard listing/profile validation uses `STANDARD_CONTENT_LINK_MESSAGE`: "Website URLs, social profile links, and email addresses cannot be added to standard listings or profiles. Please remove the link or email from your text box to continue."

These are frontend submission safeguards, not server-side enforcement against direct API/database requests. Verify with separate standard and active-premium accounts: submit a URL/email in a description and bio, confirm blocked drafts remain intact for standard accounts and premium saves still work, then send a chat containing links plus shipping details and confirm only links are masked in the saved message.

## Monitoring and incident response

### Homepage indexing

The initial `index.html` includes visible marketplace content before JavaScript loads. Keep its heading and introductory paragraphs in sync with `src/home-intro.tsx`; both remain useful without a listings response. Static description and canonical tags are managed by React Helmet after startup, and the default metadata in `src/seo.tsx` must match the initial HTML. Run `node node_modules/vitest/vitest.mjs run src/seo.test.tsx` and `npm run build` when changing them.

The canonical homepage is `https://arkcards.com/`. `vercel.json` explicitly uses HTTP 308 to redirect the `www` host and apex requests whose `x-forwarded-proto` header is `http`. The wildcard retains nested paths; Vercel carries through the original query string because the destination does not override it. HTTPS apex requests and preview hosts do not match these rules.

Vercel also upgrades HTTP to HTTPS at the platform level before application routing. Consequently, `http://www.arkcards.com/` may take two permanent hops; configuration redirects alone cannot guarantee a single-hop protocol-and-host change. If a Vercel project-level domain redirect is already configured, set that redirect to **308 Permanent Redirect** as well (it can take precedence over application routing). Conditional `has` matching must be verified on a deployed preview or production domain, not with `vercel dev`. Do not use JavaScript or meta-refresh redirects for canonicalization.

`/sitemap.xml` is generated on request: `vercel.json` rewrites it to `/api/community?action=sitemap` (`server/lib/sitemap-handler.js`), which lists the homepage, `/marketplace`, and a `/decks/<id>` URL for every live listing (`status = 'active'`, `is_active = true`, `review_status = 'approved'`), read with the public anon key so RLS applies. Responses are CDN-cached for an hour; a Supabase failure returns a retryable 503 rather than an empty sitemap. Do not reintroduce a static `sitemap.xml` in `public/` or the build output—Vercel serves static files before rewrites, so it would shadow the dynamic route. `public/robots.txt` points crawlers at the sitemap.

The sitemap deliberately omits `/search`, `/account`, and `/help`: those are in-app views, not independently implemented public pages. Only add routes once they serve their own indexable content. `/marketplace` qualifies: it opens the full listings grid directly with its own title and canonical URL, and navigating away from it resets the address to `/`.

After deploying, verify all three noncanonical homepage variants (`http://arkcards.com/`, `http://www.arkcards.com/`, and `https://www.arkcards.com/`) permanently redirect to the canonical HTTPS homepage. Confirm that its HTTP 200 response contains the marketplace heading, description, and one canonical link without executing JavaScript. In Google Search Console, inspect the canonical URL, test the live URL, then request indexing and restart the Soft 404 validation. A code change cannot clear a Search Console report until Google recrawls it.

Payment-critical serverless functions emit structured JSON logs with an `[arkana:<endpoint>]` prefix. Search these in the Vercel function logs to trace incidents:

- **Failed checkout** — look for `[arkana:create-order-checkout]` or `[arkana:capture-paypal-order]` entries; the log includes the order or PayPal reference and the underlying error message.
- **Failed payment confirmation** — look for `[arkana:stripe-webhook]` entries; verify `STRIPE_WEBHOOK_SECRET` matches the endpoint configured in the Stripe dashboard.
- **Failed payout release** — look for `[arkana:release-expired-payouts]` entries; each failed order is logged with its `orderId` so it can be retried from the scheduled job.
- **Auth issues** — verify `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are set for the deployment environment, then ask affected users to sign out and back in.

For any payment incident, check the corresponding `orders` and `payments` rows in Supabase before retrying, and never re-run a Stripe capture without confirming the payment status in the Stripe dashboard.
