import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { getCountry } from '@/lib/domain/countries';
import { alertsFor, sortAlerts, type FleetAlert } from '@/lib/domain/fleet/alerts';
import {
  isOpenDamage,
  summariseDamage,
  type DamageSummary,
  type RegisterEntry,
} from '@/lib/domain/fleet/damage';
import {
  assessMechanical,
  parseFaultCodes,
  type MechanicalAssessment,
  type MechanicalSnapshot,
} from '@/lib/domain/fleet/mechanical';
import {
  analyseTrace,
  deviceState,
  disclosedPosition,
  type DeviceState,
  type PositionDisclosure,
  type TraceSummary,
} from '@/lib/domain/fleet/telemetry';
import { periodUsage, tripUsage, type PeriodUsage, type TripUsage } from '@/lib/domain/fleet/usage';
import type {
  CountryCode,
  Currency,
  DamageAttribution,
  DamageKind,
  DamageSeverity,
  DamageSource,
  DamageStatus,
  FuelType,
  TrackingConsent,
  TyreSeason,
  VehiclePart,
} from '@/lib/domain/types';
import { parseJson } from './mappers';

/**
 * The fleet, as operations sees it.
 *
 * Every assessment here — position, usage, damage, mechanical health, alerts —
 * comes from a pure domain function. This module only gathers the rows those
 * functions need and hands back one view of each car, so the console, the
 * overview counts and the alert queue can never disagree with each other.
 */

const DAY = 86_400_000;

/** The car is with the renter. HANDOVER_PENDING is not: the keys have not moved. */
export const ON_TRIP_STATUSES = ['ACTIVE', 'RETURN_PENDING'] as const;
const UPCOMING_STATUSES = ['APPROVED_AWAITING_PAYMENT', 'CONFIRMED', 'HANDOVER_PENDING'];
/** Statuses whose days count as the car having been used. */
const USED_STATUSES = ['ACTIVE', 'RETURN_PENDING', 'COMPLETED', 'DISPUTED'];
/** How far ahead an upcoming trip makes an unsafe car urgent. */
const URGENT_HORIZON_DAYS = 7;

function fleetInclude(now: Date) {
  const since = new Date(now.getTime() - 120 * DAY);
  return {
    owner: { select: { id: true, fullName: true, email: true, phone: true, ownerType: true } },
    documents: {
      where: { type: 'TECHNICAL_INSPECTION' },
      orderBy: { expiresAt: 'desc' },
      take: 1,
    },
    mechanical: { orderBy: { recordedAt: 'desc' }, take: 1 },
    services: { where: { kind: 'SERVICE' }, orderBy: { performedAt: 'desc' }, take: 1 },
    damage: { orderBy: { reportedAt: 'desc' } },
    bookings: {
      where: {
        OR: [
          { status: { in: [...ON_TRIP_STATUSES, ...UPCOMING_STATUSES] } },
          { status: { in: USED_STATUSES }, endAt: { gte: since } },
        ],
      },
      include: {
        renter: { select: { id: true, fullName: true, phone: true, email: true } },
        inspections: { select: { phase: true, odometerKm: true, completedAt: true } },
      },
      orderBy: { startAt: 'asc' },
    },
    // Trace points only for trips running now; anything older is history and
    // is loaded on the car's own page if at all.
    pings: {
      where: { booking: { status: { in: [...ON_TRIP_STATUSES] } } },
      orderBy: { recordedAt: 'asc' },
    },
  } satisfies Prisma.VehicleInclude;
}

type FleetVehicle = Prisma.VehicleGetPayload<{ include: ReturnType<typeof fleetInclude> }>;

/* -------------------------------------------------------------------------- */
/* View model                                                                  */
/* -------------------------------------------------------------------------- */

export interface FleetDamageEntry extends RegisterEntry {
  readonly kind: DamageKind;
  readonly source: DamageSource;
  readonly description: string;
  readonly sizeCm: number | null;
  readonly planX: number;
  readonly planZ: number;
  readonly repairCost: number | null;
  readonly resolvedAt: Date | null;
  readonly resolutionNote: string | null;
  readonly bookingReference: string | null;
}

