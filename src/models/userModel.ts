import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../db';

export class User extends Model {
    public id!: number;
    // Nullable: when a different account takes over this ANDROID_ID (a
    // reinstall + fresh signup, multiple accounts on one shared phone), this
    // account releases its claim on the device rather than blocking the new
    // one — see userResolver.ts. The account and all its data are untouched;
    // it just stops being "the account on this device."
    public deviceId!: string | null;
    public firebaseUid!: string;
    public isPro!: boolean;
    public subscriptionTier!: string;
    public lastSocialSync!: Date | null;
    public zernioUserToken!: string | null;
    public socialDrafts!: any | null;
    public userName!: string | null;
    public occupation!: string | null;
    public locationTown!: string | null;
    public aiPersona!: string | null;
    public preferences!: any | null;
    public messageCount!: number;
    public lastResetDate!: Date;
    public autoReplyDelay!: number;
    public vipList!: string[];
    public guardianEnabled!: boolean;
    // Deprecated — superseded by the EmergencyContact table (confirm/decline
    // flow, see emergencyRoutes.ts). Column kept in place rather than
    // dropped to avoid a destructive migration; nothing writes to it anymore.
    public emergencyContacts!: any[];
    public connectedPlatforms!: string[];
    public unreadMessagesCount!: number;
    public zernioProfileId!: string | null;
    public lifeGist!: string | null; // Continuity memory for Shadow-Friend

    // 📍 Proactive Intelligence Fields
    public lastKnownLat!: number | null;
    public lastKnownLon!: number | null;
    public lastKnownCity!: string | null;
    public lastKnownCountry!: string | null; // ISO 3166-1 alpha-2, from weather's response — used to localize news
    public lastWeatherSummary!: string | null;
    public lastLocationUpdate!: Date | null;

    // Platform-specific OAuth tokens
    public twitterAccessToken!: string | null;
    public twitterRefreshToken!: string | null;
    public instagramAccessToken!: string | null;
    public whatsappAccessToken!: string | null;
    public whatsappWabaId!: string | null;
    public whatsappPhoneId!: string | null;
    public facebookAccessToken!: string | null;
    public linkedinAccessToken!: string | null;
    public discordAccessToken!: string | null;
    public telegramAccessToken!: string | null;
    public redditAccessToken!: string | null;
    // Native Google OAuth (bypasses Zernio entirely — Zernio has no YouTube
    // upload capability at all). AES-256-GCM encrypted via secretCrypto.ts,
    // unlike the plaintext tokens above — a leaked refresh_token here is
    // standing upload access to the user's real channel, not a short-lived
    // session, so it gets the same protection as BYOK provider keys.
    public youtubeRefreshToken!: string | null;

    // 🔑 Bring-your-own-key AI provider (byokEncryptedKey is AES-256-GCM, never plaintext)
    public byokEnabled!: boolean;
    public byokProviderType!: string | null; // 'openai' | 'anthropic' | 'gemini' | 'openai_compatible'
    public byokEncryptedKey!: string | null;
    public byokBaseUrl!: string | null;
    public byokModelName!: string | null;
    public aiAutoSendEnabled!: boolean;

    // 🎬 Separate BYOK slot for video EDITING (not generation — that's Veo, already
    // wired server-side). No provider offers this in a text-chat-compatible shape,
    // so it's its own slot rather than overloading byokProviderType above — a user
    // might reasonably want ChatGPT for text AND Runway for video at the same time.
    public byokVideoEnabled!: boolean;
    public byokVideoProviderType!: string | null; // 'runway' | 'custom' (generic REST adapter)
    public byokVideoEncryptedKey!: string | null;
    public byokVideoBaseUrl!: string | null;
    public byokVideoModelName!: string | null;

    // 🗣️ Separate BYOK slot for voice CLONING (ElevenLabs) — same shape as
    // byokVideo* above, plus byokVoiceCloneId: unlike video-edit, this
    // provider has a create-once-reuse-many-times artifact (the cloned
    // voice itself) that has to persist across requests, not just a key.
    public byokVoiceEnabled!: boolean;
    public byokVoiceProviderType!: string | null; // 'elevenlabs' | 'custom'
    public byokVoiceEncryptedKey!: string | null;
    public byokVoiceBaseUrl!: string | null;
    public byokVoiceModelName!: string | null;
    public byokVoiceCloneId!: string | null; // the provider's voice_id once a clone has been created

    // 🎨 Which saved AiProviderConfig (if any) handles image/video GENERATION —
    // null means "Our Recommended" (Imagen/Veo). Separate from the byokVideo*
    // fields above, which are specifically for EDITING an existing video, not
    // generating a new one from scratch.
    public activeImageGenConfigId!: number | null;
    public activeVideoGenConfigId!: number | null;
    // Same pattern, for the Live AI Video Avatar feature — null means "use
    // the app's own Pro-gated HeyGen key" instead of a user's BYOK one.
    public activeVideoAvatarConfigId!: number | null;

