// ============================================================
// Shared PowerSchool sync runner — the actual scrape+persist logic, called
// from both the manual "Sync Now" background job (src/app/api/powerschool/
// route.ts, via after()) and the scheduled cron job (src/app/api/
// powerschool/cron/route.ts). Keeping this in one place means both paths
// write results into the same status row and behave identically.
// ============================================================
import { v4 as uuid } from 'uuid';
import type { Browser } from 'puppeteer-core';
import { scrapePowerSchool } from '@/lib/powerschool';
import { computeLathropSchedule } from '@/lib/schedule';
import {
  syncClassesFromSource,
  syncHomeworkFromSource,
  addSyncLogEntries,
  purgeSyncLog,
  clearStaleSyncErrors,
  addGradeHistoryEntries,
  setSyncStatus,
  setSetting,
  getSettings,
  getClasses,
  updateClass,
  tryAcquireSyncLock,
  releaseSyncLock,
  runWrites,
  type Write,
  getSchoolAccounts,
  replaceSchoolAccountData,
  setSchoolSyncResult,
  type SchoolAccount,
} from '@/lib/db';
import { watchForChanges } from '@/lib/notifications';

// A browser crash, dropped connection or navigation timeout is worth one more
// try — but never a rejected login (retrying would just add a failed login
// attempt). The retry launches its own browser: the shared one may be the
// thing that died.
const TRANSIENT_ERROR = /target closed|connection closed|protocol error|navigation timeout|timeout|net::err|econnreset|socket hang up|browser has disconnected/i;
async function scrapeWithRetry(creds: PowerSchoolCreds, sharedBrowser?: Browser) {
  try {
    return await scrapePowerSchool(creds, sharedBrowser);
  } catch (err) {
    const msg = (err as Error).message ?? '';
    if (/login failed|sign-in blocked|invalid (username|password)/i.test(msg) || !TRANSIENT_ERROR.test(msg)) throw err;
    console.warn('[PowerSchool sync] transient failure; retrying once with a fresh browser.');
    return await scrapePowerSchool(creds);
  }
}

function safeSyncError(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (/sign-in blocked/i.test(message)) {
    // Lockout / throttle / unrecognised login-page message: not (provably) a
    // bad password, so it must not trigger the "check your password" banner
    // or the sticky skip — the next scheduled run simply tries again.
    return 'PowerSchool could not complete the sign-in right now. It will retry automatically.';
  }
  if (/login failed|invalid (username|password)|incorrect (username|password)/i.test(message)) {
    return 'PowerSchool login failed. Check your saved credentials and try again.';
  }
  if (/timeout|timed out/i.test(message)) {
    return 'PowerSchool sync timed out. Please try again.';
  }
  return 'PowerSchool sync failed due to an internal error.';
}

export interface PowerSchoolCreds {
  url: string;
  username: string;
  password: string;
}

/**
 * Runs one full PowerSchool sync for a user and writes the outcome into
 * their powerschool_sync_status row. Never throws — all failure paths
 * resolve to a status='error' row instead, since this always runs
 * detached from any HTTP response (inside after(), or from the cron loop).
 */
export async function runPowerSchoolSync(userId: string, creds: PowerSchoolCreds, syncId: string, sharedBrowser?: Browser): Promise<void> {
  const notify = await watchForChanges(userId);
  try {
    await runPowerSchoolSyncInner(userId, creds, syncId, sharedBrowser);
    await notify();
  } finally {
    // Always release, however the sync ended, so the next sync (manual or
    // scheduled) isn't blocked by this one forever.
    await releaseSyncLock(userId, syncId);
  }
}

