/** 🛡️ AI SYSTEM PROTOCOL 🛡️
 * SOURCE OF TRUTH: master_system_map.artifact.md
 *
 * 🚀 FUNCTIONAL PIPELINE:
 * [Input]  <- Mobile App API requests (Chat, Social Sync, Weather, Map Data)
 * [Process] <- Orchestrates AI services, Social APIs, Stripe, and Intelligence Buffers
 * [Output] -> JSON responses to Frontend; persists location and social state in DB
 *
 * ⚠️ MANDATORY: Never delete history. Only ADD updates/fixes to the Master Map table.
 */
import express, { Request, Response, NextFunction } from 'express';
import path from 'path';
import http from 'http';
import { Server as SocketIOServer } from 'socket.io';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import multer from 'multer';
import dotenv from 'dotenv';
import { Op } from 'sequelize';
import { getAiResponse, getAvailableModels, extractImageData, extractAttachmentData, extractAudioData, extractVideoData, DOMAIN_PROVIDER_IDS } from './services/aiService';
import { getSocialSummary, createConnectSession, sendSocialAction } from './services/socialService';
import { getWeatherData, getWeatherForCity } from './services/weatherService';
import { getDetailedAstroData } from './services/astroService';
import { IntelligenceService } from './services/intelligenceService';
import { getLiveDisasters } from './services/disasterService';
import { getNearbyPlaces } from './services/discoveryService';
import { User, DelayedAction, IntelligenceBuffer, Post } from './models/userModel'; // Post imported for Sequelize registration — table is created by sequelize.sync below
import { PinnedIntel } from './models/PinnedIntel';
import { SocialToken } from './models/SocialToken';
import { EmailMessage } from './models/EmailMessage'; // imported for Sequelize registration — table is created by sequelize.sync below
import { AiProviderConfig } from './models/AiProviderConfig'; // same — registration only
import { Business } from './models/businessModel'; // same — registration only
import { BusinessItem } from './models/businessItemModel'; // same — registration only
import { Ad, AdEvent } from './models/adModel'; // same — registration only
import { sendMonthlyReportEmail } from './utils/mailer';
import { CommunityPost } from './models/communityModel'; // same — registration only
import { CachedYoutubeVideo } from './models/youtubeVideoModel'; // same — registration only
import { refreshCuratedVideos, getCachedVideos, searchYoutubeLive } from './services/youtubeService';
import { searchPexelsVideos } from './services/pexelsService';
import { sequelize } from './db';
import { verifyPurchase } from './services/googlePlayService';
import socialRoutes from './routes/socialRoutes';
import webhookRoutes from './routes/webhookRoutes';
import businessRoutes from './routes/businessRoutes';
import advertRoutes from './routes/advertRoutes';
import { Advert } from './models/Advert'; // imported for Sequelize registration — table is created by sequelize.sync below
import cameraRoutes from './routes/cameraRoutes';
import { CameraProfile } from './models/CameraProfile'; // imported for Sequelize registration — table is created by sequelize.sync below
import adsRoutes from './routes/adsRoutes';
import meetupRoutes, { sweepSilentMeetups } from './routes/meetupRoutes';
import reviewRoutes from './routes/reviewRoutes';
import cloudStorageRoutes from './routes/cloudStorageRoutes';
import needRoutes from './routes/needRoutes';
import adRoutes from './routes/adRoutes';
import { ZernioAdapter } from './services/socialPlatforms/zernioAdapter';
import { getLocationPhoto } from './services/locationPhotoService';
import { ZERNIO_SUBSCRIBED_EVENTS } from './services/webhookService';
import userRoutes from './routes/userRoutes';
import { validate, chatSchema, socialActionSchema, userSettingsSchema } from './middleware/validationMiddleware';
import { getOrCreateUserInternal } from './utils/userResolver';
import { checkChatRateLimit } from './utils/chatRateLimiter';
import { getStoredMedia } from './utils/mediaStore';
import aiProviderRoutes from './routes/aiProviderRoutes';
import emergencyRoutes from './routes/emergencyRoutes';
import jamRoutes from './routes/jamRoutes';
import { JamReport } from './models/JamReport'; // imported for Sequelize registration — table is created by sequelize.sync below
import emailRoutes from './routes/emailRoutes';
import emailAccountRoutes from './routes/emailAccountRoutes';
import { EmailAccountConfig } from './models/EmailAccountConfig'; // imported for Sequelize registration — table is created by sequelize.sync below
import marketRoutes from './routes/marketRoutes';
import gameRoutes from './routes/gameRoutes';
import { Game } from './models/Game';
import { checkAlerts as checkMarketAlerts } from './services/marketDataService';
import { MarketAlert } from './models/MarketAlert'; // imported for Sequelize registration — table is created by sequelize.sync below
import { EmergencyContact } from './models/EmergencyContact'; // same — registration only
import { EmergencyAlert } from './models/EmergencyAlert'; // same — registration only
import { EmergencyAlertResponse } from './models/EmergencyAlertResponse'; // same — registration only
import { MeetupProposal } from './models/MeetupProposal'; // same — registration only
import { MeetupConfirmation } from './models/MeetupConfirmation'; // same — registration only
import { ComfortMeetConfirmation } from './models/ComfortMeetConfirmation'; // same — registration only
import { Review } from './models/Review'; // same — registration only
import { ReviewThreadMessage } from './models/ReviewThreadMessage'; // same — registration only
import { ReviewThreadParticipant } from './models/ReviewThreadParticipant'; // same — registration only
import { ReviewThreadInvite } from './models/ReviewThreadInvite'; // same — registration only
import { CloudStorageConfig } from './models/CloudStorageConfig'; // same — registration only
import { UserSkill } from './models/UserSkill'; // same — registration only
import { NeedPost } from './models/NeedPost'; // same — registration only
import { AdCampaign } from './models/AdCampaign'; // same — registration only
import { UserAddon } from './models/UserAddon';
import { getAddonCatalog, getAddonByPlayProductId } from './services/addonCatalog';
import { getTravelModeCatalog } from './services/travelModeCatalog';
import { recomputeIsPro, hasAddon } from './services/addonService';
import { createCheckoutSession, handleStripeWebhook, createBillingPortalSession } from './services/stripeService';
import { WatchSession } from './models/WatchSession'; // imported for Sequelize registration — table is created by sequelize.sync below
import { registerWatchSignaling } from './services/watchSignalingService';
import { registerCallSignaling } from './services/callSignalingService';
import { renderWatchViewerPage } from './utils/watchViewerPage';
import logger from './utils/logger';

dotenv.config();

const app = express();
const httpServer = http.createServer(app);
// Watch Hub (live screencast/share) signaling — pure relay, no video/audio
// ever passes through this process. A dedicated '/watch' namespace (set up
// in watchSignalingService.ts) keeps it isolated from any other future use
// of Socket.IO on this same server.
const io = new SocketIOServer(httpServer, { cors: { origin: '*' } });
registerWatchSignaling(io);
// 1:1 call signaling (its own '/call' namespace) — see callSignalingService.ts.
registerCallSignaling(io);
// Live AI voice+video relay (the raw-audio relay to Gemini's Live API) was
// removed — OpenRouter has no bidirectional-audio-streaming API at all, for
// any model, so this was rebuilt client-side as a turn-based voice flow
// (record -> on-device transcribe -> normal chat pipeline -> speak reply)
// instead, which needs no server relay at all. See ChatViewModel.kt's
// startLiveVoiceMode/stopLiveVoiceMode.
const port = process.env.PORT || 3000;
const DATABASE_URL = process.env.DATABASE_URL;
const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 15 * 1024 * 1024 } // 15MB tactical limit
});

