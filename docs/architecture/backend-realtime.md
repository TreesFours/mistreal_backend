# Realtime services (call, live-AI, live cam, watch signaling, queue, webhooks)

## Purpose

**callSignalingService.ts** — Socket.IO signaling for 1:1 calls over `/call`. Server never touches media, only ringing/active bookkeeping + WebRTC offer/answer/ICE relay. Every invite races an FCM push alongside the direct socket emit, since the callee might not have a live connection.

**liveAiRelayService.ts** — per-socket bridge between a client (`/live-ai`) and Google's Gemini Live BidiGenerateContent WebSocket, for real-time voice+video conversation. Exists so `GEMINI_API_KEY` stays server-side and the existing abuse-rate-limiter applies — a direct Firebase-AI-Logic client approach was tried and reverted due to a Kotlin-compiler version conflict.

**liveCamService.ts** — not a relay at all; a static in-memory directory of public live-camera stream URLs, filterable by query/protocol/type.

**watchSignalingService.ts** — Socket.IO signaling for Watch Hub screencast (`/watch`), host/N-viewer asymmetry. Session bookkeeping partly persisted to a `WatchSession` DB row (for Market/Meetup "live now" discovery); live signaling state itself is in-memory and ephemeral by design.

**queueService.ts** — a BullMQ queue+worker (Redis-backed) meant to process deferred/scheduled social actions. **Never actually wired in — see Gotchas.**

**webhookService.ts** — inbound webhooks from Zernio: DMs, comments, reactions, reviews, leads, post status, account connect/disconnect, calls (via Zernio's own relay, not WebRTC), WhatsApp events, verification events. Not payment-related. Persists to `SocialEvent`/`DelayedAction`, updates unread metadata, pushes FCM, can trigger Ghost Responder AI auto-reply.

## The three-way Socket.IO duplication — confirmed, matches the Android client

Call/live-AI/watch signaling are **independently implemented, not a shared base class**, but call and watch share a near-identical hand-copied pattern (explicitly cross-referenced in each other's comments): own namespace, a module-level in-memory `Map` for device/session → socket-id lookup, and an identical `relay(event) => (payload) => {...}` closure that checks the target socket is actually a room member before forwarding — a security fix explicitly noted as "ported from watch to call, baked in from the start." Live-AI is structurally different (a 1:1 proxy to an external service, not client↔client), so it has no room/membership concept. **This confirms the backend has the same three-way duplication already observed on the Android client side** (`CallRepository`/`LiveAiRepository`/`WatchRepository`).

## Data flow

**Call**: register deviceId↔socket → `call:invite` → create call, ringing state → direct socket emit or FCM fallback → `call:accept` → active state → offer/answer/ICE relayed only to room members → hangup/disconnect → `endCall` emits `call:ended` to the room.

**Live-AI**: `session:start` → rate-limit check → open one dedicated Google WS per client socket → forward `setup` → client streams `audio:chunk`/`video:frame` → forwarded to Google as `realtimeInput` → Google's audio/turn-complete events re-emitted to the client → ends via explicit `session:end`, disconnect, or Google WS close/error.

**Watch**: `host:start` → creates `WatchSession` DB row (`live`) → `viewer:join` validates session live + host connected → `viewer:joined` to host → offer/answer/ICE relayed with room check → `host:stop`/disconnect → `endSession` marks the DB row `ended`.

## Gotchas

- **`queueService.ts` is dead code — confirmed never imported anywhere.** Its module-level code (creates the BullMQ queue, starts the worker, registers SIGTERM/SIGINT handlers) never runs in the deployed app. The actual shipped "delayed action" feature (webhookService's Ghost Responder auto-reply scheduling) uses a plain `DelayedAction` Sequelize row with an `executeAt` timestamp instead — a separate mechanism. `socialActionQueue` looks like parallel, unused infrastructure.
- **Two live webhook receivers doing the same job**: `POST /api/webhook/zernio` (webhookRoutes.ts) and `POST /api/social/webhook` (socialRoutes.ts) both verify a signature and call the same `WebhookService.handleEvent`. **They behave differently on the same edge case**: webhookRoutes.ts always enforces the signature check; socialRoutes.ts skips it entirely (treats the payload as valid) if `ZERNIO_WEBHOOK_SECRET` is unset. Needs confirming which URL is actually registered with Zernio — the other is either dead or an inconsistent second attack surface.
- **In-memory signaling state has no multi-instance story.** `deviceIdToSocketId`, `activeCalls`, `sessionIdToHostSocketId` are plain module-level `Map`s with no Redis adapter for Socket.IO found in this scope. If this backend ever runs more than one instance, a caller/callee or host/viewer landing on different instances could never signal each other at all — not degraded, completely broken. Unlike the rate-limiter's explicitly-acknowledged in-memory tradeoff, this risk carries no equivalent comment anywhere in these files.
- **`GEMINI_LIVE_MODEL`'s default is an explicit guess** (`models/gemini-2.0-flash-exp`), flagged in its own comment as unconfirmed against docs for this specific non-Firebase endpoint. `GOOGLE_LIVE_WS_URL` is hardcoded with no env override.
- **`liveCamService.ts`'s stream URLs look like placeholders, not verified live streams** — a private-LAN RTSP address and generic `openwebcam.org`-style URLs, nothing indicating they're confirmed working.

## Open questions

- Is `queueService.ts` genuinely dead, or invoked by a separate deployment entrypoint not visible under `backend/src` (worth checking `package.json` scripts/Dockerfile for a second entry point)?
- Which webhook endpoint is Zernio actually configured to call?
- Is there a Redis/sticky-session story for Socket.IO anywhere in the real deployment that would mitigate the multi-instance risk? Not found in these files, but a full `index.ts` Socket.IO config review was out of this pass's scope.
- Where does `DelayedAction` actually get drained/executed? Outside this scope, but directly explains why the BullMQ path looks abandoned.
