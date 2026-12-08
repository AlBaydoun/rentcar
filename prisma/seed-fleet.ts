/**
 * Fleet state for the seeded marketplace: telematics positions and trip
 * traces, scratches and dents, mechanical readings and service history.
 *
 * Everything is deterministic (a seeded PRNG, positions relative to the moment
 * the seed runs), and everything goes through the same domain functions the
 * running platform uses — the damage register is filled by the real inspection
 * sync, and every trip trace is checked by the real geofence before it is
 * written, so the seed cannot quietly contain a car that "left Lebanon".
 */
import type { PrismaClient } from '@prisma/client';
import type { DamageMarker } from '../src/lib/domain/inspection';
import { estimateRepairCost } from '../src/lib/domain/inspection';
import {
  PART_PLAN_POSITION,
  registerEntriesFromInspection,
  type KnownDamage,
} from '../src/lib/domain/fleet/damage';
import { analyseTrace, haversineKm, storedPosition } from '../src/lib/domain/fleet/telemetry';
import { marketPosition } from '../src/lib/domain/fleet/geofence';
import { money } from '../src/lib/domain/money';
import type {
  CountryCode,
  DamageKind,
  DamageSeverity,
  DamageStatus,
  FaultSeverity,
  TyreSeason,
  VehiclePart,
} from '../src/lib/domain/types';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type LatLng = readonly [number, number];

/* -------------------------------------------------------------------------- */
/* Per-car profiles                                                            */
/* -------------------------------------------------------------------------- */

interface OwnerDamage {
  part: VehiclePart;
  kind: DamageKind;
  severity: DamageSeverity;
  description: string;
  status: DamageStatus;
  sizeCm?: number;
  daysAgo: number;
  /** Nudges the mark off the part's default spot. */
  offset?: { x: number; z: number };
  repairCost?: number;
}

interface Profile {
  reading?: Partial<Reading>;
  faults?: { code: string; description: string; severity: FaultSeverity }[];
  reportAgeDays?: number;
  inspectionExpiresInDays?: number;
  lastServiceDaysAgo?: number;
  device?: 'NONE' | 'OFFLINE';
  consent?: 'ALWAYS';
  caps?: { km?: number; days?: number };
  grounded?: string;
  damage?: OwnerDamage[];
}

