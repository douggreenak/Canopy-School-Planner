// Converting a populated database to encrypted student data and back, against a
// real (local, throwaway) database. The point of this file is data loss: every
// stored value must survive the round trip exactly.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise';
import { TEST_DB_URL } from './helpers/env';
import { makeClass } from './helpers/api';
import type { Homework } from '@/types';

type Db = typeof import('@/lib/db');

const DB_NAME = 'canopy_test_enc';
const url = new URL(TEST_DB_URL);
url.pathname = `/${DB_NAME}`;
const ENC_URL = url.toString();

const KEY = 'test-data-key-0123456789-abcdefghijklmnop';
const saved = { url: process.env.DATABASE_URL, key: process.env.DATA_ENCRYPTION_KEY, mode: process.env.DATA_ENCRYPTION_MODE };

/** A fresh copy of the db layer, as a new server instance would have. */
async function boot(key: string | undefined, mode?: 'decrypt'): Promise<Db> {
  vi.resetModules();
  process.env.DATABASE_URL = ENC_URL;
  if (key) process.env.DATA_ENCRYPTION_KEY = key; else delete process.env.DATA_ENCRYPTION_KEY;
  if (mode) process.env.DATA_ENCRYPTION_MODE = mode; else delete process.env.DATA_ENCRYPTION_MODE;
  return import('@/lib/db');
}

let raw: Connection;

const stable = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(stable)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, stable(x)]))
      : v;

