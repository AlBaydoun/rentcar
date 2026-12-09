/**
 * Deletes location history older than 90 days, except routes of trips still
 * running or under an open claim. Run it daily from cron:
 *
 *   15 3 * * *  cd /srv/karrent && npm run -s retention:purge
 */
import { purgeExpiredLocationHistory } from '../src/lib/server/retention';

purgeExpiredLocationHistory()
  .then((result) => {
    console.log(
      `Purged ${result.deleted} positions recorded before ${result.cutoff.toISOString()}.` +
        (result.retainedUnderHold > 0
          ? ` Kept ${result.retainedUnderHold} older position${result.retainedUnderHold === 1 ? '' : 's'} for ${result.holds} trip${result.holds === 1 ? '' : 's'} still running or under claim.`
          : '') +
        (result.clearedLastKnown > 0
          ? ` Cleared the last-known position of ${result.clearedLastKnown} archived car${result.clearedLastKnown === 1 ? '' : 's'}.`
          : ''),
    );
    process.exit(0);
  })
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
