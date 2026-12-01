import axios from 'axios';
import logger from '../utils/logger';

// JPL Horizons rejects the literal string 'now' for START_TIME/STOP_TIME
// outright -- confirmed directly from a live response: "Cannot interpret
// date. Type '?!' or try YYYY-MMM-DD {HH:MN} format." This was the actual
// reason every celestial-vector lookup returned 0/N/A -- the ephemeris
// table was never generated at all (not a parsing miss downstream of it),
// since the request itself was malformed on every single call.
const HORIZONS_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const toHorizonsDateTime = (date: Date): string => {
    const yyyy = date.getUTCFullYear();
    const mmm = HORIZONS_MONTHS[date.getUTCMonth()];
    const dd = String(date.getUTCDate()).padStart(2, '0');
    const hh = String(date.getUTCHours()).padStart(2, '0');
    const mn = String(date.getUTCMinutes()).padStart(2, '0');
    return `${yyyy}-${mmm}-${dd} ${hh}:${mn}`;
};

// Horizons' CSV_FORMAT output puts a "****" banner line directly above
// $$SOE, not the column header -- the real header (comma-separated column
// labels) is the next non-banner line further up. Confirmed live: reading
// lines[soeIndex-1] directly was grabbing that banner, so every label
// lookup (azi/elev/delta/...) silently found nothing (-1) even once the
// date-format fix made Horizons return real ephemeris rows.
const findHorizonsHeaderIndex = (lines: string[], soeIndex: number): number => {
    let i = soeIndex - 1;
    while (i >= 0 && /^[\s*]*$/.test(lines[i])) i--;
    return i;
};

/**
 * 🌙 Professional Astronomy Service
 * Fetches Moon phases and Planet positions using AstronomyAPI
 */
export const getDetailedAstroData = async (lat: number = 0, lon: number = 0) => {
    const appId = process.env.ASTRONOMY_API_ID;
    const appSecret = process.env.ASTRONOMY_API_SECRET;

    if (!appId || !appSecret) {
        logger.warn("⚠️ AstronomyAPI credentials missing in environment. Skipping astro data.");
        return null;
    }

    const auth = Buffer.from(`${appId}:${appSecret}`).toString('base64');
    const now = new Date();
    const dateStr = now.toISOString().split('T')[0];
    const timeStr = now.toISOString().split('T')[1].split('.')[0];

    try {
        // 1. Fetch Moon Phase & Image
        const moonResponse = await axios.post('https://api.astronomyapi.com/api/v2/studio/moon-phase', {
            format: 'png',
            style: { moonStyle: 'sketch', backgroundColor: 'black', fontColor: 'white', fontSize: 12 },
            observer: { latitude: lat, longitude: lon, date: dateStr },
            view: { type: 'landscape-simple', orientation: 'north-up' }
        }, {
            headers: { 'Authorization': `Basic ${auth}` }
        });

        // 2. Fetch Visible Planet Positions for the observer
        // We use the positions endpoint to get Altitude/Azimuth for human-centric observation
        const planetsResponse = await axios.get('https://api.astronomyapi.com/api/v2/bodies/positions', {
            params: {
                latitude: lat,
                longitude: lon,
                elevation: 0,
                from_date: dateStr,
                to_date: dateStr,
                time: timeStr
            },
            headers: { 'Authorization': `Basic ${auth}` }
        });

        const moonPhaseName = getMoonPhaseName(now);

        // Extract Planet Data
        const planetPositions = planetsResponse.data?.data?.table?.rows || [];
        const visiblePlanets = planetPositions
            .filter((r: any) => ['mercury', 'venus', 'mars', 'jupiter', 'saturn'].includes(r.entry.id))
            .map((r: any) => {
                const pos = r.cells[0].position.horizonal;
                const alt = parseFloat(pos.altitude.degrees);
                const az = parseFloat(pos.azimuth.degrees);
                return {
                    name: r.entry.name,
                    id: r.entry.id,
                    altitude: alt,
                    azimuth: az,
                    direction: getCompassDirection(az),
                    isVisible: alt > 0
                };
            });

        // Extract Moon position for proximity checks
        const moonPosRow = planetPositions.find((r: any) => r.entry.id === 'moon');
        const moonAz = moonPosRow ? parseFloat(moonPosRow.cells[0].position.horizonal.azimuth.degrees) : 0;
        const moonAlt = moonPosRow ? parseFloat(moonPosRow.cells[0].position.horizonal.altitude.degrees) : 0;

        // Calculate "Near Moon" (within ~15 degrees)
        const planetsWithProximity = visiblePlanets.map((p: any) => {
            const azDiff = Math.abs(p.azimuth - moonAz);
            const altDiff = Math.abs(p.altitude - moonAlt);
            const distance = Math.sqrt(azDiff * azDiff + altDiff * altDiff);
            return { ...p, isNearMoon: distance < 15 && p.isVisible };
        });

        return {
            moon: {
                phase: moonPhaseName,
                imageUrl: moonResponse.data?.data?.imageUrl || "",
                azimuth: moonAz,
                altitude: moonAlt,
                direction: getCompassDirection(moonAz)
            },
            planets: planetsWithProximity,
            summary: `Moon: ${moonPhaseName}. Visible: ${planetsWithProximity.filter((p: any) => p.isVisible).map((p: any) => p.name).join(', ') || 'None'}.`
        };
    } catch (error: any) {
        logger.error(`❌ AstronomyAPI Failure:`, error.message);
        return null;
    }
};

