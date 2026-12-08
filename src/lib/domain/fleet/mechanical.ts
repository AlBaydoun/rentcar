import { SEVERITY_RANK } from './damage';
import type {
  CountryCode,
  DamageSeverity,
  FaultSeverity,
  FuelType,
  TyreSeason,
  VehiclePart,
} from '../types';

/**
 * Mechanical condition: is this car fit to hand to a stranger tomorrow?
 *
 * Three outcomes, because operations has three different jobs to do with them.
 * ROADWORTHY needs nothing. ATTENTION needs the owner told and a date fixed.
 * UNSAFE means the car must not leave on another trip until it is fixed —
 * every rule that produces it is a safety or legal line, never a preference.
 *
 * UNSAFE is an assessment, not an action. Grounding the car — taking it off
 * the market — is something operations does in response, and is recorded on
 * the vehicle itself.
 */

export type HealthStatus = 'ROADWORTHY' | 'ATTENTION' | 'UNSAFE';
export type FindingLevel = 'ADVISORY' | 'ATTENTION' | 'UNSAFE';
export type Component =
  | 'TYRES'
  | 'BRAKES'
  | 'OIL'
  | 'SERVICE'
  | 'BATTERY'
  | 'ENGINE'
  | 'INSPECTION'
  | 'BODY'
  | 'COOLANT'
  | 'LIGHTS'
  | 'DATA';

export interface Finding {
  readonly component: Component;
  readonly level: FindingLevel;
  readonly title: string;
  readonly detail: string;
}

export interface FaultCode {
  readonly code: string;
  readonly description: string;
  readonly severity: FaultSeverity;
}

export interface MechanicalSnapshot {
  readonly recordedAt: Date;
  readonly source: string;
  readonly odometerKm: number;
  readonly oilLifePct: number | null;
  readonly brakeFrontPct: number | null;
  readonly brakeRearPct: number | null;
  readonly tyreFrontLeftMm: number | null;
  readonly tyreFrontRightMm: number | null;
  readonly tyreRearLeftMm: number | null;
  readonly tyreRearRightMm: number | null;
  readonly tyreSeason: TyreSeason | null;
  readonly batteryVolts: number | null;
  readonly batteryHealthPct: number | null;
  readonly coolantOk: boolean;
  readonly lightsOk: boolean;
  readonly faultCodes: readonly FaultCode[];
}

/**
 * Where each line is drawn. The tyre floor is the 1.6 mm legal minimum in
 * Germany (§ 36 StVZO), applied in both markets because it is a physical
 * fact about grip, not a local preference.
 */
export const MECHANICAL_LIMITS = {
  tyreLegalMinMm: 1.6,
  tyreWarnMm: 3,
  winterTyreWarnMm: 4,
  /** Left and right on one axle should wear together; this much apart means alignment. */
  axleImbalanceMm: 2,
  brakeGroundPct: 10,
  brakeWarnPct: 25,
  oilWarnPct: 15,
  /** Resting 12 V reading below this is a battery that may not start the car. */
  batteryWarnV: 12.2,
  tractionBatteryWarnPct: 75,
  inspectionWarnDays: 30,
  reportStaleDays: 60,
  serviceSoonKm: 1000,
  serviceSoonDays: 30,
} as const;

export const INSPECTION_NAME: Record<CountryCode, string> = {
  DE: 'TÜV (Hauptuntersuchung)',
  LB: 'Mécanique',
};

const DAY = 86_400_000;

/** October to April — when German law expects winter tyres in winter conditions. */
function isGermanWinter(date: Date): boolean {
  const month = date.getUTCMonth();
  return month >= 9 || month <= 3;
}

const fmtMm = (mm: number) => `${mm.toFixed(1)} mm`;

/* -------------------------------------------------------------------------- */
/* Service clock                                                               */
/* -------------------------------------------------------------------------- */

export interface NextService {
  readonly dueKm: number;
  readonly dueDate: Date;
  readonly kmRemaining: number;
  readonly daysRemaining: number;
  /** Share of the interval used — whichever of distance and time is further along. */
  readonly progress: number;
  readonly overdue: boolean;
}

