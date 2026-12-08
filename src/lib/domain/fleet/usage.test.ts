import { describe, expect, it } from 'vitest';
import { fitsMonthlyDayCap, periodUsage, tripUsage } from './usage';

const HOUR = 3_600_000;
const start = new Date('2026-12-01T10:00:00Z');
const hoursIn = (hours: number) => new Date(start.getTime() + hours * HOUR);

const base = {
  startAt: start,
  endAt: hoursIn(96), // four days
  includedKm: 1000,
  startOdometerKm: 40_000,
  graceMinutes: 30,
};

describe('tripUsage', () => {
  it('is not started before the window opens', () => {
    const usage = tripUsage({ ...base, now: hoursIn(-2), currentOdometerKm: 40_000 });
    expect(usage.state).toBe('NOT_STARTED');
  });

  it('is on track at a sustainable pace', () => {
    const usage = tripUsage({ ...base, now: hoursIn(48), currentOdometerKm: 40_400 });
    expect(usage.state).toBe('ON_TRACK');
    expect(usage.kmDriven).toBe(400);
    expect(usage.kmRemaining).toBe(600);
    expect(usage.projectedKm).toBe(800);
    expect(usage.timeProgress).toBeCloseTo(0.5);
  });

  it('projects an overrun before it happens', () => {
    const usage = tripUsage({ ...base, now: hoursIn(24), currentOdometerKm: 40_400 });
    expect(usage.state).toBe('TRENDING_OVER');
    expect(usage.projectedKm).toBe(1600);
    expect(usage.projectedOverrunKm).toBe(600);
  });

  it('does not extrapolate from the first hour of a trip', () => {
    // 150 km in the first two hours would project to 7,200 km.
    const usage = tripUsage({ ...base, now: hoursIn(2), currentOdometerKm: 40_150 });
    expect(usage.state).toBe('ON_TRACK');
    expect(usage.projectedKm).toBe(150);
  });

  it('reports an exceeded allowance as such', () => {
    const usage = tripUsage({ ...base, now: hoursIn(80), currentOdometerKm: 41_120 });
    expect(usage.state).toBe('OVER_ALLOWANCE');
    expect(usage.kmRemaining).toBe(-120);
  });

  it('allows the grace period before calling a return overdue', () => {
    expect(tripUsage({ ...base, now: hoursIn(96.4), currentOdometerKm: 40_500 }).state).toBe('ON_TRACK');
    const late = tripUsage({ ...base, now: hoursIn(99), currentOdometerKm: 40_500 });
    expect(late.state).toBe('OVERDUE');
    expect(late.overdueMinutes).toBe(150);
  });

  it('treats an unlimited allowance as uncapped, not as zero', () => {
    const usage = tripUsage({ ...base, includedKm: Number.POSITIVE_INFINITY, now: hoursIn(48), currentOdometerKm: 43_000 });
    expect(usage.kmAllowance).toBeNull();
    expect(usage.state).toBe('ON_TRACK');
  });
});

describe('periodUsage', () => {
  const windowStart = new Date('2026-12-01T00:00:00Z');
  const windowEnd = new Date('2027-01-01T00:00:00Z');

  it('splits a trip across the window edge rather than counting it whole', () => {
    const usage = periodUsage({
      trips: [{ startAt: new Date('2026-11-28T00:00:00Z'), endAt: new Date('2026-12-04T00:00:00Z'), km: 600 }],
      windowStart,
      windowEnd,
      kmLimit: null,
      dayLimit: null,
    });
    expect(usage.tripDays).toBe(3);
    expect(usage.km).toBe(300);
    expect(usage.kmLimit.state).toBe('UNCAPPED');
  });

  it('grades usage against the owner caps', () => {
    const usage = periodUsage({
      trips: [
        { startAt: new Date('2026-12-02T00:00:00Z'), endAt: new Date('2026-12-09T00:00:00Z'), km: 1300 },
        { startAt: new Date('2026-12-12T00:00:00Z'), endAt: new Date('2026-12-16T00:00:00Z'), km: 450 },
      ],
      windowStart,
      windowEnd,
      kmLimit: 2000,
      dayLimit: 10,
    });
    expect(usage.tripCount).toBe(2);
    expect(usage.tripDays).toBe(11);
    expect(usage.dayLimit.state).toBe('REACHED');
    expect(usage.kmLimit.state).toBe('NEAR');
    expect(usage.utilisation).toBeCloseTo(11 / 31, 2);
  });
});

describe('fitsMonthlyDayCap', () => {
  const existing = [{ startAt: new Date('2026-12-01T00:00:00Z'), endAt: new Date('2026-12-08T00:00:00Z') }];

  it('admits a trip within the cap', () => {
    expect(
      fitsMonthlyDayCap({
        requested: { startAt: new Date('2026-12-10T00:00:00Z'), endAt: new Date('2026-12-12T00:00:00Z') },
        existing,
        dayLimit: 10,
      }).fits,
    ).toBe(true);
  });

  it('refuses one that would breach it, naming the month', () => {
    const result = fitsMonthlyDayCap({
      requested: { startAt: new Date('2026-12-10T00:00:00Z'), endAt: new Date('2026-12-15T00:00:00Z') },
      existing,
      dayLimit: 10,
    });
    expect(result.fits).toBe(false);
    if (!result.fits) {
      expect(result.wouldUse).toBe(12);
      expect(result.month.toISOString().slice(0, 7)).toBe('2026-12');
    }
  });

  it('checks each month a trip touches against that month alone', () => {
    // Eight days in December would breach, but this trip only spends four there.
    const result = fitsMonthlyDayCap({
      requested: { startAt: new Date('2026-12-28T00:00:00Z'), endAt: new Date('2027-01-05T00:00:00Z') },
      existing,
      dayLimit: 11,
    });
    expect(result.fits).toBe(true);
  });

  it('never blocks an uncapped car', () => {
    expect(
      fitsMonthlyDayCap({ requested: { startAt: new Date('2026-12-01'), endAt: new Date('2026-12-31') }, existing, dayLimit: null }).fits,
    ).toBe(true);
  });
});
