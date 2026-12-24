import { initializeDatabase, getUsersWithPush } from '@/lib/db';
import { isCronRequest } from '@/lib/cronAuth';
import { sendDueReminder, sendHeld } from '@/lib/notifications';

export const dynamic = 'force-dynamic';

// Due reminders at each student's chosen hour, and grade alerts held overnight.
// Vercel's free plan runs a cron at most daily, so vercel.json has one entry
// for every hour of the day.
export async function GET(request: Request) {
  if (!isCronRequest(request)) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  await initializeDatabase();
  const users = await getUsersWithPush();
  let sent = 0;
  for (const userId of users) {
    try {
      sent += await sendHeld(userId);
      if (await sendDueReminder(userId)) sent++;
    } catch {
      console.warn('[push] a due reminder could not be sent');
    }
  }
  return Response.json({ users: users.length, sent });
}
