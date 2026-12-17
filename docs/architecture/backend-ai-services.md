# AI services (aiService.ts, ai/ provider adapters, astroService.ts)

## Purpose

**Chat/provider routing**: `getAiResponse()` (`aiService.ts:776-1147`) is the single entry point for every chat-shaped AI request (ordinary chat, webhook auto-reply, Architecture Render's clarify step). Per request it decides: the user's own BYOK provider (OpenAI/OpenAI-compatible/Anthropic/Gemini, encrypted-key-based), the app's own Gemini key (curated, ranked models), or OpenRouter (app's own key, broad hosted catalog). Builds a persona/audience system prompt, injects file-gen/image-gen capability tags, has cross-provider emergency failover (Gemini↔OpenRouter) so one app-key backend's outage doesn't dead-end chat.

**Image/video generation** — branches inside the *same* `getAiResponse()` function, not a separate entry point: Pollinations (free FLUX.1), Hugging Face (free FLUX.1-schnell image / ModelScope video, cold-start retry), Imagen 3 (Pro), Veo 3.1 (Pro, async poll), Gemini image-edit ("nano banana," free for everyone), BYOK video via a generic REST adapter. Every free-tier generation path has a free-engine fallback rather than an outright block — **except one, see Gotchas**.

**Architecture Render domain flow** — a generic describe→clarify→generate pattern (`DOMAIN_CONFIGS`, currently only `mistreal-architect`). The model asks clarifying questions, emits a `[DOMAIN_UNDERSTANDING]` tag each turn; once the client confirms, the backend renders a real image (editing the user's sketch via Gemini if Pro + a sketch was attached, else Pollinations text-to-image) with a "concept render, not CAD" disclaimer. The hard Pro-only block on this flow was already removed this session — confirmed still correctly removed, see Data Flow.

**astroService's celestial data** — two independent sources: `getDetailedAstroData` (AstronomyAPI — moon phase + visible-planet alt/az, feeds the weather screen) and `getJplObserverData`/`getNearEarthAsteroids`/`getMoonAziAlt` (JPL Horizons' free REST API, raw CSV parsing — feeds the dedicated celestial-vectors/AR sky tool). `getSpaceNews` is unrelated (Spaceflight News API).

## The "provider" dispatch waterfall

1. Exact-match special ids first (video-edit, pollinations, huggingface[-video], Imagen, Veo, Gemini-edit, any `DOMAIN_CONFIGS` key) — generation/domain branches.
2. Otherwise chat. **BYOK is checked before anything else** — if the user has `byokEnabled` + a configured provider/key, the `provider` string is ignored entirely and the request goes to that adapter, **with no fallback to app keys on failure** (deliberate — different trust/billing boundary).
3. No BYOK → `isGoogleModel` decides Gemini-app-key vs. OpenRouter-app-key, each with its own candidate list and cross-provider emergency bridge.

## ai/ adapters

| File | Talks to | Notes |
|---|---|---|
| `geminiProvider.ts` | Google Generative Language API | Used by both app-key chat and BYOK Gemini; always attaches `google_search_retrieval`; sends real image/audio bytes inline |
| `openAiCompatibleProvider.ts` | OpenAI (or any BYOK `baseUrl`) | Real vision support (image content-array) — **see Gotcha #2 on a stale contradicting comment**; audio attachments silently dropped |
| `anthropicProvider.ts` | Anthropic | Real vision support (base64 image blocks); always attaches native web-search tool; audio silently dropped |
| `openRouterProvider.ts` | OpenRouter | App-key only, never BYOK; always attaches the `web` plugin |
| `imageGenProvider.ts` / `videoEditProvider.ts` | User-supplied `baseUrl` | Generic unverified REST convention for BYOK media providers |
| `voiceCloneProvider.ts` | ElevenLabs (or BYOK `baseUrl`) | Unverified against live docs |

## Every Pro/free gate found

