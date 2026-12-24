// ============================================================
// Converts an existing database to (or back from) encrypted student data.
//
// Safe to run repeatedly and to interrupt: each write is one atomic UPDATE,
// rows already converted are skipped, and readers accept a mix of plain and
// encrypted values. Columns are widened before anything is encrypted, so a
// ciphertext can never be truncated.
// ============================================================
import type { Pool, RowDataPacket, ResultSetHeader, QueryValues } from 'mysql2/promise';
import {
  DataKeyError, cipherPrefixPattern, decryptValue, encryptValue, fieldContext, usernameToken,
} from '@/lib/dataCrypto';

interface TableSpec {
  /** Columns that identify one row. */
  key: string[];
  /** Columns holding student data. */
  columns: string[];
}

/** Everything that is encrypted. `users.username` is handled separately (it needs a lookup token). */
export const ENCRYPTED_COLUMNS: Record<string, TableSpec> = {
  classes: { key: ['id'], columns: ['name', 'teacher', 'room', 'period', 'start_time', 'end_time', 'days', 'day_times', 'semester', 'source_id', 'grade', 'grade_percent', 'category_weights', 'school_name', 'target_percent', 'absences', 'tardies'] },
  homework: { key: ['id'], columns: ['title', 'description', 'due_date', 'source_id', 'score', 'category', 'flags', 'score_percent', 'stages', 'teacher_note'] },
  exams: { key: ['id'], columns: ['title', 'date', 'start_time', 'end_time', 'location', 'notes', 'weight_percent'] },
  tasks: { key: ['id'], columns: ['title', 'description', 'due_date', 'category', 'stages'] },
  disruptions: { key: ['id'], columns: ['date', 'end_date', 'label', 'period_overrides', 'source_day_of_week'] },
  settings: { key: ['user_id', 'key'], columns: ['value'] },
  school_accounts: { key: ['id'], columns: ['school_name', 'url', 'username', 'password'] },
  grade_history: { key: ['id'], columns: ['grade_percent', 'letter', 'semester'] },
  archived_classes: { key: ['id'], columns: ['name', 'teacher', 'period', 'grade', 'grade_percent', 'school_year'] },
  grade_sandbox: { key: ['user_id', 'class_id'], columns: ['overrides'] },
  sync_log: { key: ['id'], columns: ['label', 'detail'] },
  powerschool_sync_status: { key: ['user_id'], columns: ['log', 'result', 'error'] },
  api_tokens: { key: ['id'], columns: ['name'] },
  sessions: { key: ['id'], columns: ['device'] },
  push_queue: { key: ['user_id', 'tag'], columns: ['names'] },
  push_subscriptions: { key: ['id'], columns: ['endpoint', 'p256dh', 'auth'] },
};

const KEY_CHECK = 'key_check';
const KEY_CHECK_PLAINTEXT = 'canopy';

const q = (name: string) => `\`${name}\``;

async function select(pool: Pool, sql: string, params: unknown[] = []): Promise<RowDataPacket[]> {
  const [rows] = await pool.query<RowDataPacket[]>(sql, params as QueryValues[]);
  return rows;
}

async function update(pool: Pool, sql: string, params: unknown[]): Promise<number> {
  const [res] = await pool.query<ResultSetHeader>(sql, params as QueryValues[]);
  return res.affectedRows;
}

async function readKeyCheck(pool: Pool): Promise<string | null> {
  try {
    const rows = await select(pool, `SELECT value FROM encryption_meta WHERE name = ?`, [KEY_CHECK]);
    return rows?.[0]?.value ?? null;
  } catch (e) {
    if ((e as { code?: string }).code === 'ER_NO_SUCH_TABLE') return null;
    throw e;
  }
}

/** A process without a key must not touch an encrypted database at all. */
export async function assertNotEncrypted(pool: Pool): Promise<void> {
  if ((await readKeyCheck(pool)) !== null) {
    throw new DataKeyError('This database is encrypted but DATA_ENCRYPTION_KEY is not set.');
  }
}

