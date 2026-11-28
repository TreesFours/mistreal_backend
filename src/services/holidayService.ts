import axios from 'axios';
import logger from '../utils/logger';

/**
 * 🎉 LOCATION-AWARE HOLIDAY WINDOW
 * Backs the "flash_ads" add-on (addonCatalog.ts) — holiday season depends on
 * location, so a flash advert's visibility is computed per the posting
 * business's own country, not one fixed global calendar. Nager.Date is a
 * free, keyless public-holiday API; no API key or paid plan needed.
 */
const NAGER_API_URL = 'https://date.nager.at/api/v3/PublicHolidays';
const FLASH_WINDOW_DAYS_BEFORE = 7;
const FLASH_WINDOW_DAYS_AFTER = 7;

interface NagerHoliday {
    date: string; // "YYYY-MM-DD"
    name: string;
}

// Holidays for a given country+year never change — cache for the process
// lifetime rather than re-fetching on every flash-window check (this can be
// called once per flash advert, per request, for the scrolling bar).
const holidayCache = new Map<string, NagerHoliday[]>();

const getHolidaysForYear = async (countryCode: string, year: number): Promise<NagerHoliday[]> => {
    const cacheKey = `${countryCode}:${year}`;
    const cached = holidayCache.get(cacheKey);
    if (cached) return cached;

    try {
        const resp = await axios.get(`${NAGER_API_URL}/${year}/${countryCode}`, { timeout: 8000 });
        const holidays: NagerHoliday[] = (resp.data || []).map((h: any) => ({ date: h.date, name: h.localName || h.name }));
        holidayCache.set(cacheKey, holidays);
        return holidays;
    } catch (e: any) {
        // Nager.Date 404s for an unrecognized/unsupported country code — not
        // every country is covered. Cache the empty result too, so an
        // unsupported country doesn't retry on every single check.
        logger.warn(`⚠️ [Holidays] Lookup failed for ${countryCode} ${year}: ${e.message}`);
        holidayCache.set(cacheKey, []);
        return [];
    }
};

/**
 * True if today falls within FLASH_WINDOW_DAYS_BEFORE..AFTER of any public
 * holiday in countryCode. Checks both this year and next (a holiday in the
 * first week of January needs next year's list fetched in late December).
 */
export const isWithinHolidayWindow = async (countryCode: string | null): Promise<boolean> => {
    if (!countryCode) return false;
    const now = new Date();
    const [thisYear, nextYear] = await Promise.all([
        getHolidaysForYear(countryCode, now.getFullYear()),
        getHolidaysForYear(countryCode, now.getFullYear() + 1)
    ]);

    const todayMs = now.getTime();
    const windowMs = FLASH_WINDOW_DAYS_BEFORE * 24 * 60 * 60 * 1000;
    const afterMs = FLASH_WINDOW_DAYS_AFTER * 24 * 60 * 60 * 1000;

    return [...thisYear, ...nextYear].some(h => {
        const holidayMs = new Date(h.date).getTime();
        return todayMs >= holidayMs - windowMs && todayMs <= holidayMs + afterMs;
    });
};