// One-time catalog seed — the admin-key POST /games route is the only
// other insert path, and nothing had ever used it, so Browse Games was
// permanently empty. Only runs when the table is actually empty, so an
// admin's own later additions (or deletions) are never overwritten.
const seedGamesIfEmpty = async () => {
    try {
        const count = await Game.count();
        if (count > 0) {
            // Update existing records with thumbnails if missing
            await Game.update(
                { thumbnailUrl: 'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=400' },
                { where: { title: '2048', thumbnailUrl: null } }
            );
            await Game.update(
                { thumbnailUrl: 'https://images.unsplash.com/photo-1550745165-9bc0b252726f?w=400' },
                { where: { title: 'Tetris', thumbnailUrl: null } }
            );
            await Game.update(
                { thumbnailUrl: 'https://images.unsplash.com/photo-1529699211952-734e80c4d42b?w=400' },
                { where: { title: 'Chess', thumbnailUrl: null } }
            );
            await seedAirforceAssaultIfMissing();
            await seedAdventureRunnerIfMissing();
            return;
        }

        await Game.bulkCreate([
            { title: '2048', description: 'Slide numbered tiles to merge them into 2048.', category: 'Puzzle', sourceType: 'external', externalUrl: 'https://play2048.co/', thumbnailUrl: 'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=400' },
            { title: 'Tetris Arcade', description: 'The classic falling-block puzzle game.', category: 'Arcade', sourceType: 'external', externalUrl: 'https://tetris.com/play-tetris', thumbnailUrl: 'https://images.unsplash.com/photo-1550745165-9bc0b252726f?w=400' },
            { title: 'Pac-Man Classic', description: 'Navigate the maze, eat dots, and outsmart ghosts.', category: 'Action', sourceType: 'external', externalUrl: 'https://freepacman.org/', thumbnailUrl: 'https://images.unsplash.com/photo-1579373903781-fd5c0c30c4cd?w=400' },
            { title: 'Space Invaders', description: 'Defend Earth against invading alien armadas.', category: 'Action', sourceType: 'external', externalUrl: 'https://freeinvaders.org/', thumbnailUrl: 'https://images.unsplash.com/photo-1511512578047-dfb367046420?w=400' },
            { title: 'Doom HTML5', description: 'Classic 3D first-person shooter in browser.', category: 'Action', sourceType: 'external', externalUrl: 'https://silveiraneto.net/doom/', thumbnailUrl: 'https://images.unsplash.com/photo-1542751371-adc38448a05e?w=400' },
            { title: 'Slither.io', description: 'Grow your snake, avoid the others.', category: 'Arcade', sourceType: 'external', externalUrl: 'https://slither.io/', thumbnailUrl: 'https://images.unsplash.com/photo-1614680376593-902f749f71c3?w=400' },
            { title: 'Chess Master', description: 'Play chess against AI or real opponents.', category: 'Strategy', sourceType: 'external', externalUrl: 'https://lichess.org/', thumbnailUrl: 'https://images.unsplash.com/photo-1529699211952-734e80c4d42b?w=400' },
            { title: 'Super Mario HTML5', description: 'Run, jump, and collect coins in Super Mario.', category: 'Arcade', sourceType: 'external', externalUrl: 'https://supermarioplay.com/', thumbnailUrl: 'https://images.unsplash.com/photo-1607604276583-eef5d076aa5f?w=400' }
        ]);
        await seedAirforceAssaultIfMissing();
        await seedAdventureRunnerIfMissing();
        console.log('✅ Seeded initial rich games catalog with images & action games');
    } catch (err: any) {
        console.error('❌ Game seed failed:', err.message);
    }
};

// Our own hosted game (real-time 3D via Three.js, served from
// /games-static/airforce-assault) — findOrCreate so re-running this on
// every boot never duplicates it, same idempotency the thumbnail backfill
// above already relies on.
const seedAirforceAssaultIfMissing = async () => {
    try {
        await Game.findOrCreate({
            where: { hostedSlug: 'airforce-assault' },
            defaults: {
                title: 'Airforce Assault',
                description: 'Hold the ground line against a falling drone/mine assault, then take to the sky to finish the enemy base. Switch between 4 pilots on the fly.',
                category: 'Action',
                sourceType: 'hosted',
                hostedSlug: 'airforce-assault',
                thumbnailUrl: null
            }
        });
    } catch (err: any) {
        console.error('❌ Airforce Assault seed failed:', err.message);
    }
};

// The app's first genuinely native game (no WebView, no externalUrl/
// hostedSlug at all) — findOrCreate keyed on title since 'native' rows have
// no other unique field to key on, same idempotency as the seed above.
const seedAdventureRunnerIfMissing = async () => {
    try {
        await Game.findOrCreate({
            where: { title: 'Wayfarer', sourceType: 'native' },
            defaults: {
                title: 'Wayfarer',
                description: 'An endless road through a changing world — tap to leap, gather what you find, and see how far the story carries you.',
                category: 'Adventure',
                sourceType: 'native',
                thumbnailUrl: null
            }
        });
    } catch (err: any) {
        console.error('❌ Wayfarer seed failed:', err.message);
    }
};

// "Play PS5/Xbox/high-end PC games on any phone" without us hosting any
// cloud GPU infrastructure ourselves (which would be a real, ongoing
// infra cost, and games we don't have publisher licensing for can't be
// legally run through this app regardless of infra) — each of these opens
// the cloud-gaming service's OWN web client in-app; the user logs in with
// THEIR OWN existing subscription, same "bring your own account/key"
// pattern this app already uses for AI (BYOK). We host nothing, stream
// nothing, and pay nothing for this — it's a convenience shortcut, not a
// managed service.
const seedCloudGamingIfMissing = async () => {
    // Deduped on title, not hostedSlug — these are sourceType 'external'
    // (gameRoutes.ts's resolvePlayUrl ignores hostedSlug entirely for that
    // type), so title is the honest identifier here, not a field that
    // implies something these rows aren't.
    const entries = [
        {
            title: 'GeForce Now',
            description: 'Play your own PC game library in the cloud — requires your own Nvidia GeForce Now account/subscription. Not provided or billed by Mistreal.',
            externalUrl: 'https://play.geforcenow.com/'
        },
        {
            title: 'Xbox Cloud Gaming',
            description: 'Stream Xbox games to your phone — requires your own Xbox Game Pass Ultimate subscription. Not provided or billed by Mistreal.',
            externalUrl: 'https://www.xbox.com/play'
        },
        {
            title: 'Amazon Luna',
            description: 'Stream your Luna game library to your phone — requires your own Amazon Luna subscription. Not provided or billed by Mistreal.',
            externalUrl: 'https://luna.amazon.com/'
        }
    ];
    for (const entry of entries) {
        try {
            await Game.findOrCreate({
                where: { title: entry.title },
                defaults: {
                    title: entry.title,
                    description: entry.description,
                    category: 'Cloud Gaming',
                    sourceType: 'external',
                    externalUrl: entry.externalUrl,
                    thumbnailUrl: null
                }
            });
        } catch (err: any) {
            console.error(`❌ Cloud gaming catalog seed failed (${entry.title}):`, err.message);
        }
    }
};

