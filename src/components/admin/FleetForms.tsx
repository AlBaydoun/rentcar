'use client';

import { useActionState, useEffect, useId, useRef, useState } from 'react';
import { Ban, Check, ClipboardPlus, RotateCcw, Wrench } from 'lucide-react';
import {
  groundVehicleAction,
  logDamageAction,
  logServiceAction,
  returnToServiceAction,
  updateDamageStatusAction,
  type FleetActionState,
} from '@/lib/actions/fleet';
import { Button, Input, Select, Textarea } from '@/components/ui';
import { CarPlan, PlanPin, svgToPlan } from './CarPlan';
import { DAMAGE_KIND_LABELS, PART_PLAN_POSITION, SHORT_SEVERITY } from '@/lib/domain/fleet/damage';
import { PART_LABELS } from '@/lib/domain/inspection';
import {
  DAMAGE_KINDS,
  DAMAGE_SEVERITIES,
  SERVICE_KINDS,
  TYRE_SEASONS,
  VEHICLE_PARTS,
  type DamageStatus,
  type ServiceKind,
  type VehiclePart,
} from '@/lib/domain/types';
import { cn } from '@/lib/cn';

const initial: FleetActionState = { ok: false };

function Outcome({ state }: { state: FleetActionState }) {
  if (!state.message) return null;
  return (
    <p role="status" className={cn('text-[12.5px]', state.ok ? 'text-success' : 'text-danger')}>
      {state.message}
    </p>
  );
}

function FieldError({ message, id }: { message?: string; id: string }) {
  return message ? (
    <p id={id} className="mt-1.5 text-[12px] text-danger">
      {message}
    </p>
  ) : null;
}

/* -------------------------------------------------------------------------- */
/* Grounding                                                                   */
/* -------------------------------------------------------------------------- */

export function GroundControls({
  vehicleId,
  grounded,
  unsafe,
  upcomingTrips,
}: {
  vehicleId: string;
  grounded: boolean;
  /** The car's own reading says unsafe — the reason field starts from it. */
  unsafe: string | null;
  upcomingTrips: number;
}) {
  const [groundState, ground, grounding] = useActionState(groundVehicleAction, initial);
  const [returnState, restore, restoring] = useActionState(returnToServiceAction, initial);
  const [open, setOpen] = useState(false);
  const reasonId = useId();

  // The page re-renders into the other state the moment an action succeeds,
  // so each state carries the confirmation of the action that led to it —
  // otherwise "the owner and two renters have been told" vanishes unread.
  if (grounded) {
    return (
      <form action={restore} className="space-y-3">
        <input type="hidden" name="vehicleId" value={vehicleId} />
        {groundState.ok ? <Outcome state={groundState} /> : null}
        <Button type="submit" variant="secondary" size="sm" disabled={restoring}>
          <RotateCcw size={14} aria-hidden />
          Return to service
        </Button>
        {!returnState.ok ? <Outcome state={returnState} /> : null}
      </form>
    );
  }

  if (!open) {
    return (
      <div className="space-y-3">
        {returnState.ok ? <Outcome state={returnState} /> : null}
        <Button type="button" variant="danger" size="sm" onClick={() => setOpen(true)}>
          <Ban size={14} aria-hidden />
          Ground this car
        </Button>
      </div>
    );
  }

  return (
    <form action={ground} className="space-y-3">
      <input type="hidden" name="vehicleId" value={vehicleId} />
      <div>
        <label htmlFor={reasonId} className="mb-2 block text-[12.5px] font-medium text-mist">
          Why — the owner reads this
        </label>
        <Textarea
          id={reasonId}
          name="reason"
          required
          minLength={12}
          defaultValue={unsafe ? `${unsafe}. Off the market until it is fixed and a fresh reading is recorded.` : ''}
          className="min-h-24 text-[13px]"
          aria-describedby={groundState.errors?.reason ? `${reasonId}-error` : undefined}
        />
        <FieldError id={`${reasonId}-error`} message={groundState.errors?.reason} />
      </div>
      <p className="text-[12px] leading-relaxed text-slate-dim">
        Nothing new can be booked. A trip in progress carries on.
        {upcomingTrips > 0
          ? ` ${upcomingTrips} renter${upcomingTrips === 1 ? ' with an upcoming trip is' : 's with upcoming trips are'} told straight away.`
          : ''}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="danger" size="sm" disabled={grounding}>
          Ground it
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
      <Outcome state={groundState} />
    </form>
  );
}

/* -------------------------------------------------------------------------- */
/* Damage register                                                             */
/* -------------------------------------------------------------------------- */

