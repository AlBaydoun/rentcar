'use server';

import { revalidatePath } from 'next/cache';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/auth/session';
import { estimateRepairCost } from '@/lib/domain/inspection';
import { canTransitionDamage, DAMAGE_STATUS_LABELS, PART_PLAN_POSITION } from '@/lib/domain/fleet/damage';
import { INSPECTION_NAME, parseFaultCodes } from '@/lib/domain/fleet/mechanical';
import { money } from '@/lib/domain/money';
import type { CountryCode, DamageStatus } from '@/lib/domain/types';
import { loadFleetCar, ON_TRIP_STATUSES } from '@/lib/server/fleet';
import {
  damageStatusSchema,
  fieldErrors,
  groundVehicleSchema,
  logDamageSchema,
  logServiceSchema,
} from '@/lib/validation';

export interface FleetActionState {
  ok: boolean;
  message?: string;
  errors?: Record<string, string>;
}

/** Operations only. Returns the admin, or a refusal the form can show. */
async function requireAdmin(): Promise<{ id: string; fullName: string } | FleetActionState> {
  const user = await requireUser();
  if (user.role !== 'ADMIN') return { ok: false, message: 'Operations access required.' };
  return { id: user.id, fullName: user.fullName };
}

function refresh(vehicleId: string) {
  revalidatePath('/admin');
  revalidatePath('/admin/fleet');
  revalidatePath(`/admin/fleet/${vehicleId}`);
  revalidatePath('/dashboard/cars');
  revalidatePath('/search');
}

const currencyOf = (country: string) => (country === 'DE' ? 'EUR' : 'USD');

/* -------------------------------------------------------------------------- */
/* Grounding                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Takes a car off the market. It cannot take a car off the road — a trip in
 * progress carries on — but nothing new can be booked, and everyone with a
 * trip coming up hears about it from us before they find out at the kerb.
 */
export async function groundVehicleAction(
  _prev: FleetActionState,
  formData: FormData,
): Promise<FleetActionState> {
  const admin = await requireAdmin();
  if ('ok' in admin) return admin;

  const parsed = groundVehicleSchema.safeParse({
    vehicleId: formData.get('vehicleId'),
    reason: formData.get('reason'),
  });
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error) };

  const vehicle = await prisma.vehicle.findUnique({
    where: { id: parsed.data.vehicleId },
    include: {
      bookings: {
        where: { status: { in: ['APPROVED_AWAITING_PAYMENT', 'CONFIRMED', 'HANDOVER_PENDING'] }, startAt: { gt: new Date() } },
        select: { id: true, reference: true, renterId: true },
      },
    },
  });
  if (!vehicle) return { ok: false, message: 'Car not found.' };
  if (vehicle.status === 'SUSPENDED') return { ok: false, message: 'This car is already grounded.' };
  if (!['LISTED', 'PAUSED'].includes(vehicle.status)) {
    return { ok: false, message: `A ${vehicle.status.toLowerCase()} car is not on the market to begin with.` };
  }

  const name = `${vehicle.make} ${vehicle.model}`;
  await prisma.$transaction([
    prisma.vehicle.update({
      where: { id: vehicle.id },
      data: {
        status: 'SUSPENDED',
        statusBeforeSuspension: vehicle.status,
        suspendedReason: parsed.data.reason,
        suspendedAt: new Date(),
        suspendedBy: admin.id,
      },
    }),
    prisma.notification.create({
      data: {
        userId: vehicle.ownerId,
        kind: 'VEHICLE',
        title: `Your ${name} has been taken off the market`,
        body: parsed.data.reason,
        href: '/dashboard/cars',
      },
    }),
    ...vehicle.bookings.map((booking) =>
      prisma.notification.create({
        data: {
          userId: booking.renterId,
          kind: 'BOOKING',
          title: `Your trip ${booking.reference} may be affected`,
          body: `We have taken the ${name} off the market while a safety issue is fixed. We will be in touch before your trip — you will not be charged for a car that cannot go.`,
          href: `/dashboard/trips/${booking.id}`,
        },
      }),
    ),
  ]);

  refresh(vehicle.id);
  const affected = vehicle.bookings.length;
  return {
    ok: true,
    message:
      affected > 0
        ? `Grounded. The owner and ${affected} renter${affected === 1 ? '' : 's'} with upcoming trips have been told.`
        : 'Grounded. The owner has been told why.',
  };
}

