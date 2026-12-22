// Full-account backup: export everything as one unencrypted JSON file, or
// import such a file (which ERASES the account's data and replaces it).
// Session-authenticated only, and BOTH directions require the account password
// again — a stolen session shouldn't be able to dump or wipe an account.
import { v4 as uuid } from 'uuid';
import { getSessionUserId, verifyPassword } from '@/lib/auth';
import { getAccountDump, getUserByIdWithHash, replaceAccountData, tryAcquireSyncLock, releaseSyncLock } from '@/lib/db';
import { ensureApiDb, readJsonBody } from '@/lib/apiAuth';
import { ApiError } from '@/lib/plannerApi';
import { hit, peek } from '@/lib/rateLimit';
import { buildBackup, parseBackup, BackupError } from '@/lib/backup';

const NO_STORE = { 'Cache-Control': 'no-store' };
const MAX_IMPORT_BYTES = 40 * 1024 * 1024;

function fail(err: unknown): Response {
  if (err instanceof ApiError) return Response.json({ error: err.message }, { status: err.status });
  if (err instanceof BackupError) return Response.json({ error: err.message }, { status: 400 });
  console.error('[backup] unhandled error:', (err as Error)?.message ?? '');
  return Response.json({ error: 'Internal server error' }, { status: 500 });
}

async function requirePassword(userId: string, password: unknown) {
  if (typeof password !== 'string' || !password) throw new ApiError(400, 'Enter your password to continue.');
  // Only FAILED attempts count toward the lockout, so normal use isn't throttled.
  const pwKey = `backup-pw:${userId}`;
  if (peek(pwKey, 5, 15 * 60 * 1000)) throw new ApiError(429, 'Too many attempts. Try again later.');
  const user = await getUserByIdWithHash(userId);
  if (!user || !(await verifyPassword(password, user.passwordHash))) {
    hit(pwKey, 5, 15 * 60 * 1000);
    throw new ApiError(401, 'Incorrect password.');
  }
  return user;
}

export async function POST(request: Request) {
  try {
    await ensureApiDb();
    const userId = await getSessionUserId(request);
    if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const body = await readJsonBody(request, MAX_IMPORT_BYTES);
    const user = await requirePassword(userId, body.password);

    if (body.action === 'export') {
      const backup = buildBackup(await getAccountDump(userId), user.username);
      const day = new Date().toISOString().slice(0, 10);
      return new Response(JSON.stringify(backup), {
        headers: {
          'Content-Type': 'application/json',
          'Content-Disposition': `attachment; filename="canopy-backup-${day}.json"`,
          ...NO_STORE,
        },
      });
    }

    if (body.action === 'import') {
      const backup = parseBackup(body.backup);

      // The PowerSchool password is never in a backup, so if the backup had
      // PowerSchool connected the user has to supply it (or knowingly skip it).
      const psPassword = typeof body.powerschoolPassword === 'string' ? body.powerschoolPassword : '';
      if (backup.powerschool && !psPassword && body.skipPowerschool !== true) {
        return Response.json(
          { error: 'This backup had PowerSchool connected. Enter your PowerSchool password (it is not stored in backups).', code: 'powerschool_password_required' },
          { status: 400 },
        );
      }
      const schoolPasswords: Record<string, string> = {};
      if (body.schoolPasswords && typeof body.schoolPasswords === 'object') {
        for (const [id, pw] of Object.entries(body.schoolPasswords as Record<string, unknown>)) {
          if (typeof pw === 'string' && pw) schoolPasswords[id] = pw;
        }
      }

      // Hold the sync lock so a PowerSchool sync can't write into the account mid-import.
      const lockId = `import-${uuid()}`;
      if (!(await tryAcquireSyncLock(userId, lockId))) {
        throw new ApiError(409, 'A PowerSchool sync is running right now. Wait for it to finish, then try again.');
      }
      try {
        await replaceAccountData(userId, backup, { powerschoolPassword: psPassword || undefined, schoolPasswords });
      } finally {
        await releaseSyncLock(userId, lockId);
      }
      return Response.json({
        success: true,
        counts: { classes: backup.classes.length, homework: backup.homework.length, exams: backup.exams.length, tasks: backup.tasks.length },
        powerschoolConnected: !!(backup.powerschool && psPassword),
      }, { headers: NO_STORE });
    }

    throw new ApiError(400, 'Unknown action.');
  } catch (e) { return fail(e); }
}