/** Indexed by creation order: 0-9 Germany, 10-19 Lebanon. */
const PROFILES: Record<number, Profile> = {
  // VW Golf, Berlin — bald rear tyre, still listed, a confirmed trip in three days.
  0: {
    reading: { tyreRearLeftMm: 1.4, tyreRearRightMm: 2.3 },
    caps: { km: 2500, days: 12 },
    damage: [{ part: 'DRIVER_SIDE', kind: 'SCRATCH', severity: 'COSMETIC', description: 'Light scratch on the driver door from a supermarket car park', status: 'ACCEPTED_WEAR', sizeCm: 6, daysAgo: 140 }],
  },
  // BMW 3 Series, Munich — TÜV runs out in eighteen days.
  1: {
    inspectionExpiresInDays: 18,
    damage: [{ part: 'WINDSCREEN', kind: 'CHIP', severity: 'COSMETIC', description: 'Stone chip low on the passenger side, outside the driver’s view', status: 'OPEN', sizeCm: 0.5, daysAgo: 30, offset: { x: 0.45, z: -0.04 } }],
  },
  // Tesla Model 3, Hamburg (business fleet) — healthy.
  2: { consent: 'ALWAYS' },
  // Mercedes V-Class, Berlin — grounded by operations on a critical fault.
  3: {
    faults: [
      { code: 'P0087', description: 'Fuel rail pressure too low — the engine can cut out under load', severity: 'CRITICAL' },
      { code: 'P0299', description: 'Turbocharger underboost', severity: 'WARNING' },
    ],
    reportAgeDays: 2,
    grounded: 'The unit reported a fuel rail pressure fault (P0087): the engine can cut out at speed. Off the market until a workshop clears it.',
    damage: [{ part: 'REAR_BUMPER', kind: 'SCUFF', severity: 'COSMETIC', description: 'Scuff on the rear step from loading', status: 'ACCEPTED_WEAR', sizeCm: 12, daysAgo: 210 }],
  },
  // Porsche 911, Munich — summer tyres on in December; owner opted in to full tracking.
  4: { reading: { tyreSeason: 'SUMMER' }, consent: 'ALWAYS', caps: { km: 1200, days: 8 } },
  // Fiat 500, Hamburg (business fleet) — pads and oil due.
  5: {
    reading: { brakeFrontPct: 22, oilLifePct: 9 },
    consent: 'ALWAYS',
    damage: [{ part: 'PASSENGER_SIDE', kind: 'DENT', severity: 'MINOR', description: 'Small dent in the passenger door', status: 'REPAIRED', sizeCm: 3, daysAgo: 95, repairCost: 18_000 }],
  },
  // Audi Q5, Berlin — on an overdue trip.
  6: { damage: [{ part: 'WHEELS', kind: 'SCUFF', severity: 'COSMETIC', description: 'Kerb rash on the front-left alloy', status: 'ACCEPTED_WEAR', daysAgo: 160 }] },
  // VW ID. Buzz, Munich — unit silent for three days.
  7: { device: 'OFFLINE' },
  // Skoda Octavia, Hamburg (business fleet) — service thirteen months ago.
  8: {
    lastServiceDaysAgo: 395,
    consent: 'ALWAYS',
    caps: { km: 3000 },
    damage: [{ part: 'TRUNK', kind: 'SCRATCH', severity: 'MINOR', description: 'Scratch across the boot lid', status: 'OPEN', sizeCm: 22, daysAgo: 12 }],
  },
  // MINI Cooper S, Berlin — healthy, one logged-and-cleared code.
  9: { faults: [{ code: 'U0155', description: 'Lost communication with the instrument cluster once; cleared itself', severity: 'INFO' }] },
  // Toyota RAV4, Beirut — healthy.
  10: { damage: [{ part: 'FRONT_BUMPER', kind: 'SCUFF', severity: 'COSMETIC', description: 'Parking scuff on the front bumper corner', status: 'ACCEPTED_WEAR', daysAgo: 70, offset: { x: -0.55, z: 0 } }] },
  // Kia Picanto, Jounieh — new dent from its last trip, nobody has claimed it.
  11: {},
  // Nissan Patrol, Byblos — on a Bekaa trip, running fast and long.
  12: { caps: { km: 2500, days: 14 } },
  // Mercedes C-Class, Beirut — Mécanique expired, still listed.
  13: {
    inspectionExpiresInDays: -9,
    damage: [{ part: 'HOOD', kind: 'DENT', severity: 'MINOR', description: 'Hail dent on the bonnet', status: 'OPEN', sizeCm: 2, daysAgo: 40 }],
  },
  // Hyundai Tucson, Jounieh — weak battery, coolant low.
  14: {
    reading: { batteryVolts: 11.9, coolantOk: false },
    damage: [{ part: 'PASSENGER_SIDE', kind: 'SCRATCH', severity: 'COSMETIC', description: 'Fine scratch along the rear passenger door', status: 'ACCEPTED_WEAR', sizeCm: 15, daysAgo: 120, offset: { x: 0, z: -0.35 } }],
  },
  // Jeep Wrangler, Byblos — front axle wearing unevenly.
  15: {
    reading: { tyreFrontLeftMm: 3.1, tyreFrontRightMm: 5.6 },
    damage: [{ part: 'INTERIOR', kind: 'TEAR', severity: 'MINOR', description: 'Tear in the rear bench fabric', status: 'OPEN', sizeCm: 5, daysAgo: 25, offset: { x: 0, z: -0.3 } }],
  },
  // VW Golf, Beirut — no telematics unit fitted.
  16: { device: 'NONE' },
  // BMW X5, Jounieh — rear bumper pushed in.
  17: {
    caps: { days: 10 },
    damage: [{ part: 'REAR_BUMPER', kind: 'DENT', severity: 'MAJOR', description: 'Rear bumper pushed in — reversed into a car-park pillar', status: 'OPEN', sizeCm: 30, daysAgo: 6, offset: { x: -0.35, z: 0 } }],
  },
  // Toyota Corolla, Byblos — healthy.
  18: {},
  // Range Rover Evoque, Beirut — nobody has read its condition in months.
  19: {
    reportAgeDays: 75,
    damage: [{ part: 'ROOF', kind: 'SCRATCH', severity: 'COSMETIC', description: 'Scratch along the roof rail', status: 'ACCEPTED_WEAR', sizeCm: 10, daysAgo: 300 }],
  },
};

/* -------------------------------------------------------------------------- */
/* Routes                                                                      */
/* -------------------------------------------------------------------------- */

