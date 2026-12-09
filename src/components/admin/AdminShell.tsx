import Link from 'next/link';
import { redirect } from 'next/navigation';
import { CarFront, FileSearch, LayoutDashboard, LogOut, ReceiptText } from 'lucide-react';
import { getCurrentUser } from '@/lib/auth/session';
import { signOutAction } from '@/lib/actions/auth';
import { prisma } from '@/lib/db';
import { Wordmark } from '@/components/layout/Wordmark';
import { Badge } from '@/components/ui';
import { cn } from '@/lib/cn';

export type AdminSection = 'overview' | 'fleet' | 'documents' | 'bookings';

/**
 * Operations chrome. Same shape as the member dashboard, so the console reads
 * as part of the product rather than a bolted-on back office — but every nav
 * count here is a queue somebody is expected to clear.
 */
export async function AdminShell({
  children,
  active,
  criticalAlerts,
}: {
  children: React.ReactNode;
  active: AdminSection;
  /** Passed by pages that have already loaded the fleet, so it is not loaded twice. */
  criticalAlerts?: number;
}) {
  const user = await getCurrentUser();
  if (!user) redirect('/signin?next=/admin');
  if (user.role !== 'ADMIN') redirect('/dashboard');

  const [documentQueue, openClaims] = await Promise.all([
    prisma.document.count({ where: { status: { in: ['PENDING', 'IN_REVIEW'] } } }),
    prisma.claim.count({ where: { status: { in: ['OPEN', 'EVIDENCE_REQUESTED', 'UNDER_REVIEW'] } } }),
  ]);

  const links = [
    { href: '/admin', label: 'Overview', icon: LayoutDashboard, key: 'overview' as const, count: criticalAlerts, urgent: true },
    { href: '/admin/fleet', label: 'Fleet', icon: CarFront, key: 'fleet' as const },
    { href: '/admin/documents', label: 'Documents', icon: FileSearch, key: 'documents' as const, count: documentQueue },
    { href: '/admin/bookings', label: 'Bookings & claims', icon: ReceiptText, key: 'bookings' as const, count: openClaims },
  ];

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-[var(--z-sticky)] border-b border-[var(--hairline)] bg-ink-950/85 backdrop-blur-xl">
        <div className="mx-auto flex h-16 w-full max-w-[1400px] items-center justify-between gap-6 px-5 sm:px-8">
          <div className="flex items-center gap-4">
            <Link href="/" aria-label="KarRent home">
              <Wordmark />
            </Link>
            <Badge tone="neutral">Operations</Badge>
          </div>
          <div className="flex items-center gap-3">
            <span className="hidden text-[13px] text-mist sm:inline">{user.fullName}</span>
            <form action={signOutAction}>
              <button
                type="submit"
                className="grid h-9 w-9 place-items-center rounded-xs text-slate-dim transition-colors hover:bg-white/[0.06] hover:text-chalk"
                aria-label="Sign out"
              >
                <LogOut size={15} />
              </button>
            </form>
          </div>
        </div>
      </header>

      <div className="mx-auto grid w-full max-w-[1400px] grid-cols-[minmax(0,1fr)] gap-8 px-5 py-8 sm:px-8 lg:grid-cols-[208px_minmax(0,1fr)]">
        <nav aria-label="Operations" className="min-w-0 lg:sticky lg:top-24 lg:self-start">
          <ul className="no-scrollbar flex gap-1 overflow-x-auto lg:flex-col">
            {links.map((link) => {
              const Icon = link.icon;
              const current = link.key === active;
              return (
                <li key={link.href} className="shrink-0 lg:shrink">
                  <Link
                    href={link.href}
                    aria-current={current ? 'page' : undefined}
                    className={cn(
                      'flex items-center gap-2.5 rounded-xs px-3.5 py-2.5 text-[13.5px] transition-colors',
                      current ? 'bg-ink-850 text-chalk' : 'text-mist hover:bg-ink-880 hover:text-chalk',
                    )}
                  >
                    <Icon size={15} className={current ? 'text-amber-400' : 'text-slate-dim'} aria-hidden />
                    <span className="flex-1">{link.label}</span>
                    {link.count ? (
                      <span
                        className={cn(
                          'numeric grid min-w-5 place-items-center rounded-full px-1.5 py-0.5 text-[11px] font-semibold',
                          link.urgent ? 'bg-danger/20 text-danger' : 'bg-ink-800 text-mist',
                        )}
                      >
                        {link.count}
                      </span>
                    ) : null}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        <main className="min-w-0">{children}</main>
      </div>
    </div>
  );
}
