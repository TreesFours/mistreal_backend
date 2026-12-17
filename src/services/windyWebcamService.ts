import axios from 'axios';
import logger from '../utils/logger';

/**
 * Real public webcams via Windy's Webcams API v3 — replaces the earlier
 * liveCamService.ts, which hardcoded a handful of fabricated stream URLs
 * (stream.openwebcam.org isn't a real service) that were never actually
 * wired to any screen. Confirmed against Windy's own docs: free-tier image
 * URLs are token-secured and expire after 10 minutes, so this always fetches
 * fresh from Windy rather than caching/persisting URLs locally.
 */
export interface WindyWebcamSummary {
    id: string;
    title: string;
    location: string | null;
    previewImageUrl: string;
}

const WINDY_LIST_URL = 'https://api.windy.com/webcams/api/v3/webcams';

export const listWindyWebcams = async (offset: number, limit: number): Promise<{ webcams: WindyWebcamSummary[]; total: number }> => {
    const apiKey = process.env.WINDY_API_KEY;
    if (!apiKey) {
        logger.warn('⚠️ WINDY_API_KEY not configured — public webcams unavailable');
        return { webcams: [], total: 0 };
    }
    try {
        const response = await axios.get(WINDY_LIST_URL, {
            headers: { 'x-windy-api-key': apiKey },
            params: { offset, limit, include: 'images,location' },
            timeout: 8000
        });
        const raw: any[] = response.data?.webcams ?? [];
        const webcams: WindyWebcamSummary[] = raw
            .map((w: any) => {
                const loc = w.location;
                const locationLabel = loc ? [loc.city, loc.region, loc.country].filter(Boolean).join(', ') || null : null;
                // Field names per Windy's documented v3 image object shape
                // (images.current.preview/thumbnail) — not live-verified in
                // this sandbox (no API key available here), so fall back
                // across a couple of plausible shapes rather than assuming
                // exactly one is right.
                const previewImageUrl: string | undefined =
                    w.images?.current?.preview ?? w.images?.current?.thumbnail ?? w.images?.preview?.[0]?.url;
                if (!previewImageUrl) return null;
                return {
                    id: `windy_${w.webcamId ?? w.id}`,
                    title: w.title || 'Live Webcam',
                    location: locationLabel,
                    previewImageUrl
                };
            })
            .filter((w): w is WindyWebcamSummary => w !== null);
        return { webcams, total: response.data?.total ?? webcams.length };
    } catch (e: any) {
        logger.error(`❌ Windy webcams fetch error: ${e.message}`);
        return { webcams: [], total: 0 };
    }
};
