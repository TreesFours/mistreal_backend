# middleware + utils + types

## Purpose

Cross-cutting plumbing: identity verification (`authMiddleware.ts`, despite the name it lives in `utils/` not `middleware/`), request-body schema validation (`middleware/validationMiddleware.ts` — the only file actually in that directory), two independent in-memory abuse-rate-limiters, a shared device/user resolution helper, at-rest secret encryption, structured logging, email/SMS/push senders, and narrow one-off helpers. `types/` contributes exactly one ambient module declaration (`pdfkit.d.ts`) — no shared request/response DTOs exist anywhere. Nothing here is wired as blanket global middleware except the 404 and global error handlers in `index.ts`; auth/validation/rate-limiting are all opted into per route.

## The auth-middleware question, resolved

`authenticateUser` (hard-fail) / `optionalAuthenticateUser` (soft-fail) check strictly a Firebase ID token via `admin.auth().verifyIdToken()` — zero knowledge of `deviceId` themselves. Any deviceId fallback happens entirely downstream in each route's own resolver.

**Where it's actually wired, exhaustively**: only `userRoutes.ts` (`authenticateUser` on `/settings` GET+POST only) and `socialRoutes.ts` (`optionalAuthenticateUser` on read/connection-bootstrap endpoints; hard `authenticateUser` on content-mutating/identity-acting endpoints — post/comment/upload). **No other route file in the entire tree imports this middleware** — confirmed by grep across all ~16 other route files.

**The discoverable rule, stated explicitly in two separate code comments**: auth is reserved for endpoints that act as, or persist config tied to, a verified Firebase identity. `aiProviderRoutes.ts`'s own comment states BYOK uses device-first resolution "so device-anonymous users without a Firebase login can still use BYOK — deliberately not folded into userRoutes.ts's firebase-only /settings." `userRoutes.ts`'s comment on `/fcm-token` explains it's deviceId-keyed "since a user doesn't need to be Firebase-signed-in to receive a call," and deliberately avoids `getOrCreateUserInternal` because that helper's firebaseUid-driven deviceId-reassignment could let someone who knows a victim's firebaseUid hijack their deviceId through that endpoint specifically. **This confirms deviceId-only trust across the rest of the app is a deliberate, reasoned, anonymous-usability tradeoff — not an oversight.**

**A residual gap not previously documented**: even the "hard" `authenticateUser` routes in `socialRoutes.ts` don't fully close impersonation. `getResolvedUser` looks up by `firebaseUid` first but **falls back to a client-supplied `deviceId` from the body/query if no row exists yet for that firebaseUid** — the same deviceId the client fully controls. A caller with any valid Firebase token but no existing row for their own uid can still get resolved to a victim's account by supplying the victim's deviceId. `authenticateUser` here proves "a real Firebase account made this call," not "the resolved target account belongs to that caller."

## Gotchas

- **Validation coverage is narrow and inconsistent** — only 4 files import `validationMiddleware.ts` at all (`index.ts`'s `/api/chat`, `aiProviderRoutes.ts`, `socialRoutes.ts`'s `/action` only, `userRoutes.ts`'s `/settings` only). 16 other route files — including `emergencyRoutes.ts` (safety-critical) and `emailAccountRoutes.ts`/`cloudStorageRoutes.ts` (real third-party credentials) — do zero schema validation, relying on ad-hoc per-handler checks. Compounds the auth gaps already found in exactly those files.
- **Two separate rate limiters reinvent the same pattern independently** (`chatRateLimiter.ts`, `domainRateLimiter.ts`) — neither imports the other, no shared base, both plain functions called manually at specific call sites, not Express middleware. No rate limiting at all on the ~16 route files outside chat/domain-AI.
- **Logger's secret-scrubber is bypassed entirely at `error` level** (by design, "to preserve debugging metadata"), and even at non-error levels only scrubs when the message itself is an object — a string with an interpolated secret, or an object passed as a second arg (e.g. `logger.error('Firebase Auth Error:', error)`), is never scrubbed. No current call site actually leaks one of the five sensitive keys this way, but the mechanism offers no protection against someone adding one later — a dormant foot-gun.
- **`mailer.ts` uses raw `console.log/error` throughout** instead of the shared Winston logger — email-flow logs bypass the scrubber and structured formatting entirely.
- **At least 3 different user-resolution code paths exist**: `getOrCreateUserInternal` (shared helper), `userRoutes.ts`'s own `getResolvedUser` (deliberately avoiding the shared helper for the security reason above), and `socialRoutes.ts`'s own separate `getResolvedUser`/`findOrCreate` — each with slightly different fallback semantics.
- `mediaStore.ts` hardcodes the production `APP_URL` fallback, consistent with the pattern already flagged in backend-routes-1.md.
- `types/` is nearly empty — no shared DTOs anywhere, consistent with (and probably a cause of) body-shape drift already observed across route files (e.g. `deviceId` from query vs. body).

## Open questions

- Is the `socialRoutes.ts` deviceId-fallback-despite-`authenticateUser` gap a known/accepted residual risk, or worth tightening?
- Why do `userRoutes.ts /settings` and social posting actions warrant real Firebase identity while BYOK key storage (arguably higher-value, live billing credentials) does not? Worth confirming this tradeoff is still intentional now that BYOK is mid-build (current branch `phase-2-ai-byok`).
- Any plan to consolidate the two rate limiters, or move either to real `app.use()` middleware, especially before any multi-instance deployment (both explicitly note their in-memory-per-instance limitation)?