export interface SpaceNewsArticle {
    title: string;
    summary: string;
    url: string;
    imageUrl?: string;
    publishedAt: string;
    newsSite: string;
}

export const getSpaceNews = async (): Promise<SpaceNewsArticle[]> => {
    try {
        const response = await axios.get('https://api.spaceflightnewsapi.net/v4/articles/', {
            params: { limit: 10 },
            timeout: 10000
        });
        const results = response.data?.results || [];
        return results.map((a: any) => ({
            title: a.title,
            summary: a.summary || 'Spaceflight news and orbital telemetry.',
            url: a.url,
            imageUrl: a.image_url || undefined,
            publishedAt: a.published_at || new Date().toISOString(),
            newsSite: a.news_site || 'Spaceflight News'
        }));
    } catch (e: any) {
        logger.warn(`⚠️ [Astro] getSpaceNews failed: ${e.message}`);
        return [];
    }
};

function getCompassDirection(bearing: number): string {
    const directions = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
    const index = Math.round(bearing / 45) % 8;
    return directions[index];
}

function getMoonPhaseName(date: Date): string {
    const now = date.getTime() / 1000;
    const new_moon = 2451550.1; // Jan 6 2000
    const phase = ((now / 86400) + 2440587.5 - new_moon) % 29.530588853;
    const res = phase / 29.530588853;

    if (res < 0.03 || res > 0.97) return "New Moon";
    if (res < 0.22) return "Waxing Crescent";
    if (res < 0.28) return "First Quarter";
    if (res < 0.47) return "Waxing Gibbous";
    if (res < 0.53) return "Full Moon";
    if (res < 0.72) return "Waning Gibbous";
    if (res < 0.78) return "Last Quarter";
    return "Waning Crescent";
}

// 🖼️ NASA Images API — free, keyless, real photos/renders for virtually
// every planet, moon, and named asteroid/comet NASA has ever published
// about. The one thing JPL Horizons itself can never supply (see
// getJplObserverData below). Picks the first image result for a plain
// name search — good enough for "a real photo of this body," not curated
// for "the single best/most iconic" one.
const imageCache = new Map<string, { url: string | null; cachedAt: number }>();
const IMAGE_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // bodies don't get new photos hourly

const getBodyImage = async (bodyName: string): Promise<string | null> => {
    const cached = imageCache.get(bodyName);
    if (cached && Date.now() - cached.cachedAt < IMAGE_CACHE_TTL_MS) return cached.url;

    try {
        const response = await axios.get('https://images-api.nasa.gov/search', {
            params: { q: bodyName, media_type: 'image' },
            timeout: 8000
        });
        const items = response.data?.collection?.items || [];
        const url = items[0]?.links?.[0]?.href || null;
        imageCache.set(bodyName, { url, cachedAt: Date.now() });
        return url;
    } catch (e: any) {
        logger.warn(`⚠️ NASA Images API lookup failed for "${bodyName}": ${e.message}`);
        return null;
    }
};