async function runPowerSchoolSyncInner(userId: string, creds: PowerSchoolCreds, syncId: string, sharedBrowser?: Browser): Promise<void> {
  try {
    const result = await scrapeWithRetry(creds, sharedBrowser);

    if (result.classes.length === 0 && result.assignments.length === 0) {
      const error = 'Connected to PowerSchool but could not find any classes or assignments.';
      await setSyncStatus(userId, {
        syncId,
        status: 'error',
        finishedAt: new Date().toISOString(),
        log: [],
        result: null,
        error,
      });
      await logSyncFailure(userId, syncId, error);
      return;
    }

    // Classes and assignments commit together, so a failure leaves neither half-done.
    const writes: Write[] = [];
    const classStats = await syncClassesFromSource('powerschool', result.classes, userId, syncId, { into: writes });
    result.log.push(`Classes: ${classStats.added} added, ${classStats.updated} updated, ${classStats.removed} removed`);

    const matrixByClassId: Record<string, { days: number[]; startTime?: string; endTime?: string } | undefined> = {};
    if (result.matrixByScrapedClassId) {
      for (const [scrapedId, entry] of Object.entries(result.matrixByScrapedClassId)) {
        const persisted = classStats.idMap.get(scrapedId);
        if (persisted) matrixByClassId[persisted] = entry;
      }
    }

    const remappedAssignments = result.assignments.map((a) => ({
      ...a,
      classId: classStats.idMap.get(a.classId) ?? a.classId,
    }));

    const hwStats = await syncHomeworkFromSource('powerschool', remappedAssignments, userId, syncId, { into: writes });
    await runWrites(writes);
    result.log.push(`Assignments: ${hwStats.added} added, ${hwStats.updated} updated, ${hwStats.removed} removed`);

    // Lathrop Mode's bell schedule is applied here — server-side, after
    // every sync — rather than only from a client-side "if the Settings tab
    // happens to still be open when this finishes" handler. That client-only
    // version is exactly why newly-synced classes could sit with whatever
    // flat day/time PowerSchool itself reports (often every weekday, same
    // time — i.e. a straight "1-6 schedule" look) instead of Lathrop's real
    // alternating A/B block schedule: nothing was watching a background
    // sync (this cron job has no UI at all, and the onboarding wizard no
    // longer awaits the sync either) to ever apply it. Never lets a
    // scheduling hiccup here fail the sync itself.
    try {
      const settings = await getSettings(userId);
      const lathropMode = settings.lathropMode === true || settings.lathropMode === 'true';
      if (lathropMode) {
        const classes = await getClasses(userId);
        let applied = 0;
        for (const cls of classes) {
          const update = computeLathropSchedule(cls);
          if (!update) continue;
          await updateClass({ ...cls, ...update }, userId);
          applied++;
        }
        if (applied > 0) result.log.push(`Lathrop bell schedule applied to ${applied} class${applied === 1 ? '' : 'es'}.`);
      }
    } catch (err) {
      result.log.push(`Lathrop schedule apply skipped: ${(err as Error).message}`);
    }

    // Every completed sync leaves at least one sync_log row — including a
    // "nothing changed" sync — so the Log tab (and a human checking it) can
    // always tell a scheduled sync actually ran, not just that one never
    // happened to change anything.
    const allLogEntries = [...classStats.logEntries, ...hwStats.logEntries];
    if (allLogEntries.length === 0) {
      allLogEntries.push({
        syncId,
        entityType: 'sync',
        entityId: syncId,
        label: 'Sync completed',
        changeType: 'none',
        detail: `No changes — ${classStats.added + classStats.updated} classes, ${hwStats.added + hwStats.updated} assignments checked.`,
      });
    }
    await addSyncLogEntries(userId, allLogEntries);

    const gradeSnapshots = result.classes
      .filter((cls) => cls.gradePercent !== undefined || cls.grade)
      .map((cls) => ({
        classId: classStats.idMap.get(cls.id) ?? cls.id,
        gradePercent: cls.gradePercent,
        letter: cls.grade,
        semester: cls.semester,
      }));
    await addGradeHistoryEntries(userId, gradeSnapshots);

    const classCount = classStats.added + classStats.updated;
    const assignmentCount = hwStats.added + hwStats.updated;
    const statusLog = [
      'PowerSchool sync completed.',
      `Classes: ${classStats.added} added, ${classStats.updated} updated, ${classStats.removed} removed.`,
      `Assignments: ${hwStats.added} added, ${hwStats.updated} updated, ${hwStats.removed} removed.`,
    ];
    console.info('[PowerSchool sync] completed', { classCount, assignmentCount });

    // Written here — the one place both the manual "Sync Now" flow and the
    // scheduled cron flow both pass through — so a scheduled sync (which has
    // no browser tab open to do it client-side) still updates the "Last
    // synced" caption on the Grades page.
    const finishedAtIso = new Date().toISOString();
    await setSetting('lastSyncAt', finishedAtIso, userId);

    await setSyncStatus(userId, {
      syncId,
      status: 'success',
      finishedAt: finishedAtIso,
      log: statusLog,
      result: {
        classCount,
        classAdded: classStats.added,
        classUpdated: classStats.updated,
        classRemoved: classStats.removed,
        assignmentCount,
        assignmentAdded: hwStats.added,
        assignmentUpdated: hwStats.updated,
        assignmentRemoved: hwStats.removed,
        matrixByClassId,
      },
      error: null,
    });

    // On success: clear any stale error entries so the UI doesn't show old
    // one-off glitches as permanent failures, then trim the log to 90 days.
    // Wrapped in .catch so a cleanup failure never marks the sync as failed.
    await clearStaleSyncErrors(userId).catch(() => {});
    await purgeSyncLog(userId, 90).catch(() => {});
  } catch (error) {
    const safeMsg = safeSyncError(error);
    console.error('[PowerSchool sync] failed', { reason: safeMsg });
    await setSyncStatus(userId, {
      syncId,
      status: 'error',
      finishedAt: new Date().toISOString(),
      log: [],
      result: null,
      error: safeMsg,
    }).catch(() => {});
    await logSyncFailure(userId, syncId, safeMsg);
  }
}

