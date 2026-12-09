import 'server-only';
import { prisma } from '@/lib/db';
import {
  DISPUTED_STATUSES,
  locationCutoff,
  locationHolds,
  OPEN_CLAIM_STATUSES,
  RUNNING_TRIP_STATUSES,
} from '@/lib/domain/fleet/retention';

export interface PurgeResult {
  readonly cutoff: Date;
  readonly deleted: number;
  /** Past retention, but kept because its trip is running or under claim. */
  readonly retainedUnderHold: number;
  readonly holds: number;
  /** Archived cars whose last-known position was cleared. */
  readonly clearedLastKnown: number;
}

/**
 * Deletes position history past the retention period.
 *
 * The query is the database form of `isPastRetention`: older than the cutoff,
 * and either not on a trip or on a trip nobody holds. The explicit null branch
 * matters — SQL's NOT IN never matches a null, so without it parked-car
 * history, which is most of it, would never be deleted at all.
 *
 * Safe to run as often as you like; it only ever removes what is already due.
 */
export async function purgeExpiredLocationHistory(now = new Date()): Promise<PurgeResult> {
  const candidates = await prisma.booking.findMany({
    where: {
      OR: [
        { status: { in: [...RUNNING_TRIP_STATUSES, ...DISPUTED_STATUSES] } },
        { claims: { some: { status: { in: [...OPEN_CLAIM_STATUSES] } } } },
      ],
    },
    select: { id: true, status: true, claims: { select: { status: true } } },
  });
  const holds = locationHolds(
    candidates.map((booking) => ({
      id: booking.id,
      status: booking.status,
      claimStatuses: booking.claims.map((claim) => claim.status),
    })),
  );
  const held = [...holds.keys()];
  const cutoff = locationCutoff(now);

  const { count: deleted } = await prisma.vehiclePing.deleteMany({
    where: {
      recordedAt: { lt: cutoff },
      OR: [{ bookingId: null }, { bookingId: { notIn: held } }],
    },
  });
  const retainedUnderHold =
    held.length === 0
      ? 0
      : await prisma.vehiclePing.count({ where: { recordedAt: { lt: cutoff }, bookingId: { in: held } } });

  // An archived car's last-known position is the last trace of it left; it
  // goes once its last report is as old as the history already deleted.
  const { count: clearedLastKnown } = await prisma.vehicle.updateMany({
    where: { status: 'ARCHIVED', lastPingAt: { lt: cutoff }, lastLat: { not: null } },
    data: { lastLat: null, lastLng: null, lastSpeedKph: null },
  });

  return { cutoff, deleted, retainedUnderHold, holds: holds.size, clearedLastKnown };
}
