import { describe, expect, it } from 'vitest';
import { assessMechanical, nextService, parseFaultCodes, type MechanicalInput, type MechanicalSnapshot } from './mechanical';

const NOW = new Date('2026-06-15T12:00:00Z'); // summer, so the winter-tyre rule stays out of the way
const daysFrom = (days: number) => new Date(NOW.getTime() + days * 86_400_000);

const healthy: MechanicalSnapshot = {
  recordedAt: daysFrom(-5),
  source: 'TELEMATICS',
  odometerKm: 50_000,
  oilLifePct: 70,
  brakeFrontPct: 70,
  brakeRearPct: 80,
  tyreFrontLeftMm: 6.2,
  tyreFrontRightMm: 6.1,
  tyreRearLeftMm: 6.8,
  tyreRearRightMm: 6.9,
  tyreSeason: 'SUMMER',
  batteryVolts: 12.6,
  batteryHealthPct: null,
  coolantOk: true,
  lightsOk: true,
  faultCodes: [],
};

const input = (overrides: Partial<MechanicalInput> = {}, report: Partial<MechanicalSnapshot> = {}): MechanicalInput => ({
  country: 'DE',
  fuelType: 'PETROL',
  now: NOW,
  currentOdometerKm: 50_000,
  report: { ...healthy, ...report },
  lastService: { performedAt: daysFrom(-100), odometerKm: 45_000 },
  listedAt: daysFrom(-400),
  serviceIntervalKm: 15_000,
  serviceIntervalMonths: 12,
  inspectionExpiresAt: daysFrom(300),
  openDamage: [],
  ...overrides,
});

const titles = (assessment: ReturnType<typeof assessMechanical>) => assessment.findings.map((finding) => finding.title);

