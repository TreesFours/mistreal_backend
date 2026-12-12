import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../db';

/**
 * Local ownership record for a Zernio ad campaign — created right after a
 * successful ZernioAdapter.createAdCampaign call. Without this, nothing
 * ties a Zernio campaign id back to the business/device that created it,
 * so update/delete/analytics on a campaign id had no ownership check at
 * all (any caller who knew or guessed a campaign id could act on it).
 */
export class AdCampaign extends Model {
    public id!: number;
    public campaignId!: string;
    public businessId!: string;
    public ownerDeviceId!: string;
    public adAccountId!: string;
    public platform!: string;
}

AdCampaign.init({
    campaignId: { type: DataTypes.STRING, allowNull: false, unique: true },
    businessId: { type: DataTypes.STRING, allowNull: false },
    ownerDeviceId: { type: DataTypes.STRING, allowNull: false },
    adAccountId: { type: DataTypes.STRING, allowNull: false },
    platform: { type: DataTypes.STRING, allowNull: false }
}, {
    sequelize,
    modelName: 'AdCampaign',
    tableName: 'AdCampaigns',
    indexes: [{ fields: ['ownerDeviceId'] }]
});
