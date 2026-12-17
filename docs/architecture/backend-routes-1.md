# Routes group 1: business, market, ads, ad-campaigns, adverts, meetups

## Purpose

**businessRoutes.ts** (`/api/business`) — the server-side business listing mirror: owner photo/logo, inventory items, registration (ownership-locked upsert), cross-device ranked search, detail with trust stats, a "can-share" gate.

**marketRoutes.ts** (`/api/markets`) — financial ticker/watchlist, candles, symbol search, Pro-gated price alerts. Unrelated to business/meetups.

**adRoutes.ts** (`/api/ads`) — in-feed promoted ad serving (round-robin due-check, impression/click tracking). Also the home of the shared `persistToStorage`/`persistToFirebase` helpers that businessRoutes/advertRoutes/meetupRoutes all import.

**adsRoutes.ts** (`/api/ad-campaigns` — deliberately not `/api/ads`, confirmed intentional naming-collision avoidance, not an oversight) — external Zernio social ad-campaign management (connect, create/update/delete campaigns, analytics). Explicitly documented as possibly non-functional until Zernio's own Ads add-on is externally enabled.

**advertRoutes.ts** (`/api/adverts`) — marketplace classifieds: post/browse/filter sellable listings, status transitions, a holiday-gated "flash" placement using live weather-derived country + `isWithinHolidayWindow`.

**meetupRoutes.ts** (`/api/meetups`) — the full in-person meetup lifecycle for `business` (buyer↔business) and `comfort` (two individuals, safety-focused) meetups. Also defines `sweepSilentMeetups`, the background job escalating an unconfirmed meetup into a Guardian/emergency alert.

**Confirmed**: all three "ad" systems are genuinely distinct, correctly separated, not an accidental overlap.

## Meetup lifecycle, step by step

1. **Propose** — creates `MeetupProposal` (`proposed`), a device-bound HMAC `transactionToken` (same pattern as emergencyRoutes.ts's response token). If a platform contact is given, sends a DM with a no-login respond link.
2. **Respond** — public, unauthenticated HTML page; the opaque token is the only auth (deliberate — sequential ids would let anyone enumerate someone else's meeting location).
3. **Confirm** — either participant or the business owner files a `MeetupConfirmation` (unique per meetup+device). Sets `completed` if previously `accepted`.
4. **Comfort-ping** (comfort type only) — each side's ping lands in an in-memory map (not persisted, deliberately). On each ping, checks if the *other* party's last ping is both fresh (≤90s) and close (≤150m); if so, creates a `ComfortMeetConfirmation` and marks `completed`. This is the real cross-check the business-type flow lacks (that one is pure self-report).

## Silent-meetup sweep (`sweepSilentMeetups`, hourly)

Coarse filter (scheduled ≥1 day ago) → per-user precise check against their own configured `silentMeetupWindowDays` (default 4) → checks **both** confirmation tables (a documented fix — comfort meetups were previously misread as silent since they never generate `MeetupConfirmation` rows) → dedupes via string-matching the alert's `distressSignature` (fragile — see Gotchas) → skips if zero confirmed emergency contacts exist → creates an `EmergencyAlert` with `triggerType: 'meetup_panic'` → calls the **same** `notifyConfirmedContacts` the manual SOS route uses. **Confirmed still correctly wired end-to-end**, including surfacing through `nearby-sos` generically.

## Gotchas

- **Real ownership-check gap: `adsRoutes.ts`'s `PUT`/`DELETE /campaigns/:id` and `GET /campaigns/:id/analytics` have no auth check at all** — no deviceId/businessId verification, unlike every sibling route in the same file. Anyone who knows (or guesses) a Zernio campaign id can update, delete, or read analytics for it via this backend.
- **Real ownership-check gap: `marketRoutes.ts`'s `DELETE /alerts/:id` and `POST /alerts/:id/acknowledge` have no ownership check** — any caller who knows an alert id can delete or acknowledge someone else's price alert.
- **`sweepSilentMeetups`'s dedup is a substring LIKE match, not an exact id match** — `%meetup #<id>%` means meetup #1's dedup pattern can also match a stored signature for meetup #12 or #100 (since "12"/"100" both contain "1" as a prefix match against the LIKE pattern), a real false-positive risk that could suppress a legitimate alert. A dedicated `meetupId` FK on `EmergencyAlert` would remove the ambiguity.
- **`escalateAt` is still computed and stored on every meetup_panic alert, but nothing reads it** — the escalation sweep that used to consume it was removed elsewhere (replaced by live `nearby-sos` tiers); this field is now dead data, not dead code.
- **Hardcoded fallback secrets/URLs**: `'INSECURE_FALLBACK_SET_BYOK_ENCRYPTION_KEY'` as the meetup HMAC key fallback if the real env var is missing — self-documenting, but a real risk if ever actually triggered in production (transaction tokens become forgeable). Two files hardcode the production `APP_URL` as a fallback.
- Minor: `businessRoutes.ts`'s delete-item route reads `deviceId` from query while the create route reads it from body — inconsistent shape, not a security gap (ownership check is still correct).
- `marketRoutes.ts` explicitly documents that commodity quotes (gold/silver/oil) likely return nothing on Twelve Data's free tier — a known plan-tier limitation, not a bug.

## Open questions

- Are the `adsRoutes.ts`/`marketRoutes.ts` missing-ownership-check routes intentional (assumed low-stakes, or gated elsewhere not visible here) or genuine oversights? Nothing else in the route layer omits this check this consistently.
- Is the `sweepSilentMeetups` substring-collision dedup risk accepted at current scale, or worth a follow-up fix (dedicated `meetupId` column)?
- Is populating `escalateAt` on new alerts intentional forward-compatibility, or inert leftover that should be dropped from the create call?
