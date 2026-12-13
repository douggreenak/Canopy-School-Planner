// Pretend-grade storage and the full-account export / import, against the real
// server and a real (throwaway) database.
import { describe, it, expect } from 'vitest';
import { register, client, makeClass, type Session, userId } from './helpers/api';
import { testDb } from './helpers/db';
import type { Homework } from '@/types';

let hwSeq = 0;
function makeHw(classId: string, over: Partial<Homework> = {}): Homework {
  return {
    id: `hw-${Date.now().toString(36)}-${hwSeq++}`, classId, title: 'Unit test', description: '', dueDate: '2026-12-01',
    completed: false, priority: 'medium', source: 'powerschool', category: 'Tests', score: '80/100', scorePercent: 80, ...over,
  };
}

async function seed(s: Session) {
  const c = client(s);
  const cls = makeClass(1, 'AP Chemistry', [1, 3], '08:00', '09:00', { source: 'powerschool', sourceId: 'ps-1', categoryWeights: { Tests: 70, Homework: 30 }, gradePercent: 84 });
  expect((await c.post('/api/classes', cls)).status).toBe(200);
  const a = makeHw(cls.id, { sourceId: 'src-a' });
  const b = makeHw(cls.id, { title: 'Worksheet', category: 'Homework', score: '9/10', scorePercent: 90 }); // no sourceId
  for (const h of [a, b]) expect((await c.post('/api/homework', h)).status).toBe(200);
  return { cls, a, b };
}

const exportOf = async (s: Session, password = s.password) =>
  client(s).post('/api/backup', { action: 'export', password });

describe('grade sandbox (pretend grades)', () => {
  it('saves, returns and resets pretend grades, and only for your own classes', async () => {
    const s = await register();
    const other = await register();
    const { cls, a } = await seed(s);
    const c = client(s);

    expect(await c.get('/api/grade-sandbox')).toEqual({});
    expect((await c.put('/api/grade-sandbox', { classId: cls.id, overrides: { [a.sourceId!]: 100 } })).status).toBe(200);
    expect(await c.get('/api/grade-sandbox')).toEqual({ [cls.id]: { 'src-a': 100 } });

    // someone else's class, junk values
    expect((await client(other).put('/api/grade-sandbox', { classId: cls.id, overrides: { x: 1 } })).status).toBe(404);
    expect(await client(other).get('/api/grade-sandbox')).toEqual({});
    expect((await c.put('/api/grade-sandbox', { classId: cls.id, overrides: { x: 'high' } })).status).toBe(400);
    expect((await c.put('/api/grade-sandbox', { classId: cls.id, overrides: { x: -5 } })).status).toBe(400);
    expect((await fetch(new URL('/api/grade-sandbox', (await import('./helpers/env')).BASE))).status).toBe(401);

    expect((await c.del(`/api/grade-sandbox?classId=${cls.id}`)).status).toBe(200);
    expect(await c.get('/api/grade-sandbox')).toEqual({});
  });

  it('never changes the real assignments', async () => {
    const s = await register();
    const { cls, a } = await seed(s);
    const c = client(s);
    await c.put('/api/grade-sandbox', { classId: cls.id, overrides: { 'src-a': 0 } });
    const hw = await c.get<Homework[]>('/api/homework');
    expect(hw.find((h) => h.id === a.id)?.scorePercent).toBe(80);
  });
});

describe('backup export', () => {
  it('needs the password, and contains data but never a password', async () => {
    const s = await register();
    const { cls } = await seed(s);
    await client(s).put('/api/grade-sandbox', { classId: cls.id, overrides: { 'src-a': 95 } });
    const db = await testDb();
    await db.query('INSERT INTO settings (user_id, `key`, value) VALUES (?, ?, ?)', [await userId(s), 'powerschoolUrl', 'https://ps.example.edu']);
    await db.query('INSERT INTO settings (user_id, `key`, value) VALUES (?, ?, ?)', [await userId(s), 'powerschoolPassword', 'SUPER-SECRET-CIPHERTEXT']);
    await db.query('INSERT INTO settings (user_id, `key`, value) VALUES (?, ?, ?)', [await userId(s), 'powerschoolUsername', 'student123']);
    await db.end();

    expect((await exportOf(s, 'wrong-password-1')).status).toBe(401);
    expect((await fetch(new URL('/api/backup', (await import('./helpers/env')).BASE), { method: 'POST', body: '{}' })).status).toBe(401);

    const res = await exportOf(s);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toMatch(/canopy-backup-\d{4}-\d{2}-\d{2}\.json/);
    const text = await res.text();
    const file = JSON.parse(text);
    expect(file.format).toBe('canopy-backup');
    expect(file.classes).toHaveLength(1);
    expect(file.homework).toHaveLength(2);
    expect(file.gradeSandbox[cls.id]).toEqual({ 'src-a': 95 });
    expect(file.powerschool).toEqual({ url: 'https://ps.example.edu', username: 'student123' });
    expect(text).not.toContain('SUPER-SECRET-CIPHERTEXT');
    expect(text).not.toContain(s.password);
    expect(text).not.toMatch(/password_hash|passwordHash|"powerschoolPassword"/);
  });
});

