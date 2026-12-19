import axios from 'axios';
import { Op, fn, col, literal } from 'sequelize';
import logger from '../utils/logger';
import { IntelligenceBuffer, User, SocialEvent } from '../models/userModel';
import { PinnedIntel } from '../models/PinnedIntel';
import { getWeatherData } from './weatherService';
import { getDetailedAstroData, getSpaceNews } from './astroService';
import { getLiveDisasters } from './disasterService';
import { getOrCreateUserInternal } from '../utils/userResolver';
import { reverseGeocode } from './geocodingService';

// Real per-user news personalization draws from the SAME NewsAPI key/quota
// (100/day free tier) that refreshNews()'s own global refresh already
// spends ~42/day of -- this tracks ONLY the per-location country-tier
// fetches below, on top of that, so the two together never exceed the
// real ceiling. Once exhausted for the day, a stale/missing per-location
// country buffer just falls back to serving the existing global default
// buffer instead of fetching -- graceful degradation, never a failure.
const NEWS_COUNTRY_TIER_DAILY_BUDGET = parseInt(process.env.NEWS_COUNTRY_TIER_DAILY_BUDGET || '50', 10);
const NEWS_COUNTRY_TIER_WINDOW_MS = 24 * 60 * 60 * 1000;
let countryTierFetchLog: number[] = [];
const hasCountryTierQuotaRemaining = (): boolean => {
    const now = Date.now();
    const windowStart = now - NEWS_COUNTRY_TIER_WINDOW_MS;
    countryTierFetchLog = countryTierFetchLog.filter((t) => t > windowStart);
    return countryTierFetchLog.length < NEWS_COUNTRY_TIER_DAILY_BUDGET;
};

// Personalized local/state/country buffers are refreshed at most this
// often per location -- news doesn't need to be fresher than this, and
// the NewsAPI quota genuinely can't support it being fresher anyway.
const PERSONALIZED_NEWS_TTL_MS = 3 * 60 * 60 * 1000;

const slug = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

/**
 * 🛰️ STRATEGIC INTELLIGENCE SERVICE
 * Implements the "Rolling 15 Flow", "Interleaved Rhythm", and "Proactive Weather" logic.
 */
export class IntelligenceService {

    /**
     * Returns the consolidated feed for the app with a specific "Rhythm".
     * 🕒 1 News -> 1 Novel -> 1 Astro -> 1 Social
     */
    static async getInterleavedFeed(firebaseUid?: string, deviceId?: string, fastLoad: boolean = false) {
        try {
            // 1. Fetch User & Device Context (Device-first resolution)
            let user: any = null;
            if (deviceId || firebaseUid) {
                user = await getOrCreateUserInternal(deviceId || '', firebaseUid);
            }
            const resolvedDeviceId = user?.deviceId || deviceId;
            const resolvedUid = user?.firebaseUid || firebaseUid;

            // Real per-user news personalization — resolves THIS user's own
            // city/state/country (server-side reverse geocode, not
            // Android's on-device Geocoder) from their already-stored
            // lastKnownLat/Lon (set whenever the weather card loads or
            // location permission is granted — no new client plumbing
            // needed), then fetches/serves cached per-location tiers.
            // Falls back to the shared global buffer entirely when a user
            // has no location on file — see getPersonalizedLocationNews's
            // own doc comment for the quota/caching design.
            let personalizedNews: any[] = [];
            if (user?.lastKnownLat != null && user?.lastKnownLon != null) {
                try {
                    const resolved = await reverseGeocode(user.lastKnownLat, user.lastKnownLon);
                    if (resolved?.country) {
                        personalizedNews = await this.getPersonalizedLocationNews(resolved.city, resolved.state, resolved.country, resolved.countryCode);
                    }
                } catch (e: any) {
                    logger.warn(`⚠️ News personalization failed, falling back to global buffer: ${e.message}`);
                }
            }

            // 2. Fetch All Intelligence Buffers (including disasters & markets)
            const [newsBuffer, novelBuffer, wikiBuffer, journalBuffer, astroBuffer, sportsBuffer, disasterBuffer, marketBuffer] = await Promise.all([
                IntelligenceBuffer.findOne({ where: { category: 'news' } }),
                IntelligenceBuffer.findOne({ where: { category: 'novels' } }),
                IntelligenceBuffer.findOne({ where: { category: 'wiki' } }),
                IntelligenceBuffer.findOne({ where: { category: 'journals' } }),
                IntelligenceBuffer.findOne({ where: { category: 'astro' } }),
                IntelligenceBuffer.findOne({ where: { category: 'sports' } }),
                IntelligenceBuffer.findOne({ where: { category: 'disasters' } }),
                IntelligenceBuffer.findOne({ where: { category: 'markets' } })
            ]);

            // 3. Fetch Social Events (only if deviceId is known)
            let socialItems: any[] = [];
            if (deviceId) {
                const events = await SocialEvent.findAll({
                    where: { deviceId },
                    order: [['timestamp', 'DESC']],
                    limit: 15
                });
                socialItems = events.map((e: any) => ({
                    title: `[Social] ${e.senderName}`,
                    description: e.content,
                    url: `mistreal://chat?platform=${e.platform}&targetId=${e.senderId}`,
                    source: e.platform,
                    timestamp: e.timestamp,
                    type: 'social'
                }));
            }

            // 4. Fetch Pinned Intel — guarded on resolvedUid, not the raw
            // param: Sequelize throws on an explicit `undefined` WHERE value
            // ("has invalid undefined value"), and since this whole function
            // has one broad try/catch below, that throw was discarding every
            // buffer already fetched above and returning [] outright for any
            // request that omitted BOTH deviceId and firebaseUid — the real
            // cause of "the whole feed is empty," not a buffer/sync problem.
            const pinned = resolvedUid ? await PinnedIntel.findAll({ where: { firebaseUid: resolvedUid } }) : [];
            const pinnedTitles = pinned.map((p: any) => p.itemTitle);

            // 5. Prepare Categories (Filtering out pinned items so they don't appear twice)
            const limit = fastLoad ? 10 : 25;
            // Global buffer still carries world/topic articles (those stay
            // shared, not personalized — see getPersonalizedLocationNews's
            // doc comment for why) plus its own default local/country
            // items for users with no location on file. When this specific
            // user DOES have personalized local/state/country articles,
            // those replace the global buffer's local/country items
            // (never duplicate both) rather than just appending.
            const globalNewsItems = personalizedNews.length > 0
                ? (newsBuffer?.items || []).filter((i: any) => i.category !== 'local' && i.category !== 'country')
                : (newsBuffer?.items || []);
            const news = [...personalizedNews, ...globalNewsItems].filter((i: any) => !pinnedTitles.includes(i.title)).slice(0, limit);
            const novels = (novelBuffer?.items || []).filter((i: any) => !pinnedTitles.includes(i.title)).slice(0, 5);
            const wikis = (wikiBuffer?.items || []).filter((i: any) => !pinnedTitles.includes(i.title)).slice(0, 5);
            const journals = (journalBuffer?.items || []).filter((i: any) => !pinnedTitles.includes(i.title)).slice(0, 5);
            const astro = (astroBuffer?.items || []).filter((i: any) => !pinnedTitles.includes(i.title)).slice(0, limit);
            const socials = socialItems.filter((i: any) => !pinnedTitles.includes(i.title)).slice(0, limit);
            const sports = (sportsBuffer?.items || []).filter((i: any) => !pinnedTitles.includes(i.title)).slice(0, 15);
            // Was 'sos_alert' — collided with the unrelated Guardian dead-man's-
            // switch broadcast feature (FeedViewModel.fetchNearbySos on the
            // Android side), which independently tags its own items with that
            // exact same string. Both rendered through the same card, so every
            // USGS/GDACS earthquake/hazard alert here was mislabeled as a
            // "GUARDIAN BROADCAST". Distinct type now; metadata (lat/lon/
            // severity/disasterType/magnitude, set in refreshDisasters above)
            // is unchanged.
            const disasters = (disasterBuffer?.items || []).filter((i: any) => !pinnedTitles.includes(i.title)).map((d: any) => ({ ...d, type: 'disaster_alert' }));
            const markets = (marketBuffer?.items || []).filter((i: any) => !pinnedTitles.includes(i.title)).map((m: any) => ({ ...m, type: 'news' }));

            // 6. Interleave Logic (The Rhythm)
            const interleaved: any[] = [];

            // Add Novel, Wiki, Journal, Sports at the very top (Horizontal sections in UI)
            const horizontalIntel = [
                ...novels.map((n: any) => ({ ...n, type: 'novel' })),
                ...wikis.map((w: any) => ({ ...w, type: 'wiki' })),
                ...journals.map((j: any) => ({ ...j, type: 'journal' })),
                ...sports.map((s: any) => ({ ...s, type: 'sports' }))
            ];

            const maxLength = Math.max(news.length, astro.length, socials.length, disasters.length, markets.length);

            for (let i = 0; i < maxLength; i++) {
                if (disasters[i]) interleaved.push(disasters[i]);
                if (news[i]) interleaved.push({ ...news[i], type: 'news' });
                if (markets[i]) interleaved.push(markets[i]);
                if (astro[i]) interleaved.push({ ...astro[i], type: 'astro' });
                if (socials[i]) interleaved.push(socials[i]);
            }

            // 7. Add Pinned items to the very top
            const finalPinned = pinned.map((p: any) => ({
                title: p.itemTitle,
                url: p.itemUrl,
                type: p.itemType,
                ...p.metadata,
                isPinned: true
            }));

            return [...finalPinned, ...horizontalIntel, ...interleaved];
        } catch (e: any) {
            logger.error(`❌ Interleaved Feed Error: ${e.message}`);
            return [];
        }
    }