/** Byblos down the coast, over the mountain on the Damascus road, into the Bekaa. */
const BYBLOS_TO_ZAHLE: LatLng[] = [
  [34.123, 35.6519], [34.083, 35.643], [34.03, 35.632], [33.9808, 35.6178], [33.955, 35.598],
  [33.937, 35.585], [33.912, 35.556], [33.9, 35.53], [33.872, 35.528], [33.857, 35.54],
  [33.838, 35.565], [33.808, 35.598], [33.808, 35.65], [33.806, 35.705], [33.813, 35.765],
  [33.815, 35.81], [33.818, 35.853], [33.832, 35.882], [33.847, 35.902],
];
/** Across the valley floor to Baalbek — the straight where speed creeps up. */
const ZAHLE_TO_BAALBEK: LatLng[] = [
  [33.847, 35.902], [33.852, 35.95], [33.852, 35.99], [33.875, 36.025], [33.905, 36.06],
  [33.94, 36.11], [33.975, 36.16], [34.006, 36.211],
];
const ZAHLE_TOWARDS_BEIRUT: LatLng[] = [
  [33.847, 35.902], [33.832, 35.882], [33.818, 35.853], [33.815, 35.81], [33.813, 35.765],
];

/** Berlin out along the A24 and A19 to the Baltic at Warnemünde. */
const BERLIN_TO_WARNEMUENDE: LatLng[] = [
  [52.52, 13.405], [52.548, 13.33], [52.58, 13.27], [52.64, 13.17], [52.7, 13.08],
  [52.8, 12.95], [52.92, 12.8], [53.05, 12.62], [53.17, 12.48], [53.27, 12.55],
  [53.37, 12.6], [53.47, 12.43], [53.57, 12.37], [53.66, 12.33], [53.79, 12.17],
  [53.92, 12.15], [54.05, 12.13], [54.0924, 12.0991], [54.14, 12.09], [54.1764, 12.0857],
];

interface SeedPing {
  recordedAt: Date;
  lat: number;
  lng: number;
  speedKph: number;
  heading: number | null;
  odometerKm: number;
  fuelLevel: number;
  ignitionOn: boolean;
  batteryV: number;
}

/** Roads are not straight lines; this turns crow-flies distance into road distance. */
const ROAD_FACTOR = 1.22;

function bearing(a: LatLng, b: LatLng): number {
  const y = Math.sin(((b[1] - a[1]) * Math.PI) / 180) * Math.cos((b[0] * Math.PI) / 180);
  const x =
    Math.cos((a[0] * Math.PI) / 180) * Math.sin((b[0] * Math.PI) / 180) -
    Math.sin((a[0] * Math.PI) / 180) * Math.cos((b[0] * Math.PI) / 180) * Math.cos(((b[1] - a[1]) * Math.PI) / 180);
  return Math.round(((Math.atan2(y, x) * 180) / Math.PI + 360) % 360);
}

function drive(input: {
  route: readonly LatLng[];
  from: Date;
  kph: number;
  odometerKm: number;
  fuel: number;
  rand: () => number;
  /** segment index → peak speed reached somewhere along it */
  fast?: Record<number, number>;
  stopAt?: Date;
}): { pings: SeedPing[]; endAt: Date; odometerKm: number; fuel: number; last: LatLng } {
  const pings: SeedPing[] = [];
  let time = input.from.getTime();
  let odometer = input.odometerKm;
  let fuel = input.fuel;
  let last: LatLng = input.route[0];

  for (let segment = 0; segment < input.route.length - 1; segment++) {
    const a = input.route[segment];
    const b = input.route[segment + 1];
    const distance = haversineKm({ lat: a[0], lng: a[1] }, { lat: b[0], lng: b[1] });
    const steps = Math.max(1, Math.ceil(distance / 2.5));
    const peak = input.fast?.[segment];
    for (let step = 1; step <= steps; step++) {
      const share = step / steps;
      const road = (distance / steps) * ROAD_FACTOR;
      time += (road / input.kph) * HOUR;
      if (input.stopAt && time > input.stopAt.getTime()) {
        return { pings, endAt: new Date(pings.at(-1)?.recordedAt ?? input.from), odometerKm: odometer, fuel, last };
      }
      odometer += road;
      fuel = Math.max(0.08, fuel - road * 0.0011);
      const point: LatLng = [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share];
      const speed = peak
        ? Math.round(peak - Math.abs(share - 0.5) * 30)
        : Math.round(input.kph + (input.rand() - 0.4) * 24);
      pings.push({
        recordedAt: new Date(time),
        lat: point[0],
        lng: point[1],
        speedKph: Math.max(8, speed),
        heading: bearing(a, b),
        odometerKm: Math.round(odometer),
        fuelLevel: Math.round(fuel * 100) / 100,
        ignitionOn: true,
        batteryV: 14.1,
      });
      last = point;
    }
  }
  return { pings, endAt: new Date(time), odometerKm: odometer, fuel, last };
}