/** Whichever comes first, distance or time, as every manufacturer schedule reads. */
export function nextService(input: {
  lastService: { performedAt: Date; odometerKm: number } | null;
  fallbackStart: { date: Date; odometerKm: number };
  intervalKm: number;
  intervalMonths: number;
  currentOdometerKm: number;
  now: Date;
}): NextService {
  const base = input.lastService
    ? { date: input.lastService.performedAt, odometerKm: input.lastService.odometerKm }
    : input.fallbackStart;
  const dueKm = base.odometerKm + input.intervalKm;
  const dueDate = new Date(base.date);
  dueDate.setUTCMonth(dueDate.getUTCMonth() + input.intervalMonths);

  const kmRemaining = dueKm - input.currentOdometerKm;
  const daysRemaining = Math.floor((dueDate.getTime() - input.now.getTime()) / DAY);
  const kmShare = (input.currentOdometerKm - base.odometerKm) / input.intervalKm;
  const timeShare =
    (input.now.getTime() - base.date.getTime()) / (dueDate.getTime() - base.date.getTime());

  return {
    dueKm,
    dueDate,
    kmRemaining,
    daysRemaining,
    progress: Math.max(0, kmShare, timeShare),
    overdue: kmRemaining < 0 || daysRemaining < 0,
  };
}

/* -------------------------------------------------------------------------- */
/* Assessment                                                                  */
/* -------------------------------------------------------------------------- */

export type TyrePosition = 'FL' | 'FR' | 'RL' | 'RR';

export interface TyreReading {
  readonly position: TyrePosition;
  readonly mm: number | null;
  readonly level: 'OK' | FindingLevel;
}

export interface MechanicalAssessment {
  readonly status: HealthStatus;
  readonly findings: readonly Finding[];
  readonly tyres: readonly TyreReading[];
  readonly service: NextService;
  readonly inspectionDaysRemaining: number | null;
}

export interface MechanicalInput {
  readonly country: CountryCode;
  readonly fuelType: FuelType;
  readonly now: Date;
  readonly currentOdometerKm: number;
  readonly report: MechanicalSnapshot | null;
  readonly lastService: { performedAt: Date; odometerKm: number } | null;
  readonly listedAt: Date;
  readonly serviceIntervalKm: number;
  readonly serviceIntervalMonths: number;
  /** TÜV in Germany, Mécanique in Lebanon. */
  readonly inspectionExpiresAt: Date | null;
  readonly openDamage: readonly { part: VehiclePart; severity: DamageSeverity }[];
}

const LEVEL_RANK: Record<FindingLevel, number> = { ADVISORY: 0, ATTENTION: 1, UNSAFE: 2 };

