import { describe, expect, it } from 'vitest';
import { isPastRetention, locationCutoff, locationHolds, LOCATION_RETENTION_DAYS } from './retention';

const NOW = new Date('2026-12-09T12:00:00Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000);

describe('locationCutoff', () => {
  it('is ninety days back by default', () => {
    expect(LOCATION_RETENTION_DAYS).toBe(90);
    expect(locationCutoff(NOW).toISOString()).toBe('2026-09-10T12:00:00.000Z');
  });
});

describe('locationHolds', () => {
  it('holds running trips, disputes and open claims — and nothing else', () => {
    const holds = locationHolds([
      { id: 'running', status: 'ACTIVE', claimStatuses: [] },
      { id: 'returning', status: 'RETURN_PENDING', claimStatuses: [] },
      { id: 'disputed', status: 'DISPUTED', claimStatuses: [] },
      { id: 'claimed', status: 'COMPLETED', claimStatuses: ['RESOLVED_NO_FAULT', 'UNDER_REVIEW'] },
      { id: 'settled', status: 'COMPLETED', claimStatuses: ['RESOLVED_RENTER_LIABLE'] },
      { id: 'quiet', status: 'COMPLETED', claimStatuses: [] },
    ]);
    expect(Object.fromEntries(holds)).toEqual({
      running: 'TRIP_RUNNING',
      returning: 'TRIP_RUNNING',
      disputed: 'DISPUTE',
      claimed: 'OPEN_CLAIM',
    });
  });
});

describe('isPastRetention', () => {
  const cutoff = locationCutoff(NOW);
  const holds = locationHolds([{ id: 'claimed', status: 'COMPLETED', claimStatuses: ['OPEN'] }]);

  it('keeps anything recorded inside the ninety days', () => {
    expect(isPastRetention({ recordedAt: daysAgo(89), bookingId: null }, cutoff, holds)).toBe(false);
  });

  it('deletes older positions, parked or on a finished trip', () => {
    expect(isPastRetention({ recordedAt: daysAgo(91), bookingId: null }, cutoff, holds)).toBe(true);
    expect(isPastRetention({ recordedAt: daysAgo(120), bookingId: 'finished' }, cutoff, holds)).toBe(true);
  });

  it('keeps the route of a trip under an open claim, however old', () => {
    expect(isPastRetention({ recordedAt: daysAgo(200), bookingId: 'claimed' }, cutoff, holds)).toBe(false);
  });

  it('releases that route once the claim is resolved', () => {
    const resolved = locationHolds([{ id: 'claimed', status: 'COMPLETED', claimStatuses: ['RESOLVED_NO_FAULT'] }]);
    expect(isPastRetention({ recordedAt: daysAgo(200), bookingId: 'claimed' }, cutoff, resolved)).toBe(true);
  });
});
