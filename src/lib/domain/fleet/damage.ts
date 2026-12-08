import { estimateRepairCost, findNewDamage, type DamageMarker } from '../inspection';
import type {
  DamageAttribution,
  DamageKind,
  DamageSeverity,
  DamageSource,
  DamageStatus,
  Money,
  VehiclePart,
} from '../types';

/**
 * The damage register: every scratch and dent a car has, for its whole life.
 *
 * Inspections record damage trip by trip. The register is what outlives the
 * trip — it is how the platform knows a scratch on the rear bumper is the same
 * scratch it saw in March, already accepted as wear, and not something to bill
 * this renter for.
 */

export const DAMAGE_KIND_LABELS: Record<DamageKind, string> = {
  SCRATCH: 'Scratch',
  DENT: 'Dent',
  CHIP: 'Stone chip',
  CRACK: 'Crack',
  SCUFF: 'Scuff',
  TEAR: 'Tear',
  OTHER: 'Other',
};

export const DAMAGE_STATUS_LABELS: Record<DamageStatus, string> = {
  OPEN: 'Open',
  UNDER_CLAIM: 'Under claim',
  ACCEPTED_WEAR: 'Accepted as wear',
  REPAIRED: 'Repaired',
};

export const DAMAGE_SOURCE_LABELS: Record<DamageSource, string> = {
  HANDOVER: 'Handover inspection',
  RETURN: 'Return inspection',
  OWNER: 'Reported by owner',
  RENTER: 'Reported by renter',
  ADMIN: 'Logged by operations',
};

export const SEVERITY_RANK: Record<DamageSeverity, number> = {
  COSMETIC: 0,
  MINOR: 1,
  MODERATE: 2,
  MAJOR: 3,
  STRUCTURAL: 4,
};

export const SHORT_SEVERITY: Record<DamageSeverity, string> = {
  COSMETIC: 'Cosmetic',
  MINOR: 'Minor',
  MODERATE: 'Moderate',
  MAJOR: 'Major',
  STRUCTURAL: 'Structural',
};

/** Still counts against the car: not repaired, not written off as wear. */
export function isOpenDamage(status: DamageStatus): boolean {
  return status === 'OPEN' || status === 'UNDER_CLAIM';
}

/**
 * Legal moves through the register. Repaired is terminal on purpose: if the
 * same panel is damaged again, that is a new report with its own trip and its
 * own photos, not a reopened old one.
 */
const DAMAGE_TRANSITIONS: Record<DamageStatus, readonly DamageStatus[]> = {
  OPEN: ['UNDER_CLAIM', 'ACCEPTED_WEAR', 'REPAIRED'],
  UNDER_CLAIM: ['OPEN', 'ACCEPTED_WEAR', 'REPAIRED'],
  ACCEPTED_WEAR: ['OPEN', 'REPAIRED'],
  REPAIRED: [],
};

export function canTransitionDamage(from: DamageStatus, to: DamageStatus): boolean {
  return DAMAGE_TRANSITIONS[from].includes(to);
}

/* -------------------------------------------------------------------------- */
/* Position                                                                    */
/* -------------------------------------------------------------------------- */

/** Half-extents of the 3D inspection model, in model units. */
const MODEL_HALF_WIDTH = 0.95;
const MODEL_HALF_LENGTH = 2.05;

const clampUnit = (value: number) => Math.max(-1, Math.min(1, value));

/**
 * Projects a marker placed on the 3D model onto the top-down plan: x across the
 * width (-1 driver side, 1 passenger side), z along the length (-1 rear, 1
 * front). The same marker therefore sits in the same place in the inspection
 * the renter signed and in the register operations reads.
 */
export function planPosition(position: { x: number; z: number }): { x: number; z: number } {
  return {
    x: clampUnit(position.x / MODEL_HALF_WIDTH),
    z: clampUnit(position.z / MODEL_HALF_LENGTH),
  };
}

/** A sensible spot on the plan for each part, for damage logged without a marker. */
export const PART_PLAN_POSITION: Record<VehiclePart, { x: number; z: number }> = {
  FRONT_BUMPER: { x: 0, z: 0.94 },
  REAR_BUMPER: { x: 0, z: -0.94 },
  HOOD: { x: 0, z: 0.6 },
  ROOF: { x: 0, z: -0.05 },
  TRUNK: { x: 0, z: -0.78 },
  DRIVER_SIDE: { x: -0.92, z: 0.05 },
  PASSENGER_SIDE: { x: 0.92, z: 0.05 },
  WINDSCREEN: { x: 0, z: 0.34 },
  WHEELS: { x: -0.9, z: 0.62 },
  INTERIOR: { x: 0.25, z: 0.1 },
};

/* -------------------------------------------------------------------------- */
/* Kind                                                                        */
/* -------------------------------------------------------------------------- */

const KIND_WORDS: [DamageKind, RegExp][] = [
  ['DENT', /\b(dent|dented|ding|dinged|push(ed)? in)\b/i],
  ['CRACK', /\b(crack|cracked|split)\b/i],
  ['CHIP', /\b(chip|chipped|stone)\b/i],
  ['TEAR', /\b(tear|torn|rip|ripped|burn|hole)\b/i],
  ['SCUFF', /\b(scuff|scuffed|kerb|curb|rash)\b/i],
  ['SCRATCH', /\b(scratch|scratched|scrape|scraped|key(ed)?)\b/i],
];

/**
 * Inspection markers carry free text, not a kind. Reading the kind out of the
 * description is right far more often than wrong, and operations can correct
 * the rare miss.
 */