    // Latest FCM registration token for this device — used to wake a
    // backgrounded/killed app for an incoming call (see
    // callSignalingService.ts). Overwritten wholesale on every refresh,
    // never appended — only one token is ever valid per device at a time.
    public fcmToken!: string | null;
}

User.init({
    deviceId: { type: DataTypes.STRING, allowNull: true, unique: true },
    firebaseUid: { type: DataTypes.STRING, allowNull: true, unique: true },
    isPro: { type: DataTypes.BOOLEAN, defaultValue: false },
    subscriptionTier: { type: DataTypes.STRING, defaultValue: 'free' },
    lastSocialSync: { type: DataTypes.DATE, allowNull: true },
    zernioUserToken: { type: DataTypes.STRING, allowNull: true },
    socialDrafts: { type: DataTypes.JSONB, allowNull: true },
    userName: { type: DataTypes.STRING, allowNull: true },
    occupation: { type: DataTypes.STRING, allowNull: true },
    locationTown: { type: DataTypes.STRING, allowNull: true },
    aiPersona: { type: DataTypes.STRING, allowNull: true, defaultValue: 'Shadow' },
    preferences: { type: DataTypes.JSONB, defaultValue: {} },
    messageCount: { type: DataTypes.INTEGER, defaultValue: 0 },
    lastResetDate: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
    autoReplyDelay: { type: DataTypes.INTEGER, defaultValue: 15 },
    vipList: { type: DataTypes.ARRAY(DataTypes.STRING), defaultValue: [] },
    guardianEnabled: { type: DataTypes.BOOLEAN, defaultValue: false },
    emergencyContacts: { type: DataTypes.JSONB, defaultValue: [] },
    connectedPlatforms: { type: DataTypes.ARRAY(DataTypes.STRING), defaultValue: [] },
    unreadMessagesCount: { type: DataTypes.INTEGER, defaultValue: 0 },
    zernioProfileId: { type: DataTypes.STRING, allowNull: true },
    lifeGist: { type: DataTypes.TEXT, allowNull: true },

    // 📍 Proactive Intelligence Fields
    lastKnownLat: { type: DataTypes.FLOAT, allowNull: true },
    lastKnownLon: { type: DataTypes.FLOAT, allowNull: true },
    lastKnownCity: { type: DataTypes.STRING, allowNull: true },
    lastKnownCountry: { type: DataTypes.STRING, allowNull: true },
    lastWeatherSummary: { type: DataTypes.TEXT, allowNull: true },
    lastLocationUpdate: { type: DataTypes.DATE, allowNull: true },

    // Platform-specific OAuth tokens
    twitterAccessToken: { type: DataTypes.TEXT, allowNull: true },
    twitterRefreshToken: { type: DataTypes.TEXT, allowNull: true },
    instagramAccessToken: { type: DataTypes.TEXT, allowNull: true },
    whatsappAccessToken: { type: DataTypes.TEXT, allowNull: true },
    whatsappWabaId: { type: DataTypes.STRING, allowNull: true },
    whatsappPhoneId: { type: DataTypes.STRING, allowNull: true },
    facebookAccessToken: { type: DataTypes.TEXT, allowNull: true },
    linkedinAccessToken: { type: DataTypes.TEXT, allowNull: true },
    discordAccessToken: { type: DataTypes.TEXT, allowNull: true },
    telegramAccessToken: { type: DataTypes.TEXT, allowNull: true },
    redditAccessToken: { type: DataTypes.TEXT, allowNull: true },
    youtubeRefreshToken: { type: DataTypes.TEXT, allowNull: true },

    // 🔑 Bring-your-own-key AI provider
    byokEnabled: { type: DataTypes.BOOLEAN, defaultValue: false },
    byokProviderType: { type: DataTypes.STRING, allowNull: true },
    byokEncryptedKey: { type: DataTypes.TEXT, allowNull: true },
    byokBaseUrl: { type: DataTypes.STRING, allowNull: true },
    byokModelName: { type: DataTypes.STRING, allowNull: true },
    aiAutoSendEnabled: { type: DataTypes.BOOLEAN, defaultValue: false },

    // 🎬 Separate BYOK slot for video editing (see class field comment above)
    byokVideoEnabled: { type: DataTypes.BOOLEAN, defaultValue: false },
    byokVideoProviderType: { type: DataTypes.STRING, allowNull: true },
    byokVideoEncryptedKey: { type: DataTypes.TEXT, allowNull: true },
    byokVideoBaseUrl: { type: DataTypes.STRING, allowNull: true },
    byokVideoModelName: { type: DataTypes.STRING, allowNull: true },

    // 🗣️ Separate BYOK slot for voice cloning (see class field comment above)
    byokVoiceEnabled: { type: DataTypes.BOOLEAN, defaultValue: false },
    byokVoiceProviderType: { type: DataTypes.STRING, allowNull: true },
    byokVoiceEncryptedKey: { type: DataTypes.TEXT, allowNull: true },
    byokVoiceBaseUrl: { type: DataTypes.STRING, allowNull: true },
    byokVoiceModelName: { type: DataTypes.STRING, allowNull: true },
    byokVoiceCloneId: { type: DataTypes.STRING, allowNull: true },

    activeImageGenConfigId: { type: DataTypes.INTEGER, allowNull: true },
    activeVideoGenConfigId: { type: DataTypes.INTEGER, allowNull: true },
    activeVideoAvatarConfigId: { type: DataTypes.INTEGER, allowNull: true },
    fcmToken: { type: DataTypes.STRING, allowNull: true }
}, {
    sequelize,
    modelName: 'User',
    tableName: 'Users'
});

