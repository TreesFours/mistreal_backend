import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../db';

/**
 * One anonymous "it's jammed here" report from a navigating device. Never
 * exposed on its own -- GET /api/jams/active only returns an aggregate once
 * enough distinct devices report the same cellKey, with reporterDeviceId
 * stripped. expiresAt makes a report self-expiring (a jam is a now-ish
 * condition, not a lasting record); there's no cron sweep anywhere else in
 * this backend either, so expired rows are opportunistically deleted on the
 * next write rather than scheduled.
 */
export class JamReport extends Model {
    public id!: number;
    public reporterDeviceId!: string;
    public latitude!: number;
    public longitude!: number;
    public cellKey!: string;
    public expiresAt!: Date;
    public createdAt!: Date;
}

JamReport.init({
    reporterDeviceId: { type: DataTypes.STRING, allowNull: false },
    latitude: { type: DataTypes.FLOAT, allowNull: false },
    longitude: { type: DataTypes.FLOAT, allowNull: false },
    cellKey: { type: DataTypes.STRING, allowNull: false },
    expiresAt: { type: DataTypes.DATE, allowNull: false }
}, {
    sequelize,
    modelName: 'JamReport',
    tableName: 'JamReports'
});