// Every sync — including one that fails before it can change anything —
// leaves a row in the user's Sync Log, so a missing/failed scheduled run is
// visible there instead of silently absent. Never throws.
async function logSyncFailure(userId: string, syncId: string, message: string): Promise<void> {
  await addSyncLogEntries(userId, [{
    syncId,
    entityType: 'sync',
    entityId: syncId,
    label: 'Sync failed',
    changeType: 'error',
    detail: message,
  }]).catch(() => {});
}

/**
 * One additional school: scrape, merge, and record how it went on the school
 * and in the Sync Log. The caller holds the user's sync lock. Never throws.
 */
export async function runSchoolSync(userId: string, account: SchoolAccount, syncId: string, sharedBrowser?: Browser): Promise<void> {
  const notify = await watchForChanges(userId);
  try {
    const result = await scrapeWithRetry(account, sharedBrowser);
    if (result.classes.length === 0) throw new Error('no classes found');
    const { classCount, homeworkCount } = await replaceSchoolAccountData(userId, account.schoolName, result.classes, result.assignments);
    await setSchoolSyncResult(userId, account.id, 'success');
    await notify();
    await addSyncLogEntries(userId, [{
      syncId, entityType: 'sync', entityId: syncId, changeType: 'none',
      label: `${account.schoolName} synced`,
      detail: `${classCount} classes, ${homeworkCount} assignments checked.`,
    }]);
  } catch (error) {
    const message = safeSyncError(error);
    console.error('[PowerSchool sync] additional school failed', { reason: message });
    const rejected = /login failed/i.test(message);
    await setSchoolSyncResult(userId, account.id, rejected ? 'rejected' : 'error').catch(() => {});
    await logSyncFailure(userId, syncId, `${account.schoolName}: ${message}`);
  }
}

/**
 * The cron runs several times each morning to reach everyone; anything synced
 * this recently (by an earlier run, or by hand) is left alone.
 */
export const SYNCED_RECENTLY_MS = 4 * 60 * 60 * 1000;

/** Scheduled sync of a user's additional schools, one at a time, until `deadline`. Never throws. */
export async function syncAdditionalSchools(userId: string, deadline: number, sharedBrowser?: Browser): Promise<void> {
  try {
    // A rejected password is not retried: repeated failures can lock the account.
    const accounts = (await getSchoolAccounts(userId)).filter((a) => (
      a.password && a.lastStatus !== 'rejected'
      && !(a.lastSyncedAt && Date.now() - a.lastSyncedAt < SYNCED_RECENTLY_MS)
    ));
    if (accounts.length === 0) return;
    const syncId = uuid();
    if (!(await tryAcquireSyncLock(userId, syncId))) return;
    try {
      for (const account of accounts) {
        if (Date.now() > deadline) break;
        await runSchoolSync(userId, account, syncId, sharedBrowser);
      }
    } finally {
      await releaseSyncLock(userId, syncId);
    }
  } catch {
    console.error('[PowerSchool sync] additional schools could not be synced');
  }
}

/**
 * Generates a fresh sync id and atomically claims the per-user sync lock —
 * call this synchronously before kicking off the background work. Returns
 * null if another sync (manual or scheduled) is already running for this
 * user, so the caller can skip firing a redundant one instead of racing it.
 */
export async function startPowerSchoolSync(userId: string): Promise<string | null> {
  const syncId = uuid();
  const acquired = await tryAcquireSyncLock(userId, syncId);
  if (!acquired) return null;
  await setSyncStatus(userId, { syncId, status: 'running', startedAt: new Date().toISOString(), log: [], result: null, error: null });
  return syncId;
}