// "Pull apps from the Play Store list" -- there's no public API for a
// third-party app to browse/embed Google's own catalog (the Play Developer
// API manages YOUR OWN app's listing, not a search over everyone else's),
// so this is the honest equivalent: curated rows whose externalUrl is a
// real Play Store listing, opened via a system intent (see MainActivity.kt)
// instead of our in-app WebView, which can't render Play Store's page
// anyway. A new row here is how this list grows going forward -- same
// server-driven, no-app-update-needed shape as every other game entry.
const seedPlayStoreGamesIfMissing = async () => {
    const entries = [
        { title: 'Among Us', description: 'Find the impostor before the crew is wiped out.', packageId: 'com.innersloth.spacemafia' },
        { title: 'Subway Surfers', description: 'Endless runner — dodge trains, grind rails, outrun the inspector.', packageId: 'com.kiloo.subwaysurf' },
        { title: 'Candy Crush Saga', description: 'Match-three puzzle, thousands of levels.', packageId: 'com.king.candycrushsaga' },
        { title: 'Clash of Clans', description: 'Build a village, train an army, raid other players.', packageId: 'com.supercell.clashofclans' }
    ];
    for (const entry of entries) {
        try {
            await Game.findOrCreate({
                where: { title: entry.title },
                defaults: {
                    title: entry.title,
                    description: entry.description,
                    category: 'Play Store',
                    sourceType: 'external',
                    externalUrl: `https://play.google.com/store/apps/details?id=${entry.packageId}`,
                    thumbnailUrl: null
                }
            });
        } catch (err: any) {
            console.error(`❌ Play Store catalog seed failed (${entry.title}):`, err.message);
        }
    }
};

// 🗄️ Database Connection
const initDb = async () => {
    if (DATABASE_URL) {
        try {
            // Set Node DNS to prefer IPv4 (Fixes ENETUNREACH on Render)
            const dns = require('dns');
            if (dns.setDefaultResultOrder) {
                dns.setDefaultResultOrder('ipv4first');
            }

            await sequelize.authenticate();

            // The previous fix here (ALTER TYPE ... ADD VALUE IF NOT EXISTS
            // 'hosted') never actually took effect in production — adding a
            // value to a native Postgres enum type can't run inside a
            // transaction block the way Sequelize issues that query, so it
            // kept failing silently on every boot, and Airforce Assault
            // never landed in the live Games table despite
            // seedAirforceAssaultIfMissing() running every time. Converting
            // the column off the enum type entirely (see Game.ts) removes
            // this whole failure class instead of patching around it again.
            // One-time, guarded by information_schema so it's a no-op once
            // already converted; must run before sync() so sync sees a
            // plain-string column already matching the model, not a type it
            // has to reconcile itself.
            try {
                await sequelize.query(`
                    DO $$ BEGIN
                        IF EXISTS (
                            SELECT 1 FROM information_schema.columns
                            WHERE table_name = 'Games' AND column_name = 'sourceType' AND udt_name != 'varchar'
                        ) THEN
                            ALTER TABLE "Games" ALTER COLUMN "sourceType" TYPE VARCHAR(255) USING "sourceType"::text;
                        END IF;
                    END $$;
                `);
            } catch (convErr: any) {
                console.error('❌ Failed to convert Games.sourceType off its enum type:', convErr.message);
            }

            // sequelize.sync({alter:true}) across every model in one call
            // needs enough Postgres shared-memory lock slots to hold every
            // table/index/constraint it touches simultaneously -- confirmed
            // directly from Render's runtime logs: "out of shared memory"
            // aborted init right here, before ANY seed function below ever
            // got a chance to run, on every single boot. That's a real
            // max_locks_per_transaction ceiling, not something a retry or a
            // bigger query fixes, and not something an app can raise on a
            // managed Postgres instance. Syncing one model at a time keeps
            // the peak simultaneous lock count to a single table's worth
            // instead of the whole schema's, which is the actual lever
            // available here.
            // IntelligenceBuffer.category carries a unique constraint, and
            // the shared-memory outage above (fixed by the per-model loop
            // itself) ran for a while before this fix landed -- any boot
            // during that window that got partway through a failed
            // multi-model sync could have left duplicate category rows
            // behind. A duplicate blocks alter:true from ever creating/
            // confirming the unique index on this table again, silently,
            // forever (swallowed by the per-model catch below), which is
            // indistinguishable from the outside from "the buffer is just
            // empty" -- exactly the news/sports symptom this fixes. Keeps
            // the newest row per category; no-op if the table doesn't
            // exist yet or has no duplicates.
            try {
                await sequelize.query(`
                    DO $$ BEGIN
                        IF EXISTS (
                            SELECT 1 FROM information_schema.tables WHERE table_name = 'IntelligenceBuffers'
                        ) THEN
                            DELETE FROM "IntelligenceBuffers" a USING "IntelligenceBuffers" b
                            WHERE a.category = b.category AND a.id < b.id;
                        END IF;
                    END $$;
                `);
            } catch (dedupeErr: any) {
                console.error('❌ Failed to dedupe IntelligenceBuffers.category:', dedupeErr.message);
            }

            for (const model of Object.values(sequelize.models)) {
                try {
                    await model.sync({ alter: true });
                } catch (modelErr: any) {
                    console.error(`❌ Sync failed for model ${model.name}:`, modelErr.message);
                }
            }
            console.log('✅ DB Initialized');

            await seedGamesIfEmpty();
            await seedCloudGamingIfMissing();
            await seedPlayStoreGamesIfMissing();
        } catch (err: any) {
            console.error('❌ DB Init Failed:', err.message);
        }
    }
};

// 🛠️ Global Middleware
app.use(helmet());
app.use(cors());
app.use(morgan('dev'));
app.use(express.json({
    limit: '100mb',
    verify: (req: any, res, buf) => {
        req.rawBody = buf;
    }
}));
app.use(express.urlencoded({ limit: '100mb', extended: true }));

import webcamRoutes from './routes/webcamRoutes';
import liveAvatarRoutes from './routes/liveAvatarRoutes';

// 🔗 Core Routes
app.use('/api/social', socialRoutes);
app.use('/api/webhook', webhookRoutes);
app.use('/api/user', userRoutes); // Combined /api/user/settings and /api/user/platforms
app.use('/api/ai-provider', aiProviderRoutes);
app.use('/api/emergency', emergencyRoutes);
app.use('/api/jams', jamRoutes);
app.use('/api/email', emailRoutes);
app.use('/api/email-account', emailAccountRoutes);
app.use('/api/business', businessRoutes);
app.use('/api/adverts', advertRoutes);
app.use('/api/cameras', cameraRoutes);
// NOT /api/ads — that path is already taken by the self-promotion ad-serving
// system (adRoutes.ts, line above). This is the separate real-campaign
// (Zernio Ads) system; collision would have been silent and ugly to debug.
app.use('/api/ad-campaigns', adsRoutes);
app.use('/api/meetups', meetupRoutes);
app.use('/api/reviews', reviewRoutes);
app.use('/api/cloud-storage', cloudStorageRoutes);
app.use('/api/needs', needRoutes);
app.use('/api/ads', adRoutes);
app.use('/api/markets', marketRoutes);
app.use('/api/games', gameRoutes);
app.use('/api/webcams', webcamRoutes);
app.use('/api/live-avatar', liveAvatarRoutes);
app.use('/games-static', express.static(path.join(__dirname, '../public/games')));