/**
 * Puts a grounded car back where it was — listed, or paused if the owner had
 * paused it. Refused while the car's own latest reading still says it is
 * unsafe: the way back is to record the repair, not to overrule the data.
 */
export async function returnToServiceAction(
  _prev: FleetActionState,
  formData: FormData,
): Promise<FleetActionState> {
  const admin = await requireAdmin();
  if ('ok' in admin) return admin;

  const vehicleId = String(formData.get('vehicleId') ?? '');
  const car = await loadFleetCar(vehicleId);
  if (!car) return { ok: false, message: 'Car not found.' };
  if (!car.grounded) return { ok: false, message: 'This car is not grounded.' };

  const unsafe = car.mechanical.findings.find((finding) => finding.level === 'UNSAFE');
  if (unsafe) {
    return {
      ok: false,
      message: `The latest reading still says unsafe — ${unsafe.title.toLowerCase()}. Record the repair or a fresh reading first.`,
    };
  }

  const vehicle = await prisma.vehicle.findUniqueOrThrow({ where: { id: vehicleId } });
  const restore = vehicle.statusBeforeSuspension === 'PAUSED' ? 'PAUSED' : 'LISTED';
  await prisma.$transaction([
    prisma.vehicle.update({
      where: { id: vehicleId },
      data: {
        status: restore,
        statusBeforeSuspension: null,
        suspendedReason: null,
        suspendedAt: null,
        suspendedBy: null,
      },
    }),
    prisma.notification.create({
      data: {
        userId: vehicle.ownerId,
        kind: 'VEHICLE',
        title: `Your ${vehicle.make} ${vehicle.model} is back`,
        body: restore === 'LISTED' ? 'It is listed and bookable again.' : 'It is back in service and still paused, as you left it.',
        href: '/dashboard/cars',
      },
    }),
  ]);

  refresh(vehicleId);
  return { ok: true, message: restore === 'LISTED' ? 'Back on the market.' : 'Back in service, still paused by the owner.' };
}

/* -------------------------------------------------------------------------- */
/* Damage register                                                             */
/* -------------------------------------------------------------------------- */

export async function logDamageAction(
  _prev: FleetActionState,
  formData: FormData,
): Promise<FleetActionState> {
  const admin = await requireAdmin();
  if ('ok' in admin) return admin;

  const parsed = logDamageSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error) };
  const input = parsed.data;

  const vehicle = await prisma.vehicle.findUnique({
    where: { id: input.vehicleId },
    include: { bookings: { where: { status: { in: [...ON_TRIP_STATUSES] } }, select: { id: true } } },
  });
  if (!vehicle) return { ok: false, message: 'Car not found.' };

  const trip = vehicle.bookings[0];
  if (input.attributeToTrip && !trip) {
    return { ok: false, errors: { attributeToTrip: 'There is no trip in progress to attribute this to.' } };
  }

  const fallback = PART_PLAN_POSITION[input.part];
  const currency = currencyOf(vehicle.country);
  await prisma.damageReport.create({
    data: {
      vehicleId: vehicle.id,
      bookingId: input.attributeToTrip ? trip!.id : null,
      part: input.part,
      kind: input.kind,
      severity: input.severity,
      planX: input.planX ?? fallback.x,
      planZ: input.planZ ?? fallback.z,
      sizeCm: input.sizeCm ?? null,
      description: input.description,
      source: 'ADMIN',
      // Found between trips, nobody can say which trip did it.
      attribution: input.attributeToTrip ? 'TRIP' : 'UNATTRIBUTED',
      estimatedCost: estimateRepairCost(input, money(vehicle.estimatedValue, currency)).amount,
      reportedBy: admin.id,
    },
  });

  refresh(vehicle.id);
  return { ok: true, message: 'Added to the register.' };
}

