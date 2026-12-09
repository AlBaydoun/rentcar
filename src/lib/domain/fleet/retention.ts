/**
 * How long location history is kept.
 *
 * Every car is tracked at all times, so the position history is, in effect, a
 * record of where its owner has been. It is kept for ninety days and then
 * deleted — with one kind of exception, made narrowly: a trip whose route is
 * still needed. That is a trip still running (its trace is being analysed
 * against its own booking) or a trip under an open claim or dispute (its route
 * may be the evidence that settles it). Once the trip ends or the claim
 * closes, its history falls back under the ninety days, counted from when each
 * position was recorded — so a route held for a long claim is purged on the
 * first run after the claim is resolved.
 *
 * The car's single last-known position is not history: it is the answer to
 * "where is the car now", which is the point of tracking, so it is kept while
 * the car is on the platform. Once a car is archived it has no "now" worth
 * knowing, and that position goes as soon as it, too, passes retention.
 */

export const LOCATION_RETENTION_DAYS = 90;

const DAY = 86_400_000;

/** Positions recorded before this instant are past retention. */
export function locationCutoff(now: Date, days = LOCATION_RETENTION_DAYS): Date {
  return new Date(now.getTime() - days * DAY);
}

/** The trip is still running, so its whole trace is in use. */
export const RUNNING_TRIP_STATUSES = ['ACTIVE', 'RETURN_PENDING'] as const;
/** A booking under dispute holds its route as evidence. */
export const DISPUTED_STATUSES = ['DISPUTED'] as const;
/** A claim in any of these is unresolved. */
export const OPEN_CLAIM_STATUSES = ['OPEN', 'EVIDENCE_REQUESTED', 'UNDER_REVIEW'] as const;

export interface HoldCandidate {
  readonly id: string;
  readonly status: string;
  readonly claimStatuses: readonly string[];
}

export type HoldReason = 'TRIP_RUNNING' | 'DISPUTE' | 'OPEN_CLAIM';

/** Which bookings' routes must survive the purge, and why. */
export function locationHolds(bookings: readonly HoldCandidate[]): Map<string, HoldReason> {
  const holds = new Map<string, HoldReason>();
  for (const booking of bookings) {
    if ((RUNNING_TRIP_STATUSES as readonly string[]).includes(booking.status)) {
      holds.set(booking.id, 'TRIP_RUNNING');
    } else if ((DISPUTED_STATUSES as readonly string[]).includes(booking.status)) {
      holds.set(booking.id, 'DISPUTE');
    } else if (booking.claimStatuses.some((status) => (OPEN_CLAIM_STATUSES as readonly string[]).includes(status))) {
      holds.set(booking.id, 'OPEN_CLAIM');
    }
  }
  return holds;
}

/** Whether one recorded position is due for deletion. */
export function isPastRetention(
  ping: { recordedAt: Date; bookingId: string | null },
  cutoff: Date,
  holds: ReadonlyMap<string, HoldReason>,
): boolean {
  if (ping.recordedAt >= cutoff) return false;
  return ping.bookingId === null || !holds.has(ping.bookingId);
}
