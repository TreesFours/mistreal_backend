import axios from 'axios';
import logger from '../utils/logger';

/**
 * Server-side reverse geocoding (lat/lon -> city/state/country), free and
 * keyless via OpenStreetMap's Nominatim. Deliberately NOT using Android's
 * on-device Geocoder for this -- confirmed unreliable this same session
 * (the weather city-search fix moved away from it for the same reason):
 * not every device/OEM build has a working geocoding backend. This feeds
 * real per-user news personalization (intelligenceService.ts) instead.
 *
 * Nominatim's usage policy caps free use at ~1 request/second and requires
 * a real identifying User-Agent -- respected here via the lat/lon-rounded
 * cache below (repeat lookups near the same spot never re-hit the API),
 * not by rate-limiting the calls themselves (callers are expected to be
 * infrequent -- one per distinct user location per cache TTL window, not
 * per request).
 */
const NOMINATIM_REVERSE_URL = 'https://nominatim.openstreetmap.org/reverse';

export interface ResolvedLocation {
    city: string | null;
    state: string | null;
    country: string | null; // full country name, for display/RSS queries
    countryCode: string | null; // ISO 3166-1 alpha-2, lowercase -- what NewsAPI's country param actually wants
}

// Rounded to ~1 decimal degree (~11km) -- fine-grained enough that two
// users in genuinely different towns don't collapse into one cache entry,
// coarse enough that repeat requests near the same spot reuse the same
// lookup instead of re-hitting Nominatim every time.
const locationCache = new Map<string, ResolvedLocation | null>();

const roundedKey = (lat: number, lon: number): string => `${lat.toFixed(1)},${lon.toFixed(1)}`;

export const reverseGeocode = async (lat: number, lon: number): Promise<ResolvedLocation | null> => {
    const key = roundedKey(lat, lon);
    if (locationCache.has(key)) return locationCache.get(key) ?? null;

    try {
        const response = await axios.get(NOMINATIM_REVERSE_URL, {
            params: { lat, lon, format: 'json', zoom: 10, addressdetails: 1 },
            headers: { 'User-Agent': 'MistrealApp/1.0 (news personalization)' },
            timeout: 8000
        });
        const address = response.data?.address;
        if (!address) {
            locationCache.set(key, null);
            return null;
        }
        const resolved: ResolvedLocation = {
            city: address.city || address.town || address.village || address.county || null,
            state: address.state || address.region || null,
            country: address.country || null,
            countryCode: address.country_code || null
        };
        locationCache.set(key, resolved);
        return resolved;
    } catch (e: any) {
        logger.warn(`⚠️ [Geocoding] Reverse lookup failed for ${lat},${lon}: ${e.message}`);
        return null;
    }
};
