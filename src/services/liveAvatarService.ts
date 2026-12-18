import axios from 'axios';
import logger from '../utils/logger';

/**
 * HeyGen's Streaming/LiveAvatar session protocol — confirmed via HeyGen's
 * own docs/community threads (no device or real key available in this
 * sandbox to verify end-to-end, flagged honestly): POST /v1/streaming.new
 * creates a session and hands back a LiveKit room url/token; the client
 * joins that LiveKit WebRTC room directly (not proxied through this
 * backend) to receive the avatar's video track; POST /v1/streaming.task
 * drives each turn.
 *
 * Deliberately TEXT-driven, not audio-driven: HeyGen's LITE mode has a
 * reported, unresolved bug where repeatAudio() (feeding your own
 * pre-synthesized audio) produces no visible lip-sync for custom video
 * avatars. Sending `text` instead lets HeyGen's own TTS + lip-sync run,
 * which is the well-tested path — this means HeyGen's own voice speaks for
 * this feature, not this app's VoiceManager/VoiceFxRenderer. That's a real,
 * deliberate trade (not an oversight) — see LiveAvatarScreen.kt's in-app
 * note about it.
 *
 * Only HeyGen is wired up. A BYOK AiProviderConfig row with capability
 * 'video_avatar' and a non-'heygen' providerType gets a clear "not
 * supported yet" error rather than a silently-wrong call shape — Tavus/D-ID
 * have real but different session protocols, not verified here.
 */

const HEYGEN_BASE_URL = 'https://api.heygen.com';

export interface LiveAvatarSession {
    sessionId: string;
    liveKitUrl: string;
    liveKitToken: string;
}

export interface LiveAvatarTurnResult {
    durationMs: number;
}

const heygenHeaders = (apiKey: string) => ({ 'X-Api-Key': apiKey, 'Content-Type': 'application/json' });

export const startHeyGenSession = async (apiKey: string, avatarId: string, voiceId?: string): Promise<{ success: true; session: LiveAvatarSession } | { success: false; error: string }> => {
    try {
        const response = await axios.post(
            `${HEYGEN_BASE_URL}/v1/streaming.new`,
            {
                avatar_id: avatarId,
                version: 'v2',
                // voice_id picks the avatar's TTS voice independent of which
                // avatar face is selected — confirmed via HeyGen's own docs
                // (Stream Speech reference). Omitted entirely rather than
                // sent as undefined/null when not configured, so HeyGen's
                // own avatar-default voice applies.
                ...(voiceId ? { voice: { voice_id: voiceId } } : {})
            },
            { headers: heygenHeaders(apiKey), timeout: 15000 }
        );
        const data = response.data?.data;
        if (!data?.session_id || !data?.url || !data?.access_token) {
            return { success: false, error: 'HeyGen returned an unexpected session response shape.' };
        }
        return {
            success: true,
            session: { sessionId: data.session_id, liveKitUrl: data.url, liveKitToken: data.access_token }
        };
    } catch (e: any) {
        const message = e.response?.data?.message || e.message;
        logger.error(`❌ HeyGen streaming.new error: ${message}`);
        return { success: false, error: message };
    }
};

export const sendHeyGenTurn = async (apiKey: string, sessionId: string, text: string): Promise<{ success: true; result: LiveAvatarTurnResult } | { success: false; error: string }> => {
    try {
        const response = await axios.post(
            `${HEYGEN_BASE_URL}/v1/streaming.task`,
            { session_id: sessionId, text, task_type: 'talk' },
            { headers: heygenHeaders(apiKey), timeout: 15000 }
        );
        return { success: true, result: { durationMs: response.data?.data?.duration_ms ?? 0 } };
    } catch (e: any) {
        const message = e.response?.data?.message || e.message;
        logger.error(`❌ HeyGen streaming.task error: ${message}`);
        return { success: false, error: message };
    }
};

export const endHeyGenSession = async (apiKey: string, sessionId: string): Promise<void> => {
    try {
        await axios.post(`${HEYGEN_BASE_URL}/v1/streaming.stop`, { session_id: sessionId }, { headers: heygenHeaders(apiKey), timeout: 10000 });
    } catch (e: any) {
        logger.error(`❌ HeyGen streaming.stop error: ${e.message}`);
    }
};
