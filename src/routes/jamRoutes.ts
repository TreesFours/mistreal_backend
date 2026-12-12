import { Router, Request, Response } from 'express';
import { Op } from 'sequelize';
import { JamReport } from '../models/JamReport';
import logger from '../utils/logger';

const router = Router();

const REPORT_TTL_MS = 30 * 60 * 1000; // 30 minutes -- a jam is a now-ish condition, not a lasting record
const CELL_SIZE_DEGREES = 0.0015; // ~150m -- no road-segment data exists in this backend, so a lat/lon grid cell stands in for one
const MIN_DISTINCT_REPORTERS = 2; // one device alone can't manufacture a jam signal

const cellKeyFor = (latitude: number, longitude: number): string => {
    const roundedLat = Math.round(latitude / CELL_SIZE_DEGREES) * CELL_SIZE_DEGREES;
    const roundedLon = Math.round(longitude / CELL_SIZE_DEGREES) * CELL_SIZE_DEGREES;
    return `${roundedLat.toFixed(4)}_${roundedLon.toFixed(4)}`;
};

router.post('/report', async (req: Request, res: Response) => {
    try {
        const { deviceId, latitude, longitude } = req.body;
        if (!deviceId || typeof latitude !== 'number' || typeof longitude !== 'number') {
            return res.json({ success: false, error: 'deviceId, latitude and longitude are required.' });
        }

        // Opportunistic cleanup, piggybacked on a write -- no cron/scheduler
        // exists anywhere else in this backend either.
        await JamReport.destroy({ where: { expiresAt: { [Op.lt]: new Date() } } });

        const cellKey = cellKeyFor(latitude, longitude);
        const expiresAt = new Date(Date.now() + REPORT_TTL_MS);

        const existing = await JamReport.findOne({
            where: { reporterDeviceId: deviceId, cellKey, expiresAt: { [Op.gt]: new Date() } }
        });
        if (existing) {
            existing.expiresAt = expiresAt;
            existing.latitude = latitude;
            existing.longitude = longitude;
            await existing.save();
        } else {
            await JamReport.create({ reporterDeviceId: deviceId, latitude, longitude, cellKey, expiresAt });
        }

        res.json({ success: true });
    } catch (e: any) {
        logger.error(`POST /jams/report failed: ${e.message}`);
        res.json({ success: false, error: 'Could not submit jam report.' });
    }
});

router.get('/active', async (req: Request, res: Response) => {
    try {
        const active = await JamReport.findAll({ where: { expiresAt: { [Op.gt]: new Date() } } });

        const byCellKey = new Map<string, typeof active>();
        for (const report of active) {
            const bucket = byCellKey.get(report.cellKey) ?? [];
            bucket.push(report);
            byCellKey.set(report.cellKey, bucket);
        }

        const jams = [];
        for (const [cellKey, reports] of byCellKey) {
            const distinctReporters = new Set(reports.map(r => r.reporterDeviceId));
            if (distinctReporters.size < MIN_DISTINCT_REPORTERS) continue; // anonymized aggregate only -- raw reports never leave this function

            const centroidLat = reports.reduce((sum, r) => sum + r.latitude, 0) / reports.length;
            const centroidLon = reports.reduce((sum, r) => sum + r.longitude, 0) / reports.length;
            const firstReportedAt = reports.reduce((earliest, r) => r.createdAt < earliest ? r.createdAt : earliest, reports[0].createdAt);

            jams.push({
                cellKey,
                latitude: centroidLat,
                longitude: centroidLon,
                reportCount: distinctReporters.size,
                firstReportedAt
            });
        }

        res.json({ success: true, jams });
    } catch (e: any) {
        logger.error(`GET /jams/active failed: ${e.message}`);
        res.json({ success: false, error: 'Traffic report feed unavailable.' });
    }
});

export default router;