/**
 * Moves a register entry along. Putting trip damage under claim opens a real
 * claim against that booking, so the dispute process and the deposit hold pick
 * it up — the register is not a parallel system.
 */
export async function updateDamageStatusAction(
  _prev: FleetActionState,
  formData: FormData,
): Promise<FleetActionState> {
  const admin = await requireAdmin();
  if ('ok' in admin) return admin;

  const parsed = damageStatusSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error) };
  const input = parsed.data;

  const entry = await prisma.damageReport.findUnique({
    where: { id: input.damageId },
    include: { booking: { select: { id: true, reference: true, currency: true } } },
  });
  if (!entry) return { ok: false, message: 'That entry no longer exists.' };

  const from = entry.status as DamageStatus;
  if (!canTransitionDamage(from, input.status)) {
    return {
      ok: false,
      message: `${DAMAGE_STATUS_LABELS[from]} cannot become ${DAMAGE_STATUS_LABELS[input.status].toLowerCase()}.`,
    };
  }

  let claimId = entry.claimId;
  if (input.status === 'UNDER_CLAIM' && !claimId) {
    if (!entry.booking) {
      return { ok: false, message: 'Only damage attributed to a trip can be claimed — there is nobody to claim from.' };
    }
    const claim = await prisma.claim.create({
      data: {
        bookingId: entry.booking.id,
        openedBy: admin.id,
        description: `${entry.description} (from the damage register)`,
        claimedAmount: entry.estimatedCost,
        evidenceJson: entry.photosJson,
      },
    });
    claimId = claim.id;
  }

  const resolves = input.status === 'REPAIRED' || input.status === 'ACCEPTED_WEAR';
  await prisma.damageReport.update({
    where: { id: entry.id },
    data: {
      status: input.status,
      claimId,
      repairCost: input.status === 'REPAIRED' ? (input.repairCost !== undefined ? Math.round(input.repairCost * 100) : null) : entry.repairCost,
      resolvedAt: resolves ? new Date() : null,
      resolvedBy: resolves ? admin.id : null,
      resolutionNote: resolves ? (input.note || null) : null,
    },
  });

  refresh(entry.vehicleId);
  return {
    ok: true,
    message:
      input.status === 'UNDER_CLAIM'
        ? `Claim opened against ${entry.booking?.reference}.`
        : `Marked ${DAMAGE_STATUS_LABELS[input.status].toLowerCase()}.`,
  };
}

/* -------------------------------------------------------------------------- */
/* Service and readings                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Records work done on the car, and the readings taken while it was in the
 * workshop. This is the only way an unsafe car becomes safe in the system:
 * the evidence has to come in, not an override.
 */
