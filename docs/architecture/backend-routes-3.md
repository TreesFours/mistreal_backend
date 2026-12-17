# Routes group 3: games, live cams, webhook, camera submissions, cloud storage, AI provider BYOK

## Purpose

**gameRoutes.ts** (`/api/games`) — small embedded/linked mini-game catalog (static bundle or external URL → one `playUrl`). Reads public; writes gated by a shared-secret `x-admin-key` header (no admin UI).

**liveCamRoutes.ts** (`/api/live-cams`) — single read-only endpoint over a hardcoded in-memory list of "public" live-cam streams (ISS, Shibuya/Times Square/Venice, one RTSP placeholder). No DB, no auth.

**webhookRoutes.ts** (`/api/webhook`) — inbound Zernio event receiver: HMAC-SHA256 signature check, then fire-and-forget dispatch to `WebhookService.handleEvent`, responds 200 immediately.

**cameraRoutes.ts** (`/api/cameras`) — moderated user-submission live-cam discovery feed (`CameraProfile` model), replacing a prior hardcoded Android-side camera list that had unplayable RTSP URLs. Only `youtube`/`hls` accepted (the only formats the app can render). Submissions sit `pending` until admin approve/decline (same shared-secret pattern as gameRoutes.ts).

**cloudStorageRoutes.ts** (`/api/cloud-storage`) — per-device WebDAV-style cloud storage account management: save (password encrypted), list/activate/delete, one active config per device (enforced in-route, not at the DB layer), browse remote files for the active config.

**aiProviderRoutes.ts** (`/api/ai-provider`) — the full BYOK surface: 3 independent single-slot key stores on `User` (text/chat, video-editing, voice-cloning) plus a separate multi-config store (`AiProviderConfig`) for image/video *generation* providers where a user can save several and switch the active one. Device-first resolution so anonymous (no-login) users can use BYOK. Keys always encrypted, never echoed back.

## Data flow

**Webhook verification**: HMAC-SHA256 over the raw body (captured globally by an `express.json({verify})` hook in `index.ts`), header `x-zernio-signature`, `crypto.timingSafeEqual` compare. **Fail-open-to-reject**: if `ZERNIO_WEBHOOK_SECRET` is unset, every webhook silently 401s forever (logged, not alerted) — no startup assertion. After signature check, the real authorization boundary is resolving the event to a `User` by `zernioProfileId`; no match → log + rollback. Side effects include downloading WhatsApp media from Zernio and republishing it as **public** Firebase Storage objects, FCM pushes, and — gated by a global guardian switch plus a per-contact toggle — scheduling an AI auto-reply via `DelayedAction`.

**BYOK encryption** (`utils/secretCrypto.ts`, shared with `cloudStorageRoutes.ts`'s WebDAV passwords): AES-256-GCM, 12-byte random IV per encryption, key from `BYOK_ENCRYPTION_KEY` (must base64-decode to exactly 32 bytes). Stored as `"<iv>:<authTag>:<ciphertext>"` all base64. `isEncryptionConfigured()` pre-flight-checked before accepting any key, returns `503 BYOK_UNAVAILABLE` instead of crashing. Decryption happens only at point-of-use (voice-clone create/synthesize/delete) and the decrypted key is passed straight to the provider SDK, never persisted or returned.

**Confirmed the full BYOK slot inventory**: text/chat (`openai|anthropic|gemini|openai_compatible`), video-editing (`runway|custom`), voice-cloning (`elevenlabs|custom`, plus the returned `byokVoiceCloneId`), and the separate multi-slot `AiProviderConfig` rows for `image_gen`/`video_gen` with `User.activeImageGenConfigId`/`activeVideoGenConfigId` pointing at the active one per capability (`null` = "Our Recommended" fallback).

## Gotchas

- **`liveCamRoutes.ts` has zero real content** — a hardcoded 5-entry array including a literal LAN RTSP placeholder (`rtsp://192.168.1.1:8554/live`) that cannot resolve for any real client, plus `openwebcam.org`-style URLs that look fabricated. Reads like unfinished/demo code presented as a live endpoint, not a bug per se — worth a build-or-remove decision.
- **Webhook fail-open-to-reject edge case**: missing `ZERNIO_WEBHOOK_SECRET` → every webhook silently 401s forever with only a log line, no health-check surfacing. If the secret is ever rotated out of the environment, Zernio events start silently disappearing.
- **Inbound webhook media is made world-public**: `makePublic()` is called on downloaded WhatsApp attachments, keyed only by a timestamp+ID path — a data-exposure design choice on attacker-influenced content (whatever Zernio relays from the connected platform), not itself a missing-auth bug on the route.
- **Admin auth is a bare, non-constant-time shared-secret compare** (`x-admin-key === process.env.ADMIN_API_KEY`), duplicated verbatim in `gameRoutes.ts` and `cameraRoutes.ts` — no rate-limiting, no audit log. Low risk given both are explicitly "internal tool, no admin UI," but the same secret is reused across two admin surfaces.
- **`cloudStorageRoutes.ts` has no per-device auth at all** — every route trusts a client-supplied `deviceId` with no signature/session proof of ownership. Anyone who learns/guesses another user's `deviceId` can list/activate/delete their cloud storage configs and browse their remote files — consistent with this backend's wider device-ID trust model (see backend-routes-2.md), but a real gap if `deviceId` is ever guessable or logged client-side.
- **Hardcoded production fallback URL**: `gameRoutes.ts` defaults `APP_URL` to the literal `https://mistreal-backend.onrender.com` if unset.
- No dead route code found in any of these six files — every defined endpoint is reachable and mounted.

## Open questions

- Is `liveCamRoutes.ts`/`LiveCamService` wired to real streams anywhere in production, or known placeholder pending a real camera-directory integration? The LAN RTSP entry strongly suggests never exercised against real users.
- Any rate-limiting/IP allowlisting on `POST /api/webhook/zernio` beyond the HMAC check? Not found in these files — if Zernio's source IPs are stable, an allowlist would be reasonable defense-in-depth.
- Is `deviceId` (or the admin key) ever transmitted/logged somewhere that could leak client-side, which would make the `cloudStorageRoutes.ts`/admin-key gaps more than theoretical?
- Has the Zernio webhook pipeline been verified live/tested against real Zernio traffic yet, or is the registration-at-boot fix still effectively unverified end-to-end?
