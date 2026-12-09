import { marketPosition } from './geofence';
import type { CountryCode, GeoPoint } from '../types';

/**
 * Telematics: where a car is, and how fresh that knowledge is.
 *
 * Every car is tracked at all times — between trips as well as during them.
 * Owners agree to it when they list (the listing flow and the privacy policy
 * both say so), and operations sees each car exactly where it last reported.
 *
 * Every function here is pure; the ingest endpoint, the seed and the console
 * all go through the same rules.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/* -------------------------------------------------------------------------- */
/* Device freshness                                                            */
/* -------------------------------------------------------------------------- */

/**
 * The unit reports every 30 seconds with the ignition on and sends a heartbeat
 * every four hours while parked. The thresholds follow from that: "recent"
 * covers one missed parked heartbeat, "offline" means several in a row.
 */
export type DeviceState = 'LIVE' | 'RECENT' | 'STALE' | 'OFFLINE' | 'NO_DEVICE';

export const DEVICE_THRESHOLDS = {
  liveMs: 10 * MINUTE,
  recentMs: 5 * HOUR,
  staleMs: 26 * HOUR,
} as const;

export function deviceState(input: {
  hasDevice: boolean;
  lastPingAt: Date | null;
  now: Date;
}): DeviceState {
  if (!input.hasDevice) return 'NO_DEVICE';
  if (!input.lastPingAt) return 'OFFLINE';
  const age = input.now.getTime() - input.lastPingAt.getTime();
  if (age <= DEVICE_THRESHOLDS.liveMs) return 'LIVE';
  if (age <= DEVICE_THRESHOLDS.recentMs) return 'RECENT';
  if (age <= DEVICE_THRESHOLDS.staleMs) return 'STALE';
  return 'OFFLINE';
}

export const DEVICE_STATE_LABELS: Record<DeviceState, string> = {
  LIVE: 'Live',
  RECENT: 'Reporting',
  STALE: 'Stale',
  OFFLINE: 'Offline',
  NO_DEVICE: 'No unit fitted',
};

/** "4 min", "3 h", "2 days" — how long ago, at the precision that matters. */
export function formatAge(from: Date, now: Date): string {
  const ms = Math.max(0, now.getTime() - from.getTime());
  if (ms < MINUTE) return 'just now';
  if (ms < HOUR) return `${Math.round(ms / MINUTE)} min`;
  if (ms < 48 * HOUR) return `${Math.round(ms / HOUR)} h`;
  return `${Math.round(ms / (24 * HOUR))} days`;
}

/* -------------------------------------------------------------------------- */
/* Distance                                                                    */
/* -------------------------------------------------------------------------- */

const EARTH_RADIUS_KM = 6371.0088;
const toRad = (degrees: number) => (degrees * Math.PI) / 180;

/** Great-circle distance in kilometres. */
export function haversineKm(a: GeoPoint, b: GeoPoint): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/* -------------------------------------------------------------------------- */
/* Position                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * EXACT: where the unit last reported. AREA: the unit has never reported, so
 * the best available answer is the area on the car's listing — drawn as an
 * approximation, never as a pin. NONE: on a trip with no report at all, where
 * the listing area would be actively misleading.
 */
export type PositionPrecision = 'EXACT' | 'AREA' | 'NONE';

export interface PositionDisclosure {
  readonly point: GeoPoint | null;
  readonly precision: PositionPrecision;
  readonly reason: string;
}

/** Where operations sees a car. Tracking is always on, so this is exact whenever a position exists. */
export function disclosedPosition(input: {
  onTrip: boolean;
  lastPosition: GeoPoint | null;
  areaPosition: GeoPoint;
}): PositionDisclosure {
  if (input.lastPosition) {
    return {
      point: input.lastPosition,
      precision: 'EXACT',
      reason: input.onTrip ? 'On a trip. Tracked at all times.' : 'Parked. Tracked at all times, between trips too.',
    };
  }
  if (input.onTrip) {
    return { point: null, precision: 'NONE', reason: 'On a trip, but the unit has not reported a position yet.' };
  }
  return {
    point: input.areaPosition,
    precision: 'AREA',
    reason: 'The unit has never reported a position, so this is the area on the listing.',
  };
}