export class DelayedAction extends Model {
    public id!: number;
    public deviceId!: string;
    public type!: string;
    public platform!: string;
    public content!: string;
    public targetId!: string;
    public executeAt!: Date;
    public status!: string;
}

DelayedAction.init({
    deviceId: { type: DataTypes.STRING, allowNull: false },
    type: { type: DataTypes.STRING, allowNull: false },
    platform: { type: DataTypes.STRING, allowNull: false },
    content: { type: DataTypes.TEXT, allowNull: false },
    targetId: { type: DataTypes.STRING, allowNull: false },
    executeAt: { type: DataTypes.DATE, allowNull: false },
    status: { type: DataTypes.STRING, defaultValue: 'pending' }
}, {
    sequelize,
    modelName: 'DelayedAction',
    tableName: 'DelayedActions'
});

/**
 * 🛰️ INTELLIGENCE BUFFER MODEL
 * Stores the rolling 15 items per category.
 */
export class IntelligenceBuffer extends Model {
    public id!: number;
    public category!: string; // 'news', 'movies', 'novels', 'journals', 'astro'
    public items!: any; // JSON array of 15 items
    public lastUpdated!: Date;
}

IntelligenceBuffer.init({
    category: { type: DataTypes.STRING, allowNull: false, unique: true },
    items: { type: DataTypes.JSONB, defaultValue: [] },
    lastUpdated: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}, {
    sequelize,
    modelName: 'IntelligenceBuffer',
    tableName: 'IntelligenceBuffers'
});

/**
 * 📨 SOCIAL EVENT MODEL
 * Stores messages, comments, and posts from webhooks.
 */
export class SocialEvent extends Model {
    public id!: number;
    public deviceId!: string;
    public platform!: string;
    public type!: string; // 'message', 'comment', 'mention', 'post'
    public externalId!: string; // Platform's own ID
    public senderId!: string;
    public senderName!: string;
    public content!: string;
    public metadata!: any; // JSON for attachments, etc.
    public timestamp!: Date;
    public isRead!: boolean;
}

SocialEvent.init({
    deviceId: { type: DataTypes.STRING, allowNull: false },
    platform: { type: DataTypes.STRING, allowNull: false },
    type: { type: DataTypes.STRING, allowNull: false },
    externalId: { type: DataTypes.STRING, allowNull: false },
    senderId: { type: DataTypes.STRING, allowNull: true },
    senderName: { type: DataTypes.STRING, allowNull: true },
    content: { type: DataTypes.TEXT, allowNull: true },
    metadata: { type: DataTypes.JSONB, defaultValue: {} },
    timestamp: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
    isRead: { type: DataTypes.BOOLEAN, defaultValue: false }
}, {
    sequelize,
    modelName: 'SocialEvent',
    tableName: 'SocialEvents'
});

/**
 * 📣 POST MODEL
 * One Mistreal-side row per post, even when it fans out to multiple
 * platforms at once — this is the piece that didn't exist before: Zernio's
 * own /posts endpoint already accepts a `platforms: [{platform, accountId}, ...]`
 * array and returns ONE unified id for the whole multi-platform post
 * (confirmed against zernio.com's real OpenAPI spec — "one post id
 * represents the entire multi-platform operation"), but nothing in this
 * codebase called it with more than one platform entry before, and nothing
 * stored a single Mistreal record spanning multiple platforms either. This
 * is what lets the feed show one post instead of one per platform, and
 * lets comments from every platform it went to aggregate under it.
 */
export class Post extends Model {
    public id!: string;
    public deviceId!: string;
    public content!: string;
    public mediaUrl!: string | null;
    public platforms!: string[];
    // Zernio's single unified post id for this (possibly multi-platform) post —
    // null if the Zernio call failed outright, in which case this row exists
    // purely as a local record of the attempt.
    public zernioPostId!: string | null;
    public status!: string; // 'success' | 'failed'
    public error!: string | null;
}

Post.init({
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    deviceId: { type: DataTypes.STRING, allowNull: false },
    content: { type: DataTypes.TEXT, allowNull: true },
    mediaUrl: { type: DataTypes.STRING, allowNull: true },
    platforms: { type: DataTypes.JSONB, defaultValue: [] },
    zernioPostId: { type: DataTypes.STRING, allowNull: true },
    status: { type: DataTypes.STRING, defaultValue: 'success' },
    error: { type: DataTypes.TEXT, allowNull: true }
}, {
    sequelize,
    modelName: 'Post',
    tableName: 'Posts'
});

export { sequelize };
