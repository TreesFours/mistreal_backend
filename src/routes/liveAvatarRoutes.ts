import { Router, Request, Response } from 'express';
import { getOrCreateUserInternal } from '../utils/userResolver';
import { decrypt } from '../utils/secretCrypto';
import { AiProviderConfig } from '../models/AiProviderConfig';
import { hasAddon } from '../services/addonService';
import { startHeyGenSession, sendHeyGenTurn, endHeyGenSession } from '../services/liveAvatarService';
import logger from '../utils/logger';

/**
 * Live AI Video Avatar — Pro-tier (same 'ai_pro' gate as Veo video gen) or
 * BYOK (AiProviderConfig capability 'video_avatar'). Mounted at
 * /api/live-avatar. The session key never reaches the client — only the
 * LiveKit room url/token from HeyGen's response does, since that's what
 * the Android client actually needs to join the video stream directly.
 */
const router = Router();

const DEFAULT_HEYGEN_AVATAR_ID = process.env.HEYGEN_DEFAULT_AVATAR_ID || '';
const DEFAULT_HEYGEN_VOICE_ID = process.env.HEYGEN_DEFAULT_VOICE_ID || undefined;

/** Resolves which HeyGen-compatible API key to use for this device: app-key (Pro) first, then the user's own BYOK 'video_avatar' config. Mirrors aiService.ts's VIDEO_GEN_MODEL_ID gating shape exactly. */
const resolveApiKey = async (deviceId: string): Promise<{ apiKey: string; avatarId: string; voiceId?: string } | { error: string }> => {
    const hasAiPro = await hasAddon(deviceId, 'ai_pro');
    if (hasAiPro) {
        const appKey = process.env.HEYGEN_API_KEY;
        if (!appKey) return { error: 'Live Avatar is not configured on this server yet.' };
        return { apiKey: appKey, avatarId: DEFAULT_HEYGEN_AVATAR_ID, voiceId: DEFAULT_HEYGEN_VOICE_ID };
    }
    const user = await getOrCreateUserInternal(deviceId, undefined);
    if (user?.activeVideoAvatarConfigId) {
        const config = await AiProviderConfig.findOne({ where: { id: user.activeVideoAvatarConfigId, deviceId, capability: 'video_avatar' } });
        if (config) {
            if (config.providerType !== 'heygen') {
                return { error: `${config.providerType} isn't supported yet for Live Avatar — only HeyGen is wired up today.` };
            }
            // A BYOK user's own key has no per-config voice field today (the
            // schema only has label/providerType/apiKey/baseUrl/modelName,
            // and modelName is already repurposed as the avatar id here) —
            // falls back to the app's default voice env var, which is a
            // reasonable default even on someone else's key.
            return { apiKey: decrypt(config.encryptedKey), avatarId: config.modelName || DEFAULT_HEYGEN_AVATAR_ID, voiceId: DEFAULT_HEYGEN_VOICE_ID };
        }
    }
    return { error: 'Live Avatar is a Mistreal Pro feature — unlock it in Settings, or add your own HeyGen key as a saved provider.' };
};

// In-memory only: which deviceId's session is driven by which key, so
// /turn and /end don't need the key re-sent from the client on every call.
// Resets on server restart — acceptable since a dropped session just needs
// the client to start a new one, same as any other live call.
const activeSessionKeys = new Map<string, string>();

router.post('/session/start', async (req: Request, res: Response) => {
    try {
        const { deviceId } = req.body;
        if (!deviceId) return res.status(400).json({ success: false, error: 'deviceId is required' });

        const resolved = await resolveApiKey(deviceId);
        if ('error' in resolved) return res.status(200).json({ success: false, error: resolved.error });
        if (!resolved.avatarId) return res.status(200).json({ success: false, error: 'No avatar configured for Live Avatar.' });

        const result = await startHeyGenSession(resolved.apiKey, resolved.avatarId, resolved.voiceId);
        if (!result.success) return res.status(200).json({ success: false, error: result.error });

        activeSessionKeys.set(result.session.sessionId, resolved.apiKey);
        res.json({ success: true, sessionId: result.session.sessionId, liveKitUrl: result.session.liveKitUrl, liveKitToken: result.session.liveKitToken });
    } catch (e: any) {
        logger.error(`❌ POST /live-avatar/session/start error: ${e.message}`);
        res.status(200).json({ success: false, error: e.message });
    }
});

router.post('/session/turn', async (req: Request, res: Response) => {
    try {
        const { sessionId, text } = req.body;
        if (!sessionId || !text) return res.status(400).json({ success: false, error: 'sessionId and text are required' });

        const apiKey = activeSessionKeys.get(sessionId);
        if (!apiKey) return res.status(200).json({ success: false, error: 'Unknown or expired session — start a new one.' });

        const result = await sendHeyGenTurn(apiKey, sessionId, text);
        if (!result.success) return res.status(200).json({ success: false, error: result.error });
        res.json({ success: true, durationMs: result.result.durationMs });
    } catch (e: any) {
        logger.error(`❌ POST /live-avatar/session/turn error: ${e.message}`);
        res.status(200).json({ success: false, error: e.message });
    }
});

router.post('/session/end', async (req: Request, res: Response) => {
    try {
        const { sessionId } = req.body;
        if (!sessionId) return res.status(400).json({ success: false, error: 'sessionId is required' });

        const apiKey = activeSessionKeys.get(sessionId);
        if (apiKey) {
            await endHeyGenSession(apiKey, sessionId);
            activeSessionKeys.delete(sessionId);
        }
        res.json({ success: true });
    } catch (e: any) {
        logger.error(`❌ POST /live-avatar/session/end error: ${e.message}`);
        res.status(200).json({ success: false, error: e.message });
    }
});

export default router;
