import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { purgeExpiredLocationHistory } from '@/lib/server/retention';

/**
 * Daily location-history purge, for hosted schedulers that call a URL
 * (Vercel Cron sends `Authorization: Bearer $CRON_SECRET`). On a server with
 * its own cron, `npm run retention:purge` does the same thing.
 */
export const dynamic = 'force-dynamic';

function authorised(header: string | null, secret: string): boolean {
  const expected = Buffer.from(`Bearer ${secret}`);
  const received = Buffer.from(header ?? '');
  return expected.length === received.length && timingSafeEqual(expected, received);
}

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: 'Scheduled jobs are not configured.' }, { status: 503 });
  if (!authorised(request.headers.get('authorization'), secret)) {
    return NextResponse.json({ error: 'Unauthorised.' }, { status: 401 });
  }

  const result = await purgeExpiredLocationHistory();
  return NextResponse.json({
    cutoff: result.cutoff.toISOString(),
    deleted: result.deleted,
    retainedUnderHold: result.retainedUnderHold,
    clearedLastKnown: result.clearedLastKnown,
  });
}