export function inferDamageKind(description: string, part: VehiclePart): DamageKind {
  for (const [kind, pattern] of KIND_WORDS) if (pattern.test(description)) return kind;
  if (part === 'WINDSCREEN') return 'CHIP';
  if (part === 'INTERIOR') return 'TEAR';
  if (part === 'WHEELS') return 'SCUFF';
  return 'OTHER';
}

/* -------------------------------------------------------------------------- */
/* From an inspection into the register                                        */
/* -------------------------------------------------------------------------- */

export interface RegisterEntryDraft {
  readonly sourceMarkerId: string;
  readonly part: VehiclePart;
  readonly kind: DamageKind;
  readonly severity: DamageSeverity;
  readonly planX: number;
  readonly planZ: number;
  readonly description: string;
  readonly source: DamageSource;
  readonly attribution: DamageAttribution;
  readonly estimatedCost: number;
}

/**
 * How close on the plan two marks on the same part must be to count as the
 * same damage. The plan is two units across, so this is roughly a hand's width
 * on a real car — near enough that two people tapping "that scratch" on a
 * screen land inside it, far enough apart that two genuine dents do not merge.
 */
export const SAME_DAMAGE_RADIUS = 0.2;

export interface KnownDamage {
  readonly sourceMarkerId: string | null;
  readonly part: VehiclePart;
  readonly planX: number;
  readonly planZ: number;
  readonly status: DamageStatus;
}

/**
 * Whether a freshly placed marker is damage the register already knows about.
 *
 * Every handover re-marks the scratches a car already has, each time with a
 * new marker id. Matching on ids alone would file the same scratch once per
 * trip. Repaired entries are excluded: a mark where a repair was done is a new
 * mark.
 */
export function findKnownDamage(
  marker: Pick<DamageMarker, 'id' | 'part' | 'position'>,
  register: readonly KnownDamage[],
): KnownDamage | null {
  const byId = register.find((entry) => entry.sourceMarkerId === marker.id);
  if (byId) return byId;
  const plan = planPosition(marker.position);
  return (
    register.find(
      (entry) =>
        entry.status !== 'REPAIRED' &&
        entry.part === marker.part &&
        Math.hypot(entry.planX - plan.x, entry.planZ - plan.z) <= SAME_DAMAGE_RADIUS,
    ) ?? null
  );
}

/**
 * Turns a closed inspection into register entries.
 *
 * At handover everything marked is pre-existing by definition — it is the
 * baseline both parties signed. At return, only what the handover did not
 * already show is attributed to the trip; the rest was there before. Anything
 * the register already holds — by marker id or by place on the car — is left
 * alone, which makes the sync safe to run twice and across many trips.
 */
export function registerEntriesFromInspection(input: {
  phase: 'HANDOVER' | 'RETURN';
  markers: readonly DamageMarker[];
  handoverMarkers: readonly DamageMarker[];
  vehicleValue: Money;
  register: readonly KnownDamage[];
}): RegisterEntryDraft[] {
  const newIds =
    input.phase === 'RETURN'
      ? new Set(findNewDamage(input.handoverMarkers, input.markers).map((marker) => marker.id))
      : new Set<string>();

  return input.markers
    .filter((marker) => findKnownDamage(marker, input.register) === null)
    .map((marker) => {
      const attributedToTrip = input.phase === 'RETURN' && newIds.has(marker.id);
      const plan = planPosition(marker.position);
      return {
        sourceMarkerId: marker.id,
        part: marker.part,
        kind: inferDamageKind(marker.description, marker.part),
        severity: marker.severity,
        planX: plan.x,
        planZ: plan.z,
        description: marker.description || 'No description given at inspection.',
        source: input.phase,
        attribution: attributedToTrip ? 'TRIP' : 'PRE_EXISTING',
        estimatedCost: estimateRepairCost(marker, input.vehicleValue).amount,
      };
    });
}

/* -------------------------------------------------------------------------- */
/* Summary                                                                     */
/* -------------------------------------------------------------------------- */

export interface RegisterEntry {
  readonly id: string;
  readonly part: VehiclePart;
  readonly kind: DamageKind;
  readonly severity: DamageSeverity;
  readonly status: DamageStatus;
  readonly attribution: DamageAttribution;
  readonly estimatedCost: number;
  readonly bookingId: string | null;
  readonly reportedAt: Date;
}

export interface DamageSummary {
  readonly total: number;
  readonly open: number;
  readonly underClaim: number;
  readonly repaired: number;
  readonly acceptedWear: number;
  /** Damage a trip caused that nobody has opened a claim for yet. */
  readonly unclaimedTripDamage: number;
  readonly worstOpenSeverity: DamageSeverity | null;
  /** Estimated cost of everything still open, minor units. */
  readonly openEstimate: number;
}

export function summariseDamage(entries: readonly RegisterEntry[]): DamageSummary {
  let worst: DamageSeverity | null = null;
  let openEstimate = 0;
  let open = 0;
  let underClaim = 0;
  let repaired = 0;
  let acceptedWear = 0;
  let unclaimedTripDamage = 0;

  for (const entry of entries) {
    if (entry.status === 'REPAIRED') repaired += 1;
    if (entry.status === 'ACCEPTED_WEAR') acceptedWear += 1;
    if (entry.status === 'UNDER_CLAIM') underClaim += 1;
    if (entry.status === 'OPEN') {
      open += 1;
      if (entry.attribution === 'TRIP') unclaimedTripDamage += 1;
    }
    if (isOpenDamage(entry.status)) {
      openEstimate += entry.estimatedCost;
      if (worst === null || SEVERITY_RANK[entry.severity] > SEVERITY_RANK[worst]) {
        worst = entry.severity;
      }
    }
  }

  return {
    total: entries.length,
    open,
    underClaim,
    repaired,
    acceptedWear,
    unclaimedTripDamage,
    worstOpenSeverity: worst,
    openEstimate,
  };
}
