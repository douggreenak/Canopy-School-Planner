import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SchoolClass, Homework } from '@/types';

const db = vi.hoisted(() => ({
  getClasses: vi.fn(), getHomework: vi.fn(), getTasks: vi.fn(), getExams: vi.fn(), getSettings: vi.fn(), setSetting: vi.fn(),
  getPushSubscriptions: vi.fn(), deletePushSubscription: vi.fn(async () => {}), getVapidKeys: vi.fn(async () => ({ publicKey: 'p', privateKey: 's' })),
}));
const send = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db', () => db);
vi.mock('web-push', () => ({ default: { sendNotification: send } }));

const { changeMessages, sendDueReminder, sendToUser, tomorrowIn } = await import('./notifications');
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

describe('changeMessages', () => {
  const before = { classes: [cls(90)], homework: [work('Quiz'), work('Lab', { scorePercent: 80 })] };
  const after = { classes: [cls(85)], homework: [work('Quiz', { flags: 'Missing' }), work('Lab', { scorePercent: 80 })] };

  it('reports new grades and newly missing work, without any scores', () => {
    const messages = changeMessages(before, after, ALL);
    expect(messages.map((m) => [m.title, m.body])).toEqual([['New grades', 'Math'], ['Marked missing', 'Quiz']]);
    expect(JSON.stringify(messages)).not.toMatch(/\d\d%|85|90/);
  });

  it('sends only what was switched on, and nothing about no change or a first sync', () => {
    expect(changeMessages(before, after, {})).toEqual([]);
    expect(changeMessages(before, after, { notifyMissing: 'true' }).map((m) => m.tag)).toEqual(['missing']);
    expect(changeMessages(before, after, { notifyGrades: 'false', notifyMissing: 'false' })).toEqual([]);
    expect(changeMessages(after, after, ALL)).toEqual([]);
    expect(changeMessages({ classes: [], homework: [] }, after, ALL)).toEqual([]);
  });
});

describe('due reminders', () => {
  const evening = new Date('2026-09-11T01:00:00Z'); // 5 PM on the 10th in Alaska

  it('works out tomorrow in the student’s timezone', () => {
    expect(tomorrowIn('America/Anchorage', evening)).toBe('2026-09-11');
    expect(tomorrowIn('not/a-zone', evening)).toBe('2026-09-11');
  });

  it('sends once a day, only when something is due', async () => {
    expect(await sendDueReminder('u', evening)).toBe(true);
    expect(JSON.parse(send.mock.calls[0][1])).toMatchObject({ title: 'Due tomorrow', body: 'Essay' });
    expect(db.setSetting).toHaveBeenCalledWith('lastDueReminder', '2026-09-11', 'u');

    db.getSettings.mockResolvedValue({ ...ALL, lastDueReminder: '2026-09-11' });
    expect(await sendDueReminder('u', evening)).toBe(false);
    db.getSettings.mockResolvedValue({});
    expect(await sendDueReminder('u', evening)).toBe(false); // not switched on
    db.getSettings.mockResolvedValue(ALL);
    db.getTasks.mockResolvedValue([]);
    expect(await sendDueReminder('u', evening)).toBe(false);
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
