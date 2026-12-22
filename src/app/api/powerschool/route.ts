import { NextRequest } from 'next/server';
import { after } from 'next/server';
import { getPowerSchoolCredentials, getSyncStatus } from '@/lib/db';
import { getSessionUserId } from '@/lib/auth';
import { checkPowerSchoolUrl } from '@/lib/safeUrl';
import { savedPasswordApplies, REENTER_PASSWORD } from '@/lib/savedPassword';
import { browserLaunchWait, TOO_MANY_LAUNCHES } from '@/lib/rateLimit';
import { runPowerSchoolSync, startPowerSchoolSync } from '@/lib/powerschoolSync';

// Kicks off a sync and returns immediately (syncId + status:'running') — the
// actual scrape+persist keeps running server-side via after(), so it
// survives the client closing the tab or navigating away. The client polls
// GET /api/powerschool/status for progress/results instead of awaiting this
// request. See src/lib/powerschoolSync.ts for the shared runner (also used
// by the scheduled-sync cron route) and its atomic per-user lock.
export async function POST(request: NextRequest) {
  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid payload" }, { status: 400 });
  }

  const userId = await getSessionUserId(request);
  if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 });

  const saved = await getPowerSchoolCredentials(userId);
  const url = body?.url || saved?.url || '';
  const username = body?.username || saved?.username || '';
  const password = body?.password || saved?.password || '';
  if (!url || !username || !password) {
    return Response.json({
      success: false,
      error: 'Missing PowerSchool credentials. Save them in Settings first.',
    }, { status: 400 });
  }

  const urlCheck = checkPowerSchoolUrl(url);
  if (!urlCheck.ok) return Response.json({ success: false, error: urlCheck.error }, { status: 400 });

  if (!body?.password && !savedPasswordApplies(saved, url, username)) {
    return Response.json({ success: false, error: REENTER_PASSWORD }, { status: 400 });
  }
  if (browserLaunchWait(userId)) return Response.json({ success: false, error: TOO_MANY_LAUNCHES }, { status: 429 });

  const syncId = await startPowerSchoolSync(userId);
  if (!syncId) {
    // Another sync (manual or scheduled) is already running for this user —
    // don't start a second one racing it; point the client at the one in flight.
    const existing = await getSyncStatus(userId);
    if (existing?.status !== 'running') {
      // Something else holds the lock (another school, or a backup import), so
      // there is no run to watch: the last status would look like this one.
      return Response.json({ success: false, error: 'Another sync is running. Try again when it finishes.' }, { status: 409 });
    }
    return Response.json({ success: true, syncId: existing?.syncId ?? '', status: 'running', alreadyRunning: true });
  }

  after(() => runPowerSchoolSync(userId, { url, username, password }, syncId));

  return Response.json({ success: true, syncId, status: 'running' });
}
