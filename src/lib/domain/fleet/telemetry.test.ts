import { describe, expect, it } from 'vitest';
import {
  analyseTrace,
  deviceState,
  disclosedPosition,
  formatAge,
  haversineKm,
  storedPosition,
  type TracePing,
} from './telemetry';
import { marketPosition } from './geofence';

const at = (iso: string) => new Date(iso);
const NOW = at('2026-12-08T12:00:00Z');
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

describe('deviceState', () => {
  it('distinguishes a missing unit from a silent one', () => {
    expect(deviceState({ hasDevice: false, lastPingAt: null, now: NOW })).toBe('NO_DEVICE');
    expect(deviceState({ hasDevice: true, lastPingAt: null, now: NOW })).toBe('OFFLINE');
  });

  it('grades freshness against the reporting cadence', () => {
    expect(deviceState({ hasDevice: true, lastPingAt: minutesAgo(3), now: NOW })).toBe('LIVE');
    // One missed four-hour parked heartbeat is still "reporting".
    expect(deviceState({ hasDevice: true, lastPingAt: minutesAgo(4.5 * 60), now: NOW })).toBe('RECENT');
    expect(deviceState({ hasDevice: true, lastPingAt: minutesAgo(20 * 60), now: NOW })).toBe('STALE');
    expect(deviceState({ hasDevice: true, lastPingAt: minutesAgo(30 * 60), now: NOW })).toBe('OFFLINE');
  });
});

describe('formatAge', () => {
  it('picks the unit that matters', () => {
    expect(formatAge(minutesAgo(0.2), NOW)).toBe('just now');
    expect(formatAge(minutesAgo(42), NOW)).toBe('42 min');
    expect(formatAge(minutesAgo(5 * 60), NOW)).toBe('5 h');
    expect(formatAge(minutesAgo(3 * 24 * 60), NOW)).toBe('3 days');
  });
});

describe('haversineKm', () => {
  it('measures Berlin to Munich at roughly 504 km', () => {
    const km = haversineKm({ lat: 52.52, lng: 13.405 }, { lat: 48.1351, lng: 11.582 });
    expect(km).toBeGreaterThan(500);
    expect(km).toBeLessThan(508);
  });
});

describe('marketPosition', () => {
  it('places cities in their own market', () => {
    expect(marketPosition({ lat: 52.52, lng: 13.405 }, 'DE').inside).toBe(true); // Berlin
    expect(marketPosition({ lat: 48.1351, lng: 11.582 }, 'DE').inside).toBe(true); // Munich
    expect(marketPosition({ lat: 54.3233, lng: 10.1228 }, 'DE').inside).toBe(true); // Kiel
    expect(marketPosition({ lat: 33.8938, lng: 35.5018 }, 'LB').inside).toBe(true); // Beirut
    // Ras Beirut sits on a headland the 1:50m coastline cut off entirely.
    expect(marketPosition({ lat: 33.8966, lng: 35.4823 }, 'LB').leftMarket).toBe(false); // Hamra
    expect(marketPosition({ lat: 34.4367, lng: 35.8497 }, 'LB').inside).toBe(true); // Tripoli
  });

  it('places neighbouring capitals outside', () => {
    const warsaw = marketPosition({ lat: 52.2297, lng: 21.0122 }, 'DE');
    expect(warsaw.leftMarket).toBe(true);
    expect(warsaw.distanceOutsideKm).toBeGreaterThan(300);

    const damascus = marketPosition({ lat: 33.5138, lng: 36.2765 }, 'LB');
    expect(damascus.leftMarket).toBe(true);

    expect(marketPosition({ lat: 48.8566, lng: 2.3522 }, 'DE').leftMarket).toBe(true); // Paris
  });

  it('gives a border town the benefit of the doubt', () => {
    // Salzburg sits a few kilometres from the German border, but is outside it.
    const salzburg = marketPosition({ lat: 47.8095, lng: 13.055 }, 'DE');
    expect(salzburg.inside).toBe(false);
    expect(salzburg.distanceOutsideKm).toBeLessThan(15);

    // A point just past the simplified line, inside the tolerance band.
    const nearBorder = marketPosition({ lat: 47.6713 + 0.005, lng: 9.1819 }, 'DE');
    expect(nearBorder.leftMarket).toBe(false);
  });
});