export interface FleetTrip {
  readonly id: string;
  readonly reference: string;
  readonly renterName: string;
  readonly renterPhone: string | null;
  readonly renterEmail: string;
  readonly startAt: Date;
  readonly endAt: Date;
  readonly usage: TripUsage;
  readonly trace: TraceSummary;
  /** [lat, lng] in time order. Only ever present while the trip runs. */
  readonly trail: readonly (readonly [number, number])[];
  readonly crossBorderPermitted: boolean;
}

export interface FleetCar {
  readonly id: string;
  readonly make: string;
  readonly model: string;
  readonly variant: string | null;
  readonly year: number;
  readonly colour: string;
  readonly category: string;
  readonly fuelType: FuelType;
  readonly plate: string;
  readonly vin: string | null;
  readonly country: CountryCode;
  readonly currency: Currency;
  readonly city: string;
  readonly status: string;
  readonly owner: { id: string; name: string; email: string; phone: string | null; business: boolean };

  readonly grounded: { reason: string; at: Date | null } | null;
  readonly listed: boolean;

  readonly telematicsId: string | null;
  readonly consent: TrackingConsent;
  readonly device: DeviceState;
  readonly lastPingAt: Date | null;
  readonly lastSpeedKph: number | null;
  readonly ignitionOn: boolean;
  readonly fuelLevel: number | null;
  readonly position: PositionDisclosure;

  readonly onTrip: boolean;
  readonly trip: FleetTrip | null;
  readonly nextTrip: { id: string; reference: string; renterName: string; startAt: Date } | null;
  readonly upcomingTrips: readonly { id: string; reference: string; renterName: string; startAt: Date; endAt: Date }[];

  readonly odometerKm: number;
  readonly month: PeriodUsage;
  readonly quarter: PeriodUsage;
  readonly limits: {
    monthlyKm: number | null;
    monthlyDays: number | null;
    maxRentalDays: number;
    includedKmPerDay: number;
  };

  readonly mechanical: MechanicalAssessment;
  readonly reading: MechanicalSnapshot | null;
  readonly inspectionExpiresAt: Date | null;

  readonly damage: DamageSummary;
  readonly damageEntries: readonly FleetDamageEntry[];

  readonly alerts: readonly FleetAlert[];
}

/* -------------------------------------------------------------------------- */
/* Mapping                                                                     */
/* -------------------------------------------------------------------------- */

function toSnapshot(report: FleetVehicle['mechanical'][number]): MechanicalSnapshot {
  return {
    recordedAt: report.recordedAt,
    source: report.source,
    odometerKm: report.odometerKm,
    oilLifePct: report.oilLifePct,
    brakeFrontPct: report.brakeFrontPct,
    brakeRearPct: report.brakeRearPct,
    tyreFrontLeftMm: report.tyreFrontLeftMm,
    tyreFrontRightMm: report.tyreFrontRightMm,
    tyreRearLeftMm: report.tyreRearLeftMm,
    tyreRearRightMm: report.tyreRearRightMm,
    tyreSeason: (report.tyreSeason as TyreSeason | null) ?? null,
    batteryVolts: report.batteryVolts,
    batteryHealthPct: report.batteryHealthPct,
    coolantOk: report.coolantOk,
    lightsOk: report.lightsOk,
    faultCodes: parseFaultCodes(report.faultCodesJson),
  };
}

function odometerAt(booking: FleetVehicle['bookings'][number], phase: 'HANDOVER' | 'RETURN') {
  return booking.inspections.find((inspection) => inspection.phase === phase)?.odometerKm ?? null;
}

