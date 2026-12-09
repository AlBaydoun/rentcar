import { formatAge, SPEED_ALERT_KPH, type DeviceState, type TraceSummary } from './telemetry';
import type { TripUsage } from './usage';
import type { MechanicalAssessment } from './mechanical';
import type { DamageSummary } from './damage';
import type { CountryCode } from '../types';

/**
 * The operations queue.
 *
 * Alerts are derived, never stored: they are recomputed from the car's current
 * state every time the console loads. A stored alert can disagree with the
 * world it describes — a "car overdue" row that outlives the return — and a
 * derived one cannot.
 */

export type AlertPriority = 'CRITICAL' | 'HIGH' | 'MEDIUM';
export type AlertCategory = 'LOCATION' | 'USAGE' | 'DAMAGE' | 'MECHANICAL' | 'DEVICE';

export interface FleetAlert {
  /** Stable for a given car and condition, so React keys and dismissals hold. */
  readonly id: string;
  readonly vehicleId: string;
  readonly priority: AlertPriority;
  readonly category: AlertCategory;
  readonly title: string;
  readonly detail: string;
}

export interface CarSignals {
  readonly vehicleId: string;
  readonly country: CountryCode;
  readonly now: Date;
  /** Operations has taken it off the market. */
  readonly grounded: boolean;
  /** Listed and bookable right now. */
  readonly listed: boolean;
  readonly onTrip: boolean;
  readonly tripReference: string | null;
  readonly device: DeviceState;
  readonly lastPingAt: Date | null;
  readonly trip: TripUsage | null;
  readonly trace: TraceSummary | null;
  readonly mechanical: MechanicalAssessment;
  readonly damage: DamageSummary;
  /** Starts of confirmed trips in the next 48 hours. */
  readonly nextTripStartsAt: Date | null;
}

const PRIORITY_RANK: Record<AlertPriority, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2 };
const CATEGORY_RANK: Record<AlertCategory, number> = {
  MECHANICAL: 0,
  LOCATION: 1,
  USAGE: 2,
  DAMAGE: 3,
  DEVICE: 4,
};

function hoursAndMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

