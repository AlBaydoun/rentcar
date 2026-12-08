import { MARKET_BORDERS, type Ring } from './borders';
import type { CountryCode, GeoPoint } from '../types';

/**
 * Whether a position is inside the market a car is licensed to be driven in.
 *
 * Kept apart from the rest of the telemetry module because it carries the
 * border geometry; anything that only needs labels or freshness can import
 * telemetry without shipping thirty kilobytes of coastline to the browser.
 */

const toRad = (degrees: number) => (degrees * Math.PI) / 180;

/**
 * How far outside the border line a position may sit before it counts as
 * having left the market. The borders are simplified to about a kilometre, and
 * GPS drifts; without this band a car parked in Aachen would trip the alarm.
 */
export const BORDER_TOLERANCE_KM = 2;

/** Ray-casting point-in-polygon on [lng, lat] rings. */
function inRing(point: GeoPoint, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const crosses =
      yi > point.lat !== yj > point.lat &&
      point.lng < ((xj - xi) * (point.lat - yi)) / (yj - yi) + xi;
    if (crosses) inside = !inside;
  }
  return inside;
}

/**
 * Shortest distance from a point to a ring's edge, in km. Equirectangular
 * projection around the point — exact enough at the few-kilometre scale this
 * is used for, and far cheaper than geodesic segment distance.
 */
function distanceToRingKm(point: GeoPoint, ring: Ring): number {
  const kmPerDegLat = 111.32;
  const kmPerDegLng = 111.32 * Math.cos(toRad(point.lat));
  let best = Infinity;
  for (let i = 0; i < ring.length - 1; i++) {
    const ax = (ring[i][0] - point.lng) * kmPerDegLng;
    const ay = (ring[i][1] - point.lat) * kmPerDegLat;
    const bx = (ring[i + 1][0] - point.lng) * kmPerDegLng;
    const by = (ring[i + 1][1] - point.lat) * kmPerDegLat;
    const dx = bx - ax;
    const dy = by - ay;
    const lengthSq = dx * dx + dy * dy;
    const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lengthSq));
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}

export interface MarketPosition {
  readonly inside: boolean;
  /** 0 when inside. */
  readonly distanceOutsideKm: number;
  /** Outside, and further out than the tolerance band. */
  readonly leftMarket: boolean;
}

export function marketPosition(point: GeoPoint, country: CountryCode): MarketPosition {
  const rings = MARKET_BORDERS[country];
  if (rings.some((ring) => inRing(point, ring))) {
    return { inside: true, distanceOutsideKm: 0, leftMarket: false };
  }
  const distance = Math.min(...rings.map((ring) => distanceToRingKm(point, ring)));
  return {
    inside: false,
    distanceOutsideKm: distance,
    leftMarket: distance > BORDER_TOLERANCE_KM,
  };
}