/** Parked heartbeats every four hours; `localKm` is driving too short to bother tracing. */
function park(input: { at: LatLng; from: Date; until: Date; odometerKm: number; fuel: number; localKm?: number }): {
  pings: SeedPing[];
  odometerKm: number;
} {
  const pings: SeedPing[] = [];
  let odometer = input.odometerKm;
  const beats = Math.max(1, Math.floor((input.until.getTime() - input.from.getTime()) / (4 * HOUR)));
  for (let beat = 1; beat <= beats; beat++) {
    const at = new Date(input.from.getTime() + beat * 4 * HOUR);
    if (at >= input.until) break;
    if (input.localKm && beat === Math.ceil(beats / 2)) odometer += input.localKm;
    pings.push({
      recordedAt: at,
      lat: input.at[0] + 0.0004,
      lng: input.at[1] - 0.0003,
      speedKph: 0,
      heading: null,
      odometerKm: Math.round(odometer),
      fuelLevel: Math.round(input.fuel * 100) / 100,
      ignitionOn: false,
      batteryV: 12.6,
    });
  }
  return { pings, odometerKm: odometer };
}

/* -------------------------------------------------------------------------- */
/* Readings                                                                    */
/* -------------------------------------------------------------------------- */

interface Reading {
  oilLifePct: number | null;
  brakeFrontPct: number;
  brakeRearPct: number;
  tyreFrontLeftMm: number;
  tyreFrontRightMm: number;
  tyreRearLeftMm: number;
  tyreRearRightMm: number;
  tyreSeason: TyreSeason;
  batteryVolts: number;
  batteryHealthPct: number | null;
  coolantOk: boolean;
  lightsOk: boolean;
}

const round1 = (value: number) => Math.round(value * 10) / 10;

/* -------------------------------------------------------------------------- */
/* Seed                                                                        */
/* -------------------------------------------------------------------------- */

