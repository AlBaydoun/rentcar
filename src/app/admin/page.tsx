import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowRight, CarFront, Gauge, MapPin, Radio, Wrench } from 'lucide-react';
import { prisma } from '@/lib/db';
import { AdminShell } from '@/components/admin/AdminShell';
import { FleetMap } from '@/components/admin/FleetMap';
import { toMapCars } from '@/components/admin/map-data';
import { PRIORITY_TONE } from '@/components/admin/marks';
import { fmtDateTime } from '@/components/admin/format';
import { loadFleet, overview } from '@/lib/server/fleet';
import { PRIORITY_LABELS, type AlertCategory, type AlertPriority, type FleetAlert } from '@/lib/domain/fleet/alerts';
import { cn } from '@/lib/cn';

export const metadata: Metadata = { title: 'Operations' };
export const dynamic = 'force-dynamic';

const CATEGORY_ICON: Record<AlertCategory, typeof CarFront> = {
  MECHANICAL: Wrench,
  LOCATION: MapPin,
  USAGE: Gauge,
  DAMAGE: CarFront,
  DEVICE: Radio,
};

const PRIORITY_DOT: Record<AlertPriority, string> = {
  CRITICAL: 'bg-danger',
  HIGH: 'bg-warn',
  MEDIUM: 'bg-slate-dim',
};