export function alertsFor(car: CarSignals): FleetAlert[] {
  const alerts: FleetAlert[] = [];
  const push = (
    key: string,
    priority: AlertPriority,
    category: AlertCategory,
    title: string,
    detail: string,
  ) => alerts.push({ id: `${car.vehicleId}:${key}`, vehicleId: car.vehicleId, priority, category, title, detail });

  // ---- Mechanical ------------------------------------------------------------
  const unsafe = car.mechanical.findings.filter((finding) => finding.level === 'UNSAFE');
  if (unsafe.length > 0 && !car.grounded) {
    const first = unsafe[0];
    const more = unsafe.length > 1 ? ` (+${unsafe.length - 1} more)` : '';
    if (car.onTrip) {
      push('unsafe-on-trip', 'CRITICAL', 'MECHANICAL', `On a trip with a safety defect: ${first.title}${more}`, `${first.detail} Contact the renter.`);
    } else if (car.listed) {
      const soon = car.nextTripStartsAt
        ? ` A confirmed trip starts in ${formatAge(car.now, car.nextTripStartsAt)}.`
        : '';
      push('unsafe-listed', 'CRITICAL', 'MECHANICAL', `Unsafe to rent but still listed: ${first.title}${more}`, `${first.detail}${soon}`);
    }
  }
  const attention = car.mechanical.findings.filter((finding) => finding.level === 'ATTENTION');
  if (attention.length > 0 && !car.grounded) {
    const more = attention.length > 1 ? ` (+${attention.length - 1} more)` : '';
    push('attention', 'MEDIUM', 'MECHANICAL', `${attention[0].title}${more}`, attention[0].detail);
  }

  // ---- Location --------------------------------------------------------------
  if (car.onTrip && car.trace) {
    if (car.trace.firstOutsideAt) {
      push(
        'left-market',
        'CRITICAL',
        'LOCATION',
        `Left ${car.country === 'DE' ? 'Germany' : 'Lebanon'} without a cross-border permit`,
        `First seen outside ${formatAge(car.trace.firstOutsideAt, car.now)} ago, up to ${Math.round(car.trace.furthestOutsideKm)} km beyond the border. Insurance cover may not apply.`,
      );
    }
    if (car.trace.speeding.length > 0) {
      const peak = Math.max(...car.trace.speeding.map((event) => event.peakKph));
      push(
        'speeding',
        'HIGH',
        'LOCATION',
        `Reached ${peak} km/h`,
        `${car.trace.speeding.length} ${car.trace.speeding.length === 1 ? 'stretch' : 'stretches'} above ${SPEED_ALERT_KPH[car.country]} km/h on ${car.tripReference ?? 'this trip'}.`,
      );
    }
  }

  // ---- Usage -----------------------------------------------------------------
  if (car.trip) {
    if (car.trip.state === 'OVERDUE') {
      push(
        'overdue',
        'CRITICAL',
        'USAGE',
        `Return overdue by ${hoursAndMinutes(car.trip.overdueMinutes)}`,
        `${car.tripReference ?? 'The trip'} should have ended. Late fees are accruing; if the renter is unreachable, this becomes a recovery.`,
      );
    } else if (car.trip.state === 'OVER_ALLOWANCE' && car.trip.kmRemaining !== null) {
      push(
        'over-km',
        'HIGH',
        'USAGE',
        `${-car.trip.kmRemaining} km over the allowance`,
        `${car.trip.kmDriven} of ${car.trip.kmAllowance} km driven with ${Math.max(0, Math.round(car.trip.remainingHours))} h of the trip left.`,
      );
    } else if (car.trip.state === 'TRENDING_OVER' && car.trip.projectedOverrunKm !== null) {
      push(
        'trending-km',
        'MEDIUM',
        'USAGE',
        `On course for ~${car.trip.projectedOverrunKm} km over the allowance`,
        `${car.trip.kmDriven} of ${car.trip.kmAllowance} km used ${Math.round(car.trip.timeProgress * 100)}% of the way through the trip.`,
      );
    }
  }

  // ---- Damage ----------------------------------------------------------------
  if (car.damage.unclaimedTripDamage > 0) {
    push(
      'unclaimed-damage',
      'HIGH',
      'DAMAGE',
      `${car.damage.unclaimedTripDamage} new ${car.damage.unclaimedTripDamage === 1 ? 'damage' : 'damages'} from a trip, no claim opened`,
      'Damage found at return has to be claimed while the evidence is fresh and the deposit is still held.',
    );
  }

  // ---- Device ----------------------------------------------------------------
  const silentFor = car.lastPingAt ? `${formatAge(car.lastPingAt, car.now)}` : 'ever';
  if (car.onTrip && (car.device === 'STALE' || car.device === 'OFFLINE')) {
    push(
      'silent-on-trip',
      'CRITICAL',
      'DEVICE',
      'Not reporting during a trip',
      `Last heard from ${silentFor === 'ever' ? 'never' : `${silentFor} ago`}. Unplugged units are the first sign of a theft.`,
    );
  } else if (car.device === 'OFFLINE') {
    // Every car is tracked at all times, so a silent unit means nobody knows
    // where the car is — grounded or not, that is today's problem.
    push(
      'offline',
      'HIGH',
      'DEVICE',
      'Position unknown — telematics unit offline',
      `Silent for ${silentFor}. Check with the owner: an unplugged unit is often the first sign of a theft.`,
    );
  } else if (car.device === 'NO_DEVICE' && car.listed) {
    // Owners are told a unit is fitted before a car goes live; one listed without
    // it breaks that condition and cannot be located at all.
    push(
      'no-device',
      'HIGH',
      'DEVICE',
      'Listed without a telematics unit',
      'This car cannot be located, parked or on a trip, and its trips cannot be checked for speed or geofenced. Fit a unit before its next booking.',
    );
  }

  return alerts.sort(
    (a, b) =>
      PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
      CATEGORY_RANK[a.category] - CATEGORY_RANK[b.category],
  );
}

export function sortAlerts(alerts: readonly FleetAlert[]): FleetAlert[] {
  return [...alerts].sort(
    (a, b) =>
      PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
      CATEGORY_RANK[a.category] - CATEGORY_RANK[b.category],
  );
}

export const PRIORITY_LABELS: Record<AlertPriority, string> = {
  CRITICAL: 'Act now',
  HIGH: 'Today',
  MEDIUM: 'This week',
};
