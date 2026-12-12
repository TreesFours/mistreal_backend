import logger from '../utils/logger';

/**
 * Free video/animation generation via a public Hugging Face ZeroGPU Space --
 * a genuinely different protocol from Pollinations/HuggingFace's plain REST
 * calls (confirmed: Gradio's client, queue-based, GPU-time-reservation
 * quota). This is the only free video path left after Hugging Face's own
 * Inference API stopped being free (confirmed directly -- a keyless call to
 * router.huggingface.co now 401s).
 *
 * Target Space: Lightricks/ltx-video-distilled -- confirmed live and public
 * (checked its own /config endpoint directly, not guessed), maintainer-run
 * (Lightricks is LTX-Video's own creator org, not a random community demo).
 * Its text_to_video endpoint's exact positional input order (13 args) was
 * read directly from that Space's /config -- see the comment on each
 * argument below.
 *
 * Quota: ZeroGPU reserves GPU time per call (60s is the documented default
 * reservation unless a Space author configured otherwise -- this Space's
 * own reservation wasn't independently confirmed, so ASSUMED_GPU_SECONDS_PER_CALL
 * is an estimate, not a verified number) against a free Hugging Face
 * account's roughly 5-minutes/day allowance -- shared across every user of
 * this app, not per-user. Deliberately NOT wired into the automatic
 * illustration flow (aiService.ts's [INLINE_MEDIA] tag) -- only fires when a
 * user explicitly asks for an animation.
 *
 * UNVERIFIED end-to-end: a real generation call costs real shared quota and
 * takes real time, so this hasn't been exercised against the live Space from
 * this session -- the response-shape extraction below is a best-effort
 * guess at the Gradio client's typical file-output shape, flagged here
 * rather than assumed correct. Confirm on a real device/call before relying
 * on it.
 */
const SPACE_ID = 'Lightricks/ltx-video-distilled';
const ASSUMED_GPU_SECONDS_PER_CALL = parseInt(process.env.ZEROGPU_ASSUMED_SECONDS_PER_CALL || '60', 10);
const DAILY_GPU_SECONDS_BUDGET = parseInt(process.env.ZEROGPU_DAILY_SECONDS_BUDGET || '300', 10); // ~5 min/day, shared app-wide
const WINDOW_MS = 24 * 60 * 60 * 1000;

let usageLog: number[] = [];

const hasQuotaRemaining = (): boolean => {
    const now = Date.now();
    const windowStart = now - WINDOW_MS;
    usageLog = usageLog.filter((t) => t > windowStart);
    return usageLog.length * ASSUMED_GPU_SECONDS_PER_CALL < DAILY_GPU_SECONDS_BUDGET;
};

export interface ZeroGpuVideoResult {
    success: boolean;
    videoUrl?: string;
    error?: string;
}

export const generateFreeAnimation = async (prompt: string): Promise<ZeroGpuVideoResult> => {
    if (!hasQuotaRemaining()) {
        return { success: false, error: 'Free animation quota used up for today — try again tomorrow.' };
    }

    try {
        // Dynamic import -- @gradio/client is ESM-only, this backend is
        // CommonJS (same reason other ESM-only deps in this codebase use
        // dynamic import rather than a top-level one).
        const { Client } = await import('@gradio/client');
        const hfToken = process.env.HUGGINGFACE_API_KEY;
        const client = await Client.connect(SPACE_ID, hfToken ? { hf_token: hfToken as `hf_${string}` } : undefined);

        const result: any = await client.predict('/text_to_video', [
            prompt,                                                          // Prompt
            'worst quality, inconsistent motion, blurry, jitter, distorted',  // Negative Prompt
            null,                                                             // image_n -- unused for text-to-video
            null,                                                             // video_n -- unused for text-to-video
            512,                                                              // Height
            704,                                                              // Width
            'text-to-video',                                                 // task
            3,                                                                // Video Duration (seconds) -- short, keeps real GPU time down
            9,                                                                // Frames to use from input video -- irrelevant for text-to-video
            42,                                                               // Seed
            true,                                                             // Randomize Seed
            1,                                                                // Guidance Scale (CFG)
            true                                                              // Improve Texture (multi-scale)
        ]);

        usageLog.push(Date.now());

        const output = result?.data?.[0];
        const videoUrl: string | undefined = output?.video?.url || output?.url || (typeof output === 'string' ? output : undefined);
        if (!videoUrl) {
            return { success: false, error: 'The animator returned no video.' };
        }
        return { success: true, videoUrl };
    } catch (e: any) {
        logger.error(`❌ ZeroGPU video generation failed: ${e.message}`);
        return { success: false, error: `Free animation unavailable right now: ${e.message}` };
    }
};