    /**
     * Updates a specific intelligence category buffer.
     * Capped at 15 items, newest first, AND age-pruned.
     */
    private static async updateBuffer(category: string, newItems: any[], maxAgeDays: number = 1) {
        try {
            const [buffer] = await IntelligenceBuffer.findOrCreate({
                where: { category },
                defaults: { category, items: [] }
            });

            const currentItems = buffer.items || [];
            const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
            const freshItems = currentItems.filter((item: any) => {
                const t = new Date(item.timestamp).getTime();
                return !isNaN(t) && t >= cutoff;
            });

            // Add new items, filtering out duplicates by title
            const uniqueNewItems = newItems.filter((newItem: any) =>
                !freshItems.some((existing: any) => existing.title === newItem.title)
            );

            if (uniqueNewItems.length === 0 && freshItems.length === currentItems.length) {
                buffer.lastUpdated = new Date();
                await buffer.save();
                return;
            }

            // Prepend new items and truncate to 15
            const updatedItems = [...uniqueNewItems, ...freshItems].slice(0, 15);

            buffer.items = updatedItems;
            buffer.lastUpdated = new Date();
            await buffer.save();

            logger.info(`🔄 [Intel] Buffer updated: ${category} (+${uniqueNewItems.length} items, -${currentItems.length - freshItems.length} stale)`);
        } catch (e: any) {
            logger.error(`❌ Buffer Update Error (${category}): ${e.message}`);
        }
    }

    /**
     * True if `category`'s buffer was last updated today (UTC). Used by the
     * once-a-day feeds (wiki, novels) to skip fetching on every hourly
     * refreshGlobalIntel tick — those run alongside genuinely-hourly feeds
     * (news, journals) in the same Promise.all, so the daily cap has to live
     * inside each of those two functions rather than in the shared schedule.
     */
    private static async alreadyRefreshedToday(category: string): Promise<boolean> {
        const buffer = await IntelligenceBuffer.findOne({ where: { category } });
        if (!buffer?.lastUpdated) return false;
        return new Date(buffer.lastUpdated).toISOString().slice(0, 10) === new Date().toISOString().slice(0, 10);
    }

    /**
     * Wholesale-replaces a buffer's items (vs. updateBuffer's append-and-dedupe-by-
     * title) — for categories like sports where the SAME title needs its content
     * (the score) refreshed each cycle, not treated as already-seen and skipped.
     */
    private static async replaceBuffer(category: string, newItems: any[]) {
        try {
            const [buffer] = await IntelligenceBuffer.findOrCreate({
                where: { category },
                defaults: { category, items: [] }
            });
            buffer.items = newItems.slice(0, 30);
            buffer.lastUpdated = new Date();
            await buffer.save();
        } catch (e: any) {
            logger.error(`❌ Buffer Replace Error (${category}): ${e.message}`);
        }
    }

