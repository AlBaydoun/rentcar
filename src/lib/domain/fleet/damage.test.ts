import { describe, expect, it } from 'vitest';
import {
  canTransitionDamage,
  findKnownDamage,
  inferDamageKind,
  planPosition,
  registerEntriesFromInspection,
  summariseDamage,
  type RegisterEntry,
} from './damage';
import { money } from '../money';
import type { DamageMarker } from '../inspection';

const marker = (overrides: Partial<DamageMarker> & Pick<DamageMarker, 'id'>): DamageMarker => ({
  part: 'REAR_BUMPER',
  position: { x: 0.4, y: 0.4, z: -2.05 },
  severity: 'COSMETIC',
  description: '',
  photoUrls: [],
  preExisting: false,
  recordedAt: new Date('2026-12-01T10:00:00Z'),
  recordedBy: 'OWNER',
  ...overrides,
});

describe('planPosition', () => {
  it('maps the 3D model onto a unit plan, clamped to the body', () => {
    expect(planPosition({ x: 0.95, z: 2.05 })).toEqual({ x: 1, z: 1 });
    expect(planPosition({ x: -0.475, z: 0 })).toEqual({ x: -0.5, z: 0 });
    expect(planPosition({ x: 3, z: -9 })).toEqual({ x: 1, z: -1 });
  });
});

describe('inferDamageKind', () => {
  it('reads the kind out of the description', () => {
    expect(inferDamageKind('Small dent above the wheel arch', 'DRIVER_SIDE')).toBe('DENT');
    expect(inferDamageKind('Long scratch along the door', 'PASSENGER_SIDE')).toBe('SCRATCH');
    expect(inferDamageKind('Kerb rash on the alloy', 'WHEELS')).toBe('SCUFF');
    expect(inferDamageKind('cracked lens', 'FRONT_BUMPER')).toBe('CRACK');
  });

  it('falls back to what that part usually suffers', () => {
    expect(inferDamageKind('', 'WINDSCREEN')).toBe('CHIP');
    expect(inferDamageKind('', 'INTERIOR')).toBe('TEAR');
    expect(inferDamageKind('', 'ROOF')).toBe('OTHER');
  });
});

describe('canTransitionDamage', () => {
  it('lets open damage go to claim, wear or repair', () => {
    expect(canTransitionDamage('OPEN', 'UNDER_CLAIM')).toBe(true);
    expect(canTransitionDamage('OPEN', 'REPAIRED')).toBe(true);
    expect(canTransitionDamage('ACCEPTED_WEAR', 'OPEN')).toBe(true);
  });

  it('treats a repair as final', () => {
    expect(canTransitionDamage('REPAIRED', 'OPEN')).toBe(false);
    expect(canTransitionDamage('REPAIRED', 'UNDER_CLAIM')).toBe(false);
  });
});

describe('registerEntriesFromInspection', () => {
  const value = money(2_200_000, 'EUR');

  it('records everything at handover as pre-existing', () => {
    const entries = registerEntriesFromInspection({
      phase: 'HANDOVER',
      markers: [marker({ id: 'a', description: 'Scratch on bumper' })],
      handoverMarkers: [],
      vehicleValue: value,
      register: [],
    });
    expect(entries).toHaveLength(1);
    expect(entries[0].attribution).toBe('PRE_EXISTING');
    expect(entries[0].kind).toBe('SCRATCH');
    expect(entries[0].estimatedCost).toBeGreaterThan(0);
  });

  it('attributes to the trip only what the handover did not show', () => {
    const handover = [marker({ id: 'h1', part: 'REAR_BUMPER', severity: 'COSMETIC' })];
    const entries = registerEntriesFromInspection({
      phase: 'RETURN',
      markers: [
        marker({ id: 'r1', part: 'REAR_BUMPER', severity: 'COSMETIC' }),
        marker({ id: 'r2', part: 'DRIVER_SIDE', severity: 'MINOR', description: 'Dent in the door' }),
      ],
      handoverMarkers: handover,
      vehicleValue: value,
      register: [],
    });
    const byId = Object.fromEntries(entries.map((entry) => [entry.sourceMarkerId, entry]));
    expect(byId.r1.attribution).toBe('PRE_EXISTING');
    expect(byId.r2.attribution).toBe('TRIP');
    expect(byId.r2.kind).toBe('DENT');
  });

  it('is safe to run twice', () => {
    const entries = registerEntriesFromInspection({
      phase: 'RETURN',
      markers: [marker({ id: 'r1' }), marker({ id: 'r2', part: 'HOOD', position: { x: 0, y: 0.8, z: 1.2 } })],
      handoverMarkers: [],
      vehicleValue: value,
      register: [{ sourceMarkerId: 'r1', part: 'REAR_BUMPER', planX: 0, planZ: 0, status: 'OPEN' }],
    });
    expect(entries.map((entry) => entry.sourceMarkerId)).toEqual(['r2']);
  });

  it('recognises a scratch it already knows when the next handover re-marks it', () => {
    // Same bumper, a few centimetres from where it was filed on an earlier trip.
    const known = { sourceMarkerId: 'march', part: 'REAR_BUMPER' as const, planX: 0.42, planZ: -1, status: 'ACCEPTED_WEAR' as const };
    const remarked = marker({ id: 'december', position: { x: 0.45, y: 0.4, z: -2.05 } });
    expect(findKnownDamage(remarked, [known])).toBe(known);
    expect(
      registerEntriesFromInspection({ phase: 'HANDOVER', markers: [remarked], handoverMarkers: [], vehicleValue: value, register: [known] }),
    ).toEqual([]);
  });

  it('does not merge two separate dents, or a mark on a repaired panel', () => {
    const known = { sourceMarkerId: 'k', part: 'REAR_BUMPER' as const, planX: -0.6, planZ: -1, status: 'OPEN' as const };
    expect(findKnownDamage(marker({ id: 'far', position: { x: 0.6, y: 0.4, z: -2.05 } }), [known])).toBeNull();

    const repaired = { ...known, planX: 0.42, status: 'REPAIRED' as const };
    expect(findKnownDamage(marker({ id: 'again', position: { x: 0.4, y: 0.4, z: -2.05 } }), [repaired])).toBeNull();
  });
});

describe('summariseDamage', () => {
  const entry = (overrides: Partial<RegisterEntry>): RegisterEntry => ({
    id: Math.random().toString(36),
    part: 'HOOD',
    kind: 'SCRATCH',
    severity: 'COSMETIC',
    status: 'OPEN',
    attribution: 'PRE_EXISTING',
    estimatedCost: 1000,
    bookingId: null,
    reportedAt: new Date(),
    ...overrides,
  });

  it('counts what still weighs on the car, and nothing that does not', () => {
    const summary = summariseDamage([
      entry({ severity: 'MINOR', status: 'OPEN', attribution: 'TRIP', estimatedCost: 5000 }),
      entry({ severity: 'MAJOR', status: 'UNDER_CLAIM', estimatedCost: 40_000 }),
      entry({ severity: 'STRUCTURAL', status: 'REPAIRED', estimatedCost: 900_000 }),
      entry({ severity: 'COSMETIC', status: 'ACCEPTED_WEAR', estimatedCost: 800 }),
    ]);
    expect(summary.total).toBe(4);
    expect(summary.open).toBe(1);
    expect(summary.underClaim).toBe(1);
    expect(summary.unclaimedTripDamage).toBe(1);
    expect(summary.worstOpenSeverity).toBe('MAJOR');
    expect(summary.openEstimate).toBe(45_000);
  });
});
