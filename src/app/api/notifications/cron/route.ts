import { initializeDatabase, getUsersWithPush } from '@/lib/db';
import { isCronRequest } from '@/lib/cronAuth';
import { sendDueReminder } from '@/lib/notifications';

export const dynamic = 'force-dynamic';

// "Due tomorrow" reminders. Vercel Cron calls this at 01:00 UTC, late afternoon in Alaska.
export async function GET(request: Request) {
  if (!isCronRequest(request)) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  await initializeDatabase();
  const users = await getUsersWithPush();
  let sent = 0;
  for (const userId of users) {
    try {
      if (await sendDueReminder(userId)) sent++;
    } catch {
      console.warn('[push] a due reminder could not be sent');
    }
  }
  return Response.json({ users: users.length, sent });
}
