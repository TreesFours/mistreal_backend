# models/ — 31 files, 36 Sequelize model classes

## Purpose

Every persisted table: identity (User), BYOK provider configs, social/commerce (Business/BusinessItem/Advert/Ad/AdEvent/CommunityPost/Post/SocialEvent/SocialToken), safety (EmergencyAlert/Contact/AlertResponse, ComfortMeetConfirmation), meetups/reviews (MeetupProposal/Confirmation + 3 ReviewThread models), misc feed/cache (Game, CachedYoutubeVideo, PinnedIntel, MarketAlert, NeedPost/UserSkill, WatchSession, EmailMessage).

**No model anywhere defines a Sequelize association** (`belongsTo`/`hasMany`/etc. — zero hits across the whole backend). Every relationship is a plain manually-joined FK column; there is no associations map, only comments and query code.

## Data flow

**Migration pattern**: no raw migration files exist anywhere. Schema evolution is 100% `sync({alter:true})`, looped per-model in `index.ts` (each individually try/caught so one model's failure doesn't abort the rest) — deliberately changed from one global sync specifically to dodge Render Postgres's shared-memory lock-slot ceiling. **Registration is import-driven and load-bearing**: `sequelize.models` only gets populated when a model's file is `import`ed somewhere reachable from `index.ts` — many imports there are annotated "imported for Sequelize registration only." Deleting one of these "unused-looking" imports would silently stop that table's schema from ever being altered on deploy. The barrel `models/index.ts` is nearly vestigial (exports only `SocialToken`, imported by nothing).

One genuine hand-written raw-SQL migration exists outside the sync loop: a one-time idempotent `ALTER TABLE "Games" ALTER COLUMN "sourceType" TYPE VARCHAR`, run because Postgres can't `ALTER TYPE ... ADD VALUE` inside Sequelize's transaction — the reason `Game.sourceType` is a plain STRING instead of a native ENUM.

**No destructive-migration risk comparable to Android Room's `fallbackToDestructiveMigration()`** — `alter:true` is additive, not DB-recreating. The quieter real risk: a failed per-model `alter` is caught and logged, leaving that one table silently out of sync with its model definition in production with no visible alert beyond a console.error.

**Ownership key**: User (keyed by `deviceId`) is the hub nearly everything else keys off directly or via a renamed FK (`ownerDeviceId`/`authorDeviceId`/`proposerDeviceId`/etc.).

## Gotchas

- **No model is fully dead** — all 36 classes have at least one real route/service doing CRUD on them, including the lowest-reference-count ones checked individually.
- **Confirmed dead/write-only columns**: `User.socialDrafts`, `User.lastSocialSync` — zero references anywhere outside the model file, no explaining comment. `User.messageCount`/`User.lastResetDate` — a matched pair superseded by the actual (separate, in-memory) chat rate limiter, never touched by it. `EmergencyAlert.escalateAt` — write-only, confirmed legacy from a removed escalation sweep per the model's own comment. `User.emergencyContacts` — explicitly documented dead in two separate files, superseded by the real `EmergencyContact` table.
- **Ownership-key inconsistency, with one real exception worth noting**: `PinnedIntel` is the lone model keyed by `firebaseUid` instead of `deviceId` — arguably the *more* correct choice given `deviceId` is nullable and gets released on account handoff (every other "owned" table would silently orphan on that handoff; this one wouldn't). `MarketAlert` is the only model carrying both keys side by side, hedging rather than picking.
- **No PK-type convention** — most models use implicit auto-increment INTEGER; four explicitly use UUID strings; `Business` uses a caller-chosen STRING; `WatchSession` uses a random STRING token; `CachedYoutubeVideo` uses YouTube's own videoId. Each individually reasonable, but no overall rule — anyone jumping models has to check each time.
- **Price stored as STRING, not DECIMAL**, on both `Advert` and `BusinessItem** — documented twice as a deliberate "let the client format currency" choice, not an oversight, but means no server-side numeric validation/sorting on price is possible today.
- **Missing indexes on confirmed hot paths, zero coverage on all four**: `nearby-sos`'s `EmergencyAlert.findAll({status, nextCommunityBroadcastAt})` query (full table scan, then an N+1 `EmergencyAlertResponse.count()` per candidate, then in-process Haversine — no geo index at all); `sweepSilentMeetups`'s hourly `MeetupProposal.findAll({status, scheduledAt})`; the 60-second `DelayedAction.findAll({status, executeAt})` sweep that runs every minute forever; `MarketAlert`'s 15-min `active`/`symbol` scan. None are a real problem at current table sizes, but all four are exactly the "becomes a full scan at scale" pattern worth proactive indexing before it's reactively slow in production.
- **`Ad`/`Advert`/`BusinessItem` naming is confusing on first read** — three similarly-shaped "business sells/promotes something" models with different scopes; already pre-empted by a disambiguating doc comment on `Advert.ts` itself.

## Open questions

- Is `PinnedIntel`'s firebaseUid keying deliberate (pins should survive a device handoff), or an accident of whoever wrote it reaching for a different identifier? Worth a direct answer given it's the only such model in 31 files.
- Safe to drop the five confirmed-dead/write-only columns (`User.socialDrafts`, `lastSocialSync`, `messageCount`, `lastResetDate`, `EmergencyAlert.escalateAt`)? Confirmed dead by grep, but dropping a column should get an explicit yes rather than being done speculatively.
- Worth adding a `(status, scheduledAt/executeAt/nextCommunityBroadcastAt)` index proactively on `EmergencyAlert`/`MeetupProposal`/`DelayedAction` before the next scale conversation, rather than after it's already slow?
- `SocialToken.platform` is the only other native ENUM column left in the whole models layer — is it a candidate for the same "can't ALTER TYPE ADD VALUE" failure mode the `Games.sourceType` migration already worked around, if a new platform is ever added?