app.get('/', (req, res) => res.send('🚀 Mistreal Backend Running'));
app.get('/health', (req, res) => res.json({ status: 'ok', success: true, timestamp: new Date() }));
app.get('/api/health', (req, res) => res.json({ status: 'ok', success: true, timestamp: new Date() }));

// 🖼️ Short-lived media host — see mediaStore.ts. Lets AI-generated/edited
// images (which only exist as base64 in a chat response) be handed to Zernio
// as a fetchable URL for social DM delivery.
app.get('/media/:id', (req, res) => {
    const media = getStoredMedia(req.params.id);
    if (!media) return res.status(404).send('Not found or expired');
    res.set('Content-Type', media.mimeType);
    res.send(media.buffer);
});

// 📺 Universal Watch Hub viewer — a plain-browser counterpart to
// WatchViewerScreen.kt, so a Watch Hub host can cast to literally any
// device with a browser (a computer, a smart TV, anything), not only
// another Mistreal app. Speaks the exact same watchSignalingService.ts
// '/watch' Socket.IO protocol a native viewer does — join, receive an
// offer, answer, exchange ICE — using the browser's own native
// RTCPeerConnection instead of stream-webrtc-android. No app install, no
// account; the sessionId from WatchHostScreen's share code is the only
// credential needed. Validated as hex since it's echoed into the page.
app.get('/watch/:sessionId', (req, res) => {
    const sessionId = req.params.sessionId;
    if (!/^[a-f0-9]+$/i.test(sessionId)) return res.status(400).send('Invalid session code');
    // helmet()'s default CSP (script-src 'self', no inline) would otherwise
    // silently block this page's inline WebRTC/Socket.IO script — relaxed
    // only on this one route, not globally.
    res.removeHeader('Content-Security-Policy');
    res.set('Content-Type', 'text/html');
    res.send(renderWatchViewerPage(sessionId));
});

// 🧠 AI Chat
app.post('/api/chat', upload.fields([{ name: 'images', maxCount: 5 }, { name: 'audio', maxCount: 1 }, { name: 'video', maxCount: 1 }]), validate(chatSchema), async (req, res) => {
    let { prompt, provider, history, deviceId, firebaseUid, contextMetadata, imageRoles, confirmArchRender, archUnderstanding, videoDurationSeconds, videoAspectRatio, videoResolution, imageStyle } = req.body;
    const files = req.files as { images?: Express.Multer.File[], audio?: Express.Multer.File[], video?: Express.Multer.File[] };

    if (typeof history === 'string') {
        try { history = JSON.parse(history); } catch (e) { history = []; }
    }
    // Parallel to files.images, by position — e.g. ["start","end","character"].
    // Lets Scene Mode's keyframe-conditioned generation know which uploaded
    // image plays which role without needing a separate named field per role.
    if (typeof imageRoles === 'string') {
        try { imageRoles = JSON.parse(imageRoles); } catch (e) { imageRoles = undefined; }
    }
    // Multipart fields always arrive as strings — "true"/"false", never a
    // real boolean, same reason imageRoles needs its own JSON.parse above.
    confirmArchRender = confirmArchRender === true || confirmArchRender === 'true';

    const user = await getOrCreateUserInternal(deviceId, firebaseUid);

    // Nothing capped general chat usage before this — a single free-tier
    // device could make unlimited requests against the shared app-key
    // Gemini/OpenRouter/HuggingFace/Pollinations quota. BYOK is exempt
    // (the user's own key/quota). See chatRateLimiter.ts for the numbers.
    const hasAiPro = deviceId ? await hasAddon(String(deviceId), 'ai_pro') : false;
    const rateLimit = checkChatRateLimit(deviceId, hasAiPro, !!user?.byokEnabled);
    if (rateLimit.blocked) {
        // 200, not 429 — every other error in this route (and most of this
        // backend) reports failure via {success:false, error} in a 200 body,
        // not an HTTP error status. The Android client's retry-on-429 logic
        // (AiRepository.kt) keys off the literal substring "429"/"RATE_LIMIT"
        // in response.error, which is reserved for the upstream AI
        // provider's own rate limit — a real 4xx here would throw an
        // HttpException instead of reaching that logic as a normal
        // ChatResponse at all.
        return res.status(200).json({ success: false, error: rateLimit.message, rateLimited: true });
    }

    if (!prompt && !files?.audio) {
        return res.status(400).json({ success: false, error: 'Prompt or audio is required' });
    }

    // A domain-config flow (Architectural Render etc.) allows PDFs alongside
    // images — every other caller still only ever gets 'image/jpeg' bytes,
    // same as before this existed, so nothing else needs to change.
    const isDomainFlow = provider && DOMAIN_PROVIDER_IDS.has(provider);
    const imageAttachments = (files?.images || []).map((f) =>
        isDomainFlow ? extractAttachmentData(f) : { base64: extractImageData(f), mimeType: 'image/jpeg' });
    const imageDatas = imageAttachments.map((a) => a.base64);
    const imageMimeTypes = imageAttachments.map((a) => a.mimeType);
    const audioData = files?.audio?.[0] ? extractAudioData(files.audio[0]) : undefined;
    const videoData = files?.video?.[0] ? extractVideoData(files.video[0]) : undefined;

    let enhancedPrompt = prompt;
    if (contextMetadata) {
        enhancedPrompt = `[CONTEXT: ${contextMetadata}]\n\nUser Question: ${prompt}`;
    }

    const response = await getAiResponse(
        enhancedPrompt, provider || 'dynamic', history || [], user, imageDatas, audioData, videoData, imageRoles,
        confirmArchRender, archUnderstanding, imageMimeTypes,
        videoDurationSeconds ? parseInt(videoDurationSeconds, 10) : undefined,
        videoAspectRatio || undefined,
        videoResolution || undefined,
        imageStyle || undefined
    );

    // 🛡️ AI NOTE: If you overhaul or fix logic here, log it in the "History & Notes" column of the Master Map.
    res.json(response);
});

// 🔍 Model Catalog — static Free/Premium list. isProOnly is metadata for the
// client to lock/badge against (see getAvailableModels), so this route does
// no per-user lookup.
app.get('/api/models', async (req, res) => {
    const models = await getAvailableModels();
    res.json(models);
});

// 📚 Searchable ebook archive (OpenLibrary) — separate from the small
// daily-pick 'novels' buffer (refreshLiterature), which stays a passive feed
// item; this is the user actively searching for a specific book.
app.get('/api/novels/search', async (req, res) => {
    const { q } = req.query;
    if (!q || typeof q !== 'string') return res.status(400).json({ error: 'q is required' });
    try {
        const results = await IntelligenceService.searchLibrary(q);
        res.json(results);
    } catch (e: any) {
        logger.warn(`⚠️ Novel search warning: ${e.message}`);
        res.status(502).json({ error: 'Library search failed.' });
    }
});

// Resolves one book's readable link (an Archive.org scan if one exists, else
// the OpenLibrary catalog page) — deliberately lazy, called only when the
// user opens a specific search result, not for every result in a search.
app.get('/api/novels/read-url', async (req, res) => {
    const { workKey } = req.query;
    if (!workKey || typeof workKey !== 'string') return res.status(400).json({ error: 'workKey is required' });
    const resolved = await IntelligenceService.getReadableBookUrl(workKey);
    res.json(resolved);
});