export async function logServiceAction(
  _prev: FleetActionState,
  formData: FormData,
): Promise<FleetActionState> {
  const admin = await requireAdmin();
  if ('ok' in admin) return admin;

  const parsed = logServiceSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error) };
  const input = parsed.data;

  const vehicle = await prisma.vehicle.findUnique({
    where: { id: input.vehicleId },
    include: { mechanical: { orderBy: { recordedAt: 'desc' }, take: 1 } },
  });
  if (!vehicle) return { ok: false, message: 'Car not found.' };

  // The form sends a calendar date in the car's own market. Compare it on that
  // calendar, not as UTC midnight — at half past midnight in Beirut "today" is
  // already tomorrow in UTC terms, and honest work would be refused as future.
  const now = new Date();
  const zone = vehicle.country === 'DE' ? 'Europe/Berlin' : 'Asia/Beirut';
  const marketToday = now.toLocaleDateString('en-CA', { timeZone: zone });
  const day = input.performedAt.slice(0, 10);
  if (day > marketToday) {
    return { ok: false, errors: { performedAt: 'Work cannot be recorded before it has happened.' } };
  }
  // Today's work is recorded as now; earlier work at midday, which falls on the
  // same calendar date in both markets.
  const performedAt = day === marketToday ? now : new Date(`${day}T12:00:00Z`);
  const previous = vehicle.mechanical[0];
  if (previous && input.odometerKm < previous.odometerKm && performedAt > previous.recordedAt) {
    return {
      ok: false,
      errors: { odometerKm: `The car already read ${previous.odometerKm.toLocaleString('en-GB')} km before this date.` },
    };
  }

  const currency = currencyOf(vehicle.country);
  const country = vehicle.country as CountryCode;

  // A new reading carries forward everything not measured at this visit.
  const reading = {
    oilLifePct: input.kind === 'SERVICE' ? (vehicle.fuelType === 'ELECTRIC' ? null : 100) : (previous?.oilLifePct ?? null),
    brakeFrontPct: input.brakeFrontPct ?? previous?.brakeFrontPct ?? null,
    brakeRearPct: input.brakeRearPct ?? previous?.brakeRearPct ?? null,
    tyreFrontLeftMm: input.tyreFrontLeftMm ?? previous?.tyreFrontLeftMm ?? null,
    tyreFrontRightMm: input.tyreFrontRightMm ?? previous?.tyreFrontRightMm ?? null,
    tyreRearLeftMm: input.tyreRearLeftMm ?? previous?.tyreRearLeftMm ?? null,
    tyreRearRightMm: input.tyreRearRightMm ?? previous?.tyreRearRightMm ?? null,
    tyreSeason: input.tyreSeason ?? previous?.tyreSeason ?? null,
    batteryVolts: input.batteryVolts ?? previous?.batteryVolts ?? null,
    batteryHealthPct: previous?.batteryHealthPct ?? null,
    coolantOk: input.kind === 'SERVICE' || input.kind === 'REPAIR' ? true : (previous?.coolantOk ?? true),
    lightsOk: input.kind === 'SERVICE' || input.kind === 'REPAIR' ? true : (previous?.lightsOk ?? true),
    faultCodesJson: input.clearFaults ? '[]' : (previous?.faultCodesJson ?? '[]'),
  };

  const operations: Prisma.PrismaPromise<unknown>[] = [
    prisma.serviceRecord.create({
      data: {
        vehicleId: vehicle.id,
        performedAt,
        odometerKm: input.odometerKm,
        kind: input.kind,
        description: input.description,
        cost: Math.round((input.cost ?? 0) * 100),
        currency,
        workshop: input.workshop || null,
        recordedBy: admin.id,
      },
    }),
    prisma.mechanicalReport.create({
      data: {
        vehicleId: vehicle.id,
        recordedAt: performedAt,
        source: 'WORKSHOP',
        odometerKm: input.odometerKm,
        ...reading,
        notes: input.description,
        recordedBy: admin.id,
      },
    }),
    prisma.vehicle.update({
      where: { id: vehicle.id },
      data: { odometerKm: Math.max(vehicle.odometerKm, input.odometerKm) },
    }),
  ];

  // A passed inspection is a new certificate, with the market's own validity.
  if (input.kind === 'INSPECTION') {
    const expiresAt = new Date(performedAt);
    expiresAt.setUTCMonth(expiresAt.getUTCMonth() + (country === 'DE' ? 24 : 12));
    operations.push(
      prisma.document.create({
        data: {
          vehicleId: vehicle.id,
          type: 'TECHNICAL_INSPECTION',
          status: 'VERIFIED',
          issuingCountry: country,
          issuedAt: performedAt,
          expiresAt,
          reviewedAt: new Date(),
          reviewedBy: admin.id,
        },
      }),
    );
  }

  await prisma.$transaction(operations);

  const cleared = input.clearFaults ? parseFaultCodes(previous?.faultCodesJson ?? '[]').length : 0;
  refresh(vehicle.id);
  return {
    ok: true,
    message: [
      'Recorded.',
      input.kind === 'INSPECTION' ? `New ${INSPECTION_NAME[country]} on file.` : null,
      cleared > 0 ? `${cleared} fault code${cleared === 1 ? '' : 's'} cleared.` : null,
    ]
      .filter(Boolean)
      .join(' '),
  };
}