describe('assessMechanical', () => {
  it('passes a healthy car with nothing to say', () => {
    const result = assessMechanical(input());
    expect(result.status).toBe('ROADWORTHY');
    expect(result.findings).toHaveLength(0);
  });

  it('declares a tyre under the legal minimum unsafe', () => {
    const result = assessMechanical(input({}, { tyreRearLeftMm: 1.4 }));
    expect(result.status).toBe('UNSAFE');
    expect(result.tyres.find((tyre) => tyre.position === 'RL')?.level).toBe('UNSAFE');
  });

  it('warns about low tyres and spots uneven axle wear', () => {
    const result = assessMechanical(input({}, { tyreFrontLeftMm: 2.6, tyreFrontRightMm: 5.2 }));
    expect(result.status).toBe('ATTENTION');
    expect(titles(result)).toContain('Tyres getting low');
    expect(titles(result)).toContain('Uneven wear on the front axle');
  });

  it('holds German cars to the winter tyre rule in winter only', () => {
    const december = new Date('2026-12-08T12:00:00Z');
    const winter = assessMechanical(input({ now: december, lastService: { performedAt: new Date('2026-09-01'), odometerKm: 48_000 }, inspectionExpiresAt: new Date('2027-09-01') }, { recordedAt: new Date('2026-12-01') }));
    expect(titles(winter)).toContain('Summer tyres fitted in winter');

    const lebanon = assessMechanical(input({ country: 'LB', now: december, lastService: { performedAt: new Date('2026-09-01'), odometerKm: 48_000 }, inspectionExpiresAt: new Date('2027-09-01') }, { recordedAt: new Date('2026-12-01') }));
    expect(titles(lebanon)).not.toContain('Summer tyres fitted in winter');
  });

  it('grounds worn brakes and warns on low ones', () => {
    expect(assessMechanical(input({}, { brakeFrontPct: 8 })).status).toBe('UNSAFE');
    expect(assessMechanical(input({}, { brakeRearPct: 20 })).status).toBe('ATTENTION');
  });

  it('treats an expired inspection as unsafe and an imminent one as attention', () => {
    const expired = assessMechanical(input({ inspectionExpiresAt: daysFrom(-3) }));
    expect(expired.status).toBe('UNSAFE');
    expect(titles(expired)[0]).toBe('TÜV (Hauptuntersuchung) expired');

    const lebanon = assessMechanical(input({ country: 'LB', inspectionExpiresAt: daysFrom(12) }));
    expect(lebanon.status).toBe('ATTENTION');
    expect(titles(lebanon)[0]).toBe('Mécanique due in 12 days');

    expect(assessMechanical(input({ inspectionExpiresAt: null })).status).toBe('UNSAFE');
  });

  it('sorts critical fault codes to unsafe and info codes to advisory only', () => {
    const critical = assessMechanical(input({}, { faultCodes: [{ code: 'P0301', description: 'Cylinder 1 misfire', severity: 'CRITICAL' }] }));
    expect(critical.status).toBe('UNSAFE');

    const info = assessMechanical(input({}, { faultCodes: [{ code: 'B1000', description: 'Seat module log', severity: 'INFO' }] }));
    expect(info.status).toBe('ROADWORTHY');
    expect(info.findings[0].level).toBe('ADVISORY');
  });

  it('does not nag an electric car about its oil', () => {
    const result = assessMechanical(input({ fuelType: 'ELECTRIC' }, { oilLifePct: 0, batteryHealthPct: 70 }));
    expect(titles(result)).not.toContain('Oil change overdue');
    expect(titles(result)).toContain('Traction battery degraded');
  });

  it('lets body damage decide roadworthiness only where it is a safety matter', () => {
    expect(assessMechanical(input({ openDamage: [{ part: 'REAR_BUMPER', severity: 'MINOR' }] })).status).toBe('ROADWORTHY');
    expect(assessMechanical(input({ openDamage: [{ part: 'WINDSCREEN', severity: 'MODERATE' }] })).status).toBe('UNSAFE');
    expect(assessMechanical(input({ openDamage: [{ part: 'DRIVER_SIDE', severity: 'STRUCTURAL' }] })).status).toBe('UNSAFE');
    expect(assessMechanical(input({ openDamage: [{ part: 'HOOD', severity: 'MAJOR' }] })).status).toBe('ATTENTION');
  });

  it('asks for data rather than pretending all is well', () => {
    expect(assessMechanical(input({ report: null })).status).toBe('ATTENTION');
    expect(titles(assessMechanical(input({}, { recordedAt: daysFrom(-90) })))).toContain('Last reading is 90 days old');
  });

  it('flags an overdue service', () => {
    const result = assessMechanical(input({ currentOdometerKm: 61_000 }));
    expect(titles(result)).toContain('Service overdue');
    expect(result.service.overdue).toBe(true);
  });
});

describe('nextService', () => {
  it('is due at whichever of distance and time comes first', () => {
    const byDistance = nextService({
      lastService: { performedAt: daysFrom(-30), odometerKm: 40_000 },
      fallbackStart: { date: NOW, odometerKm: 0 },
      intervalKm: 15_000,
      intervalMonths: 12,
      currentOdometerKm: 52_000,
      now: NOW,
    });
    expect(byDistance.kmRemaining).toBe(3000);
    expect(byDistance.progress).toBeCloseTo(0.8, 2);

    const byTime = nextService({
      lastService: { performedAt: daysFrom(-350), odometerKm: 40_000 },
      fallbackStart: { date: NOW, odometerKm: 0 },
      intervalKm: 15_000,
      intervalMonths: 12,
      currentOdometerKm: 41_000,
      now: NOW,
    });
    expect(byTime.progress).toBeGreaterThan(0.9);
    expect(byTime.overdue).toBe(false);
  });
});

describe('parseFaultCodes', () => {
  it('drops malformed rows instead of throwing', () => {
    expect(parseFaultCodes('not json')).toEqual([]);
    expect(
      parseFaultCodes(JSON.stringify([{ code: 'P0420', description: 'Catalyst', severity: 'WARNING' }, { code: 7 }])),
    ).toHaveLength(1);
  });
});
