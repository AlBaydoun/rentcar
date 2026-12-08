/**
 * Usage: how long and how far a car is being driven, against the limits that
 * apply to it.
 *
 * Two kinds of limit exist. A trip has a time window and a distance allowance,
 * both frozen into the booking. A car can also carry the owner's own monthly
 * caps — the owner who lends their car out but does not want 4,000 km a month
 * put on it.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/* -------------------------------------------------------------------------- */
/* The trip in progress                                                        */
/* -------------------------------------------------------------------------- */

export type TripUsageState =
  | 'NOT_STARTED'
  | 'ON_TRACK'
  | 'TRENDING_OVER'
  | 'OVER_ALLOWANCE'
  | 'OVERDUE';

export interface TripUsage {
  readonly bookedHours: number;
  readonly elapsedHours: number;
  /** Negative once the return time has passed. */
  readonly remainingHours: number;
  /** 0-1 through the booked window, capped at 1. */
  readonly timeProgress: number;
  readonly overdueMinutes: number;

  readonly kmDriven: number | null;
  /** Null means unlimited. */
  readonly kmAllowance: number | null;
  readonly kmRemaining: number | null;
  /** 0-1+ of the allowance used; can exceed 1. */
  readonly kmProgress: number | null;
  /** Straight-line extrapolation of the pace so far to the end of the window. */
  readonly projectedKm: number | null;
  readonly projectedOverrunKm: number | null;

  readonly state: TripUsageState;
}

/**
 * Projecting from the first hour of a trip is noise — the drive to the motorway
 * looks like a 2,000 km week. A pace is only extrapolated once this much of the
 * trip has passed.
 */
const MIN_HOURS_TO_PROJECT = 6;
const MIN_SHARE_TO_PROJECT = 0.1;

export function tripUsage(input: {
  startAt: Date;
  endAt: Date;
  now: Date;
  /** Null or non-finite means unlimited. */
  includedKm: number | null;
  startOdometerKm: number | null;
  currentOdometerKm: number | null;
  /** Minutes past the return time before it counts as late. */
  graceMinutes: number;
  returnedAt?: Date | null;
}): TripUsage {
  const end = input.returnedAt ?? input.now;
  const bookedHours = Math.max(0, (input.endAt.getTime() - input.startAt.getTime()) / HOUR);
  const elapsedHours = Math.max(0, (end.getTime() - input.startAt.getTime()) / HOUR);
  const remainingHours = (input.endAt.getTime() - end.getTime()) / HOUR;
  const timeProgress = bookedHours > 0 ? Math.min(1, elapsedHours / bookedHours) : 0;

  const lateMs = end.getTime() - input.endAt.getTime() - input.graceMinutes * 60_000;
  const overdueMinutes = input.returnedAt ? 0 : Math.max(0, Math.round(lateMs / 60_000));

  const kmAllowance =
    input.includedKm !== null && Number.isFinite(input.includedKm) ? input.includedKm : null;
  const kmDriven =
    input.startOdometerKm !== null && input.currentOdometerKm !== null
      ? Math.max(0, input.currentOdometerKm - input.startOdometerKm)
      : null;

  const canProject =
    kmDriven !== null &&
    elapsedHours >= Math.max(MIN_HOURS_TO_PROJECT, bookedHours * MIN_SHARE_TO_PROJECT) &&
    elapsedHours < bookedHours;
  const projectedKm = canProject
    ? Math.round((kmDriven / elapsedHours) * bookedHours)
    : kmDriven;

  const kmRemaining = kmAllowance !== null && kmDriven !== null ? kmAllowance - kmDriven : null;
  const kmProgress =
    kmAllowance !== null && kmDriven !== null && kmAllowance > 0 ? kmDriven / kmAllowance : null;
  const projectedOverrunKm =
    kmAllowance !== null && projectedKm !== null ? Math.max(0, projectedKm - kmAllowance) : null;

  let state: TripUsageState;
  if (input.now < input.startAt) state = 'NOT_STARTED';
  else if (overdueMinutes > 0) state = 'OVERDUE';
  else if (kmRemaining !== null && kmRemaining < 0) state = 'OVER_ALLOWANCE';
  else if (projectedOverrunKm !== null && projectedOverrunKm > 0) state = 'TRENDING_OVER';
  else state = 'ON_TRACK';

  return {
    bookedHours,
    elapsedHours,
    remainingHours,
    timeProgress,
    overdueMinutes,
    kmDriven,
    kmAllowance,
    kmRemaining,
    kmProgress,
    projectedKm,
    projectedOverrunKm,
    state,
  };
}

