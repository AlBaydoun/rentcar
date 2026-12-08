import { marketPosition } from './geofence';
import type { CountryCode, GeoPoint, TrackingConsent } from '../types';

/**
 * Telematics: where a car is, how fresh that knowledge is, and how much of it
 * operations is allowed to see.
 *
 * Every function here is pure. The ingest endpoint, the seed and the admin
 * console all go through the same rules, so the disclosure policy cannot drift
 * between the place that stores a position and the place that shows it.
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
/* Disclosure                                                                  */
/* -------------------------------------------------------------------------- */

export type PositionPrecision = 'EXACT' | 'AREA' | 'NONE';

export interface PositionDisclosure {
  readonly point: GeoPoint | null;
  readonly precision: PositionPrecision;
  readonly reason: string;
}

/**
 * What operations may see of a car's position.
 *
 * A peer-to-peer car is somebody's private car between trips. Tracking it
 * full-time would be tracking its owner, so by default the exact position is
 * disclosed only while a trip is running — the period the platform is actually
 * responsible for. Outside a trip operations sees the same approximate area a
 * renter sees on the listing, unless the owner has opted in to full-time
 * tracking.
 */
export function disclosedPosition(input: {
  consent: TrackingConsent;
  onTrip: boolean;
  lastPosition: GeoPoint | null;
  areaPosition: GeoPoint;
}): PositionDisclosure {
  if (input.onTrip) {
    return input.lastPosition
      ? { point: input.lastPosition, precision: 'EXACT', reason: 'On a trip, so tracked for its duration.' }
      : { point: null, precision: 'NONE', reason: 'On a trip, but the unit has not reported a position yet.' };
  }
  if (input.consent === 'ALWAYS' && input.lastPosition) {
    return {
      point: input.lastPosition,
      precision: 'EXACT',
      reason: 'The owner has opted in to full-time tracking.',
    };
  }
  return {
    point: input.areaPosition,
    precision: 'AREA',
    reason: 'Between trips this is the owner’s private car, so only its area is shown.',
  };
}

/**
 * What is written to the database for a position the unit reports.
 *
 * Display rules are not enough on their own: a position that is stored can be
 * queried, exported or leaked. So between trips, for an owner who has not opted
 * in, the exact fix is never kept — it is rounded to two decimal places (about
 * a kilometre) before it is written. Odometer, battery and fuel still come
 * through in full; they say nothing about where the owner has been.
 */
export function storedPosition(
  point: GeoPoint,
  context: { onTrip: boolean; consent: TrackingConsent },
): GeoPoint & { coarsened: boolean } {
  if (context.onTrip || context.consent === 'ALWAYS') return { ...point, coarsened: false };
  return {
    lat: Math.round(point.lat * 100) / 100,
    lng: Math.round(point.lng * 100) / 100,
    coarsened: true,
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