export async function seedFleet(prisma: PrismaClient, context: { adminId: string }) {
  const now = new Date();
  const vehicles = await prisma.vehicle.findMany({
    orderBy: { createdAt: 'asc' },
    include: {
      owner: { select: { ownerType: true } },
      bookings: true,
    },
  });

  for (const [index, vehicle] of vehicles.entries()) {
    const rand = mulberry32(2026 + index * 97);
    const profile = PROFILES[index] ?? {};
    const country = vehicle.country as CountryCode;
    const currency = country === 'DE' ? 'EUR' : 'USD';
    const electric = vehicle.fuelType === 'ELECTRIC';
    const consent = profile.consent ?? (vehicle.owner.ownerType === 'BUSINESS' ? 'ALWAYS' : 'TRIP_ONLY');
    let odometer = vehicle.odometerKm;

    // ---- Where it lives -------------------------------------------------------
    // Spread cars around their city so the map does not stack them, staying
    // inland of the coast in Lebanon, and keep the public "area" within a few
    // hundred metres of the real spot.
    let home: LatLng = [
      vehicle.exactLat + (rand() - 0.5) * 0.05,
      vehicle.exactLng + (country === 'LB' ? rand() * 0.035 + 0.008 : (rand() - 0.5) * 0.07),
    ];
    for (let tries = 0; !marketPosition({ lat: home[0], lng: home[1] }, country).inside && tries < 20; tries++) {
      home = [(home[0] + vehicle.exactLat) / 2, (home[1] + vehicle.exactLng) / 2 + (country === 'LB' ? 0.01 : 0)];
    }
    const area: LatLng = [home[0] + (rand() - 0.5) * 0.008, home[1] + (rand() - 0.5) * 0.008];

    // ---- Trips that touch the fleet record ----------------------------------
    const pings: (SeedPing & { bookingId: string | null })[] = [];
    let register: KnownDamage[] = [];
    let fuel = electric ? 0.62 + rand() * 0.3 : 0.45 + rand() * 0.45;
    const value = money(vehicle.estimatedValue, currency);
    const active = vehicle.bookings.find((booking) => booking.status === 'ACTIVE');
    const completed = vehicle.bookings.filter((booking) => booking.status === 'COMPLETED');

    const pushRegister = async (
      entries: ReturnType<typeof registerEntriesFromInspection>,
      bookingId: string,
      reportedAt: Date,
      after?: { status: DamageStatus; resolvedAt: Date; repairCost: number; note: string },
    ) => {
      for (const entry of entries) {
        const created = await prisma.damageReport.create({
          data: {
            vehicleId: vehicle.id,
            bookingId,
            ...entry,
            reportedAt,
            reportedBy: null,
            ...(after && entry.attribution === 'TRIP'
              ? { status: after.status, resolvedAt: after.resolvedAt, resolvedBy: context.adminId, repairCost: after.repairCost, resolutionNote: after.note }
              : {}),
          },
        });
        register = [...register, { sourceMarkerId: created.sourceMarkerId, part: entry.part, planX: entry.planX, planZ: entry.planZ, status: created.status as DamageStatus }];
      }
    };

    const marker = (id: string, part: VehiclePart, severity: DamageSeverity, description: string, position: { x: number; y: number; z: number }, recordedAt: Date, preExisting = false): DamageMarker => ({
      id, part, severity, description, position, photoUrls: [`seed://damage/${id}.jpg`], preExisting, recordedAt, recordedBy: 'OWNER',
    });

    const inspection = (bookingId: string, phase: 'HANDOVER' | 'RETURN', at: Date, odometerKm: number, fuelLevel: number, markers: DamageMarker[]) =>
      prisma.inspection.create({
        data: {
          bookingId,
          phase,
          odometerKm: Math.round(odometerKm),
          fuelLevel: Math.round(fuelLevel * 100) / 100,
          cleanliness: 'CLEAN',
          photosJson: JSON.stringify(Object.fromEntries(['FRONT', 'REAR', 'DRIVER_SIDE', 'PASSENGER_SIDE', 'DASHBOARD', 'INTERIOR_FRONT', 'WHEELS'].map((code) => [code, `seed://${bookingId}/${phase}/${code}.jpg`]))),
          damagesJson: JSON.stringify(markers),
          ownerSignedAt: at,
          renterSignedAt: at,
          completedAt: at,
          createdAt: at,
        },
      });

    // Completed trips first: they happened before anything else on this list.
    for (const booking of completed) {
      const tripKm = Math.round(booking.days * (country === 'DE' ? 150 : 120) * (0.8 + rand() * 0.4));
      const sinceKm = Math.round(((now.getTime() - booking.endAt.getTime()) / DAY) * 18);
      const startOdo = odometer - sinceKm - tripKm;
      const handoverMarkers: DamageMarker[] = [];
      const returnMarkers: DamageMarker[] = [];

      if (index === 11) {
        handoverMarkers.push(marker(`${booking.id}-h1`, 'FRONT_BUMPER', 'COSMETIC', 'Scuff on the front bumper', { x: 0.35, y: 0.35, z: 2.05 }, booking.startAt));
        returnMarkers.push(marker(`${booking.id}-r1`, 'FRONT_BUMPER', 'COSMETIC', 'Scuff on the front bumper', { x: 0.37, y: 0.35, z: 2.05 }, booking.endAt, true));
        returnMarkers.push(marker(`${booking.id}-r2`, 'PASSENGER_SIDE', 'MINOR', 'Dent in the rear passenger door, about 4 cm across', { x: 0.95, y: 0.6, z: -0.55 }, booking.endAt));
      }
      if (index === 2) {
        returnMarkers.push(marker(`${booking.id}-r1`, 'WHEELS', 'COSMETIC', 'Kerb rash on the rear-right wheel', { x: 0.86, y: 0.34, z: -1.35 }, booking.endAt));
      }

      await inspection(booking.id, 'HANDOVER', booking.startAt, startOdo, 0.9, handoverMarkers);
      await inspection(booking.id, 'RETURN', booking.endAt, startOdo + tripKm, 0.86, returnMarkers);

      await pushRegister(
        registerEntriesFromInspection({ phase: 'HANDOVER', markers: handoverMarkers, handoverMarkers: [], vehicleValue: value, register }),
        booking.id,
        booking.startAt,
      );
      await pushRegister(
        registerEntriesFromInspection({ phase: 'RETURN', markers: returnMarkers, handoverMarkers, vehicleValue: value, register }),
        booking.id,
        booking.endAt,
        index === 2
          ? { status: 'REPAIRED', resolvedAt: new Date(booking.endAt.getTime() + 6 * DAY), repairCost: 9_500, note: 'Alloy refurbished. The renter’s excess covered it.' }
          : undefined,
      );
    }

    // Owner-reported wear, already on the car.
    for (const damage of profile.damage ?? []) {
      const plan = PART_PLAN_POSITION[damage.part];
      const reportedAt = new Date(now.getTime() - damage.daysAgo * DAY);
      const created = await prisma.damageReport.create({
        data: {
          vehicleId: vehicle.id,
          part: damage.part,
          kind: damage.kind,
          severity: damage.severity,
          planX: Math.max(-1, Math.min(1, plan.x + (damage.offset?.x ?? 0))),
          planZ: Math.max(-1, Math.min(1, plan.z + (damage.offset?.z ?? 0))),
          sizeCm: damage.sizeCm ?? null,
          description: damage.description,
          source: 'OWNER',
          status: damage.status,
          attribution: 'PRE_EXISTING',
          estimatedCost: estimateRepairCost(damage, value).amount,
          repairCost: damage.repairCost ?? null,
          reportedAt,
          reportedBy: vehicle.ownerId,
          ...(damage.status === 'REPAIRED' || damage.status === 'ACCEPTED_WEAR'
            ? {
                resolvedAt: new Date(reportedAt.getTime() + 9 * DAY),
                resolvedBy: context.adminId,
                resolutionNote: damage.status === 'REPAIRED' ? 'Repaired at the owner’s body shop; invoice on file.' : 'Below the threshold renters are charged for. Kept on record so nobody is billed for it later.',
              }
            : {}),
        },
      });
      register = [...register, { sourceMarkerId: null, part: damage.part, planX: created.planX, planZ: created.planZ, status: damage.status }];
    }

    // The trip in progress.
    if (active) {
      const startOdo = odometer;
      const handoverMarkers =
        index === 12
          ? [marker(`${active.id}-h1`, 'REAR_BUMPER', 'COSMETIC', 'Scratch under the tow bar', { x: 0.1, y: 0.4, z: -2.05 }, active.startAt)]
          : [];
      await inspection(active.id, 'HANDOVER', active.startAt, startOdo, fuel + 0.05, handoverMarkers);
      await pushRegister(
        registerEntriesFromInspection({ phase: 'HANDOVER', markers: handoverMarkers, handoverMarkers: [], vehicleValue: value, register }),
        active.id,
        active.startAt,
      );

      const legs: SeedPing[] = [];
      let at = new Date(active.startAt.getTime() + 0.25 * HOUR);
      let odo = startOdo;
      let position: LatLng = home;

      const run = (route: LatLng[], kph: number, options: { fast?: Record<number, number>; stopAt?: Date } = {}) => {
        const result = drive({ route, from: at, kph, odometerKm: odo, fuel, rand, ...options });
        legs.push(...result.pings);
        at = result.endAt;
        odo = result.odometerKm;
        fuel = result.fuel;
        position = result.last;
      };
      const rest = (until: Date, localKm = 0) => {
        const result = park({ at: position, from: at, until, odometerKm: odo, fuel, localKm });
        legs.push(...result.pings);
        odo = result.odometerKm;
        at = until;
      };

      if (index === 12) {
        // Day one over the mountain; day two to Baalbek and back; now heading
        // back towards Beirut. The family is covering ground — the projection
        // should run past the 900 km allowance.
        const elapsedHours = (now.getTime() - active.startAt.getTime()) / HOUR;
        const targetKm = elapsedHours * 7.4;
        const traced = 92 + 54 * 2 + 14;
        const localKm = Math.max(0, (targetKm - traced) / 2);

        run([home, ...BYBLOS_TO_ZAHLE.slice(1)], 52);
        rest(new Date(active.startAt.getTime() + 24 * HOUR), localKm);
        run(ZAHLE_TO_BAALBEK, 74, { fast: { 5: 134 } });
        rest(new Date(at.getTime() + 4 * HOUR));
        run([...ZAHLE_TO_BAALBEK].reverse(), 68);
        rest(new Date(now.getTime() - 16 * 60_000), localKm);
        run(ZAHLE_TOWARDS_BEIRUT, 56, { stopAt: new Date(now.getTime() - 2 * 60_000) });
      } else {
        // Out to the Baltic, two days by the sea, and now on the A24 home —
        // two and a half hours after the trip should have ended.
        run([home, ...BERLIN_TO_WARNEMUENDE.slice(1)], 112);
        rest(new Date(now.getTime() - 1.5 * HOUR), 46);
        run([...BERLIN_TO_WARNEMUENDE].reverse(), 116, { stopAt: new Date(now.getTime() - 3 * 60_000) });
      }

      const trace = analyseTrace({ pings: legs, country, crossBorderPermitted: false });
      if (trace.firstOutsideAt) {
        throw new Error(`Seeded route for ${vehicle.make} ${vehicle.model} leaves ${country} — fix the waypoints.`);
      }
      for (const ping of legs) pings.push({ ...ping, bookingId: active.id });
      odometer = Math.round(odo);
    }

    // ---- Parked heartbeats ------------------------------------------------------
    if (!active && profile.device !== 'NONE') {
      const silentFor = profile.device === 'OFFLINE' ? 3 * DAY + 5 * HOUR : (5 + rand() * 200) * 60_000;
      for (let beat = 2; beat >= 0; beat--) {
        // Written the way the ingest endpoint writes it: coarsened unless the
        // owner has opted in to full-time tracking.
        const stored = storedPosition(
          { lat: home[0] + (rand() - 0.5) * 0.0003, lng: home[1] + (rand() - 0.5) * 0.0003 },
          { onTrip: false, consent },
        );
        pings.push({
          bookingId: null,
          recordedAt: new Date(now.getTime() - silentFor - beat * 4 * HOUR),
          lat: stored.lat,
          lng: stored.lng,
          speedKph: 0,
          heading: null,
          odometerKm: odometer,
          fuelLevel: Math.round(fuel * 100) / 100,
          ignitionOn: false,
          batteryV: profile.reading?.batteryVolts ?? round1(12.4 + rand() * 0.3),
        });
      }
    }

    if (pings.length > 0) {
      await prisma.vehiclePing.createMany({ data: pings.map((ping) => ({ ...ping, vehicleId: vehicle.id })) });
    }
    const last = pings.reduce<(typeof pings)[number] | null>((latest, ping) => (!latest || ping.recordedAt > latest.recordedAt ? ping : latest), null);

    // ---- Service history -----------------------------------------------------
    const intervalKm = electric ? 30_000 : 15_000;
    const intervalMonths = electric ? 24 : 12;
    const serviceDaysAgo = profile.lastServiceDaysAgo ?? Math.round(40 + rand() * 230);
    const serviceOdo = Math.max(1000, odometer - Math.round(serviceDaysAgo * (25 + rand() * 18)));
    const services = [
      {
        performedAt: new Date(now.getTime() - serviceDaysAgo * DAY),
        odometerKm: Math.min(serviceOdo, odometer - 200),
        kind: 'SERVICE',
        description: electric ? 'Annual check: cabin filter, brake fluid, software update' : 'Annual service: oil and filter, air filter, brake fluid',
        cost: electric ? 24_000 : 38_000,
        workshop: country === 'DE' ? 'Meisterwerkstatt Krause' : 'Garage Haddad & Fils',
      },
      {
        performedAt: new Date(now.getTime() - (serviceDaysAgo + 365) * DAY),
        odometerKm: Math.max(500, serviceOdo - 13_500),
        kind: 'SERVICE',
        description: 'Annual service',
        cost: electric ? 22_000 : 35_000,
        workshop: country === 'DE' ? 'Meisterwerkstatt Krause' : 'Garage Haddad & Fils',
      },
    ];
    if (country === 'DE') {
      services.push({
        performedAt: new Date(now.getTime() - 52 * DAY),
        odometerKm: odometer - 1600,
        kind: 'TYRES',
        description: profile.reading?.tyreSeason === 'SUMMER' ? 'Tyre check; owner kept the summer set on' : 'Winter set fitted for the season',
        cost: 6_000,
        workshop: 'Reifen Schuster',
      });
    }
    await prisma.serviceRecord.createMany({
      data: services.map((service) => ({ ...service, vehicleId: vehicle.id, currency, recordedBy: context.adminId })),
    });

    // ---- Mechanical readings, oldest first, wearing as they go -----------------
    const base: Reading = {
      oilLifePct: electric ? null : Math.round(30 + rand() * 55),
      brakeFrontPct: Math.round(45 + rand() * 40),
      brakeRearPct: Math.round(55 + rand() * 35),
      tyreFrontLeftMm: round1(4.6 + rand() * 2.6),
      tyreFrontRightMm: 0,
      tyreRearLeftMm: round1(4.8 + rand() * 2.6),
      tyreRearRightMm: 0,
      tyreSeason: country === 'DE' ? 'WINTER' : rand() > 0.5 ? 'ALL_SEASON' : 'SUMMER',
      batteryVolts: round1(12.4 + rand() * 0.3),
      batteryHealthPct: electric ? Math.round(88 + rand() * 9) : null,
      coolantOk: true,
      lightsOk: true,
    };
    base.tyreFrontRightMm = round1(base.tyreFrontLeftMm + (rand() - 0.5) * 0.4);
    base.tyreRearRightMm = round1(base.tyreRearLeftMm + (rand() - 0.5) * 0.4);
    const latest: Reading = { ...base, ...profile.reading };

    const latestAge = profile.reportAgeDays ?? 1 + Math.floor(rand() * 8);
    const history = [
      { daysAgo: latestAge + 180, wear: 1.2, source: 'WORKSHOP' },
      { daysAgo: latestAge + 90, wear: 0.6, source: 'TELEMATICS' },
      { daysAgo: latestAge, wear: 0, source: 'TELEMATICS' },
    ];
    for (const point of history) {
      const tread = (mm: number) => round1(mm + point.wear);
      await prisma.mechanicalReport.create({
        data: {
          vehicleId: vehicle.id,
          recordedAt: new Date(now.getTime() - point.daysAgo * DAY),
          source: point.source,
          odometerKm: Math.max(0, odometer - Math.round(point.daysAgo * 28)),
          oilLifePct: latest.oilLifePct === null ? null : Math.min(100, latest.oilLifePct + Math.round(point.wear * 25)),
          brakeFrontPct: Math.min(100, latest.brakeFrontPct + Math.round(point.wear * 9)),
          brakeRearPct: Math.min(100, latest.brakeRearPct + Math.round(point.wear * 6)),
          tyreFrontLeftMm: tread(latest.tyreFrontLeftMm),
          tyreFrontRightMm: tread(latest.tyreFrontRightMm),
          tyreRearLeftMm: tread(latest.tyreRearLeftMm),
          tyreRearRightMm: tread(latest.tyreRearRightMm),
          tyreSeason: point.wear > 0 && country === 'DE' && latest.tyreSeason === 'WINTER' ? 'SUMMER' : latest.tyreSeason,
          batteryVolts: point.wear > 0 ? round1(Math.max(latest.batteryVolts, 12.5)) : latest.batteryVolts,
          batteryHealthPct: latest.batteryHealthPct === null ? null : Math.min(100, latest.batteryHealthPct + Math.round(point.wear * 2)),
          coolantOk: point.wear > 0 ? true : latest.coolantOk,
          lightsOk: latest.lightsOk,
          faultCodesJson: JSON.stringify(point.wear === 0 ? (profile.faults ?? []) : []),
          notes: point.source === 'WORKSHOP' ? 'Read at the annual service.' : '',
          recordedBy: point.source === 'WORKSHOP' ? context.adminId : null,
        },
      });
    }

    // ---- The legal inspection certificate --------------------------------------
    if (profile.inspectionExpiresInDays !== undefined) {
      const expiresAt = new Date(now.getTime() + profile.inspectionExpiresInDays * DAY);
      const issuedAt = new Date(expiresAt);
      issuedAt.setUTCFullYear(issuedAt.getUTCFullYear() - (country === 'DE' ? 2 : 1));
      await prisma.document.updateMany({
        where: { vehicleId: vehicle.id, type: 'TECHNICAL_INSPECTION' },
        data: { expiresAt, issuedAt },
      });
    }

    // ---- The car itself --------------------------------------------------------
    await prisma.vehicle.update({
      where: { id: vehicle.id },
      data: {
        exactLat: home[0],
        exactLng: home[1],
        areaLat: area[0],
        areaLng: area[1],
        odometerKm: odometer,
        telematicsId: profile.device === 'NONE' ? null : `KT-${country}-${String(4100 + index * 37).padStart(5, '0')}`,
        trackingConsent: consent,
        lastPingAt: last?.recordedAt ?? null,
        lastLat: last?.lat ?? null,
        lastLng: last?.lng ?? null,
        lastSpeedKph: last?.speedKph ?? null,
        lastFuelLevel: last?.fuelLevel ?? null,
        ignitionOn: last?.ignitionOn ?? false,
        monthlyKmLimit: profile.caps?.km ?? null,
        monthlyTripDayLimit: profile.caps?.days ?? null,
        serviceIntervalKm: intervalKm,
        serviceIntervalMonths: intervalMonths,
        ...(profile.grounded
          ? { status: 'SUSPENDED', statusBeforeSuspension: 'LISTED', suspendedReason: profile.grounded, suspendedAt: new Date(now.getTime() - 2 * DAY), suspendedBy: context.adminId }
          : {}),
      },
    });
  }

  return {
    pings: await prisma.vehiclePing.count(),
    damage: await prisma.damageReport.count(),
    readings: await prisma.mechanicalReport.count(),
    services: await prisma.serviceRecord.count(),
  };
}
