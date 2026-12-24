// Browser push notifications: what changed in a sync, and what is due tomorrow.
// Messages name classes and assignments but never scores, since they can show
// on a locked screen.
import webpush from 'web-push';
import {
  getClasses, getHomework, getTasks, getExams, getSettings, setSetting,
  getPushSubscriptions, deletePushSubscription, getVapidKeys,
} from '@/lib/db';
import { isMissing } from '@/lib/grades';
import type { SchoolClass, Homework } from '@/types';

export interface Message { title: string; body: string; url: string; tag: string }

// Every kind is opt-in: nothing is sent until the student switches it on.
const wants = (settings: object, key: string) => String((settings as Record<string, unknown>)[key]) === 'true';

/** "A, B, C +2 more" */
function list(names: string[]): string {
  const unique = [...new Set(names)];
  return unique.slice(0, 3).join(', ') + (unique.length > 3 ? ` +${unique.length - 3} more` : '');
}

/** Sends to every signed-in device that turned notifications on; drops dead ones. Returns how many arrived. */
export async function sendToUser(userId: string, message: Message): Promise<number> {
  const subscriptions = await getPushSubscriptions(userId);
  if (subscriptions.length === 0) return 0;
  const keys = await getVapidKeys();
  const vapidDetails = { subject: process.env.PUSH_SUBJECT || 'https://github.com/douggreenak/Canopy-School-Planner', ...keys };
  const results = await Promise.all(subscriptions.map(async (s) => {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify(message),
        { vapidDetails, TTL: 24 * 60 * 60, timeout: 10_000 },
      );
      return true;
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      // 404/410 = the browser dropped this subscription.
      if (status === 404 || status === 410) await deletePushSubscription(userId, s.endpoint).catch(() => {});
      else console.warn('[push] send failed', { status });
      return false;
    }
  }));
  return results.filter(Boolean).length;
}

export interface Records { classes: SchoolClass[]; homework: Homework[] }

const keyOf = (x: { id: string; sourceId?: string; schoolName?: string }) => `${x.schoolName ?? ''}|${x.sourceId || x.id}`;

/** What a sync changed that is worth telling the student about. */
export function changeMessages(before: Records, after: Records, settings: object): Message[] {
  const synced = (r: Records) => r.homework.filter((h) => h.source === 'powerschool');
  // The very first sync brings in everything; none of it is news.
  if (!before.classes.some((c) => c.source === 'powerschool')) return [];

  const oldClasses = new Map(before.classes.map((c) => [keyOf(c), c]));
  const oldWork = new Map(synced(before).map((h) => [keyOf(h), h]));
  const classNames = new Map(after.classes.map((c) => [c.id, c.name]));
  const messages: Message[] = [];

  if (wants(settings, 'notifyGrades')) {
    const graded = after.classes
      .filter((c) => {
        const old = oldClasses.get(keyOf(c));
        return old && ((old.grade ?? '') !== (c.grade ?? '') || Math.abs((old.gradePercent ?? -1) - (c.gradePercent ?? -1)) >= 0.01);
      })
      .map((c) => c.name);
    for (const h of synced(after)) {
      const scored = h.scorePercent !== undefined || !!h.score;
      const old = oldWork.get(keyOf(h));
      if (scored && (old?.scorePercent !== h.scorePercent || (old?.score ?? '') !== (h.score ?? ''))) {
        graded.push(classNames.get(h.classId) ?? h.title);
      }
    }
    if (graded.length > 0) messages.push({ title: 'New grades', body: list(graded), url: '/grades', tag: 'grades' });
  }

  if (wants(settings, 'notifyMissing')) {
    const missing = synced(after).filter((h) => {
      const old = oldWork.get(keyOf(h));
      return isMissing(h) && !(old && isMissing(old));
    });
    if (missing.length > 0) {
      messages.push({ title: missing.length === 1 ? 'Marked missing' : `${missing.length} assignments marked missing`, body: list(missing.map((h) => h.title)), url: '/grades', tag: 'missing' });
    }
  }
  return messages;
}

/**
 * Call before a sync; call the result after it to send what changed. Does
 * nothing unless a device has notifications on, and never throws.
 */
export async function watchForChanges(userId: string): Promise<() => Promise<void>> {
  const read = async (): Promise<Records> => ({ classes: await getClasses(userId), homework: await getHomework(userId) });
  try {
    if ((await getPushSubscriptions(userId)).length === 0) return async () => {};
    const before = await read();
    return async () => {
      try {
        for (const message of changeMessages(before, await read(), await getSettings(userId))) await sendToUser(userId, message);
      } catch {
        console.warn('[push] could not report what the sync changed');
      }
    };
  } catch {
    return async () => {};
  }
}

/** The calendar date tomorrow where the student is. */
export function tomorrowIn(timeZone: string, now = new Date()): string {
  const next = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone }).format(next);
  } catch {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Anchorage' }).format(next);
  }
}

/** One reminder a day listing what is due tomorrow. True if it was sent. */
export async function sendDueReminder(userId: string, now = new Date()): Promise<boolean> {
  if ((await getPushSubscriptions(userId)).length === 0) return false;
  const settings = await getSettings(userId) as Record<string, unknown>;
  if (!wants(settings, 'notifyDue')) return false;
  const date = tomorrowIn(String(settings.timezone || 'America/Anchorage'), now);
  if (settings.lastDueReminder === date) return false;

  const [homework, tasks, exams] = await Promise.all([getHomework(userId), getTasks(userId), getExams(userId)]);
  // As on the dashboard, synced assignments aren't the student's own to-dos.
  const due = [
    ...exams.filter((e) => e.date === date),
    ...homework.filter((h) => h.source === 'manual' && !h.completed && h.dueDate === date),
    ...tasks.filter((t) => !t.completed && t.dueDate === date),
  ].map((item) => item.title);
  if (due.length === 0) return false;

  if ((await sendToUser(userId, { title: 'Due tomorrow', body: list(due), url: '/tasks', tag: 'due' })) === 0) return false;
  await setSetting('lastDueReminder', date, userId);
  return true;
}