| # | Location | Behavior on fail |
|---|---|---|
| 1 | Imagen (`IMAGE_GEN_MODEL_ID`) | Silent fallback to Pollinations |
| 2 | Veo (`VIDEO_GEN_MODEL_ID`) | Silent fallback to free HF video (gate was *entirely missing* before a prior fix) |
| 3 | Architecture Render's final image step | Silent fallback to Pollinations (clarify/chat step never gated — the hard block removed this session) |
| 4 | Ordinary Gemini chat | Not a block — selects "pro" vs "flash" model tier |
| 5 | `/api/chat` entry (index.ts) | Lower daily rate-limit cap for non-Pro/non-BYOK, hard-blocked once exceeded |
| 6 | BYOK video-edit | Hard error if the user's own key isn't configured (a BYOK precondition, not a tier gate) |
| 7 | Gemini image-edit ("nano banana") | **None — deliberately free for everyone** |
| 8 | OpenRouter chat | **None at all — see Gotcha #1** |

## Gotchas

- **OpenRouter paid models likely have no Pro gate at all.** The model catalog tags non-free OpenRouter models `isProOnly: true`, but the actual chat dispatch for any model id containing `/` (or literally `'openrouter'`) has **zero `hasAddon` check** — runs straight through on the app's own `OPENROUTER_API_KEY` regardless of tier. This is the exact same failure shape as a previously-fixed bug on the Veo path (explicitly documented there as "a direct/non-UI request could generate unlimited paid video for free") — here it appears unflagged and still live. Worth confirming whether intentional or a real gap.
- **Contradicting comments on whether BYOK OpenAI/Anthropic drop images.** `aiService.ts` states as fact that they silently drop image attachments; both adapter files' own doc comments — and their actual code — say the opposite (real multimodal support exists). Looks like a stale comment left over from before vision support was added. Matters because it may be the (outdated) justification for always using the app's own Gemini key for the Architecture Render vision step rather than the user's BYOK provider.
- **`index.ts`'s `getCompassDirection` is an exact duplicate** of the one already in `astroService.ts`, with zero call sites — dead code, should be deleted.
- **Two generation paths are explicitly flagged "unverified against a live account"**: Gemini image-edit and Veo video-gen. Same for ElevenLabs voice cloning.
- **Hardcoded model ids that will go stale**: `imagen-3.0-generate-002`, `veo-3.1-generate-preview`, `gemini-2.5-flash-image` — no live-discovery fallback for these three (unlike ordinary chat models, which do use live ranking). The OpenRouter free-fallback list is similarly hand-picked and has already gone fully dead once before (deprecated model slugs).
- **Image style descriptors reused for video generation** — `IMAGE_STYLE_DESCRIPTORS` is explicitly an *image* vocabulary, applied to both HF video and Veo prompts too. Not necessarily wrong, but not designed for it.
- **In-memory, single-process rate limiters** (`domainRateLimiter.ts`, `chatRateLimiter.ts`) — explicitly fine at current scale, silently under-enforced if ever scaled horizontally.

## Open questions

- Is the missing OpenRouter Pro gate intentional (maybe OpenRouter's free tier is assumed sufficient) or a real revenue/abuse gap parallel to the already-fixed Veo one?
- Which comment about BYOK image support is current — does this affect whether the Architecture Render vision step could use the user's own BYOK provider instead of always the app's Gemini key?
- Is the BYOK media-provider REST convention (`{prompt,model} in, {imageUrl|imageBase64} out`) actually documented to users anywhere in Settings, or discovered by trial and error?
- Has `getJplObserverData`'s CSV parsing actually been exercised against every body category it claims to support (sun/planet/moon/asteroid/comet), or just the one used during its fix session? The `PHYSICAL DATA` block parsing is explicitly "best-effort... varies by body type."
- ~~Does the Android client still rely on `/api/weather`'s legacy flat `moonPhase`/`planets`/`moonImageUrl` fields~~ **Answered**: yes — `WeatherResponse.moonPhase`/`moonImageUrl` are actively used (wired into the main dashboard's `LocationBanner` this session). Do not retire these fields without updating the client first.
