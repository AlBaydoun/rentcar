import type { Metadata } from 'next';
import Link from 'next/link';
import { AdminShell } from '@/components/admin/AdminShell';
import { DeviceMark, HealthBadge, Meter, SeverityMark } from '@/components/admin/marks';
import { fmtDuration, fmtHours, fmtKm, fmtMoney } from '@/components/admin/format';
import { loadFleet, type FleetCar } from '@/lib/server/fleet';
import { formatAge } from '@/lib/domain/fleet/telemetry';
import { TRIP_USAGE_LABELS } from '@/lib/domain/fleet/usage';
import { cn } from '@/lib/cn';

export const metadata: Metadata = { title: 'Fleet' };
export const dynamic = 'force-dynamic';

const VIEWS = {
  all: { label: 'Every car', test: () => true },
  trip: { label: 'On a trip', test: (car: FleetCar) => car.onTrip },
  action: {
    label: 'Needs action',
    test: (car: FleetCar) => car.alerts.some((alert) => alert.priority !== 'MEDIUM'),
  },
  attention: {
    label: 'Condition',
    test: (car: FleetCar) => !car.grounded && car.mechanical.status !== 'ROADWORTHY',
  },
  grounded: { label: 'Grounded', test: (car: FleetCar) => Boolean(car.grounded) },
  silent: { label: 'Not reporting', test: (car: FleetCar) => car.device === 'OFFLINE' || car.device === 'NO_DEVICE' },
} as const;
type View = keyof typeof VIEWS;

const MARKETS = { all: 'Both markets', DE: 'Germany', LB: 'Lebanon' } as const;
type Market = keyof typeof MARKETS;

const RANK = { CRITICAL: 0, HIGH: 1, MEDIUM: 2 } as const;
function urgency(car: FleetCar): number {
  const top = car.alerts[0];
  return top ? RANK[top.priority] : car.grounded ? 3 : 4;
}

