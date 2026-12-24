// Additional schools and sync safety, against the local test database.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import './helpers/env';
import { makeClass } from './helpers/api';
import { testDb } from './helpers/db';
import type { Homework } from '@/types';

type Db = typeof import('@/lib/db');
let db: Db;
const userId = `multi-user-${Date.now().toString(36)}`;

beforeAll(async () => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL; // guarded by helpers/env
  db = await import('@/lib/db');
  await db.initializeDatabase();
  await db.createUser(userId, userId, 'x');
});

afterAll(async () => { await db.deleteUserAndAllData(userId); });

const ps = (name: string, sourceId: string, period: number) =>
  makeClass(period, name, [1], '08:00', '09:00', { source: 'powerschool', sourceId });
const essay = (classId: string): Homework => ({
  id: `hw-${classId}`, classId, title: 'Essay', description: '', dueDate: '2026-12-01',
  completed: false, priority: 'medium', source: 'powerschool', sourceId: 'a1',
});
const scrapeSecond = () => {
  const c = { ...ps('Welding', 'w1', 2), id: `scraped-${Math.random().toString(36).slice(2)}` };
  return { classes: [c], homework: [{ ...essay(c.id), id: `hw-${c.id}` }] };
};
const names = async () => (await db.getClasses(userId)).map((c) => c.name).sort();
const second = async () => {
  const cls = (await db.getClasses(userId)).find((c) => c.name === 'Welding')!;
  return { cls, hw: (await db.getHomework(userId)).filter((h) => h.classId === cls.id) };
};

describe('additional schools', () => {
  it('survives the primary sync and keeps the student’s changes across re-syncs', async () => {
    const primary = ps('Math', 'm1', 1);
    await db.syncClassesFromSource('powerschool', [primary], userId);
    const first = scrapeSecond();
    await db.replaceSchoolAccountData(userId, 'Second School', first.classes, first.homework);

    const result = await db.syncClassesFromSource('powerschool', [primary], userId);
    expect(result.removed).toBe(0);
    await db.syncHomeworkFromSource('powerschool', [], userId);
    expect(await names()).toEqual(['Math', 'Welding']);
    expect((await second()).hw).toHaveLength(1);

    const before = await second();
    await db.updateHomework({ ...before.hw[0], completed: true }, userId);
    const again = scrapeSecond();
    await db.replaceSchoolAccountData(userId, 'Second School', again.classes, again.homework);
    const after = await second();
    expect(after.cls.id).toBe(before.cls.id);
    expect(after.hw).toHaveLength(1);
    expect(after.hw[0].completed).toBe(true);

    await db.replaceSchoolAccountData(userId, 'Second School', [], []);
    expect(await names()).toEqual(['Math', 'Welding']);
  });
});

describe('attendance', () => {
  it('saves what a sync read, updates it, and keeps it when a sync reads none', async () => {
    const art = ps('Art', 'art1', 3);
    const counts = async () => {
      const c = (await db.getClasses(userId)).find((x) => x.name === 'Art')!;
      return [c.absences, c.tardies];
    };
    await db.syncClassesFromSource('powerschool', [{ ...art, absences: 2, tardies: 0 }], userId);
    expect(await counts()).toEqual([2, 0]);
    await db.syncClassesFromSource('powerschool', [{ ...art, absences: 3, tardies: 1 }], userId);
    expect(await counts()).toEqual([3, 1]);
    await db.syncClassesFromSource('powerschool', [art], userId);
    expect(await counts()).toEqual([3, 1]);
  });
});

describe('sync safety', () => {
  it('writes nothing when one write in the batch fails', async () => {
    const insert = (id: string) => ({
      sql: 'INSERT INTO grade_sandbox (user_id, class_id, overrides, updated_at) VALUES (?, ?, ?, ?)',
      params: [userId, id, '{}', 0],
    });
    await expect(db.runWrites([insert('one'), insert('one')])).rejects.toThrow();
    const conn = await testDb();
    try {
      const [rows] = await conn.query('SELECT 1 FROM grade_sandbox WHERE user_id = ?', [userId]);
      expect(rows).toEqual([]);
    } finally { await conn.end(); }
  });

  it('holds the lock until its owner releases it or it goes stale', async () => {
    expect(await db.tryAcquireSyncLock(userId, 'a')).toBe(true);
    expect(await db.tryAcquireSyncLock(userId, 'b')).toBe(false);
    await db.releaseSyncLock(userId, 'b');
    expect(await db.tryAcquireSyncLock(userId, 'b')).toBe(false);
    const conn = await testDb();
    try {
      await conn.query('UPDATE powerschool_sync_lock SET acquired_at = acquired_at - INTERVAL 11 MINUTE WHERE user_id = ?', [userId]);
    } finally { await conn.end(); }
    expect(await db.tryAcquireSyncLock(userId, 'b')).toBe(true);
    await db.releaseSyncLock(userId, 'b');
  });
});