const NEXT_STEPS: Record<DamageStatus, { status: DamageStatus; label: string }[]> = {
  OPEN: [
    { status: 'UNDER_CLAIM', label: 'Open a claim' },
    { status: 'REPAIRED', label: 'Repaired' },
    { status: 'ACCEPTED_WEAR', label: 'Accept as wear' },
  ],
  UNDER_CLAIM: [
    { status: 'REPAIRED', label: 'Repaired' },
    { status: 'ACCEPTED_WEAR', label: 'Accept as wear' },
  ],
  ACCEPTED_WEAR: [
    { status: 'REPAIRED', label: 'Repaired' },
    { status: 'OPEN', label: 'Reopen' },
  ],
  REPAIRED: [],
};

export function DamageStatusControls({
  damageId,
  status,
  claimable,
  currency,
}: {
  damageId: string;
  status: DamageStatus;
  /** Attributed to a trip, so there is a booking to claim against. */
  claimable: boolean;
  currency: string;
}) {
  const [state, action, pending] = useActionState(updateDamageStatusAction, initial);
  const [repairing, setRepairing] = useState(false);
  const costId = useId();
  const steps = NEXT_STEPS[status].filter((step) => step.status !== 'UNDER_CLAIM' || claimable);

  if (steps.length === 0) return null;

  if (repairing) {
    return (
      <form action={action} className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="damageId" value={damageId} />
        <input type="hidden" name="status" value="REPAIRED" />
        <div>
          <label htmlFor={costId} className="mb-1 block text-[11.5px] text-slate-dim">
            Repair cost ({currency})
          </label>
          <Input id={costId} name="repairCost" type="number" min={0} step="0.01" inputMode="decimal" className="h-8 w-28 text-[12.5px]" />
        </div>
        <Button type="submit" size="xs" variant="secondary" disabled={pending}>
          <Check size={13} aria-hidden /> Save
        </Button>
        <Button type="button" size="xs" variant="ghost" onClick={() => setRepairing(false)}>
          Cancel
        </Button>
        <div className="w-full">
          <Outcome state={state} />
        </div>
      </form>
    );
  }

  return (
    <form action={action} className="flex flex-wrap items-center gap-1.5">
      <input type="hidden" name="damageId" value={damageId} />
      {steps.map((step) =>
        step.status === 'REPAIRED' ? (
          <Button key={step.status} type="button" size="xs" variant="ghost" onClick={() => setRepairing(true)}>
            {step.label}
          </Button>
        ) : (
          <Button
            key={step.status}
            type="submit"
            name="status"
            value={step.status}
            size="xs"
            variant={step.status === 'UNDER_CLAIM' ? 'secondary' : 'ghost'}
            disabled={pending}
          >
            {step.label}
          </Button>
        ),
      )}
      <div className="w-full">
        <Outcome state={state} />
      </div>
    </form>
  );
}

/** Nearest part to a point on the plan — a good first guess, never forced. */
function nearestPart(x: number, z: number): VehiclePart {
  let best: VehiclePart = 'HOOD';
  let distance = Infinity;
  for (const part of VEHICLE_PARTS) {
    if (part === 'INTERIOR' || part === 'ROOF') continue;
    const anchor = PART_PLAN_POSITION[part];
    const d = Math.hypot(anchor.x - x, anchor.z - z);
    if (d < distance) {
      distance = d;
      best = part;
    }
  }
  return best;
}

