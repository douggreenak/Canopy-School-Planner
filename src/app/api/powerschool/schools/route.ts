import { NextRequest } from 'next/server';
import { after } from 'next/server';
import {
  getSchoolAccounts,
  addSchoolAccount,
  updateSchoolAccount,
  deleteSchoolAccount,
  tryAcquireSyncLock,
  releaseSyncLock,
} from '@/lib/db';
import { v4 as uuid } from 'uuid';
import { runSchoolSync } from '@/lib/powerschoolSync';
import { getSessionUserId } from '@/lib/auth';
import { checkPowerSchoolUrl } from '@/lib/safeUrl';
import { savedPasswordApplies, REENTER_PASSWORD } from '@/lib/savedPassword';
import { browserLaunchWait, TOO_MANY_LAUNCHES } from '@/lib/rateLimit';

// Manages ADDITIONAL schools beyond a user's primary PowerSchool login (see
// /api/powerschool and /api/setup for that one, untouched). Secondary to
// the single-school default — these endpoints only ever get called from the
// "Other Schools" section in Settings, which a single-school user never
// opens.
function unauth() {
  return Response.json({ error: 'Unauthorized' }, { status: 401 });
}

export async function GET(request: NextRequest) {
  const userId = await getSessionUserId(request);
  if (!userId) return unauth();
  const accounts = await getSchoolAccounts(userId);
  // Never ship the password to the client.
  return Response.json(accounts.map(({ id, schoolName, url, username, lastStatus, lastSyncedAt }) => ({ id, schoolName, url, username, lastStatus, lastSyncedAt })));
}

export async function POST(request: NextRequest) {
  const userId = await getSessionUserId(request);
  if (!userId) return unauth();
  const body = await request.json();

  if (body.action === 'sync') {
    const { id } = body;
    if (!id) return Response.json({ error: 'Missing id' }, { status: 400 });
    const accounts = await getSchoolAccounts(userId);
    const account = accounts.find((a) => a.id === id);
    if (!account) return Response.json({ error: 'Unknown school' }, { status: 404 });

    if (browserLaunchWait(userId)) return Response.json({ error: TOO_MANY_LAUNCHES }, { status: 429 });

    // Runs in the background like the primary sync (after()); the result is
    // recorded on the school, which the client polls.
    const syncId = uuid();
    if (!(await tryAcquireSyncLock(userId, syncId))) {
      return Response.json({ error: 'Another sync is running. Try again when it finishes.' }, { status: 409 });
    }
    after(async () => {
      try {
        await runSchoolSync(userId, account, syncId);
      } finally {
        await releaseSyncLock(userId, syncId);
      }
    });
    return Response.json({ success: true, status: 'running' });
  }

  const { schoolName, url, username, password } = body;
  if (!schoolName || !url || !username || !password) {
    return Response.json({ error: 'School name, URL, username, and password are all required.' }, { status: 400 });
  }
  const urlCheck = checkPowerSchoolUrl(url);
  if (!urlCheck.ok) return Response.json({ error: urlCheck.error }, { status: 400 });
  const id = await addSchoolAccount(userId, schoolName, url, username, password);
  return Response.json({ success: true, id });
}

export async function PUT(request: NextRequest) {
  const userId = await getSessionUserId(request);
  if (!userId) return unauth();
  const { id, schoolName, url, username, password } = await request.json();
  if (!id || !schoolName || !url || !username) {
    return Response.json({ error: 'Missing required fields' }, { status: 400 });
  }
  const urlCheck = checkPowerSchoolUrl(url);
  if (!urlCheck.ok) return Response.json({ error: urlCheck.error }, { status: 400 });
  if (!password) {
    const saved = (await getSchoolAccounts(userId)).find((a) => a.id === id);
    if (!saved || !savedPasswordApplies(saved, url, username)) {
      return Response.json({ error: REENTER_PASSWORD }, { status: 400 });
    }
  }
  await updateSchoolAccount(userId, id, schoolName, url, username, password || '');
  return Response.json({ success: true });
}

export async function DELETE(request: NextRequest) {
  const userId = await getSessionUserId(request);
  if (!userId) return unauth();
  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id');
  if (!id) return Response.json({ error: 'Missing id' }, { status: 400 });
  await deleteSchoolAccount(userId, id);
  return Response.json({ success: true });
}
