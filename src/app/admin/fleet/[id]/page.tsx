import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft, ChevronDown, Mail, Phone } from 'lucide-react';
import { AdminShell } from '@/components/admin/AdminShell';
import { CarPlan, PlanPin } from '@/components/admin/CarPlan';
import { FleetMap } from '@/components/admin/FleetMap';
import { DamageStatusControls, GroundControls, LogDamageForm, LogServiceForm } from '@/components/admin/FleetForms';
import { toMapCars } from '@/components/admin/map-data';
import {
  DamageStatusBadge,
  DeviceMark,
  HealthBadge,
  Meter,
  PRIORITY_TONE,
  SEVERITY_FILL,
  SeverityMark,
} from '@/components/admin/marks';
import { fmtDate, fmtDateTime, fmtDuration, fmtHours, fmtKm, fmtMoney, fmtPct, MARKET_NAME, MARKET_ZONE } from '@/components/admin/format';
import { loadFleetCar, type FleetCarDetail } from '@/lib/server/fleet';
import { DAMAGE_KIND_LABELS, DAMAGE_SOURCE_LABELS, isOpenDamage } from '@/lib/domain/fleet/damage';
import { INSPECTION_NAME, MECHANICAL_LIMITS } from '@/lib/domain/fleet/mechanical';
import { formatAge, SPEED_ALERT_KPH } from '@/lib/domain/fleet/telemetry';
import { TRIP_USAGE_LABELS } from '@/lib/domain/fleet/usage';
import { PART_LABELS } from '@/lib/domain/inspection';
import { Badge } from '@/components/ui';
import { cn } from '@/lib/cn';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const car = await loadFleetCar(id);
  return { title: car ? `${car.make} ${car.model} · ${car.plate}` : 'Car not found' };
}

