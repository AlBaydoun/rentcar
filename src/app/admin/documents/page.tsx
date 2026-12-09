import type { Metadata } from 'next';
import { AlertTriangle, FileSearch } from 'lucide-react';
import { prisma } from '@/lib/db';
import { AdminShell } from '@/components/admin/AdminShell';
import { ReviewControls } from '@/components/admin/ReviewControls';
import { Badge, Card, EmptyState } from '@/components/ui';
import { DOCUMENT_LABELS, autoScreenDocument } from '@/lib/domain/documents';
import { toStoredDocument } from '@/lib/server/mappers';

export const metadata: Metadata = { title: 'Document review' };
export const dynamic = 'force-dynamic';

export default async function AdminDocumentsPage() {
  const queue = await prisma.document.findMany({
    where: { status: { in: ['PENDING', 'IN_REVIEW'] } },
    include: { user: true, vehicle: true },
    orderBy: { createdAt: 'asc' },
    take: 40,
  });

  return (
    <AdminShell active="documents">
      <header>
        <h1 className="display text-2xl text-chalk">Document review</h1>
        <p className="mt-2 text-[14px] text-mist">
          Automated screening has already rejected the obviously invalid. These need a human.
        </p>
      </header>

      {queue.length === 0 ? (
        <EmptyState
          className="mt-8"
          icon={<FileSearch size={28} />}
          title="Queue is empty"
          description="Every submitted document has been reviewed."
        />
      ) : (
        <ul className="mt-8 space-y-3">
          {queue.map((document) => {
            const screening = document.user
              ? autoScreenDocument(toStoredDocument(document), {
                  fullName: document.user.fullName,
                  dateOfBirth: document.user.dateOfBirth,
                })
              : null;

            return (
              <li key={document.id}>
                <Card className="p-5">
                  <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-[14px] font-medium text-chalk">
                          {DOCUMENT_LABELS[document.type as keyof typeof DOCUMENT_LABELS] ?? document.type}
                        </h2>
                        <Badge tone="warn">{document.status.toLowerCase().replace(/_/g, ' ')}</Badge>
                        <Badge tone="neutral">issued in {document.issuingCountry}</Badge>
                      </div>
                      <p className="mt-1 text-[12.5px] text-slate-dim">
                        {document.user
                          ? `${document.user.fullName} · ${document.user.email}`
                          : document.vehicle
                            ? `${document.vehicle.make} ${document.vehicle.model}`
                            : 'Unattached'}
                      </p>
                    </div>
                    {document.expiresAt ? (
                      <p className="numeric shrink-0 text-[11.5px] text-slate-dim">
                        Valid to{' '}
                        {document.expiresAt.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}
                      </p>
                    ) : null}
                  </div>

                  {screening && screening.verdict === 'AUTO_REJECT' ? (
                    <div className="inset-note mt-4 p-3.5">
                      <p className="flex items-center gap-2 text-[12px] font-medium text-danger">
                        <AlertTriangle size={13} aria-hidden />
                        Automated screening flagged this
                      </p>
                      <ul className="mt-2 space-y-1">
                        {screening.reasons.map((reason) => (
                          <li key={reason} className="text-[12px] text-mist">
                            {reason}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  <div className="mt-4 border-t border-[var(--hairline)] pt-4">
                    <ReviewControls documentId={document.id} />
                  </div>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </AdminShell>
  );
}
