import type { Metadata } from 'next';
import { prisma } from '@/lib/db';
import { AdminShell } from '@/components/admin/AdminShell';
import { Badge } from '@/components/ui';
import { formatMoney, money } from '@/lib/domain/money';
import type { Currency } from '@/lib/domain/types';

export const metadata: Metadata = { title: 'Bookings and claims' };
export const dynamic = 'force-dynamic';

export default async function AdminBookingsPage() {
  const [claims, bookings] = await Promise.all([
    prisma.claim.findMany({
      where: { status: { in: ['OPEN', 'EVIDENCE_REQUESTED', 'UNDER_REVIEW'] } },
      include: { booking: { include: { vehicle: { select: { make: true, model: true } } } } },
      orderBy: { createdAt: 'asc' },
      take: 40,
    }),
    prisma.booking.findMany({
      include: { vehicle: true, renter: true },
      orderBy: { createdAt: 'desc' },
      take: 30,
    }),
  ]);

  return (
    <AdminShell active="bookings">
      <header>
        <h1 className="display text-2xl text-chalk">Bookings and claims</h1>
        <p className="mt-2 text-[14px] text-mist">
          Claims are opened from the damage register on each car, so every one here traces back to
          a mark on a specific panel.
        </p>
      </header>

      <section className="mt-10" aria-labelledby="claims">
        <h2 id="claims" className="text-[15px] font-semibold text-chalk">
          Open claims
        </h2>
        {claims.length === 0 ? (
          <p className="mt-3 text-[13px] text-slate-dim">No claims are open.</p>
        ) : (
          <ul className="mt-4 divide-y divide-[var(--hairline)] border-y border-[var(--hairline)]">
            {claims.map((claim) => (
              <li key={claim.id} className="flex flex-wrap items-start justify-between gap-x-8 gap-y-2 py-4">
                <div className="min-w-0 max-w-[62ch]">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="warn">{claim.status.toLowerCase().replace(/_/g, ' ')}</Badge>
                    <span className="numeric text-[12px] text-slate-dim">{claim.booking.reference}</span>
                    <span className="text-[12px] text-slate-dim">
                      {claim.booking.vehicle.make} {claim.booking.vehicle.model}
                    </span>
                  </div>
                  <p className="mt-2 text-[13.5px] text-chalk">{claim.description}</p>
                </div>
                <p className="numeric shrink-0 text-[15px] font-semibold text-chalk">
                  {formatMoney(money(claim.claimedAmount, claim.booking.currency as Currency))}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mt-12" aria-labelledby="recent">
        <h2 id="recent" className="text-[15px] font-semibold text-chalk">
          Recent bookings
        </h2>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[720px] text-left">
            <thead>
              <tr className="record border-b border-[var(--hairline)] text-[11px] text-slate-dim">
                <th scope="col" className="pb-3 pr-4 font-medium">Reference</th>
                <th scope="col" className="pb-3 pr-4 font-medium">Renter</th>
                <th scope="col" className="pb-3 pr-4 font-medium">Car</th>
                <th scope="col" className="pb-3 pr-4 font-medium">Status</th>
                <th scope="col" className="pb-3 pr-4 font-medium">Risk /100</th>
                <th scope="col" className="pb-3 text-right font-medium">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--hairline)]">
              {bookings.map((booking) => (
                <tr key={booking.id} className="text-[12.5px]">
                  <td className="numeric py-3 pr-4 text-mist">{booking.reference}</td>
                  <td className="py-3 pr-4 text-chalk">{booking.renter.fullName}</td>
                  <td className="py-3 pr-4 text-mist">
                    {booking.vehicle.make} {booking.vehicle.model}
                  </td>
                  <td className="py-3 pr-4 text-mist">{booking.status.toLowerCase().replace(/_/g, ' ')}</td>
                  <td className="numeric py-3 pr-4 text-mist">{booking.riskScore ?? '—'}</td>
                  <td className="numeric py-3 text-right text-chalk">
                    {formatMoney(money(booking.renterTotal, booking.currency as Currency))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </AdminShell>
  );
}
