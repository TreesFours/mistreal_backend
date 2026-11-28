/**
 * General AI-chat abuse valve — mirrors domainRateLimiter.ts's exact shape
 * and in-memory caveats (see that file's comment), but applies to the
 * regular /api/chat path, which had NO limit of any kind before this: a
 * single free-tier device could make unlimited requests against the app's
 * own shared Gemini/OpenRouter/HuggingFace/Pollinations free-tier quota.
 * BYOK requests are exempt entirely — that's the user's own key/quota, not
 * ours to protect. Deliberately generous for Pro, same "a genuine heavy
 * user never notices it" intent as the domain limiter.
 */
const WINDOW_MS = parseInt(process.env.CHAT_RATE_LIMIT_WINDOW_MS || '86400000', 10); // 24h
const FREE_MAX_PER_WINDOW = parseInt(process.env.CHAT_RATE_LIMIT_FREE_MAX || '150', 10);
const PRO_MAX_PER_WINDOW = parseInt(process.env.CHAT_RATE_LIMIT_PRO_MAX || '500', 10);

const hits = new Map<string, number[]>();

export interface ChatRateLimitResult {
    blocked: boolean;
    message?: string;
    remaining: number;
    limit: number;
}

export const checkChatRateLimit = (deviceId: string | undefined, isPro: boolean, isByok: boolean): ChatRateLimitResult => {
    if (isByok) return { blocked: false, remaining: -1, limit: -1 }; // -1 = unlimited, client treats as "no cap to show"
    if (!deviceId) return { blocked: false, remaining: FREE_MAX_PER_WINDOW, limit: FREE_MAX_PER_WINDOW };

    const limit = isPro ? PRO_MAX_PER_WINDOW : FREE_MAX_PER_WINDOW;
    const now = Date.now();
    const windowStart = now - WINDOW_MS;
    const recent = (hits.get(deviceId) || []).filter((t) => t > windowStart);

    if (recent.length >= limit) {
        return {
            blocked: true,
            message: `You've reached today's free AI limit (${limit} messages). It resets in about 24 hours${isPro ? '' : ', or upgrade to Pro for a higher limit'}.`,
            remaining: 0,
            limit
        };
    }

    recent.push(now);
    hits.set(deviceId, recent);
    return { blocked: false, remaining: limit - recent.length, limit };
};