describe('disclosedPosition', () => {
  const exact = { lat: 52.5, lng: 13.4 };
  const area = { lat: 52.51, lng: 13.41 };

  it('shows the exact position for the duration of a trip', () => {
    const result = disclosedPosition({ consent: 'TRIP_ONLY', onTrip: true, lastPosition: exact, areaPosition: area });
    expect(result.precision).toBe('EXACT');
    expect(result.point).toEqual(exact);
  });

  it('shows only the area between trips unless the owner opted in', () => {
    const tripOnly = disclosedPosition({ consent: 'TRIP_ONLY', onTrip: false, lastPosition: exact, areaPosition: area });
    expect(tripOnly.precision).toBe('AREA');
    expect(tripOnly.point).toEqual(area);

    const always = disclosedPosition({ consent: 'ALWAYS', onTrip: false, lastPosition: exact, areaPosition: area });
    expect(always.precision).toBe('EXACT');
  });

  it('admits it when a trip has no position yet', () => {
    const result = disclosedPosition({ consent: 'ALWAYS', onTrip: true, lastPosition: null, areaPosition: area });
    expect(result.precision).toBe('NONE');
    expect(result.point).toBeNull();
  });
});

describe('storedPosition', () => {
  const fix = { lat: 52.520_814, lng: 13.409_421 };

  it('keeps the exact fix during a trip, or with full-time consent', () => {
    expect(storedPosition(fix, { onTrip: true, consent: 'TRIP_ONLY' })).toEqual({ ...fix, coarsened: false });
    expect(storedPosition(fix, { onTrip: false, consent: 'ALWAYS' }).coarsened).toBe(false);
  });

  it('never stores an exact off-trip fix without consent', () => {
    expect(storedPosition(fix, { onTrip: false, consent: 'TRIP_ONLY' })).toEqual({ lat: 52.52, lng: 13.41, coarsened: true });
  });
});

describe('analyseTrace', () => {
  const ping = (minute: number, lat: number, lng: number, speedKph: number, odometerKm: number): TracePing => ({
    recordedAt: new Date(NOW.getTime() + minute * 60_000),
    lat,
    lng,
    speedKph,
    odometerKm,
  });

  it('counts each run over the limit once, with its peak', () => {
    const trace = analyseTrace({
      country: 'DE',
      crossBorderPermitted: false,
      pings: [
        ping(0, 52.5, 13.4, 120, 1000),
        ping(10, 52.4, 13.2, 205, 1020),
        ping(20, 52.3, 13.0, 221, 1050),
        ping(30, 52.2, 12.8, 150, 1080),
        ping(40, 52.1, 12.6, 204, 1110),
      ],
    });
    expect(trace.speeding).toHaveLength(2);
    expect(trace.speeding[0].peakKph).toBe(221);
    expect(trace.maxSpeedKph).toBe(221);
    expect(trace.startOdometerKm).toBe(1000);
    expect(trace.latestOdometerKm).toBe(1110);
  });

  it('holds Lebanon to a lower line than the autobahn', () => {
    const trace = analyseTrace({
      country: 'LB',
      crossBorderPermitted: false,
      pings: [ping(0, 33.89, 35.5, 135, 500), ping(5, 33.95, 35.6, 80, 508)],
    });
    expect(trace.speeding).toHaveLength(1);
  });

  it('ignores a GPS jump that would need a jet', () => {
    const trace = analyseTrace({
      country: 'DE',
      crossBorderPermitted: false,
      pings: [
        ping(0, 52.52, 13.405, 0, 100),
        ping(1, 48.1351, 11.582, 0, 101), // Berlin to Munich in a minute
        ping(2, 52.521, 13.406, 0, 102),
      ],
    });
    expect(trace.gpsDistanceKm).toBeLessThan(1);
  });

  it('flags leaving the market only without a permit', () => {
    const pings = [ping(0, 51.0, 14.5, 90, 0), ping(30, 51.1, 15.4, 90, 45)]; // into Poland
    expect(analyseTrace({ country: 'DE', crossBorderPermitted: false, pings }).firstOutsideAt).not.toBeNull();
    expect(analyseTrace({ country: 'DE', crossBorderPermitted: true, pings }).firstOutsideAt).toBeNull();
  });
});
