import { NextRequest } from 'next/server';
import type { Browser } from 'puppeteer-core';
import { createHash, timingSafeEqual } from 'crypto';
import { initializeDatabase, getUsersWithAutoSyncEnabled, getPowerSchoolCredentials, getSyncStatus } from '@/lib/db';
import { runPowerSchoolSync, startPowerSchoolSync, syncAdditionalSchools, SYNCED_RECENTLY_MS } from '@/lib/powerschoolSync';
import { launchBrowser } from '@/lib/powerschool';

// Leaves a margin under vercel.json's maxDuration:280 for this route so the
// invocation always has time to finish writing the current user's status row
// (and send its own HTTP response) before Vercel force-kills it — a hard kill
// mid-scrape would leave that user's sync_status stuck at 'running' until the
// stale-lock cleanup in tryAcquireSyncLock reclaims it on some later attempt.
const SAFETY_DEADLINE_MS = 250_000;

// Scheduled PowerSchool sync for every user who has auto-sync enabled. Vercel
// Cron calls it at 12:00, 13:00 and 14:00 UTC (from about 3-4 AM in Alaska):
// each run picks up whoever the earlier ones didn't reach.
//
// Vercel's cron delivery is best-effort (can skip or occasionally double-
// fire a tick) and this handler may match several users at once, so it's
// written to be idempotent (status-row lock) rather than assuming
// exactly-once delivery.
//
// Every matched user is synced ONE AT A TIME, awaited in a plain sequential
// loop — deliberately NOT fired off via after() per user (the previous
// approach). Each sync launches a real headless Chromium via Puppeteer
// (~1024MB function memory cap per vercel.json), and after() has no
// concurrency limit of its own: if a burst of users happened to be enabled,
// every one of their Chromium instances would launch at
// once inside this ONE invocation and could easily OOM-crash it — taking
// every other user sharing that bucket down with it, not just the extras.
// Processing sequentially keeps peak memory to what a single scrape needs
// no matter how many users are enabled; a hard per-invocation time
// budget (SAFETY_DEADLINE_MS) means a large batch degrades to "the rest wait
// for tomorrow's tick" instead of a timeout mid-scrape.
// Vercel Cron docs: a cached/static response means the invocation never runs
// or logs, so force this route to execute on every call.
// Constant-time comparison (hash both sides so differing lengths don't leak).
function secretsMatch(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

export const dynamic = 'force-dynamic';

/** The user's main PowerSchool login; false when it was skipped. */
async function syncPrimary(userId: string, browser: Browser | undefined): Promise<boolean> {
  // A saved login PowerSchool already rejected stays skipped (instead of
  // adding another failed login every day — districts can lock accounts after
  // repeated bad attempts) until the student re-saves their password, which
  // clears this failed status (see /api/setup).
  const lastStatus = await getSyncStatus(userId);
  if (lastStatus?.status === 'error' && /login failed|invalid (username|password)|incorrect (username|password)/i.test(lastStatus.error ?? '')) {
    return false;
  }
  if (lastStatus?.finishedAt && Date.now() - Date.parse(lastStatus.finishedAt) < SYNCED_RECENTLY_MS) return false;
  const creds = await getPowerSchoolCredentials(userId);
  if (!creds.url || !creds.username || !creds.password) return false;

  // Atomic per-user lock — skips a user already mid-sync (manual or a prior
  // cron tick) instead of racing it.
  const syncId = await startPowerSchoolSync(userId);
  if (!syncId) return false;

  await runPowerSchoolSync(userId, creds, syncId, browser);
  return true;
}

export async function GET(request: NextRequest) {
  const authHeader = request.headers.get('authorization') ?? '';

  // When LOCAL_SYNC_ENABLED=true is set in Vercel's environment variables,
  // a self-hosted runner (scripts/sync-local.ts) is handling scheduled syncs.
  // Return 200 immediately so Vercel doesn't log an error, but skip the
  // actual scrape work — both modes can coexist without racing each other.
  // To switch back to cloud-only sync, remove LOCAL_SYNC_ENABLED from
  // your Vercel project env vars and re-deploy.
  if (process.env.LOCAL_SYNC_ENABLED === 'true') {
    console.log('[PowerSchool cron] LOCAL_SYNC_ENABLED=true — skipping cloud sync (self-hosted runner is responsible)');
    return Response.json({ message: 'Local sync mode enabled; cloud cron is a no-op.', localSyncEnabled: true });
  }
  // Fails CLOSED: an unset CRON_SECRET used to mean "skip the check
  // entirely," making this a public, unauthenticated trigger for a full
  // Chromium PowerSchool scrape of every auto-sync user. See
  // docs/SECURITY_AUDIT.md (C3) — CRON_SECRET must be set as a Vercel
  // project env var for this endpoint (and therefore scheduled sync) to work.
  if (!process.env.CRON_SECRET) {
    console.error('[PowerSchool cron] CRON_SECRET is not set in this deployment — rejecting the scheduled call, so NO scheduled syncs will run. Set CRON_SECRET in the Vercel project env vars and redeploy.');
  }
  if (!process.env.CRON_SECRET || !secretsMatch(authHeader, `Bearer ${process.env.CRON_SECRET}`)) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const startedAt = Date.now();
  await initializeDatabase(); // a fresh deploy may not have upgraded the schema yet
  const userIds = await getUsersWithAutoSyncEnabled();
  const fired: string[] = [];
  const skipped: string[] = [];
  const deferred: string[] = [];

  // One Chromium instance shared across every user matched in this bucket —
  // launching it (downloading/starting @sparticuz/chromium) is the slowest,
  // priciest part of a sync, and users are already processed one at a time
  // for memory reasons, so there's no reason to pay that cost again per
  // user. Each user still gets their own page, closed after their scrape —
  // see scrapePowerSchool's sharedBrowser handling — so peak memory stays
  // the same as before; only the repeated launch/teardown goes away.
  let browser = userIds.length > 0 ? await launchBrowser() : null;

  try {
    for (let i = 0; i < userIds.length; i++) {
      if (Date.now() - startedAt > SAFETY_DEADLINE_MS) {
        // Out of time budget for this invocation — leave whoever's left for
        // the next scheduled tick rather than risk starting a scrape that
        // gets cut off mid-flight.
        deferred.push(...userIds.slice(i));
        break;
      }

      const userId = userIds[i];

      // If an earlier scrape crashed the shared browser, start a fresh one
      // rather than failing everyone after it.
      if (browser && browser.connected === false) {
        console.warn('[PowerSchool cron] shared browser died — relaunching');
        browser = await launchBrowser();
      }

      if (await syncPrimary(userId, browser ?? undefined)) fired.push(userId);
      else skipped.push(userId);

      await syncAdditionalSchools(userId, startedAt + SAFETY_DEADLINE_MS, browser ?? undefined);
    }
  } finally {
    await browser?.close().catch(() => {});
  }

  return Response.json({
    matched: userIds.length,
    fired: fired.length,
    skipped: skipped.length,
    deferred: deferred.length,
  });
}
