import { Router, Request, Response } from 'express';
import { listWindyWebcams } from '../services/windyWebcamService';
import logger from '../utils/logger';

/**
 * Real public webcams (Windy), separate from cameraRoutes.ts's
 * user-submitted/admin-moderated CameraProfile queue — these are
 * third-party-sourced, pre-trusted, and never go through that review
 * flow. Mounted at /api/webcams.
 */
const router = Router();

router.get('/', async (req: Request, res: Response) => {
    try {
        const offset = Math.max(parseInt(req.query.offset as string, 10) || 0, 0);
        const limit = Math.min(Math.max(parseInt(req.query.limit as string, 10) || 10, 1), 50);
        const { webcams, total } = await listWindyWebcams(offset, limit);
        res.json({
            success: true,
            total,
            webcams: webcams.map(w => ({
                id: w.id,
                title: w.title,
                location: w.location,
                streamUrl: w.previewImageUrl,
                streamType: 'windy_image',
                createdAt: new Date().toISOString(),
                source: 'windy',
                attribution: 'Windy.com'
            }))
        });
    } catch (e: any) {
        logger.error(`❌ GET /webcams error: ${e.message}`);
        res.status(200).json({ success: false, webcams: [], total: 0, error: e.message });
    }
});

export default router;
