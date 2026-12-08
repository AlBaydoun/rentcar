import 'server-only';
import { prisma } from '@/lib/db';
import { parseFaultCodes } from '@/lib/domain/fleet/mechanical';
import { storedPosition } from '@/lib/domain/fleet/telemetry';
import type { TrackingConsent } from '@/lib/domain/types';
import type { TelematicsPayload } from '@/lib/validation';
import { ON_TRIP_STATUSES } from './fleet';

/**
 * Writes what a car's telematics unit reports.
 *
 * Providers deliver late and out of order, so a reading is never assumed to be
 * the newest: it is filed by its own timestamp, and only replaces the car's
 * "last known" state if it really is later than what is already there.
 */

/** Readings older than this are a unit replaying its buffer after weeks offline. */
const MAX_AGE_MS = 7 * 86_400_000;
/** A unit's clock may run ahead a little; more than this and it is wrong. */
const MAX_SKEW_MS = 5 * 60_000;

export type IngestResult =
  | { status: 'UNKNOWN_DEVICE' }
  | { status: 'ACCEPTED'; vehicleId: string; accepted: number; rejected: number; coarsened: number };

export async function ingestTelematics(payload: TelematicsPayload, now = new Date()): Promise<IngestResult> {
  const vehicle = await prisma.vehicle.findUnique({
    where: { telematicsId: payload.deviceId },
    include: {
      bookings: { where: { status: { in: [...ON_TRIP_STATUSES] } }, select: { id: true, startAt: true } },
      mechanical: { orderBy: { recordedAt: 'desc' }, take: 1 },
    },
  });
  if (!vehicle) return { status: 'UNKNOWN_DEVICE' };

  const consent = vehicle.trackingConsent as TrackingConsent;
  const trip = vehicle.bookings[0] ?? null;

  const readings = payload.readings
    .map((reading) => ({ ...reading, at: new Date(reading.recordedAt) }))
    .filter(
      (reading) =>
        reading.at.getTime() >= now.getTime() - MAX_AGE_MS && reading.at.getTime() <= now.getTime() + MAX_SKEW_MS,
    )
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  const rejected = payload.readings.length - readings.length;

  let coarsened = 0;
  const rows = readings.map((reading) => {
    // A reading belongs to the trip only if it was taken during it — a late
    // delivery from the evening before pickup is still the owner's evening.
    const bookingId = trip && reading.at >= trip.startAt ? trip.id : null;
    const stored = storedPosition({ lat: reading.lat, lng: reading.lng }, { onTrip: Boolean(bookingId), consent });
    if (stored.coarsened) coarsened += 1;
    return {
      vehicleId: vehicle.id,
      bookingId,
      recordedAt: reading.at,
      lat: stored.lat,
      lng: stored.lng,
      speedKph: Math.round(reading.speedKph),
      heading: reading.heading === undefined ? null : Math.round(reading.heading),
      odometerKm: Math.round(reading.odometerKm),
      fuelLevel: reading.fuelLevel ?? null,
      ignitionOn: reading.ignitionOn,
      batteryV: reading.batteryV ?? null,
    };
  });

  if (rows.length === 0) {
    return { status: 'ACCEPTED', vehicleId: vehicle.id, accepted: 0, rejected, coarsened };
  }

  const newest = rows[rows.length - 1];
  const isNewer = !vehicle.lastPingAt || newest.recordedAt > vehicle.lastPingAt;
  const highestOdometer = Math.max(vehicle.odometerKm, ...rows.map((row) => row.odometerKm));

  // Fault codes change the car's mechanical record, so a new set of codes is a
  // new reading — everything else carried over from the last one.
  const latestWithFaults = [...readings].reverse().find((reading) => reading.faultCodes !== undefined);
  const previous = vehicle.mechanical[0];
  const previousCodes = parseFaultCodes(previous?.faultCodesJson ?? '[]').map((fault) => fault.code).sort().join(',');
  const reportedCodes = latestWithFaults?.faultCodes?.map((fault) => fault.code).sort().join(',');
  const faultsChanged = latestWithFaults !== undefined && reportedCodes !== previousCodes;
  // Battery voltage only means anything at rest; with the engine running it is the alternator talking.
  const restingVolts = [...readings].reverse().find((reading) => !reading.ignitionOn && reading.batteryV !== undefined)?.batteryV;

  await prisma.$transaction([
    prisma.vehiclePing.createMany({ data: rows }),
    prisma.vehicle.update({
      where: { id: vehicle.id },
      data: {
        odometerKm: highestOdometer,
        ...(isNewer
          ? {
              lastPingAt: newest.recordedAt,
              lastLat: newest.lat,
              lastLng: newest.lng,
              lastSpeedKph: newest.speedKph,
              lastFuelLevel: newest.fuelLevel,
              ignitionOn: newest.ignitionOn,
            }
          : {}),
      },
    }),
    ...(faultsChanged && latestWithFaults
      ? [
          prisma.mechanicalReport.create({
            data: {
              vehicleId: vehicle.id,
              recordedAt: latestWithFaults.at,
              source: 'TELEMATICS',
              odometerKm: Math.round(latestWithFaults.odometerKm),
              oilLifePct: previous?.oilLifePct ?? null,
              brakeFrontPct: previous?.brakeFrontPct ?? null,
              brakeRearPct: previous?.brakeRearPct ?? null,
              tyreFrontLeftMm: previous?.tyreFrontLeftMm ?? null,
              tyreFrontRightMm: previous?.tyreFrontRightMm ?? null,
              tyreRearLeftMm: previous?.tyreRearLeftMm ?? null,
              tyreRearRightMm: previous?.tyreRearRightMm ?? null,
              tyreSeason: previous?.tyreSeason ?? null,
              batteryVolts: restingVolts ?? previous?.batteryVolts ?? null,
              batteryHealthPct: previous?.batteryHealthPct ?? null,
              coolantOk: previous?.coolantOk ?? true,
              lightsOk: previous?.lightsOk ?? true,
              faultCodesJson: JSON.stringify(latestWithFaults.faultCodes),
              notes: 'Fault codes reported by the unit.',
            },
          }),
        ]
      : []),
  ]);

  return { status: 'ACCEPTED', vehicleId: vehicle.id, accepted: rows.length, rejected, coarsened };
}