function startOfMonth(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

function buildFleetCar(vehicle: FleetVehicle, now: Date): FleetCar {
  const country = vehicle.country as CountryCode;
  const config = getCountry(country);
  const currency = (country === 'DE' ? 'EUR' : 'USD') as Currency;
  const consent = vehicle.trackingConsent as TrackingConsent;

  // ---- Position and device -----------------------------------------------------
  const active = vehicle.bookings.find((booking) =>
    (ON_TRIP_STATUSES as readonly string[]).includes(booking.status),
  );
  const onTrip = Boolean(active);
  const device = deviceState({ hasDevice: Boolean(vehicle.telematicsId), lastPingAt: vehicle.lastPingAt, now });
  const position = disclosedPosition({
    consent,
    onTrip,
    lastPosition:
      vehicle.lastLat !== null && vehicle.lastLng !== null
        ? { lat: vehicle.lastLat, lng: vehicle.lastLng }
        : null,
    areaPosition: { lat: vehicle.areaLat, lng: vehicle.areaLng },
  });

  // ---- The trip in progress ------------------------------------------------------
  let trip: FleetTrip | null = null;
  if (active) {
    const tripPings = vehicle.pings.filter((ping) => ping.bookingId === active.id);
    const crossBorderPermitted = parseJson<unknown[]>(active.crossBorderJson, []).length > 0;
    const trace = analyseTrace({ pings: tripPings, country, crossBorderPermitted });
    const unlimited = parseJson<{ code: string }[]>(active.extrasJson, []).some(
      (extra) => extra.code === 'UNLIMITED_KM',
    );
    const usage = tripUsage({
      startAt: active.startAt,
      endAt: active.endAt,
      now,
      // Unlimited distance is stored as -1 on the booking; never read it as an allowance.
      includedKm: unlimited || active.includedKm < 0 ? null : active.includedKm,
      startOdometerKm: odometerAt(active, 'HANDOVER') ?? trace.startOdometerKm,
      currentOdometerKm: trace.latestOdometerKm ?? vehicle.odometerKm,
      graceMinutes: config.lateReturnGraceMinutes,
    });
    trip = {
      id: active.id,
      reference: active.reference,
      renterName: active.renter.fullName,
      renterPhone: active.renter.phone,
      renterEmail: active.renter.email,
      startAt: active.startAt,
      endAt: active.endAt,
      usage,
      trace,
      trail: tripPings.map((ping) => [ping.lat, ping.lng] as const),
      crossBorderPermitted,
    };
  }

  const upcoming = vehicle.bookings
    .filter((booking) => UPCOMING_STATUSES.includes(booking.status) && booking.startAt > now)
    .map((booking) => ({
      id: booking.id,
      reference: booking.reference,
      renterName: booking.renter.fullName,
      startAt: booking.startAt,
      endAt: booking.endAt,
    }));
  const nextTrip = upcoming[0] ?? null;

  // ---- Usage against the owner's caps ------------------------------------------------
  const usedTrips = vehicle.bookings
    .filter((booking) => USED_STATUSES.includes(booking.status))
    .map((booking) => {
      const handover = odometerAt(booking, 'HANDOVER');
      const returned = odometerAt(booking, 'RETURN');
      const km =
        booking.id === active?.id
          ? (trip?.usage.kmDriven ?? null)
          : handover !== null && returned !== null
            ? returned - handover
            : null;
      return { startAt: booking.startAt, endAt: booking.id === active?.id ? now : booking.endAt, km };
    });
  // The month is what the car has done plus what it is already committed to —
  // the rest of the trip in progress and every confirmed trip ahead — so a cap
  // is read against what the car will actually do this month. Distance is only
  // known for the part already driven.
  const stillCommitted = [
    ...(active ? [{ startAt: now, endAt: active.endAt, km: null }] : []),
    ...upcoming.map((entry) => ({ startAt: entry.startAt, endAt: entry.endAt, km: null })),
  ];
  const monthStart = startOfMonth(now);
  const monthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const month = periodUsage({
    trips: [...usedTrips, ...stillCommitted],
    windowStart: monthStart,
    windowEnd: monthEnd,
    kmLimit: vehicle.monthlyKmLimit,
    dayLimit: vehicle.monthlyTripDayLimit,
  });
  const quarter = periodUsage({
    trips: usedTrips,
    windowStart: new Date(now.getTime() - 90 * DAY),
    windowEnd: now,
    kmLimit: null,
    dayLimit: null,
  });

  // ---- Damage --------------------------------------------------------------------
  const references = new Map(vehicle.bookings.map((booking) => [booking.id, booking.reference]));
  const damageEntries: FleetDamageEntry[] = vehicle.damage.map((entry) => ({
    id: entry.id,
    part: entry.part as VehiclePart,
    kind: entry.kind as DamageKind,
    severity: entry.severity as DamageSeverity,
    status: entry.status as DamageStatus,
    attribution: entry.attribution as DamageAttribution,
    source: entry.source as DamageSource,
    estimatedCost: entry.estimatedCost,
    bookingId: entry.bookingId,
    bookingReference: entry.bookingId ? (references.get(entry.bookingId) ?? null) : null,
    reportedAt: entry.reportedAt,
    description: entry.description,
    sizeCm: entry.sizeCm,
    planX: entry.planX,
    planZ: entry.planZ,
    repairCost: entry.repairCost,
    resolvedAt: entry.resolvedAt,
    resolutionNote: entry.resolutionNote,
  }));
  const damage = summariseDamage(damageEntries);

  // ---- Mechanical ------------------------------------------------------------------
  const reading = vehicle.mechanical[0] ? toSnapshot(vehicle.mechanical[0]) : null;
  const inspectionExpiresAt = vehicle.documents[0]?.expiresAt ?? null;
  const mechanical = assessMechanical({
    country,
    fuelType: vehicle.fuelType as FuelType,
    now,
    currentOdometerKm: Math.max(vehicle.odometerKm, reading?.odometerKm ?? 0),
    report: reading,
    lastService: vehicle.services[0]
      ? { performedAt: vehicle.services[0].performedAt, odometerKm: vehicle.services[0].odometerKm }
      : null,
    listedAt: vehicle.createdAt,
    serviceIntervalKm: vehicle.serviceIntervalKm,
    serviceIntervalMonths: vehicle.serviceIntervalMonths,
    inspectionExpiresAt,
    openDamage: damageEntries
      .filter((entry) => isOpenDamage(entry.status))
      .map((entry) => ({ part: entry.part, severity: entry.severity })),
  });

  const grounded =
    vehicle.status === 'SUSPENDED'
      ? { reason: vehicle.suspendedReason ?? 'No reason recorded.', at: vehicle.suspendedAt }
      : null;
  const listed = vehicle.status === 'LISTED';

  const alerts = alertsFor({
    vehicleId: vehicle.id,
    country,
    now,
    grounded: Boolean(grounded),
    listed,
    onTrip,
    tripReference: trip?.reference ?? null,
    device,
    lastPingAt: vehicle.lastPingAt,
    trip: trip?.usage ?? null,
    trace: trip?.trace ?? null,
    mechanical,
    damage,
    nextTripStartsAt:
      nextTrip && nextTrip.startAt.getTime() - now.getTime() <= URGENT_HORIZON_DAYS * DAY
        ? nextTrip.startAt
        : null,
  });

  return {
    id: vehicle.id,
    make: vehicle.make,
    model: vehicle.model,
    variant: vehicle.variant,
    year: vehicle.year,
    colour: vehicle.colour,
    category: vehicle.category,
    fuelType: vehicle.fuelType as FuelType,
    plate: vehicle.licensePlate,
    vin: vehicle.vin,
    country,
    currency,
    city: vehicle.city,
    status: vehicle.status,
    owner: {
      id: vehicle.owner.id,
      name: vehicle.owner.fullName,
      email: vehicle.owner.email,
      phone: vehicle.owner.phone,
      business: vehicle.owner.ownerType === 'BUSINESS',
    },
    grounded,
    listed,
    telematicsId: vehicle.telematicsId,
    consent,
    device,
    lastPingAt: vehicle.lastPingAt,
    lastSpeedKph: vehicle.lastSpeedKph,
    ignitionOn: vehicle.ignitionOn,
    fuelLevel: vehicle.lastFuelLevel,
    position,
    onTrip,
    trip,
    nextTrip,
    upcomingTrips: upcoming,
    odometerKm: vehicle.odometerKm,
    month,
    quarter,
    limits: {
      monthlyKm: vehicle.monthlyKmLimit,
      monthlyDays: vehicle.monthlyTripDayLimit,
      maxRentalDays: vehicle.maxRentalDays,
      includedKmPerDay: vehicle.includedKmPerDay,
    },
    mechanical,
    reading,
    inspectionExpiresAt,
    damage,
    damageEntries,
    alerts,
  };
}

/* -------------------------------------------------------------------------- */
/* Loaders                                                                     */
/* -------------------------------------------------------------------------- */

/** Every car that is, was or will be on the market — drafts are not fleet yet. */
export async function loadFleet(now = new Date()): Promise<FleetCar[]> {
  const vehicles = await prisma.vehicle.findMany({
    where: { status: { in: ['LISTED', 'PAUSED', 'SUSPENDED'] } },
    include: fleetInclude(now),
    orderBy: [{ country: 'asc' }, { createdAt: 'asc' }],
  });
  return vehicles.map((vehicle) => buildFleetCar(vehicle, now));
}

export interface FleetCarDetail extends FleetCar {
  readonly readings: readonly MechanicalSnapshot[];
  readonly services: readonly {
    id: string;
    performedAt: Date;
    odometerKm: number;
    kind: string;
    description: string;
    cost: number;
    workshop: string | null;
  }[];
  readonly history: readonly {
    id: string;
    reference: string;
    status: string;
    startAt: Date;
    endAt: Date;
    renterName: string;
    km: number | null;
  }[];
  readonly suspendedBy: string | null;
}

export async function loadFleetCar(id: string, now = new Date()): Promise<FleetCarDetail | null> {
  const vehicle = await prisma.vehicle.findUnique({ where: { id }, include: fleetInclude(now) });
  if (!vehicle) return null;

  const [readings, services, history, suspender] = await Promise.all([
    prisma.mechanicalReport.findMany({ where: { vehicleId: id }, orderBy: { recordedAt: 'desc' }, take: 12 }),
    prisma.serviceRecord.findMany({ where: { vehicleId: id }, orderBy: { performedAt: 'desc' }, take: 20 }),
    prisma.booking.findMany({
      where: { vehicleId: id },
      include: { renter: { select: { fullName: true } }, inspections: { select: { phase: true, odometerKm: true } } },
      orderBy: { startAt: 'desc' },
      take: 12,
    }),
    vehicle.suspendedBy
      ? prisma.user.findUnique({ where: { id: vehicle.suspendedBy }, select: { fullName: true } })
      : Promise.resolve(null),
  ]);

  return {
    ...buildFleetCar(vehicle, now),
    readings: readings.map(toSnapshot),
    services: services.map((service) => ({
      id: service.id,
      performedAt: service.performedAt,
      odometerKm: service.odometerKm,
      kind: service.kind,
      description: service.description,
      cost: service.cost,
      workshop: service.workshop,
    })),
    history: history.map((booking) => {
      const handover = booking.inspections.find((inspection) => inspection.phase === 'HANDOVER')?.odometerKm ?? null;
      const returned = booking.inspections.find((inspection) => inspection.phase === 'RETURN')?.odometerKm ?? null;
      return {
        id: booking.id,
        reference: booking.reference,
        status: booking.status,
        startAt: booking.startAt,
        endAt: booking.endAt,
        renterName: booking.renter.fullName,
        km: handover !== null && returned !== null ? returned - handover : null,
      };
    }),
    suspendedBy: suspender?.fullName ?? null,
  };
}

/* -------------------------------------------------------------------------- */
/* Overview                                                                    */
/* -------------------------------------------------------------------------- */

export interface FleetOverview {
  readonly total: number;
  readonly onTrip: number;
  readonly parked: number;
  readonly grounded: number;
  readonly unsafeListed: number;
  readonly attention: number;
  readonly roadworthy: number;
  readonly silent: number;
  readonly openDamage: number;
  readonly alerts: readonly FleetAlert[];
}

export function overview(cars: readonly FleetCar[]): FleetOverview {
  return {
    total: cars.length,
    onTrip: cars.filter((car) => car.onTrip).length,
    parked: cars.filter((car) => !car.onTrip && !car.grounded).length,
    grounded: cars.filter((car) => car.grounded).length,
    unsafeListed: cars.filter((car) => car.mechanical.status === 'UNSAFE' && !car.grounded).length,
    attention: cars.filter((car) => car.mechanical.status === 'ATTENTION' && !car.grounded).length,
    roadworthy: cars.filter((car) => car.mechanical.status === 'ROADWORTHY' && !car.grounded).length,
    silent: cars.filter((car) => car.device === 'OFFLINE' || car.device === 'NO_DEVICE').length,
    openDamage: cars.reduce((sum, car) => sum + car.damage.open + car.damage.underClaim, 0),
    alerts: sortAlerts(cars.flatMap((car) => car.alerts)),
  };
}