export function LogDamageForm({ vehicleId, onTrip }: { vehicleId: string; onTrip: boolean }) {
  const [state, action, pending] = useActionState(logDamageAction, initial);
  const [point, setPoint] = useState<{ x: number; z: number } | null>(null);
  const [part, setPart] = useState<VehiclePart>('DRIVER_SIDE');
  const formRef = useRef<HTMLFormElement>(null);
  const ids = { part: useId(), kind: useId(), severity: useId(), size: useId(), description: useId() };

  useEffect(() => {
    if (state.ok) {
      formRef.current?.reset();
      setPoint(null);
    }
  }, [state]);

  const place = (event: React.MouseEvent<SVGSVGElement>) => {
    const svg = event.currentTarget;
    const matrix = svg.getScreenCTM();
    if (!matrix) return;
    const local = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    const next = svgToPlan(local.x, local.y);
    setPoint(next);
    setPart(nearestPart(next.x, next.z));
  };

  return (
    <form ref={formRef} action={action} className="grid gap-5 sm:grid-cols-[180px_minmax(0,1fr)]">
      <input type="hidden" name="vehicleId" value={vehicleId} />
      <input type="hidden" name="planX" value={point?.x ?? ''} />
      <input type="hidden" name="planZ" value={point?.z ?? ''} />

      <div>
        <CarPlan
          title="Tap where the damage is"
          onClick={place}
          className="mx-auto max-w-[180px] cursor-crosshair"
        >
          {point ? <PlanPin x={point.x} z={point.z} number={0} fill="var(--color-amber-500)" resolved={false} /> : null}
        </CarPlan>
        <p className="mt-2 text-center text-[11.5px] text-slate-dim">
          {point ? 'Placed. Tap again to move it.' : 'Tap the plan to place it.'}
        </p>
      </div>

      <div className="grid content-start gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor={ids.part} className="mb-2 block text-[12.5px] font-medium text-mist">Part</label>
          <Select id={ids.part} name="part" value={part} onChange={(event) => setPart(event.target.value as VehiclePart)}>
            {VEHICLE_PARTS.map((value) => (
              <option key={value} value={value}>{PART_LABELS[value]}</option>
            ))}
          </Select>
        </div>
        <div>
          <label htmlFor={ids.kind} className="mb-2 block text-[12.5px] font-medium text-mist">Kind</label>
          <Select id={ids.kind} name="kind" defaultValue="SCRATCH">
            {DAMAGE_KINDS.map((value) => (
              <option key={value} value={value}>{DAMAGE_KIND_LABELS[value]}</option>
            ))}
          </Select>
        </div>
        <div>
          <label htmlFor={ids.severity} className="mb-2 block text-[12.5px] font-medium text-mist">Severity</label>
          <Select id={ids.severity} name="severity" defaultValue="COSMETIC">
            {DAMAGE_SEVERITIES.map((value) => (
              <option key={value} value={value}>{SHORT_SEVERITY[value]}</option>
            ))}
          </Select>
        </div>
        <div>
          <label htmlFor={ids.size} className="mb-2 block text-[12.5px] font-medium text-mist">Size, cm</label>
          <Input id={ids.size} name="sizeCm" type="number" min={0.1} step="0.1" inputMode="decimal" placeholder="Optional" />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor={ids.description} className="mb-2 block text-[12.5px] font-medium text-mist">What it is</label>
          <Input
            id={ids.description}
            name="description"
            required
            minLength={4}
            placeholder="e.g. Dent above the rear wheel arch"
            aria-describedby={state.errors?.description ? `${ids.description}-error` : undefined}
          />
          <FieldError id={`${ids.description}-error`} message={state.errors?.description} />
        </div>
        {onTrip ? (
          <label className="flex items-start gap-2.5 text-[12.5px] text-mist sm:col-span-2">
            <input type="checkbox" name="attributeToTrip" className="mt-0.5 accent-[var(--color-amber-500)]" />
            Happened on the trip in progress — attribute it to that booking
          </label>
        ) : null}
        <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
          <Button type="submit" size="sm" disabled={pending}>
            <ClipboardPlus size={14} aria-hidden />
            Add to register
          </Button>
          <Outcome state={state} />
        </div>
      </div>
    </form>
  );
}

/* -------------------------------------------------------------------------- */
/* Service                                                                     */
/* -------------------------------------------------------------------------- */

const SERVICE_LABELS: Record<ServiceKind, string> = {
  SERVICE: 'Scheduled service',
  TYRES: 'Tyres',
  BRAKES: 'Brakes',
  BATTERY: 'Battery',
  REPAIR: 'Repair',
  INSPECTION: 'Passed inspection',
};

