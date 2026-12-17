# index.ts — bootstrap, inline routes, background workers

## Purpose

The Express/Socket.IO bootstrap entrypoint: builds `app`/`httpServer`/`io`, wires global middleware, mounts every extracted router (`routes/*.ts`), defines a large residual set of routes that were never extracted, starts every recurring background worker, and does DB init + `listen()`.

No fully rigorous rule governs inline-vs-extracted, but the visible pattern: multi-endpoint features with real internal complexity (social, webhooks, business, adverts, cameras, ad campaigns, meetups, reviews, cloud storage, needs, self-promo ads, markets, games, emergency, user settings, live cams, email/email-account) got their own `routes/` file and are mounted at lines 351–372. What's left inline is either single/few-route features that never "earned" a file (novels search, intel pin/unpin, celestial vectors, bank channels, disasters, discovery, config) or things tightly coupled to bootstrap itself (chat — the single biggest route in the file — weather, payments). The code admits this isn't fully deliberate: line 513's comment flags the inline `/api/social/sync` as acknowledged tech debt ("ideally move to socialRoutes").

## Bootstrap sequence

1. `dotenv.config()` (97)
2. Create `app`, `httpServer`, Socket.IO `io` with `cors: {origin:'*'}` (99–105)
3. Register 3 Socket.IO namespace handlers: watch signaling, call signaling, live-AI relay (106–110)
4. `multer` memory storage, 15MB limit (113–116)
5. Seed helpers + `initDb` defined but not yet called (122–334)
6. Global middleware in order: `helmet()`, `cors()`, `morgan('dev')`, `express.json({limit:'100mb', verify: capture rawBody})`, `express.urlencoded({limit:'100mb'})` (337–346)
7. Every extracted router mounted (351–372), then static `/games-static`
8. Inline routes registered (375–937) — see below
9. **Background workers start executing at module-eval time** (945–1094) — notably `refreshGlobalIntel()` fires unawaited at line 947 **before `initDb()` is even called** (that's at line 1135)
10. 404 catch-all (1097–1099), global error handler (1110–1119), `unhandledRejection`/`uncaughtException` handlers that log-and-continue, never exit (1127–1132)
11. **Boot**: `initDb()` (1135) → inside: IPv4-first DNS → `sequelize.authenticate()` → one-time idempotent raw-SQL fix for `Games.sourceType`'s enum type → **per-model `sync({alter:true})` in a loop**, not one global sync (specifically to avoid Render Postgres's "out of shared memory" lock-slot ceiling) → seed games/cloud-gaming/Play-Store catalogs
12. After `initDb()` resolves: `refreshGlobalIntel()` again (second call, 1139), `refreshCuratedVideos()` fire-and-forget, conditional Zernio webhook registration, then `listen()`
13. `.catch()` fallback: if `initDb()` itself rejects, still `listen()` in "Emergency Mode" — the server starts even on total DB failure

## Inline routes (not in `routes/`)

