# Social platform integration (socialService, platformRegistry, youtubeService)

## Purpose

Built around **Zernio**, a third-party multi-tenant social API aggregator. Each Mistreal user gets one Zernio "Profile," to which individual platform "Accounts" link via Zernio-hosted OAuth. Once linked, almost all read (DMs, posts) and write (post/like/follow/comment/DM) operations proxy through Zernio's REST endpoints — "proxied posting." Two exceptions: **YouTube** uses a fully separate native Google OAuth + `googleapis` upload path (`youtubeNative.ts`) since Zernio can't upload to YouTube at all, and the **YouTube feed** (unauthenticated curated videos) is a third, unrelated system — a server-side cache of keyless-per-user `search.list`/`videos.list` calls. Direct-OAuth fallback classes exist for Facebook/LinkedIn/Twitter, used only when Zernio itself isn't configured or fails and the relevant client-id env var is set. "Connecting a platform" server-side just means: ensure a Zernio profile exists, get an auth URL, and on callback append the platform id to `User.connectedPlatforms` — the actual account link lives entirely on Zernio's side.

## Platform registry (18 platforms)

Every entry has `capabilities: {supportsFeed, supportsStories, supportsReels, supportsDM, supportsFollow, supportsLike, supportsComments, supportsNativeUpload}`. Only YouTube has `supportsNativeUpload: true`. **No platform is currently Pro-gated at the registry level** — see Gotchas.

## Key functions (`socialService.ts`)

- `getAvailablePlatforms(isPro)` — maps the registry to client shape.
- `getSocialSummary(user, isPro)` — the core feed/sync: persisted `SocialEvent`s + hydration of newly-connected platforms from Zernio + opted-in Community Feed posts.
- `createConnectSession(platform, deviceId, callbackUrl)` — enforces the connect-count limit, returns a Zernio/native/direct-OAuth auth URL.
- `exchangeOAuthCode(...)` — records a platform as connected after OAuth callback.
- `disconnectPlatform`, `reconcileUserPlatforms`, `sendSocialAction`, `createMultiPlatformPost`, `getAggregatedComments`, `addCommentToPost`, auto-reply opt-in pair, `getPlatformContacts`, `getUnreadMessages`, `getSocialHistory`.

## youtubeService.ts (curated cache, unrelated to per-user social sync)

`refreshCuratedVideos()` runs 4 fixed queries against `search.list`+`videos.list`, every 8 hours (plus once at boot) — no per-user trigger exists. Upserts into `CachedYoutubeVideo` keyed by `videoId`. Read back via `getCachedVideos(limit=20)`, exposed at `GET /api/feed/youtube`.

## Data flow

**Connect**: `createConnectSession` → enforce per-device platform-count limit (`getPlatformLimit`, `addonService.ts`: `FREE_USER_PLATFORM_LIMIT` env, default 1, bumped by the `extra_platforms` add-on) → if `ZERNIO_API_KEY` set, Zernio-hosted auth URL → YouTube falls back to native Google OAuth if Zernio errors → otherwise direct Facebook/LinkedIn/Twitter OAuth if configured. Callback → `exchangeOAuthCode` appends the platform to `connectedPlatforms`.

**Sync/hydration**: `getSocialSummary` reads persisted events, then for any connected-but-unhydrated platform calls `ZernioAdapter.fetchInbox` + `fetchFeed` in parallel and `findOrCreate`s normalized items. `fetchInbox` is a two-step list-conversations-then-list-messages call (Zernio has no flat `/inbox`); `fetchFeed` hits Zernio's own-published-posts endpoint, not a real external timeline pull.

**Every Pro/free gate found**:
- `createConnectSession`'s count-cap check (the *only* real enforcement — a connection-count cap, not a platform identity allowlist).
- `recomputeIsPro` derives `User.isPro` from "≥1 active add-on," used for other coarse gates elsewhere, not platform-specific here.
- `getAvailablePlatformDefinitions(isPro)`/`getAvailablePlatforms(isPro)` both accept `isPro` but **perform no filtering on it at all**.

## Gotchas

- **Confirmed fixed**: the hardcoded 8-platform free-tier whitelist that used to silently drop posts from the other 10 platforms is gone (`const filteredItems: any[] = items;`, with the removed-bug comment left in place). No other platform-identity allowlist exists in this scope.
- **`isProOnly` is dead/unset metadata** — `socialService.ts` reads `def.isProOnly`, but no `SocialPlatformDefinition` anywhere ever sets that field, and `getAvailablePlatformDefinitions` ignores its own `isPro` param. No platform is gated as Pro-only at the connect-UI level today — either intentional (matches the registry's "universally accessible" doc comment) or a half-finished tier feature.
- **Dead OAuth classes**: `InstagramOAuth` and `WhatsAppOAuth` are fully defined, never referenced anywhere. `WhatsAppOAuth` additionally has an apparent copy-paste bug — its API base and authorize URL both point at `graph.instagram.com`/`api.instagram.com`, not any WhatsApp/Facebook endpoint. Harmless only because the code is unreachable.
- **14 of 18 registry platforms have no direct-OAuth fallback** (only facebook/linkedin/twitter/youtube do) — connectable only if Zernio itself is up and supports them; if Zernio fails for one, `createConnectSession` throws with no fallback, even though the platform still shows in the UI's list.
- `fetchFollowerStats` and the Ads API section in `zernioAdapter.ts` are explicitly flagged as unconfirmed against Zernio's real API (docs page 404'd, not re-verified).
- `getAggregatedComments` relies on an unconfirmed webhook-payload assumption (`metadata.post_id` == Zernio's unified post id) — degrades quietly per its own comment, not a hard failure.
- `normalizePlatformId` only has alias handling for 10 of 18 platforms — harmless today since the other 8's ids are already canonical, but a future alias variant for them would silently fail to normalize.

## Open questions

- Is the complete lack of Pro-gated platforms intentional, or an unfinished tier feature?
- Should `InstagramOAuth`/`WhatsAppOAuth` be wired into the fallback chain, or are they intentionally abandoned (in which case `whatsappAuth.ts`'s wrong base URL should be fixed or the file deleted, since dead-but-wrong code is a maintenance trap)?
- For the 14 Zernio-only platforms, does the client surface a clear error when Zernio can't support connecting one, or does `createConnectSession` just throw generically?