describe('backup import', () => {
  it('erases the account and restores the backup, keeping pretend grades attached to the right assignments', async () => {
    const s = await register();
    const { cls, a, b } = await seed(s);
    const c = client(s);
    await c.put('/api/grade-sandbox', { classId: cls.id, overrides: { 'src-a': 99, [b.id]: 50 } });
    const file = JSON.parse(await (await exportOf(s)).text());

    // Change things after the backup, then restore.
    await c.post('/api/classes', makeClass(2, 'Extra Class', [2], '10:00', '11:00'));
    await c.del(`/api/homework?id=${a.id}`).catch(() => {});

    expect((await c.post('/api/backup', { action: 'import', password: 'wrong-password-1', backup: file })).status).toBe(401);
    expect((await c.post('/api/backup', { action: 'import', password: s.password, backup: { format: 'nope' } })).status).toBe(400);
    expect((await c.post('/api/backup', { action: 'import', password: s.password, backup: { ...file, version: 99 } })).status).toBe(400);

    const res = await c.post('/api/backup', { action: 'import', password: s.password, backup: file });
    expect(res.status).toBe(200);

    const classes = await c.get<{ id: string; name: string }[]>('/api/classes');
    expect(classes.map((x) => x.name)).toEqual(['AP Chemistry']); // the extra class is gone
    const hw = await c.get<Homework[]>('/api/homework');
    expect(hw.map((h) => h.title).sort()).toEqual(['Unit test', 'Worksheet']);
    expect(hw.every((h) => h.classId === classes[0].id)).toBe(true);

    // ids are fresh, but pretend grades still point at the same assignments
    const newB = hw.find((h) => h.title === 'Worksheet')!;
    expect(newB.id).not.toBe(b.id);
    const sandbox = await c.get<Record<string, Record<string, number>>>('/api/grade-sandbox');
    expect(sandbox[classes[0].id]).toEqual({ 'src-a': 99, [newB.id]: 50 });
  });

  it('can restore another account\'s backup without touching that account', async () => {
    const owner = await register();
    const { cls } = await seed(owner);
    const file = JSON.parse(await (await exportOf(owner)).text());

    const other = await register();
    await client(other).post('/api/classes', makeClass(5, 'Other Class', [1], '08:00', '09:00'));
    const res = await client(other).post('/api/backup', { action: 'import', password: other.password, backup: file });
    expect(res.status).toBe(200);

    const theirs = await client(other).get<{ id: string; name: string }[]>('/api/classes');
    expect(theirs.map((x) => x.name)).toEqual(['AP Chemistry']);
    expect(theirs[0].id).not.toBe(cls.id);
    // the original owner is untouched
    const mine = await client(owner).get<{ id: string }[]>('/api/classes');
    expect(mine.map((x) => x.id)).toEqual([cls.id]);
    expect(await client(owner).get<Homework[]>('/api/homework')).toHaveLength(2);
  });

  it('asks for the PowerSchool password when the backup had PowerSchool, and stores it encrypted', async () => {
    const s = await register();
    await seed(s);
    const db = await testDb();
    await db.query('INSERT INTO settings (user_id, `key`, value) VALUES (?, ?, ?)', [await userId(s), 'powerschoolUrl', 'https://ps.example.edu']);
    await db.query('INSERT INTO settings (user_id, `key`, value) VALUES (?, ?, ?)', [await userId(s), 'powerschoolUsername', 'student123']);
    const file = JSON.parse(await (await exportOf(s)).text());
    const c = client(s);

    const missing = await c.post('/api/backup', { action: 'import', password: s.password, backup: file });
    expect(missing.status).toBe(400);
    expect((await missing.json()).code).toBe('powerschool_password_required');
    // nothing was erased by the refused import
    expect(await c.get<unknown[]>('/api/classes')).toHaveLength(1);

    const ok = await c.post('/api/backup', { action: 'import', password: s.password, backup: file, powerschoolPassword: 'my-ps-password' });
    expect(ok.status).toBe(200);
    const [rows] = await db.query('SELECT `key`, value FROM settings WHERE user_id = ? AND `key` LIKE ?', [await userId(s), 'powerschool%']) as unknown as [{ key: string; value: string }[]];
    const byKey = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    if (process.env.DATA_ENCRYPTION_KEY) expect(byKey.powerschoolUrl).toMatch(/^cnp1:/);
    else expect(byKey.powerschoolUrl).toBe('https://ps.example.edu');
    expect((await c.get<{ powerschoolUrl: string }>('/api/setup')).powerschoolUrl).toBe('https://ps.example.edu');
    expect(byKey.powerschoolPassword).toBeTruthy();
    expect(byKey.powerschoolPassword).not.toContain('my-ps-password');
    expect(byKey.powerschoolUsername).not.toBe('student123'); // stored encrypted again

    // skipping is allowed: no password gets stored
    const skip = await c.post('/api/backup', { action: 'import', password: s.password, backup: file, skipPowerschool: true });
    expect(skip.status).toBe(200);
    const [after] = await db.query('SELECT `key` FROM settings WHERE user_id = ? AND `key` = ?', [await userId(s), 'powerschoolPassword']) as unknown as [unknown[]];
    expect(after).toHaveLength(0);
    await db.end();
  });
});