export default async function AdminCarPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const now = new Date();
  const car = await loadFleetCar(id, now);
  if (!car) notFound();

  const critical = car.alerts.filter((alert) => alert.priority === 'CRITICAL').length;
  const unsafe = car.mechanical.findings.find((finding) => finding.level === 'UNSAFE');
  const today = now.toLocaleDateString('en-CA', { timeZone: MARKET_ZONE[car.country] });

  return (
    <AdminShell active="fleet" criticalAlerts={critical || undefined}>
      <Link href="/admin/fleet" className="inline-flex items-center gap-1.5 text-[13px] text-mist hover:text-chalk">
        <ArrowLeft size={14} aria-hidden /> Fleet
      </Link>

      <header className="mt-4 flex flex-wrap items-start justify-between gap-x-10 gap-y-4">
        <div className="min-w-0">
          <h1 className="display text-[clamp(1.5rem,3vw,2rem)] text-chalk">
            {car.make} {car.model}
            {car.variant ? <span className="text-mist"> {car.variant}</span> : null}
          </h1>
          <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-mist">
            <span>{car.year}</span>
            <span aria-hidden className="text-slate-dim">·</span>
            <span>{car.colour}</span>
            <span aria-hidden className="text-slate-dim">·</span>
            <span className="numeric text-chalk">{car.plate}</span>
            {car.vin ? (
              <>
                <span aria-hidden className="text-slate-dim">·</span>
                <span className="numeric text-slate-dim">VIN {car.vin}</span>
              </>
            ) : null}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <HealthBadge status={car.mechanical.status} grounded={Boolean(car.grounded)} />
            <Badge tone={car.country === 'DE' ? 'steel' : 'cedar'}>
              {car.city}, {MARKET_NAME[car.country]}
            </Badge>
            {car.onTrip ? <Badge tone="neutral">On a trip</Badge> : null}
            <DeviceMark state={car.device} className="ml-1" />
          </div>
        </div>
      </header>

      {car.grounded ? (
        <div className="surface mt-6 rounded-lg p-5">
          <p className="text-[13.5px] font-medium text-chalk">
            Grounded{car.grounded.at ? ` since ${fmtDate(car.grounded.at, car.country)}` : ''}
            {car.suspendedBy ? <span className="font-normal text-mist"> by {car.suspendedBy}</span> : null}
          </p>
          <p className="mt-1.5 max-w-[68ch] text-[13px] leading-relaxed text-mist">{car.grounded.reason}</p>
        </div>
      ) : null}

      {car.alerts.length > 0 ? (
        <section aria-labelledby="car-alerts" className="mt-6">
          <h2 id="car-alerts" className="sr-only">Alerts for this car</h2>
          <ul className="divide-y divide-[var(--hairline)] border-y border-[var(--hairline)]">
            {car.alerts.map((alert) => (
              <li key={alert.id} className="grid grid-cols-[12px_minmax(0,1fr)] gap-x-3 py-3">
                <span
                  className={cn(
                    'mt-1.5 h-2 w-2 rounded-full',
                    PRIORITY_TONE[alert.priority] === 'danger' ? 'bg-danger' : PRIORITY_TONE[alert.priority] === 'warn' ? 'bg-warn' : 'bg-slate-dim',
                  )}
                  aria-label={alert.priority === 'CRITICAL' ? 'Act now' : alert.priority === 'HIGH' ? 'Today' : 'This week'}
                />
                <div>
                  <p className="text-[13.5px] font-medium text-chalk">{alert.title}</p>
                  <p className="mt-0.5 max-w-[72ch] text-[12.5px] leading-relaxed text-slate-dim">{alert.detail}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <div className="mt-10 grid gap-x-10 gap-y-12 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="min-w-0 space-y-14">
          <WhereSection car={car} now={now} />
          <UsageSection car={car} />
          <BodyworkSection car={car} />
          <MechanicalSection car={car} now={now} today={today} />
          <TripsSection car={car} />
        </div>

        {/* On a phone the actions and phone numbers come first — grounding a car
            or calling a renter is what someone does from a phone, and it should
            not sit five screens below the map. */}
        <aside className="order-first space-y-8 lg:sticky lg:top-24 lg:order-none lg:self-start" aria-label="Actions and contacts">
          <div>
            <h2 className="text-[13px] font-semibold text-chalk">Market status</h2>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-slate-dim">
              {car.grounded
                ? 'Off the market. It cannot be returned while its own reading still says unsafe.'
                : car.listed
                  ? 'Listed and bookable.'
                  : 'Paused by the owner.'}
            </p>
            <div className="mt-3">
              <GroundControls
                // Remounts when the car's condition changes, so a refusal given
                // while it was unsafe does not linger after the repair is recorded.
                key={car.mechanical.status}
                vehicleId={car.id}
                grounded={Boolean(car.grounded)}
                unsafe={unsafe ? unsafe.title : null}
                upcomingTrips={car.upcomingTrips.length}
              />
            </div>
          </div>

          <div className="border-t border-[var(--hairline)] pt-6">
            <h2 className="text-[13px] font-semibold text-chalk">Owner</h2>
            <p className="mt-2 text-[13.5px] text-chalk">
              {car.owner.name}
              {car.owner.business ? <span className="text-slate-dim"> · business</span> : null}
            </p>
            <ul className="mt-2 space-y-1.5 text-[12.5px]">
              <li>
                <a href={`mailto:${car.owner.email}`} className="inline-flex items-center gap-2 text-mist hover:text-chalk">
                  <Mail size={13} aria-hidden /> {car.owner.email}
                </a>
              </li>
              {car.owner.phone ? (
                <li>
                  <a href={`tel:${car.owner.phone}`} className="numeric inline-flex items-center gap-2 text-mist hover:text-chalk">
                    <Phone size={13} aria-hidden /> {car.owner.phone}
                  </a>
                </li>
              ) : null}
            </ul>
          </div>

          {car.trip ? (
            <div className="border-t border-[var(--hairline)] pt-6">
              <h2 className="text-[13px] font-semibold text-chalk">Renter on this trip</h2>
              <p className="mt-2 text-[13.5px] text-chalk">{car.trip.renterName}</p>
              <ul className="mt-2 space-y-1.5 text-[12.5px]">
                <li>
                  <a href={`mailto:${car.trip.renterEmail}`} className="inline-flex items-center gap-2 text-mist hover:text-chalk">
                    <Mail size={13} aria-hidden /> {car.trip.renterEmail}
                  </a>
                </li>
                {car.trip.renterPhone ? (
                  <li>
                    <a href={`tel:${car.trip.renterPhone}`} className="numeric inline-flex items-center gap-2 text-mist hover:text-chalk">
                      <Phone size={13} aria-hidden /> {car.trip.renterPhone}
                    </a>
                  </li>
                ) : null}
              </ul>
            </div>
          ) : null}

          {car.upcomingTrips.length > 0 ? (
            <div className="border-t border-[var(--hairline)] pt-6">
              <h2 className="text-[13px] font-semibold text-chalk">Coming up</h2>
              <ul className="mt-2 space-y-2">
                {car.upcomingTrips.map((trip) => (
                  <li key={trip.id} className="text-[12.5px]">
                    <span className="numeric text-chalk">{trip.reference}</span>
                    <span className="block text-mist">
                      {trip.renterName} · {fmtDateTime(trip.startAt, car.country)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </aside>
      </div>
    </AdminShell>
  );
}

/* -------------------------------------------------------------------------- */

function SectionTitle({ id, title, children }: { id: string; title: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 border-b border-[var(--hairline-strong)] pb-3">
      <h2 id={id} className="display display-tight text-[19px] text-chalk">
        {title}
      </h2>
      {children}
    </div>
  );
}

function Facts({ rows }: { rows: { label: string; value: React.ReactNode; hint?: string }[] }) {
  return (
    <dl className="grid gap-x-8 sm:grid-cols-2">
      {rows.map((row) => (
        <div key={row.label} className="flex items-baseline justify-between gap-4 border-b border-[var(--hairline)] py-2.5">
          <dt className="text-[12.5px] text-slate-dim">{row.label}</dt>
          <dd className="text-right text-[13px] text-chalk">
            {row.value}
            {row.hint ? <span className="block text-[11.5px] text-slate-dim">{row.hint}</span> : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Disclosure({ summary, children }: { summary: string; children: React.ReactNode }) {
  return (
    <details className="group mt-6 border-t border-[var(--hairline)] pt-4">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-[13px] font-medium text-amber-400 hover:text-amber-500 [&::-webkit-details-marker]:hidden">
        <ChevronDown size={14} className="transition-transform group-open:rotate-180" aria-hidden />
        {summary}
      </summary>
      <div className="mt-5">{children}</div>
    </details>
  );
}

/* ---- Where it is --------------------------------------------------------- */

function WhereSection({ car, now }: { car: FleetCarDetail; now: Date }) {
  const mapCars = toMapCars([car]);
  return (
    <section aria-labelledby="where">
      <SectionTitle id="where" title="Where it is">
        <span className="text-[12px] text-slate-dim">
          {car.position.precision === 'EXACT' ? 'Exact position' : car.position.precision === 'AREA' ? 'Approximate' : 'No position'}
        </span>
      </SectionTitle>
      <div className="mt-5">
        {mapCars.length > 0 ? (
          <FleetMap
            cars={mapCars}
            initialMarket={car.country}
            showMarkets={false}
            focusId={car.id}
            linkToFile={false}
            className="[&_.fleet-map]:h-[340px]"
          />
        ) : (
          <p className="inset-note p-4 text-[13px] text-mist">
            {car.device === 'NO_DEVICE'
              ? 'No telematics unit is fitted, so there is no position to show.'
              : 'The unit has not reported a position yet.'}
          </p>
        )}
        <p className="mt-2.5 text-[12px] text-slate-dim">{car.position.reason}</p>
      </div>
      <div className="mt-5">
        <Facts
          rows={[
            {
              label: 'Last report',
              value: car.lastPingAt ? <span className="numeric">{formatAge(car.lastPingAt, now)} ago</span> : 'Never',
              hint: car.lastPingAt ? fmtDateTime(car.lastPingAt, car.country) : undefined,
            },
            {
              label: 'Moving',
              value: car.ignitionOn ? (
                <span className="numeric">{car.lastSpeedKph ?? 0} km/h</span>
              ) : (
                'Parked, ignition off'
              ),
            },
            {
              label: car.fuelType === 'ELECTRIC' ? 'Charge' : 'Fuel',
              value: car.fuelLevel !== null ? <span className="numeric">{fmtPct(car.fuelLevel)}</span> : '—',
            },
            { label: 'Odometer', value: <span className="numeric">{fmtKm(car.odometerKm)}</span> },
            { label: 'Unit', value: <span className="numeric">{car.telematicsId ?? 'None fitted'}</span> },
            {
              label: 'Tracking',
              value: car.telematicsId ? 'Always on' : 'Not possible',
              hint: car.telematicsId ? 'Between trips too · history kept 90 days' : 'No unit fitted',
            },
          ]}
        />
      </div>
    </section>
  );
}

/* ---- Usage ----------------------------------------------------------------- */

function UsageSection({ car }: { car: FleetCarDetail }) {
  const trip = car.trip;
  const usage = trip?.usage;
  return (
    <section aria-labelledby="usage">
      <SectionTitle id="usage" title="Usage and limits" />

      {trip && usage ? (
        <div className="mt-5">
          <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
            <p className="text-[13.5px] text-chalk">
              Trip <span className="numeric">{trip.reference}</span>{' '}
              <span className={cn(usage.state === 'ON_TRACK' ? 'text-success' : usage.state === 'TRENDING_OVER' ? 'text-warn' : 'text-danger')}>
                · {TRIP_USAGE_LABELS[usage.state]}
              </span>
            </p>
            <p className="text-[12.5px] text-slate-dim">
              {fmtDateTime(trip.startAt, car.country)} → {fmtDateTime(trip.endAt, car.country)}
            </p>
          </div>

          <div className="mt-5 grid gap-6 sm:grid-cols-2">
            <div>
              <p className="flex items-baseline justify-between text-[12.5px]">
                <span className="text-mist">Time</span>
                <span className="numeric text-chalk">
                  {usage.overdueMinutes > 0 ? `${fmtDuration(usage.overdueMinutes)} overdue` : `${fmtHours(usage.remainingHours)} left`}
                </span>
              </p>
              <Meter
                className="mt-2"
                value={usage.overdueMinutes > 0 ? 1 : usage.timeProgress}
                tone={usage.overdueMinutes > 0 ? 'danger' : 'neutral'}
                label="Share of the booked time used"
              />
              <p className="numeric mt-1.5 text-[11.5px] text-slate-dim">
                {fmtHours(usage.elapsedHours)} of {fmtHours(usage.bookedHours)}
              </p>
            </div>
            <div>
              <p className="flex items-baseline justify-between text-[12.5px]">
                <span className="text-mist">Distance</span>
                <span className="numeric text-chalk">
                  {usage.kmDriven !== null ? fmtKm(usage.kmDriven) : '—'}
                  {usage.kmAllowance !== null ? <span className="text-slate-dim"> of {fmtKm(usage.kmAllowance)}</span> : <span className="text-slate-dim"> · unlimited</span>}
                </span>
              </p>
              {usage.kmAllowance !== null ? (
                <Meter
                  className="mt-2"
                  value={usage.kmProgress ?? 0}
                  marker={usage.projectedKm !== null ? usage.projectedKm / usage.kmAllowance : null}
                  tone={usage.state === 'OVER_ALLOWANCE' ? 'danger' : usage.state === 'TRENDING_OVER' ? 'warn' : 'neutral'}
                  label="Share of the distance allowance used"
                />
              ) : null}
              <p className="numeric mt-1.5 text-[11.5px] text-slate-dim">
                {usage.projectedKm !== null && usage.kmAllowance !== null
                  ? `At this pace, about ${fmtKm(usage.projectedKm)} by the end (the tick)`
                  : 'Too early in the trip to project'}
              </p>
            </div>
          </div>

          <div className="mt-6">
            <Facts
              rows={[
                { label: 'Top speed', value: <span className="numeric">{trip.trace.maxSpeedKph} km/h</span>, hint: `Alerts above ${SPEED_ALERT_KPH[car.country]} km/h` },
                { label: 'Stretches over the line', value: <span className="numeric">{trip.trace.speeding.length}</span> },
                { label: 'Traced distance', value: <span className="numeric">{fmtKm(trip.trace.gpsDistanceKm)}</span>, hint: 'Along reported positions; the odometer is the figure billed' },
                {
                  label: 'Cross-border permit',
                  value: trip.crossBorderPermitted ? 'Yes' : 'No',
                  hint: trip.crossBorderPermitted ? undefined : `Geofenced to ${MARKET_NAME[car.country]}`,
                },
              ]}
            />
          </div>
        </div>
      ) : null}

      <div className={cn(trip ? 'mt-8' : 'mt-5', 'grid gap-6 sm:grid-cols-2')}>
        <LimitMeter
          title="Days lent out this month"
          used={car.month.dayLimit.used}
          limit={car.month.dayLimit.limit}
          state={car.month.dayLimit.state}
          unit="days"
          hint="Driven so far plus trips already confirmed"
        />
        <LimitMeter
          title="Distance this month"
          used={car.month.kmLimit.used}
          limit={car.month.kmLimit.limit}
          state={car.month.kmLimit.state}
          unit="km"
          hint="Driven so far"
        />
      </div>

      <div className="mt-6">
        <Facts
          rows={[
            { label: 'Out on trips, last 90 days', value: <span className="numeric">{fmtPct(car.quarter.utilisation)}</span>, hint: `${car.quarter.tripDays} days across ${car.quarter.tripCount} ${car.quarter.tripCount === 1 ? 'trip' : 'trips'}` },
            { label: 'Driven by renters, last 90 days', value: <span className="numeric">{fmtKm(car.quarter.km)}</span> },
            { label: 'Longest trip allowed', value: <span className="numeric">{car.limits.maxRentalDays} days</span> },
            { label: 'Distance included', value: <span className="numeric">{car.limits.includedKmPerDay} km a day</span> },
          ]}
        />
      </div>
    </section>
  );
}

function LimitMeter({
  title,
  used,
  limit,
  state,
  unit,
  hint,
}: {
  title: string;
  used: number;
  limit: number | null;
  state: string;
  unit: 'days' | 'km';
  hint: string;
}) {
  const format = (value: number) => (unit === 'km' ? fmtKm(value) : `${value} days`);
  return (
    <div>
      <p className="flex items-baseline justify-between gap-3 text-[12.5px]">
        <span className="text-mist">{title}</span>
        <span className="numeric text-chalk">
          {format(used)}
          {limit !== null ? <span className="text-slate-dim"> of {format(limit)}</span> : null}
        </span>
      </p>
      {limit !== null ? (
        <Meter
          className="mt-2"
          value={used / limit}
          tone={state === 'REACHED' ? 'danger' : state === 'NEAR' ? 'warn' : 'neutral'}
          label={`${title}, against the owner's cap`}
        />
      ) : null}
      <p className="mt-1.5 text-[11.5px] text-slate-dim">{limit !== null ? `Owner's cap · ${hint.toLowerCase()}` : `No cap set · ${hint.toLowerCase()}`}</p>
    </div>
  );
}

/* ---- Bodywork ---------------------------------------------------------------- */

function BodyworkSection({ car }: { car: FleetCarDetail }) {
  const entries = car.damageEntries;
  return (
    <section aria-labelledby="bodywork">
      <SectionTitle id="bodywork" title="Scratches and dents">
        <span className="text-[12px] text-slate-dim">
          <span className="numeric text-chalk">{car.damage.open + car.damage.underClaim}</span> open
          {car.damage.openEstimate > 0 ? (
            <>
              {' '}· ≈ <span className="numeric text-chalk">{fmtMoney(car.damage.openEstimate, car.currency)}</span> to put right
            </>
          ) : null}
        </span>
      </SectionTitle>

      <div className="mt-6 grid gap-8 sm:grid-cols-[170px_minmax(0,1fr)]">
        <div>
          <CarPlan title={`Damage plan of the ${car.make} ${car.model}`} className="mx-auto max-w-[170px]">
            {/* Resolved first so open damage is drawn on top. */}
            {entries
              .map((entry, index) => ({ entry, number: index + 1 }))
              .sort((a, b) => Number(isOpenDamage(a.entry.status)) - Number(isOpenDamage(b.entry.status)))
              .map(({ entry, number }) => (
                <PlanPin
                  key={entry.id}
                  x={entry.planX}
                  z={entry.planZ}
                  number={number}
                  fill={SEVERITY_FILL[entry.severity]}
                  resolved={!isOpenDamage(entry.status)}
                />
              ))}
          </CarPlan>
          <p className="mt-3 text-center text-[11.5px] leading-relaxed text-slate-dim">
            Solid: still open. Dashed: repaired or accepted as wear.
          </p>
        </div>

        {entries.length === 0 ? (
          <p className="text-[13px] text-slate-dim">
            Nothing on record. Every handover and return inspection files what it finds here.
          </p>
        ) : (
          <ol className="divide-y divide-[var(--hairline)] border-y border-[var(--hairline)]">
            {entries.map((entry, index) => (
              <li key={entry.id} className="grid grid-cols-[24px_minmax(0,1fr)] gap-x-3 py-4">
                <span className="numeric pt-0.5 text-[12px] font-semibold text-slate-dim">{index + 1}</span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
                    <p className="text-[13.5px] font-medium text-chalk">
                      {DAMAGE_KIND_LABELS[entry.kind]}, {PART_LABELS[entry.part].toLowerCase()}
                      {entry.sizeCm ? <span className="numeric font-normal text-slate-dim"> · {entry.sizeCm} cm</span> : null}
                    </p>
                    <DamageStatusBadge status={entry.status} />
                  </div>
                  <p className="mt-1 text-[12.5px] leading-relaxed text-mist">{entry.description}</p>
                  <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-slate-dim">
                    <SeverityMark severity={entry.severity} />
                    <span>{DAMAGE_SOURCE_LABELS[entry.source]}</span>
                    <span>{fmtDate(entry.reportedAt, car.country)}</span>
                    {entry.attribution === 'TRIP' ? (
                      <span className="text-warn">
                        From trip <span className="numeric">{entry.bookingReference ?? ''}</span>
                      </span>
                    ) : entry.attribution === 'PRE_EXISTING' ? (
                      <span>Pre-existing</span>
                    ) : (
                      <span>Not attributed</span>
                    )}
                    <span className="numeric">
                      {entry.repairCost !== null
                        ? `Repaired for ${fmtMoney(entry.repairCost, car.currency)}`
                        : `≈ ${fmtMoney(entry.estimatedCost, car.currency)}`}
                    </span>
                  </p>
                  {entry.resolutionNote ? (
                    <p className="mt-1.5 text-[12px] italic text-slate-dim">{entry.resolutionNote}</p>
                  ) : null}
                  <div className="mt-2.5">
                    <DamageStatusControls
                      damageId={entry.id}
                      status={entry.status}
                      claimable={entry.attribution === 'TRIP' && entry.bookingId !== null}
                      currency={car.currency}
                    />
                  </div>
                </div>
              </li>
            ))}
          </ol>
        )}
      </div>

      <Disclosure summary="Log new damage">
        <LogDamageForm vehicleId={car.id} onTrip={car.onTrip} />
      </Disclosure>
    </section>
  );
}

/* ---- Mechanical ---------------------------------------------------------------- */

function MechanicalSection({ car, now, today }: { car: FleetCarDetail; now: Date; today: string }) {
  const reading = car.reading;
  const findings = car.mechanical.findings;
  const inspectionName = INSPECTION_NAME[car.country];
  const service = car.mechanical.service;

  return (
    <section aria-labelledby="mechanical">
      <SectionTitle id="mechanical" title="Mechanical condition">
        <HealthBadge status={car.mechanical.status} />
      </SectionTitle>

      {findings.length > 0 ? (
        <ul className="mt-5 space-y-3">
          {findings.map((finding, index) => (
            <li key={`${finding.title}-${index}`} className="grid grid-cols-[12px_minmax(0,1fr)] gap-x-3">
              <span
                className={cn(
                  'mt-1.5 h-2 w-2 rounded-full',
                  finding.level === 'UNSAFE' ? 'bg-danger' : finding.level === 'ATTENTION' ? 'bg-warn' : 'bg-slate-dim',
                )}
                aria-label={finding.level === 'UNSAFE' ? 'Unsafe' : finding.level === 'ATTENTION' ? 'Needs attention' : 'Advisory'}
              />
              <div>
                <p className="text-[13.5px] text-chalk">{finding.title}</p>
                <p className="mt-0.5 text-[12.5px] leading-relaxed text-slate-dim">{finding.detail}</p>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-5 text-[13px] text-mist">Nothing outstanding. Every reading is inside its limits.</p>
      )}

      <div className="mt-8 grid gap-8 sm:grid-cols-[230px_minmax(0,1fr)]">
        <div>
          <CarPlan
            title="Tyre tread depth at each wheel"
            tyres={car.mechanical.tyres}
            className="mx-auto max-w-[230px]"
          />
          <p className="mt-2 text-center text-[11.5px] text-slate-dim">
            Legal minimum {MECHANICAL_LIMITS.tyreLegalMinMm} mm
            {reading?.tyreSeason ? ` · ${reading.tyreSeason === 'ALL_SEASON' ? 'all-season' : reading.tyreSeason.toLowerCase()} set` : ''}
          </p>
        </div>

        <div className="min-w-0">
          <Facts
            rows={[
              { label: 'Brake pads, front', value: reading?.brakeFrontPct != null ? <span className="numeric">{reading.brakeFrontPct}%</span> : '—' },
              { label: 'Brake pads, rear', value: reading?.brakeRearPct != null ? <span className="numeric">{reading.brakeRearPct}%</span> : '—' },
              ...(car.fuelType === 'ELECTRIC'
                ? []
                : [{ label: 'Oil life', value: reading?.oilLifePct != null ? <span className="numeric">{reading.oilLifePct}%</span> : '—' }]),
              { label: '12 V battery at rest', value: reading?.batteryVolts != null ? <span className="numeric">{reading.batteryVolts.toFixed(2)} V</span> : '—' },
              ...(reading?.batteryHealthPct != null
                ? [{ label: 'Traction battery health', value: <span className="numeric">{reading.batteryHealthPct}%</span> }]
                : []),
              { label: 'Coolant', value: reading ? (reading.coolantOk ? 'OK' : 'Low') : '—' },
              { label: 'Lights', value: reading ? (reading.lightsOk ? 'All working' : 'Failure reported') : '—' },
              {
                label: 'Last reading',
                value: reading ? <span className="numeric">{formatAge(reading.recordedAt, now)} ago</span> : 'None',
                hint: reading ? `${reading.source.toLowerCase()} · ${fmtKm(reading.odometerKm)}` : undefined,
              },
            ]}
          />

          {reading && reading.faultCodes.length > 0 ? (
            <div className="mt-6">
              <h3 className="text-[13px] font-semibold text-chalk">Fault codes</h3>
              <ul className="mt-2 space-y-1.5">
                {reading.faultCodes.map((fault) => (
                  <li key={fault.code} className="flex flex-wrap items-baseline gap-x-3 text-[12.5px]">
                    <span className={cn('numeric font-semibold', fault.severity === 'CRITICAL' ? 'text-danger' : fault.severity === 'WARNING' ? 'text-warn' : 'text-mist')}>
                      {fault.code}
                    </span>
                    <span className="text-mist">{fault.description}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      </div>

      <div className="mt-8 grid gap-6 sm:grid-cols-2">
        <div>
          <p className="flex items-baseline justify-between gap-3 text-[12.5px]">
            <span className="text-mist">Service interval</span>
            <span className="numeric text-chalk">{service.overdue ? 'Overdue' : `${fmtPct(Math.min(1, service.progress))} used`}</span>
          </p>
          <Meter className="mt-2" value={service.progress} tone={service.overdue ? 'warn' : 'neutral'} label="Share of the service interval used" />
          <p className="numeric mt-1.5 text-[11.5px] text-slate-dim">
            Due at {fmtKm(service.dueKm)} or {fmtDate(service.dueDate, car.country)}, whichever comes first
          </p>
        </div>
        <div>
          <p className="flex items-baseline justify-between gap-3 text-[12.5px]">
            <span className="text-mist">{inspectionName}</span>
            <span className={cn('numeric', car.mechanical.inspectionDaysRemaining !== null && car.mechanical.inspectionDaysRemaining < 0 ? 'text-danger' : 'text-chalk')}>
              {car.inspectionExpiresAt ? `Valid to ${fmtDate(car.inspectionExpiresAt, car.country)}` : 'None on file'}
            </span>
          </p>
          <p className="mt-2 text-[11.5px] text-slate-dim">
            {car.mechanical.inspectionDaysRemaining === null
              ? 'A car cannot stay listed without one.'
              : car.mechanical.inspectionDaysRemaining < 0
                ? `Expired ${-car.mechanical.inspectionDaysRemaining} days ago.`
                : `${car.mechanical.inspectionDaysRemaining} days left.`}
          </p>
        </div>
      </div>

      {car.readings.length > 1 ? (
        <div className="mt-8">
          <h3 className="text-[13px] font-semibold text-chalk">How it has been wearing</h3>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[520px] text-left text-[12.5px]">
              <thead>
                <tr className="record border-b border-[var(--hairline)] text-[11px] text-slate-dim">
                  <th scope="col" className="pb-2 pr-4 font-medium">Read</th>
                  <th scope="col" className="pb-2 pr-4 font-medium">Odometer</th>
                  <th scope="col" className="pb-2 pr-4 font-medium">Thinnest tyre</th>
                  <th scope="col" className="pb-2 pr-4 font-medium">Front pads</th>
                  <th scope="col" className="pb-2 font-medium">Faults</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--hairline)]">
                {car.readings.map((entry) => {
                  const treads = [entry.tyreFrontLeftMm, entry.tyreFrontRightMm, entry.tyreRearLeftMm, entry.tyreRearRightMm].filter(
                    (value): value is number => value !== null,
                  );
                  return (
                    <tr key={entry.recordedAt.toISOString()}>
                      <td className="py-2 pr-4 text-mist">
                        {fmtDate(entry.recordedAt, car.country)} <span className="text-slate-dim">· {entry.source.toLowerCase()}</span>
                      </td>
                      <td className="numeric py-2 pr-4 text-mist">{fmtKm(entry.odometerKm)}</td>
                      <td className="numeric py-2 pr-4 text-chalk">{treads.length ? `${Math.min(...treads).toFixed(1)} mm` : '—'}</td>
                      <td className="numeric py-2 pr-4 text-chalk">{entry.brakeFrontPct !== null ? `${entry.brakeFrontPct}%` : '—'}</td>
                      <td className="numeric py-2 text-mist">{entry.faultCodes.length || '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      <div className="mt-8">
        <h3 className="text-[13px] font-semibold text-chalk">Work done</h3>
        {car.services.length === 0 ? (
          <p className="mt-2 text-[12.5px] text-slate-dim">No work on record.</p>
        ) : (
          <ol className="mt-3 divide-y divide-[var(--hairline)] border-y border-[var(--hairline)]">
            {car.services.map((service) => (
              <li key={service.id} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 py-3">
                <div className="min-w-0">
                  <p className="text-[13px] text-chalk">{service.description}</p>
                  <p className="mt-0.5 text-[11.5px] text-slate-dim">
                    {fmtDate(service.performedAt, car.country)} · <span className="numeric">{fmtKm(service.odometerKm)}</span>
                    {service.workshop ? ` · ${service.workshop}` : ''}
                  </p>
                </div>
                <span className="numeric text-[12.5px] text-mist">{service.cost > 0 ? fmtMoney(service.cost, car.currency) : ''}</span>
              </li>
            ))}
          </ol>
        )}
      </div>

      <Disclosure summary="Record work or a fresh reading">
        <LogServiceForm
          vehicleId={car.id}
          odometerKm={car.odometerKm}
          today={today}
          currency={car.currency}
          inspectionName={inspectionName}
          hasFaults={Boolean(reading && reading.faultCodes.length > 0)}
        />
      </Disclosure>
    </section>
  );
}

/* ---- Trips --------------------------------------------------------------------- */

function TripsSection({ car }: { car: FleetCarDetail }) {
  return (
    <section aria-labelledby="trips">
      <SectionTitle id="trips" title="Trips" />
      {car.history.length === 0 ? (
        <p className="mt-5 text-[13px] text-slate-dim">No bookings yet.</p>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[560px] text-left text-[12.5px]">
            <thead>
              <tr className="record border-b border-[var(--hairline)] text-[11px] text-slate-dim">
                <th scope="col" className="pb-2 pr-4 font-medium">Reference</th>
                <th scope="col" className="pb-2 pr-4 font-medium">Renter</th>
                <th scope="col" className="pb-2 pr-4 font-medium">Dates</th>
                <th scope="col" className="pb-2 pr-4 font-medium">Status</th>
                <th scope="col" className="pb-2 text-right font-medium">Driven</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--hairline)]">
              {car.history.map((trip) => (
                <tr key={trip.id}>
                  <td className="numeric py-2.5 pr-4 text-mist">{trip.reference}</td>
                  <td className="py-2.5 pr-4 text-chalk">{trip.renterName}</td>
                  <td className="py-2.5 pr-4 text-mist">
                    {fmtDate(trip.startAt, car.country)} – {fmtDate(trip.endAt, car.country)}
                  </td>
                  <td className="py-2.5 pr-4 text-mist">{trip.status.toLowerCase().replace(/_/g, ' ')}</td>
                  <td className="numeric py-2.5 text-right text-chalk">
                    {trip.km !== null
                      ? fmtKm(trip.km)
                      : car.trip?.id === trip.id && car.trip.usage.kmDriven !== null
                        ? `${fmtKm(car.trip.usage.kmDriven)} so far`
                        : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
