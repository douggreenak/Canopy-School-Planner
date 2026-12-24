import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SchoolClass, Homework } from '@/types';

const db = vi.hoisted(() => ({
  getClasses: vi.fn(), getHomework: vi.fn(), getTasks: vi.fn(), getExams: vi.fn(), getSettings: vi.fn(), setSetting: vi.fn(),
  getPushSubscriptions: vi.fn(), getQueuedPush: vi.fn(), setQueuedPush: vi.fn(), deleteQueuedPush: vi.fn(), deletePushSubscription: vi.fn(async () => {}), getVapidKeys: vi.fn(async () => ({ publicKey: 'p', privateKey: 's' })),
}));
const send = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db', () => db);
vi.mock('web-push', () => ({ default: { sendNotification: send } }));

const { findChanges, changeMessage, sendDueReminder, sendHeld, sendToUser, localTime, isHeld } = await import('./notifications');
const { isPushEndpoint } = await import('./pushEndpoint');

const cls = (grade: number) => ({ id: 'c', sourceId: 'math', name: 'Math', source: 'powerschool', gradePercent: grade }) as SchoolClass;
const ALL = { notifyGrades: 'true', notifyMissing: 'true', notifyDue: 'true' };
const work = (title: string, extra: Partial<Homework> = {}) => ({ id: title, sourceId: title, classId: 'c', title, source: 'powerschool', completed: false, ...extra }) as Homework;

beforeEach(() => {
  vi.clearAllMocks();
  db.getPushSubscriptions.mockResolvedValue([{ endpoint: 'https://fcm.googleapis.com/a', p256dh: 'k', auth: 'a' }]);
  db.getSettings.mockResolvedValue({ ...ALL, timezone: 'America/Anchorage' });
  db.getHomework.mockResolvedValue([]);
  db.getExams.mockResolvedValue([]);
  db.getTasks.mockResolvedValue([{ title: 'Essay', dueDate: '2026-09-11', completed: false }]);
  send.mockResolvedValue({});
});

describe('findChanges', () => {
  const before = { classes: [cls(90)], homework: [work('Quiz'), work('Lab', { scorePercent: 80 })] };
  const after = { classes: [cls(85)], homework: [work('Quiz', { flags: 'Missing' }), work('Lab', { scorePercent: 80 })] };

  it('reports new grades and newly missing work, without any scores', () => {
    const messages = findChanges(before, after, ALL).map(changeMessage);
    expect(messages.map((m) => [m.title, m.body])).toEqual([['New grades', 'Math'], ['Marked missing', 'Quiz']]);
    expect(JSON.stringify(messages)).not.toMatch(/\d\d%|85|90/);
  });

  it('sends only what was switched on, and nothing about no change or a first sync', () => {
    expect(findChanges(before, after, {})).toEqual([]);
    expect(findChanges(before, after, { notifyMissing: 'true' }).map((m) => m.tag)).toEqual(['missing']);
    expect(findChanges(before, after, { notifyGrades: 'false', notifyMissing: 'false' })).toEqual([]);
    expect(findChanges(after, after, ALL)).toEqual([]);
    expect(findChanges({ classes: [], homework: [] }, after, ALL)).toEqual([]);
  });
});

describe('due reminders', () => {
  const evening = new Date('2026-09-11T01:00:00Z'); // 5 PM on the 10th in Alaska

  it('works out the time where the student is', () => {
    expect(localTime('America/Anchorage', evening)).toEqual({ hour: 17, date: '2026-09-10' });
    expect(localTime('not/a-zone', evening)).toEqual({ hour: 17, date: '2026-09-10' });
  });

  it('sends once a day, from the chosen hour, only when something is due', async () => {
    expect(await sendDueReminder('u', evening)).toBe(true);
    expect(JSON.parse(send.mock.calls[0][1])).toMatchObject({ title: 'Due tomorrow', body: 'Essay' });
    expect(db.setSetting).toHaveBeenCalledWith('lastDueReminder', '2026-09-10', 'u');

    db.getSettings.mockResolvedValue({ ...ALL, lastDueReminder: '2026-09-10' });
    expect(await sendDueReminder('u', evening)).toBe(false);
    db.getSettings.mockResolvedValue({ ...ALL, notifyDueHour: '19' });
    expect(await sendDueReminder('u', evening)).toBe(false); // too early
    db.getSettings.mockResolvedValue({});
    expect(await sendDueReminder('u', evening)).toBe(false); // not switched on
  });

  it('talks about today when the reminder is a morning one', async () => {
    db.getSettings.mockResolvedValue({ ...ALL, notifyDueHour: '7' });
    expect(await sendDueReminder('u', new Date('2026-09-11T15:30:00Z'))).toBe(true);
    expect(JSON.parse(send.mock.calls[0][1])).toMatchObject({ title: 'Due today', body: 'Essay' });
  });
});

describe('holding grade alerts overnight', () => {
  const night = new Date('2026-09-10T12:00:00Z'); // 4 AM in Alaska
  const morning = new Date('2026-09-10T15:30:00Z'); // 7:30 AM

  it('holds until the chosen hour unless told to send right away', () => {
    expect(isHeld({}, night)).toBe(true);
    expect(isHeld({}, morning)).toBe(false);
    expect(isHeld({ notifyGradesAfter: '9' }, morning)).toBe(true);
    expect(isHeld({ notifyGradesAfter: 'any' }, night)).toBe(false);
  });

  it('sends what was held once it is morning', async () => {
    db.getQueuedPush.mockResolvedValue([{ tag: 'grades', names: ['Math'] }]);
    expect(await sendHeld('u', night)).toBe(0);
    expect(send).not.toHaveBeenCalled();
    expect(await sendHeld('u', morning)).toBe(1);
    expect(db.deleteQueuedPush).toHaveBeenCalledWith('u', 'grades');
    expect(JSON.parse(send.mock.calls[0][1])).toMatchObject({ title: 'New grades', body: 'Math' });
  });
});

describe('sending', () => {
  it('forgets a subscription the browser has dropped', async () => {
    send.mockRejectedValue({ statusCode: 410 });
    expect(await sendToUser('u', { title: 't', body: 'b', url: '/', tag: 't' })).toBe(0);
    expect(db.deletePushSubscription).toHaveBeenCalledWith('u', 'https://fcm.googleapis.com/a');
  });

  it('only posts to real push services', () => {
    expect(isPushEndpoint('https://web.push.apple.com/abc')).toBe(true);
    expect(isPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/x')).toBe(true);
    for (const bad of ['http://fcm.googleapis.com/a', 'https://fcm.googleapis.com.evil.example/a', 'https://localhost/a', 'https://169.254.169.254/', 'https://fcm.googleapis.com:8443/a', 42]) {
      expect(isPushEndpoint(bad), String(bad)).toBe(false);
    }
  });
});