- **Health**: `GET /`, `GET /health`, `GET /api/health` (376–377 are exact duplicate health checks)
- **Media/Watch**: `GET /media/:id` (ephemeral AI media), `GET /watch/:sessionId` (WebRTC viewer page, CSP stripped for this route only), `GET /api/watch/sessions`
- **AI Chat**: `POST /api/chat` — the most complex route in the file: multipart upload handling, `getOrCreateUserInternal`, `hasAddon`/`checkChatRateLimit`, media extraction, → `getAiResponse`. `GET /api/models` — static catalog.
- **Library**: `GET /api/novels/search`, `GET /api/novels/read-url`
- **Legacy social**: `GET /api/social/sync` (514) — explicitly commented legacy/backward-compat; potential collision with the real `socialRoutes` router mounted at the same base path (see Open Questions)
- **Weather/Celestial**: `GET /api/weather` (30-min per-user cache), `GET /api/celestial/vectors` (lazily `require()`'d astroService)
- **Intelligence/News**: `GET /api/news`, `POST /api/intel/pin`/`unpin`, `GET /api/intel/location-photo` (fails soft, always 200)
- **YouTube**: `GET /api/feed/youtube` — cached only, never a live per-request search
- **Discovery**: `GET /api/discovery/nearby` — merges OSM POIs with app-registered businesses
- **User location**: `POST /api/user/location` — triggers immediate weather refresh
- **Payments**: `POST /api/payment/verify` (Play Store — history: used to verify but grant nothing, now fixed), `GET /api/payment/my-addons`, Stripe checkout/portal/webhook/result-page
- **Config**: `GET /api/config`
- **Disasters**: `GET /api/disasters/active` — thin wrapper so the map doesn't need the full intel feed
- **Banks**: `GET /api/banks/channels` — lazily `require()`'d

## Background workers

All registered synchronously at module load, not inside a function:

| Worker | Interval | Calls | DATABASE_URL-guarded? |
|---|---|---|---|
| Global intel refresh | immediate + every 4h | `refreshGlobalIntel()` | **No** |
| Proactive weather | every 30 min | `refreshProactiveWeather()` | **No** |
| Sports refresh | every 10 min | `refreshSports()` | **No** |
| Market alerts | every 15 min | `checkMarketAlerts()` | **No** |
| YouTube cache refresh | every 8h | `refreshCuratedVideos()` | — |
| Delayed social actions | every 60s | `DelayedAction` sweep → `sendSocialAction` | Yes |
| Silent meetup sweep | hourly | `sweepSilentMeetups()` | Yes |
| Monthly operator report | checked hourly, fires once/month | aggregate counts → `sendMonthlyReportEmail` | Yes |

The 4h global-intel cadence (down from hourly) is a fix already made this session for NewsAPI's 100/day free-tier cap — hourly meant ~168 calls/day, silently 429ing.

## Gotchas

1. **`GET /api/social/sync` (inline, 514) vs. mounted `socialRoutes`** — registered after the router mount; if `routes/socialRoutes.ts` also defines `/sync`, Express matches that first and this is dead code. Needs a direct check of that file.
2. **`/health` and `/api/health` are exact duplicates** — probably intentional (uptime monitor vs. API convention) but unconfirmed.
3. **`refreshGlobalIntel()` runs twice at boot, and the first call races ahead of DB init** — line 947 fires before `initDb()` is even invoked at line 1135. If the service touches Sequelize models, this could hit tables that haven't been created/altered yet on a fresh deploy.
4. **Inconsistent DATABASE_URL guarding** — delayed-action/silent-meetup/monthly-report workers guard with `if (!DATABASE_URL) return`, but global-intel/weather/sports/market-alerts do not, despite market alerts almost certainly needing the `MarketAlert` model.
5. **Hardcoded fallbacks worth an env var**: Android package name fallback at payment-verify; Socket.IO CORS `origin:'*'` (separate, equally-open `cors()` middleware also exists); a real mismatch between multer's 15MB upload limit and the 100MB JSON/urlencoded body limit (worth confirming something actually needs base64 payloads that large).
6. **`getCompassDirection` (939–943) looks like dead code** — defined, not exported, no call site found in this file.
7. **Silent empty catch block**: the delayed-action sweep's catch (line 1018) swallows errors with zero logging — unique among every other catch in this file.
8. **Deliberate naming avoidance (not a bug)**: `/api/ad-campaigns` instead of `/api/ads`, explicitly to avoid colliding with the separate self-promotion `adRoutes` already mounted at `/api/ads`.
9. **CSP fully removed** for `GET /watch/:sessionId` to let the inline WebRTC script run — scoped to one route, documented, but a real security exception worth tracking.
10. **Two inline `require()` calls** (bankChannelRegistry, astroService's `getJplObserverData`) break the file's otherwise all-ES-import style — possibly deliberate (avoiding a circular import) but inconsistent.
11. **Already-fixed historical bugs, documented inline for institutional memory**: a business-discovery route used to reference non-existent `website`/`phone`/`email` model fields; `/api/payment/verify` used to verify Play purchases and grant nothing; a Postgres enum-to-varchar migration fix; the per-model sync loop working around a real Render lock-slot ceiling.

## Open questions

- Does `routes/socialRoutes.ts` define its own `GET /sync`? Determines whether the inline one is dead code.
- Is the double `refreshGlobalIntel()` boot call (947 + 1139) intentional or accidental duplication?
- Do the four unguarded workers actually need `DATABASE_URL` to function, or do they already no-op gracefully without a DB connection?
- Is `getCompassDirection` truly unused, or orphaned from a refactor?
- Is the 100MB body limit load-bearing (some real payload exceeds 15MB) or an oversized leftover default?