    /**
     * Real per-user news personalization -- city/state via free Google
     * News RSS (zero quota cost), country via NewsAPI (quota-limited,
     * gated by hasCountryTierQuotaRemaining). Each tier is its own
     * per-location IntelligenceBuffer row (free-text category key, no
     * schema change needed), shared across every user in that same
     * city/state/country rather than fetched per-request -- a cache hit
     * costs nothing. Returns [] for any tier it can't resolve (no
     * location, or quota exhausted with no existing cache) -- caller
     * falls back to the global default buffer for that tier, never fails.
     */
    private static async getPersonalizedLocationNews(city: string | null, state: string | null, country: string | null, countryCode: string | null): Promise<any[]> {
        const results: any[] = [];
        const now = Date.now();

        if (city && country) {
            const key = `news:local:${slug(city)}_${slug(country)}`;
            const buffer = await IntelligenceBuffer.findOne({ where: { category: key } });
            const isStale = !buffer?.lastUpdated || now - new Date(buffer.lastUpdated).getTime() > PERSONALIZED_NEWS_TTL_MS;
            if (isStale) {
                try {
                    const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(city)}&hl=en-US&gl=US&ceid=US:en`;
                    const rssResponse = await axios.get(rssUrl, { timeout: 8000 });
                    const items = (rssResponse.data || '').match(/<item>[\s\S]*?<\/item>/g) || [];
                    const localArticles = items.slice(0, 10).map((itemXml: string) => {
                        const titleMatch = itemXml.match(/<title>([\s\S]*?)<\/title>/);
                        const linkMatch = itemXml.match(/<link>([\s\S]*?)<\/link>/);
                        const pubDateMatch = itemXml.match(/<pubDate>([\s\S]*?)<\/pubDate>/);
                        const sourceMatch = itemXml.match(/<source[\s\S]*?>([\s\S]*?)<\/source>/);
                        if (!titleMatch || !linkMatch) return null;
                        return {
                            title: `[${city}] ${titleMatch[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim()}`,
                            description: `Local news report for ${city} via ${sourceMatch ? sourceMatch[1].trim() : 'Google News'}.`,
                            url: linkMatch[1].trim(),
                            imageUrl: null,
                            source: sourceMatch ? sourceMatch[1].trim() : 'Google News',
                            category: 'local',
                            timestamp: pubDateMatch ? new Date(pubDateMatch[1]).toISOString() : new Date().toISOString()
                        };
                    }).filter(Boolean);
                    await this.replaceBuffer(key, localArticles);
                    results.push(...localArticles);
                } catch (e: any) {
                    logger.warn(`⚠️ Personalized local-news RSS failed for ${city}: ${e.message}`);
                    if (buffer?.items) results.push(...buffer.items);
                }
            } else if (buffer?.items) {
                results.push(...buffer.items);
            }
        }

        if (state && country) {
            const key = `news:state:${slug(state)}_${slug(country)}`;
            const buffer = await IntelligenceBuffer.findOne({ where: { category: key } });
            const isStale = !buffer?.lastUpdated || now - new Date(buffer.lastUpdated).getTime() > PERSONALIZED_NEWS_TTL_MS;
            if (isStale) {
                try {
                    const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(state)}&hl=en-US&gl=US&ceid=US:en`;
                    const rssResponse = await axios.get(rssUrl, { timeout: 8000 });
                    const items = (rssResponse.data || '').match(/<item>[\s\S]*?<\/item>/g) || [];
                    const stateArticles = items.slice(0, 10).map((itemXml: string) => {
                        const titleMatch = itemXml.match(/<title>([\s\S]*?)<\/title>/);
                        const linkMatch = itemXml.match(/<link>([\s\S]*?)<\/link>/);
                        const pubDateMatch = itemXml.match(/<pubDate>([\s\S]*?)<\/pubDate>/);
                        const sourceMatch = itemXml.match(/<source[\s\S]*?>([\s\S]*?)<\/source>/);
                        if (!titleMatch || !linkMatch) return null;
                        return {
                            title: `[${state}] ${titleMatch[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim()}`,
                            description: `Regional news report for ${state} via ${sourceMatch ? sourceMatch[1].trim() : 'Google News'}.`,
                            url: linkMatch[1].trim(),
                            imageUrl: null,
                            source: sourceMatch ? sourceMatch[1].trim() : 'Google News',
                            category: 'state',
                            timestamp: pubDateMatch ? new Date(pubDateMatch[1]).toISOString() : new Date().toISOString()
                        };
                    }).filter(Boolean);
                    await this.replaceBuffer(key, stateArticles);
                    results.push(...stateArticles);
                } catch (e: any) {
                    logger.warn(`⚠️ Personalized state-news RSS failed for ${state}: ${e.message}`);
                    if (buffer?.items) results.push(...buffer.items);
                }
            } else if (buffer?.items) {
                results.push(...buffer.items);
            }
        }

        if (countryCode) {
            const apiKey = process.env.NEWS_API_KEY;
            const key = `news:country:${slug(countryCode)}`;
            const buffer = await IntelligenceBuffer.findOne({ where: { category: key } });
            const isStale = !buffer?.lastUpdated || now - new Date(buffer.lastUpdated).getTime() > PERSONALIZED_NEWS_TTL_MS;
            if (isStale && apiKey && hasCountryTierQuotaRemaining()) {
                try {
                    countryTierFetchLog.push(now);
                    const countryRes = await axios.get('https://newsapi.org/v2/top-headlines', {
                        params: { country: countryCode, category: 'general', apiKey },
                        timeout: 8000
                    });
                    const countryArticles = (countryRes.data?.articles || []).map((a: any) => ({
                        title: a.title,
                        description: a.description || 'No description available.',
                        url: a.url,
                        imageUrl: a.urlToImage || null,
                        source: a.source?.name || 'News',
                        category: 'country',
                        timestamp: a.publishedAt || new Date().toISOString()
                    }));
                    await this.replaceBuffer(key, countryArticles);
                    results.push(...countryArticles);
                } catch (e: any) {
                    logger.warn(`⚠️ Personalized country-news fetch failed for ${countryCode}: ${e.message}`);
                    if (buffer?.items) results.push(...buffer.items);
                }
            } else if (buffer?.items) {
                // Either still fresh, or stale but quota's exhausted for
                // today -- serving what's cached (even if stale) beats
                // nothing, and is still better-targeted than the global
                // default for a country nobody else happens to be in today.
                results.push(...buffer.items);
            }
        }

        return results;
    }

