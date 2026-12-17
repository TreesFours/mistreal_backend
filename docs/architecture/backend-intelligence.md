# Intelligence/News/Weather/Disaster/Holiday/Discovery/LocationPhoto services

## Purpose

**`intelligenceService.ts`** (811 lines, the densest file in this group) — orchestrates `GET /api/news`. Maintains a Postgres `IntelligenceBuffer` table (one row per category, JSONB `items`, capped at 15-30) and assembles them into one flat, ordered array via `getInterleavedFeed`. One 4h cron (`refreshGlobalIntel`) repopulates most buffers; `refreshProactiveWeather` and `refreshSports` run on their own faster intervals.

**`newsService.ts` — confirmed fully dead code.** A 7-line stub whose own header says "Migrated to IntelligenceService.ts." Zero imports/callers anywhere.

**`weatherService.ts`** — backs `GET /api/weather` and a city-name lookup used by the holiday-ad system. Computes a real "time until next rain" from 3-hour forecast slots (fixed this session, was previously a hardcoded 45/20).

**`disasterService.ts`** — keyless USGS earthquakes (M2.5+) + GDACS (volcano/tsunami/cyclone/flood) RSS. Feeds both the live, uncached `/api/disasters/active` map route and the buffered interleaved feed.

**`holidayService.ts`** — backs the `flash_ads` add-on: is "today" within ±7 days of a public holiday, via free Nager.Date API, cached in-process forever.

**`discoveryService.ts`** — "nearby places" for the map's Scan tab. Geoapify Places (3,000 req/day free, key-gated) primary, Nominatim fallback if no key.

**`locationPhotoService.ts`** — best-effort photo for a pinned map location. Google Places Photo (needs Firebase re-hosting to avoid leaking the API key) tried first, Pexels stock-photo fallback second, `null` if neither key is set.

## The "Rolling 15 Flow" interleave, step by step

1. Resolve user by deviceId/firebaseUid.
2. Fetch 8 buffer categories in parallel: `news`, `novels`, `wiki`, `journals`, `astro`, `sports`, `disasters`, `markets`.
3. Fetch up to 15 recent `SocialEvent` rows.
4. Fetch `PinnedIntel`; pinned titles are filtered out of everything else so they don't double-appear.
5. Slice each category (news/astro/socials → 25, or 10 if `fastLoad`; novels/wiki/journals → 5; sports → 15; disasters/markets unlimited).
6. **Horizontal block** (novels+wiki+journals+sports) goes at the top, outside the interleave — these render as horizontal-scroll sections client-side.
7. **The actual interleave** is disasters→news→markets→astro→socials, by index — **not** the "1 News → 1 Novel → 1 Astro → 1 Social" the class comment claims (stale comment; novels aren't in this loop at all).
8. Pinned items prepended on top, `isPinned: true`.

`updateBuffer` (append-and-dedupe-by-title, prune by age, cap 15) vs. `replaceBuffer` (wholesale overwrite, cap 30, used for sports/disasters where the same title's content legitimately changes between refreshes).

## External APIs, keys, and cadence

| Function | API | Key? | Cadence |
|---|---|---|---|
| News (local tier) | Google News RSS | No | Every 4h |
| News (country/world/topic/religion) | NewsAPI.org | Yes | Every 4h, ~42 calls/day (fixed this session, was ~168/day) |
| Astro news | Spaceflight News (via astroService) | No | Every 4h |
| Wiki | Wikipedia REST | No | Every 4h, self-gated to once/day |
| Journals | ArXiv | No | Every 4h |
| Literature | OpenLibrary | No | Every 4h, self-gated to once/day |
| **Sports** | **TheSportsDB** | **Public test key only** | **Two overlapping schedules — see Gotchas** |
| Disasters | USGS + GDACS | No | Every 4h (buffer) + live uncached per map request |
| Weather (proactive) | OpenWeather | Yes | Every 30 min, loops every user with known lat/lon |
| Weather (by city) | OpenWeather, or keyless Open-Meteo fallback | Optional | On-demand |
| Holidays | Nager.Date | No | On-demand, cached forever in-process |
| Nearby places | Geoapify, or keyless Nominatim fallback | Geoapify: yes (3,000/day free) | On-demand per map tap |
| Location photo | Google Places + Pexels | Both optional | On-demand |

## Gotchas

- **TheSportsDB is the next NewsAPI-shaped outage, and likely already the cause of the 403s seen in production logs this session.** It runs on **two overlapping schedules** — a dedicated 10-minute interval *and* inclusion in the 4-hour `refreshGlobalIntel` sweep — against a hardcoded fallback test key (`'123'`), after the *previous* shared test key was already permanently killed by the provider (documented in-line). That's 144+ runs/day × 5 sport categories ≈ 720+ calls/day on a key with no documented quota and no app-side backoff. This directly matches the `Sports fetch warning [Soccer/Basketball/...]: Request failed with status code 403` lines seen in this session's own Render logs.
- **The `markets` buffer category is permanently empty dead weight.** `getInterleavedFeed` reads and interleaves it, but nothing anywhere writes to it — `checkMarketAlerts` (a price-alert checker) is unrelated and doesn't populate this buffer.
- **`getGlobalFeed()` is dead code** — labeled "legacy, kept for compatibility," zero callers anywhere including index.ts.
- **Hardcoded placeholders** (distinct from the fixed precipitation bug): `weatherService`'s no-key fallback path returns a synthetic `temp±1` "forecast" and a hardcoded `22°C`; `intelligenceService` has two hardcoded cold-start fallback articles, deliberately injected only on a genuinely empty buffer (to avoid a previously-fixed bug where any transient fetch failure could wedge the feed on placeholder titles forever).
- **Geoapify has no request budgeting** — called directly per map tap with no server-side caching, structurally the same unguarded-quota shape as NewsAPI before its fix (currently un-triggered, but no guard exists).
- **Two stale doc-comments**: `IntelligenceBuffer`'s model comment lists a `'movies'` category that doesn't exist; `intelligenceService`'s own class comment describes a "1 News → 1 Novel → 1 Astro → 1 Social" rhythm that doesn't match the real 5-way disasters/news/markets/astro/socials interleave.
- **Already-fixed historical bugs, documented inline**: a disaster-item type collision with an unrelated Guardian feature (both used to share `'sos_alert'`, mislabeling every earthquake as a "GUARDIAN BROADCAST"); the news country-personalization bug (one arbitrary most-recently-moved user flipping everyone's country) — now a 7-day majority vote with its own guarded try/catch, added after an earlier unguarded version could abort the whole `refreshNews()` run on a DB aggregation quirk.

## Open questions

- Is the `markets` buffer category a stale remnant of a removed service, or a planned-but-unbuilt feature?
- Is TheSportsDB's double-schedule intentional redundancy, or should `refreshSports` be removed from `refreshGlobalIntel`'s sweep now that the dedicated 10-min interval exists? **This is the highest-priority fix candidate found in this pass** — directly explains an observed production symptom.
- Does `GEOAPIFY_API_KEY` usage have any monitoring for approaching its 3,000/day ceiling, or would it fail silently the way NewsAPI did before?