/** Every stored value in every table, normalised so column type changes don't matter. */
async function dumpRaw(): Promise<Record<string, string[]>> {
  const [tables] = await raw.query<RowDataPacket[]>(
    `SELECT TABLE_NAME AS t FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME <> 'encryption_meta' ORDER BY 1`, [DB_NAME]);
  const out: Record<string, string[]> = {};
  for (const { t } of tables) {
    const [rows] = await raw.query<RowDataPacket[]>(`SELECT * FROM \`${t}\``);
    out[t] = rows.map((row) => JSON.stringify(Object.keys(row).filter((k) => k !== 'username_enc' && k !== 'row_version').sort().map((k) => {
      let v: unknown = row[k];
      if (v instanceof Date) v = v.toISOString();
      else if (typeof v === 'string' && /^[[{]/.test(v)) { try { v = JSON.parse(v); } catch { /* text */ } }
      else if (typeof v === 'number') v = String(v);
      return [k, stable(v)];
    }))).sort();
  }
  return out;
}

async function snapshot(db: Db, userId: string) {
  return stable(JSON.parse(JSON.stringify({
    dump: await db.getAccountDump(userId),
    credentials: await db.getPowerSchoolCredentials(userId),
    schools: await db.getSchoolAccounts(userId),
    status: await db.getSyncStatus(userId),
    tokens: (await db.listApiTokens(userId)).map((t) => t.name),
    settings: await db.getSettings(userId),
    user: await db.getUserByUsername('jordan.rivera'),
    admin: await db.getUserByUsername('enc-admin'),
    autoSync: await db.getUsersWithAutoSyncEnabled(),
  })));
}

const USER = 'enc-user-1';
const SECRETS = ['jordan.rivera', 'Zebrafish Biology', 'Dr. Quillfeather', 'Room-7741', 'Mitosis lab 🧬', 'private note: see counselor',
  'Ünïcode exam', 'Buy poster board', 'Snow day for Jordan', 'ps.quill.example.edu', 'S9981234', 'hunter2-secret', 'Second Academy', '87.6543'];

function hw(classId: string, over: Partial<Homework> = {}): Homework {
  return {
    id: 'hw-1', classId, title: 'Mitosis lab 🧬', description: 'x'.repeat(20000) + ' é', dueDate: '2026-10-02', completed: false,
    priority: 'high', source: 'powerschool', sourceId: 'asg-1', score: '87/100', scorePercent: 87.6543, category: 'Labs', flags: 'late',
    teacherNote: 'private note: see counselor', stages: [{ id: 's1', label: 'Draft' }], stageId: 's1', dueTiming: 'in_class', ...over,
  } as Homework;
}

async function seed(db: Db) {
  await db.createUser(USER, 'Jordan.Rivera', 'salt:hash');
  await db.createOrUpdateAdminUser('enc-admin', 'salt:adminhash');
  const cls = makeClass(10, 'Zebrafish Biology', [1, 3, 5], '08:00', '09:00', {
    id: 'cls-1', teacher: 'Dr. Quillfeather', room: 'Room-7741', source: 'powerschool', sourceId: 'sec-1', grade: 'B+', gradePercent: 87.6543,
    categoryWeights: { Labs: 40, Tests: 60 }, weightSource: 'manual', dayTimes: { 1: { startTime: '08:00', endTime: '09:00' } },
  });
  await db.addClass(cls, USER);
  await db.addClass(makeClass(2, 'algebra', [2], '10:00', '11:00', { id: 'cls-2' }), USER);
  await db.addHomework(hw('cls-1'), USER);
  await db.addHomework(hw('cls-1', { id: 'hw-2', title: 'Zero score', sourceId: undefined, scorePercent: 0, score: '0', description: '', dueDate: '' }), USER);
  await db.addExam({ id: 'ex-1', classId: 'cls-1', title: 'Ünïcode exam', date: '2026-11-03', startTime: '09:00', endTime: '10:00', location: 'Hall', notes: 'bring ID', weightPercent: 20 }, USER);
  await db.addTask({ id: 'tk-1', title: 'Buy poster board', description: '', dueDate: '2026-10-01', completed: true, priority: 'low', category: 'Errands', classId: 'cls-1' }, USER);
  await db.addDisruption({ id: 'd-1', date: '2026-12-01', type: 'custom', label: 'Snow day for Jordan', periodOverrides: [{ period: 1, startTime: '09:00', endTime: '09:30' }], sourceDayOfWeek: 2 } as never, USER);
  await db.setSettingsBatch([['schoolName', 'Lathrop'], ['lathropMode', 'true'], ['powerschoolAutoSync', '{"enabled":false}'], ['calendarToken', 'cal-token'], ['timezone', '']], USER);
  await db.setPowerSchoolCredentials(USER, 'https://ps.quill.example.edu', 'S9981234', 'hunter2-secret');
  await db.addSchoolAccount(USER, 'Second Academy', 'https://two.example.edu', 'S555', 'hunter2-secret');
  await db.addGradeHistoryEntry(USER, 'cls-1', 87.6543, 'B+', 'S1');
  await db.addSyncLogEntries(USER, [{ syncId: 'sy', entityType: 'homework', entityId: 'hw-1', classId: 'cls-1', label: 'Mitosis lab 🧬', changeType: 'score_changed', detail: '80% → 87%' }]);
  await db.setSyncStatus(USER, { syncId: 'sy', status: 'success', log: ['read Zebrafish Biology'], result: { classes: ['Zebrafish Biology'] }, error: 'Dr. Quillfeather' });
  await db.setGradeSandbox(USER, 'cls-1', { 'asg-1': 95 });
  await db.createApiToken({ id: 'tok-1', userId: USER, name: 'Jordan laptop', tokenHash: 'a'.repeat(64), hint: 'abcd', scope: 'read', kind: 'api', createdAt: Date.now(), expiresAt: Date.now() + 1e9 });
  // Past-year class, filed by the real rollover path.
  await db.syncClassesFromSource('powerschool', [makeClass(1, 'Old Chemistry', [1], '08:00', '09:00', { id: 'old', source: 'powerschool', sourceId: 'old-1', semester: 'S0' })], 'enc-user-2');
  await db.syncClassesFromSource('powerschool', [makeClass(1, 'New Chemistry', [1], '08:00', '09:00', { id: 'new', source: 'powerschool', sourceId: 'new-1', semester: 'S0' })], 'enc-user-2');
  // Rows written by older code: plaintext username setting, legacy types.
  await raw.query(`INSERT INTO settings (user_id, \`key\`, value) VALUES ('legacy', 'powerschoolUsername', 'legacy-plain-id')`);
}

beforeAll(async () => {
  const admin = await mysql.createConnection(TEST_DB_URL);
  await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME}`);
  await admin.query(`CREATE DATABASE ${DB_NAME} CHARACTER SET utf8mb4`);
  await admin.end();
  raw = await mysql.createConnection(ENC_URL);
});

afterAll(async () => {
  await raw.query(`DROP DATABASE IF EXISTS ${DB_NAME}`);
  await raw.end();
  for (const [name, value] of [['DATABASE_URL', saved.url], ['DATA_ENCRYPTION_KEY', saved.key], ['DATA_ENCRYPTION_MODE', saved.mode]] as const) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
});

describe('encrypting an existing database', () => {
  let original: Awaited<ReturnType<typeof snapshot>>;
  let originalRaw: Record<string, string[]>;

  it('starts from a populated plain-text database', async () => {
    const db = await boot(undefined);
    await db.initializeDatabase();
    await seed(db);
    original = await snapshot(db, USER);
    originalRaw = await dumpRaw();
    expect(JSON.stringify(originalRaw)).toContain('Zebrafish Biology');
  });

  it('encrypts everything, and the app reads back exactly what it had', async () => {
    const db = await boot(KEY);
    await db.initializeDatabase();
    const status = await db.getEncryptionStatus();
    expect(status.plaintext).toBe(0);
    expect(status.encrypted).toBeGreaterThan(40);
    const stored = JSON.stringify(await dumpRaw());
    for (const secret of SECRETS) expect(stored, secret).not.toContain(secret);
    expect(stored).not.toContain('legacy-plain-id');
    expect(await snapshot(db, USER)).toEqual(original);
    expect((await db.getArchivedClasses('enc-user-2')).map((c) => c.name)).toEqual(['Old Chemistry']);
  });

  it('skips the full re-scan right after a complete pass', async () => {
    const db = await boot(KEY);
    await db.initializeDatabase();
    const [[m]] = await raw.query<RowDataPacket[]>(`SELECT COUNT(*) AS n FROM encryption_meta WHERE name LIKE 'converted:%'`);
    expect(Number(m.n)).toBe(1);
  });

  it('is safe to run again: nothing is encrypted twice', async () => {
    const before = await dumpRaw();
    const db = await boot(KEY);
    await db.initializeDatabase();
    expect(await dumpRaw()).toEqual(before);
  });

  it('refuses a wrong or missing key without changing a single value', async () => {
    const before = await dumpRaw();
    for (const key of ['a-completely-different-key-000000000000', undefined, 'short']) {
      const db = await boot(key);
      await expect(db.initializeDatabase()).rejects.toThrow(/DATA_ENCRYPTION_KEY/);
      await expect(db.getClasses(USER)).rejects.toThrow(/DATA_ENCRYPTION_KEY/);
      await expect(db.addClass(makeClass(1, 'Nope', [1]), USER)).rejects.toThrow(/DATA_ENCRYPTION_KEY/);
      const outage = await db.getClasses(USER).catch((e) => db.isDbUnavailable(e));
      expect(outage).toBe(true);
    }
    expect(await dumpRaw()).toEqual(before);
  });

  it('finishes an interrupted or mixed conversion on the next start', async () => {
    await raw.query(`UPDATE classes SET name = 'written by an old instance' WHERE id = 'cls-2'`);
    await raw.query(`INSERT INTO users (id, username, password_hash) VALUES ('late', 'late.signup', 'x:y')`);
    // The full re-scan is skipped for a few hours after a complete pass; pretend that time has passed.
    await raw.query(`DELETE FROM encryption_meta WHERE name LIKE 'converted:%'`);
    const db = await boot(KEY);
    expect((await db.getClasses(USER)).map((c) => c.name)).toContain('written by an old instance');
    expect((await db.getEncryptionStatus()).plaintext).toBe(0);
    expect((await db.getUserByUsername('Late.Signup'))?.username).toBe('late.signup');
    await db.updateClass({ ...(await db.getClassById('cls-2', USER))!, name: 'algebra' }, USER);
  });

  it('will not serve a value moved to another row', async () => {
    const [[a]] = await raw.query<RowDataPacket[]>(`SELECT name FROM classes WHERE id = 'cls-1'`);
    const [[b]] = await raw.query<RowDataPacket[]>(`SELECT name FROM archived_classes LIMIT 1`);
    await raw.query(`UPDATE classes SET name = ? WHERE id = 'cls-2'`, [b.name]);
    const db = await boot(KEY);
    await expect(db.getClasses(USER)).rejects.toThrow(/decrypt/);
    await raw.query(`UPDATE classes SET name = ? WHERE id = 'cls-2'`, [a.name]); // same owner and column: allowed
    await expect(db.getClasses(USER)).resolves.toHaveLength(2);
    await db.updateClass({ ...(await db.getClassById('cls-2', USER))!, name: 'algebra' }, USER);
  });

  it('keeps sync, sorting, sign-in and account deletion working', async () => {
    const db = await boot(KEY);
    expect((await db.getClasses(USER)).map((c) => c.period)).toEqual([2, 10]);
    const [bio] = (await db.getClasses(USER)).filter((c) => c.id === 'cls-1');
    const result = await db.syncClassesFromSource('powerschool', [{ ...bio, id: 'incoming', gradePercent: 91, grade: 'A-' }], USER, 'sync-2');
    expect(result).toMatchObject({ added: 0, updated: 1, removed: 0 });
    const hwResult = await db.syncHomeworkFromSource('powerschool', [hw('cls-1', { id: 'incoming-hw', scorePercent: 99 })], USER, 'sync-2');
    expect(hwResult).toMatchObject({ added: 0, updated: 1 });
    expect((await db.getHomework(USER)).find((h) => h.id === 'hw-1')?.scorePercent).toBe(99);
    expect((await db.getEncryptionStatus()).plaintext).toBe(0);
    await db.createUser('gone', 'short.lived', 'x:y');
    await db.deleteUserAndAllData('gone');
    expect(await db.getUserByUsername('short.lived')).toBeNull();
  });

  it('decrypts back to plain text exactly, so old code can be restored', async () => {
    // Fresh copy of the starting data, encrypted then decrypted with nothing in between.
    await raw.query(`DROP DATABASE ${DB_NAME}`);
    await raw.query(`CREATE DATABASE ${DB_NAME} CHARACTER SET utf8mb4`);
    await raw.query(`USE ${DB_NAME}`);
    const plain = await boot(undefined);
    await plain.initializeDatabase();
    await seed(plain);
    const before = await dumpRaw();
    const beforeSnapshot = await snapshot(plain, USER);
    await (await boot(KEY)).initializeDatabase();
    await (await boot(KEY, 'decrypt')).initializeDatabase();
    expect(await dumpRaw()).toEqual(before);
    const after = await boot(undefined);
    await after.initializeDatabase();
    expect(await snapshot(after, USER)).toEqual(beforeSnapshot);
  });

  it('converts many rows in batches without skipping or mixing any up', async () => {
    const db = await boot(undefined);
    await db.initializeDatabase();
    // Uneven rows (some columns empty, some large) across several batches.
    const rows = Array.from({ length: 450 }, (_, i) => [
      `bulk-${i}`, `bulk-user-${i % 3}`, `cls-${i}`, `title ${i} é`, i % 3 ? `note ${i}` : '', i % 7 ? null : 'y'.repeat(30_000) + i,
    ]);
    await raw.query('INSERT INTO homework (id, user_id, class_id, title, description, teacher_note) VALUES ?', [rows]);
    const read = async () => {
      const [r] = await raw.query<RowDataPacket[]>(`SELECT id, title, description, teacher_note FROM homework WHERE id LIKE 'bulk-%' ORDER BY id`);
      return r.map((x) => [x.id, x.title, x.description, x.teacher_note]);
    };
    const before = await read();
    const enc = await boot(KEY);
    await enc.initializeDatabase();
    expect((await enc.getEncryptionStatus()).plaintext).toBe(0);
    const titles = (await enc.getHomework('bulk-user-1')).map((h) => `${h.id}|${h.title}`).sort();
    expect(titles).toEqual(rows.filter((r) => r[1] === 'bulk-user-1').map((r) => `${r[0]}|${r[3]}`).sort());
    await (await boot(KEY, 'decrypt')).initializeDatabase();
    expect(await read()).toEqual(before);
  });
});
