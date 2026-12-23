// Grade history stores changes only, against a real database.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import './helpers/env';
import { testDb } from './helpers/db';

type Db = typeof import('@/lib/db');
let db: Db;
const userId = `history-user-${Date.now().toString(36)}`;

beforeAll(async () => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL; // guarded by helpers/env
  db = await import('@/lib/db');
  await db.initializeDatabase();
  await db.createUser(userId, userId, 'x');
});

afterAll(async () => { await db.deleteUserAndAllData(userId); });

const snap = (gradePercent: number, letter = 'B') => [{ classId: 'c1', gradePercent, letter, semester: 'S1' }];
const count = async () => (await db.getGradeHistory(userId)).length;

/** Move what's stored into the past, so the next snapshot is strictly newer. */
async function age(interval: string) {
  const conn = await testDb();
  try {
    await conn.query(`UPDATE grade_history SET captured_at = captured_at - INTERVAL ${interval} WHERE user_id = ?`, [userId]);
  } finally {
    await conn.end();
  }
}

describe('grade history', () => {
  it('adds a row only when the grade changes, or a new school year starts', async () => {
    await db.addGradeHistoryEntries(userId, snap(85.123456));
    await age('1 DAY');
    await db.addGradeHistoryEntries(userId, snap(85.123456));
    expect(await count()).toBe(1);

    await db.addGradeHistoryEntries(userId, snap(90, 'A-'));
    expect(await count()).toBe(2);

    await age('1 DAY');
    await db.addGradeHistoryEntries(userId, snap(85.123456)); // back to an earlier grade
    expect(await count()).toBe(3);

    await age('2 YEAR');
    await db.addGradeHistoryEntries(userId, snap(85.123456));
    expect(await count()).toBe(4);
  });
});