/** Throws unless the configured key is the one that encrypted this database. */
async function verifyKey(pool: Pool): Promise<boolean> {
  const stored = await readKeyCheck(pool);
  if (stored === null) return false;
  if (decryptValue(stored, KEY_CHECK) !== KEY_CHECK_PLAINTEXT) throw new DataKeyError('Encryption key check failed.');
  return true;
}

/**
 * A text column can't stay in a full-length index. Such indexes are rebuilt on
 * their remaining columns under the same name, so that code which looks for the
 * index by name (including an older release after a rollback) still finds it.
 */
async function releaseIndexes(pool: Pool, table: string, widening: string[]): Promise<void> {
  const rows = await select(
    pool,
    `SELECT INDEX_NAME AS name, COLUMN_NAME AS col FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME <> 'PRIMARY' ORDER BY INDEX_NAME, SEQ_IN_INDEX`,
    [table],
  );
  const indexes = new Map<string, string[]>();
  for (const r of rows) indexes.set(r.name, [...(indexes.get(r.name) ?? []), String(r.col).toLowerCase()]);
  for (const [name, cols] of indexes) {
    if (!cols.some((c) => widening.includes(c))) continue;
    const keep = cols.filter((c) => !widening.includes(c));
    if (keep.length === 0) throw new Error(`Encryption setup: index ${table}.${name} only covers encrypted columns.`);
    await pool.query(`ALTER TABLE ${q(table)} DROP INDEX ${q(name)}, ADD INDEX ${q(name)} (${keep.map(q).join(', ')})`);
  }
}

