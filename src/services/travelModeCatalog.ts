/**
 * Travel modes offered when picking a route on the map (walking/car/plane,
 * etc) -- a plain catalog served via /api/config, same convention as
 * addonCatalog.ts's getAddonCatalog(), so the client renders its mode
 * picker from whatever's here instead of a hardcoded list; adding or
 * retiring a mode is a change here only.
 *
 * osrmProfile is the public OSRM demo server's (router.project-osrm.org)
 * routing profile name. That server has historically only hosted the
 * driving road network -- 'foot'/'bike' may 404 there. The client falls
 * back to a straight-line path if a profile request fails, so a missing
 * profile degrades gracefully rather than breaking. osrmProfile is null
 * for modes with no real road-network routing at all (flying) -- those are
 * always a straight great-circle line, which is the correct behavior for
 * air travel, not a fallback.
 */
export interface TravelModeDefinition {
    id: string;
    label: string;
    osrmProfile: string | null;
    iconName: string;
}

export const getTravelModeCatalog = (): TravelModeDefinition[] => [
    { id: 'driving', label: 'Drive', osrmProfile: 'driving', iconName: 'DirectionsCar' },
    { id: 'walking', label: 'Walk', osrmProfile: 'foot', iconName: 'DirectionsWalk' },
    { id: 'flying', label: 'Fly', osrmProfile: null, iconName: 'Flight' }
];