export const TRIP_USAGE_LABELS: Record<TripUsageState, string> = {
  NOT_STARTED: 'Not started',
  ON_TRACK: 'On track',
  TRENDING_OVER: 'Heading over allowance',
  OVER_ALLOWANCE: 'Over allowance',
  OVERDUE: 'Return overdue',
};

/* -------------------------------------------------------------------------- */
/* Usage over a period, against the owner's caps                               */
/* -------------------------------------------------------------------------- */

export interface UsageTrip {
  readonly startAt: Date;
  readonly endAt: Date;
  /** Kilometres for the whole trip, if known. */
  readonly km: number | null;
}

export type LimitState = 'UNCAPPED' | 'WITHIN' | 'NEAR' | 'REACHED';

export interface LimitUse {
  readonly limit: number | null;
  readonly used: number;
  /** 0-1+, null when uncapped. */
  readonly share: number | null;
  readonly state: LimitState;
}

export interface PeriodUsage {
  readonly windowDays: number;
  readonly tripCount: number;
  readonly tripDays: number;
  readonly km: number;
  /** Share of the window the car was out on a trip. */
  readonly utilisation: number;
  readonly kmLimit: LimitUse;
  readonly dayLimit: LimitUse;
}

/** At or above this share of a cap, it is close enough to warn about. */
export const NEAR_LIMIT_SHARE = 0.85;

function limitUse(used: number, limit: number | null): LimitUse {
  if (limit === null || limit <= 0) return { limit: null, used, share: null, state: 'UNCAPPED' };
  const share = used / limit;
  const state: LimitState = share >= 1 ? 'REACHED' : share >= NEAR_LIMIT_SHARE ? 'NEAR' : 'WITHIN';
  return { limit, used, share, state };
}

/**
 * Trips are counted for the part of them that falls inside the window, so a
 * week-long trip straddling the first of the month is split between months
 * rather than counted twice or not at all. Distance is prorated the same way.
 */
export function periodUsage(input: {
  trips: readonly UsageTrip[];
  windowStart: Date;
  windowEnd: Date;
  kmLimit: number | null;
  dayLimit: number | null;
}): PeriodUsage {
  const windowMs = Math.max(1, input.windowEnd.getTime() - input.windowStart.getTime());
  let tripCount = 0;
  let tripMs = 0;
  let km = 0;

  for (const trip of input.trips) {
    const start = Math.max(trip.startAt.getTime(), input.windowStart.getTime());
    const end = Math.min(trip.endAt.getTime(), input.windowEnd.getTime());
    if (end <= start) continue;
    tripCount += 1;
    tripMs += end - start;
    const length = trip.endAt.getTime() - trip.startAt.getTime();
    if (trip.km !== null && length > 0) km += trip.km * ((end - start) / length);
  }

  const tripDays = Math.round((tripMs / DAY) * 10) / 10;
  const roundedKm = Math.round(km);

  return {
    windowDays: Math.round((windowMs / DAY) * 10) / 10,
    tripCount,
    tripDays,
    km: roundedKm,
    utilisation: Math.min(1, tripMs / windowMs),
    kmLimit: limitUse(roundedKm, input.kmLimit),
    dayLimit: limitUse(tripDays, input.dayLimit),
  };
}

/**
 * Whether a requested trip fits inside the owner's monthly trip-day cap.
 *
 * Checked per calendar month the trip touches, because the cap is monthly and
 * a trip across month-end draws on both.
 */
export function fitsMonthlyDayCap(input: {
  requested: { startAt: Date; endAt: Date };
  existing: readonly { startAt: Date; endAt: Date }[];
  dayLimit: number | null;
}): { fits: true } | { fits: false; month: Date; wouldUse: number; limit: number } {
  if (input.dayLimit === null || input.dayLimit <= 0) return { fits: true };

  const months: Date[] = [];
  const cursor = new Date(
    Date.UTC(input.requested.startAt.getUTCFullYear(), input.requested.startAt.getUTCMonth(), 1),
  );
  while (cursor < input.requested.endAt) {
    months.push(new Date(cursor));
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }

  for (const month of months) {
    const next = new Date(month);
    next.setUTCMonth(next.getUTCMonth() + 1);
    const usage = periodUsage({
      trips: [...input.existing, input.requested].map((trip) => ({ ...trip, km: null })),
      windowStart: month,
      windowEnd: next,
      kmLimit: null,
      dayLimit: input.dayLimit,
    });
    if (usage.tripDays > input.dayLimit) {
      return { fits: false, month, wouldUse: usage.tripDays, limit: input.dayLimit };
    }
  }
  return { fits: true };
}