/** Turn every column that will hold ciphertext into MEDIUMTEXT (lossless from text, number and JSON types). */
async function widenColumns(pool: Pool): Promise<void> {
  const needed: Record<string, string[]> = {
    ...Object.fromEntries(Object.entries(ENCRYPTED_COLUMNS).map(([t, s]) => [t, s.columns])),
    users: ['username_enc'],
  };
  for (const [table, columns] of Object.entries(needed)) {
    const info = async () => select(
      pool,
      `SELECT COLUMN_NAME AS name, DATA_TYPE AS type, IS_NULLABLE AS nullable, COLUMN_DEFAULT AS dflt
         FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
      [table],
    );
    const present = new Map((await info()).map((r) => [String(r.name).toLowerCase(), r]));
    const changes: string[] = [];
    for (const column of columns) {
      const c = present.get(column);
      if (!c) throw new Error(`Encryption setup: column ${table}.${column} is missing.`);
      if (String(c.type).toLowerCase() === 'mediumtext') continue;
      let definition = 'MEDIUMTEXT CHARACTER SET utf8mb4';
      if (c.nullable === 'NO') {
        definition += ' NOT NULL';
        if (c.dflt !== null) definition += String(c.type).toLowerCase().includes('int') ? " DEFAULT ('0')" : " DEFAULT ('')";
      }
      changes.push(`MODIFY ${q(column)} ${definition}`);
    }
    if (changes.length === 0) continue;
    await releaseIndexes(pool, table, columns);
    await pool.query(`ALTER TABLE ${q(table)} ${changes.join(', ')}`);
    const after = new Map((await info()).map((r) => [String(r.name).toLowerCase(), String(r.type).toLowerCase()]));
    const bad = columns.filter((c) => after.get(c) !== 'mediumtext');
    if (bad.length) throw new Error(`Encryption setup: could not widen ${table}.${bad.join(', ')}.`);
  }
}

type Direction = 'encrypt' | 'decrypt';

async function convertTable(pool: Pool, table: string, spec: TableSpec, direction: Direction): Promise<number> {
  const prefix = cipherPrefixPattern();
  const pending = spec.columns.map((c) => direction === 'encrypt'
    ? `(${q(c)} IS NOT NULL AND ${q(c)} <> '' AND ${q(c)} NOT LIKE ?)`
    : `${q(c)} LIKE ?`);
  const selected = [...new Set([...spec.key, 'user_id', ...spec.columns])];
  const rows = await select(
    pool,
    `SELECT ${selected.map(q).join(', ')} FROM ${q(table)} WHERE ${pending.join(' OR ')}`,
    spec.columns.map(() => prefix),
  );
  const isOurs = (v: string) => v.startsWith(prefix.slice(0, -1));
  const changes: RowChange[] = [];
  for (const row of rows) {
    const values: RowChange['values'] = [];
    for (const column of spec.columns) {
      const value = row[column];
      if (value === null || value === '') continue;
      if (typeof value !== 'string') throw new Error(`Encryption setup: unexpected ${typeof value} in ${table}.${column}.`);
      if (isOurs(value) === (direction === 'encrypt')) continue;
      const context = fieldContext(table, column, row.user_id as string);
      let next: string;
      if (direction === 'encrypt') {
        next = encryptValue(value, context);
        // Prove the value can be read back before the original is replaced.
        if (decryptValue(next, context) !== value) throw new Error(`Encryption setup: round trip failed for ${table}.${column}.`);
      } else {
        next = decryptValue(value, context);
      }
      values.push({ column, previous: value, next });
    }
    if (values.length) changes.push({ key: spec.key.map((k) => row[k]), values });
  }

  let converted = 0;
  for (const batch of batches(changes)) converted += await writeBatch(pool, table, spec, batch);
  return converted;
}

interface RowChange {
  key: unknown[];
  values: { column: string; previous: string; next: string }[];
}

// One request per row is too slow against a remote database: a few thousand rows
// would outlast a serverless function. Rows are grouped, within a size limit.
const BATCH_ROWS = 100;
const BATCH_CHARS = 500_000;

function* batches(changes: RowChange[]): Generator<RowChange[]> {
  let batch: RowChange[] = [];
  let size = 0;
  for (const change of changes) {
    const chars = change.values.reduce((n, v) => n + v.previous.length + v.next.length, 0);
    if (batch.length && (batch.length >= BATCH_ROWS || size + chars > BATCH_CHARS)) {
      yield batch;
      batch = [];
      size = 0;
    }
    batch.push(change);
    size += chars;
  }
  if (batch.length) yield batch;
}

/**
 * One atomic UPDATE for a group of rows. The CASEs pick each row's new value by
 * its key only; the old values are checked in WHERE, so a row the app changed
 * meanwhile is left for the next pass.
 */
async function writeBatch(pool: Pool, table: string, spec: TableSpec, batch: RowChange[]): Promise<number> {
  const match = spec.key.map((k) => `${q(k)} = ?`).join(' AND ');
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const column of spec.columns) {
    const cases = batch.flatMap((row) => row.values.filter((v) => v.column === column).map((v) => ({ key: row.key, next: v.next })));
    if (!cases.length) continue;
    sets.push(`${q(column)} = CASE ${cases.map(() => `WHEN ${match} THEN ?`).join(' ')} ELSE ${q(column)} END`);
    for (const c of cases) params.push(...c.key, c.next);
  }
  const wheres = batch.map((row) => {
    params.push(...row.key, ...row.values.map((v) => v.previous));
    return `(${[match, ...row.values.map((v) => `BINARY ${q(v.column)} = BINARY ?`)].join(' AND ')})`;
  });
  return update(pool, `UPDATE ${q(table)} SET ${sets.join(', ')} WHERE ${wheres.join(' OR ')}`, params);
}

async function convertUsernames(pool: Pool, direction: Direction): Promise<number> {
  const rows = await select(
    pool,
    `SELECT id, username, username_enc FROM users WHERE username_enc IS ${direction === 'encrypt' ? '' : 'NOT '}NULL`,
  );
  let converted = 0;
  for (const row of rows) {
    const id = row.id as string;
    const context = fieldContext('users', 'username', id);
    if (direction === 'encrypt') {
      const sealed = encryptValue(row.username as string, context);
      if (decryptValue(sealed, context) !== row.username) throw new Error('Encryption setup: round trip failed for a username.');
      converted += await update(
        pool,
        `UPDATE users SET username = ?, username_enc = ? WHERE id = ? AND username = ? AND username_enc IS NULL`,
        [usernameToken(row.username as string), sealed, id, row.username],
      );
    } else {
      converted += await update(
        pool,
        `UPDATE users SET username = ?, username_enc = NULL WHERE id = ?`,
        [decryptValue(row.username_enc as string, context), id],
      );
    }
  }
  return converted;
}

async function convertAll(pool: Pool, direction: Direction): Promise<number> {
  let total = await convertUsernames(pool, direction);
  for (const [table, spec] of Object.entries(ENCRYPTED_COLUMNS)) {
    total += await convertTable(pool, table, spec, direction);
  }
  return total;
}

export async function encryptDatabase(pool: Pool): Promise<void> {
  await pool.query(`CREATE TABLE IF NOT EXISTS encryption_meta (name VARCHAR(64) PRIMARY KEY, value TEXT NOT NULL)`);
  const known = await verifyKey(pool); // before changing anything
  // Every new server process used to re-check ~14 tables' schemas and re-scan every
  // column for plain text (very slow on a serverless cold start). Once a full pass
  // has finished, repeat it only occasionally: the app itself seals everything it writes.
  const marker = `converted:${cipherPrefixPattern()}`;
  if (known) {
    const done = Number((await select(pool, `SELECT value FROM encryption_meta WHERE name = ?`, [marker]))[0]?.value ?? 0);
    if (Date.now() - done < FULL_PASS_INTERVAL_MS) return;
  }
  await widenColumns(pool);
  if (!known) {
    // Written before the first value is encrypted, so keyless processes stop here on.
    await pool.query(`INSERT IGNORE INTO encryption_meta (name, value) VALUES (?, ?)`, [KEY_CHECK, encryptValue(KEY_CHECK_PLAINTEXT, KEY_CHECK)]);
    await verifyKey(pool);
  }
  const converted = await convertAll(pool, 'encrypt');
  if (converted > 0) console.info(`[db] encrypted ${converted} row(s)`);
  await pool.query(
    `INSERT INTO encryption_meta (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)`,
    [marker, String(Date.now())],
  );
}

const FULL_PASS_INTERVAL_MS = 6 * 60 * 60 * 1000;

export async function decryptDatabase(pool: Pool): Promise<void> {
  if (!(await verifyKey(pool).catch((e) => { throw e; }))) return; // never encrypted, or already done
  await widenColumns(pool);
  const converted = await convertAll(pool, 'decrypt');
  await pool.query(`DELETE FROM encryption_meta WHERE name = ? OR name LIKE 'converted:%'`, [KEY_CHECK]);
  console.info(`[db] decrypted ${converted} row(s)`);
}

/** How much of the stored student data is currently encrypted (values, not rows). */
export async function countEncryption(pool: Pool): Promise<{ encrypted: number; plaintext: number }> {
  let encrypted = 0;
  let plaintext = 0;
  const add = (r: RowDataPacket | undefined) => {
    encrypted += Number(r?.enc ?? 0);
    plaintext += Number(r?.plain ?? 0);
  };
  for (const [table, spec] of Object.entries(ENCRYPTED_COLUMNS)) {
    for (const column of spec.columns) {
      const c = q(column);
      const [row] = await select(
        pool,
        `SELECT SUM(${c} LIKE 'cnp1:%') AS enc, SUM(${c} <> '' AND ${c} NOT LIKE 'cnp1:%') AS plain FROM ${q(table)}`,
      );
      add(row);
    }
  }
  const [users] = await select(pool, `SELECT SUM(username_enc IS NOT NULL) AS enc, SUM(username_enc IS NULL) AS plain FROM users`);
  add(users);
  return { encrypted, plaintext };
}