// 📱 Legacy Social Routes (kept for backward compatibility, ideally move to socialRoutes)
app.get('/api/social/sync', async (req: Request, res: Response) => {
    const { deviceId } = req.query;
    if (!deviceId) return res.status(400).json({ error: 'deviceId is required' });
    const user = await getOrCreateUserInternal(deviceId as string);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const summary = await getSocialSummary(user, user.isPro || false);
    res.json(summary);
});

// 🌦️ Intelligence Feed
app.get('/api/weather', async (req, res) => {
    const { lat, lon, deviceId, firebaseUid } = req.query;

    // Proactive Cache Lookup
    if (deviceId) {
        const user = await getOrCreateUserInternal(deviceId as string, firebaseUid as string);
        if (user && user.lastWeatherSummary && user.lastLocationUpdate) {
            const lastUpdate = new Date(user.lastLocationUpdate).getTime();
            const now = new Date().getTime();
            // If cache is younger than 30 mins, serve it
            if (now - lastUpdate < 30 * 60 * 1000) {
                return res.json({
                    summary: user.lastWeatherSummary,
                    location: user.lastKnownCity,
                    rainExpected: false, // Could be parsed from summary
                    timeToRain: null
                });
            }
        }
    }

    const weather: any = await getWeatherData(Number(lat), Number(lon));

    // Update User Cache if possible
    if (deviceId && weather.summary !== "Weather unavailable") {
        const user = await getOrCreateUserInternal(deviceId as string, firebaseUid as string);
        if (user) {
            user.lastKnownLat = Number(lat);
            user.lastKnownLon = Number(lon);
            user.lastWeatherSummary = weather.summary;
            user.lastKnownCity = weather.location;
            user.lastLocationUpdate = new Date();
            await user.save();
        }
    }

    // Add Astro Summary to weather response for the top card
    try {
        const astroData = await getDetailedAstroData(Number(lat), Number(lon));
        if (astroData) {
            weather.celestial = {
                moon: astroData.moon,
                planets: astroData.planets
            };
            // Keep legacy fields for backward compatibility if needed,
            // but use structured data for the new UI.
            weather.moonPhase = astroData.moon.phase;
            weather.planets = astroData.planets.filter((p: any) => p.isVisible).map((p: any) => p.name).join(', ');
            weather.moonImageUrl = astroData.moon.imageUrl;
        }
    } catch (e: any) {
        console.warn('⚠️ Celestial enrichment on /api/weather failed (weather itself still returned):', e.message);
    }

    res.json(weather);
});

// Search weather by city name (not the device's own location) — was being
// done entirely client-side via Android's on-device Geocoder before this,
// which depends on a geocoding backend that not every device/OEM build
// actually has, and was never wrapped off the main thread. getWeatherForCity
// already existed in weatherService.ts (real OpenWeatherMap q=city lookup,
// Open-Meteo geocoding+forecast fallback with no key) but was dead code —
// nothing ever called it.
app.get('/api/weather/search', async (req, res) => {
    const city = req.query.city as string | undefined;
    if (!city || !city.trim()) {
        return res.status(400).json({ summary: 'A city name is required.', location: null, rainExpected: false, timeToRain: null });
    }
    const weather = await getWeatherForCity(city.trim());
    res.json(weather);
});

app.get('/api/news', async (req, res) => {
    const { fastLoad, refresh } = req.query;

    if (refresh === 'true') {
        try {
            await IntelligenceService.refreshGlobalIntel();
        } catch (e: any) {
            logger.warn(`⚠️ Live Intel Refresh Error: ${e.message}`);
        }
    }

    const deviceId = (req.query.deviceId || req.body?.deviceId) as string | undefined;
    const firebaseUid = (req.query.firebaseUid || req.body?.firebaseUid) as string | undefined;

    const feed = await IntelligenceService.getInterleavedFeed(firebaseUid, deviceId, fastLoad === 'true');
    return res.json({ articles: feed });
});

// 📌 Intelligence Pinning
app.post('/api/intel/pin', async (req, res) => {
    const { firebaseUid, itemTitle, itemUrl, itemType, metadata } = req.body;
    if (!firebaseUid || !itemTitle) return res.status(400).json({ success: false, error: 'Missing required fields' });

    try {
        await PinnedIntel.findOrCreate({
            where: { firebaseUid, itemTitle },
            defaults: { firebaseUid, itemTitle, itemUrl, itemType, metadata }
        });
        res.json({ success: true });
    } catch (e: any) {
        res.status(500).json({ success: false, error: e.message });
    }
});

