# Routes group 2: social, emergency, user, review, need, email, email-account

## Purpose

**socialRoutes.ts** (`/api/social`) — Zernio OAuth connect/callback + native YouTube OAuth, platform actions (post/DM/comment), Mistreal's own cross-platform multi-post with aggregated comments, the Zernio webhook receiver, community-feed platform preferences.

**emergencyRoutes.ts** (`/api/emergency`) — the Guardian/SOS system: contact invite/confirm, SOS alert creation + evidence attach, dead-man's-switch escalation tiers, safe-zone anti-coercion resolve, per-user SOS timing/data-collection preferences, tiered-visibility `nearby-sos` community feed, public HMAC-token contact-response page.

**userRoutes.ts** (`/api/user`) — narrow: FCM token registration, basic account settings (name/persona/auto-reply delay/guardian toggle/AI-autosend), promo-code redemption. **Does not** handle location/platforms despite a stale comment in `index.ts` claiming otherwise.

**reviewRoutes.ts** (`/api/reviews`) — peer review between devices: pending-notice state, soft-hide/tombstone-delete, reply thread that force-unhides + opens to public comment after 3 exchanges, mutual-consent third-party invite.

**needRoutes.ts** (`/api/needs`) — lightweight skills marketplace: declare offered skills, post location-tagged need ads, browse/match by distance.

**emailRoutes.ts** (`/api/email`) — compose-and-send only, via the app's own mailer, with local sent-history/contacts. No inbox.

**emailAccountRoutes.ts** (`/api/email-account`) — connect a real IMAP/SMTP account (password encrypted, IMAP-verified before saving), fetch inbox/message, send, one active account per device.

## Data flow highlights

**Guardian/SOS pipeline**: contact invite → public confirm/decline (no login) → alert creation via two converging entry points — manual `POST /alerts`, or `meetupRoutes.ts`'s `sweepSilentMeetups` (dead-man's-switch) — both call the shared `notifyConfirmedContacts`. Three escalation timestamps set at creation (`escalateAt` legacy/dead, `nextCommunityBroadcastAt`, `fullDetailAt`) from `resolveSosTiming(user)`. `GET /nearby-sos` is a live read-time tiered query (de-identified → revealed by elapsed time), not a sweep. `POST /alerts/:id/resolve` requires a live fix within `SAFE_ZONE_RESOLVE_RADIUS_MILES` of the configured safe zone — **the anti-coercion guarantee is client-side only**, the server comment admits it can't tell a live GPS fix from a hand-typed coordinate.

**`GET /api/social/sync` resolved, not a collision**: `socialRoutes.ts` defines no `/sync` route at all — the only handler is the inline `index.ts:514` legacy route (`getSocialSummary`). No shadowing; the "legacy" label is accurate in spirit but there's nothing actually competing for the path.

**Location-writing is scattered across 3 places, none of them `userRoutes.ts`**: `POST /api/user/location` (inline in `index.ts:703`, despite the URL), `GET /api/weather`'s cache-fill side effect, and `emergencyRoutes.ts`'s `disaster-checkin`. `lastKnownCountry` is written in exactly one place: `intelligenceService.ts:790`'s `refreshProactiveWeather()`.

**The "global most-recently-moved-user" heuristic is already fixed** — current code (`intelligenceService.ts:318-375`) uses a two-stage 7-day-active aggregation (most common country, then most common city within it), falling back to single-most-recent-user only on a near-empty DB. The open backlog item describing this as a live bug is stale.

## Gotchas

- **App-wide pattern, most consequential here: almost nothing in `emergencyRoutes.ts` has auth** — contacts CRUD, alert creation/resolve, safe-zone, SOS preferences, disaster-checkin all trust a client-supplied `deviceId` with no `authenticateUser` anywhere in the file. Anyone who knows/guesses a victim's `deviceId` can read their contacts/alerts, add themselves as a contact, or rewrite safe-zone/SOS preferences.
- **`PATCH /safe-zone` has zero server-side anti-coercion check** — by its own comment, relies entirely on the client never exposing a manual-entry field. Combined with the no-auth gap above, an attacker who knows a deviceId could set the safe zone to wherever they want and then satisfy `resolve` on the victim's behalf.
- **Insecure HMAC fallback**: the alert-response token signer falls back to the literal string `'INSECURE_FALLBACK_SET_BYOK_ENCRYPTION_KEY'` if `BYOK_ENCRYPTION_KEY` is unset — same pattern as meetupRoutes.ts, same real risk.
- **Hardcoded promo-code fallback**: `process.env.MASTER_PROMO_CODE || 'MISTREAL2026'` — if the env var is ever unset, the Pro-unlock code becomes a publicly-knowable literal.
- **Stale/misleading comment**: `index.ts:353` claims `/api/user/platforms` lives in `userRoutes.ts` — it doesn't; the real endpoint is `GET /api/social/platforms`.
- **`PATCH /community-preferences`** has no auth middleware at all, unlike its siblings in the same file.
- **Same deviceId-trust pattern repeats** in `needRoutes.ts`, most of `reviewRoutes.ts`, `emailRoutes.ts`, and `emailAccountRoutes.ts` (the last guarding real third-party mail credentials) — confirms this is an app-wide, not file-specific, trust decision.
- Dead/legacy field: `escalateAt` still written on every alert, nothing reads it (escalation sweep that consumed it was removed and replaced by live `nearby-sos` tiers).

## Open questions

- Is the app-wide "trust the deviceId" pattern an accepted architectural decision (as one route's own comment implies) given the safety stakes specifically in `emergencyRoutes.ts`, or worth closing off incrementally there first?
- Should the stale `index.ts:353` comment about `/api/user/platforms` be corrected to stop misleading future reads?
- Can the stale backlog item about the "most-recently-moved-user" heuristic be retired now that `intelligenceService.ts:318-375` already fixes it?