export const getJplObserverData = async (bodyId: string, lat: number, lon: number) => {
    try {
        const moonAziAlt = bodyId === '301' ? null : await getMoonAziAlt(lat, lon);

        const nowUtc = new Date();
        const response = await axios.get('https://ssd.jpl.nasa.gov/api/horizons.api', {
            params: {
                format: 'json',
                COMMAND: `'${bodyId}'`,
                OBJ_DATA: 'YES',
                MAKE_EPHEM: 'YES',
                EPHEM_TYPE: 'OBSERVER',
                CENTER: 'coord@399',
                COORD_TYPE: 'GEODETIC',
                SITE_COORD: `'${lon},${lat},0'`,
                START_TIME: `'${toHorizonsDateTime(nowUtc)}'`,
                STOP_TIME: `'${toHorizonsDateTime(new Date(nowUtc.getTime() + 60_000))}'`,
                STEP_SIZE: '1m',
                QUANTITIES: '1,4,19,20',
                // Was fixed-width-regex parsed by hardcoded numeric-token
                // index (numMatches[4], [6], [8]...) -- silently returning
                // 0/N/A for every body, confirmed live. That approach is
                // only ever as correct as the assumed column count/order,
                // which depends on exactly which QUANTITIES were requested
                // and isn't something this file had verified against a real
                // response. CSV mode gives a real header row naming each
                // column, so columns are found by label text instead of a
                // guessed position -- robust to the exact column layout
                // regardless of whether the QUANTITIES assumption above is
                // right. Unverified against a live response from this
                // sandbox (outbound to ssd.jpl.nasa.gov is network-blocked
                // here, confirmed via a direct connection timeout) -- needs
                // a real check once deployed, where Render can reach it.
                CSV_FORMAT: 'YES'
            },
            timeout: 10000
        });

        const result = response.data?.result;
        if (!result) return null;

        const lines = result.split('\n');
        let azimuth = 0, elevation = 0, distEarth = "N/A", distSun = "N/A";
        // TEMPORARY — remove once the real column layout is confirmed and
        // the parsing below is verified against it. Lets the raw response
        // shape actually be inspected through our own reachable API,
        // since this sandbox can't reach ssd.jpl.nasa.gov directly to
        // check it any other way.
        let debugRaw: any = undefined;

        const soeIndex = lines.findIndex((l: string) => l.includes('$$SOE'));
        if (soeIndex > 0) {
            const headerIndex = findHorizonsHeaderIndex(lines, soeIndex);
            debugRaw = {
                headerLine: lines[headerIndex],
                dataLine: lines[soeIndex + 1],
                soeIndex
            };
            // Horizons' CSV header is the nearest non-banner line above
            // $$SOE, naming every column this response actually has --
            // read it directly instead of assuming a fixed column count/order.
            const headerCols = lines[headerIndex].split(',').map((c: string) => c.trim());
            const dataCols = (lines[soeIndex + 1] || '').split(',').map((c: string) => c.trim());

            const findCol = (...labelFragments: string[]) =>
                headerCols.findIndex((h: string) => labelFragments.some(f => h.toLowerCase().includes(f.toLowerCase())));

            const aziIdx = findCol('azi');
            const elevIdx = findCol('elev');
            // "delta" is Horizons' own label for observer(Earth)-to-target
            // distance; "r" alone is too ambiguous to search for (matches
            // "r.a." too), so heliocentric range is matched by its fuller
            // label instead.
            const deltaIdx = findCol('delta');
            const rhoIdx = findCol('hel-range', 'helio', 'r_s');

            const parseNum = (idx: number): number | null => {
                if (idx < 0 || idx >= dataCols.length) return null;
                const n = parseFloat(dataCols[idx]);
                return isNaN(n) ? null : n;
            };

            debugRaw.foundIdx = { aziIdx, elevIdx, deltaIdx, rhoIdx };
            azimuth = parseNum(aziIdx) ?? 0;
            elevation = parseNum(elevIdx) ?? 0;
            const deltaVal = parseNum(deltaIdx);
            const rhoVal = parseNum(rhoIdx);
            if (deltaVal !== null) distEarth = `${deltaVal.toFixed(3)} AU`;
            if (rhoVal !== null) distSun = `${rhoVal.toFixed(3)} AU`;
        } else {
            // $$SOE genuinely isn't in the response at all -- the ephemeris
            // table itself was never generated (not a parsing miss), so the
            // real reason is likely stated somewhere in the text, probably
            // not within the first 1500 chars (that's just OBJ_DATA for
            // most bodies). Tail + total length instead of another blind
            // head-only guess.
            debugRaw = {
                soeIndex,
                resultLength: result.length,
                tail: result.slice(-2000)
            };
        }

        let description = "";
        // Horizons' physical-data block is two "Label = value" columns per
        // line (column boundary: 2+ spaces) for most bodies — not a
        // guaranteed-stable format across every body type (Sun/planet/moon/
        // asteroid blocks vary in which fields they even have), so this is a
        // best-effort enrichment on top of `description`, which stays the
        // reliable plain-text fallback either way.
        const physicalData: Record<string, string> = {};
        const descMatch = result.match(/PHYSICAL DATA([\s\S]*?)----/);
        if (descMatch) {
            const rawLines = descMatch[1].trim().split('\n').filter((l: string) => l.trim().length > 0);
            // Was truncated to the first 5 lines regardless of block length —
            // these blocks run ~6-10 lines, so most bodies were silently
            // losing real data (e.g. mass, density) past that cutoff.
            description = rawLines.join('; ');

            rawLines.forEach((line: string) => {
                line.split(/\s{2,}/).filter(Boolean).forEach((chunk: string) => {
                    const eqIndex = chunk.indexOf('=');
                    if (eqIndex > 0) {
                        const label = chunk.slice(0, eqIndex).trim();
                        const value = chunk.slice(eqIndex + 1).trim();
                        if (label && value) physicalData[label] = value;
                    }
                });
            });
        }

        const orientation = getCompassDirection(azimuth);

        let relativeToMoon = "Moon position unknown";
        if (moonAziAlt) {
            const azDiff = azimuth - moonAziAlt.azimuth;
            const altDiff = elevation - moonAziAlt.elevation;
            const vert = altDiff > 5 ? "Above" : (altDiff < -5 ? "Below" : "Level with");
            const horiz = azDiff > 10 ? "East of" : (azDiff < -10 ? "West of" : "");
            relativeToMoon = `${vert} ${horiz} the Moon`.trim();
        }

        const bodyCatalog: Record<string, { name: string, category: string }> = {
            '10': { name: 'Sun', category: 'sun' },
            '199': { name: 'Mercury', category: 'planet' },
            '299': { name: 'Venus', category: 'planet' },
            '399': { name: 'Earth', category: 'planet' },
            '301': { name: 'Moon', category: 'moon' },
            '499': { name: 'Mars', category: 'planet' },
            '401': { name: 'Phobos', category: 'moon' },
            '402': { name: 'Deimos', category: 'moon' },
            '599': { name: 'Jupiter', category: 'planet' },
            '501': { name: 'Io', category: 'moon' },
            '502': { name: 'Europa', category: 'moon' },
            '503': { name: 'Ganymede', category: 'moon' },
            '504': { name: 'Callisto', category: 'moon' },
            '699': { name: 'Saturn', category: 'planet' },
            '606': { name: 'Titan', category: 'moon' },
            '799': { name: 'Uranus', category: 'planet' },
            '899': { name: 'Neptune', category: 'planet' },
            '801': { name: 'Triton', category: 'moon' },
            '999': { name: 'Pluto', category: 'planet' },
            '1': { name: 'Ceres', category: 'asteroid' },
            '4': { name: 'Vesta', category: 'asteroid' },
            '433': { name: 'Eros', category: 'asteroid' },
            '99942': { name: 'Apophis', category: 'asteroid' }
        };

        // bodyCatalog above is a display-only shortcut for common bodies, not
        // the thing that makes a body fetchable — COMMAND: bodyId above
        // already queries Horizons for whatever valid JPL body code is
        // passed in, catalog entry or not. For an id not in the dict,
        // Horizons' own response header names the target ("Target body
        // name: 433 Eros (2000 EM26) {...}") — read that instead of falling
        // back to a generic placeholder, so a body this file has never heard
        // of still gets its real name with zero code changes required.
        const liveNameMatch = result.match(/Target body name:\s*([^\n{]+)/);
        const meta = bodyCatalog[bodyId] || {
            name: liveNameMatch ? liveNameMatch[1].trim() : `Celestial Body ${bodyId}`,
            category: 'asteroid'
        };

        // JPL Horizons has no imagery endpoint at all — paired here with
        // NASA's separate, free, keyless Images API instead, which actually
        // does carry real photos/renders for most planets, moons, and named
        // asteroids.
        const imageUrl = await getBodyImage(meta.name);

        return {
            body: bodyId,
            name: meta.name,
            category: meta.category,
            azimuth,
            elevation,
            orientation,
            distEarth,
            distSun,
            description: description || `${meta.name} ephemeris tracked via JPL Horizons vector coordinate system.`,
            // Structured enrichment of the same PHYSICAL DATA block `description`
            // already summarizes — e.g. mass, mean radius, density, rotation
            // period — whatever Horizons actually published for this specific
            // body (varies by body type, can be empty for some asteroids).
            physicalData,
            imageUrl,
            relativeToMoon,
            status: elevation > 0 ? "Visible" : "Below Horizon",
            _debugRaw: debugRaw
        };
    } catch (e: any) {
        logger.error(`❌ JPL Observer Failure for body ${bodyId}: ${e.message}`);
        return null;
    }
};

/**
 * ☄️ NASA NeoWS API — Near-Earth Asteroid Feed
 */
export const getNearEarthAsteroids = async (): Promise<any[]> => {
    const nasaKey = process.env.NASA_API_KEY || 'DEMO_KEY';
    try {
        const today = new Date().toISOString().split('T')[0];
        const response = await axios.get('https://api.nasa.gov/neo/rest/v1/feed/today', {
            params: { api_key: nasaKey, detail: 'false' },
            timeout: 10000
        });

        const nearEarthObjects = response.data?.near_earth_objects?.[today] || [];
        return nearEarthObjects.slice(0, 10).map((neo: any) => {
            const closeApproach = neo.close_approach_data?.[0] || {};
            const distAu = parseFloat(closeApproach.miss_distance?.astronomical || '0').toFixed(3);
            const speedKmh = parseFloat(closeApproach.relative_velocity?.kilometers_per_hour || '0').toFixed(0);
            return {
                id: `neo_${neo.id}`,
                name: neo.name || `Asteroid ${neo.id}`,
                category: 'asteroid',
                distEarth: `${distAu} AU`,
                distSun: 'Tracking Orbit',
                status: neo.is_potentially_hazardous_asteroid ? 'Hazardous NEO' : 'Safe Flyby',
                description: `Near-Earth Asteroid. Velocity: ${speedKmh} km/h. Est. Diameter: ${neo.estimated_diameter?.meters?.estimated_diameter_max?.toFixed(0) || 'N/A'}m.`,
                azimuth: 0,
                elevation: 0,
                orientation: 'N/A',
                relativeToMoon: 'Near-Earth Trajectory'
            };
        });
    } catch (e: any) {
        logger.warn(`⚠️ NASA NeoWS Asteroid Feed Warning: ${e.message}`);
        return [];
    }
};

const getMoonAziAlt = async (lat: number, lon: number) => {
    try {
        const nowUtc = new Date();
        const response = await axios.get('https://ssd.jpl.nasa.gov/api/horizons.api', {
            params: {
                format: 'json',
                COMMAND: "'301'",
                MAKE_EPHEM: 'YES',
                EPHEM_TYPE: 'OBSERVER',
                CENTER: 'coord@399',
                COORD_TYPE: 'GEODETIC',
                SITE_COORD: `'${lon},${lat},0'`,
                START_TIME: `'${toHorizonsDateTime(nowUtc)}'`,
                STOP_TIME: `'${toHorizonsDateTime(new Date(nowUtc.getTime() + 60_000))}'`,
                STEP_SIZE: '1m',
                QUANTITIES: '4',
                // Same fixed-position fragility as getJplObserverData above,
                // same fix -- find columns by their real CSV header label.
                CSV_FORMAT: 'YES'
            }
        });
        const lines = response.data.result.split('\n');
        const soeIndex = lines.findIndex((l: string) => l.includes('$$SOE'));
        if (soeIndex > 0) {
            const headerIndex = findHorizonsHeaderIndex(lines, soeIndex);
            const headerCols = lines[headerIndex].split(',').map((c: string) => c.trim());
            const dataCols = (lines[soeIndex + 1] || '').split(',').map((c: string) => c.trim());
            const aziIdx = headerCols.findIndex((h: string) => h.toLowerCase().includes('azi'));
            const elevIdx = headerCols.findIndex((h: string) => h.toLowerCase().includes('elev'));
            const azimuth = parseFloat(dataCols[aziIdx]);
            const elevation = parseFloat(dataCols[elevIdx]);
            if (!isNaN(azimuth) && !isNaN(elevation)) {
                return { azimuth, elevation };
            }
        }
    } catch (e: any) {
        logger.warn(`⚠️ [Astro] getMoonAziAlt failed (relativeToMoon will read "unknown"): ${e.message}`);
    }
    return null;
};