    /**
     * GLOBAL ROLLING ENGINE
     * Triggered by cron or background worker.
     */
    static async refreshGlobalIntel() {
        logger.info('🚀 Starting Global Intelligence Refresh...');

        await Promise.all([
            this.refreshNews(),
            this.refreshAstro(),
            this.refreshLiterature(),
            this.refreshWiki(),
            this.refreshJournals(),
            this.refreshSports(),
            this.refreshDisasters()
        ]);
    }

    /**
     * 🌋 LIVE GLOBAL DISASTERS & HAZARDS (USGS Earthquakes + GDACS Hazards)
     */
    static async refreshDisasters() {
        try {
            const disasters = await getLiveDisasters();
            const items = disasters.map(d => ({
                title: d.title,
                description: `${d.severity} ${d.type.toUpperCase()} · Location: ${d.locationName}${d.magnitude ? ` · M${d.magnitude}` : ''}`,
                url: d.url,
                source: d.type === 'earthquake' ? 'USGS Earthquake Science' : 'GDACS Disaster Alert',
                category: d.type,
                timestamp: d.timestamp,
                metadata: {
                    latitude: d.latitude,
                    longitude: d.longitude,
                    severity: d.severity,
                    disasterType: d.type,
                    magnitude: d.magnitude,
                    depthKm: d.depthKm
                }
            }));
            if (items.length > 0) {
                await this.replaceBuffer('disasters', items);
                logger.info(`🌋 [Disasters] Buffer updated: ${items.length} hazard alerts`);
            }
        } catch (e: any) {
            logger.warn(`⚠️ [Disasters] Refresh Warning: ${e.message}`);
        }
    }

    /**
     * 🏆 LIVE-ISH SPORTS SCORES — free tier, no API key required (uses
     * TheSportsDB's public test key). Scheduled separately from the hourly
     * refreshGlobalIntel cadence since scores go stale much faster than news.
     *
     * HONEST LIMITATION: TheSportsDB's free tier serves fixtures/results for
     * the day, not a true sub-minute live in-play feed — that requires their
     * paid Patreon tier (or a different provider like API-Football). This is
     * "refreshed every few minutes," not "updates mid-play." If genuinely
     * live in-play scores matter, that's a provider upgrade decision, not a
     * code change.
     */
    static async refreshSports() {
        try {
            // TheSportsDB permanently disabled the old '3' test key -- confirmed
            // directly (it now 403s with "please use the new test key '123'"),
            // which explains the live score feed being empty across every sport
            // at once rather than a per-sport issue. Verified '123' actually
            // returns real fixture data before switching to it.
            const apiKey = process.env.SPORTSDB_API_KEY || '123';
            const today = new Date().toISOString().split('T')[0];
            const sports = ['Soccer', 'Basketball', 'American_Football', 'Baseball', 'Ice_Hockey'];

            const results = await Promise.allSettled(
                sports.map(sport =>
                    axios.get(`https://www.thesportsdb.com/api/v1/json/${apiKey}/eventsday.php`, {
                        params: { d: today, s: sport },
                        timeout: 8000
                    })
                )
            );

            const allEvents: any[] = [];
            results.forEach((res, index) => {
                if (res.status === 'fulfilled' && res.value.data?.events) {
                    allEvents.push(...res.value.data.events.map((e: any) => ({ ...e, _sport: sports[index].replace('_', ' ') })));
                } else if (res.status === 'rejected') {
                    logger.warn(`⚠️ Sports fetch warning [${sports[index]}]: ${(res.reason as any)?.message}`);
                }
            });

            if (allEvents.length === 0) return;

            const items = allEvents.slice(0, 30).map((e: any) => {
                const hasScore = e.intHomeScore !== null && e.intHomeScore !== undefined && e.intAwayScore !== null && e.intAwayScore !== undefined;
                const scoreLine = hasScore ? `${e.intHomeScore} - ${e.intAwayScore}` : (e.strTime ? `Kickoff ${e.strTime}` : 'Scheduled');
                return {
                    title: `[${e._sport}] ${e.strHomeTeam} vs ${e.strAwayTeam}`,
                    description: `${scoreLine} · ${e.strLeague || ''} · ${e.strStatus || 'Scheduled'}`,
                    url: e.strVideo || `https://www.thesportsdb.com/event/${e.idEvent}`,
                    source: 'TheSportsDB',
                    category: e._sport,
                    timestamp: `${e.dateEvent}T${(e.strTime || '00:00:00')}`
                };
            });

            // Sports needs REPLACE semantics, not updateBuffer's append-and-dedupe-by-
            // title — the whole point is the same match's score changing over time,
            // and a title-based dedupe would treat a re-fetched fixture as a
            // duplicate and silently drop the updated score.
            await this.replaceBuffer('sports', items);
            logger.info(`🏆 [Sports] Buffer updated: ${items.length} fixtures across ${sports.length} sports`);
        } catch (e: any) {
            logger.warn(`⚠️ Sports refresh warning: ${e.message}`);
        }
    }