/* -------------------------------------------------------------------------- */
/* Trip trace                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Speeds that raise an alert. Germany has no general motorway limit, so the
 * threshold is a platform policy for plainly reckless driving rather than a
 * legal line. Lebanon's is set comfortably above its highway limit, so it
 * flags genuine excess rather than GPS noise.
 */
export const SPEED_ALERT_KPH: Record<CountryCode, number> = { DE: 200, LB: 120 };

/** A jump implying more than this between two fixes is a GPS glitch, not a drive. */
const GLITCH_KPH = 320;

export interface TracePing {
  readonly recordedAt: Date;
  readonly lat: number;
  readonly lng: number;
  readonly speedKph: number;
  readonly odometerKm: number;
}

export interface SpeedingEvent {
  readonly at: Date;
  readonly peakKph: number;
  readonly point: GeoPoint;
}

export interface TraceSummary {
  readonly pingCount: number;
  /** Distance along the reported positions, glitches removed. */
  readonly gpsDistanceKm: number;
  readonly maxSpeedKph: number;
  /** Each contiguous run over the threshold counts once. */
  readonly speeding: readonly SpeedingEvent[];
  readonly firstOutsideAt: Date | null;
  readonly furthestOutsideKm: number;
  readonly startOdometerKm: number | null;
  readonly latestOdometerKm: number | null;
}

export function analyseTrace(input: {
  pings: readonly TracePing[];
  country: CountryCode;
  /** The booking includes a cross-border permit, so leaving the market is fine. */
  crossBorderPermitted: boolean;
}): TraceSummary {
  const pings = [...input.pings].sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime());
  const threshold = SPEED_ALERT_KPH[input.country];

  let gpsDistanceKm = 0;
  let maxSpeedKph = 0;
  const speeding: SpeedingEvent[] = [];
  let inRun = false;
  let firstOutsideAt: Date | null = null;
  let furthestOutsideKm = 0;
  let previous: TracePing | null = null;

  for (const ping of pings) {
    const point = { lat: ping.lat, lng: ping.lng };

    if (previous) {
      const leg = haversineKm({ lat: previous.lat, lng: previous.lng }, point);
      const hours = (ping.recordedAt.getTime() - previous.recordedAt.getTime()) / HOUR;
      const implied = hours > 0 ? leg / hours : Infinity;
      if (implied <= GLITCH_KPH) gpsDistanceKm += leg;
    }

    maxSpeedKph = Math.max(maxSpeedKph, ping.speedKph);
    if (ping.speedKph > threshold) {
      if (!inRun) {
        speeding.push({ at: ping.recordedAt, peakKph: ping.speedKph, point });
        inRun = true;
      } else {
        const last = speeding[speeding.length - 1];
        if (ping.speedKph > last.peakKph) {
          speeding[speeding.length - 1] = { ...last, peakKph: ping.speedKph };
        }
      }
    } else {
      inRun = false;
    }

    if (!input.crossBorderPermitted) {
      const position = marketPosition(point, input.country);
      if (position.leftMarket) {
        firstOutsideAt ??= ping.recordedAt;
        furthestOutsideKm = Math.max(furthestOutsideKm, position.distanceOutsideKm);
      }
    }

    previous = ping;
  }

  return {
    pingCount: pings.length,
    gpsDistanceKm,
    maxSpeedKph,
    speeding,
    firstOutsideAt,
    furthestOutsideKm,
    startOdometerKm: pings[0]?.odometerKm ?? null,
    latestOdometerKm: pings[pings.length - 1]?.odometerKm ?? null,
  };
}
