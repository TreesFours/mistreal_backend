import axios from 'axios';
import logger from '../utils/logger';

/**
 * Pexels Videos API — free, licensed (free for any use including
 * commercial, per Pexels' own license terms), real downloadable MP4 files.
 * The legitimate answer to "search online videos to import into the
 * editor" now that YouTube is confirmed off the table (no real downloadable
 * file, ToS-prohibited to extract one).
 *
 * UNVERIFIED against live docs this session — a tool outage blocked
 * re-confirming the exact endpoint/response shape against Pexels' current
 * documentation page. This is built from Pexels' well-known, long-stable
 * API shape (base `https://api.pexels.com/videos/search`, raw API key in
 * the `Authorization` header with no "Bearer" prefix, `video_files[]` with
 * `width`/`height`/`link`/`quality`/`file_type`) — flagged here rather than
 * asserted correct. Confirm with one real search call once PEXELS_API_KEY
 * is set, before relying on this in production.
 */
const PEXELS_VIDEOS_SEARCH_URL = 'https://api.pexels.com/videos/search';

export interface PexelsVideoResult {
    id: number;
    thumbnailUrl: string;
    durationSeconds: number;
    width: number;
    height: number;
    downloadUrl: string;
}

export const searchPexelsVideos = async (query: string): Promise<{ success: true; items: PexelsVideoResult[] } | { success: false; error: string }> => {
    const apiKey = process.env.PEXELS_API_KEY;
    if (!apiKey) return { success: false, error: 'Online video search is not configured on this server.' };

    try {
        const response = await axios.get(PEXELS_VIDEOS_SEARCH_URL, {
            headers: { Authorization: apiKey },
            params: { query, per_page: 15 },
            timeout: 10000
        });
        const items: PexelsVideoResult[] = (response.data?.videos || [])
            .map((v: any) => {
                // Prefer a real, moderate resolution (around 720p) over
                // always grabbing the largest file — a video editor pass
                // doesn't need 4K source footage, and smaller files
                // download faster on a slow/low-spec device.
                const files: any[] = v.video_files || [];
                const preferred = files.find((f) => f.height != null && f.height <= 720 && f.height >= 480)
                    || files.find((f) => f.file_type === 'video/mp4')
                    || files[0];
                if (!preferred?.link) return null;
                return {
                    id: v.id,
                    thumbnailUrl: v.image,
                    durationSeconds: v.duration,
                    width: preferred.width,
                    height: preferred.height,
                    downloadUrl: preferred.link
                };
            })
            .filter((v: PexelsVideoResult | null): v is PexelsVideoResult => v !== null);
        return { success: true, items };
    } catch (e: any) {
        const message = e.response?.data?.error || e.message;
        logger.warn(`⚠️ [Pexels] Search failed for "${query}": ${message}`);
        return { success: false, error: message };
    }
};