    private static async refreshNews() {
        const apiKey = process.env.NEWS_API_KEY;
        const allArticles: any[] = [];

        // This is ONE shared buffer serving every user from one quota-capped
        // NewsAPI key — there's no per-request budget for true per-user
        // personalization, so the best available fix is making the single
        // shared choice reflect the actual user base, not one arbitrary
        // person. Was "whichever single user in the whole database moved
        // most recently" (a genuinely different person could flip the
        // country on every refresh); now it's the most common country among
        // users who've been active in the last week, with a fallback to the
        // single most-recent user if nobody qualifies (e.g. a near-empty DB).
        // Two separate aggregations, not one grouped by (country, city)
        // together -- grouping both at once can crown a small single city
        // in a country with few total users over a genuinely more populous
        // country whose users are just spread across several different
        // cities (each individual city+country group undercounts the
        // country's real total). Country first, then the most common city
        // *within* that country.
        let topCountry: string | null = null;
        let topCity: string | null = null;
        try {
            const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
            const countryTally = await User.findAll({
                attributes: ['lastKnownCountry', [fn('COUNT', col('lastKnownCountry')), 'cnt']],
                where: { lastKnownCountry: { [Op.ne]: null }, lastLocationUpdate: { [Op.gte]: sevenDaysAgo } },
                group: ['lastKnownCountry'],
                order: [[literal('cnt'), 'DESC']],
                limit: 1,
                raw: true
            }) as any[];
            topCountry = countryTally[0]?.lastKnownCountry || null;
            if (topCountry) {
                const cityTally = await User.findAll({
                    attributes: ['lastKnownCity', [fn('COUNT', col('lastKnownCity')), 'cnt']],
                    where: { lastKnownCountry: topCountry, lastKnownCity: { [Op.ne]: null }, lastLocationUpdate: { [Op.gte]: sevenDaysAgo } },
                    group: ['lastKnownCity'],
                    order: [[literal('cnt'), 'DESC']],
                    limit: 1,
                    raw: true
                }) as any[];
                topCity = cityTally[0]?.lastKnownCity || null;
            }
        } catch (e: any) {
            // Was unguarded -- a throw here (e.g. a dialect quirk in the
            // aggregation) would abort refreshNews() entirely with zero
            // articles for everyone, not just lose the personalization.
            // Every other block in this function is resilient the same way;
            // this one wasn't.
            logger.warn(`⚠️ Country/city tally query failed, falling back: ${e.message}`);
        }
        if (!topCountry) {
            try {
                const fallbackUser = await User.findOne({
                    where: { lastKnownCity: { [Op.ne]: null } },
                    order: [['lastLocationUpdate', 'DESC']]
                });
                topCity = fallbackUser?.lastKnownCity || null;
                topCountry = fallbackUser?.lastKnownCountry || null;
            } catch (e: any) {
                logger.warn(`⚠️ Fallback user lookup failed: ${e.message}`);
            }
        }
        // lastKnownCountry is ISO 3166-1 alpha-2 (userModel.ts) — NewsAPI wants
        // it lowercase.
        const countryCode = topCountry?.toLowerCase() || 'us';

        // 🏙️ Tier 1/3: Local (city) — Google News RSS, keyless, 100% free.
        // Local/Country/World are the three tiers that must always populate,
        // independent of the topic categories (science/tech/entertainment/sport)
        // further below — see the 'local'/'country'/'world' category tags.
        try {
            const city = topCity || 'World';
            const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(city)}&hl=en-US&gl=US&ceid=US:en`;

            const rssResponse = await axios.get(rssUrl, { timeout: 8000 });
            const xml = rssResponse.data || '';
            const items = xml.match(/<item>[\s\S]*?<\/item>/g) || [];

            items.slice(0, 10).forEach((itemXml: string) => {
                const titleMatch = itemXml.match(/<title>([\s\S]*?)<\/title>/);
                const linkMatch = itemXml.match(/<link>([\s\S]*?)<\/link>/);
                const pubDateMatch = itemXml.match(/<pubDate>([\s\S]*?)<\/pubDate>/);
                const sourceMatch = itemXml.match(/<source[\s\S]*?>([\s\S]*?)<\/source>/);

                if (titleMatch && linkMatch) {
                    const rawTitle = titleMatch[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim();
                    const link = linkMatch[1].trim();
                    const source = sourceMatch ? sourceMatch[1].trim() : 'Google News';
                    const pubDate = pubDateMatch ? new Date(pubDateMatch[1]).toISOString() : new Date().toISOString();

                    allArticles.push({
                        title: `[${city}] ${rawTitle}`,
                        description: `Local news report for ${city} via ${source}.`,
                        url: link,
                        imageUrl: null,
                        source,
                        category: 'local',
                        timestamp: pubDate
                    });
                }
            });
        } catch (e: any) {
            logger.warn(`⚠️ Google News RSS fetch warning: ${e.message}`);
        }

        if (apiKey) {
            const mapArticles = (articles: any[], category: string) => articles.map((a: any) => ({
                title: a.title,
                description: a.description || 'No description available.',
                url: a.url,
                imageUrl: a.urlToImage || null,
                source: a.source?.name || 'News',
                category,
                timestamp: a.publishedAt || new Date().toISOString()
            }));

            // 🌍 Tier 2: Country — the user's actual country's top headlines.
            // This used to be the hardcoded-'us' call described above.
            try {
                const countryRes = await axios.get('https://newsapi.org/v2/top-headlines', {
                    params: { country: countryCode, category: 'general', apiKey },
                    timeout: 8000
                });
                allArticles.push(...mapArticles(countryRes.data?.articles || [], 'country'));
            } catch (e: any) {
                logger.warn(`⚠️ NewsAPI country-tier fetch warning: ${e.message}`);
            }

            // 🌐 Tier 3: World — NewsAPI's 'sources' param can't be combined with
            // country/category, which is exactly what makes it useful here: a
            // fixed set of major international wire services, independent of
            // whichever single country Tier 2 is scoped to.
            try {
                const worldRes = await axios.get('https://newsapi.org/v2/top-headlines', {
                    params: { sources: 'bbc-news,reuters,al-jazeera-english,associated-press', apiKey },
                    timeout: 8000
                });
                allArticles.push(...mapArticles(worldRes.data?.articles || [], 'world'));
            } catch (e: any) {
                logger.warn(`⚠️ NewsAPI world-tier fetch warning: ${e.message}`);
            }

            // 🗂️ Topic categories — separate axis from the local/country/world
            // tiers above; every one of these should also always populate.
            // 'entertainment' and 'sport' were previously missing entirely
            // (the Android dashboard already has a dead ENTERTAINMENT filter
            // chip with nothing feeding it). NewsAPI's own category enum uses
            // 'sports', kept as the stored category value for consistency with
            // that API, even though the live-score 'sports' buffer (TheSportsDB,
            // refreshSports above) is a completely separate feature from this
            // sports *news/articles* topic.
            try {
                // 'science' dropped from this native-category batch — see
                // below. NewsAPI's category=science&country=X is thin for
                // most non-US/UK countries, in practice dominated by
                // whatever handful of space/NASA/SpaceX wire stories
                // happen to be syndicated into that country's feed, so
                // "science" read as astronomy-only, not a diversity bug in
                // our own code, a thinness problem in the source itself.
                const topicCategories = ['technology', 'entertainment', 'sports']
                const results = await Promise.allSettled(
                    topicCategories.map(cat =>
                        axios.get('https://newsapi.org/v2/top-headlines', {
                            params: { category: cat, country: countryCode, apiKey },
                            timeout: 8000
                        })
                    )
                );
                results.forEach((res, index) => {
                    if (res.status === 'fulfilled' && res.value.data?.articles) {
                        allArticles.push(...mapArticles(res.value.data.articles, topicCategories[index]));
                    }
                });
            } catch (e: any) {
                logger.warn(`⚠️ NewsAPI topic-category fetch warning: ${e.message}`);
            }

            // 🔬 Science — same /v2/everything + title-restricted OR-keyword
            // shape as the religion topic below, now covering real
            // subfields (biology, physics, chemistry, neuroscience,
            // psychology research, environmental science, medicine) instead
            // of relying on NewsAPI's own thin country-scoped category,
            // which is why this was reading as astronomy/SpaceX-only before.
            try {
                const scienceRes = await axios.get('https://newsapi.org/v2/everything', {
                    params: {
                        q: 'science OR biology OR physics OR chemistry OR neuroscience OR "psychology research" OR genetics OR "environmental science" OR astronomy OR geology OR "medical research"',
                        searchIn: 'title',
                        language: 'en',
                        sortBy: 'publishedAt',
                        apiKey
                    },
                    timeout: 8000
                });
                allArticles.push(...mapArticles(scienceRes.data?.articles || [], 'science'));
            } catch (e: any) {
                logger.warn(`⚠️ NewsAPI science-topic fetch warning: ${e.message}`);
            }

            // 🙏 Religion — not one of NewsAPI's native top-headlines category
            // values (business/entertainment/general/health/science/sports/
            // technology), so this uses /v2/everything with a broad,
            // multi-faith query instead of the category param the topics
            // above use. Deliberately not scoped to one religion, but was
            // matching the OR-keywords against the full article body
            // (/v2/everything's default), which pulled in plenty of only
            // tangentially-related results (any article that happened to
            // mention "church" once in passing). searchIn restricts the
            // match to the title, which is what actually determines whether
            // a result is ABOUT one of these topics, not just adjacent to it.
            try {
                const religionRes = await axios.get('https://newsapi.org/v2/everything', {
                    params: {
                        q: 'religion OR faith OR church OR vatican OR christianity OR islam OR judaism OR hinduism OR buddhism',
                        searchIn: 'title',
                        language: 'en',
                        sortBy: 'publishedAt',
                        apiKey
                    },
                    timeout: 8000
                });
                allArticles.push(...mapArticles(religionRes.data?.articles || [], 'religion'));
            } catch (e: any) {
                logger.warn(`⚠️ NewsAPI religion-topic fetch warning: ${e.message}`);
            }
        }

        // Fallback default news if all lookups yielded 0 articles — but only to
        // seed a cold-start buffer. These titles are hardcoded strings, so if we
        // injected them on every failed fetch, updateBuffer's dedupe-by-title
        // would treat them as "already seen" forever and the buffer would be
        // permanently stuck on this placeholder (this was the actual root cause
        // of news looking frozen — any transient RSS/NewsAPI failure would wedge
        // the feed on these two fake articles with no way to recover).
        if (allArticles.length === 0) {
            const [existingBuffer] = await IntelligenceBuffer.findOrCreate({
                where: { category: 'news' },
                defaults: { category: 'news', items: [] }
            });
            if ((existingBuffer.items || []).length > 0) {
                logger.warn('⚠️ [Intel] News fetch yielded 0 articles — keeping existing buffer instead of overwriting with placeholders.');
                return;
            }
            logger.info('📌 Injecting fallback default news articles into Intelligence Buffer (cold start, no existing data).');
            allArticles.push(
                {
                    title: "[Intelligence] Neural Link Architecture Deployed Globally",
                    description: "Next-generation distributed agent networks achieve sub-millisecond synchronization across mobile nodes.",
                    url: "https://mistreal.ai/intel/neural-link",
                    source: "Mistreal Intelligence",
                    category: "technology",
                    timestamp: new Date().toISOString()
                },
                {
                    title: "[Intelligence] Quantum Encryption Standards Upgraded",
                    description: "New cryptographic protocols ensure zero leakage across multi-tenant social connectors and agent bridges.",
                    url: "https://mistreal.ai/intel/quantum-security",
                    source: "Mistreal Security",
                    category: "science",
                    timestamp: new Date().toISOString()
                }
            );
        }

        await this.updateBuffer('news', allArticles);
    }

    private static async refreshAstro() {
        try {
            const astroItems: any[] = [];

            // Fetch Live Spaceflight & Orbital News
            const spaceNews = await getSpaceNews();
            spaceNews.slice(0, 5).forEach(a => {
                astroItems.push({
                    title: `[Spaceflight] ${a.title}`,
                    description: a.summary.length > 250 ? a.summary.substring(0, 247) + '...' : a.summary,
                    url: a.url,
                    imageUrl: a.imageUrl || null,
                    source: a.newsSite || 'Spaceflight News',
                    timestamp: a.publishedAt || new Date().toISOString()
                });
            });

            // 3. Moon & Planetary Vectors
            const data = await getDetailedAstroData(0, 0);
            if (data) {
                astroItems.push({
                    title: `[Astro] ${data.moon.phase} phase`,
                    description: `Current Moon state: ${data.moon.phase}. ${data.summary}`,
                    url: data.moon.imageUrl || "https://api.astronomyapi.com",
                    source: 'Astronomy Intelligence',
                    timestamp: new Date().toISOString(),
                    metadata: {
                        moonPhase: data.moon.phase,
                        planets: data.planets.filter((p: any) => p.isVisible).map((p: any) => p.name).join(', ')
                    }
                });
            }

            if (astroItems.length > 0) {
                await this.updateBuffer('astro', astroItems);
            }
        } catch (e: any) {
            logger.warn(`⚠️ [Intel] refreshAstro failed: ${e.message}`);
        }
    }

    private static async refreshWiki() {
        try {
            // Deliberately once-per-calendar-day, not every hourly
            // refreshGlobalIntel tick — this WAS hourly at one point (see git
            // history), on the reasoning that daily-only looked "stale" next to
            // news/journals. Put back because hourly meant 3 new random
            // Wikipedia summaries every hour, up to 24x/day, rotating the
            // user's "wiki" section out from under them within the same day —
            // the actual ask is a small, stable daily pick (1-2 a day), not a
            // feed that happens to call itself "wiki."
            if (await this.alreadyRefreshedToday('wiki')) return;

            const articles: any[] = [];
            for (let i = 0; i < 2; i++) {
                try {
                    const response = await axios.get('https://en.wikipedia.org/api/rest_v1/page/random/summary', { timeout: 5000 });
                    if (response.data && response.data.title) {
                        articles.push({
                            title: `[Wiki] ${response.data.title}`,
                            description: response.data.extract || 'Wikipedia summary',
                            url: response.data.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${encodeURIComponent(response.data.title)}`,
                            imageUrl: response.data.thumbnail?.source || null,
                            source: 'Wikipedia',
                            timestamp: new Date().toISOString()
                        });
                    }
                } catch (err) {}
            }

            if (articles.length > 0) {
                // maxAgeDays=1, not 5 — with the once-per-day gate above, this
                // keeps the buffer at exactly today's picks instead of
                // stacking several days' worth together before they age out.
                await this.updateBuffer('wiki', articles, 1);
            }
        } catch (e: any) {
            logger.warn(`⚠️ [Intel] refreshWiki failed: ${e.message}`);
        }
    }

    private static async refreshJournals() {
        try {
            // Live ArXiv API XML Query for AI, Physics, and Biology papers
            const arxivUrl = 'https://export.arxiv.org/api/query?search_query=cat:cs.AI+OR+cat:physics.gen-ph+OR+cat:q-bio&start=0&max_results=8&sortBy=submittedDate&sortOrder=descending';
            const response = await axios.get(arxivUrl, { timeout: 10000 });
            const xml = response.data || '';
            const entries = xml.match(/<entry>[\s\S]*?<\/entry>/g) || [];

            const journals: any[] = [];
            entries.forEach((entryXml: string) => {
                const titleMatch = entryXml.match(/<title>([\s\S]*?)<\/title>/);
                const summaryMatch = entryXml.match(/<summary>([\s\S]*?)<\/summary>/);
                const idMatch = entryXml.match(/<id>([\s\S]*?)<\/id>/);
                const publishedMatch = entryXml.match(/<published>([\s\S]*?)<\/published>/);

                if (titleMatch && idMatch) {
                    const title = titleMatch[1].replace(/\n/g, ' ').trim();
                    const summary = summaryMatch ? summaryMatch[1].replace(/\n/g, ' ').trim() : 'ArXiv research paper.';
                    // ArXiv's Atom API returns plain http:// URLs (confirmed
                    // via its own feed output) -- Android blocks cleartext
                    // (non-HTTPS) traffic by default since API 28, so every
                    // journal link was failing to load in-app, every time,
                    // regardless of the device. ArXiv itself fully supports
                    // HTTPS at the exact same path, so this is a safe,
                    // source-level rewrite rather than loosening the app's
                    // cleartext policy for anything.
                    const url = idMatch[1].trim().replace(/^http:\/\//, 'https://');
                    const pubDate = publishedMatch ? new Date(publishedMatch[1].trim()).toISOString() : new Date().toISOString();

                    journals.push({
                        title: `[Journal] ${title}`,
                        description: summary.length > 250 ? summary.substring(0, 247) + '...' : summary,
                        url,
                        source: 'ArXiv Research',
                        timestamp: pubDate
                    });
                }
            });

            if (journals.length > 0) {
                await this.updateBuffer('journals', journals, 7);
            }
        } catch (e: any) {
            logger.warn(`⚠️ [Intel] refreshJournals failed: ${e.message}`);
        }
    }

    // Public (was private) — also used by GET /api/novels/read-url, which
    // resolves this lazily for one book at a time, only when the user
    // actually opens it. searchLibrary below deliberately does NOT call
    // this per-result (20 results x an editions.json lookup each would make
    // every search multiple seconds slower for links most results will
    // never need).
    static async getReadableBookUrl(workKey: string): Promise<{ url: string; pdfUrl: string | null; pdfSizeBytes: number | null; status: 'readable' | 'borrow_only' | 'no_scan' }> {
        const catalogUrl = `https://openlibrary.org${workKey}`;
        try {
            const editionsResp = await axios.get(`https://openlibrary.org${workKey}/editions.json`, { timeout: 5000 });
            const editions = editionsResp.data?.entries || [];
            const readable = editions.find((e: any) => e.ocaid);
            // No scanned edition exists anywhere for this work -- a real
            // dead end (nothing to read, not a bug), not the same as the
            // borrow-gated case below. Surfaced honestly rather than
            // silently dumping the user on OpenLibrary's bibliographic-only
            // page with no explanation of why there's nothing to read there.
            if (!readable) return { url: catalogUrl, pdfUrl: null, pdfSizeBytes: null, status: 'no_scan' };

            const ocaid = readable.ocaid;
            const viewerUrl = `https://archive.org/details/${ocaid}`;
            const pdf = await this.getOpenPdfForItem(ocaid);
            // A scan exists but isn't freely downloadable (Controlled
            // Digital Lending -- see getOpenPdfForItem's own comment) --
            // archive.org/details IS the real page, it just shows a
            // "Borrow" gate (free account, no payment) rather than
            // immediate access, which otherwise looks indistinguishable
            // from a broken/pointless link.
            return { url: viewerUrl, pdfUrl: pdf?.url ?? null, pdfSizeBytes: pdf?.sizeBytes ?? null, status: pdf ? 'readable' : 'borrow_only' };
        } catch (e: any) {
            return { url: catalogUrl, pdfUrl: null, pdfSizeBytes: null, status: 'no_scan' };
        }
    }

    /**
     * A PDF file existing in an Archive.org item's file list does NOT mean
     * it's actually downloadable — confirmed directly (not assumed): most
     * OpenLibrary-linked scans carry `access-restricted-item: true`
     * (Controlled Digital Lending — a "Text PDF" is LISTED but 401s without
     * an active borrow session tied to a real archive.org account, which
     * this app has no way to hold). Genuinely open items do exist (older
     * pre-lending-era scans, e.g. the digitallibraryindia collection) and
     * do serve a real 200 `application/pdf` — but only when
     * access-restricted-item is unset. Prefers the OCR'd "Text PDF" variant
     * over "Image Container PDF" (typically far larger, scanned-image-only)
     * when both exist.
     */
    private static async getOpenPdfForItem(ocaid: string): Promise<{ url: string; sizeBytes: number } | null> {
        try {
            const metaResp = await axios.get(`https://archive.org/metadata/${ocaid}`, { timeout: 6000 });
            const meta = metaResp.data?.metadata;
            if (meta?.['access-restricted-item']) return null;

            const files: any[] = metaResp.data?.files || [];
            const pdfFiles = files.filter(f => typeof f.name === 'string' && f.name.toLowerCase().endsWith('.pdf'));
            const textPdf = pdfFiles.find(f => f.format === 'Text PDF');
            const anyPdf = textPdf || pdfFiles.find(f => f.format === 'Image Container PDF') || pdfFiles[0];
            if (!anyPdf) return null;

            return {
                url: `https://archive.org/download/${ocaid}/${anyPdf.name}`,
                sizeBytes: Number(anyPdf.size) || 0
            };
        } catch (e: any) {
            return null;
        }
    }

    /**
     * Searchable ebook archive — OpenLibrary's own search index, not limited
     * to the small daily-pick buffer refreshLiterature populates. Lightweight
     * on purpose: no editions.json lookup per result (see getReadableBookUrl's
     * comment above) — the client resolves a specific book's readable link
     * only when the user opens it, via GET /api/novels/read-url.
     */
    static async searchLibrary(query: string): Promise<any[]> {
        const response = await axios.get('https://openlibrary.org/search.json', {
            params: { q: query, limit: 20, fields: 'key,title,author_name,first_publish_year,cover_i' },
            timeout: 10000
        });
        const docs = response.data?.docs || [];
        return docs.map((d: any) => ({
            workKey: d.key,
            title: d.title,
            author: (d.author_name || []).join(', ') || 'Unknown Author',
            year: d.first_publish_year || null,
            imageUrl: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : null,
            catalogUrl: `https://openlibrary.org${d.key}`
        }));
    }

    private static async refreshLiterature() {
        try {
            // Once-per-calendar-day, same reasoning as refreshWiki just above:
            // this ran on the hourly refreshGlobalIntel cadence fetching 8 new
            // random books every hour (up to 192/day), which is "a constantly
            // rotating library browse," not the "one or few a day" daily pick
            // that's actually wanted. Real content either way (OpenLibrary
            // metadata + a link to a readable Archive.org scan when one
            // exists) — this only changes how often a NEW pick appears, not
            // where the content comes from.
            if (await this.alreadyRefreshedToday('novels')) return;

            // Deterministic day-of-rotation, not random pick — a fully
            // random choice from a 14-subject pool meant the newer, more
            // niche subjects below (game theory, art history, etc.) could
            // go weeks without ever actually coming up. Cycling by day
            // guarantees every subject in this list gets its real turn on
            // a predictable schedule instead of leaving it to chance. All
            // 4 new slugs verified directly against OpenLibrary's subjects
            // API before adding (real work counts: game_theory 2466,
            // art_history 1573, probability 474, cognitive_psychology
            // 2730) — cognitive_bias itself only had 3 works, too thin to
            // reliably return anything, so cognitive_psychology stands in
            // for "cognitive bias history and psychology."
            const subjects = [
                'science_fiction', 'fantasy', 'mystery', 'history', 'technology', 'thriller',
                'biography', 'adventure', 'classics', 'philosophy',
                'game_theory', 'cognitive_psychology', 'art_history', 'probability'
            ];
            const dayIndex = Math.floor(Date.now() / 86400000);
            const randomSubject = subjects[dayIndex % subjects.length];
            const randomOffset = Math.floor(Math.random() * 15);

            // Was limit:3 with no readability check -- getReadableBookUrl
            // silently fell back to OpenLibrary's bare catalog/metadata page
            // (no actual book content) whenever a work had no scanned
            // edition on Archive.org, which is most newer/copyrighted
            // titles. The feed showed a real title either way, so this read
            // as "populates fine, but clicking it isn't the real book" --
            // confirmed exactly that. Over-fetching a wider candidate pool
            // and keeping only ones that actually resolve to a real
            // Archive.org scan means every novel shown is genuinely
            // clickable, not a coin flip.
            const response = await axios.get(`https://openlibrary.org/subjects/${randomSubject}.json`, {
                params: { limit: 15, offset: randomOffset },
                timeout: 10000
            });
            const works = response.data?.works || [];
            const candidates = await Promise.all(works.map(async (w: any) => {
                const resolved = await this.getReadableBookUrl(w.key);
                // Was resolved.url.includes('archive.org/details/') -- true
                // for BOTH freely-readable and borrow-only items (both use
                // that same URL pattern), so this was letting borrow-gated
                // books through as if they were freely readable. status is
                // the precise signal now that getReadableBookUrl exposes it.
                return { w, url: resolved.url, isReadable: resolved.status === 'readable' };
            }));
            const readableOnly = candidates.filter(c => c.isReadable).slice(0, 3);

            const novels = readableOnly.map(({ w, url }) => {
                const authors = (w.authors || []).map((a: any) => a.name).join(', ') || 'Unknown Author';
                return {
                    title: `[Novel] ${w.title}`,
                    description: `Author: ${authors}. Subject: ${randomSubject.replace('_', ' ')}.`,
                    url,
                    imageUrl: w.cover_id ? `https://covers.openlibrary.org/b/id/${w.cover_id}-M.jpg` : null,
                    source: 'OpenLibrary',
                    timestamp: new Date().toISOString()
                };
            });

            if (novels.length > 0) {
                // maxAgeDays=1 to match the daily gate above — today's picks
                // only, not several days stacked together before aging out.
                await this.updateBuffer('novels', novels, 1);
            }
        } catch (e: any) {
            logger.warn(`⚠️ [Intel] refreshLiterature failed: ${e.message}`);
        }
    }

    /**
     * PROACTIVE WEATHER ENGINE
     */
    static async refreshProactiveWeather() {
        logger.info('🌦️ Refreshing proactive weather for active users...');
        const activeUsers = await User.findAll({
            where: {
                lastKnownLat: { [Op.ne]: null }
            }
        });

        for (const user of activeUsers) {
            if (user.lastKnownLat && user.lastKnownLon) {
                try {
                    const weather = await getWeatherData(user.lastKnownLat, user.lastKnownLon);
                    user.lastWeatherSummary = weather.summary;
                    user.lastKnownCity = weather.location;
                    if (weather.country) user.lastKnownCountry = weather.country;
                    user.lastLocationUpdate = new Date();
                    await user.save();
                } catch (e: any) {
                    logger.warn(`⚠️ [Intel] refreshProactiveWeather failed for device ${user.deviceId}: ${e.message}`);
                }
            }
        }
    }

    /**
     * Legacy Global Feed (kept for compatibility)
     */
    static async getGlobalFeed() {
        const buffers = await IntelligenceBuffer.findAll();
        let allItems: any[] = [];
        buffers.forEach((buffer: any) => {
            allItems = [...allItems, ...(buffer.items || [])];
        });
        return allItems.sort((a: any, b: any) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
    }
}