export function LogServiceForm({
  vehicleId,
  odometerKm,
  today,
  currency,
  inspectionName,
  hasFaults,
}: {
  vehicleId: string;
  odometerKm: number;
  /** yyyy-mm-dd in the car's market. */
  today: string;
  currency: string;
  inspectionName: string;
  hasFaults: boolean;
}) {
  const [state, action, pending] = useActionState(logServiceAction, initial);
  const [kind, setKind] = useState<ServiceKind>('SERVICE');
  const formRef = useRef<HTMLFormElement>(null);
  const id = useId();
  const field = (name: string) => `${id}-${name}`;

  useEffect(() => {
    if (state.ok) formRef.current?.reset();
  }, [state]);

  const showTyres = kind === 'TYRES' || kind === 'SERVICE' || kind === 'INSPECTION';
  const showBrakes = kind === 'BRAKES' || kind === 'SERVICE' || kind === 'INSPECTION';
  const label = 'mb-2 block text-[12.5px] font-medium text-mist';

  return (
    <form ref={formRef} action={action} className="space-y-5">
      <input type="hidden" name="vehicleId" value={vehicleId} />
      <div className="grid gap-4 sm:grid-cols-3">
        <div>
          <label htmlFor={field('kind')} className={label}>Work</label>
          <Select id={field('kind')} name="kind" value={kind} onChange={(event) => setKind(event.target.value as ServiceKind)}>
            {SERVICE_KINDS.map((value) => (
              <option key={value} value={value}>
                {value === 'INSPECTION' ? `Passed ${inspectionName}` : SERVICE_LABELS[value]}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <label htmlFor={field('date')} className={label}>Date</label>
          <Input id={field('date')} name="performedAt" type="date" defaultValue={today} max={today} required />
          <FieldError id={field('date-error')} message={state.errors?.performedAt} />
        </div>
        <div>
          <label htmlFor={field('odo')} className={label}>Odometer, km</label>
          <Input id={field('odo')} name="odometerKm" type="number" min={0} step={1} inputMode="numeric" defaultValue={odometerKm} required />
          <FieldError id={field('odo-error')} message={state.errors?.odometerKm} />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor={field('description')} className={label}>What was done</label>
          <Input id={field('description')} name="description" required minLength={4} placeholder="e.g. Rear pads and discs replaced" />
          <FieldError id={field('description-error')} message={state.errors?.description} />
        </div>
        <div>
          <label htmlFor={field('cost')} className={label}>Cost, {currency}</label>
          <Input id={field('cost')} name="cost" type="number" min={0} step="0.01" inputMode="decimal" placeholder="Optional" />
        </div>
        <div className="sm:col-span-3">
          <label htmlFor={field('workshop')} className={label}>Workshop</label>
          <Input id={field('workshop')} name="workshop" placeholder="Optional" />
        </div>
      </div>

      {showTyres || showBrakes || kind === 'BATTERY' ? (
        <fieldset className="border-t border-[var(--hairline)] pt-4">
          <legend className="pr-2 text-[12.5px] font-medium text-chalk">Readings taken at this visit</legend>
          <p className="mt-1 text-[12px] text-slate-dim">Leave blank anything not measured — the last reading carries forward.</p>
          <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
            {showTyres ? (
              <>
                {(
                  [
                    ['tyreFrontLeftMm', 'Front left'],
                    ['tyreFrontRightMm', 'Front right'],
                    ['tyreRearLeftMm', 'Rear left'],
                    ['tyreRearRightMm', 'Rear right'],
                  ] as const
                ).map(([name, text]) => (
                  <div key={name}>
                    <label htmlFor={field(name)} className={label}>{text}, mm</label>
                    <Input id={field(name)} name={name} type="number" min={0} max={20} step="0.1" inputMode="decimal" />
                  </div>
                ))}
                <div className="col-span-2">
                  <label htmlFor={field('season')} className={label}>Tyres fitted</label>
                  <Select id={field('season')} name="tyreSeason" defaultValue="">
                    <option value="">Unchanged</option>
                    {TYRE_SEASONS.map((value) => (
                      <option key={value} value={value}>
                        {value === 'ALL_SEASON' ? 'All-season' : value === 'WINTER' ? 'Winter' : 'Summer'}
                      </option>
                    ))}
                  </Select>
                </div>
              </>
            ) : null}
            {showBrakes ? (
              <>
                <div>
                  <label htmlFor={field('bf')} className={label}>Front pads, %</label>
                  <Input id={field('bf')} name="brakeFrontPct" type="number" min={0} max={100} step={1} inputMode="numeric" />
                </div>
                <div>
                  <label htmlFor={field('br')} className={label}>Rear pads, %</label>
                  <Input id={field('br')} name="brakeRearPct" type="number" min={0} max={100} step={1} inputMode="numeric" />
                </div>
              </>
            ) : null}
            {kind === 'BATTERY' || kind === 'SERVICE' ? (
              <div>
                <label htmlFor={field('volts')} className={label}>12 V at rest</label>
                <Input id={field('volts')} name="batteryVolts" type="number" min={0} max={20} step="0.01" inputMode="decimal" />
              </div>
            ) : null}
          </div>
        </fieldset>
      ) : null}

      {hasFaults ? (
        <label className="flex items-start gap-2.5 text-[12.5px] text-mist">
          <input type="checkbox" name="clearFaults" className="mt-0.5 accent-[var(--color-amber-500)]" />
          The workshop fixed the reported fault codes — clear them
        </label>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" disabled={pending}>
          <Wrench size={14} aria-hidden />
          Record the work
        </Button>
        <Outcome state={state} />
      </div>
    </form>
  );
}