export default async function AdminOverviewPage() {
  const now = new Date();
  const [cars, documentQueue, openClaims] = await Promise.all([
    loadFleet(now),
    prisma.document.count({ where: { status: { in: ['PENDING', 'IN_REVIEW'] } } }),
    prisma.claim.count({ where: { status: { in: ['OPEN', 'EVIDENCE_REQUESTED', 'UNDER_REVIEW'] } } }),
  ]);
  const summary = overview(cars);
  const carById = new Map(cars.map((car) => [car.id, car]));
  const critical = summary.alerts.filter((alert) => alert.priority === 'CRITICAL').length;

  // Open the map on the market with the most urgent work in it.
  const urgentMarket =
    summary.alerts.find((alert) => alert.priority === 'CRITICAL')?.vehicleId ??
    summary.alerts[0]?.vehicleId;
  const initialMarket = (urgentMarket ? carById.get(urgentMarket)?.country : undefined) ?? 'DE';

  const groups = (['CRITICAL', 'HIGH', 'MEDIUM'] as const)
    .map((priority) => ({ priority, alerts: summary.alerts.filter((alert) => alert.priority === priority) }))
    .filter((group) => group.alerts.length > 0);

  const figures: { value: number; label: string; tone?: 'danger' | 'warn' }[][] = [
    [
      { value: summary.onTrip, label: 'on a trip' },
      { value: summary.parked, label: 'parked' },
      { value: summary.grounded, label: 'grounded' },
    ],
    [
      { value: summary.unsafeListed, label: 'unsafe and still listed', tone: summary.unsafeListed > 0 ? 'danger' : undefined },
      { value: summary.attention, label: 'need attention', tone: summary.attention > 0 ? 'warn' : undefined },
      { value: summary.roadworthy, label: 'roadworthy' },
    ],
    [
      { value: summary.openDamage, label: 'open damage reports' },
      { value: summary.silent, label: 'cars not reporting' },
    ],
  ];

  return (
    <AdminShell active="overview" criticalAlerts={critical}>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="display text-2xl text-chalk">Operations</h1>
          <p className="mt-2 text-[14px] text-mist">
            {summary.total} cars across Germany and Lebanon, as of{' '}
            <span className="numeric text-chalk">{fmtDateTime(now, 'DE')}</span> Berlin time.
          </p>
        </div>
        <Link href="/admin/fleet" className="inline-flex items-center gap-1.5 text-[13px] text-amber-400 hover:text-amber-500">
          Whole fleet <ArrowRight size={14} aria-hidden />
        </Link>
      </header>

      {/* The state of the fleet as three short runs of figures, not a row of tiles. */}
      <dl className="mt-6 flex flex-wrap gap-x-8 gap-y-3 border-y border-[var(--hairline)] py-4">
        {figures.map((run, index) => (
          <div key={index} className="flex flex-wrap items-baseline gap-x-5 gap-y-2">
            {run.map((figure) => (
              <div key={figure.label} className="flex items-baseline gap-1.5">
                <dt className="sr-only">{figure.label}</dt>
                <dd
                  className={cn(
                    'numeric text-[17px] font-semibold',
                    figure.tone === 'danger' ? 'text-danger' : figure.tone === 'warn' ? 'text-warn' : 'text-chalk',
                  )}
                >
                  {figure.value}
                </dd>
                <span aria-hidden className="text-[12.5px] text-slate-dim">
                  {figure.label}
                </span>
              </div>
            ))}
          </div>
        ))}
      </dl>

      <div className="mt-8 grid gap-8 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <section aria-labelledby="queue" className="min-w-0">
          <h2 id="queue" className="text-[15px] font-semibold text-chalk">
            What needs doing
          </h2>
          {groups.length === 0 ? (
            <p className="mt-3 text-[13px] text-slate-dim">Nothing. Every car is where it should be and fit to drive.</p>
          ) : (
            <div className="mt-4 space-y-7">
              {groups.map((group) => (
                <div key={group.priority}>
                  <h3 className="flex items-center gap-2 text-[12.5px] font-medium text-mist">
                    <span className={cn('h-2 w-2 rounded-full', PRIORITY_DOT[group.priority])} aria-hidden />
                    {PRIORITY_LABELS[group.priority]}
                    <span className="numeric text-slate-dim">{group.alerts.length}</span>
                  </h3>
                  <ul className="mt-2 divide-y divide-[var(--hairline)] border-y border-[var(--hairline)]">
                    {group.alerts.map((alert) => (
                      <AlertRow key={alert.id} alert={alert} car={carById.get(alert.vehicleId)} />
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}

          <div className="mt-8 flex flex-wrap gap-x-8 gap-y-2 text-[13px]">
            <Link href="/admin/documents" className="text-mist hover:text-chalk">
              <span className="numeric text-chalk">{documentQueue}</span> documents waiting for review
            </Link>
            <Link href="/admin/bookings" className="text-mist hover:text-chalk">
              <span className="numeric text-chalk">{openClaims}</span> claims open
            </Link>
          </div>
        </section>

        <section aria-labelledby="map" className="min-w-0 xl:sticky xl:top-24 xl:self-start">
          <h2 id="map" className="sr-only">
            Fleet map
          </h2>
          <FleetMap cars={toMapCars(cars)} initialMarket={initialMarket} className="[&_.fleet-map]:h-[440px] xl:[&_.fleet-map]:h-[560px]" />
          <p className="mt-2.5 text-[12px] leading-relaxed text-slate-dim">
            Every car is tracked at all times, between trips as well as during them, and shown
            where it last reported. A car whose unit has never reported sits dashed at its
            listing area.
          </p>
        </section>
      </div>
    </AdminShell>
  );
}

function AlertRow({
  alert,
  car,
}: {
  alert: FleetAlert;
  car: Awaited<ReturnType<typeof loadFleet>>[number] | undefined;
}) {
  const Icon = CATEGORY_ICON[alert.category];
  return (
    <li>
      <Link
        href={`/admin/fleet/${alert.vehicleId}`}
        className="group grid grid-cols-[20px_minmax(0,1fr)] gap-x-3 py-3.5 transition-colors hover:bg-ink-900/60"
      >
        <Icon
          size={15}
          className={cn(
            'mt-0.5',
            PRIORITY_TONE[alert.priority] === 'danger' ? 'text-danger' : PRIORITY_TONE[alert.priority] === 'warn' ? 'text-warn' : 'text-slate-dim',
          )}
          aria-hidden
        />
        <div className="min-w-0">
          <p className="text-[13.5px] font-medium text-chalk group-hover:text-amber-400">{alert.title}</p>
          {car ? (
            <p className="mt-0.5 text-[12px] text-mist">
              {car.make} {car.model} · <span className="numeric">{car.plate}</span> · {car.city}
            </p>
          ) : null}
          <p className="mt-1 max-w-[68ch] text-[12.5px] leading-relaxed text-slate-dim">{alert.detail}</p>
        </div>
      </Link>
    </li>
  );
}
