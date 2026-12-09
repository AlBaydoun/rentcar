import { describe, expect, it } from 'vitest';
import { alertsFor, type CarSignals } from './alerts';
import type { MechanicalAssessment } from './mechanical';
import type { DamageSummary } from './damage';
import type { TripUsage } from './usage';
import type { TraceSummary } from './telemetry';

const NOW = new Date('2026-12-08T12:00:00Z');

const fine: MechanicalAssessment = {
  status: 'ROADWORTHY',
  findings: [],
  tyres: [],
  service: { dueKm: 60_000, dueDate: NOW, kmRemaining: 5000, daysRemaining: 100, progress: 0.4, overdue: false },
  inspectionDaysRemaining: 200,
};

const clean: DamageSummary = {
  total: 0,
  open: 0,
  underClaim: 0,
  repaired: 0,
  acceptedWear: 0,
  unclaimedTripDamage: 0,
  worstOpenSeverity: null,
  openEstimate: 0,
};

const trip = (overrides: Partial<TripUsage>): TripUsage => ({
  bookedHours: 96,
  elapsedHours: 48,
  remainingHours: 48,
  timeProgress: 0.5,
  overdueMinutes: 0,
  kmDriven: 400,
  kmAllowance: 1000,
  kmRemaining: 600,
  kmProgress: 0.4,
  projectedKm: 800,
  projectedOverrunKm: 0,
  state: 'ON_TRACK',
  ...overrides,
});

const signals = (overrides: Partial<CarSignals> = {}): CarSignals => ({
  vehicleId: 'v1',
  country: 'DE',
  now: NOW,
  grounded: false,
  listed: true,
  onTrip: false,
  tripReference: null,
  device: 'RECENT',
  lastPingAt: new Date(NOW.getTime() - 3_600_000),
  trip: null,
  trace: null,
  mechanical: fine,
  damage: clean,
  nextTripStartsAt: null,
  ...overrides,
});

const trace = (overrides: Partial<TraceSummary>): TraceSummary => ({
  pingCount: 20,
  gpsDistanceKm: 300,
  maxSpeedKph: 140,
  speeding: [],
  firstOutsideAt: null,
  furthestOutsideKm: 0,
  startOdometerKm: 1000,
  latestOdometerKm: 1300,
  ...overrides,
});

describe('alertsFor', () => {
  it('stays quiet about a healthy parked car', () => {
    expect(alertsFor(signals())).toEqual([]);
  });

  it('raises an unsafe car that is still bookable, and names the trip at risk', () => {
    const alerts = alertsFor(
      signals({
        mechanical: { ...fine, status: 'UNSAFE', findings: [{ component: 'TYRES', level: 'UNSAFE', title: 'Tyre below the legal minimum', detail: 'RL 1.4 mm.' }] },
        nextTripStartsAt: new Date(NOW.getTime() + 20 * 3_600_000),
      }),
    );
    expect(alerts[0].priority).toBe('CRITICAL');
    expect(alerts[0].title).toContain('still listed');
    expect(alerts[0].detail).toContain('20 h');
  });

  it('says nothing more once operations has grounded the car', () => {
    const alerts = alertsFor(
      signals({
        grounded: true,
        listed: false,
        mechanical: { ...fine, status: 'UNSAFE', findings: [{ component: 'BRAKES', level: 'UNSAFE', title: 'Front brake pads worn out', detail: '' }] },
      }),
    );
    expect(alerts).toEqual([]);
  });

  it('puts a silent unit mid-trip at the top', () => {
    const alerts = alertsFor(
      signals({ onTrip: true, device: 'OFFLINE', trip: trip({}), trace: trace({}), mechanical: { ...fine, status: 'ATTENTION', findings: [{ component: 'OIL', level: 'ATTENTION', title: 'Oil change due', detail: '' }] } }),
    );
    expect(alerts[0].category).toBe('DEVICE');
    expect(alerts[0].priority).toBe('CRITICAL');
    expect(alerts.at(-1)?.priority).toBe('MEDIUM');
  });

  it('reports overdue, over-allowance and trending in that order of severity', () => {
    expect(alertsFor(signals({ onTrip: true, trip: trip({ state: 'OVERDUE', overdueMinutes: 135 }) }))[0].title).toBe('Return overdue by 2 h 15 min');
    expect(alertsFor(signals({ onTrip: true, trip: trip({ state: 'OVER_ALLOWANCE', kmRemaining: -120, kmDriven: 1120 }) }))[0].priority).toBe('HIGH');
    expect(alertsFor(signals({ onTrip: true, trip: trip({ state: 'TRENDING_OVER', projectedOverrunKm: 300 }) }))[0].priority).toBe('MEDIUM');
  });

  it('flags speeding and a border crossing during a trip', () => {
    const alerts = alertsFor(
      signals({
        onTrip: true,
        trip: trip({}),
        trace: trace({
          speeding: [{ at: NOW, peakKph: 231, point: { lat: 52, lng: 13 } }],
          firstOutsideAt: new Date(NOW.getTime() - 2 * 3_600_000),
          furthestOutsideKm: 38,
        }),
      }),
    );
    expect(alerts.map((alert) => alert.title)).toEqual([
      'Left Germany without a cross-border permit',
      'Reached 231 km/h',
    ]);
  });

  it('treats a parked car that has gone silent as lost from view, grounded or not', () => {
    const silent = { device: 'OFFLINE' as const, lastPingAt: new Date(NOW.getTime() - 3 * 86_400_000) };
    expect(alertsFor(signals(silent))[0]).toMatchObject({ priority: 'HIGH', category: 'DEVICE' });
    expect(alertsFor(signals({ ...silent, grounded: true, listed: false }))[0]?.priority).toBe('HIGH');
  });

  it('flags a listed car with no unit at all, since it can never be located', () => {
    expect(alertsFor(signals({ device: 'NO_DEVICE', lastPingAt: null }))[0]).toMatchObject({ priority: 'HIGH', title: 'Listed without a telematics unit' });
  });

  it('chases trip damage nobody has claimed', () => {
    const alerts = alertsFor(signals({ damage: { ...clean, open: 1, unclaimedTripDamage: 1 } }));
    expect(alerts[0].category).toBe('DAMAGE');
  });
});
