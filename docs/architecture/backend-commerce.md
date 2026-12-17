# Commerce services (ads, addons, market data, payments, bank channels, cloud storage, email account)

## Purpose

**Addon/subscription system** (`addonService.ts` + `addonCatalog.ts`) — replaced an old fixed-tier model (explicitly called "dead" in comments). A device can hold any combination of 6 addons: `ai_pro`, `extra_platforms`, `sms_notifications`, `voice_cloning` (placeholder, no pipeline — see Gotchas), `zernio_ads` (real campaigns, external prerequisite not verifiable here), `flash_ads`. Each carries a Play product ID and a Stripe price ID; the client picks the rail by install source. `User.isPro` is a single derived boolean ("≥1 active addon") used for coarse gates; finer checks call `hasAddon(deviceId, addonId)` directly.

**Ads** (`adService.ts`) — self-promotion ad serving (local businesses' own ads), distinct from the Zernio real-campaign system (deliberately mounted at a different path to avoid collision). Eligibility is just `isPro`. Serving is round-robin by oldest-`lastServedAt` (doubles as "auto repost," no separate requeue). Per-device pacing caps impressions over a rolling 12h window.

**Market data** (`marketDataService.ts`) — stocks/commodities/crypto quotes, candles, search for the watchlist + price alerts. Crypto via CoinGecko (free, keyless). Stocks/commodities via Twelve Data (needs `TWELVE_DATA_API_KEY`, fails soft to null/empty if unset).

**Payments** (`stripeService.ts` + `googlePlayService.ts`) — both real integrations. Stripe was previously **dead code in production** (webhook route existed but was never mounted — purchases did nothing), now fixed. Google Play calls the real Play Developer API via Application Default Credentials. Both converge on the same `UserAddon` table and `recomputeIsPro`.

**Bank channels** (`bankChannelRegistry.ts`) — hand-curated directory of banks' official WhatsApp/Facebook chat channels (Nigeria only today). No credentials touch this; it only points at the bank's own official channel.

**Cloud storage** (`cloudStorageService.ts`) — BYOK WebDAV client, chosen because it needs no app registration (unlike a hypothetical Drive/Dropbox provider), explicitly described as "proving the whole BYOK-cloud-storage pipeline."

**Email account** (`emailAccountService.ts`) — BYOK IMAP/SMTP (imapflow/mailparser/nodemailer), fresh connection per call, consistent with the backend's stateless-route design.

## Data flow

**Play Billing**: `POST /api/payment/verify` → `verifyPurchase` validates against Google → maps productId to catalog addon → `UserAddon.upsert` → `recomputeIsPro`. (History: this route used to verify and grant nothing — fixed.)

**Stripe**: checkout session → Stripe hosted flow → webhook (raw body captured globally by the `express.json({verify})` middleware, no separate raw-body middleware needed) → signature-verified → `checkout.session.completed` upserts `UserAddon`; subscription deleted/updated flips status + recomputes. Both payment rails converge on the same table; `hasAddon`/`recomputeIsPro` are provider-agnostic.

**Downstream consumers of addon state**: `aiService.ts` (`ai_pro` → premium models), `socialService.ts` (`extra_platforms` → connect-count cap), `advertRoutes.ts`/`emergencyRoutes.ts` (`zernio_ads`/`flash_ads`/`sms_notifications`), `adService.isEligibleForAds` and `marketRoutes.ts` (coarse `isPro`).

**Market data quota mitigation, already deliberate**: Twelve Data's free tier (~8/min) is explicitly documented as the reason for a 30s quote cache, a per-symbol-per-day candle cache, and a 15-minute (not faster) alert-check interval. This is the same class of issue as the already-fixed NewsAPI quota bug elsewhere in this app — here it was caught and mitigated proactively. CoinGecko's own rate limit isn't documented/guarded beyond the same caches.

## Gotchas

- **`voice_cloning` addon is a pure placeholder** — purchasing it unlocks a UI entry point only, no functional pipeline exists.
- **`zernio_ads` has an unverifiable external dependency** — even purchased, every campaign call 403s unless Zernio's own Ads add-on is separately enabled on Mistreal's workspace; this backend can't check or enforce that.
- **Placeholder prices**, explicitly flagged in comments as "consistent with this catalog's existing tier, not a considered business decision."
- **`STRIPE_WEBHOOK_SECRET` missing fails loud by design** — deliberately throws rather than silently returning, specifically because the old silent-return behavior meant purchases were silently granted to nobody with no signal anything was wrong.
- **`googlePlayService.ts` casts to `any`** to bypass a `googleapis` TypeScript definition mismatch — fragile if the package's types change.
- **CoinGecko ID mapping is hand-curated and incomplete** — any crypto symbol not in the map and not resolved via search's own `coingeckoId` simply can't be quoted (fails soft).
- **`adService.createAd` intentionally leaves orphaned storage bytes** on ad replacement — "cheap, not worth the complexity."
- **Nigeria-only bank coverage**, and unmatched countries fall back to showing ALL banks (including Nigerian ones) — could show irrelevant banks to a user elsewhere.
- Email/cloud-storage services open a fresh connection per request — a known, self-acknowledged scaling risk, not hidden.

## Open questions

- Is CoinGecko's free-tier rate limit ever actually hit in production? No dedicated mitigation beyond the existing caches, unlike Twelve Data's explicit handling.
- Are `voice_cloning` and `zernio_ads` currently purchasable (real money) despite being functionally incomplete/externally gated?
- No code in this scope periodically re-checks Play subscription `expiresAt` the way Stripe's webhook does — does expiry enforcement for the Play rail rely entirely on Google's own RTDN system elsewhere, not visible here?