app.post('/api/intel/unpin', async (req, res) => {
    const { firebaseUid, itemTitle } = req.body;
    try {
        await PinnedIntel.destroy({ where: { firebaseUid, itemTitle } });
        res.json({ success: true });
    } catch (e: any) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// 🎬 Curated YouTube videos — served from the cache populated by
// refreshCuratedVideos(), never a live per-request search (see youtubeService.ts).
app.get('/api/feed/youtube', async (req, res) => {
    try {
        const videos = await getCachedVideos();
        res.json({ success: true, videos });
    } catch (e: any) {
        res.status(200).json({ success: false, videos: [], error: e.message });
    }
});

// Real, live search.list-backed search (costs real shared quota, see
// youtubeService.ts) -- separate from the free cached listing above.
app.get('/api/feed/youtube/search', async (req, res) => {
    const q = req.query.q as string | undefined;
    if (!q || !q.trim()) {
        return res.status(400).json({ success: false, items: [], error: 'A search query is required.' });
    }
    const result = await searchYoutubeLive(q.trim());
    if (!result.success) return res.status(200).json({ success: false, items: [], error: result.error });
    res.json({ success: true, items: result.items });
});

// Real, licensed, genuinely-downloadable stock video search (Pexels) — the
// legitimate "search online videos to import into the editor" path, since
// YouTube never provides a real file. See pexelsService.ts.
app.get('/api/videos/stock-search', async (req, res) => {
    const q = req.query.q as string | undefined;
    if (!q || !q.trim()) {
        return res.status(400).json({ success: false, items: [], error: 'A search query is required.' });
    }
    const result = await searchPexelsVideos(q.trim());
    if (!result.success) return res.status(200).json({ success: false, items: [], error: result.error });
    res.json({ success: true, items: result.items });
});

// 📷 Location photo — best-effort, returns null (not an error) if no photo
// API key is configured or no match is found; see locationPhotoService.ts.
app.get('/api/intel/location-photo', async (req, res) => {
    const { label, lat, lon } = req.query;
    if (!label || lat === undefined || lon === undefined) {
        return res.status(200).json({ success: false, photoUrl: null, error: 'label, lat and lon are required' });
    }
    try {
        const photoUrl = await getLocationPhoto(String(label), Number(lat), Number(lon));
        res.json({ success: true, photoUrl });
    } catch (e: any) {
        res.status(200).json({ success: false, photoUrl: null, error: e.message });
    }
});

// 🔎 Nearby Discovery (real OSM points of interest + app-registered businesses)
app.get('/api/discovery/nearby', async (req, res) => {
    const { lat, lon, radius, category } = req.query;
    if (lat === undefined || lon === undefined || !category) {
        return res.status(400).json({ success: false, error: 'lat, lon, and category are required' });
    }

    const nLat = Number(lat);
    const nLon = Number(lon);
    const nRadiusKm = (radius !== undefined ? Number(radius) : 1000) / 1000.0;
    const catStr = String(category);

    const outcome = await getNearbyPlaces(nLat, nLon, nRadiusKm * 1000, catStr);

    // Merge registered businesses matching category or location
    let registeredPoi: any[] = [];
    try {
        const businesses = await Business.findAll({ limit: 50 });
        registeredPoi = businesses
            .filter(b => b.latitude != null && b.longitude != null)
            .filter(b => {
                const dLat = (b.latitude! - nLat) * 111.32;
                const dLon = (b.longitude! - nLon) * (111.32 * Math.cos(nLat * Math.PI / 180));
                const distKm = Math.sqrt(dLat * dLat + dLon * dLon);
                const matchesCat = catStr.toLowerCase() === 'all' ||
                    b.category.toLowerCase().includes(catStr.toLowerCase()) ||
                    catStr.toLowerCase().includes(b.category.toLowerCase());
                return distKm <= nRadiusKm && matchesCat;
            })
            .map(b => ({
                name: `⭐ ${b.name}`,
                address: b.address || 'Registered App Business',
                category: b.category,
                latitude: b.latitude!,
                longitude: b.longitude!,
                // Business has no website/phone/email columns — its real
                // contact mechanism is connectedPlatforms (declared public
                // @handles, see businessModel.ts). These three referenced
                // fields never existed on the model, so they always
                // silently resolved to undefined at runtime — removed
                // rather than left pretending to read real data.
                businessId: b.businessId
            }));
    } catch (e: any) {
        logger.error(`❌ Business Discovery Merge Error: ${e.message}`);
    }

    const merged = [...registeredPoi, ...outcome.results];
    res.json({ results: merged, succeeded: outcome.succeeded || registeredPoi.length > 0 });
});

// 📍 Location Update Endpoint
app.post('/api/user/location', async (req, res) => {
    const { deviceId, firebaseUid, lat, lon } = req.body;
    if (!deviceId || lat === undefined || lon === undefined) {
        return res.status(400).json({ success: false, error: 'deviceId, lat, and lon required' });
    }
    const user = await getOrCreateUserInternal(deviceId, firebaseUid);
    if (user) {
        user.lastKnownLat = Number(lat);
        user.lastKnownLon = Number(lon);
        user.lastLocationUpdate = new Date();
        await user.save();

        // Trigger immediate proactive refresh for this specific user
        const weather = await getWeatherData(user.lastKnownLat, user.lastKnownLon);
        user.lastWeatherSummary = weather.summary;
        user.lastKnownCity = weather.location;
        await user.save();

        res.json({ success: true, location: user.lastKnownCity });
    } else {
        res.status(404).json({ success: false, error: 'User not found' });
    }
});

// 💰 Verification — previously never received deviceId and never wrote
// anything back to the User row: a real purchase was validated against
// Google but nothing was ever granted. Now resolves the purchased
// productId to a catalog add-on, upserts UserAddon, and recomputes isPro.
app.post('/api/payment/verify', async (req, res) => {
    const { deviceId, purchaseToken, productId, packageName } = req.body;
    if (!deviceId || !purchaseToken || !productId) {
        return res.status(200).json({ success: false, error: 'deviceId, purchaseToken and productId are required' });
    }
    try {
        const result = await verifyPurchase(packageName || 'com.example.mistreal_mini', productId, purchaseToken);
        if (!result.success) return res.json(result);

        const addon = getAddonByPlayProductId(productId);
        if (!addon) {
            logger.warn(`⚠️ /api/payment/verify: productId ${productId} doesn't match any known add-on — purchase verified with Google but nothing granted.`);
            return res.json({ ...result, warning: 'Verified but no matching add-on found.' });
        }

        await UserAddon.upsert({
            deviceId, addonId: addon.id, status: 'active', provider: 'play',
            playProductId: productId, playPurchaseToken: purchaseToken,
            expiresAt: result.expiryTime || null
        });
        const isPro = await recomputeIsPro(deviceId);

        res.json({ ...result, addonId: addon.id, isPro });
    } catch (error: any) {
        logger.error(`❌ /api/payment/verify error: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

app.get('/api/payment/my-addons', async (req, res) => {
    try {
        const deviceId = req.query.deviceId as string;
        if (!deviceId) return res.status(200).json({ success: false, addons: [], error: 'deviceId required' });
        const rows = await UserAddon.findAll({ where: { deviceId, status: 'active' } });
        res.json({ success: true, addons: rows.map(r => r.addonId) });
    } catch (error: any) {
        res.status(200).json({ success: false, addons: [], error: error.message });
    }
});

// 💳 Stripe rail — only used by installs that didn't come from the Play
// Store (see billingRail.kt's install-source detection on the client). Play
// Store installs must use Play Billing per Google policy; everyone else uses
// this instead, so the same app works for both without two separate builds.
app.post('/api/payment/stripe/checkout', async (req, res) => {
    try {
        const { deviceId, addonId } = req.body;
        if (!deviceId || !addonId) {
            return res.status(200).json({ success: false, error: 'deviceId and addonId are required' });
        }
        const url = await createCheckoutSession(deviceId, addonId);
        res.json({ success: true, url });
    } catch (error: any) {
        logger.error(`❌ /api/payment/stripe/checkout error: ${error.message}`);
        res.status(200).json({ success: false, error: error.message });
    }
});

app.post('/api/payment/stripe/portal', async (req, res) => {
    try {
        const { deviceId } = req.body;
        if (!deviceId) return res.status(200).json({ success: false, error: 'deviceId is required' });
        const url = await createBillingPortalSession(deviceId);
        res.json({ success: true, url });
    } catch (error: any) {
        logger.error(`❌ /api/payment/stripe/portal error: ${error.message}`);
        res.status(200).json({ success: false, error: error.message });
    }
});

// Stripe needs the untouched raw body to verify the signature — already
// captured for every request by the express.json({verify}) call above, so
// no separately-ordered raw-body middleware is needed here.
app.post('/api/payment/stripe/webhook', async (req, res) => {
    try {
        const signature = req.headers['stripe-signature'] as string;
        await handleStripeWebhook((req as any).rawBody, signature);
        res.json({ received: true });
    } catch (error: any) {
        logger.error(`❌ /api/payment/stripe/webhook error: ${error.message}`);
        res.status(400).send(`Webhook Error: ${error.message}`);
    }
});

// No-login landing page the browser lands on after Stripe Checkout —
// mirrors emergencyRoutes/meetupRoutes' renderEmergencyPage/renderMeetupPage
// style. The app itself refreshes its add-on list via /api/payment/my-addons
// the next time it's foregrounded; this page is just a human-readable
// receipt for whoever is looking at the browser tab.
app.get('/api/payment/stripe/result', (req, res) => {
    const success = req.query.status === 'success';
    res.send(`
<html>
<head>
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${success ? 'Payment Complete' : 'Payment Canceled'} — Mistreal</title>
    <style>
        body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0f172a; color: #f8fafc; display: flex; justify-content: center; align-items: flex-start; min-height: 100vh; margin: 0; padding: 32px 16px; }
        .card { background: #1e293b; padding: 32px; border-radius: 16px; box-shadow: 0 10px 25px -5px rgba(0,0,0,0.3); max-width: 480px; width: 100%; text-align: center; }
        h1 { color: ${success ? '#16a34a' : '#f87171'}; font-size: 22px; margin: 0 0 16px; }
        p { color: #cbd5e1; line-height: 1.5; }
        .brand { color: #64748b; font-size: 12px; margin-top: 24px; }
    </style>
</head>
<body>
    <div class="card">
        <h1>${success ? '✅ Payment Complete' : '✖️ Payment Canceled'}</h1>
        <p>${success ? 'Your add-on is now active. Return to the Mistreal app — it\'ll pick this up automatically.' : 'No charge was made. You can return to the Mistreal app and try again anytime.'}</p>
        <p class="brand">Mistreal</p>
    </div>
</body>
</html>`);
});

// ⚙️ App Config — freePlatformLimit/addons now drive the Subscription
// screen's checklist directly from env vars (see addonCatalog.ts), replacing
// the old single fixed-tier price/productId.
app.get('/api/config', async (req, res) => {
    res.json({
        proPrice: process.env.PRO_PRICE || "$9.99/mo",
        productId: process.env.PRO_PRODUCT_ID || "pro_monthly_subscription",
        freeTrialDays: process.env.FREE_TRIAL_DAYS || "7",
        freePlatformLimit: parseInt(process.env.FREE_USER_PLATFORM_LIMIT || '1', 10),
        // stripeAvailable rather than the raw price ID — the client only
        // ever needs to know whether the Stripe path exists for this
        // add-on, never the Stripe-side identifier itself.
        addons: getAddonCatalog().map(a => ({
            id: a.id, label: a.label, description: a.description,
            priceUsd: a.priceUsd, playProductId: a.playProductId,
            stripeAvailable: a.stripePriceId !== null
        })),
        travelModes: getTravelModeCatalog()
    });
});

// 📡 Watch Hub discovery — lets the Market/Meetup UI show "live now" without
// holding a socket open just to find out a session exists. The actual
// join/signaling happens over the '/watch' Socket.IO namespace.
app.get('/api/watch/sessions', async (req, res) => {
    try {
        const { contextType, contextId, hostDeviceId } = req.query;
        const where: any = { status: 'live' };
        if (contextType) where.contextType = contextType;
        if (contextId) where.contextId = contextId;
        // Lets a profile screen check "is this specific person live right
        // now" (the "WATCH LIVE BROADCAST" button) without needing to know
        // the session id in advance -- previously only filterable by
        // contextType/contextId, neither of which identifies a host.
        if (hostDeviceId) where.hostDeviceId = hostDeviceId;
        const sessions = await WatchSession.findAll({ where, order: [['createdAt', 'DESC']] });
        res.json({ success: true, sessions });
    } catch (error: any) {
        res.status(200).json({ success: false, sessions: [], error: error.message });
    }
});

// 🌋 Live disaster/hazard markers for the main tactical map -- getLiveDisasters()
// (USGS earthquakes + GDACS) already existed and was already fetched server-side,
// just only ever consumed internally by intelligenceService's /api/intel/feed.
// This is a thin dedicated route so the map can pull just the hazard points
// without fetching the much larger general intel feed to get them.
app.get('/api/disasters/active', async (req, res) => {
    try {
        const disasters = await getLiveDisasters();
        res.json({ success: true, disasters });
    } catch (error: any) {
        res.status(200).json({ success: false, disasters: [], error: error.message });
    }
});

// 🏦 Bank official-channel directory — deep-links into a bank's own
// WhatsApp/Facebook chat only; this app never touches payments or credentials.
app.get('/api/banks/channels', async (req, res) => {
    try {
        const { country, deviceId } = req.query;
        let countryCode = country ? String(country) : undefined;
        if (!countryCode && deviceId) {
            const user = await User.findOne({ where: { deviceId: String(deviceId) } });
            countryCode = user?.lastKnownCountry || undefined;
        }
        const { getBankChannels } = require('./services/bankChannelRegistry');
        res.json({ success: true, banks: getBankChannels(countryCode) });
    } catch (e: any) {
        res.status(200).json({ success: false, banks: [], error: e.message });
    }
});

// 🛰️ Celestial Precision Vectors
app.get('/api/celestial/vectors', async (req, res) => {
    const { bodyId, lat, lon } = req.query;
    if (!bodyId) return res.status(400).json({ success: false, error: 'bodyId required' });

    const { getJplObserverData } = require('./services/astroService');
    const data = await getJplObserverData(
        String(bodyId),
        lat ? Number(lat) : 0,
        lon ? Number(lon) : 0
    );

    if (data) {
        res.json({
            success: true,
            ...data
        });
    } else {
        res.status(200).json({ success: false, body: String(bodyId), error: 'JPL Data unavailable' });
    }
});

function getCompassDirection(bearing: number): string {
    const directions = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
    const index = Math.round(bearing / 45) % 8;
    return directions[index];
}

// ⏳ Background Worker: Intelligence Engine
// Initial startup execution so buffers populate immediately on boot/deploy
IntelligenceService.refreshGlobalIntel().catch(e => console.error('❌ Initial Global Intel Error:', e));

setInterval(async () => {
    try {
        await IntelligenceService.refreshGlobalIntel();
    } catch (e) {
        console.error('❌ Global Intel Worker Error:', e);
    }
    // Was hourly -- refreshNews() alone makes ~7 NewsAPI calls per run,
    // so hourly meant ~168 calls/day against NewsAPI's 100/day free-tier
    // cap. Every call past that point 429s and is silently swallowed
    // (caught by a bare logger.warn), which is what made sports/tech/
    // science/entertainment just stop updating partway through the day.
    // Every 4 hours keeps this at ~42 calls/day, comfortably under quota.
}, 4 * 60 * 60 * 1000);

setInterval(async () => {
    try {
        await IntelligenceService.refreshProactiveWeather();
    } catch (e) {
        console.error('❌ Proactive Weather Worker Error:', e);
    }
}, 30 * 60 * 1000); // Every 30 mins

// Sports scores go stale much faster than news/wiki/etc, so this runs on its
// own tighter cadence instead of waiting for the hourly global intel refresh.
setInterval(async () => {
    try {
        await IntelligenceService.refreshSports();
    } catch (e) {
        console.error('❌ Sports Worker Error:', e);
    }
}, 10 * 60 * 1000); // Every 10 mins

// Price alerts need checking faster than the hourly news/wiki refresh, but
// not so fast it blows through Twelve Data's free daily quota — 15 min is a
// reasonable middle ground for a price-crossing alert (not a scalping tool).
setInterval(async () => {
    try {
        await checkMarketAlerts();
    } catch (e) {
        console.error('❌ Market Alert Worker Error:', e);
    }
}, 15 * 60 * 1000); // Every 15 mins

// YouTube's public Data API never gives a direct streamable video URL
// (that would violate their ToS) — this cache just feeds thumbnails/metadata
// into the feed; actual playback happens client-side via the official embed
// player. Long interval to stay well under the ~10,000-unit/day quota given
// search.list costs 100 units per curated query.
setInterval(async () => {
    try {
        await refreshCuratedVideos();
    } catch (e) {
        console.error('❌ YouTube Cache Worker Error:', e);
    }
}, 8 * 60 * 60 * 1000); // Every 8 hours

// ⏳ Background Worker: Delayed Social Actions
setInterval(async () => {
    if (!DATABASE_URL) return;
    try {
        const pendingActions = await DelayedAction.findAll({ where: { status: 'pending', executeAt: { [Op.lte]: new Date() } } });
        for (const action of pendingActions) {
            const user = await User.findOne({ where: { deviceId: action.deviceId } });
            if (user) {
                await sendSocialAction(user, { type: action.type, platform: action.platform, content: action.content, targetId: action.targetId });
                action.status = 'completed';
                await action.save();
            }
        }
    } catch (err: any) {}
}, 60000);

// 🆘 The old Guardian escalation sweep (an active EmergencyAlert past its
// 30-day escalateAt auto-posting to the OWNER'S OWN connected platforms)
// was removed here — it helped no one if the owner is actually missing,
// since it posted to their own disconnected accounts. Replaced by the
// community-broadcast tiers on GET /api/emergency/nearby-sos
// (emergencyRoutes.ts) — a live read-time check against
// nextCommunityBroadcastAt/fullDetailAt, not a one-time sweep side effect,
// so no interval is needed for it.

// 🤝 Silent-meetup sweep: a scheduled meetup nobody confirmed 4 days after
// the fact raises a real Guardian alert AND notifies confirmed contacts
// immediately (see meetupRoutes.ts) rather than a second, parallel
// notification system.
setInterval(async () => {
    if (!DATABASE_URL) return;
    try {
        await sweepSilentMeetups();
    } catch (err: any) {
        logger.error(`❌ Silent Meetup Sweep Error: ${err.message}`);
    }
}, 60 * 60 * 1000); // Hourly

// 📊 Monthly operator report: new/total user counts + per-business ad
// engagement, mailed to REPORT_EMAIL_TO. Checked hourly (matches the other
// sweeps' cadence) but only actually sends once, the first time this
// process observes the 1st of a new month — monthKey guard is in-memory
// only, same lightweight style as the rest of this codebase's ephemeral
// trackers (e.g. meetupRoutes.ts's ping map); a restart right at the
// boundary just means it might send once more, never a real problem for a
// once-a-month, mail-to-self report.
let lastMonthlyReportMonthKey: number | null = null;
setInterval(async () => {
    if (!DATABASE_URL) return;
    const now = new Date();
    if (now.getDate() !== 1) return;
    const monthKey = now.getFullYear() * 12 + now.getMonth();
    if (lastMonthlyReportMonthKey === monthKey) return;
    lastMonthlyReportMonthKey = monthKey;

    try {
        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
        const [newUserCount, totalUserCount, adEvents, ads, businesses] = await Promise.all([
            User.count({ where: { createdAt: { [Op.gte]: thirtyDaysAgo } } }),
            User.count(),
            AdEvent.findAll({ where: { createdAt: { [Op.gte]: thirtyDaysAgo } } }),
            Ad.findAll(),
            Business.findAll({ attributes: ['businessId', 'name'] })
        ]);

        const adById = new Map(ads.map(a => [a.id, a]));
        const nameByBusinessId = new Map(businesses.map(b => [b.businessId, b.name]));
        const statsByBusiness = new Map<string, { businessName: string; impressions: number; engagedClicks: number }>();

        for (const event of adEvents) {
            const ad = adById.get(event.adId);
            if (!ad) continue;
            const entry = statsByBusiness.get(ad.businessId) || {
                businessName: nameByBusinessId.get(ad.businessId) || ad.businessId,
                impressions: 0, engagedClicks: 0
            };
            if (event.eventType === 'impression') entry.impressions++;
            else if (event.eventType === 'engaged_click') entry.engagedClicks++;
            statsByBusiness.set(ad.businessId, entry);
        }

        await sendMonthlyReportEmail(
            newUserCount,
            totalUserCount,
            Array.from(statsByBusiness.entries()).map(([businessId, v]) => ({ businessId, ...v }))
        );
    } catch (err: any) {
        logger.error(`❌ Monthly Report Error: ${err.message}`);
    }
}, 60 * 60 * 1000); // Hourly check, only sends on the 1st

// 🔍 404 Catch-all
app.use((req, res) => {
    res.status(404).json({ success: false, error: `Endpoint NOT FOUND: ${req.method} ${req.url}` });
});

// 🚨 Global error handler — must be registered after every route/middleware
// above (Express only recognizes a 4-arg function as an error handler), and
// must come after the 404 catch-all so it only catches things that actually
// threw. Previously there was no handler at all: an uncaught synchronous
// throw (or a rejected promise in a route not wrapped in its own try/catch)
// fell through to Express's bare-bones default — minimal/inconsistent body,
// easy to miss in logs. This guarantees every error response is detailed
// JSON the client can actually surface (see Android's ErrorNotifyInterceptor),
// and that nothing here crashes the process.
app.use((err: any, req: Request, res: Response, next: NextFunction) => {
    const detail = err?.message || String(err);
    logger.error(`❌ Unhandled error on ${req.method} ${req.originalUrl}: ${detail}`, err?.stack);
    if (res.headersSent) return next(err);
    res.status(err?.status || 500).json({
        success: false,
        error: detail,
        path: `${req.method} ${req.originalUrl}`
    });
});

// Belt-and-suspenders: a promise rejection or exception that somehow still
// escapes every route's own try/catch AND the Express error handler above
// (e.g. inside a fire-and-forget background job, not a request handler at
// all) would otherwise crash the whole process silently. Log and keep running
// — consistent with how every other error path in this file already treats
// failures as "log and continue," never "exit."
process.on('unhandledRejection', (reason: any) => {
    logger.error(`❌ Unhandled promise rejection: ${reason?.message || reason}`, reason?.stack);
});
process.on('uncaughtException', (err: Error) => {
    logger.error(`❌ Uncaught exception: ${err.message}`, err.stack);
});

// Boot
initDb().then(async () => {
    // 🚀 BOOTSTRAP: Fill intelligence buffers immediately on start
    try {
        console.log('🚀 Triggering Intelligence Bootstrap...');
        await IntelligenceService.refreshGlobalIntel().catch(e => console.error('Intel Buffer Error:', e.message));
        refreshCuratedVideos().catch(e => console.error('YouTube Cache Bootstrap Error:', e.message)); // fire-and-forget, don't block boot
        console.log('✅ Intelligence Engine Bootstrapped');
    } catch (e: any) {
        console.error('⚠️ Intel Bootstrap failed:', e.message);
    }

    // Fire-and-forget: the webhook receiver (webhookRoutes.ts) has existed
    // for a while, but nothing ever told Zernio to actually send events to
    // it. Registration failure must never block server startup — same
    // fail-safe rule as everything else gated by an optional API key.
    if (process.env.ZERNIO_API_KEY) {
        ZernioAdapter.ensureWebhookRegistered(ZERNIO_SUBSCRIBED_EVENTS).catch(e =>
            console.error('⚠️ Zernio webhook registration failed at boot:', e.message)
        );
    }

    httpServer.listen(port, () => { console.log(`🚀 Server Running on Port ${port}`); });
}).catch(err => {
    console.error('CRITICAL: Boot process failed:', err.message);
    httpServer.listen(port, () => { console.log(`🚀 Emergency Mode: Server Running on Port ${port}`); });
});

// 🛡️ AI CHECKPOINT: Did you update the Master System Map? If not, do it now.