export function assessMechanical(input: MechanicalInput): MechanicalAssessment {
  const findings: Finding[] = [];
  const add = (finding: Finding) => findings.push(finding);
  const report = input.report;
  const electric = input.fuelType === 'ELECTRIC';
  const inspectionName = INSPECTION_NAME[input.country];

  // ---- Legal inspection -----------------------------------------------------
  let inspectionDaysRemaining: number | null = null;
  if (!input.inspectionExpiresAt) {
    add({
      component: 'INSPECTION',
      level: 'UNSAFE',
      title: `No valid ${inspectionName} on file`,
      detail: 'A car cannot stay listed without a current inspection certificate.',
    });
  } else {
    inspectionDaysRemaining = Math.floor(
      (input.inspectionExpiresAt.getTime() - input.now.getTime()) / DAY,
    );
    if (inspectionDaysRemaining < 0) {
      add({
        component: 'INSPECTION',
        level: 'UNSAFE',
        title: `${inspectionName} expired`,
        detail: `Expired ${-inspectionDaysRemaining} days ago. The car is not legal to rent until it passes again.`,
      });
    } else if (inspectionDaysRemaining <= MECHANICAL_LIMITS.inspectionWarnDays) {
      add({
        component: 'INSPECTION',
        level: 'ATTENTION',
        title: `${inspectionName} due in ${inspectionDaysRemaining} days`,
        detail: 'Book the inspection now, or trips after the expiry date will have to be cancelled.',
      });
    }
  }

  // ---- Body damage that affects roadworthiness -----------------------------
  for (const damage of input.openDamage) {
    if (damage.severity === 'STRUCTURAL') {
      add({
        component: 'BODY',
        level: 'UNSAFE',
        title: 'Structural damage open',
        detail: 'Frame or safety-system damage has not been repaired.',
      });
    } else if (
      damage.part === 'WINDSCREEN' &&
      SEVERITY_RANK[damage.severity] >= SEVERITY_RANK.MODERATE
    ) {
      add({
        component: 'BODY',
        level: 'UNSAFE',
        title: 'Windscreen damage in the driver’s view',
        detail: 'A crack of this size is a roadworthiness defect, not a cosmetic one.',
      });
    } else if (damage.severity === 'MAJOR') {
      add({
        component: 'BODY',
        level: 'ATTENTION',
        title: 'Major body damage open',
        detail: 'Panel damage large enough to need replacement has not been repaired.',
      });
    }
  }

  // ---- Readings --------------------------------------------------------------
  const tyres: TyreReading[] = (
    [
      ['FL', report?.tyreFrontLeftMm ?? null],
      ['FR', report?.tyreFrontRightMm ?? null],
      ['RL', report?.tyreRearLeftMm ?? null],
      ['RR', report?.tyreRearRightMm ?? null],
    ] as [TyrePosition, number | null][]
  ).map(([position, mm]) => {
    if (mm === null) return { position, mm, level: 'OK' as const };
    if (mm < MECHANICAL_LIMITS.tyreLegalMinMm) return { position, mm, level: 'UNSAFE' as const };
    if (mm < MECHANICAL_LIMITS.tyreWarnMm) return { position, mm, level: 'ATTENTION' as const };
    return { position, mm, level: 'OK' as const };
  });

  if (!report) {
    add({
      component: 'DATA',
      level: 'ATTENTION',
      title: 'No mechanical reading on file',
      detail: 'Nothing is known about tyres, brakes or fault codes. Ask the owner for a workshop report.',
    });
  } else {
    const ageDays = Math.floor((input.now.getTime() - report.recordedAt.getTime()) / DAY);
    if (ageDays > MECHANICAL_LIMITS.reportStaleDays) {
      add({
        component: 'DATA',
        level: 'ATTENTION',
        title: `Last reading is ${ageDays} days old`,
        detail: 'Wear readings this old cannot be relied on. A fresh check is due.',
      });
    }

    // Tyres
    const bald = tyres.filter((tyre) => tyre.level === 'UNSAFE');
    const low = tyres.filter((tyre) => tyre.level === 'ATTENTION');
    if (bald.length > 0) {
      add({
        component: 'TYRES',
        level: 'UNSAFE',
        title: `Tyre below the legal minimum`,
        detail: `${bald.map((tyre) => `${tyre.position} ${fmtMm(tyre.mm!)}`).join(', ')} — under ${MECHANICAL_LIMITS.tyreLegalMinMm} mm.`,
      });
    } else if (low.length > 0) {
      add({
        component: 'TYRES',
        level: 'ATTENTION',
        title: 'Tyres getting low',
        detail: `${low.map((tyre) => `${tyre.position} ${fmtMm(tyre.mm!)}`).join(', ')} — replace before ${MECHANICAL_LIMITS.tyreLegalMinMm} mm.`,
      });
    }

    for (const [axle, left, right] of [
      ['front', report.tyreFrontLeftMm, report.tyreFrontRightMm],
      ['rear', report.tyreRearLeftMm, report.tyreRearRightMm],
    ] as const) {
      if (left !== null && right !== null && Math.abs(left - right) >= MECHANICAL_LIMITS.axleImbalanceMm) {
        add({
          component: 'TYRES',
          level: 'ATTENTION',
          title: `Uneven wear on the ${axle} axle`,
          detail: `${fmtMm(left)} left against ${fmtMm(right)} right. Usually alignment, sometimes a kerb strike.`,
        });
      }
    }

    if (input.country === 'DE' && isGermanWinter(input.now)) {
      if (report.tyreSeason === 'SUMMER') {
        add({
          component: 'TYRES',
          level: 'ATTENTION',
          title: 'Summer tyres fitted in winter',
          detail: 'German law requires winter tyres in winter conditions (§ 2 Abs. 3a StVO).',
        });
      } else if (report.tyreSeason === 'WINTER') {
        const thinnest = Math.min(
          ...tyres.map((tyre) => tyre.mm ?? Infinity),
        );
        if (
          Number.isFinite(thinnest) &&
          thinnest >= MECHANICAL_LIMITS.tyreWarnMm &&
          thinnest < MECHANICAL_LIMITS.winterTyreWarnMm
        ) {
          add({
            component: 'TYRES',
            level: 'ADVISORY',
            title: 'Winter tyres under 4 mm',
            detail: 'Legal, but they lose most of their grip on snow below this depth.',
          });
        }
      }
    }

    // Brakes
    const brakes = [
      ['front', report.brakeFrontPct],
      ['rear', report.brakeRearPct],
    ] as const;
    for (const [axle, pct] of brakes) {
      if (pct === null) continue;
      if (pct < MECHANICAL_LIMITS.brakeGroundPct) {
        add({
          component: 'BRAKES',
          level: 'UNSAFE',
          title: `${axle === 'front' ? 'Front' : 'Rear'} brake pads worn out`,
          detail: `${pct}% remaining. Pads this thin can reach the disc within one trip.`,
        });
      } else if (pct < MECHANICAL_LIMITS.brakeWarnPct) {
        add({
          component: 'BRAKES',
          level: 'ATTENTION',
          title: `${axle === 'front' ? 'Front' : 'Rear'} brake pads low`,
          detail: `${pct}% remaining.`,
        });
      }
    }

    // Oil
    if (!electric && report.oilLifePct !== null && report.oilLifePct < MECHANICAL_LIMITS.oilWarnPct) {
      add({
        component: 'OIL',
        level: 'ATTENTION',
        title: report.oilLifePct <= 0 ? 'Oil change overdue' : 'Oil change due',
        detail: `${Math.max(0, report.oilLifePct)}% oil life left on the car’s own monitor.`,
      });
    }

    // Batteries
    if (report.batteryVolts !== null && report.batteryVolts < MECHANICAL_LIMITS.batteryWarnV) {
      add({
        component: 'BATTERY',
        level: 'ATTENTION',
        title: '12 V battery weak',
        detail: `${report.batteryVolts.toFixed(2)} V at rest. A renter stranded by a non-start is the likely next event.`,
      });
    }
    if (
      report.batteryHealthPct !== null &&
      report.batteryHealthPct < MECHANICAL_LIMITS.tractionBatteryWarnPct
    ) {
      add({
        component: 'BATTERY',
        level: 'ATTENTION',
        title: 'Traction battery degraded',
        detail: `${report.batteryHealthPct}% state of health — the advertised range is no longer honest.`,
      });
    }

    // Fluids and lights
    if (!report.coolantOk) {
      add({
        component: 'COOLANT',
        level: 'ATTENTION',
        title: 'Coolant low',
        detail: 'Top up and check for a leak before the next trip.',
      });
    }
    if (!report.lightsOk) {
      add({
        component: 'LIGHTS',
        level: 'ATTENTION',
        title: 'A light has failed',
        detail: 'A failed lamp is a roadworthiness defect and an easy roadside stop.',
      });
    }

    // Fault codes
    for (const fault of report.faultCodes) {
      if (fault.severity === 'INFO') {
        add({ component: 'ENGINE', level: 'ADVISORY', title: fault.code, detail: fault.description });
      } else {
        add({
          component: 'ENGINE',
          level: fault.severity === 'CRITICAL' ? 'UNSAFE' : 'ATTENTION',
          title: `Fault ${fault.code}`,
          detail: fault.description,
        });
      }
    }
  }

  // ---- Service clock ---------------------------------------------------------
  const service = nextService({
    lastService: input.lastService,
    fallbackStart: { date: input.listedAt, odometerKm: input.currentOdometerKm },
    intervalKm: input.serviceIntervalKm,
    intervalMonths: input.serviceIntervalMonths,
    currentOdometerKm: input.currentOdometerKm,
    now: input.now,
  });
  if (service.overdue) {
    const over =
      service.kmRemaining < 0
        ? `${(-service.kmRemaining).toLocaleString('en-GB')} km past due`
        : `${-service.daysRemaining} days past due`;
    add({ component: 'SERVICE', level: 'ATTENTION', title: 'Service overdue', detail: `${over}.` });
  } else if (
    service.kmRemaining <= MECHANICAL_LIMITS.serviceSoonKm ||
    service.daysRemaining <= MECHANICAL_LIMITS.serviceSoonDays
  ) {
    add({
      component: 'SERVICE',
      level: 'ADVISORY',
      title: 'Service due soon',
      detail: `${service.kmRemaining.toLocaleString('en-GB')} km or ${service.daysRemaining} days, whichever comes first.`,
    });
  }

  findings.sort((a, b) => LEVEL_RANK[b.level] - LEVEL_RANK[a.level]);
  const worst = findings[0]?.level;
  const status: HealthStatus =
    worst === 'UNSAFE' ? 'UNSAFE' : worst === 'ATTENTION' ? 'ATTENTION' : 'ROADWORTHY';

  return { status, findings, tyres, service, inspectionDaysRemaining };
}

export const HEALTH_LABELS: Record<HealthStatus, string> = {
  ROADWORTHY: 'Roadworthy',
  ATTENTION: 'Needs attention',
  UNSAFE: 'Unsafe to rent',
};

/** Parses the stored fault-code JSON defensively; bad rows become no codes. */
export function parseFaultCodes(raw: string): FaultCode[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is FaultCode =>
        typeof entry === 'object' &&
        entry !== null &&
        typeof (entry as FaultCode).code === 'string' &&
        typeof (entry as FaultCode).description === 'string' &&
        ['INFO', 'WARNING', 'CRITICAL'].includes((entry as FaultCode).severity),
    );
  } catch {
    return [];
  }
}