export default async function AdminFleetPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; market?: string }>;
}) {
  const params = await searchParams;
  const view: View = params.view && params.view in VIEWS ? (params.view as View) : 'all';
  const market: Market = params.market && params.market in MARKETS ? (params.market as Market) : 'all';

  const now = new Date();
  const fleet = await loadFleet(now);
  const critical = fleet.reduce((sum, car) => sum + car.alerts.filter((alert) => alert.priority === 'CRITICAL').length, 0);
  const inMarket = fleet.filter((car) => market === 'all' || car.country === market);
  const cars = inMarket
    .filter((car) => VIEWS[view].test(car))
    .sort((a, b) => urgency(a) - urgency(b) || a.make.localeCompare(b.make));

  const href = (next: Partial<{ view: View; market: Market }>) => {
    const query = new URLSearchParams();
    const v = next.view ?? view;
    const m = next.market ?? market;
    if (v !== 'all') query.set('view', v);
    if (m !== 'all') query.set('market', m);
    const string = query.toString();
    return string ? `/admin/fleet?${string}` : '/admin/fleet';
  };

  return (
    <AdminShell active="fleet" criticalAlerts={critical}>
      <header>
        <h1 className="display text-2xl text-chalk">Fleet</h1>
        <p className="mt-2 max-w-[68ch] text-[14px] text-mist">
          Every car on the market, where it is, how hard it is being used, what is wrong with its
          body and what is wrong with its mechanics. Most urgent first.
        </p>
      </header>

      <nav aria-label="Filter the fleet" className="mt-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-y border-[var(--hairline)] py-3">
        <ul className="flex flex-wrap gap-1">
          {(Object.keys(VIEWS) as View[]).map((key) => {
            const count = inMarket.filter((car) => VIEWS[key].test(car)).length;
            return (
              <li key={key}>
                <Link
                  href={href({ view: key })}
                  aria-current={view === key ? 'page' : undefined}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-xs px-3 py-1.5 text-[12.5px] transition-colors',
                    view === key ? 'bg-ink-850 text-chalk' : 'text-mist hover:text-chalk',
                  )}
                >
                  {VIEWS[key].label}
                  <span className="numeric text-slate-dim">{count}</span>
                </Link>
              </li>
            );
          })}
        </ul>
        <ul className="flex gap-1">
          {(Object.keys(MARKETS) as Market[]).map((key) => (
            <li key={key}>
              <Link
                href={href({ market: key })}
                aria-current={market === key ? 'page' : undefined}
                className={cn(
                  'rounded-xs px-3 py-1.5 text-[12.5px] transition-colors',
                  market === key ? 'bg-ink-850 text-chalk' : 'text-mist hover:text-chalk',
                )}
              >
                {MARKETS[key]}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      {cars.length === 0 ? (
        <p className="mt-8 text-[13.5px] text-slate-dim">No car matches this view.</p>
      ) : (
        <div className="mt-6 overflow-x-auto">
          <table className="w-full min-w-[1040px] border-collapse text-left">
            <caption className="sr-only">
              {cars.length} cars, most urgent first
            </caption>
            <thead>
              <tr className="record border-b border-[var(--hairline)] text-[11px] text-slate-dim">
                <th scope="col" className="sticky left-0 z-[var(--z-raised)] bg-ink-950 pb-3 pr-6 font-medium">Car</th>
                <th scope="col" className="pb-3 pr-6 font-medium">Where</th>
                <th scope="col" className="pb-3 pr-6 font-medium">Usage</th>
                <th scope="col" className="pb-3 pr-6 font-medium">Bodywork</th>
                <th scope="col" className="pb-3 pr-6 font-medium">Condition</th>
                <th scope="col" className="pb-3 font-medium">Next service</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--hairline)]">
              {cars.map((car) => (
                <FleetRow key={car.id} car={car} now={now} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </AdminShell>
  );
}

function FleetRow({ car, now }: { car: FleetCar; now: Date }) {
  const top = car.alerts[0];
  return (
    <tr className="align-top text-[12.5px]">
      {/* Car */}
      <th scope="row" className="sticky left-0 z-[var(--z-raised)] bg-ink-950 py-4 pr-6 text-left font-normal">
        <Link href={`/admin/fleet/${car.id}`} className="group block">
          <span className="flex items-center gap-2">
            {top ? (
              <span
                className={cn(
                  'h-2 w-2 shrink-0 rounded-full',
                  top.priority === 'CRITICAL' ? 'bg-danger' : top.priority === 'HIGH' ? 'bg-warn' : 'bg-slate-dim',
                )}
                aria-label={top.priority === 'CRITICAL' ? 'Act now' : top.priority === 'HIGH' ? 'Today' : 'This week'}
              />
            ) : (
              <span className="h-2 w-2 shrink-0" aria-hidden />
            )}
            <span className="text-[13.5px] font-medium text-chalk group-hover:text-amber-400">
              {car.make} {car.model}
            </span>
          </span>
          <span className="numeric mt-1 block pl-4 text-[11.5px] text-slate-dim">{car.plate}</span>
          <span className="mt-0.5 block pl-4 text-[12px] text-mist">
            {car.city} · {car.owner.name}
          </span>
        </Link>
      </th>

      {/* Where */}
      <td className="py-4 pr-6">
        {car.grounded ? (
          <p className="text-chalk">Grounded</p>
        ) : car.onTrip && car.trip ? (
          <p className="text-chalk">
            On a trip <span className="numeric text-slate-dim">{car.trip.reference}</span>
          </p>
        ) : (
          <p className="text-chalk">Parked</p>
        )}
        <p className="mt-1 text-mist">
          {car.onTrip && car.ignitionOn && car.lastSpeedKph ? (
            <span className="numeric">{car.lastSpeedKph} km/h</span>
          ) : car.position.precision === 'AREA' ? (
            'Approximate'
          ) : car.position.precision === 'EXACT' ? (
            'Exact position'
          ) : (
            'No position'
          )}
        </p>
        <DeviceMark state={car.device} className="mt-1.5" />
        {car.lastPingAt && car.device !== 'LIVE' ? (
          <span className="numeric block text-[11.5px] text-slate-dim">{formatAge(car.lastPingAt, now)} ago</span>
        ) : null}
      </td>

      {/* Usage */}
      <td className="w-[210px] py-4 pr-6">
        {car.trip ? (
          <>
            <p className={cn(car.trip.usage.state === 'ON_TRACK' ? 'text-chalk' : car.trip.usage.state === 'TRENDING_OVER' ? 'text-warn' : 'text-danger')}>
              {TRIP_USAGE_LABELS[car.trip.usage.state]}
            </p>
            {car.trip.usage.kmAllowance !== null && car.trip.usage.kmDriven !== null ? (
              <>
                <Meter
                  className="mt-2"
                  value={car.trip.usage.kmProgress ?? 0}
                  marker={car.trip.usage.projectedKm !== null ? car.trip.usage.projectedKm / car.trip.usage.kmAllowance : null}
                  tone={car.trip.usage.state === 'OVER_ALLOWANCE' ? 'danger' : car.trip.usage.state === 'TRENDING_OVER' ? 'warn' : 'neutral'}
                  label="Distance used of the trip allowance"
                />
                <p className="numeric mt-1.5 text-[11.5px] text-slate-dim">
                  {fmtKm(car.trip.usage.kmDriven)} of {fmtKm(car.trip.usage.kmAllowance)}
                </p>
              </>
            ) : (
              <p className="numeric mt-1 text-[11.5px] text-slate-dim">
                {car.trip.usage.kmDriven !== null ? fmtKm(car.trip.usage.kmDriven) : '—'} · unlimited
              </p>
            )}
            <p className="numeric mt-0.5 text-[11.5px] text-slate-dim">
              {car.trip.usage.overdueMinutes > 0
                ? `${fmtDuration(car.trip.usage.overdueMinutes)} overdue`
                : `${fmtHours(car.trip.usage.remainingHours)} left`}
            </p>
          </>
        ) : (
          <>
            <p className="text-chalk">
              <span className="numeric">{car.month.tripDays}</span> days this month
              {car.limits.monthlyDays ? (
                <span className="text-slate-dim">
                  {' '}
                  of <span className="numeric">{car.limits.monthlyDays}</span>
                </span>
              ) : null}
            </p>
            {car.month.dayLimit.share !== null ? (
              <Meter
                className="mt-2"
                value={car.month.dayLimit.share}
                tone={car.month.dayLimit.state === 'REACHED' ? 'danger' : car.month.dayLimit.state === 'NEAR' ? 'warn' : 'neutral'}
                label="Days lent out this month, of the owner's cap"
              />
            ) : null}
            <p className="numeric mt-1.5 text-[11.5px] text-slate-dim">
              {Math.round(car.quarter.utilisation * 100)}% out over 90 days
            </p>
          </>
        )}
      </td>

      {/* Bodywork */}
      <td className="py-4 pr-6">
        {car.damage.open + car.damage.underClaim === 0 ? (
          <p className="text-mist">Nothing open</p>
        ) : (
          <>
            <p className="text-chalk">
              <span className="numeric">{car.damage.open + car.damage.underClaim}</span> open
            </p>
            {car.damage.worstOpenSeverity ? (
              <div className="mt-1">
                <SeverityMark severity={car.damage.worstOpenSeverity} />
              </div>
            ) : null}
            <p className="numeric mt-1 text-[11.5px] text-slate-dim">≈ {fmtMoney(car.damage.openEstimate, car.currency)}</p>
          </>
        )}
        {car.damage.unclaimedTripDamage > 0 ? (
          <p className="mt-1 text-[11.5px] text-warn">From a trip, unclaimed</p>
        ) : null}
      </td>

      {/* Condition */}
      <td className="max-w-[260px] py-4 pr-6">
        <HealthBadge status={car.mechanical.status} grounded={Boolean(car.grounded)} />
        {car.mechanical.findings.filter((finding) => finding.level !== 'ADVISORY')[0] ? (
          <p className="mt-1.5 leading-snug text-mist">
            {car.mechanical.findings.filter((finding) => finding.level !== 'ADVISORY')[0].title}
          </p>
        ) : null}
      </td>

      {/* Service */}
      <td className="w-[150px] py-4">
        <Meter
          value={car.mechanical.service.progress}
          tone={car.mechanical.service.overdue ? 'warn' : 'neutral'}
          label="Service interval used"
        />
        <p className="numeric mt-1.5 text-[11.5px] text-slate-dim">
          {car.mechanical.service.overdue
            ? 'Overdue'
            : `${fmtKm(Math.max(0, car.mechanical.service.kmRemaining))} · ${car.mechanical.service.daysRemaining} d`}
        </p>
      </td>
    </tr>
  );
}
