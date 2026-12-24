// Browser push notifications: what changed in a sync, and what is due tomorrow.
// Messages name classes and assignments but never scores, since they can show
// on a locked screen.
import webpush from 'web-push';
import {
  getClasses, getHomework, getTasks, getExams, getSettings, setSetting,
  getPushSubscriptions, deletePushSubscription, getVapidKeys,
  getQueuedPush, setQueuedPush, deleteQueuedPush,
} from '@/lib/db';
import { isMissing } from '@/lib/grades';
import type { SchoolClass, Homework } from '@/types';

export interface Message { title: string; body: string; url: string; tag: string }

/** Something a sync found, kept as names so that held alerts can be combined. */
export interface Change { tag: 'grades' | 'missing'; names: string[] }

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

export function changeMessage({ tag, names }: Change): Message {
  const count = new Set(names).size;
  const title = tag === 'grades' ? 'New grades' : count === 1 ? 'Marked missing' : `${count} assignments marked missing`;
  return { title, body: list(names), url: '/grades', tag };
}

export interface Records { classes: SchoolClass[]; homework: Homework[] }

const keyOf = (x: { id: string; sourceId?: string; schoolName?: string }) => `${x.schoolName ?? ''}|${x.sourceId || x.id}`;

/** What a sync changed that is worth telling the student about. */
export function findChanges(before: Records, after: Records, settings: object): Change[] {
  const synced = (r: Records) => r.homework.filter((h) => h.source === 'powerschool');
  // The very first sync brings in everything; none of it is news.
  if (!before.classes.some((c) => c.source === 'powerschool')) return [];

  const oldClasses = new Map(before.classes.map((c) => [keyOf(c), c]));
  const oldWork = new Map(synced(before).map((h) => [keyOf(h), h]));
  const classNames = new Map(after.classes.map((c) => [c.id, c.name]));
  const changes: Change[] = [];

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
    if (graded.length > 0) changes.push({ tag: 'grades', names: graded });
  }

  if (wants(settings, 'notifyMissing')) {
    const missing = synced(after).filter((h) => {
      const old = oldWork.get(keyOf(h));
      return isMissing(h) && !(old && isMissing(old));
    });
    if (missing.length > 0) changes.push({ tag: 'missing', names: missing.map((h) => h.title) });
  }
  return changes;
}

const DEFAULT_ZONE = 'America/Anchorage';
/** Grade alerts found from this hour in the evening are held for the morning. */
export const QUIET_FROM_HOUR = 21;

/** The hour (0–23) and date where the student is. */
export function localTime(timeZone: string, now = new Date()): { hour: number; date: string } {
  try {
    return {
      hour: Number(new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(now)),
      date: new Intl.DateTimeFormat('en-CA', { timeZone }).format(now),
    };
  } catch {
    return localTime(DEFAULT_ZONE, now);
  }
}

const zoneOf = (settings: object) => String((settings as Record<string, unknown>).timezone || DEFAULT_ZONE);

function hourSetting(settings: object, key: string, fallback: number): number {
  const n = Number((settings as Record<string, unknown>)[key] ?? fallback);
  return Number.isInteger(n) && n >= 0 && n <= 23 ? n : fallback;
}

/** Whether grade alerts should wait for the morning right now. */
export function isHeld(settings: object, now = new Date()): boolean {
  if ((settings as Record<string, unknown>).notifyGradesAfter === 'any') return false;
  const { hour } = localTime(zoneOf(settings), now);
  return hour >= QUIET_FROM_HOUR || hour < hourSetting(settings, 'notifyGradesAfter', 7);
}

/** Sends a change now, or queues it (merged with any already waiting) for the morning. */
async function deliver(userId: string, change: Change, settings: object, now = new Date()): Promise<void> {
  if (!isHeld(settings, now)) {
    await sendToUser(userId, changeMessage(change));
    return;
  }
  const waiting = (await getQueuedPush(userId)).find((q) => q.tag === change.tag);
  await setQueuedPush(userId, change.tag, [...new Set([...(waiting?.names ?? []), ...change.names])]);
}

/** Sends whatever was held, once it is late enough. */
export async function sendHeld(userId: string, now = new Date()): Promise<number> {
  const queued = await getQueuedPush(userId);
  if (queued.length === 0) return 0;
  const settings = await getSettings(userId);
  if (isHeld(settings, now)) return 0;
  for (const change of queued) {
    // Removed first: better to lose one alert than repeat it every hour.
    await deleteQueuedPush(userId, change.tag);
    await sendToUser(userId, changeMessage(change));
  }
  return queued.length;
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
        const settings = await getSettings(userId);
        for (const change of findChanges(before, await read(), settings)) await deliver(userId, change, settings);
      } catch {
        console.warn('[push] could not report what the sync changed');
      }
    };
  } catch {
    return async () => {};
  }
}

/**
 * One reminder a day, at the hour the student chose: what is due tomorrow, or —
 * for a morning reminder — what is due today. True if it was sent.
 */
export async function sendDueReminder(userId: string, now = new Date()): Promise<boolean> {
  if ((await getPushSubscriptions(userId)).length === 0) return false;
  const settings = await getSettings(userId) as Record<string, unknown>;
  if (!wants(settings, 'notifyDue')) return false;
  const chosen = hourSetting(settings, 'notifyDueHour', 16);
  const { hour, date: today } = localTime(zoneOf(settings), now);
  if (hour < chosen || settings.lastDueReminder === today) return false;

  const morning = chosen < 12;
  const date = morning ? today : localTime(zoneOf(settings), new Date(now.getTime() + 24 * 60 * 60 * 1000)).date;
  const [homework, tasks, exams] = await Promise.all([getHomework(userId), getTasks(userId), getExams(userId)]);
  // As on the dashboard, synced assignments aren't the student's own to-dos.
  const due = [
    ...exams.filter((e) => e.date === date),
    ...homework.filter((h) => h.source === 'manual' && !h.completed && h.dueDate === date),
    ...tasks.filter((t) => !t.completed && t.dueDate === date),
  ].map((item) => item.title);
  if (due.length === 0) return false;

  const message = { title: morning ? 'Due today' : 'Due tomorrow', body: list(due), url: '/tasks', tag: 'due' };
  if ((await sendToUser(userId, message)) === 0) return false;
  await setSetting('lastDueReminder', today, userId);
  return true;
}
