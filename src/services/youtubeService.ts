import axios from 'axios';
import { CachedYoutubeVideo } from '../models/youtubeVideoModel';
import logger from '../utils/logger';

const YOUTUBE_API_BASE = 'https://www.googleapis.com/youtube/v3';

// Parses YouTube's ISO 8601 duration format (e.g. "PT4M13S", "PT1H2M") into
// plain seconds — contentDetails only ever gives it in this form.
const parseIsoDuration = (iso: string | undefined): number | null => {
    if (!iso) return null;
    const match = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso);
    if (!match) return null;
    const hours = Number(match[1] || 0);
    const minutes = Number(match[2] || 0);
    const seconds = Number(match[3] || 0);
    return hours * 3600 + minutes * 60 + seconds;
};

// A handful of curated queries, not user-driven search — search.list costs
// 100 quota units per call against a ~10,000/day default quota, so this list
// stays short and the refresh cadence stays long (see index.ts's worker).
const CURATED_QUERIES = ['technology news', 'science explained', 'world travel', 'cooking recipes'];

// Real, user-driven live search (search.list) -- Player's search was
// previously a free local filter over the curated cache above, which found
// nothing for anything not already cached. Real search costs real quota
// (100 units/call) against the SAME shared ~10,000/day app-wide budget the
// curated refresh above also draws from -- so this tracks total unit spend
// across BOTH, not a separate pool, and is a shared app-wide cap (not
// per-device) since the quota itself is app-wide. Same in-memory
// rolling-window shape as zeroGpuVideoService.ts's daily GPU-second budget.
const SEARCH_UNIT_COST = 100;
const DAILY_QUOTA_BUDGET = parseInt(process.env.YOUTUBE_DAILY_QUOTA_BUDGET || '8000', 10); // leaves headroom under the ~10k default for the curated refresh job
const QUOTA_WINDOW_MS = 24 * 60 * 60 * 1000;
let searchUsageLog: number[] = [];

const hasSearchQuotaRemaining = (): boolean => {
    const now = Date.now();
    const windowStart = now - QUOTA_WINDOW_MS;
    searchUsageLog = searchUsageLog.filter((t) => t > windowStart);
    return searchUsageLog.length * SEARCH_UNIT_COST < DAILY_QUOTA_BUDGET;
};

export interface YoutubeSearchResultItem {
    videoId: string;
    title: string;
    thumbnailUrl?: string;
    channelTitle?: string;
}

export const searchYoutubeLive = async (query: string): Promise<{ success: true; items: YoutubeSearchResultItem[] } | { success: false; error: string }> => {
    const apiKey = process.env.YOUTUBE_API_KEY;
    if (!apiKey) return { success: false, error: 'YouTube search is not configured on this server.' };
    if (!hasSearchQuotaRemaining()) {
        return { success: false, error: 'Live YouTube search has used today\'s quota — try again tomorrow, or search your already-loaded videos.' };
    }
    try {
        searchUsageLog.push(Date.now());
        const response = await axios.get(`${YOUTUBE_API_BASE}/search`, {
            params: { part: 'snippet', q: query, type: 'video', maxResults: 15, key: apiKey }
        });
        const items: YoutubeSearchResultItem[] = (response.data?.items || [])
            .filter((item: any) => item.id?.videoId)
            .map((item: any) => ({
                videoId: item.id.videoId,
                title: item.snippet?.title || 'Untitled',
                thumbnailUrl: item.snippet?.thumbnails?.medium?.url || item.snippet?.thumbnails?.default?.url,
                channelTitle: item.snippet?.channelTitle
            }));
        return { success: true, items };
    } catch (e: any) {
        const message = e.response?.data?.error?.message || e.message;
        logger.warn(`⚠️ [YouTube] Live search failed for "${query}": ${message}`);
        return { success: false, error: message };
    }
};

export const refreshCuratedVideos = async () => {
    const apiKey = process.env.YOUTUBE_API_KEY;
    if (!apiKey) return; // fail-safe — feature just stays empty, never crashes anything

    for (const query of CURATED_QUERIES) {
        try {
            const searchResponse = await axios.get(`${YOUTUBE_API_BASE}/search`, {
                params: {
                    part: 'snippet',
                    q: query,
                    type: 'video',
                    maxResults: 5,
                    key: apiKey
                }
            });

            const videoIds = (searchResponse.data?.items || [])
                .map((item: any) => item.id?.videoId)
                .filter(Boolean);
            if (videoIds.length === 0) continue;

            // videos.list with part=statistics,contentDetails costs only 2
            // units total — still cheap, now also pulls duration + comment count.
            const statsResponse = await axios.get(`${YOUTUBE_API_BASE}/videos`, {
                params: { part: 'snippet,statistics,contentDetails', id: videoIds.join(','), key: apiKey }
            });

            for (const item of statsResponse.data?.items || []) {
                await CachedYoutubeVideo.upsert({
                    videoId: item.id,
                    title: item.snippet?.title || 'Untitled',
                    thumbnailUrl: item.snippet?.thumbnails?.medium?.url || item.snippet?.thumbnails?.default?.url,
                    channelTitle: item.snippet?.channelTitle,
                    publishedAt: item.snippet?.publishedAt,
                    viewCount: item.statistics?.viewCount ? Number(item.statistics.viewCount) : null,
                    likeCount: item.statistics?.likeCount ? Number(item.statistics.likeCount) : null,
                    queryTag: query,
                    description: item.snippet?.description || null,
                    durationSeconds: parseIsoDuration(item.contentDetails?.duration),
                    commentCount: item.statistics?.commentCount ? Number(item.statistics.commentCount) : null
                });
            }
            logger.info(`🎬 [YouTube] Cached ${videoIds.length} videos for query "${query}"`);
        } catch (e: any) {
            logger.warn(`⚠️ [YouTube] Refresh failed for query "${query}": ${e.response?.data?.error?.message || e.message}`);
        }
    }
};

export const getCachedVideos = async (limit: number = 20) => {
    const rows = await CachedYoutubeVideo.findAll({
        order: [['publishedAt', 'DESC']],
        limit
    });
    // Postgres BIGINT columns come back from pg/Sequelize as strings (safe
    // for values beyond Number.MAX_SAFE_INTEGER) — view/like/comment counts
    // never get remotely close to that range, so coercing back to a real
    // number here is safe, and necessary: the client's Long fields fail to
    // deserialize a JSON string, which silently emptied this feed entirely
    // (caught by a bare try/catch with no logging on the client side).
    return rows.map(row => {
        const video = row.toJSON() as any;
        return {
            ...video,
            viewCount: video.viewCount !== null ? Number(video.viewCount) : null,
            likeCount: video.likeCount !== null ? Number(video.likeCount) : null,
            commentCount: video.commentCount !== null ? Number(video.commentCount) : null
        };
    });
};
